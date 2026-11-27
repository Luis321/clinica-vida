-- =====================================================================
-- CLÍNICA VIDA - SUPABASE / POSTGRESQL  (versión 2.0)
-- Ejecuta TODO este archivo en Supabase > SQL Editor > New query > Run.
-- Es seguro volver a ejecutarlo (usa "if not exists" / "create or replace").
--
-- Cambios respecto a la versión base (ver CAMBIOS.md):
--  * Corregidos los "\n" literales que rompían el script.
--  * Se usa la hora de Lima (America/Lima) y no la del servidor (UTC).
--  * Se elimina la restricción "appointment_future_date" (impedía cambiar el
--    estado de citas ya pasadas); la regla se valida ahora en las funciones.
--  * F06: función get_taken_slots (el paciente ya puede ver horarios ocupados
--    por otros pacientes; antes RLS se lo impedía).
--  * F11: función reschedule_appointment (reprogramar).
--  * F18: función admin_change_status (transiciones válidas de estado).
--  * F30: tabla app_settings + reglas de anticipación y cancelación.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- TABLAS
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  role text not null default 'patient' check (role in ('patient','admin')),
  created_at timestamptz not null default now()
);

create table if not exists public.services (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.doctors (
  id uuid primary key default gen_random_uuid(),
  full_name text not null,
  service_id uuid not null references public.services(id),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.appointments (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references public.profiles(id),
  doctor_id uuid not null references public.doctors(id),
  service_id uuid not null references public.services(id),
  appointment_date date not null,
  start_time time not null,
  reason text,
  status text not null default 'confirmed' check (status in ('confirmed','cancelled','completed')),
  created_at timestamptz not null default now(),
  constraint appointment_half_hour check (extract(minute from start_time) in (0,30))
);

-- La versión base tenía esta restricción: impedía actualizar citas pasadas.
alter table public.appointments drop constraint if exists appointment_future_date;

-- F08: un mismo médico, fecha y hora solo puede tener UNA cita activa.
create unique index if not exists appointment_slot_unique_active
  on public.appointments(doctor_id, appointment_date, start_time)
  where status <> 'cancelled';

create index if not exists appointments_patient_idx on public.appointments(patient_id, appointment_date);
create index if not exists appointments_doctor_date_idx on public.appointments(doctor_id, appointment_date);

-- F30: reglas configurables.
create table if not exists public.app_settings (
  key text primary key,
  value integer not null check (value >= 0),
  description text
);

insert into public.app_settings(key, value, description) values
  ('min_advance_hours', 2,  'Horas mínimas de anticipación para reservar o reprogramar una cita'),
  ('min_cancel_hours',  24, 'Horas mínimas antes de la cita para poder cancelarla o reprogramarla'),
  ('max_advance_days',  60, 'Días máximos hacia adelante en que se puede reservar')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------
-- FUNCIONES AUXILIARES
-- ---------------------------------------------------------------------
-- Hora actual de Lima (Perú no tiene horario de verano).
create or replace function public.lima_now()
returns timestamp language sql stable set search_path = ''
as $$ select (now() at time zone 'America/Lima'); $$;

create or replace function public.get_setting(p_key text, p_default integer)
returns integer language sql stable security definer set search_path = ''
as $$ select coalesce((select value from public.app_settings where key = p_key), p_default); $$;

-- Crear automáticamente un perfil de paciente al registrarse.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name, role)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', 'Paciente'), 'patient');
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute procedure public.handle_new_user();

-- Verifica el rol administrador sin permitir que el usuario se lo asigne.
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.profiles
    where id = (select auth.uid()) and role = 'admin'
  );
$$;

-- Horario de atención: 08:00-11:30 y 14:00-16:30 (bloques de 30 min).
create or replace function public.is_valid_slot(p_time time)
returns boolean language sql immutable set search_path = ''
as $$
  select extract(minute from p_time) in (0,30)
     and extract(second from p_time) = 0
     and (p_time between time '08:00' and time '11:30'
       or p_time between time '14:00' and time '16:30');
$$;

-- F30: reglas de anticipación para reservar / reprogramar a un nuevo horario.
create or replace function public.check_booking_rules(p_date date, p_time time)
returns void language plpgsql stable security definer set search_path = ''
as $$
declare
  v_adv_h integer := public.get_setting('min_advance_hours', 2);
  v_max_d integer := public.get_setting('max_advance_days', 60);
  v_now timestamp := public.lima_now();
begin
  if p_date is null or p_time is null then
    raise exception 'Debes indicar fecha y hora.';
  end if;
  if p_date < v_now::date then
    raise exception 'No puedes reservar una fecha pasada.';
  end if;
  if not public.is_valid_slot(p_time) then
    raise exception 'Horario no válido. Atendemos de 08:00 a 11:30 y de 14:00 a 16:30, cada 30 minutos.';
  end if;
  if (p_date + p_time) < v_now + make_interval(hours => v_adv_h) then
    raise exception 'Debes reservar con al menos % hora(s) de anticipación.', v_adv_h;
  end if;
  if p_date > v_now::date + v_max_d then
    raise exception 'Solo puedes reservar hasta con % días de anticipación.', v_max_d;
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- F06: horarios ocupados de un médico en una fecha (visibles para pacientes)
-- Solo devuelve horas, nunca datos de otros pacientes.
-- ---------------------------------------------------------------------
create or replace function public.get_taken_slots(p_doctor_id uuid, p_date date)
returns setof time
language sql stable security definer set search_path = ''
as $$
  select a.start_time
  from public.appointments a
  where a.doctor_id = p_doctor_id
    and a.appointment_date = p_date
    and a.status <> 'cancelled'
    and auth.uid() is not null;
$$;

-- ---------------------------------------------------------------------
-- F07 + F08 + F30: reservar una cita de forma atómica
-- ---------------------------------------------------------------------
create or replace function public.book_appointment(
  p_doctor_id uuid,
  p_service_id uuid,
  p_date date,
  p_start_time time,
  p_reason text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Debes iniciar sesión para reservar una cita.';
  end if;
  perform public.check_booking_rules(p_date, p_start_time);
  if not exists (
    select 1 from public.doctors d
    where d.id = p_doctor_id and d.service_id = p_service_id and d.active = true
  ) then
    raise exception 'El médico no corresponde a la especialidad seleccionada o no está activo.';
  end if;
  insert into public.appointments(patient_id,doctor_id,service_id,appointment_date,start_time,reason)
  values(auth.uid(),p_doctor_id,p_service_id,p_date,p_start_time,left(coalesce(p_reason,''),500))
  returning id into new_id;
  return new_id;
exception when unique_violation then
  raise exception 'Ese horario acaba de ser reservado. Selecciona otro horario.';
end;
$$;

-- ---------------------------------------------------------------------
-- F10 + F30: cancelar una cita propia (con anticipación mínima)
-- ---------------------------------------------------------------------
create or replace function public.cancel_my_appointment(p_appointment_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_appt public.appointments%rowtype;
  v_cancel_h integer := public.get_setting('min_cancel_hours', 24);
begin
  select * into v_appt from public.appointments
  where id = p_appointment_id and patient_id = auth.uid() and status = 'confirmed'
  for update;
  if not found then
    raise exception 'No se encontró una cita cancelable para tu usuario.';
  end if;
  if (v_appt.appointment_date + v_appt.start_time) < public.lima_now() + make_interval(hours => v_cancel_h) then
    raise exception 'Solo puedes cancelar con al menos % hora(s) de anticipación.', v_cancel_h;
  end if;
  update public.appointments set status = 'cancelled' where id = p_appointment_id;
end;
$$;

-- ---------------------------------------------------------------------
-- F11 + F30: reprogramar una cita propia verificando disponibilidad
-- ---------------------------------------------------------------------
create or replace function public.reschedule_appointment(
  p_appointment_id uuid,
  p_new_date date,
  p_new_time time
)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_appt public.appointments%rowtype;
  v_cancel_h integer := public.get_setting('min_cancel_hours', 24);
begin
  if auth.uid() is null then
    raise exception 'Debes iniciar sesión.';
  end if;
  select * into v_appt from public.appointments
  where id = p_appointment_id and patient_id = auth.uid() and status = 'confirmed'
  for update;
  if not found then
    raise exception 'No se encontró una cita reprogramable para tu usuario.';
  end if;
  if (v_appt.appointment_date + v_appt.start_time) < public.lima_now() + make_interval(hours => v_cancel_h) then
    raise exception 'Solo puedes reprogramar con al menos % hora(s) de anticipación.', v_cancel_h;
  end if;
  if p_new_date = v_appt.appointment_date and p_new_time = v_appt.start_time then
    raise exception 'Elige una fecha u hora distinta a la actual.';
  end if;
  perform public.check_booking_rules(p_new_date, p_new_time);
  update public.appointments
  set appointment_date = p_new_date, start_time = p_new_time
  where id = p_appointment_id;
exception when unique_violation then
  raise exception 'Ese horario ya está ocupado. Selecciona otro horario.';
end;
$$;

-- ---------------------------------------------------------------------
-- F18: cambiar estado (solo administrador, transiciones válidas)
--   confirmed -> completed   (solo si la hora de la cita ya llegó)
--   confirmed -> cancelled
--   completed y cancelled son estados finales
-- ---------------------------------------------------------------------
create or replace function public.admin_change_status(p_appointment_id uuid, p_status text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_appt public.appointments%rowtype;
begin
  if not public.is_admin() then
    raise exception 'Solo el administrador puede cambiar el estado de una cita.';
  end if;
  if p_status not in ('completed','cancelled') then
    raise exception 'Estado no permitido: %.', p_status;
  end if;
  select * into v_appt from public.appointments where id = p_appointment_id for update;
  if not found then
    raise exception 'La cita no existe.';
  end if;
  if v_appt.status <> 'confirmed' then
    raise exception 'Una cita % no puede cambiar de estado.',
      case v_appt.status when 'completed' then 'atendida' else 'cancelada' end;
  end if;
  if p_status = 'completed' and (v_appt.appointment_date + v_appt.start_time) > public.lima_now() then
    raise exception 'No se puede marcar como atendida una cita futura.';
  end if;
  update public.appointments set status = p_status where id = p_appointment_id;
end;
$$;

-- ---------------------------------------------------------------------
-- ROW LEVEL SECURITY
-- ---------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.services enable row level security;
alter table public.doctors enable row level security;
alter table public.appointments enable row level security;
alter table public.app_settings enable row level security;

drop policy if exists "profiles_select_own_or_admin" on public.profiles;
create policy "profiles_select_own_or_admin" on public.profiles
for select to authenticated using (id = (select auth.uid()) or public.is_admin());

drop policy if exists "services_read_authenticated" on public.services;
create policy "services_read_authenticated" on public.services
for select to authenticated using (true);
drop policy if exists "services_admin_insert" on public.services;
create policy "services_admin_insert" on public.services
for insert to authenticated with check (public.is_admin());
drop policy if exists "services_admin_update" on public.services;
create policy "services_admin_update" on public.services
for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "doctors_read_authenticated" on public.doctors;
create policy "doctors_read_authenticated" on public.doctors
for select to authenticated using (true);
drop policy if exists "doctors_admin_insert" on public.doctors;
create policy "doctors_admin_insert" on public.doctors
for insert to authenticated with check (public.is_admin());
drop policy if exists "doctors_admin_update" on public.doctors;
create policy "doctors_admin_update" on public.doctors
for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- Paciente consulta sus citas; administrador consulta todas.
drop policy if exists "appointments_read_own_or_admin" on public.appointments;
create policy "appointments_read_own_or_admin" on public.appointments
for select to authenticated using (patient_id = (select auth.uid()) or public.is_admin());
-- El cambio de estado ahora pasa por admin_change_status (ya no hay UPDATE directo).
drop policy if exists "appointments_admin_update" on public.appointments;

-- Reglas: todos las leen (para mostrarlas); solo el administrador las modifica.
drop policy if exists "settings_read_authenticated" on public.app_settings;
create policy "settings_read_authenticated" on public.app_settings
for select to authenticated using (true);
drop policy if exists "settings_admin_update" on public.app_settings;
create policy "settings_admin_update" on public.app_settings
for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- ---------------------------------------------------------------------
-- PERMISOS
-- ---------------------------------------------------------------------
revoke insert, update, delete on public.appointments from anon, authenticated;
revoke insert, update, delete on public.profiles from anon, authenticated;
revoke insert, delete on public.app_settings from anon, authenticated;
grant select on public.profiles, public.services, public.doctors, public.appointments, public.app_settings to authenticated;
grant insert, update on public.services, public.doctors to authenticated;
grant update on public.app_settings to authenticated;

-- Las funciones solo las ejecutan usuarios autenticados.
revoke execute on function public.book_appointment(uuid,uuid,date,time,text) from public, anon;
revoke execute on function public.cancel_my_appointment(uuid) from public, anon;
revoke execute on function public.reschedule_appointment(uuid,date,time) from public, anon;
revoke execute on function public.admin_change_status(uuid,text) from public, anon;
revoke execute on function public.get_taken_slots(uuid,date) from public, anon;
revoke execute on function public.is_admin() from public, anon;
grant execute on function public.book_appointment(uuid,uuid,date,time,text) to authenticated;
grant execute on function public.cancel_my_appointment(uuid) to authenticated;
grant execute on function public.reschedule_appointment(uuid,date,time) to authenticated;
grant execute on function public.admin_change_status(uuid,text) to authenticated;
grant execute on function public.get_taken_slots(uuid,date) to authenticated;
grant execute on function public.is_admin() to authenticated;

-- ---------------------------------------------------------------------
-- DATOS DE DEMOSTRACIÓN (ficticios). Se insertan solo si no existen.
-- ---------------------------------------------------------------------
insert into public.services(name,description) values
('Medicina general','Atención médica integral y preventiva.'),
('Pediatría','Atención de niñas, niños y adolescentes.'),
('Cardiología','Evaluación y cuidado del corazón.')
on conflict(name) do nothing;

insert into public.doctors(full_name,service_id)
select v.full_name,s.id
from (values
  ('Dra. Ana Pérez','Medicina general'),
  ('Dr. Luis Ramírez','Medicina general'),
  ('Dra. Carla Torres','Pediatría'),
  ('Dr. Miguel Rojas','Cardiología')
) as v(full_name,service_name)
join public.services s on s.name=v.service_name
where not exists (
  select 1 from public.doctors d where d.full_name=v.full_name and d.service_id=s.id
);

-- DESPUÉS de registrarte en la web, promueve tu usuario a administrador:
-- Sustituye el correo y ejecuta este bloque por separado en SQL Editor.
-- update public.profiles
-- set role = 'admin'
-- where id = (select id from auth.users where email = 'tu-correo@ejemplo.com');

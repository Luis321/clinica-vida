// =====================================================================
// CLÍNICA VIDA — app.js (versión 2.0)
// 1) Reemplaza estos valores por los de TU proyecto Supabase.
// =====================================================================
const SUPABASE_URL = "https://njzcyfoeqclykrsolywl.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_qBdXln3U7oJ4vsjxMvFLag_0X5mRekL";

const supabaseReady = SUPABASE_URL.startsWith("https://") && !SUPABASE_ANON_KEY.includes("PEGA_AQUI");
const db = supabaseReady ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

const $ = (id) => document.getElementById(id);
let currentUser = null;
let currentProfile = null;
let servicesCache = [];
let doctorsCache = [];
let reschedulingAppt = null;

// Horario de atención (debe coincidir con is_valid_slot en supabase.sql)
const TIMES = ["08:00","08:30","09:00","09:30","10:00","10:30","11:00","11:30","14:00","14:30","15:00","15:30","16:00","16:30"];
// F30: reglas configurables (se cargan desde la tabla app_settings)
let settings = { min_advance_hours: 2, min_cancel_hours: 24, max_advance_days: 60 };

// ---------------------------------------------------------------------
// Utilidades de fecha (zona horaria de Lima, UTC-5, sin horario de verano)
// ---------------------------------------------------------------------
function limaToday() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Lima" }); // YYYY-MM-DD
}
function addDays(dateStr, n) {
  const d = new Date(dateStr + "T12:00:00-05:00");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toLocaleDateString("en-CA", { timeZone: "America/Lima" });
}
function slotMoment(date, time) { return new Date(`${date}T${time.slice(0,5)}:00-05:00`); }
function formatDate(date) { return new Date(date + "T12:00:00").toLocaleDateString("es-PE", { day: "2-digit", month: "short", year: "numeric" }); }
function statusLabel(s) { return ({ confirmed: "Confirmada", cancelled: "Cancelada", completed: "Atendida" })[s] || s; }
function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function toast(message, error = false) {
  const el = $("toast"); el.textContent = message; el.classList.remove("hidden", "error");
  if (error) el.classList.add("error");
  clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.add("hidden"), 4200);
}

// ---------------------------------------------------------------------
// Pestañas de acceso
// ---------------------------------------------------------------------
function showTab(tab) {
  document.querySelectorAll(".tab").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
  $("login-form").classList.toggle("hidden", tab !== "login");
  $("register-form").classList.toggle("hidden", tab !== "register");
}
document.querySelectorAll(".tab").forEach(b => b.addEventListener("click", () => showTab(b.dataset.tab)));

function showSignedOut() {
  $("auth-view").classList.remove("hidden"); $("app-view").classList.add("hidden");
  $("session-area").innerHTML = "";
}
function showSignedIn() {
  $("auth-view").classList.add("hidden"); $("app-view").classList.remove("hidden");
  $("session-area").innerHTML = `<span id="session-name">${escapeHtml(currentProfile?.full_name || currentUser.email)}</span><button class="btn secondary" id="logout-btn" type="button">Cerrar sesión</button>`;
  $("logout-btn").addEventListener("click", async () => {
    const { error } = await db.auth.signOut();
    if (error) toast(error.message, true);
  });
  const admin = currentProfile?.role === "admin";
  $("welcome-title").textContent = `Hola, ${(currentProfile?.full_name || "usuario").split(" ")[0]}`;
  $("welcome-subtitle").textContent = admin ? "Administra la agenda y los recursos de la clínica." : "Desde aquí puedes reservar y consultar tus citas.";
  $("role-chip").textContent = admin ? "Administrador" : "Paciente";
  $("patient-view").classList.toggle("hidden", admin);
  $("admin-view").classList.toggle("hidden", !admin);
}

// ---------------------------------------------------------------------
// Carga de datos
// ---------------------------------------------------------------------
async function loadProfile(user) {
  const { data, error } = await db.from("profiles").select("id,full_name,role").eq("id", user.id).single();
  if (error) throw error; currentProfile = data;
}
async function loadSettings() {
  const { data, error } = await db.from("app_settings").select("key,value");
  if (error) throw error;
  data.forEach(r => { settings[r.key] = r.value; });
  $("rules-hint").textContent =
    `Duración referencial: 30 minutos. Reserva con al menos ${settings.min_advance_hours} h de anticipación (hasta ${settings.max_advance_days} días). ` +
    `Cancelar o reprogramar: mínimo ${settings.min_cancel_hours} h antes.`;
  ["min_advance_hours", "min_cancel_hours", "max_advance_days"].forEach(k => { if ($("set-" + k)) $("set-" + k).value = settings[k]; });
  $("appointment-date").min = limaToday();
  $("appointment-date").max = addDays(limaToday(), settings.max_advance_days);
}
async function loadReferenceData() {
  const [s, d] = await Promise.all([
    db.from("services").select("id,name,description,active").eq("active", true).order("name"),
    db.from("doctors").select("id,full_name,service_id,active,services(name)").eq("active", true).order("full_name")
  ]);
  if (s.error) throw s.error; if (d.error) throw d.error;
  servicesCache = s.data; doctorsCache = d.data;
  $("service-select").innerHTML = '<option value="">Selecciona especialidad</option>' + servicesCache.map(x => `<option value="${x.id}">${escapeHtml(x.name)}</option>`).join("");
  $("doctor-service").innerHTML = servicesCache.map(x => `<option value="${x.id}">${escapeHtml(x.name)}</option>`).join("");
  $("service-list").innerHTML = servicesCache.map(x => `<div><span>${escapeHtml(x.name)}</span><small>${x.active ? "Activa" : "Inactiva"}</small></div>`).join("") || "<small>No hay especialidades.</small>";
  $("doctor-list").innerHTML = doctorsCache.map(x => `<div><span>${escapeHtml(x.full_name)}</span><small>${escapeHtml(x.services?.name || "")}</small></div>`).join("") || "<small>No hay médicos.</small>";
}

// ---------------------------------------------------------------------
// F06: horarios disponibles (libres, no pasados y con la anticipación mínima)
// ---------------------------------------------------------------------
async function getAvailableTimes(doctorId, date) {
  const { data, error } = await db.rpc("get_taken_slots", { p_doctor_id: doctorId, p_date: date });
  if (error) throw error;
  const taken = new Set((data || []).map(t => String(t).slice(0, 5)));
  const earliest = Date.now() + settings.min_advance_hours * 3600 * 1000;
  return TIMES.filter(t => !taken.has(t) && slotMoment(date, t).getTime() >= earliest);
}
function fillTimeSelect(select, times) {
  select.innerHTML = times.length
    ? '<option value="">Selecciona hora</option>' + times.map(t => `<option value="${t}">${t}</option>`).join("")
    : '<option value="">No hay horarios disponibles</option>';
}
async function refreshTimes() {
  const doctor = $("doctor-select").value, date = $("appointment-date").value;
  $("time-select").innerHTML = '<option value="">Selecciona hora</option>';
  if (!doctor || !date) return;
  try { fillTimeSelect($("time-select"), await getAvailableTimes(doctor, date)); }
  catch (e) { toast(e.message, true); }
}

// ---------------------------------------------------------------------
// F09 + F13: mis citas con filtros por fecha y estado
// ---------------------------------------------------------------------
async function loadPatientAppointments() {
  let q = db.from("appointments")
    .select("id,doctor_id,service_id,appointment_date,start_time,status,reason,doctors(full_name,services(name))")
    .order("appointment_date", { ascending: false }).order("start_time", { ascending: false });
  const fd = $("filter-date-patient").value, fs = $("filter-status-patient").value;
  if (fd) q = q.eq("appointment_date", fd);
  if (fs) q = q.eq("status", fs);
  const { data, error } = await q;
  if (error) throw error;
  const filtered = fd || fs;
  $("my-appointments").innerHTML = data.length ? data.map(a => `
    <article class="appointment-card" data-appt="${a.id}">
      <div><strong>${formatDate(a.appointment_date)} · ${a.start_time.slice(0, 5)}</strong><small>${escapeHtml(a.doctors?.full_name || "Médico")}</small></div>
      <div><strong>${escapeHtml(a.doctors?.services?.name || "")}</strong><small>${escapeHtml(a.reason || "Sin motivo indicado")}</small></div>
      <div><span class="status ${a.status}">${statusLabel(a.status)}</span></div>
      <div class="card-actions">${a.status === "confirmed"
        ? `<button class="btn secondary" data-reschedule="${a.id}" type="button">Reprogramar</button><button class="btn danger" data-cancel="${a.id}" type="button">Cancelar</button>` : ""}</div>
    </article>`).join("")
    : `<div class="empty">${filtered ? "No se encontraron citas con esos filtros." : "Todavía no tienes citas registradas."}</div>`;
  const byId = Object.fromEntries(data.map(a => [a.id, a]));
  document.querySelectorAll("[data-cancel]").forEach(b => b.addEventListener("click", () => cancelAppointment(b.dataset.cancel)));
  document.querySelectorAll("[data-reschedule]").forEach(b => b.addEventListener("click", () => openReschedule(byId[b.dataset.reschedule])));
}

// ---------------------------------------------------------------------
// Administrador: citas, estadísticas, filtros y cambio de estado (F18)
// ---------------------------------------------------------------------
async function loadAdminAppointments() {
  const { data: all, error: e0 } = await db.from("appointments").select("appointment_date,status");
  if (e0) throw e0;
  const today = limaToday();
  $("admin-stats").innerHTML = [
    ["Total de citas", all.length],
    ["Citas de hoy", all.filter(a => a.appointment_date === today).length],
    ["Confirmadas", all.filter(a => a.status === "confirmed").length]
  ].map(([label, n]) => `<div class="stat"><span>${label}</span><strong>${n}</strong></div>`).join("");

  let q = db.from("appointments")
    .select("id,appointment_date,start_time,status,reason,profiles(full_name),doctors(full_name,services(name))")
    .order("appointment_date", { ascending: false }).order("start_time", { ascending: false });
  const fd = $("filter-date-admin").value, fs = $("filter-status-admin").value;
  if (fd) q = q.eq("appointment_date", fd);
  if (fs) q = q.eq("status", fs);
  const { data, error } = await q;
  if (error) throw error;
  $("admin-appointments").innerHTML = data.map(a => `<tr data-appt="${a.id}">
    <td>${formatDate(a.appointment_date)}<br><b>${a.start_time.slice(0, 5)}</b></td>
    <td>${escapeHtml(a.profiles?.full_name || "")}</td><td>${escapeHtml(a.doctors?.full_name || "")}</td>
    <td>${escapeHtml(a.doctors?.services?.name || "")}</td><td>${escapeHtml(a.reason || "—")}</td>
    <td><span class="status ${a.status}">${statusLabel(a.status)}</span></td>
    <td>${a.status === "confirmed"
      ? `<button class="btn secondary" data-status-btn="completed" data-id="${a.id}" type="button">Marcar atendida</button> <button class="btn danger" data-status-btn="cancelled" data-id="${a.id}" type="button">Cancelar</button>`
      : '<small class="muted">Estado final</small>'}</td>
  </tr>`).join("") || '<tr><td colspan="7">No hay citas con esos filtros.</td></tr>';
  document.querySelectorAll("[data-status-btn]").forEach(b => b.addEventListener("click", () => updateStatus(b.dataset.id, b.dataset.statusBtn)));
}

async function updateStatus(id, status) {
  if (status === "cancelled" && !confirm("¿Cancelar esta cita?")) return;
  const { error } = await db.rpc("admin_change_status", { p_appointment_id: id, p_status: status });
  if (error) { toast(error.message, true); return; }
  toast("Estado actualizado."); await loadAdminAppointments();
}

// ---------------------------------------------------------------------
// F10: cancelar cita propia
// ---------------------------------------------------------------------
async function cancelAppointment(id) {
  if (!confirm("¿Deseas cancelar esta cita?")) return;
  const { error } = await db.rpc("cancel_my_appointment", { p_appointment_id: id });
  if (error) { toast(error.message, true); return; }
  toast("La cita fue cancelada."); await loadPatientAppointments();
}

// ---------------------------------------------------------------------
// F11: reprogramar cita
// ---------------------------------------------------------------------
function openReschedule(appt) {
  reschedulingAppt = appt;
  $("reschedule-info").textContent = `${appt.doctors?.full_name || "Médico"} · actual: ${formatDate(appt.appointment_date)} ${appt.start_time.slice(0, 5)}`;
  $("reschedule-date").min = limaToday();
  $("reschedule-date").max = addDays(limaToday(), settings.max_advance_days);
  $("reschedule-date").value = "";
  $("reschedule-time").innerHTML = '<option value="">Selecciona hora</option>';
  $("reschedule-dialog").showModal();
}
$("reschedule-date").addEventListener("change", async () => {
  if (!reschedulingAppt || !$("reschedule-date").value) return;
  try { fillTimeSelect($("reschedule-time"), await getAvailableTimes(reschedulingAppt.doctor_id, $("reschedule-date").value)); }
  catch (e) { toast(e.message, true); }
});
$("reschedule-cancel").addEventListener("click", () => $("reschedule-dialog").close());
$("reschedule-form").addEventListener("submit", async e => {
  e.preventDefault();
  const date = $("reschedule-date").value, time = $("reschedule-time").value;
  if (!date || !time) { toast("Selecciona la nueva fecha y hora.", true); return; }
  const { error } = await db.rpc("reschedule_appointment", { p_appointment_id: reschedulingAppt.id, p_new_date: date, p_new_time: time + ":00" });
  if (error) { toast(error.message, true); return; }
  $("reschedule-dialog").close(); toast("Cita reprogramada correctamente.");
  await loadPatientAppointments();
});

// ---------------------------------------------------------------------
// Filtros (F13)
// ---------------------------------------------------------------------
function bindFilters(role, loader) {
  $("apply-filters-" + role).addEventListener("click", () => loader().catch(e => toast(e.message, true)));
  $("clear-filters-" + role).addEventListener("click", () => {
    $("filter-date-" + role).value = ""; $("filter-status-" + role).value = "";
    loader().catch(e => toast(e.message, true));
  });
}
bindFilters("patient", loadPatientAppointments);
bindFilters("admin", loadAdminAppointments);

// ---------------------------------------------------------------------
// Refrescar vistas
// ---------------------------------------------------------------------
async function refreshViews() {
  try {
    await loadSettings();
    await loadReferenceData();
    if (currentProfile.role === "admin") await loadAdminAppointments(); else await loadPatientAppointments();
  } catch (e) { toast(e.message || "No se pudieron cargar los datos.", true); }
}

// ---------------------------------------------------------------------
// Acceso: login y registro
// ---------------------------------------------------------------------
$("login-form").addEventListener("submit", async e => {
  e.preventDefault(); if (!db) return;
  const { data, error } = await db.auth.signInWithPassword({ email: $("login-email").value.trim(), password: $("login-password").value });
  if (error) { toast(error.message, true); return; }
  await handleSession(data.user);
});
$("register-form").addEventListener("submit", async e => {
  e.preventDefault(); if (!db) return;
  const name = $("register-name").value.trim();
  if (name.length < 3) { toast("Escribe tu nombre completo.", true); return; }
  const { data, error } = await db.auth.signUp({
    email: $("register-email").value.trim(), password: $("register-password").value,
    options: { data: { full_name: name } }
  });
  if (error) { toast(error.message, true); return; }
  if (data.session) { await handleSession(data.user); }
  else { toast("Cuenta creada. Revisa tu correo para confirmar el registro antes de iniciar sesión."); showTab("login"); }
});
async function handleSession(user) {
  try { currentUser = user; await loadProfile(user); showSignedIn(); await refreshViews(); }
  catch (e) { toast(e.message || "No se pudo cargar el perfil.", true); }
}

// ---------------------------------------------------------------------
// F05: médicos por especialidad  ·  F07 + F08: reservar
// ---------------------------------------------------------------------
$("service-select").addEventListener("change", () => {
  const serviceId = $("service-select").value;
  const doctors = doctorsCache.filter(d => d.service_id === serviceId);
  $("doctor-select").disabled = !serviceId;
  $("doctor-select").innerHTML = '<option value="">Selecciona médico</option>' + doctors.map(d => `<option value="${d.id}">${escapeHtml(d.full_name)}</option>`).join("");
  refreshTimes();
});
$("appointment-date").addEventListener("change", refreshTimes);
$("doctor-select").addEventListener("change", refreshTimes);

$("booking-form").addEventListener("submit", async e => {
  e.preventDefault();
  const payload = {
    p_doctor_id: $("doctor-select").value, p_service_id: $("service-select").value,
    p_date: $("appointment-date").value, p_start_time: $("time-select").value + ":00",
    p_reason: $("reason").value.trim()
  };
  const { error } = await db.rpc("book_appointment", payload);
  if (error) { toast(error.message, true); await refreshTimes(); return; }
  toast("¡Cita reservada correctamente!");
  $("booking-form").reset(); $("doctor-select").disabled = true;
  $("doctor-select").innerHTML = '<option value="">Primero selecciona especialidad</option>';
  await refreshViews();
});

// ---------------------------------------------------------------------
// Administración: médicos, especialidades y reglas (F30)
// ---------------------------------------------------------------------
$("doctor-form").addEventListener("submit", async e => {
  e.preventDefault();
  const { error } = await db.from("doctors").insert({ full_name: $("doctor-name").value.trim(), service_id: $("doctor-service").value });
  if (error) { toast(error.message, true); return; }
  e.target.reset(); toast("Médico registrado."); await refreshViews();
});
$("service-form").addEventListener("submit", async e => {
  e.preventDefault();
  const { error } = await db.from("services").insert({ name: $("service-name").value.trim(), description: $("service-description").value.trim() });
  if (error) { toast(error.code === "23505" ? "Esa especialidad ya existe." : error.message, true); return; }
  e.target.reset(); toast("Especialidad registrada."); await refreshViews();
});
$("settings-form").addEventListener("submit", async e => {
  e.preventDefault();
  const keys = ["min_advance_hours", "min_cancel_hours", "max_advance_days"];
  const values = Object.fromEntries(keys.map(k => [k, parseInt($("set-" + k).value, 10)]));
  if (keys.some(k => !Number.isInteger(values[k]) || values[k] < 0) || values.max_advance_days < 1) {
    toast("Ingresa valores numéricos válidos (el máximo de días debe ser al menos 1).", true); return;
  }
  const results = await Promise.all(keys.map(k => db.from("app_settings").update({ value: values[k] }).eq("key", k)));
  const failed = results.find(r => r.error);
  if (failed) { toast(failed.error.message, true); return; }
  toast("Reglas actualizadas."); await loadSettings();
});
$("refresh-patient").addEventListener("click", refreshViews);
$("refresh-admin").addEventListener("click", refreshViews);

// ---------------------------------------------------------------------
async function init() {
  if (!supabaseReady) { $("setup-warning").classList.remove("hidden"); return; }
  try {
    const { data: { session } } = await db.auth.getSession();
    if (session) await handleSession(session.user); else showSignedOut();
    db.auth.onAuthStateChange((_event, session) => { if (!session) { currentUser = null; currentProfile = null; showSignedOut(); } });
  } catch (e) { toast(e.message, true); }
}
init();

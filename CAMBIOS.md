# Registro de cambios — Clínica Vida

## Funcionalidades seleccionadas (24 pts)

| Código | Funcionalidad | Nivel | Pts | ¿Existía en la base? | Estado v2.0 |
|---|---|---|---|---|---|
| F05 | Consultar médicos por especialidad | M | 2 | Sí | Implementada |
| F06 | Consultar horarios disponibles | M | 2 | Parcial | Implementada (corregida) |
| F07 | Reservar una cita | A | 3 | Sí | Implementada (con reglas F30) |
| F08 | Prevenir doble reserva | A | 3 | Sí | Implementada |
| F09 | Consultar mis citas | M | 2 | Sí | Implementada |
| F10 | Cancelar una cita | M | 2 | Sí | Implementada (con regla F30) |
| F11 | Reprogramar una cita | A | 3 | No | Implementada (nueva) |
| F13 | Buscar citas por fecha o estado | M | 2 | No | Implementada (nueva) |
| F18 | Cambiar estado de una cita | M | 2 | Parcial | Implementada (transiciones válidas) |
| F30 | Validar reglas de anticipación y cancelación | A | 3 | No | Implementada (nueva) |

Total: 4 avanzadas (12) + 6 intermedias (12) = **24 puntos**. (Pendiente de aprobación de la docente.)

## v1.0 — Aplicación base (entregada por la docente)
Registro, login, reserva, mis citas, cancelar, panel admin básico.

## v2.0 — Mejoras del equipo
**Correctivos**
- `supabase.sql`: dos líneas traían `\n` literales y rompían el script (índice único y `grant update`).
- `supabase.sql`: la restricción `appointment_future_date` impedía cambiar el estado de citas ya pasadas; se eliminó y la regla de fecha pasada quedó en la función de reserva.
- `app.js` (F06): un paciente solo veía sus propias citas por RLS, así que **no veía los horarios ocupados por otros** y podía elegir uno ya tomado. Ahora usa la función `get_taken_slots`.
- Fechas en hora de Lima (antes UTC): "Citas de hoy" y fecha mínima podían fallar de noche.

**Perfectivos (nuevas funcionalidades)**
- F11 Reprogramar: función `reschedule_appointment` + ventana "Reprogramar cita".
- F13 Filtros por fecha y estado para paciente y administrador.
- F30 Tabla `app_settings` (anticipación mínima para reservar 2 h, para cancelar/reprogramar 24 h, máximo 60 días) editable por el administrador.
- F18 Función `admin_change_status`: solo confirmada→atendida o confirmada→cancelada; no se puede atender una cita futura; atendida y cancelada son finales.

**Adaptativos**
- Validación de horario de atención (08:00–11:30 y 14:00–16:30) también en el servidor.

**Preventivos**
- Se revocó el `UPDATE` directo sobre `appointments`, `profiles` y `app_settings` para pacientes.
- Se revocó la ejecución de las funciones para el rol `anon`.

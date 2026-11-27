# Clínica Vida — Sistema de citas médicas (v2.0)

Prototipo académico (Calidad de Software, USIL). HTML + CSS + JavaScript + Supabase. **Solo datos ficticios.**

## Archivos
- `index.html`, `styles.css`, `app.js`: aplicación web.
- `supabase.sql`: tablas, reglas de negocio (funciones), seguridad RLS y datos de demostración. Se puede ejecutar más de una vez.
- `PASO_A_PASO.md`: cómo instalarlo y conectarlo a Supabase.
- `CAMBIOS.md`: funcionalidades elegidas y registro de cambios.

## Funcionalidades (10 del catálogo)
F05 médicos por especialidad · F06 horarios disponibles · F07 reservar · F08 prevenir doble reserva · F09 mis citas · F10 cancelar · F11 reprogramar · F13 buscar por fecha/estado · F18 cambiar estado · F30 reglas de anticipación y cancelación.

Además de la base: registro, inicio y cierre de sesión, y administración de médicos y especialidades.

## Reglas de negocio
- Horario de atención: 08:00–11:30 y 14:00–16:30, bloques de 30 min (hora de Lima).
- Reservar: mínimo 2 h de anticipación y máximo 60 días (configurable por el administrador).
- Cancelar o reprogramar: mínimo 24 h antes (configurable).
- Un médico no puede tener dos citas activas en la misma fecha y hora.
- Estados: confirmada → atendida | cancelada. Atendida y cancelada son finales. No se atiende una cita futura.

## Ejecutar
Sigue `PASO_A_PASO.md`.

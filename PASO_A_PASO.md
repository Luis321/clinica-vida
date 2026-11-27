# Paso a paso — dejar Clínica Vida funcionando (cada integrante)

Cada integrante puede tener su propio proyecto Supabase, o el grupo usa uno solo y todos comparten la URL y la clave. Usen **solo datos ficticios**.

## 1. Instalar lo necesario (10 min)
1. **Visual Studio Code**: https://code.visualstudio.com/
2. **Google Chrome**.
3. Extensión **Live Server** (de Ritwick Dey) dentro de VS Code → Extensions → buscar → Install.
4. Cuenta gratis en **https://supabase.com/**.

## 2. Preparar la carpeta
1. Crea `Producto-Acreditable/sistema-citas-clinica-vida/`.
2. Pon dentro: `index.html`, `styles.css`, `app.js` y `supabase.sql` (los de este zip).
3. En VS Code: **File → Open Folder** → elige `sistema-citas-clinica-vida`.

## 3. Crear el proyecto en Supabase
1. **New project** → nombre `sistema-citas-clinica-vida`.
2. Pon una contraseña de base de datos y guárdala.
3. Elige región cercana (ej. São Paulo) → **Create**. Espera 1–2 min.

## 4. Crear las tablas
1. Menú izquierdo: **SQL Editor → New query**.
2. Abre `supabase.sql`, copia **todo**, pégalo y pulsa **Run**.
3. Debe decir *Success. No rows returned*. Si da error, no sigas: copia el mensaje y me lo pasas.
4. Verifica en **Table Editor** que existan `profiles`, `services`, `doctors`, `appointments` y `app_settings`. En `services` deben verse 3 especialidades y en `doctors` 4 médicos.
5. Cada tabla debe decir **RLS enabled**. No lo desactives.

## 5. Conectar la app
1. **Project Settings → API Keys** (o **API**).
2. Copia el **Project URL** y la **Publishable key** (`sb_publishable_...` o la `anon`).
3. En `app.js`, líneas 6–7, reemplaza:
   ```js
   const SUPABASE_URL = "https://TU-PROYECTO.supabase.co";
   const SUPABASE_ANON_KEY = "sb_publishable_TU_CLAVE";
   ```
4. Guarda (Ctrl+S). **Nunca** pongas la clave `secret` ni `service_role`.

## 6. Desactivar confirmación por correo (solo desarrollo)
**Authentication → Sign In / Providers → Email** → desactiva **Confirm email** → Save.
(Si no, tendrán que confirmar cada correo de prueba y Selenium no podrá registrar usuarios.)

## 7. Probar en local
1. Clic derecho en `index.html` → **Open with Live Server**.
2. Se abre `http://127.0.0.1:5500/index.html`.
3. **Crear cuenta** con un correo ficticio (ej. `paciente1@prueba.com`, contraseña de 8+ caracteres).
4. Reserva una cita y revisa que aparezca en **Mis citas**.

## 8. Crear el administrador
1. Regístrate en la app con `admin@prueba.com`.
2. En Supabase → **SQL Editor → New query**, ejecuta:
   ```sql
   update public.profiles
   set role = 'admin'
   where id = (select id from auth.users where email = 'admin@prueba.com');
   ```
3. Cierra sesión en la app y entra otra vez: aparece el panel de administrador.

## 9. Publicar (para el enlace funcional que piden)
**GitHub Pages**
1. Repositorio nuevo `sistema-citas-clinica-vida` → sube `index.html`, `styles.css`, `app.js`, `supabase.sql` y los `.md`.
2. **Settings → Pages → Deploy from a branch → main / (root) → Save**.
3. Copia la URL pública (`https://TU-USUARIO.github.io/sistema-citas-clinica-vida/`).
4. En Supabase → **Authentication → URL Configuration**: pon esa URL en **Site URL** y agrégala en **Redirect URLs**.

> La clave publishable en GitHub es normal (está hecha para el navegador mientras RLS esté activo). Nunca subas claves secret.

## Problemas típicos
| Síntoma | Causa | Solución |
|---|---|---|
| Aparece "Falta conectar Supabase" | No reemplazaste URL/clave | Paso 5 |
| "Invalid login credentials" | Correo o clave mal escritos, o falta registrar | Registra primero |
| "Email not confirmed" | Confirmación de correo activa | Paso 6 |
| No sale el panel admin | No se corrió el `update` o no reiniciaste sesión | Paso 8 y vuelve a entrar |
| El SQL da error | Se copió incompleto | Copia el archivo completo |

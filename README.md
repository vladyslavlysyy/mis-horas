# Mis 300 horas

App para llevar las horas de unas prácticas: un calendario donde se apuntan las horas o la falta de cada día, y un chat con el tutor, que confirma los días. Se instala en el iPhone como PWA.

El código está en GitHub. Los datos están en Supabase, nunca en este repositorio.

- **Mensajes en vivo** y notificaciones en el móvil, aunque la app esté cerrada.
- **Resumen semanal:** cada viernes a las 15:00 (hora de Madrid) el tutor recibe un mensaje con las horas de la semana y el total.
- **Sin pérdidas:** cada cambio se guarda primero en el dispositivo y se envía solo cuando hay red. La base de datos conserva una copia de todo lo que se cambia o se borra.

## Puesta en marcha

### 1. Base de datos

1. Crea un proyecto en [supabase.com](https://supabase.com) y elige una región de la Unión Europea.
2. En **Integrations**, activa **Cron** (`pg_cron`). `pg_net` lo activa el propio esquema.
3. En **SQL Editor**, pega `supabase/esquema.sql` entero y pulsa **Run**.

### 2. Notificaciones

1. En **Edge Functions**, crea una función nueva desde el editor con el nombre exacto `avisar`.
2. Pega `supabase/functions/avisar/index.ts` y publícala.
3. En los ajustes de la función, desactiva la verificación de JWT.

No hay que crear claves: la función las genera sola la primera vez y las guarda en la base de datos.

### 3. Cuentas

1. En **Authentication**, desactiva el registro de usuarios nuevos.
2. En **Authentication > Users**, crea dos usuarios con contraseña y correo confirmado: intern y tutor.
3. En **SQL Editor**, asigna los papeles, cambiando los correos:

```sql
insert into public.personas (user_id, rol)
select id, 'intern' from auth.users where email = 'CORREO-DEL-INTERN'
union all
select id, 'tutor' from auth.users where email = 'CORREO-DEL-TUTOR';
```

### 4. Conectar la app

1. En **Project Settings > API Keys**, copia la URL del proyecto y la clave **publishable** en `config.js`.
2. En GitHub, **Settings > Pages > Deploy from a branch**, rama `main`, carpeta `/ (root)`.

No uses nunca la clave **secret** ni **service_role** en `config.js`: salta todos los permisos.

### 5. Instalar en el iPhone

Abre la dirección en Safari, pulsa **Compartir > Añadir a pantalla de inicio**, abre la app desde ese icono, entra y pulsa **Activar** en el aviso de notificaciones. Hace falta iOS 16.4 o posterior.

## Quién puede hacer qué

| | Intern | Tutor |
|---|---|---|
| Ver todo | Sí | Sí |
| Cambiar días y ajustes | Sí | No |
| Confirmar días | No | Sí |
| Escribir mensajes | Sí | Sí |

Los permisos los aplica la base de datos, no solo la pantalla. Si un día confirmado cambia, el tutor tiene que confirmarlo otra vez.

## Recuperar algo

Todo cambio queda en `privado.historial`. Para ver las versiones de un día, en **SQL Editor**:

```sql
select cuando, op, antes, despues from privado.historial where id = '2026-12-14' order by n;
```

El plan gratis de Supabase pausa el proyecto tras una semana casi sin uso. Los datos se conservan y se reactiva desde su panel.

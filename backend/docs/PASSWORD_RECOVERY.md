# Recuperación de contraseña por correo — aplicación web pública

Estado: **implementado y probado localmente (2026-10-31)**; deshabilitado por omisión
(`PLATFORM_MAIL_MODE=disabled`). No se accedió a producción ni a bases persistentes; sin
commit/push/tag/despliegue. Alcance: cuentas globales `users` que inician sesión en la web
pública. No cubre cuentas de AlgoCrédito Admin (`platform_admin_users`) ni prestatarios sin
credenciales. Producto1.4.8 y schema principal179 sin cambios: **no hay migración nueva**;
la tabla `password_recovery_tokens` (178) ya cubría el contrato.

## Auditoría previa — qué existía y qué faltaba

| Componente | Antes de esta tarea | Ahora |
| --- | --- | --- |
| Token 256 bits, solo SHA-256 en BD, un uso, 30 min, supersede, guarda append-only (178) | Correcto | Reutilizado |
| `POST /api/auth/password-recovery` (202 genérico, envío tras COMMIT, 3/h por cuenta) | Correcto | + tope 10/h por IP, auditoría por empresa |
| `POST /api/auth/password-recovery/complete` (FOR UPDATE, auth_version+1, revoca sesiones, aviso) | Correcto | + motivos vencido/usado/inválido, exige empresa activa |
| Comprobación del enlace antes de pedir la contraseña | **Faltaba** | `POST /api/auth/password-recovery/verify` |
| Interceptor Angular | **Defecto**: rutas tratadas como protegidas; sin sesión no se enviaba la petición (`ACCESS_TOKEN_MISSING`) y volvía a `/acceso`. La pantalla nunca funcionó en el navegador | Rutas públicas, sin credenciales ni DPoP |
| Pantalla `/recuperar-contrasena` | Mínima: sin estados de enlace, política fija en el texto, token en fragmento | Rediseñada (ver abajo) |
| Correo | Solo texto plano, vencimiento como ISO | Texto + HTML (multipart/alternative), español, asunto RFC 2047 |
| SMTP de plataforma (`PLATFORM_SMTP_*`, TLS obligatorio, certificado validado) | Correcto; sin reintento | + un reintento solo ante fallo de red o saludo rechazado |
| Recuperación iniciada por Admin, segregación con reset MFA | Correcto | Reutilizada; recibe la misma plantilla |
| Política de contraseña centralizada (más estricta entre empresas activas) | Correcta | Reutilizada y expuesta a la pantalla vía `/verify` |
| Contraseñas comprometidas (lista de filtradas) | No existe en el sistema | No se añadió (fuera de alcance) |

## Contrato HTTP (sin cambios incompatibles)

Todas bajo `authRateLimiter` (por defecto 20 por IP y ruta cada 15 min), sin sesión,
`Cache-Control: no-store`, `Referrer-Policy: no-referrer` (Helmet y Nginx). Si el correo de
plataforma no está disponible, las tres responden `503 PASSWORD_RECOVERY_UNAVAILABLE` antes de
leer el cuerpo ni generar nada.

| Ruta | Cuerpo | Respuestas |
| --- | --- | --- |
| `POST /api/auth/password-recovery` | `{ email }` | `202` siempre igual, exista o no la cuenta; `400` si el correo es sintácticamente inválido |
| `POST /api/auth/password-recovery/verify` (nuevo) | `{ token }` | `200 { expiresAt, passwordPolicy }`; `400 RECOVERY_TOKEN_INVALID / EXPIRED / USED` |
| `POST /api/auth/password-recovery/complete` | `{ token, password }` | `204`; `422 PASSWORD_POLICY`; `400 RECOVERY_TOKEN_*` |

`RECOVERY_TOKEN_INVALID` cubre token desconocido, manipulado, reemplazado, cuenta desactivada
o sin empresas activas: no revela el estado de la cuenta. Distinguir vencido/usado solo informa a
quien ya posee un token de 256 bits. El token viaja en el fragmento del enlace (`#token=`), que
el navegador no envía al servidor ni en `Referer`; la página lo retira de la URL y del historial
mediante el router y lo envía solo en el cuerpo JSON.

## Seguridad

- Solicitud: responde `202` antes de cualquier consulta; la emisión y el envío ocurren en segundo
  plano después del COMMIT. Cuerpo, cabeceras y tiempo no dependen de que exista la cuenta
  (prueba con SMTP retrasado 800 ms: respuesta inmediata). La cuenta se bloquea `FOR UPDATE`, así
  que solicitudes simultáneas se serializan y el conteo no se adelanta.
- Topes: 3 enlaces/h por cuenta (limita el correo que un tercero puede provocar a una persona),
  10 enlaces/h por IP entre cuentas (frena automatización) y el limitador HTTP por IP y ruta.
  Exceder los topes de BD no cambia la respuesta.
- Consumo: `FOR UPDATE` del token y condición de vigencia; dos envíos simultáneos del mismo
  enlace producen exactamente un `204` y un `RECOVERY_TOKEN_USED`. Un rechazo de política no
  consume el enlace.
- Efectos al completar: nuevo hash bcrypt (12), `password_changed_at`, `must_change_password=false`,
  `auth_version+1` (invalida todas las sesiones y refresh de todas las empresas), los demás
  enlaces vivos quedan `SUPERSEDED`; después del COMMIT se marcan las sesiones `PASSWORD_RECOVERED`,
  se crea `security_notifications` y se audita en cada empresa, y se envía el aviso al titular.
- No cambia MFA, passkeys ni códigos de recuperación: tras recuperar la contraseña el inicio de
  sesión sigue exigiendo el segundo factor que la cuenta o la empresa requieran. No reactiva
  cuentas desactivadas (`users.is_active=false`) ni membresías/empresas inactivas.
- Ningún token en registros, auditoría ni respuestas: solo se guarda su hash; auditoría
  `PASSWORD_RECOVERY_REQUESTED` (nueva, con `delivery` y `expiresAt`) y
  `PASSWORD_RECOVERY_COMPLETED`. Los registros de error de correo llevan etapa y código, nunca
  destinatario, credenciales ni texto del servidor.
- El enlace se construye con el primer origen de `WEB_URL` (HTTPS obligatorio en producción),
  nunca con `Host` de la solicitud. No hay redirecciones configurables.

## Correo de plataforma

`PLATFORM_MAIL_MODE`: `disabled` (omisión), `spool` (solo desarrollo/pruebas; rechazado en
producción) o `smtp`. La recuperación usa el SMTP de plataforma, no el de cada empresa.

| Variable | Uso |
| --- | --- |
| `PLATFORM_MAIL_MODE=smtp` | Activa la entrega |
| `PLATFORM_SMTP_HOST` | Servidor (obligatorio) |
| `PLATFORM_SMTP_PORT` | 587 (STARTTLS, por omisión) o 465 (TLS implícito) |
| `PLATFORM_SMTP_SECURE` | `true` para 465; `false` exige STARTTLS (nunca se envía en claro) |
| `PLATFORM_SMTP_USERNAME` / `PLATFORM_SMTP_PASSWORD` | Credenciales; solo en el archivo de entorno privado (0600), nunca en Git |
| `PLATFORM_SMTP_FROM_EMAIL` | Remitente (obligatorio; con dominio autenticado SPF/DKIM/DMARC) |
| `PLATFORM_SMTP_FROM_NAME` | Nombre visible (omisión `AlgoCrédito`) |
| `WEB_URL` | Origen HTTPS canónico del enlace (ya existente) |

El certificado del servidor se valida siempre contra las CA del sistema. Tiempo de espera 15 s
por conexión y por orden. Reintento: uno solo, tras 750 ms, y únicamente si falla la conexión
por red (`ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, `EHOSTUNREACH`, `ENETUNREACH`, `EAI_AGAIN`)
o el servidor rechaza el saludo; nunca después de autenticarse o enviar datos (podría duplicar
el correo) ni ante un certificado inválido. El resultado (`SENT`/`FAILED`) se guarda en
`delivery_status` y en la auditoría: un fallo SMTP nunca se registra como entrega.

No se usa el outbox de notificaciones: es por empresa y obligaría a guardar el enlace (el
token) en claro en la base. Plantillas: `src/modules/auth/password-recovery-mail.ts`; HTML sin
imágenes, fuentes ni recursos remotos.

## Pantallas

`/recuperar-contrasena` reutiliza el estilo de «Crear una contraseña nueva» y la política
compartida del frontend. Estados: preparando, no disponible, solicitud, solicitud recibida
(mensaje genérico), comprobando enlace, enlace vencido, usado o inválido (con «Solicitar un
enlace nuevo»), error de conexión con reintento, nueva contraseña (requisitos en vivo, mostrar/
ocultar, confirmación, vencimiento visible) y éxito. Detecta un enlace pegado en la misma pestaña
(solo cambia el fragmento). Añade `<meta name="referrer" content="no-referrer">`. Probada en
escritorio, tableta y móvil, claro/oscuro, Chromium y WebKit.

## Admin

Sin cambios de contrato: soporte inicia la recuperación, nunca ve el token ni elige la
contraseña, el correo va a la dirección registrada, se conservan la segregación con el reset MFA
(72 h), el tope 3/h y la auditoría administrativa. La actividad del usuario en Admin incluye ahora
`PASSWORD_RECOVERY_REQUESTED`. Identidades Admin y públicas siguen separadas.

## Activación posterior en producción (procedimiento mínimo)

No ejecutado. Requiere autorización del propietario.

1. Desplegar un paquete construido desde un commit limpio que incluya estos cambios.
2. Preparar el remitente: dominio con SPF, DKIM y DMARC; cuenta SMTP dedicada con TLS.
3. Añadir las claves `PLATFORM_*` (sin la contraseña) a `install.answers` y repetir
   `install.sh --answers …` con `PLATFORM_SMTP_PASSWORD` en el entorno o en el prompt
   oculto; revisar antes con `--dry-run`. El instalador las valida, las escribe en el
   entorno privado del API (`deployment/env/app.env.j2`) y reinicia el servicio. Detalle
   en `deployment/OPERACION.md`. `WEB_URL` ya es el dominio HTTPS público. Alternativa sin
   reinstalar: editar el archivo de entorno y reiniciar el API; `update.sh` lo conserva y
   una reinstalación posterior conserva lo que encuentre.
4. Comprobar `GET /api/platform/config` → `passwordRecoveryEnabled: true` y que aparezca
   «¿Olvidaste tu contraseña?» en `/acceso`.
5. Prueba con una cuenta propia de soporte: solicitar, recibir, abrir el enlace, cambiar,
   confirmar `delivery_status='SENT'`, sesión anterior cerrada y MFA exigido.
6. Para desactivar: `PLATFORM_MAIL_MODE=disabled` y reiniciar; las rutas vuelven a `503` y los
   enlaces pendientes no pueden completarse.

## Validación (2026-10-31)

Backend 1137 PASS/0 FAIL/223 SKIP; PostgreSQL completo 1414 PASS/0 FAIL/2 SKIP (raíces Admin, ejecutadas aparte 32/32); recuperación focal 11/11; frontend 1547/1547; E2E Chromium 3/3 y WebKit 3/3. Detalle en [TESTING](../../docs/TESTING.md#recuperación-pública-de-contraseña--2026-10-31).

## Riesgos y pendientes

- Instalador y plantilla configuran `PLATFORM_*` desde 2026-10-31 (`platform-mail-install.test.sh`);
  sin contraseña SMTP en `install.answers` ni en la salida. El panel Admin conserva su propio
  entorno (`admin-deploy.sh --smtp-host`), que no se sincroniza con el público.
- Entregabilidad real (SPF/DKIM/DMARC, reputación, carpeta de no deseado): no verificada.
- Sin verificación de contraseñas filtradas (no existe en el sistema).
- Los topes de la base son por proceso/base, no un antispam global; un atacante distribuido
  puede pedir hasta 3 correos/h por cuenta conocida.
- El aviso de cambio completado y la limpieza por empresa ocurren tras el COMMIT; si fallan,
  se registra el error, pero `auth_version` ya invalidó las sesiones.
- `ADMIN_PASSWORD_RECOVERY_MINUTES` puede fijar otra vigencia para enlaces iniciados desde Admin;
  la pantalla pública informa la hora real devuelta por `/verify`.

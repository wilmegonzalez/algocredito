# Passkeys / WebAuthn — implementación y validación

Actualizado: 2026-10-05. Producto **1.3.13**, schema **146**.

**PASSKEY AUTHENTICATION READY.** Validación local; no certificación de
producción. Sin commit, push, tag ni deploy. Se continúa la auditoría inicial
2026-10-04, sin repetirla: sus 37 pruebas de autenticación permanecen como
evidencia histórica. La autorización explícita permite schema146 y metadatos
compartidos no financieros bajo la política semántica corregida.

## A. Arquitectura anterior

Se reutilizan identidad global `users`, memberships por empresa, password
bcrypt, TOTP/recovery por membership, `auth_sessions`, refresh rotativo,
JWT/DPoP, cookies, controles Origin/Fetch-Metadata, autorización, permisos,
sucursales, horarios y auditoría existentes. `mfa_verified_at` por sí solo no
identificaba el factor usado; las sesiones antiguas no se recertifican como
fuertes a partir de esa fecha. Referencias: [MFA TOTP](MFA_TOTP.md) y
[sesiones DPoP](SEGURIDAD_SESIONES_DPOP.md).

## B. Arquitectura final

Dos caminos de autenticación conviven:

- Password + TOTP: flujo existente, con procedencia del factor persistida.
- Passkey + UV verificado criptográficamente: identidad global → memberships
  autorizadas → la misma transacción de sesión/refresh y política DPoP.

El módulo `backend/src/modules/passkeys/` incorpora ceremonias y gestión;
`passkeys.login.ts` integra el `createSession` existente. No hay otro pool,
RBAC, mecanismo de recuperación ni sistema de sesiones. La autenticación no
concede acceso a empresas: se vuelven a validar membership, empresa, horario,
política de sesión, permisos y restricciones existentes. El callback
`beforeSessionIssue` consume la prueba validada dentro de la transacción que
crea la sesión. La selección inicial de empresa conserva esa prueba y no exige
password/TOTP después de un login passkey válido. El cambio de organización
posterior desde una sesión conserva su workflow sensible existente; no se
refactorizó esa operación separada.

La respuesta normal de sesión añade `authentication` opcional y tipado:
`method`, `phishingResistant`, `strongAuthenticatedAt`, `strongAuthMethod`.
Sus valores proceden de PostgreSQL, nunca de claims arbitrarios del cliente.
Login, consulta y refresh conservan esa procedencia.

## C. WebAuthn configuration

| Parámetro | Configuración efectiva |
| --- | --- |
| RP ID | Hostname de `config.WEB_ORIGINS`, derivado de `WEB_URL` configurado en backend |
| Producción prevista | Origin `https://credito.algoback.com`; RP `credito.algoback.com` |
| Desarrollo por defecto | Origin `http://localhost:4200`; RP `localhost` |
| Validación de configuración | HTTPS; excepción HTTP exclusivamente localhost; todos los origins del mismo RP |
| Nombre RP | AlgoCrédito |
| residentKey | `required` |
| userVerification | `required` en options y verificación backend |
| attestation | `none` |
| attachment | Sin restricción; no se impone plataforma ni fabricante |
| Algoritmos | ES256 (-7), RS256 (-257), catálogo único usado al generar y verificar |
| Tiempo del navegador | 60 segundos; challenge backend 300 segundos |
| Identificador WebAuthn | UUID global del usuario en 16 bytes opacos y estables; no email |
| Bibliotecas fijadas | `@simplewebauthn/server` 14.0.3; `@simplewebauthn/browser` 14.0.0 |

No se confía en Host, Origin ni X-Forwarded-Host para construir el RP/allowlist.
AlgoBack no es el RP de login. No se necesita un secreto WebAuthn adicional.
La biblioteca realiza parsing CBOR/COSE, validación y firmas;
[documentación oficial](https://simplewebauthn.dev/docs/packages/server).
WebAuthn es un estándar [W3C](https://www.w3.org/TR/webauthn-3/), no un RFC
propio. FIDO2/CTAP pertenece al ecosistema FIDO.

## D. Modelo de datos

Schema146 añade exclusivamente autenticación:

| Entidad | Datos y controles |
| --- | --- |
| `user_passkeys` | UUID, FK a users, RP ID, credential ID único global, public key, sign_count uint32, transports, BE/BS, AAGUID opcional, nombre1–80, created/updated/last-used/revoked |
| `webauthn_challenges` | UUID, purpose REGISTER/LOGIN/STEP_UP/SELECT, challenge único aleatorio, RP, thumbprint DPoP, usuario/sesión/auth_version/credencial cuando aplica, verified/expires/consumed/created |
| `auth_sessions` | Añade auth_method, phishing_resistant, strong_authenticated_at, strong_auth_method y passkey_id; CHECKs de coherencia; registros antiguos LEGACY |

Credential ID sigue único después de revocación. Constraints impiden BS sin
BE, contadores fuera de rango, bindings incompatibles de ceremonies y
phishing_resistant sin sesión PASSKEY/MFA/credencial. Índices de credenciales
activas y vencimiento. El máximo **4 activas por identidad global** se comprueba
server-side bajo lock de `users`, tanto en options como al persistir; dos
registros concurrentes no pueden sobrepasarlo. Error409
`PASSKEY_LIMIT_REACHED` para la quinta.

Las nuevas tablas pertenecen a identidad global, como `users`, y no tienen
tenant ni RLS artificial. PUBLIC carece de privilegios; API identifica al
propietario desde sesión verificada. El rol runtime obtiene sus grants por el
mecanismo oficial existente. `auth_sessions`, memberships y restantes tablas
tenant conservan RLS/FORCE RLS; no se concede BYPASSRLS. No se guarda private
key, PIN ni biometría.

## E. Registration ceremony

1. Sesión vigente con DPoP y password-change resuelto.
2. Primera passkey: reautenticación explícita password + TOTP válido; exige
   TOTP habilitado. Recovery, password-only y una fecha MFA sin procedencia no
   autorizan bootstrap. Una passkey existente con UV permite gestión posterior.
3. Backend comprueba autenticación fuerte de los últimos300 segundos, bajo
   lock; genera options discoverable y challenge asociado a usuario/sesión/DPoP.
4. Navegador ejecuta `startRegistration`; el autenticador guarda la clave privada.
5. Backend consume challenge de un uso y verifica tipo, firma/attestation,
   challenge, RP/origin y UV con la biblioteca. `crossOrigin` se rechaza.
6. Transacción vuelve a comprobar usuario/auth_version, freshness y máximo4;
   persiste credencial y `PASSKEY_REGISTERED` en auditoría existente.

Un fallo de verificación consume la ceremonia; el retry empieza con options
nuevas. La reautenticación TOTP conserva bloqueo/replay y persiste intentos
fallidos del mecanismo existente. Un código recién usado en login no se
reutiliza: puede ser necesario esperar el siguiente intervalo TOTP.

## F. Authentication ceremony

1. Options anónimas sin username; prueba inicial DPoP de la clave del navegador.
2. Autenticador selecciona credential discoverable y realiza UV.
3. Backend consume challenge ligado a DPoP; resuelve credential→usuario global
   activo, verifica userHandle, challenge, origin, RP, firma, UV y metadata BE/BS.
4. Lock usuario→credencial serializa verificación/contador y revocación;
   persiste último uso y prueba SELECT de un uso, vigente300 segundos.
5. Si hay varias empresas, emite el selection token existente firmado y ligado
   a esa prueba. El cliente elige una empresa; no decide usuario, rol ni tenant
   efectivo. Una empresa ajena se rechaza.
6. Antes de crear sesión, dentro de su transacción existente, revalida
   credencial activa, auth_version, DPoP, vigencia y memberships; consume SELECT.
7. Sesión normal `PASSKEY`, MFA satisfecho, `phishingResistant=true`; sin
   password ni TOTP adicionales. `LOGIN_SUCCESS` reutiliza el registro existente
   posterior a la emisión de sesión; no se presenta como un audit atómico nuevo.

Replay y emisión concurrente consumen una sola prueba. Una revocación
serializada después de emitir sesión invalida su auth_version; serializada
antes impide emitirla. Refresh/cookies/DPoP siguen el contrato existente.

## G. Synced vs device-bound

Se aceptan ambas categorías sin filtro de attachment/proveedor. BE es estable;
BS puede cambiar y se actualiza. Transports, AAGUID opcional y contador se
almacenan, pero no acreditan fabricante, proveedor de sincronización ni posesión
de hardware certificado. UI usa metadata de respaldo con lenguaje prudente.

Para device-bound se conserva la política de contador de la biblioteca. Para
BE=true no se exige monotonicidad que una sincronización legítima puede romper:
la biblioteca verifica firma/challenge/RP/origin/UV con contador previo0; la DB
retiene el máximo observado. Contador0 puede ser válido. Un contador no
creciente tras un valor positivo se señala como `PASSKEY_COUNTER_ANOMALY`, en
login y step-up; no basta para acusar clonación ni se ignora la firma.

## H. MFA semantics

Password + TOTP satisface MFA existente y registra `PASSWORD_TOTP`. Recovery
registra `PASSWORD_RECOVERY_CODE` y no autoriza el primer enrolamiento. Passkey
con UV verificado satisface MFA sin encadenar otra contraseña/TOTP: método
`PASSKEY`, fecha MFA y procedencia fuerte server-side. Presencia sin UV falla.
La fecha de recent-auth caduca independientemente de la duración de la sesión.

Este modelo usa autenticación criptográfica con verificación local;
[NIST SP800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) describe sus
propiedades. No se afirma una certificación AAL ni AAL3 por tener UV.

## I. Seguridad y contratos HTTP

Prefijo: `/api/auth/passkeys`.

| Método/ruta | Frontera |
| --- | --- |
| POST `/login/options`, `/login/verify` | Anónimo; DPoP inicial, Origin/Fetch-Metadata y rate limiter existentes |
| GET `/` | Sesión normal; solo credenciales activas propias, resumen sin key/credential ID/challenge |
| POST `/reauthenticate` | Password + TOTP; sesión propia; recent-auth server-side |
| POST `/registration/options`, `/registration/verify` | Sesión + reciente autenticación fuerte + máximo4 |
| POST `/step-up/options`, `/step-up/verify` | Sesión + assertion propia UV ligada a la sesión/DPoP |
| PATCH `/:id` | Propiedad y recent-auth; nombre validado |
| DELETE `/:id` | Propiedad, recent-auth, método restante seguro e invalidación global de sesiones |

Las rutas gestionadas usan `requireAuth` y `requirePasswordChangeResolved`.
Intercepción Angular rota DPoP al iniciar options anónimas y conserva esa misma
clave al verificar; no envía access token en esos dos endpoints. Gestión usa
JWT/DPoP normales. No se relajan CORS, CSP, cookies ni defensa CSRF.

Challenge consumido por UPDATE atómico, propósito/TTL/binding comprobados,
verificación obligatoria backend, usuario obtenido de credencial y
revalidación transaccional. Errores de credencial desconocida, firma y
revocación no enumeran identidades. Esquemas limitan tamaño y coherencia
id/rawId/userHandle. La auditoría registra IDs internos/eventos/métodos, nunca
assertions, claves privadas, contraseñas, OTP, tokens o DPoP completos. Denegaciones
gestionadas registran `PASSKEY_OPERATION_DENIED`; fallos anónimos usan un
mensaje constante. El rate limiter sigue siendo por proceso; no se atribuye
protección distribuida que no existe.

## J. Management

Mi perfil, sección de segundo factor: passkeys, nombres editables, fechas,
metadata de respaldo, añadir, renombrar y eliminar. Máximo4 comunicado por API.
Primera passkey requiere password/TOTP; posteriores pueden confirmar con UV.
Botón principal **Entrar con passkey** en acceso. Soporte y contexto seguro
comprobados; errores legibles, loading termina, doble-click bloqueado y retry
con ceremonia nueva. Tokens y material sensible no se persisten en UI.

### J.1 Experiencia de gestión (2026-10-05)

Rediseño solo de frontend; la política backend no cambia. La pantalla
principal muestra descripción, resumen `N de 4 passkeys`, la acción principal
**Agregar passkey** y una tarjeta por credencial (nombre, tipo declarado por el
autenticador, creada, último uso) con menú `⋯` (Renombrar / Eliminar). No
muestra contraseña, TOTP ni confirmaciones hasta que una acción las necesita.
Con cero passkeys, estado vacío con **Agregar tu primera passkey**; con cuatro,
el botón queda deshabilitado y se explica el límite antes de empezar.

La confirmación reciente es un componente reutilizable
(`features/auth/components/identity-confirmation.component.ts`): passkey como
opción principal y contraseña + TOTP plegada; para la primera passkey solo
contraseña + TOTP, como exige el backend. Agregar: confirmar identidad → nombre
→ ceremonia (“Esperando tu passkey…”). Renombrar y eliminar piden confirmación
solo si no hubo una en esta pantalla dentro de la ventana; si el backend
responde `PASSKEY_RECENT_AUTH_REQUIRED`, se vuelve a pedir y se retoma la
acción. Eliminar mantiene diálogo destructivo previo, cierre de todas las
sesiones y vuelta al acceso. Éxitos y errores van al toast existente; los
errores de API y navegador se traducen sin texto técnico ni términos MFA/UV.

Defecto previo corregido en el interceptor: un 401 por credencial rechazada en
`/auth/passkeys/reauthenticate` (`PASSKEY_STRONG_AUTH_REQUIRED`,
`REAUTHENTICATION_FAILED`) o `/auth/passkeys/step-up/verify`
(`PASSKEY_VALIDATION_FAILED`) se trataba como sesión caducada: refrescaba,
repetía el intento y cerraba la sesión por un error al teclear. Ahora se
devuelve al diálogo. Cualquier otro 401, incluso en esas rutas, conserva el
refresco y el cierre de sesión existentes.

Revocar conserva fila/fecha y auditoría, comprueba otra passkey activa o
fallback password + TOTP activo de la membership actual y sin password reset
pendiente. Incrementa `users.auth_version`: invalida todas las sesiones y
pruebas pendientes, incluso en otras empresas, sin bypass RLS. UI advierte y
vuelve al acceso. El login con la credencial revocada falla. Renombrar no
cambia credential ID ni propiedad.

## K. Recovery

Se conserva password/TOTP/recovery codes actuales; no se crea email-only
recovery ni un sistema paralelo. Recovery code puede restablecer acceso según
el contrato existente, pero no sustituye TOTP fuerte para registrar la primera
passkey. Mantener varios métodos evita depender de un solo dispositivo.

Perder todos los factores del propietario sigue sujeto a la deuda de
recuperación reforzada documentada en `MFA_TOTP.md`; passkeys no introduce un
bypass administrativo. Credenciales son globales y TOTP por membership: un
reset MFA de una membership no borra passkeys ni su historial global.

## L. Tests y evidencia ejecutada

Entorno aislado: Node24.18.0, PostgreSQL17, macOS27.0.1; datos sintéticos y roles
NOSUPERUSER/NOBYPASSRLS. Sin .env ni bases existentes/productivas.

| Validación | Resultado |
| --- | --- |
| Biblioteca, ES256/RS256 y configuración | PASS3 unit; verificación criptográfica real |
| Registration/authentication/MFA/management/negative/concurrency | PASS25 PostgreSQL (24 subcasos + raíz), servicio/API/DPoP reales |
| Navegador API/PG reales | PASS1 escenario: password+TOTP, enrolar, login UV passwordless, renombre, refresh y revocación |
| Authorization | PASS en la suite PG:401 anónimo, DPoP ausente401, Origin403, usuario/empresa ajenos rechazados, rol cliente rechazado, selection replay401 |
| Backend completo | PASS956;0 FAIL;158 SKIP JUSTIFICADO:157 raíces PostgreSQL ejecutadas por separado y1 revisión Dart sin proyecto móvil |
| PostgreSQL completo | Última ejecución:517 PASS,1 FAIL,0 SKIP;99 archivos. Ejecución previa:518/518 PASS; diferencia temporal descrita abajo |
| Frontend completo | PASS1118/1118;0 FAIL;8 pruebas nuevas de tarjeta y1 de binding DPoP |
| Typechecks backend/app/spec | PASS |
| Builds backend/frontend producción | PASS |
| Upgrade145→146/repetición/grants | PASS; snapshot de estructuras preexistentes equivalente salvo columnas de autenticación |
| Baseline146 / fresh-install DB / migration matrix | PASS; historia canónica, pg_restore real, checksums y verifies |
| Shell syntax y git diff --check | PASS |
| Backend audit dependencias producción | PASS;0 vulnerabilidades reportadas |
| Frontend architecture gate | FAIL heredado: explicit-any en financial-reporting.models.ts:36; no se toca core protegido por limpieza |
| Frontend audit dependencias producción | FAIL heredado: router22.1.7, advisory HIGH limitado a SSR; no hay SSR en esta SPA |

El fallo de la última suite completa está en
`backend/test/postgres-weekly-late-fee-flow.test.ts:561`: expected1010n,
actual1162n al cambiar zona operativa UTC-12→UTC+14 antes de12:00 UTC. Esa
sensibilidad temporal ya estaba documentada en PROJECT_STATE; este test y su
motor financiero permanecen sin cambios. No se relajó la assertion, no se
omitió el caso y no se cambió el reloj del equipo. Las suites P0 y los25 casos
passkeys pasan. La evidencia anterior518/518 no convierte el fallo actual en
PASS; la última ejecución completa se clasifica **FAIL** por ese caso ajeno a
passkeys. Resolver la fragilidad del fixture protegido requiere un alcance
específico autorizado; no hay evidencia de una regresión causada por schema146.

El [advisory oficial Angular](https://github.com/angular/angular/security/advisories/GHSA-ff3f-86qr-9cv3)
excluye aplicaciones puramente cliente. El despliegue actual es SPA estática;
no se afirma un audit limpio ni se actualiza Angular fuera de alcance. Evaluar
actualización compatible como mantenimiento separado y antes de introducir SSR.

Pruebas negativas incluyen UV ausente, firma/RP/origin/crossOrigin/userHandle
inválidos, expiración, replay, DPoP distinto, credential desconocida/revocada,
bootstrap débil, recent-auth vencido, editar otro usuario, fifth key concurrente,
revocación concurrente con emisión y selección inicial multiempresa sin TOTP.
Autenticadores de fixture firman con claves efímeras; no mockean el verificador.

Comandos canónicos desde raíz (dependencias instaladas):

```sh
(cd backend && npm run test:build && npm run build)
bash deployment/tests/postgres-complete.test.sh
(cd frontend && npm run typecheck && npm run typecheck:spec)
(cd frontend && npm test -- --watch=false --browsers=ChromeHeadless)
(cd frontend && npm run build -- --configuration production)
bash deployment/tests/passkeys-browser.test.sh
bash deployment/tests/upgrade-145-146.test.sh
bash deployment/tests/migration-matrix.test.sh
bash deployment/tests/fresh-install.test.sh
git diff --check
```

El runner navegador necesita Chrome instalado, CLI PostgreSQL17, Node24,
dependencias backend/frontend, Python3, sha256sum y build frontend. Crea un
cluster desechable y API localhost; habilita harness únicamente con
`APP_PASSKEY_E2E=1`, localhost y `algocredito_test`. No es un endpoint productivo.
No genera traces/videos/storageState que guarden tokens.

## M. Schema

Antes145 → después146. Nueva migration/preflight/verify `*_146_passkeys.sql`.
`EXPECTED_SCHEMA_VERSION=146`. Baseline generado por historia canónica, no una
DB operativa; manifest, backup.version y checksum reales. Artifact local
`database/algocredito_baseline_v146.backup` queda ignorado como los backups
existentes; no se fuerza su inclusión en Git. El próximo empaquetado lo usa
según el mecanismo vigente. SHA256 del archivo:
`6c78762cc6df41e7682743b7e32d46a749d822803425d61226c1308f62316ebe`.

Producto1.3.13 permanece. Sin release commit nuevo ni artefacto de producción
certificado en esta tarea. Migrations145 y anteriores inmutables e intactas.

## N. Financial Core

**FINANCIAL CORE PROTECTED — SEMÁNTICA NO MODIFICADA.**

Regresiones: P0-1 **21/21**, P0-2 **149/149**, P0-3 **200/200**, P0-4 **31/31**
PASS. No se editaron sus fuentes ni assertions. Snapshot completo del schema
preexistente, excluyendo únicamente `auth_sessions` extendida, equivalente
antes/después del upgrade146 repetido. La regresión amplia incluye RLS/concurrencia; su fallo temporal conocido se
reporta explícitamente en L y no se presenta como PASS global. Metadata global y hooks de autenticación son
cambios no financieros autorizados por política; no se reconstruyen Loans,
Payments, Cash ni Accounting.

Los cambios de billing UI ya existentes se preservan. Dos specs de UI se
alinearon únicamente a los textos previamente aprobados; no se cambian reglas
de billing ni se relajan controles financieros.

## O. Compatibilidad probada

Browser **Google Chrome154.0.8037.97**, OS **macOS27.0.1**, autenticador
**virtual CTAP2.1 USB**, resident/discoverable y UV, mediante CDP en navegador
real y aplicación compilada. No demuestra biometría ni llaves físicas.

Fixtures de protocolo verifican device-bound/synced, ES256/RS256, BE/BS y
contador; no prueban sincronización real iCloud/Google ni transporte externo.
Safari, Firefox, Windows Hello, iOS/Android y dispositivos físicos:
**NO EJECUTADO**. Smoke sobre dominio/configuración de producción:
**NO EJECUTADO**. Esos límites no se convierten en PASS.

## P. Defectos y pendientes

- P0/P1 demostrados abiertos de esta implementación: **0** en alcance probado.
- P2: Conditional UI opcional pendiente; botón explícito funciona. Rate limiter
  distribuido y recuperación reforzada sin factores conservan su deuda previa.
- P2 heredado: prueba semanal de mora dependiente de hora UTC (última suite
  PG517 PASS/1 FAIL, sin cambios al core); architecture gate frontend por
  explicit-any y mantenimiento
  Angular frente al advisory SSR descrito. No introducir SSR sin resolverlo.
- Externos: pruebas con plataformas/dispositivos físicos y smoke post-deploy
  HTTPS/RP/origin. Los bloqueadores operacionales de producción previos
  (backup operativo/restore y release limpio) continúan separados.

### Archivos y clasificación del cambio

**NUEVO:** módulo passkeys; schemas146; helpers/tests unit/PG/navegador;
runner upgrade/browser; servicio Angular y tarjeta passkeys. No había capacidad
WebAuthn reutilizable en la auditoría inicial.

**REUTILIZADO/MEJORADO:** auth-flow/auth-session/login/mfa para provenance y
prueba transaccional; auth.routes; clasificación audit; auth.page, interceptor,
profile.page y modelos/etiquetas. Metadata schema/baseline y documentación
canónica actualizadas; dependencias fijadas con lockfiles. Dos specs billing
solo ajustan copy existente. Nada del Financial Core certificado se modifica.

## Q. Veredicto

**PASSKEY AUTHENTICATION READY.** UV obligatorio y validado backend; login sin
password/TOTP adicional; password+TOTP preservado; múltiples credenciales y
máximo4 atómico; synced/device-bound aceptadas; negativos verdes; Financial
Core intacto. No significa **READY FOR PRODUCTION**.

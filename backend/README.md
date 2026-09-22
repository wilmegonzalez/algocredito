# AlgoCredito Backend

API REST multiempresa construida con Node.js, Express, TypeScript y PostgreSQL.
Este proyecto contiene únicamente el backend.

## Arquitectura

El backend está organizado por dominio. Los endpoints públicos permanecen
iguales; la reorganización es interna y no requiere cambios en Angular ni en
una futura aplicación móvil.

La visión, los límites entre dominios, la habilitación por modalidad/tenant/plan
y el roadmap incremental están en
[`docs/ARQUITECTURA_PLATAFORMA.md`](docs/ARQUITECTURA_PLATAFORMA.md).
Las reglas de trabajo para todo el repositorio están en
[`../../AGENTS.md`](../../AGENTS.md).

```text
src/
├── app.ts
├── server.ts
├── core/
│   ├── config/environment.ts
│   ├── database/
│   │   ├── connection.ts
│   │   ├── migration-check.ts
│   │   ├── repository.ts
│   │   ├── retention.service.ts
│   │   └── security-check.ts
│   ├── http/
│   │   ├── error.middleware.ts
│   │   └── request-context.ts
│   └── security/
│       ├── auth.middleware.ts
│       ├── http-security.middleware.ts
│       └── permissions.ts
├── modules/
│   ├── auth/
│   ├── sessions/
│   ├── mfa/
│   ├── users/
│   ├── roles/
│   ├── schedules/
│   ├── profile/
│   ├── companies/
│   ├── platform/
│   ├── subscriptions/
│   ├── customers/
│   ├── documents/
│   ├── products/
│   ├── loans/
│   ├── contracts/
│   ├── guarantees/
│   ├── workouts/
│   ├── financial-operations/
│   ├── payments/
│   ├── receipts/
│   ├── collections/
│   ├── portfolio-aging/
│   ├── portfolio-management/
│   ├── collection-goals/
│   ├── portfolio-rates/
│   ├── geolocation/
│   ├── notifications/
│   ├── reports/
│   ├── dashboard/
│   ├── search/
│   └── audit/
└── shared/
    ├── date-time.ts
    ├── types.ts
    ├── utils.ts
    └── http/
```

Cada módulo HTTP mantiene las capas `*.routes.ts`, `*.controller.ts`,
`*.service.ts` y `*.repository.ts`. Las rutas solo declaran método, URL,
middlewares y controlador; los controladores delegan en servicios; los
servicios coordinan los casos de uso; los repositorios centralizan el acceso
al pool y las transacciones con contexto RLS. Los esquemas Zod con entrada
propia del dominio se exponen mediante `*.schemas.ts`.

`app.ts` construye Express y permite probar la composición sin iniciar el
proceso. `server.ts` se ocupa únicamente del arranque, comprobaciones de base
de datos, retención y cierre ordenado.

La prueba `test/architecture.test.ts` protege estos límites, confirma que no
queden handlers ni SQL dentro de rutas/controladores y conserva el inventario
de operaciones HTTP.

La segmentación y asignación de cartera se documenta en
[`docs/GESTION_CARTERA.md`](docs/GESTION_CARTERA.md).
Las metas mensuales, su corte inicial y los ajustes posteriores al cierre se
documentan en [`docs/METAS_COBRO.md`](docs/METAS_COBRO.md).
La captura puntual y consentida de ubicaciones se documenta en
[`docs/GEOLOCALIZACION.md`](docs/GEOLOCALIZACION.md). Está deshabilitada por
defecto y no interpreta una coordenada como prueba automática de residencia.

## Requisitos

- Node.js 24 o superior
- npm
- Una base PostgreSQL restaurada desde el paquete `algocredito-database`

## Configuración

```bash
npm install
cp .env.example .env
```

Edita `.env`:

```env
NODE_ENV=development
DEPLOYMENT_MODE=CLOUD
TENANCY_MODE=MULTI_TENANT
PORT=3000
DATABASE_URL=postgresql://algocredito:TU_CLAVE@localhost:5432/algocredito
DB_POOL_MAX=20
DB_CONNECTION_TIMEOUT_MS=5000
DB_STATEMENT_TIMEOUT_MS=15000
DB_SSL=disable
DB_SSL_REJECT_UNAUTHORIZED=true
JWT_SECRET=coloca-una-clave-muy-larga-y-segura
JWT_EXPIRES_IN=8h
ACCESS_TOKEN_EXPIRES_IN=5m
APP_DISPLAY_NAME=AlgoCredito
APP_SLUG=algocredito
JWT_ISSUER=algocredito-api
JWT_AUDIENCE=algocredito-web
JWT_COOKIE_NAME=algocredito_session
JWT_COOKIE_MAX_AGE_MS=28800000
REFRESH_COOKIE_NAME=algocredito_refresh
REFRESH_COOKIE_MAX_AGE_MS=28800000
DPOP_PROOF_MAX_AGE_SECONDS=60
REFRESH_TOKEN_PEPPER=coloca-otro-secreto-independiente
COOKIE_SECURE=false
COOKIE_SAME_SITE=strict
WEB_URL=http://localhost:4200
TRUST_PROXY=false
FILE_STORAGE_ROOT=./var/private-files
MAX_UPLOAD_BYTES=10485760
MALWARE_SCANNER=disabled
CLAMAV_CONFIG_PATH=/etc/clamav/clamd.conf
CLAMAV_DATABASE_PATH=/var/lib/clamav
CLAMAV_MAX_SIGNATURE_AGE_HOURS=72
MALWARE_SCAN_TIMEOUT_MS=30000
```

Para una instalación de una sola empresa usa
[`docs/MODOS_DE_DESPLIEGUE.md`](docs/MODOS_DE_DESPLIEGUE.md). La modalidad,
tenant fijo y token de configuración inicial solo existen en el backend.

`WEB_URL` acepta varias direcciones separadas por comas.
En producción `MALWARE_SCANNER=clamdscan` es obligatorio y
`FILE_STORAGE_ROOT` debe apuntar a un volumen privado fuera de cualquier
directorio servido por HTTP. `CLAMAV_SOCKET` puede omitirse para detectarlo
desde `CLAMAV_CONFIG_PATH`; la instalación Debian lo detecta y fija
automáticamente. Consulta
[`docs/DOCUMENTOS_CONTRATOS_DESEMBOLSOS.md`](docs/DOCUMENTOS_CONTRATOS_DESEMBOLSOS.md).

### API interna Control Plane

En despliegue `CLOUD`, habilitar explícitamente `INTERNAL_PLATFORM_API_ENABLED`
y configurar `INTERNAL_PLATFORM_CLIENT_ID`, `INTERNAL_PLATFORM_CURRENT_KEY_ID`,
`INTERNAL_PLATFORM_CURRENT_SECRET` y expiración. Client ID, key ID y secreto
deben coincidir con `APP_INTERNAL_*` del Control Plane. API escucha en
este mismo backend (`PORT`, por defecto `3000`) bajo `/internal/platform`; no
usa CORS ni credenciales de usuario, solo firma HMAC machine-to-machine.

Si estás actualizando una versión anterior, antes de iniciar esta API ejecuta
`algocredito_upgrade_002.sql`, `algocredito_upgrade_003_security.sql`,
`algocredito_upgrade_004_roles_permissions.sql` y
`algocredito_upgrade_005_password_controls.sql` y
`algocredito_upgrade_006_principal_prepayments.sql` y
`algocredito_upgrade_007_audit_center.sql` y
`algocredito_upgrade_008_profile_company_policies.sql` y
`algocredito_upgrade_009_audit_retention.sql` y
`algocredito_upgrade_010_trial_currency_history.sql` y
`algocredito_upgrade_011_session_policies.sql` y
`algocredito_upgrade_012_revocable_jwt_sessions.sql` y
`algocredito_upgrade_013_client_approval_mobile_collections.sql` y
`algocredito_upgrade_014_reusable_access_schedules.sql` y
`algocredito_upgrade_015_payment_dates_and_receipts.sql` y
`algocredito_upgrade_016_dpop_bound_sessions.sql` y
`algocredito_upgrade_017_legacy_payment_receipts.sql` y
`algocredito_upgrade_018_financial_integrity_and_payment_voids.sql`,
`algocredito_upgrade_019_role_tenant_isolation.sql`,
`algocredito_upgrade_020_admin_payment_void_permission.sql` y
`algocredito_upgrade_021_totp_mfa.sql` desde el paquete de base de datos.
Antes de `algocredito_upgrade_022_identity_clients_trial_limits.sql`, ejecuta
`algocredito_preflight_022_identity_clients_trial.sql`. No se inventan
usernames para cuentas existentes.
Después ejecuta `algocredito_preflight_023_documents_contracts_disbursement.sql`
y `algocredito_upgrade_023_documents_contracts_disbursement.sql`.
Finalmente ejecuta `algocredito_preflight_024_deployment_usernames.sql`,
completa manualmente cada username pendiente y aplica
`algocredito_upgrade_024_deployment_usernames.sql`.
La actualización 006 distingue los pagos de cuota de los abonos a capital y
permite recalcular el plazo o el monto de la cuota. La actualización 007
habilita el centro de auditoría y el permiso `audit.view`.
La actualización 008 habilita el perfil autogestionado, los datos de empresa,
los requisitos de clientes y las políticas de préstamos.
La actualización 009 establece una retención de auditoría de 30 días.
La actualización 010 aplica el vencimiento real de la prueba de 14 días y
guarda la moneda original en cada préstamo y pago.
La actualización 011 agrega el máximo de sesión empresarial, la preferencia
individual y el horario semanal de acceso.
La actualización 012 agrega sesiones JWT revocables y la administración de
dispositivos activos.
La actualización 013 agrega aprobación de clientes, asignación de cartera y
pagos idempotentes preparados para sincronización móvil.
La actualización 014 centraliza los horarios reutilizables, asignaciones,
excepciones temporales y el bypass de administradores autorizado únicamente
por el propietario.
La actualización 015 agrega fechas de pago estrictas, saldos anterior/posterior
y snapshots de recibos. El PDF se regenera desde los datos persistidos mediante
`GET /api/payments/:id/receipt.pdf`.
La actualización 016 reemplaza la cookie JWT reutilizable por access tokens
cortos, refresh tokens rotativos y sesiones vinculadas mediante DPoP. Revoca
las sesiones antiguas para exigir un inicio limpio con una clave P-256.
La actualización 017 habilita visualización, impresión y PDF para pagos
anteriores sin snapshot, identificándolos como recibos reconstruidos y sin
inventar distribución contable o saldos históricos ausentes.
La actualización 018 añade snapshots financieros previos a cada cobro, filtra
los saldos por pagos confirmados y habilita la anulación transaccional del
último pago, conservando el pago y su recibo como `VOIDED`.
La actualización 021 incorpora MFA TOTP por membresía, política obligatoria
por empresa, desafíos de preautenticación vinculados a DPoP, recovery codes de
un solo uso y la marca `mfa_verified_at` en la sesión definitiva.
La actualización 022 agrega `username` global, índices únicos normalizados
para correo y username, documentos de cliente aislados por tenant y el libro
inmutable `trial_loan_usage`. El login acepta correo o username y mantiene el
mensaje genérico `Credenciales inválidas.`; las operaciones administrativas
devuelven conflictos específicos con estado HTTP 409. El límite de prueba
cuenta todos los préstamos creados durante la ventana de prueba sin importar
su estado posterior.
La actualización 023 agrega archivos privados versionados, documentos de
identidad, plantillas y contratos inmutables, y separa aprobación,
documentación y desembolso. El cronograma, intereses y saldo desembolsado solo
se activan cuando `POST /api/loans/:id/disburse` confirma el desembolso real.
La actualización 024 vuelve obligatorio el username normalizado, bloquea
nombres reservados y conserva unicidad global. Se detiene ante cualquier
conflicto y no renombra ni elimina cuentas.

Después de actualizar la base y el backend, los usuarios que tuvieran la
aplicación abierta deben iniciar nuevamente. Los access tokens anteriores se
invalidan; el nuevo access token queda solo en memoria y el refresh token se
entrega en una cookie `HttpOnly`.

## Ejecución

Desarrollo:

```bash
npm run dev
```

Producción:

```bash
npm run build
npm start
```

La API estará en `http://localhost:3000/api` y la comprobación de estado en
`http://localhost:3000/api/health`.

`GET /api/loans/:id` devuelve el expediente completo del préstamo: resumen,
cuotas, saldo por cuota y el historial de pagos con sus asignaciones. El
endpoint exige `loans.view` y mantiene el aislamiento por empresa; no acepta
el `tenant_id` enviado por el cliente.

Los documentos se cargan con
`PUT /api/clients/:clientId/documents/:side`; los contratos se generan y
versionan desde `/api/loans/:loanId/contracts`. Las descargas pasan siempre
por autorización tenant-scoped: la API nunca expone la clave ni la ruta
interna del archivo.

`POST /api/payments/:id/void` exige `payments.void`, un motivo y que el pago
sea el último confirmado del préstamo. No borra el registro: restaura el
snapshot financiero anterior, marca recibo y pago como anulados y genera
auditoría dentro de la misma transacción.

`GET /api/audit-logs` devuelve el historial paginado de la empresa activa,
incluidos accesos, usuarios, roles, clientes, préstamos, cobros y cambios de
contraseña. Exige el permiso `audit.view`, permite filtrar por acción, usuario,
módulo, resultado, fecha y texto, y nunca acepta un `tenant_id` enviado por el
cliente. `GET /api/users/:userId/audit-logs` reutiliza la misma consulta para el
perfil de un usuario y valida primero que su identificador interno pertenezca a
la empresa autenticada; un UUID de otro tenant responde `404` sin consultar sus
eventos.
La consulta excluye cualquier evento fuera de los últimos 30 días. Al iniciar
y luego una vez al día, el backend elimina físicamente los eventos vencidos,
respetando RLS por empresa y evitando limpiezas simultáneas mediante un bloqueo
de PostgreSQL.

`GET/PATCH /api/auth/profile` permite a cada usuario consultar y actualizar su
propio nombre y correo. Cambiar el correo exige la contraseña actual, renueva
la cookie e invalida las demás sesiones. El cambio de contraseña continúa en
`POST /api/auth/change-password`.
`PATCH /api/auth/profile/session-preference` guarda una duración entre 1 hora y
el máximo de la empresa. El valor inicial es 4 horas.

`GET /api/auth/sessions` lista las sesiones activas del usuario en la empresa
actual. `DELETE /api/auth/sessions/:id` cierra una sesión concreta y
`POST /api/auth/sessions/revoke-others` cierra todas excepto la actual.
`POST /api/auth/sessions/revoke-all` revoca también la actual. El owner puede
listar y revocar sesiones de miembros desde `/api/auth/admin/users/:userId/sessions`
sin acceder a sus tokens o secretos.

`GET/PATCH /api/organization-settings` administra la identidad y las políticas
de la empresa. Los requisitos de clientes, los límites de capital y la
autorización de abonos a capital se validan en el backend, incluso cuando la
petición se realiza fuera del frontend.
También administra un máximo de sesión entre 1 y 8 horas y un horario semanal.
El backend revisa ambos en cada petición y emite el JWT para que venza al
alcanzar la duración elegida o el cierre del horario, lo que ocurra primero.
`JWT_EXPIRES_IN=8h` y `REFRESH_COOKIE_MAX_AGE_MS=28800000` son el techo técnico y
no deben ser menores que el máximo que se ofrece en la aplicación.

Cada access token contiene `cnf.jkt`, un `sessionId` y un `jti`. En cada
petición, además de verificar firma, issuer, audience y algoritmo, el backend
exige una prueba DPoP ES256 con método, URL, fecha, `jti`, `ath` y nonce. La
fila de `auth_sessions` debe continuar activa y pertenecer al mismo usuario,
empresa, membresía y clave. El logout revoca la fila antes de borrar la cookie.
Consulta `docs/SEGURIDAD_SESIONES_DPOP.md` para el flujo y sus límites.
Consulta `docs/MFA_TOTP.md` para MFA, rotación de claves y recuperación.
Consulta `docs/DOCUMENTOS_CONTRATOS_DESEMBOLSOS.md` para almacenamiento
privado, estados del préstamo, contratos, migración 023 y pruebas.
Consulta `docs/TASA_PONDERADA_CARTERA.md` para fórmula, comparabilidad,
segmentación, exclusiones y snapshots históricos de tasas.
Consulta `docs/cash/README.md` para el contrato de dominio congelado de Caja,
Bóveda y Contabilidad (schema 131): invariantes, máquinas de estado, catálogo
de errores, trazabilidad de tests, ADR y control de cambios.

`POST /api/payments` acepta `paymentType: "INSTALLMENT"` para pagar cuotas y
`paymentType: "PRINCIPAL"` junto con `principalStrategy: "REDUCE_TERM"` o
`"REDUCE_PAYMENT"` para los abonos a capital. El recálculo del calendario, los
intereses y el saldo ocurre dentro de una sola transacción. El backend impide
abonar a capital mientras exista una cuota vencida, de la fecha o parcial.
La propiedad opcional `idempotencyKey` debe ser un UUID generado por el
dispositivo y reutilizarse al reintentar el mismo pago. El backend serializa
solicitudes con esa clave y devuelve el recibo existente sin aplicar el dinero
por segunda vez. La aplicación móvil también puede enviarla en el encabezado
`Idempotency-Key`. También acepta `deviceId`, `latitude`/`longitude` y hasta
diez `evidenceUrls`.

Los clientes creados por el propietario quedan aprobados automáticamente. Los
demás quedan inactivos y en `PENDING_APPROVAL` hasta que el propietario u otro
rol con `clients.approve` los apruebe. Un aprobador que no sea propietario no
puede revisar su propio registro. `POST /api/clients/:id/review` centraliza las
transiciones y `PATCH /api/clients/:id/assignment` asigna el cliente y sus
préstamos a un cobrador. Los roles con `portfolio.assigned` solo consultan su
cartera desde el backend.

Todas las rutas operativas de escritura (`POST`, `PATCH` y `DELETE`) pasan por
un control central de suscripción. Al llegar el instante exacto de
`trial_ends_at`, la suscripción queda `PAST_DUE` y la API responde
`402 SUBSCRIPTION_READ_ONLY`, incluso si se usa un token válido desde Postman.

### Suscripción móvil validada por tienda

La migración 085 agrega catálogo `plan_store_products`, intenciones y ledger
de verificaciones. `POST /api/subscription/store-purchases/verify` acepta JWS
de StoreKit o purchase token de Play Billing, los valida con Apple/Google y
solo entonces actualiza la suscripción. El comprobante crudo nunca se guarda:
solo su SHA-256, identificadores públicos, período y estado seguro.

Configuración requerida:

- Apple: `APPLE_IAP_BUNDLE_ID`, `APPLE_IAP_APP_ID` y
  `APPLE_IAP_ROOT_CERT_PATHS` (certificados DER oficiales).
- Google: `GOOGLE_PLAY_PACKAGE_NAME`; Application Default Credentials con
  acceso Android Publisher API.
- RTDN: `GOOGLE_PLAY_PUBSUB_AUDIENCE` y la cuenta exacta en
  `GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT_EMAIL`.

Los webhooks públicos verifican firma/identidad antes de resolver el tenant.
No aceptan tenant ID enviado por el proveedor ni por Flutter. El enrutamiento
solo conserva una huella SHA-256 opaca en `subscription_webhook_routes`; los
datos de intención y eventos continúan bajo RLS.
## Tabla de amortización

`GET /api/loans/:id/amortization` devuelve cronograma contractual original,
cronograma vigente o ejecución real. Admite filtros `view`, `status`, `from` y
`to`. `GET /api/loans/:id/amortization.pdf` genera la misma vista en PDF desde
datos del backend.

Ambas rutas requieren `loans.view`, aplican RLS, tenant, cartera asignada y UUID
interno. Detalles: [`docs/TABLA_AMORTIZACION.md`](docs/TABLA_AMORTIZACION.md).

Las consultas continúan disponibles. Los cambios de contraseña y demás
acciones indispensables de seguridad de la cuenta siguen accesibles.

La moneda de la empresa es únicamente el valor predeterminado para préstamos
nuevos. `loans.currency` conserva la moneda contractual y `payments.currency`
debe coincidir con la de su préstamo. El panel y los clientes devuelven saldos
agrupados por moneda para evitar sumar DOP, USD y EUR como si fueran iguales.

## Configuración segura para producción

Para una VM Debian limpia utiliza el instalador idempotente documentado en
[`deployment/README.md`](../../deployment/README.md). Compila Angular y Node.js
en Debian, aplica las migraciones pendientes, configura ClamAV, Nginx, HTTPS,
`systemd`, PostgreSQL local o remoto y activa releases mediante un symlink
atómico.

- Usa HTTPS para el frontend y la API. Con `NODE_ENV=production`, el backend
  rechazará un `WEB_URL` que no use `https://`.
- Genera un secreto exclusivo con `openssl rand -base64 48` y colócalo como
  `JWT_SECRET`. No reutilices el valor de `.env.example`.
- Usa `COOKIE_SECURE=true`. Mantén `COOKIE_SAME_SITE=strict` cuando frontend y
  API estén bajo el mismo sitio.
- Si PostgreSQL está en otra máquina, usa `DB_SSL=require`. Mantén
  `DB_SSL_REJECT_UNAUTHORIZED=true` con un certificado válido.
- Activa `TRUST_PROXY=true` solamente cuando Node esté detrás de un único proxy
  inverso administrado por ti. Esto permite obtener la IP correcta para los
  límites de solicitudes.
- Nunca publiques directamente el puerto de PostgreSQL en Internet. Permite
  conexiones únicamente desde el servidor de la API.

La API aplica límites por IP en memoria. Si ejecutas varias instancias de Node,
usa el limitador del proxy inverso o un almacén compartido para que el límite
sea global.

Al iniciar, la API comprueba que el rol de PostgreSQL no sea superusuario ni
tenga `BYPASSRLS`, y que las tablas financieras tengan RLS habilitado y
forzado. En producción, una configuración insegura impide el arranque.

## Comandos

```bash
npm run dev
npm run build
npm start
npm test
npm run audit:prod
```

## Crear tu repositorio GitHub

```bash
git init
git add .
git commit -m "Backend inicial de AlgoCredito"
git branch -M main
git remote add origin https://github.com/TU-USUARIO/TU-REPOSITORIO.git
git push -u origin main
```

El archivo `.env` está ignorado y nunca debe subirse al repositorio.

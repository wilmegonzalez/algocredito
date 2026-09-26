# AlgoCredito Frontend

Aplicación web independiente construida con Angular. Este proyecto no contiene
el backend ni la base de datos.

La estructura modular y las reglas para extender el frontend están documentadas
en [`docs/ARQUITECTURA_FRONTEND.md`](docs/ARQUITECTURA_FRONTEND.md); los
contratos con el backend, el manejo de dinero y fechas, la idempotencia, el
rendimiento medido y las pruebas en
[`docs/FRONTEND_ARCHITECTURE_AND_PERFORMANCE.md`](docs/FRONTEND_ARCHITECTURE_AND_PERFORMANCE.md).

La campana superior abre las notificaciones internas, muestra el contador de
no leídas y valida en el backend el recurso antes de navegar. El centro
`Notificaciones` permite administrar destinatarios por evento cuando la cuenta
tiene `notifications.manage`. `Reportes` calcula cartera, cobros, flujo,
mora, cobradores, vencimientos y reversiones en Node.js y permite exportar PDF
o CSV con `reports.export`. Ambas funciones requieren
`algocredito_upgrade_027_notifications_reports.sql`.

## Requisitos

- Node.js 24 (`engines >=24 <25`)
- npm

## Desarrollo local

```bash
npm install
npm start
```

Abre `http://localhost:4200`. Durante el desarrollo, `proxy.conf.json` envía
automáticamente las solicitudes `/api` al backend en
`http://localhost:3000`.

## Validación del frontend

La comprobación rápida valida TypeScript estricto, pruebas tipadas y límites
de arquitectura (incluidos ciclos entre features):

```bash
npm run verify
```

Antes de entregar o desplegar, ejecuta la validación completa. También corre
la suite Angular en Chrome Headless y el build de producción:

```bash
npm run verify:full
```

Angular usa la capacidad pública `GET /api/platform/config`. En modo Cloud
muestra registro, cambio de empresa y suscripción. En modo local oculta esas
funciones y, solo mientras falte el primer propietario, muestra la
configuración inicial. La modalidad, el tenant fijo y el token de instalación
siguen siendo configuración exclusiva del backend.

## Actualizar una copia anterior

Detén el `npm start` anterior, reemplaza la carpeta completa del frontend por
esta versión y vuelve a ejecutar:

```bash
npm install
npm start
```

No copies solamente uno de los componentes: esta versión también actualiza el
interceptor, la sesión, los modelos y el contenedor principal. Si actualizaste
el backend al diseño multitenant, cierra la sesión e inicia nuevamente para
obtener la nueva cookie segura con la membresía de la empresa.

La pestaña `Roles y permisos` requiere que la base tenga aplicada la migración
`algocredito_upgrade_004_roles_permissions.sql`. El rol Propietario permanece
protegido y su transferencia se realiza desde la pestaña `Usuarios`.

El restablecimiento de contraseñas y la pantalla de cambio obligatorio
requieren `algocredito_upgrade_005_password_controls.sql`. La acción se muestra
en `Usuarios` únicamente a los roles con el permiso correspondiente.

`Usuarios`, `Roles y permisos` y `Auditoría` aparecen agrupados bajo
`Seguridad`; `Suscripción` permanece en `Configuración`. El centro de auditoría
permite filtrar acciones por usuario, tipo, texto y período, consultar accesos
y cambios operativos, y abrir el detalle técnico de cada evento. Conserva y
muestra únicamente los últimos 30 días. Requiere
`algocredito_upgrade_007_audit_center.sql`,
`algocredito_upgrade_009_audit_retention.sql` y el permiso `audit.view`.

El control unificado de la esquina superior derecha abre la cuenta y el espacio
de trabajo en un solo menú. Desde allí se accede a `Mi perfil`, se cambia de
empresa cuando la cuenta tiene varias membresías y se cierra la sesión. En el
perfil el usuario puede actualizar su nombre, username y correo y cambiar su
propia contraseña; los cambios de username o correo exigen confirmar la clave
actual. El acceso acepta cualquiera de esas dos identidades.

`Empresa y políticas` aparece en Configuración para los roles con
`organization.view`. Permite administrar los datos de la empresa, requisitos
obligatorios de clientes, rango permitido de préstamos, tasa y frecuencia
predeterminadas y la política de abonos a capital. Requiere
`algocredito_upgrade_008_profile_company_policies.sql`.
Al guardar, el comentario de cambio admite desde un carácter no vacío y los
errores aparecen antes del formulario, junto a las secciones.
Cuando se declara cédula o RNC, el nombre legal o razón social es obligatorio;
el formulario lo indica antes de enviar y el backend devuelve 422 si falta.

La misma pantalla permite fijar el máximo de sesión entre 1 y 8 horas y un
horario semanal según la zona horaria de la empresa. Cada usuario elige desde
`Mi perfil` una duración igual o menor. Al terminar el horario, el interceptor
recibe el bloqueo del backend, limpia el estado local y vuelve a la pantalla de
acceso. Esta función requiere `algocredito_upgrade_011_session_policies.sql`.

`Mi perfil` muestra también los dispositivos y sesiones activas de la empresa
actual. El usuario puede cerrar una sesión concreta, todas las demás o todas.
El owner puede revisar y revocar sesiones de miembros desde `Usuarios`, sin ver
tokens ni secretos. Angular genera una clave P-256 no exportable en IndexedDB,
mantiene el access token solo en memoria y firma cada petición con DPoP. Esta
función requiere `algocredito_upgrade_012_revocable_jwt_sessions.sql` y
`algocredito_upgrade_016_dpop_bound_sessions.sql`.

La pantalla Clientes diferencia estado operativo y aprobación. El propietario
aprueba automáticamente sus altas; los demás usuarios reciben el estado
pendiente. Los usuarios con `clients.approve` pueden aprobar, rechazar o
devolver, y `clients.assign` permite asignar la cartera a cobradores. Esta
función requiere
`algocredito_upgrade_013_client_approval_mobile_collections.sql`.
El formulario permite seleccionar cédula o pasaporte. La cédula conserva su
filtro numérico; el pasaporte admite letras y números y exige país emisor. Los
mensajes de duplicado distinguen correo y documento sin revelar registros de
otra empresa. Esta parte requiere
`algocredito_upgrade_022_identity_clients_trial_limits.sql`.

La sección Seguridad incluye `Horarios de acceso`: permite crear horarios
reutilizables, asignarlos a usuarios, elegir el predeterminado y administrar
excepciones temporales. El bypass de administradores solamente se muestra y
se ejecuta para el propietario. Esta función requiere
`algocredito_upgrade_014_reusable_access_schedules.sql`.

Cada pago nuevo genera un recibo histórico individual que se puede consultar,
imprimir y descargar como PDF desde Pagos y cobros. El documento conserva el
saldo y la distribución registrados al confirmar el pago y requiere
`algocredito_upgrade_015_payment_dates_and_receipts.sql`.
Los pagos anteriores también pueden abrirse, imprimirse y descargarse después
de aplicar `algocredito_upgrade_017_legacy_payment_receipts.sql`. Se muestran
como reconstruidos y no presentan datos financieros históricos que no fueron
guardados originalmente.

Cada formulario de pago genera una clave idempotente y un identificador local
del dispositivo. Si se reintenta la misma solicitud por una pérdida de
conexión, el backend devuelve el recibo existente y el frontend informa que no
se generó un duplicado.

La prueba de 14 días utiliza la fecha real entregada por el backend. Cuando
vence, el frontend pasa a modo de solo consulta, oculta las acciones de
creación/edición y muestra el acceso a Suscripción. El backend mantiene el
bloqueo definitivo; ocultar botones no es la medida de seguridad.
Durante la prueba se muestran préstamos utilizados, límite total y restantes.
El límite de 100 corresponde a todos los préstamos creados durante esos 14
días, incluso si después quedan pagados, cancelados o cerrados.

La moneda seleccionada en `Empresa y políticas` se usa solamente para
préstamos futuros. Los préstamos y pagos muestran su moneda histórica y los
totales con más de una moneda aparecen separados. Esta función requiere
`algocredito_upgrade_010_trial_currency_history.sql`.

Cada tarjeta de `Préstamos` abre ahora una ficha con el historial cronológico
de abonos, recibos, métodos, referencias, cobradores y cuotas afectadas. La
misma ficha muestra el calendario de amortización, los días de atraso y permite
abrir `Registrar pago` con el préstamo ya seleccionado. Esta función reutiliza
las asignaciones de pago guardadas en la base de datos.

El perfil del cliente incluye sus préstamos paginados y sus documentos de
identidad versionados. La ficha del préstamo separa borrador, aprobación,
documentos, contrato y desembolso; permite generar, imprimir y descargar el
PDF histórico, adjuntar la copia firmada y consultar su auditoría específica.
Esta función requiere
`algocredito_upgrade_023_documents_contracts_disbursement.sql`. Los permisos y
el tenant se validan nuevamente en Node.js; ocultar acciones en Angular solo
mejora la interfaz.

El formulario de pagos permite pagar la próxima cuota o abonar directamente a
capital. Para el abono se puede reducir la cantidad de cuotas o mantener el
plazo y reducir el monto futuro. Esta función sí requiere
`algocredito_upgrade_006_principal_prepayments.sql`.
El historial de pagos también puede exportarse a CSV e incluye una columna de
moneda para que los importes no pierdan su contexto contable.

El formulario de clientes muestra los errores de los campos obligatorios,
utiliza tipos de entrada apropiados y bloquea letras en documento y teléfono.
El backend vuelve a validar estas reglas, por lo que no dependen solamente del
navegador.

## Compilar para un servidor HTTP

```bash
npm install
npm run build
```

Los archivos estáticos se generan en:

```text
dist/algocredito-frontend/
```

Copia el contenido de esa carpeta al directorio público de tu servidor HTTP.
El servidor debe devolver `index.html` para las rutas de Angular y enviar
`/api` hacia la API Node.js.

## Dirección runtime del backend

Angular carga `/runtime-config.json` antes de arrancar. Instalador lo genera
fuera del release desde `FRONTEND_API_BASE_URL`; cambiar FQDN del API no exige
recompilar. Desarrollo conserva `public/runtime-config.json` con `/api`.

Ejemplo instalado:

```json
{ "apiBaseUrl": "https://api.midominio.com/api" }
```

El backend debe incluir el origen exacto del frontend en `WEB_URL`. El access
token vive solo en memoria, el refresh token viaja como cookie `HttpOnly` y no
se guardan JWT en `localStorage` ni `sessionStorage`.

## Encabezados del servidor HTTP

Configura estos encabezados en el servidor que publica la carpeta `dist`.
`connect-src` debe incluir el dominio de la API si es diferente:

```text
Content-Security-Policy: default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://api.midominio.com
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: camera=(), microphone=(), geolocation=()
X-Content-Type-Options: nosniff
```

No habilites mapas de fuentes en la compilación de producción. La configuración
Angular incluida ya usa optimización y nombres de archivo con hash.

Para revisar dependencias de producción:

```bash
npm run audit:prod
```

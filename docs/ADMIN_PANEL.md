# Elegibilidad de ahorro (Admin3 / principal180) —2026-10-31

Sección «Ahorro»: cola de empresas con base jurídica o transición (`savings.view`: SUPERADMIN,
SECURITY_ADMIN, COMMERCIAL_ADMIN, AUDITOR) y expediente por empresa con declaración, documentos
por huella, historia de decisiones y conteos sin importes. Las decisiones son solicitudes
CRITICAL de la máquina existente: `SAVINGS_ELIGIBILITY_GRANT` (solicitan SECURITY/COMMERCIAL,
aprueba solo SUPERADMIN), `…_SUSPEND` y `…_REVOKE` (aprueban y ejecutan SUPERADMIN/SECURITY);
reautenticación reciente, caducidad24h, aprobador activo, ejecutor ≠ solicitante, sin miembros de
la empresa (`ADMIN_TENANT_CONFLICT`). El efecto lo produce el contrato180 en la base principal y
queda auditado; Admin exige principal180 y su schema3. Actualizar el público primero.
[Contrato y matriz](SAVINGS_PLATFORM_ELIGIBILITY.md).

# Presentación y llaves de acceso del panel —2026-10-31

La solicitud del propietario autoriza mejorar la presentación general del Admin y añadir
Passkeys siguiendo la experiencia de AlgoCrédito. Implementación local con pruebas en
bases desechables; la versión fuente/aplicada y evidencia vigente están en
[PROJECT_STATE](PROJECT_STATE.md). No se aplican cambios a bases persistentes ni se despliega.

## Experiencia de uso

Navegación con iconos, jerarquía de títulos, tarjetas y tablas coherentes en temas claro/
oscuro y móvil. «Inicio» y «Períodos de prueba» reemplazan Dashboard/Trials. Roles,
estados, eventos, métodos de identidad, resultados de solicitudes y claves de suscripción
se presentan mediante un catálogo común en español. Estado de plataforma usa fichas,
no JSON. Los valores y contratos del API no se traducen ni cambian; los textos libres y
referencias del operador se conservan. La consulta de auditoría usa acciones con etiquetas.

«Mi acceso» está disponible para toda sesión administrativa, sin conceder permisos de
Seguridad sobre terceros. Permite listar, registrar (máximo cuatro), renombrar y revocar
las propias llaves; muestra fechas y mensajes de cancelación comprensibles. La revocación
requiere motivo auditado y confirmación reciente, cierra todas las sesiones propias y
conserva credenciales/historia. Contraseña+TOTP permanece como alternativa y bootstrap.

## Corrección de alineación y etiquetas — seguimiento31/10/2026

Reporte del propietario: controles a distintas alturas y códigos internos todavía poco
legibles. Se reprodujo la casilla «Solo mías» agrandada/desplazada por las reglas de
inputs generales, la mezcla de alturas en acciones de administradores y la exposición
de métodos de sesión/estados de entrega sin traducir. El arreglo anterior no cubría
estos casos; esta sección amplía su validación visual, sin dar por corregido un deploy.

- Filtros con cuadrícula explícita: campos/botones de42px, alineados abajo en escritorio,
  dos columnas cuando falta espacio y una en móvil. Checkbox independiente de18px,
  con texto al lado. Alta de administradores, filtros y edición de llaves comparten
  estos criterios; acciones de tabla agrupadas en selector y botones de igual altura.
- Parámetros y resultados se renderizan como pares etiqueta/valor, con ancho completo
  en su sección; las solicitudes pasan a una columna en tablet y no comprimen fechas
  entre columnas anidadas. Los valores originales del contrato HTTP no se modifican.
- Catálogo explícito para los cinco métodos de autenticación públicos, revocaciones,
  eventos de acceso, entrega de recuperación, DIRECT, COLLECTOR/CUSTOM, eventos de la
  API interna y claves reales de ejecución como tenantStatus/trialEndsAt/suspendedAt.
  La entrega usa traducción contextual: DISABLED en correo no describe una cuenta.
- Se elimina la conversión automática de códigos desconocidos a palabras inglesas
  separadas por espacios. Un enum sin catálogo indica «Sin descripción disponible»;
  las fichas dinámicas conservan el original bajo «Ver referencia técnica». Nombres,
  motivos, cargos declarados y nombres de planes son textos libres y se conservan,
  incluso si contienen mayúsculas/guiones bajos. No se inventa una traducción.

Validación local final: Admin build producción y tipos estrictos PASS, sin warnings de
presupuesto; E2E16/16 PASS en Chromium escritorio/tablet/móvil y WebKit escritorio/móvil.
Se comprueban posiciones/alturas de filtros, tamaño y uso del checkbox, grupos de
acciones sin desbordamiento, textos libres intactos, códigos traducidos y referencias
solo desplegables. Inspección visual de capturas desktop/tablet/móvil, incluidos filtros,
acciones, sesiones y solicitud con resultado poblado. La matriz operativa anterior
(login, segregación, temas y Passkeys virtuales) sigue pasando.

Los cinco casos adicionales de presentación usan respuestas de transporte sintéticas
para llenar estados raros, después del login real; no modifican API ni reglas. Los
otros once escenarios conservan API/DB reales. El arnés también reejecutó Admin32/32
en PostgreSQL desechable. Una primera aserción de los casos nuevos usaba nombre
accesible de dt (no definido por ese rol); se corrigió el selector textual antes del
resultado final. No se reejecutaron suites financieras/globales para esta corrección
exclusivamente frontend. Sin cambios backend/schema, bases persistentes, commit o deploy.

Evidencia ignorada por Git: `artifacts/admin-layout-labels-2026-10-31/`. Repetir:

```bash
ADMIN_UI_E2E=1 ADMIN_E2E_OUTPUT="$PWD/artifacts/admin-layout-labels-2026-10-31/browser" bash deployment/tests/admin-panel-local.test.sh
# frontend/admin: ../node_modules/.bin/ng build
# frontend/admin: ../node_modules/.bin/tsc --noEmit -p tsconfig.app.json --noUnusedLocals --noUnusedParameters
```

Los paquetes de ensayo anteriores a esta corrección no incluyen estos ajustes visuales;
regenerarlos mediante el empaquetador oficial cuando se prepare el siguiente release.

## Autenticación WebAuthn administrativa

Se reutilizan las bibliotecas SimpleWebAuthn instaladas y la infraestructura de sesión,
CSRF, auditoría, rate limiting y red del panel. El servicio propio es
`backend/src/admin/passkeys.ts`; nunca consulta ni usa credenciales Passkey públicas.
Las nuevas tablas y provenance de sesión viven exclusivamente en la base administrativa.
La migración publicada anterior no se modifica; el migrador verifica todos los checksums
del ledger y del manifiesto, aplica la siguiente versión y rechaza downgrade/huecos.

- RP y origen vienen exclusivamente de `ADMIN_PUBLIC_ORIGIN`, con nombre DNS y HTTPS.
  En desarrollo se utiliza `http://localhost:4320`; una IP numérica no es RP admitido.
  La API puede seguir escuchando en127.0.0.1. No se toma RP de cabeceras del cliente.
- Registro discoverable y verificación del usuario obligatorios; claves ES256/RS256,
  sin solicitar attestation identificable. Primer registro exige contraseña+TOTP reciente;
  registros posteriores y gestión exigen identidad reciente.
- Challenges de cinco minutos ligados a cookie opaca del navegador para login y a
  cuenta/sesión/auth_version para registro y reautenticación. Se consumen fuera de la
  transacción criptográfica: una firma inválida tampoco se puede repetir. Se rechazan
  crossOrigin/topOrigin, origen/RP/handle incorrectos y falta de verificación del usuario.
- Se bloquean cuenta/sesión/credencial y se vuelven a validar estado, versión, corte de
  sesiones, revocación y vencimiento. El límite se comprueba bajo lock del usuario.
  Contador estricto para llaves de dispositivo; anomalía de contador de llaves
  sincronizadas se audita, preservando su elegibilidad de respaldo.
- Login con llave+verificación del dispositivo emite sesión ACTIVE nueva y CSRF nuevo,
  con permisos vigentes y los mismos límites de inactividad/duración. Reautenticación
  verifica una llave propia y renueva provenance en la sesión actual. Fallar o cancelar
  una ceremonia no cierra una sesión válida. Auditoría y efecto son atómicos.

| Rutas bajo `/admin-api` | Protección |
| --- | --- |
| `POST /auth/passkeys/options`, `/auth/passkeys/verify` | Red/origen/tasa, cookie de ceremonia y firma+UV |
| `GET /passkeys` | Sesión activa; solo llaves propias, sin material de clave |
| `POST /passkeys/register/options`, `/passkeys/register/verify` | Sesión, CSRF, identidad reciente; primer registro contraseña+TOTP |
| `POST /passkeys/reauth/options`, `/passkeys/reauth/verify` | Sesión/CSRF; llave propia, firma+UV |
| `POST /passkeys/:id/rename`, `/passkeys/:id/revoke` | Sesión/CSRF, identidad reciente y pertenencia |

Aplicación/actualización: usar el paquete Admin verificado y el flujo `update` de la
[guía](../deployment/admin/README.md), con respaldo y mantenimiento. Un upgrade con
migración no permite rollback de código hacia un schema anterior: requiere la recuperación
verificada del respaldo según la guía. No cambiar el origen de un panel ya instalado como
parte de update; si hace falta, usar `configure-network` primero y verificar dominio/TLS.
Llaves anteriores quedan ligadas al RP original. Dispositivos físicos y smoke del dominio
real son validaciones posteriores; el autenticador virtual no los sustituye.

---

# Histórico: cierre mínimo MVP — actualización29/10/2026

Fuente179/Admin1 sin cambios de schema ni producto. Solo se cierran impedimentos de
seguridad/release. Recuperaciones sin entrega, consulta de archivos privados y aprobación
institucional están bloqueadas también en backend. WebAuthn/SMTP no se implementan en
este cierre ni son requisitos del MVP deshabilitado. Detalle y pruebas vigentes en
La corrección de Zod y sus adaptaciones quedaron validadas el30/10; no persiste el aviso
HIGH de Zod3. Las restricciones de correo/documentación se mantienen. El GO técnico local,
los paquetes definitivos pendientes y las salvedades están en PROJECT_STATE y en el
[informe vigente](../deployment/reports/zod-release-closure-2026-10-30.md).

# AlgoCrédito Admin — base administrativa independiente

Estado del corte histórico: **principal179 + Admin1**, producto1.4.7. La autorización del29/10/2026
permite implementación y pruebas desechables, NO aplicar a desarrollo persistente
ni conectarse a producción. Según el propietario,178 existe únicamente en desarrollo;
producción no tiene178. [Estado y evidencia](PROJECT_STATE.md).

## Decisión y auditoría de178

178 implementó correctamente la superficie privada, MFA, solicitudes y auditoría,
pero alojó sus identidades/sesiones en la base financiera y ligó administradores por
FK a datos públicos. El runtime local además es dueño de objetos: otro nombre de
rol o una conexión nueva no constituyen aislamiento real.

**Se conserva178 íntegra**, incluidos preflight/verify, checksums y baselinev178.
No se borra ni reescribe su ledger.179 es la adaptación nueva: retira seis tablas
administrativas solo cuando están vacías o su copia fue cotejada. Mantiene los
tokens de recuperación de usuarios públicos en principal, con UUID administrativo
opaco sin FK entre bases. El helper de privilegios178 queda archivado en
`deployment/admin/legacy/admin-privileges-178.sql`, exclusivamente para ensayos históricos.

No se traslada ninguna tabla financiera, identidad jurídica, préstamo ni obligación.
Los recibos mínimos de integración y marcadores de segregación en principal no son
un segundo sistema de identidades, solicitudes o auditoría administrativa.

## Arquitectura vigente

| Componente | Base / identidad técnica | Facultades |
| --- | --- | --- |
| API público y workers existentes | principal179 / runtime público | Operación SaaS existente; sin CONNECT a Admin |
| API privado existente `backend/src/admin` | `algocredito_admin`1 / runtime administrativo | Identidades, roles, sesiones, solicitudes y bitácora del panel; sin CONNECT a principal |
| Integración del API privado | principal179 / credencial de integración distinta | Seguridad y metadatos por concesiones explícitas; sin SELECT sobre préstamos, pagos, Caja, cuentas o mayor, ni hashes/TOTP públicos; sin CONNECT a Admin |
| Migradores | Dueño separado de cada base | DDL/mantenimiento explícito; nunca identidad runtime |

El frontend `frontend/admin` y todos sus módulos se reutilizan. No se introduce otra
API, libro, FDW, dblink, infraestructura ni dependencia. Dos pools separados (hasta4
conexiones cada uno); `adminQuery/adminTx` solo Admin; `integrationQuery/integrationTx`
y operaciones RLS solo principal. No hay selección de base según el texto SQL.
El API público no monta ni reenvía `/admin-api` y no depende de Admin para operar.

La credencial de integración es la **excepción específica autorizada** de acceso a
principal; no es el runtime de ninguna de las dos aplicaciones. Tiene columnas,
funciones y transiciones acotadas y conserva RLS/FORCE RLS. Solo su función de
decisión institucional es definer; las guardas jurídicas176/177 no cambian.
El arranque rechaza propiedad, elevación, membresías y CONNECT cruzado del panel/puente.

`database-connect-isolation.sql` revoca CONNECT/TEMP a PUBLIC en ambas bases y
concede solo el acceso necesario. PostgreSQL suma privilegios: revocar CONNECT a un
rol mientras PUBLIC lo conserva no basta. Se prueban conexiones reales denegadas,
no solo consultas a los catálogos. La provisión requiere administrador del clúster;
no crea roles ni cambia contraseñas/ownership automáticamente.

## Consistencia entre bases y fallos

No se promete una transacción distribuida. Antes del efecto se registra una intención
inmutable y auditada en Admin. Una transacción principal aplica la acción existente
y su recibo idempotente bajo la misma clave/lock. Solo después se confirma EXECUTED
en Admin. Si se pierde esa confirmación, el mismo ejecutor recupera el recibo sin
repetir la acción. Si ya hubo efecto, cancelar devuelve409. Si todavía no hubo efecto,
la cancelación reserva la misma clave en principal y registra prueba en Admin.

La identidad y sesión administrativa se vuelven a verificar/bloquear antes de entregar;
no basta un UUID recibido del navegador. Tokens públicos y secretos nunca van en
recibos. Recuperación por correo conserva su entrega posterior al COMMIT y la intención
administrativa previa; no se promete entrega SMTP exactamente una vez.

La segregación de recuperación de contraseña/reset MFA se conserva mediante marcadores
mínimos por usuario/actor/solicitud y cierres inmutables: una solicitud abierta bloquea
sin depender de su antigüedad; después del cierre conserva72h.179 conserva marcadores
de solicitudes178 antes de retirar sus tablas. Una caída al crear/revisar puede dejar
un marcador conservador; no se libera ni se reasigna automáticamente. La conciliación
excepcional de marcadores huérfanos o un ejecutor deshabilitado requiere revisión
controlada con ambas evidencias; no hay botón de bypass ni suplantación de actor.

## Instalación nueva: arquitectura definitiva directamente

1. Provisionar dos bases (`algocredito`, `algocredito_admin`), dueños/migradores
   separados y tres roles LOGIN sin propiedad, membresías, SUPERUSER, BYPASSRLS,
   CREATEDB ni CREATEROLE. Credenciales fuera del repositorio.
2. Instalar principal mediante `deployment/scripts/migrate.sh`: en base vacía restaura
   directamente el baseline179 verificado. No instala primero el panel compartido178.
3. Con `ADMIN_MIGRATION_DATABASE_URL` del dueño administrativo, ejecutar
   `bash deployment/admin/scripts/migrate-admin.sh`. Preflight, DDL1, verify y checksum
   propios. Una repetición verifica y no adopta ni reescribe ledgers distintos.
4. Ejecutar como cada dueño los privilegios correspondientes:

```bash
psql "$MAIN_OWNER_URL" -X -v ON_ERROR_STOP=1 -v app_role="$PUBLIC_ROLE" -f deployment/scripts/lib/runtime-privileges.sql
psql "$ADMIN_OWNER_URL" -X -v ON_ERROR_STOP=1 -v app_role="$PUBLIC_ROLE" -v admin_role="$ADMIN_ROLE" -f deployment/scripts/lib/admin-privileges.sql
psql "$MAIN_OWNER_URL" -X -v ON_ERROR_STOP=1 -v app_role="$PUBLIC_ROLE" -v admin_role="$ADMIN_ROLE" -v integration_role="$BRIDGE_ROLE" -f deployment/scripts/lib/admin-integration-privileges.sql
psql "$CLUSTER_ADMIN_URL" -X -v ON_ERROR_STOP=1 -v main_database=algocredito -v admin_database=algocredito_admin -v app_role="$PUBLIC_ROLE" -v admin_role="$ADMIN_ROLE" -v integration_role="$BRIDGE_ROLE" -f deployment/admin/scripts/database-connect-isolation.sql
```

5. Preparar un entorno propio del panel desde `deployment/admin/env/admin.env.example`:
   `ADMIN_DATABASE_URL` apunta al runtime de Admin, `ADMIN_INTEGRATION_DATABASE_URL`
   al puente limitado en principal, clave MFA administrativa propia. Nunca copiar el
   .env público. Los ejemplos son plantillas, no credenciales funcionales.
6. Crear el primer SUPERADMIN por CLI existente (`npm run admin -- bootstrap`),
   configurar red privada según plantillas existentes y comprobar salud/aislamiento.
   Red, SMTP real, provisión y despliegue requieren su ejecución posterior autorizada.

El baseline Admin es DDL1 con ledger y checksum independientes, sin dump de identidad
fija: cada instalación genera su propio UUID y corte de sesiones. No reutiliza el
baseline179 principal ni su historial de migraciones.

## Actualización principal sin panel previo (por ejemplo177)

Detener procesos durante mantenimiento y respaldar/restaurar de ensayo según el flujo
oficial. Migrar a179 con `--maintenance-window`. Para conservar historia inmutable,
el migrador aplica178 y179 secuencialmente **sin arrancar el panel anterior entre ellas**;
178 vacía no necesita recibo. La primera puesta en servicio de Admin usa exclusivamente
la base independiente. No se requiere desplegar ni operar el modelo compartido178.

## Despliegue productivo independiente — preparado y ensayado, NO ejecutado (29/10)

Guía del operador, órdenes y recuperación: [deployment/admin/README.md](../deployment/admin/README.md).
Resultados y GO/NO-GO: [informe](../deployment/reports/production-deployment-preparation-2026-10-29.md).

- **Paquete y herramienta.** Paquete propio `<slug>-admin-<versión>.tar.gz`
  (`package-admin.sh`): reproducible, sin secretos ni dependencias de desarrollo, con
  manifiesto de schemas exigidos (Admin1, principal179). Lo instala `admin-deploy.sh` en
  `/opt/<slug>-admin` con `current`/`previous`, unidad `<slug>-admin.service` y usuario
  Linux propio. Simula por omisión; para cambiar algo exige root, `--apply` y `--confirm`.
- **Primer arranque en producción.** El panel nunca había arrancado con
  `NODE_ENV=production`, y al hacerlo heredaba la exigencia de facturación AlgoBack del API
  público. Ahora:
  - esa exigencia excluye solo a `APP_PROCESS_ROLE=admin`, y el API público se niega a
    arrancar con esa marca;
  - en producción el correo es SMTP real o `disabled`, nunca `spool`;
  - la salud exige además que responda el proceso del release activo.
- **Límite.** El panel no lee los documentos privados del API público (0700 de otro usuario):
  el MVP inicial bloqueaba consulta/aprobación con503. El canal jurídico posterior
  permite revisión acotada sin ampliar ese acceso Linux (ver «Instituciones representadas»).

## Desarrollo local ya en178: transición EJECUTADA (29/10)

**APLICADO** con autorización expresa: principal179/179 y `algocredito_admin`1/1 en el
PostgreSQL local persistente. El178 local tenía las seis tablas administrativas vacías,
así que no hubo copia ni validación de clave MFA; el runtime público, que era dueño, se
separó con `role-separation.sql` oficial antes del aislamiento. En este equipo (bash3.2)
el SQL oficial se ejecutó directamente con las mismas compuertas del envoltorio, en un
único paso interactivo de superusuario. Roles, resultados, integridad y pendientes en el
[informe](../deployment/reports/local-schema179-admin1-applied-2026-10-29.md). El entorno
privado del panel usa `ADMIN_DATABASE_URL` (runtime Admin) y `ADMIN_INTEGRATION_DATABASE_URL`
(puente), ambos sin contraseña en la URL (`~/.pgpass`). Los scripts locales anteriores del
rol178 quedan obsoletos.

Procedimiento seguido (y vigente para otra instalación local con178):

1. Detener API público, todos sus workers y API Admin; conservarlos detenidos hasta
   terminar ambas bases. Respaldo completo verificable de principal y Admin si existe,
   roles/ACL, archivos de evidencia y clave MFA administrativa original. Ensayar restore.
2. Provisionar Admin1 y roles separados sin iniciar servicios. No bootstrap si se
   importarán administradores178. Con conexiones explícitas de **migradores**:

```bash
# No carga .env. Directorio privado absoluto0700; archivos0600.
export ADMIN_TRANSITION_SOURCE_URL="$MAIN_OWNER_URL"
export ADMIN_MIGRATION_DATABASE_URL="$ADMIN_OWNER_URL"
# ADMIN_MFA_ENCRYPTION_KEY debe ser la original si178 tiene MFA inscrito.
node deployment/admin/scripts/prepare-admin-transition.mjs --output "$PRIVATE_TRANSITION_DIR"
# Plan/backup administrativo sin escrituras. Solo después de autorización/mantenimiento:
node deployment/admin/scripts/prepare-admin-transition.mjs --execute --maintenance-confirmed --output "$PRIVATE_COPY_DIR"
```

3. La herramienta exige origen178/destinoAdmin1, valida descifrado MFA original,
   copia solo seis tablas y secuencias preservando bigint, timestamps e historia.
   Una secuencia incoherente se rechaza sin corregir ni renumerar datos.
   Rechaza mezclar un destino diferente. Coteja conteos/huellas normalizadas a UTC de origen/destino y
   genera recibo y `migration.pgoptions`. No elimina ni migra el origen. La repetición
   de una copia idéntica es recuperable. Avanza el corte de sesiones al importar;
   los tokens anteriores se conservan como historia pero no vuelven a autenticar.
4. Pasar el contenido de `migration.pgoptions` en `PGOPTIONS` (incluida la zona UTC de las huellas) al **migrador oficial**
   principal y ejecutar con `--maintenance-window`.179 vuelve a cotejar bajo locks de
   las seis tablas antes de retirarlas; si cambió la fuente, se detiene. El recibo es
   una constancia del dueño/migrador que verificó ambas conexiones, no una consulta
   remota simulada por PostgreSQL. Nunca fabricar un recibo ni sellar datos diferentes.
5. Verificar179, checksums/historia178, Admin1, huellas financieras y secuencias,
   aislamiento CONNECT/columnas, ambos API y workers. Luego reiniciar y exigir login
   MFA nuevo del panel. No cambiar ni trasladar cuentas, préstamos, fondos u obligaciones.

Ante fallo antes de179, el origen178 permanece íntegro y los servicios siguen detenidos.
Una copia confirmada sin recibo se puede repetir para recuperarlo. Después de179 no hay
DOWN destructivo: rollback requiere restauración conjunta y verificada de respaldos,
con escritores detenidos. Nunca volver a apuntar el panel nuevo al almacenamiento178.

## Autenticación y sesiones

- Sin credenciales por omisión ni privilegios automáticos al arrancar. El primer
  SUPERADMIN se crea con `npm run admin -- bootstrap` (se niega si ya hay
  administradores). Los siguientes se crean en Seguridad con un enlace de
  activación de un solo uso (24 h, solo su SHA-256 en la base) donde la persona
  fija su contraseña (≥14, clases) e inscribe TOTP. `admin -- unlock` levanta un
  bloqueo temporal (auditado como LOCAL_CLI).
- MFA obligatorio: un administrador ACTIVE sin TOTP es imposible (CHECK).
  Login = contraseña → sesión `MFA_PENDING` (5 min) → TOTP con anti-replay por
  contador → sesión `ACTIVE` con token y CSRF nuevos. Error uniforme para correo
  inexistente, clave incorrecta, bloqueo o cuenta inactiva. 5 fallos → bloqueo
  15 min; 5 códigos erróneos revocan el intento. Inactividad 20 min, máximo 8 h.
- Reautenticación (contraseña + TOTP nuevo, válida 5 min) para: alta/roles/estado
  de administradores, revocar sesiones (usuarios y panel), decisiones de
  instituciones y ejecución de solicitudes críticas (MFA, desbloqueo, suspensión).
- Cambiar roles o estado incrementa `auth_version`: las sesiones del afectado caducan.
- El mecanismo inicial contraseña+TOTP se conserva. Las llaves resistentes a phishing
  del panel están implementadas en el alcance de la sección vigente superior; las
  credenciales públicas permanecen separadas.

## Roles y segregación

SUPERADMIN, SECURITY_ADMIN, SUPPORT_OPERATOR, COMMERCIAL_ADMIN y AUDITOR; matriz en
`backend/src/admin/rbac.ts` (fuente única para API y navegación). Ningún permiso
financiero. Denegación por defecto y auditada (`ADMIN_PERMISSION_DENIED`).
Nadie modifica sus propios roles/estado; siempre queda un SUPERADMIN activo.

Solicitudes (`platform_admin_requests`): PENDING → IN_REVIEW/NEEDS_INFO →
APPROVED/REJECTED → EXECUTED, o CANCELED. La base exige: quien solicita no
aprueba ni ejecuta; versión+1 por cambio (concurrencia optimista); historia
append-only automática; una sola solicitud viva por tipo/objetivo; clave de
idempotencia por solicitante con huella del contenido. La intención se confirma primero en Admin; efecto y recibo se confirman juntos en la base principal.
EXECUTED se confirma después en Admin; una interrupción permite recuperar el recibo sin repetir el efecto.

| Tipo | Solicita | Aprueba | Ejecuta |
| --- | --- | --- | --- |
| Reset MFA | Soporte, Seguridad | Seguridad, Super | Seguridad, Super, Soporte (≠ solicitante) |
| Desbloqueo | Soporte, Seguridad | Seguridad, Super | idem |
| Suspender/Reactivar empresa | Comercial, Seguridad | Super | Super, Seguridad, Comercial |
| Extender prueba / nueva prueba 14 días | Comercial, Soporte | Comercial, Super | Comercial, Super |

## Módulos

| Módulo | Estado | Notas |
| --- | --- | --- |
| Dashboard | IMPLEMENTADO · PROBADO LOCALMENTE | Conteos reales por función invoker que recorre empresas fijando `app.tenant_id`; sin importes |
| Empresas | IMPLEMENTADO · PROBADO | Titular de suscripción, operadora fijada (177), usuarios, plan/límites, prueba, historial; separa suspensión de plataforma, estado comercial y restricción financiera (no gestionada) |
| Usuarios | IMPLEMENTADO · PROBADO | Búsqueda por correo/empresa/estado; sin hash, TOTP, códigos ni tokens (concesiones por columna) |
| Recuperación por correo | IMPLEMENTADO · PROBADO | Ver abajo |
| Reset MFA de alto riesgo | IMPLEMENTADO · PROBADO | Verificación de identidad por otra persona obligatoria en la base |
| Desbloqueo | IMPLEMENTADO · PROBADO | Solo bloqueo temporal por intentos MFA; usuario desactivado o sin acceso se explica y se rechaza |
| Revocar sesiones | IMPLEMENTADO · PROBADO | `auth_version` + revocación por empresa |
| Trials | IMPLEMENTADO · PROBADO | Prueba local; límite de días y de pruebas por empresa; empresas que comparten RNC se señalan |
| Suscripciones y planes | IMPLEMENTADO (solo consulta) | Proyección confirmada; AlgoBack es la autoridad |
| Solicitudes | IMPLEMENTADO · PROBADO | Incluye concurrencia e idempotencia |
| Instituciones representadas | IMPLEMENTADO · PROBADO LOCAL | Lista transversal, evidencia con SHA-256, conflicto de interés por correo, contrato definer; **corte inicial parcial**; E2E posterior de descarga/constancia/aprobación oficial PASS en Linux y Chromium/WebKit (informe documental) |
| Seguridad | IMPLEMENTADO · PROBADO | Administradores, activación, roles, sesiones del panel |
| Auditoría | IMPLEMENTADO · PROBADO | `platform_admin_audit_log` (append-only) y `internal_platform_audit_log` |
| Estado de plataforma | IMPLEMENTADO | Base, schema aplicado/esperado, pool, proceso; no sondea API público/AlgoBack |
| Configuración | IMPLEMENTADO (solo lectura) | La configuración vive en el archivo de entorno |

## Trials y autoridad de AlgoBack

La autoridad del trial es local (`subscriptions.status=TRIALING` +
`subscription_trial_periods`), la misma que usa la API interna. El panel puede
extender una prueba activa (≤ ADMIN_TRIAL_MAX_EXTENSION_DAYS, 30 por omisión) o
conceder una nueva de 14 días (máximo ADMIN_TRIAL_MAX_GRANTS períodos, 3), y el
repositorio existente rechaza conceder sobre un plan pagado activo. **No** crea
suscripciones pagadas, cambia precios/planes, cobra, factura ni convierte una
prueba en pago (`extendSubscription`, `changeSubscriptionPlan` y
`linkAlgoBackSubscription` no se exponen). El panel no altera el estado de
suscripción al consultar; la sincronización la hace el API público en la
siguiente petición de la empresa.

## Recuperación de contraseña y MFA

- `password_recovery_tokens`: token de 256 bits solo por correo, SHA-256 en la
  base, un uso, ≤2 h (30 min por omisión), invalida los anteriores, máximo 3 por
  hora y usuario. Rutas públicas `POST /api/auth/password-recovery` (202 siempre,
  envío en segundo plano tras COMMIT) y `.../complete` (titular fija la
  contraseña con la política más estricta de sus empresas; `auth_version`+1
  cierra todas las sesiones; avisos en cada empresa y por correo).
- Soporte inicia la recuperación desde el panel: el enlace va al correo
  registrado; el operador nunca ve el token ni fija la contraseña. Sin
  contraseñas temporales. Página pública `/recuperar-contrasena` (token en el
  fragmento, eliminado de la barra).
- Correo de plataforma `PLATFORM_MAIL_MODE`: `disabled` (omisión), `spool`
  (solo desarrollo/pruebas, archivos 0600) o `smtp` (`PLATFORM_SMTP_*`). Las
  empresas tienen su SMTP propio; la identidad global no. **Sin entrega de plataforma configurada, API e interfaz bloquean emitir y completar
  recuperaciones**, antes de generar tokens. `disabled` es el modo inicial del MVP.
- Anti toma de control: quien participó en un reset de MFA de un usuario no
  inicia su recuperación y viceversa (72 h), comprobado al solicitar, aprobar y ejecutar.
- Reset MFA: anula TOTP y códigos por empresa, revoca passkeys (por omisión),
  revoca sesiones, `auth_version`+1, aviso en cada empresa y por correo;
  re-enrolamiento obligatorio donde la empresa exige MFA (misma política que el
  reset de empresa existente). El correo por sí solo no basta: la verificación
  de identidad (videollamada, presencial, devolución de llamada, confirmación del
  propietario) la registra otra persona. Sin bypass permanente.

Auditoría de seguridad 2026-10-31 ([informe](ADMIN_SECURITY_AUTHORITY_AUDIT.md)): una aprobación
crítica caduca a las `ADMIN_APPROVAL_TTL_HOURS` (24) y exige aprobador/verificador todavía activos;
el rol de quien revisa, verifica o ejecuta no puede haberlo concedido otro participante; nadie usa
el panel sobre una cuenta de empresa con su propio correo; tras un cambio de correo/usuario
(`MEMBER_LOGIN_IDENTITY_CHANGED`) soporte espera `ADMIN_IDENTITY_CHANGE_COOLDOWN_HOURS` (72) antes
de recuperar o restablecer MFA; el reset MFA invalida enlaces de recuperación vivos.

## Instituciones representadas

Flujo local integrado y validado: [revisión segura, pruebas y actualización](ADMIN_INSTITUTION_EVIDENCE_REVIEW.md). **GO técnico local; sin despliegue.**

Integradas con la operadora jurídica única (177, alcance `INSTITUTION-177-1`).
La decisión pasa por `platform_admin_institution_decision_179` (única función
SECURITY DEFINER del panel): exige el contexto de la misma empresa, la identidad y roles de un
administrador activo SUPERADMIN/SECURITY_ADMIN verificado y bloqueado en Admin, versión esperada y transición
válida; las guardas existentes deciden autorrevisión, operadora fijada con
historia, vigencia de representación y alcance. Antes de aprobar se comprueban los bytes, el SHA-256 y la constancia humana
append-only de esa misma sesión y manifest. Una verificación fallida invalida revisiones
previas y exige nueva descarga/revisión; no basta restaurar el archivo. Descarga y revisión
usando POST acotados por tenant/link/documento/versión, sesión, CSRF, RBAC y reauth.
Sin custodio/credencial/protocolo/auditoría válidos, APPROVE conserva503. Desde la auditoría
2026-10-31 es el único camino: la API interna HMAC del público responde 410 y el runtime público ya
no tiene privilegio sobre las columnas de revisión de plataforma. Aprobar no habilita Ahorro ni equivale a licencia; no
se amplían aprobaciones176, no se sustituye una operadora con historia ni se
tocan acreedores históricos. Conflicto de interés: el correo del administrador no
puede pertenecer a un usuario de la empresa revisada.

## Red privada futura (preparada, NO desplegada)

`ADMIN_ALLOWED_CIDRS` (IPv4/IPv6, coma o espacio; inicial `10.32.200.0/24`):
validación estricta (sin bits de host, sin nombres, sin /0, una inválida invalida
todo), denegación por defecto. Obligatoria con `ADMIN_DEPLOYMENT_MODE=private`
(el servicio no arranca sin ella; además exige HTTPS y cookie `__Host-` Secure).
El API nunca lee `X-Forwarded-For`; solo acepta `X-Real-IP` cuando el par TCP es
exactamente `ADMIN_TRUSTED_PROXY` (Nginx local). Plantillas:

- `deployment/admin/nginx/admin.conf.j2`: vhost propio en direcciones privadas,
  nunca `0.0.0.0`/`[::]`/default_server; `allow` por red + `deny all` en servidor,
  API y SPA; anula X-Forwarded-*; proxy solo a 127.0.0.1.
- `deployment/admin/firewall/nftables-admin.nft.j2`: tabla `inet algocredito_admin`
  propia (no vacía el ruleset del host), conjuntos IPv4/IPv6, 443 solo desde redes
  permitidas, puerto del API bloqueado fuera de `lo`.
- `deployment/admin/scripts/render-admin-network.py` valida y genera;
  `apply-admin-network.sh <dir> --apply` (root, en el servidor) ejecuta `nft -c`
  y `nginx -t` antes de recargar y restaura el vhost previo si falla.
- `deployment/admin/systemd/algocredito-admin.service.j2` con `IPAddressAllow=localhost`.

No se afirma que la VPN ni el firewall real funcionen: `nginx -t` y `nft -c` no
se ejecutaron (binarios ausentes en este Mac).

## Seguridad y auditoría

Autorización server-side por endpoint, Zod `strict` (sin mass assignment),
UUID validados (anti-BOLA), CSRF de sesión + Origin/Sec-Fetch-Site, sin CORS,
rate limit global (300/min) y de autenticación (20/15 min), Helmet con CSP
`default-src 'none'` en el API, `Cache-Control: no-store`, errores sin mensajes
de PostgreSQL ni trazas. Documentos de evidencia se descargan como adjunto
tras verificar su huella. `platform_admin_audit_log` registra login, MFA,
denegaciones (también de red), cada transición y ejecución; append-only frente a
cualquier rol (trigger). Las acciones sobre empresas también quedan en
`internal_platform_audit_log` con el administrador como actor.

## Validación y límites

Arneses actuales: `admin-database-separation-local.test.sh` (alias vigente
`admin-panel-local.test.sh`), `upgrade-178-179-independent-admin.test.sh` y
`ADMIN_UI_E2E=1` para Chromium/WebKit. Los datos y roles sintéticos viven en clústeres
loopback nuevos que se destruyen al terminar; nunca se carga backend/.env.
Resultados y rutas certificadas en PROJECT_STATE, TESTING y el informe de separación.

Los cortes posteriores validan WebAuthn administrativo y la aprobación institucional
real con evidencia sintética (descarga/constancia/aprobación Chromium y WebKit). Este
flujo no acredita SMTP externo, VPN/Internet productivos ni reboot con systemd. Ver
el informe documental para separar pruebas ejecutadas de límites operativos.
La transición de la base local persistente y la provisión local de roles/ownership están
**EJECUTADAS** (29/10, informe enlazado arriba); producción y red privada siguen
**NO EJECUTADAS**. No commit, push, tag ni deploy.

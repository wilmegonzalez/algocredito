# Arquitectura — índice operativo

## Caja: cierre guiado (candidato en recertificación)

Los endpoints existentes de detalle de jornada añaden handoff (saldo físico
pendiente, custodia de origen, entrega y traspaso vivo, devolución confirmada).
El detalle de custodia añade blockers por sucursal/moneda; el listado de bóvedas
devuelve fecha/estado, elegibilidad del oficial y pendientes de cierre. El
listado de oficiales indica estado de custodia. Angular presenta acciones
válidas; el servidor vuelve a validar. No hay endpoints ni tablas paralelos.
Cancelar una devolución pendiente reutiliza el endpoint de cancelación de
entregas con autorización específica por sentido y autor.
En 237, la elegibilidad de nuevas operaciones intersecta el nombramiento
operativo y la asignación física, no el rol proyectado. Las APIs de
asignaciones exponen `operationallyEligible`; las guardas del servicio
revalidan el ámbito y los permisos efectivos.
[ADR-016](../backend/docs/cash/adr/ADR-016-cierre-guiado-y-recepcion-de-efectivo.md).


## Membresías y consulta inversa de permisos

El horario reservado al propietario y la cartera asignada se guardan en la
membresía. Las decisiones de propiedad usan su vínculo vigente o, en un
expediente, la autoridad registrada al decidir. El campo de rol de presentación
sigue en el contrato de clientes anteriores.

En 235, `membership_effective_permissions_058` obtiene la unión de claves de
`membership_roles`. 236 retira los vínculos de propietario residuales.
`POST /api/users/role-assignments` exige `team.manage` y el esquema 237.
Sin confirmación devuelve la diferencia efectiva de cada usuario. Con la
confirmación autenticada vuelve a comprobar sesión, membresías, roles, sucursal
y plan antes de registrar el lote y revocar sesiones en una sola transacción.

`GET /api/roles/permissions/audit` exige `roles.view` y `team.view`.
Pagina los resultados y devuelve roles de origen, sucursales visibles, restricciones
de acceso y coincidencias SoD documentadas. Permite alcance institucional según
el contexto validado de sucursal. CSV y XLSX exigen `reports.export` y
anonimizan los nombres sin `sensitive.export`. Las decisiones de cada trámite
siguen en el servicio y en PostgreSQL. [Contrato y límites](ROLE_MEMBERSHIP_237.md).

## R3 · Catálogo de visores de origen

`GET /api/reports/catalog` puede incluir `moduleReports` con enlaces
autorizados a visores nativos. Sus exportaciones aplican los permisos,
consulta y proyección de su módulo y reutilizan los renderizadores
detallados de Reportes. Los expedientes C5/C6 se presentan únicamente en
su canal. [Rutas y contratos](REPORTS_R3_INSTITUTIONAL_MATRIX.md#contratos-técnicos).

## Programación y distribución de reportes

El candidato R3.1-C añade las programaciones y entregas a la cola
`REPORT_EXPORT`, preservando las exportaciones interactivas ligadas a su
sesión. El contrato API, el alcance por destinatario y la secuencia del
candidato 223 están en [Reportes programados](REPORTS_R31C_SCHEDULING.md).

## Valoración y cobertura de garantías

El flujo de garantías conserva sus operaciones. El contrato 219 añade propuestas y decisiones bajo `/api/collateral-valuations` y `/api/collateral-valuation-methods`. El visor de Reportes comparte la proyección de cobertura del principal. [Contrato](../database/staged/r24b-219/README.md).

## Grupos económicos y exposición

El contrato institucional de Grupos económicos se sirve bajo `/api/economic-groups` con el contexto autenticado de Clientes y Cumplimiento. El visor común de Reportes consulta la exposición usando la cartera vigente y la pertenencia aprobada. [Contrato 218](../database/staged/r24a-218/README.md).

## Preparación de ahorro empresarial

El esquema 210 añade la preparación administrativa K5-A mediante contratos de lectura y escritura bajo `/api/clients/:id/business-savings` y `/api/accounts/business-savings/products`. El [contrato K5-A](customers/K5A_BUSINESS_SAVINGS_FOUNDATIONS.md) reúne permisos, fuentes vigentes y límites de la preparación.

## Seguimiento de Cumplimiento C8

El API de seguimiento agrega el tipo de cliente y el estado pendiente del perfil
para abrir el expediente autorizado. `GET /api/notifications` puede indicar
`hasComplianceTasks: true` en la primera página general o de acciones, sin
mezclar la señal con el historial ni los contadores de notificaciones. La señal
y las tareas reutilizan una proyección de lectura de KYC/KYB y Programa anual
sujeta al contexto actual. [Alcance y pruebas](compliance/COMPLIANCE_C8_CONSOLIDATION.md).


## Programa institucional C7

La API `/compliance/program` conserva registros y eventos append-only con SoD en PostgreSQL. Reutiliza obligaciones, políticas, evidencias y bitácora de C1. `/report` consulta agregados de gobierno sin unir relaciones confidenciales.
[Modelo y operaciones](compliance/COMPLIANCE_C7_PROGRAM.md).

## Reportes regulatorios C6

La API `/compliance/regulatory-reports` lee los hechos C4 y los expedientes
C5, conserva instantáneas selladas y valida las transiciones en PostgreSQL.
[Contrato, fuentes y formatos](compliance/COMPLIANCE_C6_REGULATORY_REPORTING.md).

## Alertas e investigaciones C5

La API de `/compliance/investigations` consulta una vista del invocador sobre
C3 y C4 y persiste únicamente el expediente y los eventos de gestión.
PostgreSQL arbitra la revisión esperada, la idempotencia, la visibilidad y
la disposición independiente. `INVESTIGATION` extiende el contrato de
evidencias con custodia restringida por expediente.
[Modelo y contrato operativo](compliance/COMPLIANCE_INVESTIGATIONS.md).

## Monitoreo transaccional C4

El API `/api/compliance/monitoring` usa la designación C1 y las facultades
de políticas. Una vista de solo lectura unifica hechos financieros; el
worker conserva cursores por fecha y sujeto y escribe solo en Cumplimiento.
Las simulaciones se conservan separadas del historial de detecciones.
[Fuentes y arquitectura](compliance/COMPLIANCE_C4_MONITORING.md).

## Screening y PEP C3

`/cumplimiento/expedientes` reúne el trabajo de KYC y conserva rutas históricas.
`/api/compliance/screening` expone cobertura y resultados dentro del alcance
del actor. Ejecución y revisiones usan `/checks` y `/pep`. Las listas oficiales
se descargan al servidor y se comparan localmente. PostgreSQL registra
historial inmutable y vigencia de la autorización de revisión.
[Flujos, permisos y fuentes](compliance/COMPLIANCE_C3_SCREENING.md).

## Debida diligencia C2

El expediente de riesgo enlaza una versión KYC y una metodología de C1. La
matriz se prepara y aprueba por las rutas de políticas existentes. El API de
Cliente 360° aplica alcance y transacciones. PostgreSQL determina el resultado
y congela el desglose; la revisión independiente queda en un registro
separado. El resumen de Cumplimiento consulta alertas dentro del alcance.
[Contrato, permisos y fuentes](compliance/COMPLIANCE_C2_DUE_DILIGENCE.md).

## Evaluación crediticia de préstamos — 2026-11-23

`/loans/:id/credit-assessments` expone versiones históricas y `POST /loans`
admite una primera evaluación opcional en la transacción de alta. La captura
del simulador autentica los resultados utilizados por el expediente. Se separan
la proyección histórica, los términos del préstamo y el flujo de aprobación.
[Contrato, alcance y pruebas](../frontend/docs/CREDIT_ASSESSMENT.md).

El candidato 215 agrega `/clients/:id/income` como fuente del sueldo vigente
para clientes persona y socios. La evaluación de préstamo conserva la versión
efectivamente usada. [Contrato de ingresos](../frontend/docs/CREDIT_ASSESSMENT.md#ingresos-vigentes-en-el-perfil-del-cliente-o-socio--candidato-215).

El esquema 216 incorpora las capturas históricas de Reportes. La WebApp
opera la cartera por el runtime principal. El puente Admin004 queda excluido
de las tablas de metodología, ingresos y capturas incorporadas desde 214.
[Contrato del par](../../algocredito-admin/docs/ADMIN_SCHEMA216_COMPATIBILITY.md).


## Transferencias internas194 —2026-11-14

El endpoint y motor de transferencias existentes admiten distintos titulares también entre sucursales de la misma empresa/moneda. La búsqueda exacta muestra el beneficiario enmascarado y sucursal dentro del alcance existente; cambia la elegibilidad, no las rutas ni los permisos. Se conservan revalidación, aprobación/reserva, dos movimientos/un evento y contabilización193. Sin nuevo registro de beneficiarios.

En Caja, el traspaso formal admite una jornada aprobada vinculada a su
custodia terminal. La constancia de origen y destino se guarda en la
auditoría del traspaso, en su misma transacción. [Contrato de recuperación](../backend/docs/cash/CASH_FLOW.md#recuperación-de-una-custodia-original-terminada).

## Membresías bidireccionales de roles —2026-11-08

Roles y ficha de Usuarios comparten `RoleMembershipsComponent`, el catálogo y la relación
`membership_roles` existentes. `PUT`/`DELETE /api/users/:membershipId/roles/:roleId`
requieren `team.manage`, UUID estrictos y body vacío; devuelven TeamMember canónico.
Son variantes del pipeline de actualización del usuario: delta calculado bajo bloqueo,
validación de permisos/tenant/actor actual, protección de OWNER, principal e identidades
técnicas, auditoría atómica y revocación solo de sesiones del objetivo/tenant al cambiar.
Un reintento sin efecto no revoca ni duplica eventos. GET users/roles mantiene permisos.
El PATCH anterior sigue soportando reemplazo explícito; la edición de otros datos en UI
no reenvía adicionales. Sin nuevos permisos, tablas o cambios financieros.
[Contrato, recorrido, evidencia y límites](../frontend/docs/ROLE_MEMBERSHIPS.md).

En Roles, `GET /api/users?roleId=…` admite búsqueda, estado, grupo y página de 25
usuarios con totales. Conserva el permiso de consulta institucional y exige
`team.manage` para los grupos del selector. `membershipId` limita la proyección
canónica a una fila para la ficha. GET sin parámetros mantiene su respuesta previa.

## Consultas paginadas de Reportes —2026-11-19

El visor de Reportes pide `clientOptions=selected` para recibir solo el cliente
aplicado. `GET /api/reports/client-options` devuelve nombres e IDs, 25 por página
con `hasMore`, bajo los permisos de reportes y clientes y su alcance vigente.
Consulta y exportación detalladas aceptan `sortBy` y `sortDirection` para las
columnas que el catálogo marca como ordenables. [Alcance](../frontend/docs/REPORTS_MODERNIZATION_2026-11-19.md#escalabilidad-de-consultas).

El visor detallado de R1 exporta PDF, XLSX o CSV mediante el mismo conjunto
autorizado. La selección opcional `columns` admite claves del reporte en orden
de catálogo. La descarga exige permisos de consulta y exportación, respeta
el enmascarado y rechaza resultados de más de 5.000 filas sin archivo parcial.
[Contrato, inventario y evolución R2/R3](REPORTS_R1_ARCHITECTURE.md).

R2 usa la misma proyección del visor para descarga inmediata y diferida. Los
trabajos privados reutilizan el worker de Operaciones, con consultas acotadas,
autorización de sesión renovada y caducidad. Las fuentes nativas se integran
con su alcance de origen. R2.1 valida la proyección autorizada al publicar y descargar. `POST /api/organization-settings/report-logo` recibe un JPEG privado con `organization.manage`. El PDF resuelve el logotipo por empresa y el visor recibe los avisos de estado mediante la bandeja estándar. [Matriz y contrato R2.1](REPORTS_R2_INSTITUTIONAL_MATRIX.md).

R2.2-A añade lecturas de cortes persistidos y un contrato de clasificación de rentabilidad separado del mayor. Las rutas `GET/POST /api/reports/methodologies/profitability` y `POST /api/reports/methodologies/profitability/:id/decision` exigen acceso institucional. En 213 el recurso de gestión se informa como no disponible. La reserva 214 agrega persistencia, SoD y auditoría. `GET /api/accounts/statements/:id/export?format=csv|xlsx` usa el mismo estado emitido bajo alcance de cuenta y permisos de Reportes. [Matriz y candidato](REPORTS_R2_INSTITUTIONAL_MATRIX.md#gobierno-de-la-metodología-de-rentabilidad).

## Datos sensibles del navegador (R-03) —2026-11-06

`SensitiveBrowserStateService` centraliza datos de trabajo en memoria de la pestaña,
con alcance usuario/empresa/sesión del servidor y generación para descartar escrituras
anteriores. `SessionService` notifica los límites de identidad; el contrato del servidor no cambia.
Logout confirmado, expiración o cambio efectivo de alcance invalidan el almacén y el
contenido enrutado. El marcador en disco no contiene identidad ni datos; el alcance de una identidad
nueva viaja solo por BroadcastChannel. IndexedDB es la fuente del nonce entre pestañas: `DpopService`
ordena sus escrituras y la renovación relee la clave dentro del cerrojo `app_refresh_rotation`.
[Inventario, recuperación y límites](../frontend/docs/BROWSER_DATA_PRIVACY.md).


## Socios y bandeja KYC —2026-11-02

`MEMBERS` amplía el registro cerrado de numeración canónica, sin compartir ordinales
con `ACCOUNT_SAVINGS`. `{BRANCH}` solo es formato de socios; el contexto procede de
la sucursal del cliente. Un contador por tenant/módulo/período, barreras y reservas
existentes.185 agrega recibo/huella/sucursal en afiliaciones, sin otro motor/libro.
POST de afiliación admite `idempotencyKey` opcional, enviada por la UI; referencias
manuales reservadas a `organization.manage`. Historia no renumerada.

`GET /api/clients/compliance-reviews` (`clients.compliance.view`) proyecta últimas
versiones sin decisión, busca por nombre y pagina20/máximo50 con RLS y clientes
visibles. La consulta del perfil agrega defaults de ocupación, documentos según
permiso, revisores y `reviewBlockReason`; comandos y autoridad de revisión siguen
los existentes. El GET de la bandeja y el GET del perfil pendiente visto por
su preparador incluyen `selfReviewPolicy` como información de solo lectura.
`administration.status=BLOCKED` y sus motivos indican requisitos pendientes
del catálogo, sin revelar datos de otras empresas. La página
`/clientes/cumplimiento` reutiliza ClientAccountsPanel,
no duplica decisiones ni perfiles. Detalle → Documentos respeta `seccion` sin
exigir un borrador de apertura y permite volver a revisión; el borrador opcional
mantiene la lista blanca de IDs/motivo/clave y nunca autoriza.
[Contrato y límites](../backend/docs/accounts/CLIENTS_MEMBERS_ACCOUNTS_LIFECYCLE.md).

## Clientes, socios y preflight de apertura —2026-11-01

`GET /api/accounts/opening-context` conserva permisos, RLS y requisitos canónicos;
agrega `clientName` de su misma consulta para identificar al titular al retornar.
No reserva números ni concede apertura. La ficha de cliente y el diálogo general
consumen el mismo contexto, y los comandos siguen revalidando en transacción.
`ClientAccountsPanelComponent.section` reutiliza afiliación/cumplimiento sin una
segunda implementación; sus formularios no se anidan en el de apertura.
La documentación se completa en el expediente existente, con estado del router
limitado a IDs/motivo/clave. Se valida su forma y se descarta cualquier autoridad
supuestamente incluida. Al regresar siempre se reconsulta al backend.
[Contrato, pruebas y límites](../backend/docs/accounts/CLIENTS_MEMBERS_ACCOUNTS_LIFECYCLE.md).

## Panel Admin: proyecto independiente —2026-10-31

El frontend, backend y schema propios del panel se mantienen exclusivamente en
`/Users/wilmegonzalez/Documents/GitHub/algocredito-admin`.
No editar ni reconstruir Admin en este checkout público. Aquí permanecen el
API público, workers, Financial Core, historial principal, puente SQL y custodio
documental. Las utilidades compartidas necesarias se copiaron al proyecto Admin.
Las pruebas cruzadas se componen en temporales desde ambos checkouts; no hay
imports runtime ni fuentes enlazadas entre proyectos. [Guía Admin](../../algocredito-admin/README.md).


## Canal jurídico Admin/público

El público incorpora un listener Unix privado en su proceso existente; nunca se monta
en el API TCP. Admin autentica sesión/MFA/reauth/RBAC y firma un alcance exacto de
empresa, vínculo, documento, versión y propósito. Custodio verifica HMAC dedicado,
nonce durable, RLS/snapshot y bytes confinados. No hay permisos Linux documentales
compartidos ni grants SQL nuevos. Constancias e invalidaciones en audit Admin append-only;
intención → función oficial179/guardas176–177 + auditoría/recibo principal → confirmación
Admin recuperable. Sin2PC; sin constancia vigente no hay nueva aprobación.

Contratos administrativos nuevos (POST, cookie/CSRF y reauth):
`/institutions/:tenantId/links/:linkId/documents/:documentId/download` recibe
`{expectedVersion}`; `/review` recibe `{expectedVersion,observations,outcome}` y devuelve
`{reviewId,result}`. `/decision` conserva contrato y añade `reviewId` para APPROVE.
Capacidades derivadas de handshake firmado, nunca de un flag. El GET legado sigue503.
Lectura confinada: Linux fija ancestros con procfs; Darwin usa openat mediante
el intérprete fijo `/usr/bin/python3 -I -S`, sin shell ni entorno heredado, con
límite3s/10MiB. El probe de capacidad verifica el adaptador antes de informar
disponibilidad. Los nombres de archivo siguen resueltos por el custodio desde
IDs registrados; no se incorporan rutas desde el navegador. La raíz local relativa
se resuelve como en el almacenamiento público, conservando validación canónica.
[Contrato, seguridad, actualización y límites](ADMIN_INSTITUTION_EVIDENCE_REVIEW.md).

## Presentación y Passkeys del Admin

El panel conserva su API, sus sesiones por cookie HttpOnly/CSRF y sus dos conexiones
separadas. `admin/passkeys.ts` usa SimpleWebAuthn instalado sobre tablas exclusivas de
Admin; no integra repositorios ni credenciales WebAuthn del público. Proporciona login
con verificación del dispositivo, reautenticación y gestión propia desde «Mi acceso».
RP/origin se derivan de la configuración propia, nunca del navegador. Contraseña+TOTP
se conserva para activación, alternativa de acceso y primera inscripción de llave.
Catálogo de presentación en `frontend/admin/src/app/shared/labels.ts`, sin traducir el
contrato HTTP ni cambiar permisos o decisiones del servidor. [Contrato](ADMIN_PANEL.md).

## Validación HTTP: compatibilidad de seguridad

Zod oficial valida en backend. `shared/zod-compat.ts` preserva opcionalidad de PATCH y el
formato ISO previamente admitido; no decide operaciones ni resultados económicos.
Los servicios/SQL de productos conservan su merge/transacción/auditoría existentes.
Los códigos de error de aplicación y campos se mantienen; los issues técnicos internos
pertenecen a la biblioteca. [Contrato y pruebas](../backend/docs/ZOD4_SECURITY_COMPATIBILITY.md).


## Alcance inicial del MVP de producción

El corte inicial conservaba179/Admin1 y el modelo de tres roles. La configuración pública publica
`passwordRecoveryEnabled`; los perfiles Admin publican disponibilidad técnica separada
de permisos. El backend bloquea recuperaciones sin entrega; el bloqueo documental inicial fue
sustituido por el canal acotado descrito arriba. Ese cierre no agregó mecanismo documental, WebAuthn, SMTP ni lógica financiera;
la extensión WebAuthn posterior está descrita arriba.
El entrypoint Admin establece una marca interna para configuración; la variable de entorno
sola no relaja requisitos públicos. Ensayo pareado restaura ambas bases y coteja recibos
contra intenciones sin exigir confirmaciones distribuidas que podrían estar pendientes.

## AlgoCrédito Admin: base administrativa independiente

Se reutilizan API privado `backend/src/admin` y frontend `frontend/admin`. Identidades,
roles, sesiones, solicitudes y auditoría administrativa viven en `algocredito_admin`,
con ledger/migrador propios. El API público y los datos financieros permanecen en
principal. Tres roles distintos: runtime público solo principal, runtime administrativo
solo Admin y puente explícito solo principal con columnas/funciones limitadas, sin
lectura financiera ni secretos públicos. CONNECT público se revoca en ambas bases;
los dueños/migradores son otros roles. RLS/FORCE RLS y guardas jurídicas176/177 intactas.

Pools separados, sin enrutamiento heurístico SQL. Una intención durable en Admin precede
al efecto y recibo idempotente atómicos en principal; después se confirma EXECUTED en Admin.
Reintentar recupera el recibo; cancelar tras producir efecto se bloquea. No hay transacción
distribuida ni segundo motor financiero. Recuperación pública conserva sus tokens en
principal y usa actor administrativo opaco, sin FK entre bases.

178 y su baseline/checksums se conservan;179 retira las seis tablas heredadas bajo lock y
cotejo de copia cuando contienen datos. Instalación vacía restaura179 directamente y
AdminDDL1 genera identidad propia; las extensiones usan su ledger independiente.
El estado aplicado y los límites de acceso a producción se consultan en PROJECT_STATE. [Contrato, provisión, fallos y rutas](ADMIN_PANEL.md).

## Eficiencia de presentación y observación

El formato numérico web conserva Intl y sus reglas; un mapa FIFO de hasta16
formateadores reutiliza solo opciones de precisión. No almacena importes, balances,
permisos ni identidades; no cambia roundMoney ni cálculos del backend. El contador
de notificaciones visible conserva la coordinación por empresa/usuario, pausa el
temporizador al ocultarse y libera su lease; vuelve a consultar al regresar.
Programación fuera de Angular y entrada para resultados, sin pausar sesión/MFA ni
workers. Peticiones previas se cancelan al cambiar identidad/destruir.

Métricas HTTP ordena una copia por ventana y calcula sobre ella sus percentiles;
la captura sigue siendo actual, acotada y protegida por audit.view. No se cachean
respuestas financieras ni se cambia el pool o SQL. Caché/prebundle de desarrollo
no se habilitan: el ensayo aislado detectó mayor RSS en reposo.
[Mediciones, alternativas descartadas y alcance](RESOURCE_EFFICIENCY.md).

## Una institución operadora por empresa

El tenant es aislamiento técnico y tiene una única identidad jurídica financiera
estable. `organizations` conserva al suscriptor de AlgoBack; no se modifica su
identidad comercial. `tenant_operator_versions` registra, bajo RLS/FORCE RLS,
la operadora original y revisiones de nombre/representación de la misma entidad.
No añade dimensiones institucionales a Caja/Mayor ni libros paralelos.

El primer hecho financiero y la aprobación de representación comparten un lock
de selección; una identidad ya fijada no serializa todas las operaciones. Las
operaciones nuevas que necesitan representación toman SHARE de su aprobación,
para excluir revocaciones concurrentes. La historia completa, incluidos contratos,
préstamos cerrados, autorizaciones fiscales y obligaciones laborales, impide
sustituir a la entidad aunque el saldo sea cero. El preflight rechaza emisores
históricos contradictorios sin reasignarlos.

`financial_organizations_177` es una vista security_invoker de identidad operativa;
los servicios documentales y fiscales la consultan para nuevas emisiones.
Préstamos nuevos guardan `operator_identity_snapshot`; contratos y recibos de
préstamos anteriores conservan al acreedor original mediante sus snapshots.
`financial_loan_issuer_177` resuelve esa precedencia histórica. No cambia importes,
asientos, cálculos, numeraciones ni firmas.
[Contrato, endpoints, restricciones y pruebas](../backend/docs/accounts/SINGLE_FINANCIAL_OPERATOR.md).

## Navegación administrativa de Cuentas

`/cuentas` conserva la operación y `/cuentas/:id` el detalle. La misma AccountsPage,
con dato de ruta `accountsSettings`, compone `/configuracion/cuentas` y sus cuatro
secciones mediante `seccion=productos|habilitacion|debitos|nombres`. No se duplica
servicio ni flujo financiero. Marcadores operativos `pestana=products|configuration`
redirigen a la sección compatible, con autorización y sin ciclos. Guards, sidebar
y secciones exigen consulta más el permiso administrativo correspondiente.
GET `/accounts/enablement` añade `institution.identityIssues: string[]` como
orientación de solo lectura usando la validación fiscal existente. No cambia
las guardas de declaración, OWNER/MFA ni la respuesta de operaciones monetarias.
[UX, permisos y validación](../backend/docs/accounts/CUSTOMER_ACCOUNTS_CONFIGURATION_UX.md).

## Representación y habilitación de Cuentas

Se reutiliza el flujo176 OWNER/MFA/evidencias privadas/revisión independiente y
revocación. Su aceptación histórica no concedía poderes sobre todo el tenant:
una solicitud nueva con alcance `INSTITUTION-177-1` debe ser revisada para fijar
una operadora representada. Se conserva el replay idempotente176 sin nuevos poderes.
La representación incluye fecha final cuando corresponda; revocarla no elimina
la operadora ni obligaciones. Una nueva representación solo puede mantener la
misma entidad fiscal.

La aprobación no habilita Ahorro. Sigue exigiendo declaración efectiva,
tratamiento fiscal soportado, perfil fiscal de la operadora, controles comerciales
y permisos. Solo esos escenarios coherentes superan el bloqueo anterior del
emisor. Retenciones no implementadas continúan bloqueadas. La gestión de nombre
directo usa POST `/accounts/enablement/operator-name`, OWNER real, contraseña/MFA,
evidencia LEGAL_BASIS, revisión esperada e idempotencia; no cambia al suscriptor.
[Modelo y compatibilidad](../backend/docs/accounts/SINGLE_FINANCIAL_OPERATOR.md).

## Habilitación institucional de Cuentas (3D)

La admisión regulatoria acepta una declaración OWNER efectiva o conserva el
contrato firmado161 anterior; una prohibición explícita de plataforma prevalece.
Dos tablas append-only documentan revisiones y evidencia privada reutilizando
stored_files. Backend revalida OWNER real, MFA y organización; PostgreSQL impone
RLS/FORCE RLS, identidad, alcance, evidencia y orden de versiones. No hay emisor
criptográfico nuevo ni control jurídico oficial automatizado.

GET /accounts/enablement; POST /accounts/enablement/:productType;
POST /accounts/enablement-documents; GET /accounts/enablement-documents/:id/content.
Tenant exclusivamente de sesión. Gestión: organization.manage más OWNER real;
lectura documental: OWNER/audit.view. Solo ahorro a la vista; cooperativa exige
MEMBER vigente al abrir. Guardas fiscales admiten exclusivamente el tratamiento
soportado, sin modificar devengos ni fórmulas. Devolución histórica limitada
expresamente autorizada en retiro; demás controles financieros intactos.
[Contrato y alcance](../backend/docs/accounts/CUSTOMER_ACCOUNTS_OWNER_ENABLEMENT_PHASE_3D.md).

## Seguridad y operación independiente de Cuentas (3C.2)

El runtime se provisiona sin ownership, elevación ni membresías administrativas.
El procedimiento database-role-separation.sh inspecciona por defecto; transferir
requiere autorización, mantenimiento sin otras sesiones y backup completo probado.
Solo objetos explícitos de la base/public, sin REASSIGN OWNED ni cambios de roles o
conexiones. ACL canónicos sirven a instalación/migración/restore y retiran PUBLIC
EXECUTE, TEMP y UPDATE de secuencias; importador y respaldo permanecen separados.

OPERATIONAL_SNAPSHOT_PATH habilita un productor privado0600/atómico en server.ts:
lecturas READ ONLY con contexto tenant interno, hasta20 empresas/min y reconciliador
canónico; sin dinero, reparación ni endpoint HTTP nuevo. Salud de cuatro workers,
cobertura, atrasos y pool agregados; una señal del proceso anterior se descarta.
Python independiente comprueba readiness/schema y señal privada. Timer systemd
sin dependencia del API, renderizado por Ansible; gate requiere timer+workers/señal,
no solo200. Avisos con códigos permitidos a journal; receptor externo y sondeo de
host completo requieren configuración operativa posterior. Sin credencial de DB.

[Contrato, runbooks, límites y pruebas](../backend/docs/accounts/CUSTOMER_ACCOUNTS_OPERATIONAL_READINESS_PHASE_3C2.md).

## Capacidad y admisión de conexiones (3C.1)

Cierre: el harness separa establecimiento TCP y concurrencia HTTP, e incorpora
control sin aplicación/SQL para no atribuir resets locales al motor. Alternativa
20 activos/4 por tenant, cola1024/64 y2s medida sin activar ni cambiar defaults;
capacidad demostrada solo hasta1,000 lecturas HTTP/20 empresas con conexiones
preparadas. No certifica500 empresas, SLO productivo, workers combinados ni50,000.


core/database/admission.ts ofrece backpressure opt-in antes de pool.connect;
withTenant aporta tenant interno, nunca headers. Límites/round robin por instancia,
cola/espera acotadas y permiso hasta client.release, incluso si el HTTP se desconecta.
Aborto cancela solo espera previa, no transacción activa. Sin cambiar BEGIN,
SET LOCAL/RLS, COMMIT/ROLLBACK, motores financieros ni confirmación síncrona.
DB_ADMISSION_ENABLED=false por defecto; máximos efectivos≤DB_POOL_MAX. El gate no
cubre pool.query directo ni pool regulatorio. No es una garantía de equidad global.

503 DATABASE_QUEUE_FULL/TENANT_BUSY/QUEUE_TIMEOUT/REQUEST_ABORTED con Retry-After1s.
Los códigos completos comienzan DATABASE_; no se reintenta dinero automáticamente.
GET /api/operations/metrics conserva audit.view y añade admisión/picos/timing acotado,
CPU acumulada y pico HTTP; SQL observado incluye red/bloqueos, no valores ni SQL.
Cierre HTTP sin finish se registra499 una vez, sin liberar prematuramente un cliente.

Escalar requiere presupuesto de pools por flota, rate limit compartido (actualmente
memoria por proceso), almacenamiento coherente, workers y proxy/DPoP probados. Los
locks de sesión de retención/AlgoBack impiden tratar PgBouncer transaction como un
cambio transparente; sin instalarlo ni tocar Billing. [Contrato, modelo y evidencia](../backend/docs/accounts/CUSTOMER_ACCOUNTS_CAPACITY_PHASE_3C1.md).

## Endurecimiento operativo de Cuentas (3C)

El reconciliador canónico de ACL prevalida identidad runtime frente a ownership y
membresías elevadas de la aplicación antes de GRANT/REVOKE; no reasigna propietarios.
GET `/api/operations/metrics` conserva `audit.view` y añade salud de bucles:
`lastSuccessfulRunAt`, `lastDurationMs`, `issues`, `lastIssueAt`, `lastIssueCode`.
Los errores atendidos por tenant se reportan en contexto AsyncLocalStorage sin
alterar transacciones, calendarios, decisiones ni reintentos financieros. Éxito
del bucle no sustituye resultado del runner; métricas no son auditoría durable.
`lastFailure` expone código acotado, no texto privado del driver.

Sonda externa de solo lectura en deployment/tools/accounts-readiness-probe.py:
HTTP/schema, sin credenciales, redirecciones ni bypass de métricas autenticadas.
Programación independiente/API-workers y validación productiva pendientes.
[Contrato operativo, recuperación y límites](../backend/docs/accounts/CUSTOMER_ACCOUNTS_PRODUCTION_HARDENING_PHASE_3C.md).

## Apertura presencial de cuentas (3B)

La ruta /cuentas compone Clientes y Cuentas en workflows/account-opening.page.ts;
reutiliza formulario, payload y API de Clientes sin dependencia circular entre
features. GET /accounts/opening-context?clientId=UUID (accounts.open + clients.view)
orienta requisitos usando las guardas de elegibilidad existentes, autorización
firmada y cupo canónico; no reserva ni genera dinero/numeración. Solicitud y
aprobación revalidan en sus transacciones previas. Listado añade requestedByName y
búsqueda por producto/código/sucursal/solicitante; bandeja paginada. Depósito permanece
separado en la cuenta activa, con el componente de Caja existente. Sin schema nuevo.
[Contrato y límites](../backend/docs/accounts/CUSTOMER_ACCOUNTS_OPENING_PHASE_3B.md).

## Cuentas: capacidad incluida en el plan

GET /accounts/availability añade capacity {used,limit,remaining,canRequest}. account-capacity.service reutiliza entitlements, companyWideRead y bloqueo transaccional tenant para solicitudes y aprobaciones; no hay contador persistido ni cambios de contrato externo. HTTP409 ACCOUNT_CAPACITY_REACHED solo en admisión. Sin migración ni modificación de operaciones monetarias.

[Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_COMMERCIAL_CAPACITY.md).

## Numeraciones comerciales Cloud

Schema155 agrega formatos y reservas por tenant/módulo, con RLS/FORCE RLS.
Schema156 permite ajustar el próximo ordinal libre mediante generaciones de
reservas en el período actual; conserva la historia y los cerrojos existentes.
`modules/numbering` centraliza formato seguro, preview y reserva transaccional;
los helpers comerciales de Loans, Contracts, Receipts, Employees y Payroll lo reutilizan.
Schema157 incluye contratos y reserva de hasta50 caracteres (otros módulos32),
sin alterar loan_contracts. El número se resuelve antes del snapshot/PDF y revierte
con su transacción. La pantalla reutiliza settings-card, IconComponent y experience.
Schema158 añade CASH_INCOME/CASH_EGRESS: `nextCashOperationCode` reserva CJ/EG de
la empresa dentro de la transacción existente de cada operación de caja; los
códigos históricos quedan congelados como piso en `cash_sequence_legacy_codes`.
El código de cajero es identidad (CAJ0001…), no un consecutivo: PATCH
`/api/cash/cashiers/:id/code` (`cash.cashiers.manage`, motivo, auditoría); PATCH
`/api/cash/cashiers/:id/sequence` responde410. Recibos nuevos con jornada añaden
`cashInfo.incomeOperationCode`; los anteriores se reimprimen sin cambios.
Schema159 sella los códigos en las cinco tablas originales mediante guardas
invoker/RLS y procedencia transaccional de la reserva existente. Los campos
xid8/boolean son internos, sin defaults/backfill ni contrato HTTP nuevo. Permite
la asignación inicial en alta/confirmación/despacho/activación y rechaza cambios
posteriores, conservando las guardas y transiciones financieras anteriores.
No sustituye cálculos ni numeración fiscal/contable. `organization.manage`
autoriza GET `/api/numbering`, POST `/api/numbering/preview` y PUT `/api/numbering`.
Angular expone Administración → Numeraciones y secuencias. [Contrato, inventario
y concurrencia](../backend/docs/numbering/design.md).

## Referencia de recibos nuevos

`payments.receiptNumber` conserva su tipo string y autoridad backend.
Formato predeterminado: `REC-AAAA-NNNNNN`; los futuros recibos pueden utilizar
el formato comercial configurado por la empresa.
Consultas, PDF, impresión y auditoría muestran la referencia persistida;
los identificadores históricos y reintentos no se reformatean. No se añade
tabla de contadores ni cerrojo consultivo entre cobros: el UNIQUE existente
arbitra colisiones, con savepoint y reintento exclusivo del INSERT. Detalle en `DECISIONS.md`.

## Presentación compartida

`frontend/src/app/shared/styles/_experience.scss` define la base visual de los
componentes y patrones existentes, emitida globalmente en styles.scss. Encabezados,
superficies, controles, tablas y estados heredan los tokens semánticos actuales;
las variantes de selección/plegables comparten mixins. La presentación no decide
permisos, tenant, estados ni resultados financieros. [Contrato y validación](../frontend/docs/VISUAL_FOUNDATION.md).

## Asistente inicial Cloud (schema154)

`GET/POST /api/onboarding` exige organization.manage y tenant de la sesión.
Módulo separado route/controller/service/repository; `organizations.onboarding_state`
guarda solo progreso v1, revisión, omisiones y finalización. Lock de empresa y
revisión esperada protegen concurrencia; auditoría transaccional sin duplicados.
Registro Cloud inicializa el documento; empresas existentes permanecen NULL.
Angular ofrece guía y aviso no bloqueante, reutilizando pantallas de configuración.
Las rutas de metadatos se montan después de auth/contexto y antes de escritura por
suscripción; no abren operaciones del negocio ni cambian Billing o entitlements.
El sello de readiness es independiente. [Contrato y evidencia](../backend/docs/onboarding/design.md).

## Corte diario / API de conciliación (149)

`GET /api/operational-day` entrega activity.collectedAmounts como
array `{currency, amount, payments}`; amount es texto NUMERIC, no float ni
conversión. collectedAmount conserva el escalar únicamente con cero/una moneda
(cero si no hay pagos), y es null en multimoneda; collectedCurrency es null
salvo una sola moneda. Angular presenta los códigos reales de cada total.

Close/reopen comparten la función149 con las guardas existentes de pagos,
desembolsos y físico: writers shared, closer exclusive, hasta fin de la
transacción tenant. No hay transacción distribuida ni nuevo motor de dinero.
OCL-04 corregido: la identidad sigue tenant/date. Consulta/historial/cierre/
reapertura exigen permiso efectivo propio y canViewAll del contexto resuelto
por backend. Solo entonces runWithBranchContext aplica ALL a la transacción
completa; snapshot y todos sus pendientes incluyen todas las sucursales.
No modifica RLS/tenant ni el contexto de otras consultas de la petición.
Consulta/historial requieren reconciliation.view + scope empresarial; scope
limitado recibe403 OPERATIONAL_DAY_COMPANY_SCOPE_REQUIRED sin snapshot global.
GET agrega capabilities `{canClose:boolean, canReopen:boolean}` derivadas de
permisos existentes. Angular las presenta; backend revalida en cada mutación.
Tener branches.view-all no concede operational-day.close/reopen. No hay nuevo
permiso, formulario, motor ni migración OCL-04.
[Contrato y aceptación](../backend/docs/OPERATIONAL_CLOSINGS_RECONCILIATION_AUDIT.md#ocl-04-enterprise-wide-closing-remediation).

El core financiero existente tiene estado **FINANCIAL CORE PROTECTED** por su
semántica certificada, no por congelación de paths. La
[política documental](FINANCIAL_CORE_PROTECTED_BASELINE.md) y el
[inventario de impacto](FINANCIAL_CORE_SCOPE.json) indican qué debe preservarse;
los cambios de plataforma separados que no alteran semántica financiera pueden
realizarse normalmente. No se añaden motores, componentes de runtime ni gates
técnicos para esta protección.

Estado y versiones: [PROJECT_STATE.md](PROJECT_STATE.md). Arquitectura detallada
vigente: [ARQUITECTURA_PLATAFORMA.md](../backend/docs/ARQUITECTURA_PLATAFORMA.md).

## Rondas históricas del día operativo (Audit15.2)

`operational_day_closures` conserva la identidad tenant/date y el estado
operacional CLOSED/REOPENED. Cada confirmación captura una ronda en
`operational_day_closing_rounds`; reaperturas se vinculan en
`operational_day_round_reopenings`. Ambas guardan evidencia inmutable, sin
otro closing engine ni cambio de `dayActivity`. Captura trigger dentro de la
misma TX/lock149; runtime solo SELECT en historia y mínimo privilegio canónico.

`GET /api/operational-day/history` conserva por defecto array/una fila por
fecha. Opt-in `rounds=true`, `operationalDate`, `roundId` y cursor `beforeRound`
requiere reconciliation.view + canViewAll; cursor exige fecha. El historial
expone UUID/ordinal/provenance/snapshot original y reapertura separada.
`operationalStatus` representa estado actual; `isCurrent` solo es true para
última ronda de día CLOSED. Un día REOPENED no se presenta como cerrado.

`LEGACY/0` conserva exclusivamente la foto sobreviviente y no afirma su ordinal
original. UI Operations consulta bajo demanda,30 filas/página, campos ausentes
“No conservado” y monedas originales sin sumarlas. Reportes actuales no consumen
rondas automáticamente ni duplican dinero. No exportador histórico nuevo.
[Contrato, migración y límites](../backend/docs/HISTORICAL_DATA_INTEGRITY_AUDIT.md#x-audit152--historical-closing-rounds--immutable-snapshot-preservation).

## Capas

| Capa | Propiedad |
| --- | --- |
| Angular | Presentación, interacción, estado de pantalla y validación útil |
| Express/TypeScript | HTTP, autorización, casos de uso y transacciones |
| PostgreSQL | Datos, restricciones, RLS/FORCE RLS, locks, auditoría e integridad |
| Deployment | Artefactos, configuración root-only, migración, backup y readiness |

Ruta interna: `routes → controllers → services → repositories → PostgreSQL`.
Controladores no contienen SQL ni reglas de negocio. Una operación que toca
varios dominios posee una transacción única y un solo `PoolClient`.

## Tenancy y seguridad

`CLOUD` es multi-tenant; `ON_PREMISES` conserva columnas, contexto y RLS aunque
use tenant fijo. Backend obtiene tenant desde sesión/configuración confiable;
cliente nunca envía tenant efectivo. Consultas tenant-owned usan alcance tenant
y contexto RLS. No usar `BYPASSRLS`.

Sesiones, DPoP, MFA, autorización contextual, auditoría e idempotencia cruzan
dominios. Fecha operativa y zona horaria vienen de empresa/backend.

## Expediente del cliente y privacidad de lectura

`clients` conserva identidad/contacto/perfil del prestatario; users/memberships,
empleados y garantes siguen siendo entidades distintas. No hay otro expediente,
timeline o almacén documental paralelo. Listado, resumen, historial y exportación
CLIENTS respetan la cartera asignada; el timeline requiere el permiso de su tipo
de expediente y filtra préstamos/documentos por sus permisos específicos.
`client-lifecycle.rules.canReadArchivedClients` reutiliza el acceso a archivados
de la ficha en sus rutas auxiliares; no altera restricciones de lifecycle.

La ficha 360° usa las cifras de crédito del expediente existente. El detalle
`GET /api/clients/:id` devuelve los valores neutros del contrato si falta
`loans.view`. Las promesas requieren además `collections.view`.
El ahorro usa `GET /api/accounts/summary?clientId=…`, con el permiso de cuentas
y el filtro de titular que ya aplica el servicio. Los importes del subledger
siguen siendo texto decimal exacto. El préstamo conserva su vista de pagos.

`GET /api/clients/:clientId/guarantees?page=…` es de solo lectura. Exige ver
clientes, garantías y préstamos. Filtra el expediente y el préstamo por
empresa, sucursal y cartera, y mantiene la política de archivados. Devuelve
hasta 25 vínculos y `hasMore`. Distingue garantías del expediente de coincidencias
exactas entre el documento del garante y del cliente (tipo, país y número
normalizado). No devuelve el número de documento ni deduce titularidad de los
bienes por nombre.

El GET `/api/clients/document-availability` acepta `issuingCountry` ISO2 opcional
para pasaportes. Si un duplicado existe pero su expediente está restringido,
responde `available:false, existing:null`; consumidores deben mostrar aviso
genérico. La validación definitiva sigue en los índices únicos existentes.
Compatibilidad, inventario y evidencia:
[Customer / Credit File Audit](../backend/docs/CUSTOMER_CREDIT_FILE_AUDIT_1_3_16.md).

## Passkeys / WebAuthn

Passkeys se integran al login/sesiones DPoP existentes; no crean otro RBAC ni
métodos financieros. Identidad global `users` posee credenciales y challenges
WebAuthn (schema146). Tenant/membership/permisos se resuelven con la política
existente después de verificar firma, RP/origin y UV server-side. Challenges
ligados a DPoP, de un uso; selección inicial multiempresa conserva un ticket
verificado, consumido en la transacción que emite sesión. Password+TOTP sigue
vigente. `authentication` opcional en la respuesta de sesión expresa método,
phishingResistant y recent-auth persistidos, nunca autoridad del frontend.

`/api/auth/passkeys` expone login/options y login/verify anónimos con DPoP
inicial; listado, registro, step-up, renombre y revocación requieren sesión.
RP/origins vienen de `WEB_URL` configurado en backend, no de headers arbitrarios.
Registro/gestión exige autenticación fuerte reciente y máximo4 por identidad.
Revocación conserva historia e invalida sesiones por auth_version global.
Contrato de rutas, seguridad y validación:
[Passkeys/WebAuthn](../backend/docs/PASSKEYS_WEBAUTHN.md).

## Ciclo de sesión y factores MFA (1.3.16)

La sesión principal/refresh mantiene su expiración absoluta, separada de
recent-auth, step-up y challenges. Un401 de factor conocido en su ruta se
propaga sin logout ni repetición; un401 de sesión admite una renovación y,
si sigue inválida, termina. Renovación usa single-flight/Web Locks existentes;
429/5xx/red no destruyen sesión ni clave DPoP, incluido bootstrap de la SPA.

Authentication rate limit usa método/patrón de ruta e identidad verificada
cuando existe; anónimos usan IP. Límites/ventanas no aumentan. Nginx canónico
proxifica a loopback: TRUST_PROXY habilitado confía solo en loopback. CORS
expone Retry-After. [Auditoría y límites de evidencia](../backend/docs/MFA_PASSKEY_SESSION_AUDIT_1_3_16.md).

## Datos y workers

Servicios escriben hechos y auditoría dentro transacción; outbox/eventos
persistidos desacoplan notificaciones. Fallo de notificación no revierte hecho
financiero confirmado. Workers consumen trabajo persistido, no decisiones del
frontend.

La bandeja (`notifications`) es autónoma: guarda título, texto, recurso,
metadata permitida, fecha, destinatario y empresa. Su enlace al evento del
outbox es opcional desde 150 (ON DELETE SET NULL), así que la retención purga
eventos vencidos sin borrar avisos. La poda de la bandeja tiene una sola
autoridad, `prune_notifications_075` (151), que llama `pruneInbox`. No borra
un aviso con entrega push pendiente, en proceso o con reintentos. Esas
entregas vencen a los 7 días (SKIPPED con `DELIVERY_EXPIRED`), también sin
FCM configurado.

Los códigos de altas de empleados salen de `nextEmployeeCode` en el repository,
dentro de la transacción del servicio. Un lock empresa/año serializa las altas;
RLS y la unicidad existente conservan el aislamiento. Detalle del formato y
compatibilidad histórica: [Empleados y nómina](../backend/docs/EMPLEADOS_Y_NOMINA.md#código-del-empleado).
El PATCH de expediente rechaza campos de remuneración; cambiar salario
conserva su endpoint, permiso, fecha de efecto y motivo específicos.

La actualización `PATCH /api/organization-settings` exige `policyChangeReason`
recortado, de 1 a 1000 caracteres; el backend valida y audita el cambio.
Si la identidad legal ya está declarada o se declara en esta petición,
`legalName` es obligatorio; su ausencia devuelve 422 antes de llegar al CHECK
de PostgreSQL.

## Integraciones

Cierre y control contable (schema 144) expone bajo `/api/accounting` cierre
anual (`year-end`, `year-end/preview`, `year-end/closes`, reverso), adopción de
la contabilidad (`adoptions`, integridad, aprobación con doble firma y
reconstrucción por lotes), tablero de conciliación (`reconciliation-dashboard`),
salud (`health`), auditoría y soportes de asiento (`entries/:entryId/audit`,
`supports`) y política de conservación (`retention`). Todo es de la empresa
entera (exige vista de todas las sucursales). Modelo en
`backend/docs/CONTABILIDAD_MODELO.md`.

Estados financieros (schema 143) exponen `GET /api/accounting/financial-statements/:statement`
(situación, resultados, patrimonio, flujo, comprobación, diario, mayor, auxiliar
de cartera) con fechas, comparativo, acumulado, moneda, escala y dimensiones;
drill-down `/:statement/lines/:lineId/accounts` y `/accounts/:accountId/lines`
(con la operación original); exportación `/:statement/export` (PDF/XLSX con la
infraestructura de reportes) y configuración bajo
`/api/accounting/financial-reporting`.

Capa fiscal (schema 142) expone bajo `/api/accounting/fiscal` perfil
tributario, códigos, tratamientos por concepto, secuencias NCF/e-NCF,
comprobantes (desde cobro, de proveedor, manuales y anulación), formatos
606/607/608/609 con vista previa, exportación TXT con SHA-256 y registro de
presentación, IR-2 (líneas, mapeos, ajustes, reporte) y conciliaciones fiscal ↔
contable. Configuración, formatos e IR-2 exigen vista de toda la empresa.

Contabilidad operativa (schema 141) expone bajo `/api/accounting` mapeos de
banco, gastos con pago directo o por cuenta por pagar, pago bancario de nómina
y conciliación por línea de diario. Caja recibe `bankAccountId` para traslados
bancarios y `expenseId` para egresos de gasto autorizado. El backend deriva
tenant, cuentas y dimensiones del origen dentro de una transacción.


AlgoBack es frontera externa de suscripción/entitlements. Contrato específico:
[algoback-plan-contract.md](../backend/docs/integrations/algoback-plan-contract.md).
Precios SaaS no se mezclan con dinero de préstamos. Detalle:
[ALGOBACK_BILLING_FINAL.md](../backend/docs/ALGOBACK_BILLING_FINAL.md).
Antes de contratar, Angular crea una payment-session `elegir_tarjeta` y el
navegador consulta directamente los métodos activos de AlgoBack. La consulta
ocurre automáticamente al entrar, sin abrir el administrador. La UX exige una
tarjeta con verificado=true, no marcada inactiva, cuyo ID coincida con la tarjeta
cobrable de #21. Antes de crear o cambiar una suscripción, el backend
consulta con firma `GET /api/w/clientes/:tenant_id/metodo-pago` y solo ejecuta
`POST /api/w/suscripciones` si `apta_para_cobro` es verdadero. AlgoBack devuelve
la tarjeta que cobraría (predeterminada o, si no hay, la activa más reciente)
y su condición de vencimiento. Esta respuesta no se persiste ni se acepta
desde el navegador. Verificación y creación son dos llamadas separadas, no una
operación atómica. Los métodos del tenant se muestran separados de
`tarjeta_recurrente`, que proviene del GET de la suscripción. El alta usa
`agregar_tarjeta`; la eliminación usa una sesión nueva `eliminar_tarjeta` y
`DELETE /pago-externo/metodos-pago/:id` directamente desde el navegador.
AlgoBack aplica las restricciones y la UI actualiza la lista tras un borrado.
El enforcement real externo de dependencias/propiedad y la sustitución del
vínculo no están certificados por esta mejora: #4 solo da una máscara y #17
marca predeterminada. No se usan máscaras para autorizar ni inferir sustitución.
`GET /subscription/billing?checkPaymentMethod=true` añade opcionalmente
`paymentMethodCheck: {chargeable: boolean|null, methodId: number|null}` desde
#21, resuelto con tenant de sesión. null significa comprobación no disponible,
no ausencia de tarjeta. No se persiste ni expone vencimiento o tokens. #21 no
aporta prueba server-side de verificación; esa garantía comercial sigue
pendiente del contrato externo. Las consultas UI son single-flight y una
respuesta antigua no puede habilitar tras una comprobación fallida más nueva.
`GET /subscription/billing` expone `chargeStatus` desde
`GET /api/w/suscripciones/:id` cuando AlgoBack responde: intentos fallidos,
último error y estado del último pago. Si la consulta falla, el campo es `null`;
el estado confirmado de la suscripción conserva su procedencia remota.
`POST /subscription/billing/charge-first` permite al propietario pedir el
primer cargo después de confirmar tarjeta recurrente. Reutiliza la operación
durable y la clave idempotente para cualquier reintento. La respuesta de
billing indica `canChargeNow` solo antes de la primera fecha automática.
La preparación local de un link PENDING sin ID ni intento de alta remoto no
retira la prueba vigente si falla el precheck. Billing sincroniza diferencias
de tarjeta/ciclo/fecha/importe confirmadas en #4 y cierra comandos de estado
pendientes solo ante el estado remoto esperado. Matriz y alcance local:
[billing-e2e-matrix.md](../backend/docs/integrations/billing-e2e-matrix.md).

Schema 145 admite opcionalmente `internal_full` desde el mismo
`GET /api/w/planes` y GET de suscripción: cero precios, seis módulos y cinco
límites ilimitados. El entitlement confirmado usa los guards existentes.
El catálogo público y las recomendaciones filtran el subconjunto comercial;
los comandos de cliente rechazan seleccionar el interno y modificar/cobrar
una suscripción interna. Billing expone `billingMode` para la presentación.
`POST /internal/platform/tenants/:tenantId/subscription/algoback-link`
reutiliza la autenticación M2M firmada para confirmar una suscripción ya real,
verifica la identidad del cliente remoto y registra actor/motivo en transacción.
No crea ni asigna el plan en AlgoBack. Contrato y pendientes del servidor externo:
[algoback-internal-plan-design.md](../backend/docs/integrations/algoback-internal-plan-design.md).

La sesión y `GET /api/subscription` incorporan `subscription.entitlements`
versión 1, sin retirar los campos anteriores. `getEffectiveEntitlements`
reutiliza la selección de autoridad de `refreshSubscriptionAccess`; módulos,
recursos, asientos y originación consumen sus features/cupos. Los locks y conteos
permanecen en backend. Angular usa `EntitlementsService`, con el catálogo tipado
generado desde el contrato backend, y no recalcula acceso por precio o plan.
Inventario, claves, fuentes, TTL, errores y pruebas:
[effective-entitlements.md](../backend/docs/integrations/effective-entitlements.md).

## Transporte HTTP y readiness de deployment

Nginx posee HSTS, X-Frame-Options DENY, nosniff, Referrer-Policy y
Permissions-Policy en las respuestas públicas. En API oculta sus equivalentes
upstream y emite una copia explícita; no hereda la CSP del frontend. El backend
posee la CSP de cada documento API y los demás headers de Helmet; Nginx transmite
esa CSP una sola vez y aplica fallback restrictivo sólo a errores sin upstream.
Los locations API/interno deshabilitan gzip; estáticos conservan compresión.

Update, status, verify y gate comparten el parser de health: HTTP 2xx y objeto
JSON `status:"ok"`. Update espera systemd activo con presupuesto 90 s/intervalo
2 s configurables; verificadores one-shot limitan la petición a 10 s. Rollback
nunca revierte schema y sólo reactiva una versión compatible.
Evidencia local y límites respecto al servidor:
[production-operational-closure.md](../deployment/reports/production-operational-closure.md).

## Documentación profunda reutilizada

- Caja: [docs/cash/README.md](../backend/docs/cash/README.md).
- Contabilidad: [CONTABILIDAD.md](../backend/docs/CONTABILIDAD.md).
- Seguridad de sesión: [SEGURIDAD_SESIONES_DPOP.md](../backend/docs/SEGURIDAD_SESIONES_DPOP.md).
- DB/baseline: [README.md](../database/README.md).
- Despliegue: [deployment/README.md](../deployment/README.md).

No sustituyas esos manuales con este índice; úsalos solo cuando tarea toque su
dominio.


## Core de préstamos — P0-1 (2026-10-04)

Se mantiene un único motor de calendario y reparto. El cobro usa los estados
vivos canónicos, excluye mora del importe aplicado al calendario y conserva
método/cargos al recalcular por abono a capital o cambio de tasa. Payoff por
capital con cargos pendientes devuelve `PRINCIPAL_CHARGES_PENDING` (409);
no inserta pago y la previsualización informa el bloqueo.

`POST /api/workouts/:id/apply` conserva alcance de cartera y vuelve a leer
saldo/términos después del lock. Un origen cambiado cancela la solicitud
aprobada, audita `LOAN_WORKOUT_CANCELED` y responde `SOURCE_CHANGED` (409),
sin crear sucesor. Se requiere una nueva solicitud/aprobación. Reintentos de
solicitud usan huella en el snapshot existente; contenido distinto o huella
histórica ausente devuelve `IDEMPOTENCY_CONFLICT` (409).

Void rechaza dependencias posteriores con
`PAYMENT_HAS_LATER_DEPENDENCIES` (409). Condonar mora sobre préstamo cerrado
rechaza `LOAN_NOT_LIVE` (409). No se añaden endpoints ni estados de préstamo.
En ejecución de amortización, `paidAmount`/`remainingAmount` corresponden al
calendario; `paidLateFee` se presenta separado. Los timestamps de aplicación
críticos se toman tras locks; los snapshots se ordenan por el cobro aplicado.
Detalle y límites: [auditoría del core](../backend/docs/LOAN_CORE_P0_AUDIT.md).


## Contratos reforzados de Caja — P0-2 (2026-10-04)

Sin nuevos endpoints, tablas ni schema. El API de sesiones elegibles refleja
la obligación existente: CASH exige sesión cuando Caja está habilitada,
incluso para owner; el modo directo bancario conserva su política.
El esperado de una sesión incluye cobros confirmados aunque posteriormente
se desactive su método.

Movimientos y solicitudes de transferencia comparan el contenido persistido
al reutilizar su clave: un comando distinto devuelve `409 IDEMPOTENCY_CONFLICT`.
Submit guarda clave/huella dentro del snapshot de cierre actual y devuelve
el mismo cierre al repetir una declaración idéntica bajo lock. No se
reescriben snapshots históricos sin clave. El replay conserva permisos y
no admite una nueva operación en una sesión cerrada.

`daily-summary` cuenta pagos anulados en la fecha local de su reverso y
los estados no cerrados canónicos de diferencias. No es un nuevo libro
universal de ingresos/egresos. Los pagos ligados a sesión son ya su hecho
monetario; no se crea un movimiento manual duplicado.
Detalle y boundary contable: [P0-2](../backend/docs/cash/CASH_P0_2_AUDIT.md).

## Contratos de libros contables — P0-3 (2026-10-04)

Se conservan las rutas GET `/api/accounting/ledger` y
`/api/accounting/journal`. Añaden query opcional `currency` validada por el
schema existente y respuesta `currency` efectiva. Sin filtro, backend usa
`accounting_settings.base_currency`. Apertura, saldo corrido, líneas, totales
y paginación son de esa moneda; no hay una conversión FX nueva. El balance
existente sigue agrupando por moneda. Angular propaga la selección/navegación.

POST `/api/accounting/exports` mantiene su contrato y filtro de moneda, pero
un rango mixto sin elegir moneda devuelve 409
`ACCOUNTING_EXPORT_CURRENCY_REQUIRED` antes de persistir lote o marcar
asientos. No se creó otro exportador ni se alteraron lotes históricos.

POST `/api/accounting/journal-entries` conserva Idempotency-Key y documento
DRAFT: replay compara actor/cabecera/líneas normalizadas bajo lock;
incompatibilidad devuelve 409 `IDEMPOTENCY_CONFLICT`. Se compara contra
documento actual; tras editar el borrador, contenido previo no equivale.
Auditoría/maker-checker/posting/RLS existentes permanecen.
[Auditoría P0-3](../backend/docs/ACCOUNTING_CORE_P0_3_AUDIT.md).

El Mayor obtiene apertura, líneas y saldos corridos en una sola consulta
(snapshot de sentencia), también con rango vacío; un posting retroactivo
concurrente se observa completo en la siguiente consulta, no mezclado.

## P0-4 — Guarda de reparto persistido (2026-10-04)

El registro de Payments valida dentro de su transacción que las allocations
persistidas y sus componentes sumen el importe cobrado, antes del evento
contable y receipt. Incompatibilidad devuelve409 con código
`PAYMENT_ALLOCATION_MISMATCH` por el manejo de errores existente; no hay
endpoint ni DTO nuevos. El abono PRINCIPAL parcial persiste capital con
installment_id NULL, permitido por el modelo, y preserva snapshots/reverso.

Caja sigue derivando cobros de payments vinculados a jornada; no insertar
otro cash_movement por el mismo ingreso. Su circuito físico y sus guardas
contables se mantienen. El circuito nominal del propietario sin cajero
asignado presenta un P1 en conciliación/cierre, por lo que la aceptación
transversal está BLOCKED según el informe P0-4; no se altera ese boundary
mediante una política financiera especulativa.

La consulta de loanMovements conserva el abono sin cuota aunque tenga
allocation capital a nivel préstamo; el filtro solo excluye repartos con
cuota o número snapshot, evitando perder el historial visible del abono
y su reverso. Contrato de respuesta existente preservado.

## P0-4.1 — Contrato de CASH físico (2026-10-04)

Sin endpoint ni schema nuevos. Payments reutiliza los campos existentes
`receivedDenominationLines` y `changeDenominationLines`: para CASH ligado a
jornada, recibido es obligatorio (422 CASH_DENOMINATION_REQUIRED) con o sin
cajero asignado; recibido−cambio debe igualar amount. El contexto interno
obtiene custodio de la sesión bloqueada; el cliente no envía esa identidad.
Validación/libro físico, payment/allocations, receipt, evento/journal y
auditoría permanecen en una transacción. No añadir cash_movement duplicado
por el cobro que ya suma payments. Snapshot previo de cierre no cambia.

Angular consulta DenominationsApiService existente y reutiliza la cuadrícula
de Caja para recibido y cambio, también en modo rápido. No autocompleta
cantidades ni decide custodia; backend vuelve a validar todo. Métodos
bancarios/directos conservan contrato. Accounting/reconciliación y legacy
no cambian. [ADR-015](../backend/docs/cash/adr/ADR-015-custodia-fisica-de-la-jornada.md).

## Garantes y garantías: autorización contextual

El módulo `guarantees` conserva `guarantors`, `collateral_assets`, sus vínculos
con préstamos y `guarantee_documents` sobre `stored_files`. No introduce persona
unificada, codeudor, tasación ni workflow nuevo. Altas heredan cliente visible o
préstamo asignado; lectura/documentos usan préstamos vinculados visibles por
cartera y RLS de sucursal, o cliente para una entidad todavía sin vínculos.
Validación/cambios globales requieren acceso a TODOS los préstamos activos
que afectan. Auxiliares reutilizan `canReadArchivedClients` y responden404 ante
recurso no autorizado. Binarios son privados y `private, no-store`.

Carga documental bloquea el destino para asignar versiones. Vínculo de garante
bloquea persona antes de copiar validación y luego revalida/bloquea el préstamo,
con el mismo orden persona→préstamo de la validación global. Readiness/workouts
existentes se reutilizan y permanecen sin cambios. El DTO personal excluye
`relationshipToClient`, que pertenece exclusivamente al vínculo.
[Contrato, gaps y evidencia](../backend/docs/GUARANTORS_COLLATERAL_AUDIT_1_3_16.md).

El expediente consulta candidatos y préstamos respaldados en páginas de 25.
El selector exige `guarantees.view` y `guarantees.create`, y muestra registros
del mismo cliente dentro del alcance. También recupera un alta propia sin vínculo
desde un préstamo autorizado. La consulta de obligaciones exige un vínculo en
el expediente de entrada y filtra los demás préstamos por cartera y sucursal.
El contacto del garante se actualiza con los permisos de consulta y creación,
autorización sobre los préstamos activos afectados y auditoría sin valores personales.

## Collections: read model y autorización contextual (2026-10-07)

`GET /api/loans` admite `delinquency=OVERDUE` opcional; vacío conserva el contrato
anterior. No es un estado de préstamo: usa cuotas activas con saldo persistido y
vencimiento anterior a la fecha operativa del tenant, sobre estados vivos
canónicos. Filas y count aplican idéntico predicate, cartera y búsqueda. Angular
envía ese filtro para En mora; DEFAULTED se presenta como Incumplimiento formal.
No se persiste flag mora ni se modifican cálculos/lifecycle.

Historiales de asignación/aging y recuperación filtran por préstamo actualmente
visible/asignado y RLS de sucursal; mantienen datos/importes históricos originales.
Cinco exports financieros operativos heredan ese scope y privacidad de Customers.
Timeline solo incluye eventos Collections con `collections.view`, antes de LIMIT.
CSV de cartera reutiliza neutralización, máscara `sensitive.export` y audit existentes.

Gestiones offline conservan constraint tenant/actor/offlineId. Un replay debe
pertenecer al préstamo solicitado o devuelve409
`COLLECTION_ACTION_IDEMPOTENCY_CONFLICT`; mismo préstamo mantiene resultado original.
Promesas OPEN y acuerdos ACTIVE no alteran deuda. Resolver cumplimiento sigue
necesitando definición de negocio; no se implementa motor paralelo.
[Contrato, matriz y evidencia](../backend/docs/COLLECTIONS_OPERATIONS_AUDIT_1_3_16.md).

## Lecturas de Inicio y métricas operativas

`GET /api/dashboard` conserva las autoridades de saldo/cuotas/pagos y la moneda/
fecha de `reports.operationalContext`. Usa el opt-in `readOnlySnapshot` del
`withTenant` existente: `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY` antes
establecer contexto RLS; las transacciones por defecto conservan `BEGIN`.
Así tarjetas y serie mensual comparten corte sin locks nuevos sobre dinero.
`dashboard.view` permite agregados, pero detalle exige permiso de cliente y
dominio; archivo y cartera/sucursal siguen sus reglas canónicas. Función Cash
requiere además `cash.view`. Pendientes operativos heredan scope de cartera y
hallazgos usan `findingScopeSql`. Inicio Web cancela lecturas viejas al recargar/
destruirse; no cachea cifras ni ofrece atomicidad entre peticiones diferentes.
[Contratos, matriz y evidencia](../backend/docs/DASHBOARD_OPERATIONAL_METRICS_AUDIT.md).

### Progreso de capital de Dashboard — Audit14.1

`recentLoans[].capitalRepayment` es aditivo: originalPrincipal y
amortizedPrincipal como strings decimales/null, percentage como number/null,
state AVAILABLE/UNDISBURSED/INVALID_BASE/INCONSISTENT. `getDashboard` reutiliza
`loan-accounting.repository.loanSnapshot(client,tenant,loan,false)` sobre las
cinco filas ya autorizadas, dentro del snapshot read-only existente. Campos
legacy cobrado/calendario mantienen su significado. Backend proyecta el ratio
(centavos BigInt, cuatro decimales porcentuales truncados); Angular presenta
el valor autorizado y estados explícitos. No nuevo motor ni permiso; lector
financiero, allocations y saldos intactos.


## Centro de trabajo de cobranza

`GET /api/collections/delinquency` admite además `status=TODAY`: cuota pendiente
con vencimiento en la fecha operativa del tenant, usando el agregado vigente.
No cambia deuda, mora ni DEFAULTED. Los campos del resultado conservan su
significado; próxima fecha puede ser una cuota anterior. En páginas vacías fuera
de rango se reutiliza la misma query autorizada con una fila para recuperar el total.
Web consume el resumen diario existente y el historial por préstamo bajo
collections.view. El historial se presenta mediante un componente compartido
con operaciones del préstamo; altas y permisos originales permanecen intactos.


## Tarjetas AlgoBack — entrada intermedia 3DS

El cliente directo admite la respuesta observada paso=method + methodFormUrl,
además del formato anterior iframes.method/challenge. Challenge no es obligatorio
en esa primera etapa ni se deriva su URL. Se conservan las rutas #16/#15
documentadas; no se afirma compatibilidad del nuevo challenge mientras falten
sus payloads vigentes. Confirmar registro exige método identificado por el
resultado remoto y presente en la lista de la misma sesión. Cerrar/expirar
impide aplicar resultados tardíos; un POST incierto termina la sesión de tarjeta.
Detalles y límites en ALGOBACK_BILLING_P3.md.


### Finalización de tarjeta 3DS

El estado admite envelope data además del anterior. La confirmación y la
sincronización de métodos tienen estados distintos en el componente existente:
verified-syncing y pending-confirmation conservan la evidencia remota. La
consulta manual usa payment-session elegir_tarjeta y rutas GET ya existentes;
no reenvía el registro/continuación. Se requieren ID validado y presencia en
lista para completar; #4 sigue confirmando por separado la suscripción.
`data.estado=procesando` es no terminal: mantiene iframe y polling durante el TTL
existente. Errores transitorios de GET no implican rechazo. Vencer sin resultado
terminal conserva pendiente y permite lectura autorizada nueva por el mismo SID;
no repite alta/continuación. Aprobación más método exacto presente cierra el modal
3DS y actualiza la UI. [Evidencia y límites](../frontend/docs/PAYMENT_METHOD_3DS_FINALIZATION_2026-11-17.md).

### Consentimiento y revisión crítica de billing web

`GET /subscription/billing` incluye, para el vínculo remoto, la expiración
`cardDeletionWindowExpiresAt` de la última autorización de eliminación aún
vigente (`null` sin ventana activa). La proyección orienta la interfaz.
El comando de reactivación vuelve a comprobar la ventana bajo el bloqueo
de comandos de suscripción. [Reactivación y límites](../backend/docs/integrations/billing-subscription-resume-2026-11-23.md).

GET /subscription/billing acepta opcionalmente previewPlanId/previewCycle,
ambos juntos y con subscription.manage. selectionPreview se construye desde
catálogo fresco, planIntent y #21; contiene precio base del período, tarjeta
enmascarada y fechas conocidas. taxAmount/totalAmount null no son cero ni
cotización vinculante. Abrir el resumen no ejecuta #2/#7/#10.

POST /subscription/billing/plan exige expectedSelection (baseAmount,
firstChargeOn, methodId). Son expectativas del consumidor contrastadas con
fuentes frescas antes de crear; no sustituyen backend, autorización ni un quote
externo atómico. La selección web de un vínculo existente se rechaza con
ALGOBACK_PLAN_CHANGE_REVIEW_REQUIRED hasta disponer de condiciones previas
verificables. El adaptador #10 y recuperación histórica se conservan. Clientes
web antiguos sin ese resumen fallan cerrados; actualizar consumidor y API juntos.

Para altas pagadas inmediatas, el nuevo contrato omite fecha_primer_cobro y
no deriva fechas desde la prueba local. Respuesta inicial de otro plan/ciclo o
fecha pasada o precio base incompatible requiere reconciliación; no genera entitlement
por inferencia. billingDateStatus distingue próxima fecha, hoy, vencida y
ausente sin reescribir nextBillingOn. Pago pendiente o fecha automática ya
debida/ausente bloquean un nuevo primer cargo manual. Estado activa se conserva
como hecho remoto, pero por sí solo no habilita acceso de nuevas altas pagadas.

### Alta SaaS pagada y gate de acceso

POST /subscription/billing/plan exige expectedSelection.firstChargeOn=null
para altas inmediatas. Resumen/consentimiento preceden #2; no envía fecha ni
importe al proveedor. #2 confirma identidad, plan, ciclo y base comercial;
persiste CREATE_SUBSCRIPTION y CHARGE_SUBSCRIPTION con la misma correlación.
Clave y target de #7 se confirman antes del HTTP.

#4 conserva estado/renovación; #8 proyecta pagos en el mirror existente.
subscription-policy.service verifica correlación y paymentId antes de permitir
features/cupos/escrituras pagadas, incluso con un snapshot activa fresco.
No se modifica el estado remoto para simular suspensión o aprobación.

Billing añade initialPayment APPROVED/DECLINED/PENDING y, solo cuando hay una
operación recuperable, initialChargeOperationId. El UUID identifica una
operación durable del tenant, no una sesión/credencial. El endpoint existente
charge-first conserva RBAC/tenant y recupera esa misma operación con consentimiento.
reconcile y GET solo consultan #4/#8. No hay cargo nuevo por recargar.

Declinado solicita estado/cancelar mediante el adaptador documentado; unknown
no cancela. YA_SUSCRITO registra revisión terminal y no se cobra automáticamente.
La guarda incluye vínculos comerciales históricos/importados: exige operación
APPROVED y mismo pago completado #8; nuevas altas conservan además el par
correlacionado. La exención interna toma el snapshot vigente antes del vínculo
que pueda estar desactualizado. No hay backfill ni regularización histórica. La proyección no sustituye
una cotización final DOP ausente ni confirma liquidación bancaria independiente.


### Recuperación SaaS y capacidades de métodos de pago

El reconciliador existente confirma #4 y conserva el snapshot antes de #8.
Para CHANGE_SUBSCRIPTION_STATE perdido prueba intención (auditoría de solicitud
nueva o fingerprint estándar histórico), toma el lock subscription-command y
anexa ALGOBACK_STATE_RECONCILED. RECONCILIATION_REQUIRED original permanece
inmutable; unresolvedSubscriptionCommand consulta esa resolución por tenant y
UUID exactos. No reenvía #5 ni borra operaciones. Intenciones desconocidas
mantienen el bloqueo; sincronizar no fabrica resultados bancarios.

GET /subscription/billing añade campos compatibles stateConfirmationPending,
paymentMethodActions {canList,canAdd,canDelete,canMakeDefault} y selectedPaymentMethod
{brand,last4,expiresOn,chargeable}, este último obtenido de #21 sin declarar
verificación. El componente usa capacidades backend y el POST de sesión vuelve
a comprobar el estado confirmado. Una cuenta vinculada no crea sesiones en la
apertura; #13 solo se solicita al gestionar mediante #12. La prueba sin vínculo
conserva el precheck necesario. DELETE se bloquea antes del token para contratos
vinculados, porque la máscara #4 no acredita obligaciones por ID. No hay nuevas
rutas, tablas, migraciones ni cambios de contratos externos.

El middleware de acceso de pago deja pasar la cancelación SaaS como operación
de recuperación; la ruta mantiene subscription.manage, autenticación y DPoP.
No se extiende esa excepción a dominios financieros. UI distingue CANCELADA,
cancelación pendiente, fecha pasada y máscara histórica. Cuentas canceladas
conservan su vínculo; nueva contratación queda protegida hasta definir la ruta
remota e historia local autorizadas.


### Evidencia retenida de cancelación SaaS

reconcileStateCommands consulta los eventos canónicos SUBSCRIPTION_SYNCED y
ENTITLEMENT_CONFIRMED, unidos por request_id y snapshot inmutable, para recuperar
una confirmación final perdida bajo el lock cuando el estado actual es expirada.
La consulta se acota por tenant, vínculo, externalSubscriptionId y tiempo
posterior al inicio de la operación. Nunca infiere cancelada desde expiración.
La resolución auditada conserva el original RECONCILIATION_REQUIRED y no altera
pagos/entitlements de pago. Billing añade pendingOperation {type,status} o null
para distinguir STATE_CHANGE de PLAN_CHANGE: pendingChange describe solo el
plan. No se publican UUIDs de operación, sesiones, fingerprints ni payloads.


### Resultado explícito de reconciliación SaaS

Billing y reconcile añaden reconciliation {status: COMPLETED|PENDING|BLOCKED,
reason: null|REQUEST_CONFIRMATION_PENDING|PAYMENT_CONFIRMATION_PENDING|EVIDENCE_REQUIRED}.
El lector de prueba de intención/confirmación se comparte con la resolución
canónica. Una prueba suficiente esperando lock conserva PENDING; una operación
STATE_CHANGE incierta ante estado terminal fresco sin prueba queda BLOCKED.
HTTP200, FRESH y tarjeta apta no equivalen a resolución ni a permiso monetario.
El DTO no expone la operación interna completa. UI identifica planes históricos
y separa monto informado de precio del período sin alterar datos financieros.


Billing recovery añade `reconciliation.missingEvidence` opcional cuando BLOCKED:
REQUEST_INTENT, FINAL_CANCELLATION_CONFIRMATION o STATE_CONFIRMATION. Se deriva
exclusivamente del lector canónico y no cambia qué prueba acepta una resolución.
No expone IDs/payloads o un nuevo endpoint, ni concede capacidades de tarjetas,
contratación o acceso. La UI conserva fallback si el campo no viene.
Guía de validación manual de producción por etapas: informe canónico Billing,
sección recuperación y preparación; los GET pueden refrescar proyecciones y
auditar, pero no emiten comandos financieros al proveedor.


### Recibo final #5 y presentación de carga 3DS

Una cancelación final #5 validada registra SUCCEEDED y recibo auditado con
operationId/ID externo. Si #4 ya devuelve expirada, la proyección cierra solo
STATE_CANCELAR_PENDING del último comando aceptado con identidad/correlación y
fecha compatibles; el vínculo se bloquea en la misma transacción para no borrar
una solicitud concurrente. changeState devuelve confirmationPending=false en ese
caso. No se cambia expirada, acceso pagado ni permisos de tarjetas. Una respuesta
#5 rechazada sigue incierta: no se acepta por HTTP200 ni por este recibo ajeno.

El cliente registra responseDiagnostic seguro, no un cuerpo remoto. Iframes
Method/Challenge tienen instancia por etapa. Desde la corrección 2026-11-17 no se
lee contentDocument ni contentWindow para distinguir documentos externos: load del
iframe conectado de la etapa actual solo actualiza la presentación. Una carga
inicial vacía tampoco otorga aprobación; continuar/polling/confirmación remota
conservan su autoridad. La CSP de Nginx permite únicamente el ACS reportado
https://bpd-msc.mycardplace.com en frame-src cuando la autoridad es ALGOBACK;
no amplía connect-src, scripts ni formularios. Las políticas de documentos
AlgoBack/banco siguen siendo responsabilidad de sus servidores.
[Pruebas y límites](../frontend/docs/3DS_ACS_CSP_SAME_ORIGIN_2026-11-17.md).


## Recuperación administrativa SaaS — 2026-10-14

La plataforma interna incorpora GET/POST firmados de
`/internal/platform/tenants/:tenantId/subscription/cancellation-recovery`.
GET inspecciona comando/propuestas bajo tenant; POST propone y aprueba evidencia
administrativa externa con dos actores delegados distintos, idempotencia y mutex.
Reutiliza auditoría y proyección #4 sin escribir contratos externos. El frontend
puede consultar el método seleccionado obtenido por #21 sin sesión de registro;
no equivale a lista completa ni capacidad de modificación.

Procedimiento y límites: `backend/docs/ALGOBACK_BILLING_FINAL.md`.


## API W actualizada — 2026-10-14

La API existente de Billing admite selección confirmada de alta o cambio #10,
con ciclo/aplicación y resumen autorizado. No hay endpoints nuevos. El cliente
AlgoBack conserva cobrar_ahora/reutilizada/alta_pagada/monto_ciclo y prorrateo
estructurado. Operación CREATE_SUBSCRIPTION identifica generación local;
el writer de snapshot comprueba la generación muestreada antes del HTTP.
#12 es tenant-scoped y usa propósito mínimo. El lifetime de un token de borrado
se audita sin almacenar el token y serializa nuevas altas. La API y el proxy
mantienen rutas/cabeceras, con timeout comercial específico.

La proyección aceptada de #4 puede retirar derechos inmediatamente; para conceder
escritura debe coincidir estado/plan/ciclo con el snapshot de entitlement
confirmado. Una segunda lectura fallida no restaura la proyección anterior. La
API expone también PAYMENT pendiente y su antigüedad sin ejecutar un nuevo cargo.

El cliente operativo compilado operations/billing-cancellation-recovery.cli.js
reutiliza firma HMAC y el contrato puro de cancellation-recovery. No carga .env
ni un pool, no agrega rutas y no llama directamente a AlgoBack. Preparación y
envío están separados; las mutaciones exigen --execute y una solicitud privada
duradera, con claves independientes del cobro/alta. Guía:
backend/docs/integrations/billing-cancellation-recovery-operator.md.

El lector de suscripción incorpora reconcileUnpaidTerminalContract para el caso
legacy HTTP200/response-invalid finalizado e impagado. Reutiliza #4/#8, mutex,
RLS, snapshots y auditoría; comprueba reloj DB y generación antes/después. Cierra
el bloqueo de ciclo mediante evidencia actual, sin cambiar el resultado original
ni declarar CANCELADA. No añade endpoints, permisos ni requests de cobro. La web
consume canContract; una fecha histórica no cambia una decisión autorizada.
Especificación: backend/docs/integrations/billing-terminal-unpaid-recovery.md.

Contrato, límites y pruebas: `backend/docs/integrations/algoback-api-w-updated-contract.md`.

## Cuentas — integridad 2C.1 (schema167)

Contrato API, responsabilidades, flujos y límites: [Cuentas 2C.1](../backend/docs/accounts/CUSTOMER_ACCOUNTS_INTEGRITY_PHASE_2C1.md). Workflow sin efectos anticipados; ejecución con mismo PoolClient, mayor y Caja existentes. Tenant de sesión, RLS/FORCE RLS; no dependencia de cuentas en Préstamos.

## Cuentas — estados de cuenta 2D (schema168)

Lectura del subledger por fecha operativa (saldo inicial/final con la función
canónica 162), emisión numerada EDC con snapshot inmutable verificado por la base
contra el subledger y reimpresión que reconstruye el PDF y exige su SHA-256.
API `GET /accounts/:id/statement`, `GET|POST /accounts/:id/statements`,
`GET /accounts/statements/:id[/pdf]` y equivalentes `/me/accounts/...` por vínculo
confirmado. Sin escrituras financieras ni dependencia de Préstamos.
[Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_STATEMENTS_PHASE_2D.md).

## Cuentas — transferencias internas 2E (schema169)

Una operación (`customer_account_transfers`) con un hecho contable
`CUSTOMER_ACCOUNT_TRANSFER` de pasivo a pasivo y dos movimientos del subledger
(`TRANSFER_OUT` en origen, `TRANSFER_IN` en destino) que comparten el hecho; sin
Caja. Aprobación con reserva desde el umbral del producto (otra persona; aprobar
ejecuta), reversos con asiento inverso canónico y compensaciones, comprobante MOV.
API `GET|POST /accounts/:id/transfers`, `/accounts/:id/transfers/{context,destination}`,
`/accounts/transfers/{pending,:id,:id/voucher,:id/approve|reject|cancel|reversals}` y
`/accounts/transfer-reversals/{pending,:id,:id/voucher,:id/approve|reject|cancel}`.
Bloqueo de ambas cuentas por UUID; completitud diferida en la base.
La identidad del titular en el detalle es nullable cuando RLS oculta su
expediente. Los alcances sobre las cuentas y permisos de transición se
validan por separado.
[Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_TRANSFERS_PHASE_2E.md).

## Cuentas — pagos de préstamos desde cuentas 2F (schema170)

Un solo motor de cobros: `registerPayment(client, input)` (extraído sin cambios de
reglas de `postPayments`) admite una fuente de fondos opcional. Con fuente de cuenta
el cobro canónico (reparto, REC, contabilidad de componentes) se asienta contra el
pasivo de depósitos (`LOAN_PAYMENT_ACCOUNT`, control `CUSTOMER_DEPOSITS_LIABILITY`)
y la fuente debita la cuenta (`LOAN_PAYMENT`/`LOAN_PRINCIPAL_PAYMENT`) con ese mismo
hecho y un MOV, en la misma transacción; sin Caja. Operación en
`customer_account_loan_payments` (aprobación con reserva desde el umbral del
producto); el reverso es la anulación canónica del cobro, que compensa el débito.
Préstamos y pagos no referencian cuentas. API `GET /accounts/loan-payments/{context,pending,:id,:id/voucher,:id/reversal-voucher}`,
`POST /accounts/loan-payments/:id/{approve,reject,cancel}` y `GET|POST /accounts/:id/loan-payments`.
UI: selector «Fuente de pago» en Pagos.
[Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_LOAN_PAYMENTS_PHASE_2F.md).

## Cuentas — débitos automáticos de cuotas 2G (schema171)

Un débito automático es una operación de 2F con origen `AUTO_DEBIT`: el mismo cobro
canónico (`registerPayment` con la cuenta como fuente), iniciado por un mandato del
titular (`customer_account_autodebit_mandates`, autorización presencial con
constancia documental, aprobación independiente sin excepción OWNER). El scheduler
vive en el worker de cuentas del proceso API (`account-autodebit-runner.service.ts`,
lazo cada 5 min): por empresa y en su zona horaria vence mandatos, planifica una
ejecución por `(mandato, vencimiento)` y, dentro de la ventana configurada, reclama
cada ejecución con `FOR UPDATE SKIP LOCKED`, bloquea mandato → préstamo → período →
cuenta, pide el importe exigible al motor de préstamos (`computePaymentDueContext`)
y cobra todo o nada en un savepoint; cada intento queda registrado
(`customer_account_autodebit_attempts`). Actor: ejecutor técnico sin credencial
(`shared/system-actors.ts`). Reverso: la anulación canónica del cobro marca la
ejecución `REVERSED`. API `/accounts/autodebit/{settings,context,mandates,executions}`.
UI: sección «Débitos automáticos» en la ficha del préstamo y en la cuenta, bandeja
y configuración en `/cuentas`.
[Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_AUTODEBIT_PHASE_2G.md).

## Cuentas — alertas de débitos automáticos (schema172, cierre 2H-03)

`account-autodebit-alerts.service.ts` barre por empresa, en su propia transacción y con
todas las sucursales, las ejecuciones de 171: fallidas recientes (definitivas o con
intentos agotados), con fallos técnicos consecutivos y abiertas más allá del margen de la
ventana local. Escribe solo `customer_account_autodebit_alerts` (`ON CONFLICT DO NOTHING`
por ejecución y tipo; la base valida la condición y escribe la historia) y encola un aviso
`OPERATIONAL_ALERT` con recurso `account_autodebit_alert`. Lo invocan el worker de cuentas
al terminar cada pasada de una empresa y el monitor de alertas (`alert-monitor.service.ts`,
ciclo de 15 min), ambos tras confirmar 172. API `/accounts/autodebit/alerts` (lista con
contadores, detalle con historia e intentos, `acknowledge`, `resolve`). UI: pestaña
«Alertas» en `/cuentas` (`autodebit-alerts.component`).

## Cuentas — intereses de ahorro 3A (schema173)

Condiciones por producto en `account_product_interest_terms` (vigencia sin retroactividad,
aprobación de otra persona). La base calcula: `customer_account_interest_daily_173` (saldo
contable al cierre del día local desde el subledger, retenciones administrativas si la base
las resta, estado de la cuenta, mínimo y tasa vigente) y `customer_account_interest_gross_173`
(bruto con 12 decimales, un redondeo por tramo). `account-interest.service.ts` registra
devengos (`customer_account_interest_accruals`, hecho `ACCOUNT_INTEREST_ACCRUAL`: gasto /
intereses por pagar) y acreditaciones (`customer_account_interest_postings`, hecho
`ACCOUNT_INTEREST_CREDIT`: intereses por pagar / pasivo de depósitos, movimiento
`INTEREST_CREDIT` con `postMovement` y MOV en `customer_account_interest_vouchers`), la
liquidación anticipada y los reversos con aprobación (`customer_account_interest_reversals`,
asiento inverso canónico y compensación `reversal_of`). Las guardas de la base recalculan el
bruto, exigen contigüidad, el ejecutor en los períodos regulares y la suma exacta de devengos.
El worker de cuentas ejecuta `account-interest-runner.service.ts` cada 30 min tras confirmar
173 (ledger y estructura) antes de escribir; por empresa y por lotes, un paso por
transacción con el orden período → MOV → cuenta (`SKIP LOCKED`), y registra cada pasada en
`customer_account_interest_runs`. Actor: ejecutor técnico `account_interest_executor_173()`.
API `/accounts/products/:id/interest-terms`, `/accounts/interest-terms/*`,
`/accounts/:id/interest[/daily|/settle]`, `/accounts/interest-postings/:id/{voucher,reversals}`,
`/accounts/interest-reversals/*`, `/accounts/interest/{runs,reconciliation}`. UI: panel
«Intereses» por producto y bandejas en `/cuentas`, sección «Intereses» en la ficha de la cuenta
(`account-interest.component`, `product-interest-terms.component`).
[Contrato](../backend/docs/accounts/CUSTOMER_ACCOUNTS_SAVINGS_INTEREST_PHASE_3A.md).

## Seguimiento público de revisión de ahorro181

El API de habilitación proyecta revisión vigente/historial desde eventos
informativos RLS de principal181; nunca consulta Admin. El puente entrega esos
eventos y su auditoría mediante los recibos existentes. El custodio Unix público
resuelve documentos registrados de declaraciones vigentes con alcance firmado
por tenant/declaración/version/solicitud/version. Admin valida autoridad, revisión
humana y evidencia antes de aprobar y ejecutar;180 conserva la concesión real.
Contrato: [SAVINGS_PLATFORM_ELIGIBILITY](SAVINGS_PLATFORM_ELIGIBILITY.md).

## Contrato de identidad en Configuración —2026-11-01

Empresa protege identidad desde identity_declared_at, sin depender de la
vinculación comercial. Cuentas devuelve institution.taxIdType y resuelve
institution.entityType desde la operadora fijada/efectiva; los datos del pagador
permanecen separados en billing. identityProblems/identityIssues siguen siendo
la autoridad del bloqueo; Angular los presenta dentro del paso activo.


### Identidad histórica incompleta

La vista de habilitación puede devolver `OPERATOR_IDENTITY_INCOMPLETE` cuando la
operadora DIRECT/COMPANY histórica carece de identificación. Es un bloqueo real
no editable desde el asistente. No significa cambiar al titular de facturación ni
crear obligatoriamente otra empresa. Ver el [contrato de operadora](../backend/docs/accounts/SINGLE_FINANCIAL_OPERATOR.md).


### Extensión de controles compartidos —2026-11-05

La base visual pública añade `shared/styles/_controls.scss`, emitida una vez desde
styles.scss después de experience. Tokens y selectores de baja especificidad cubren
controles fuera de grids, ancho intrínseco de botones y scroll de tablas, sin nuevos
componentes de negocio ni cambios de API. RowActionsMenu conserva eventos y opciones;
el foco del portal se programa con afterNextRender y ofrece teclado de menú.
[Contrato visual, cobertura y límites](../frontend/docs/VISUAL_MODERNIZATION.md).

## Extractos bancarios de depósitos (190) —2026-11-11

Cuentas añade evidencia privada e inmutable de créditos bancarios: importaciones,
créditos, pertenencia a extractos y vínculos únicos con depósitos. No hay motor ni
libro nuevo. `POST /accounts/bank-statements` importa CSV canónico sin acreditar;
`GET /accounts/bank-statements/:statementId` devuelve correspondencias autorizadas.
La confirmación189 admite `statementCreditId` opcional; su consumo y el crédito se
confirman juntos por la transacción existente, con SoD189 y auditoría. Se requiere
`accounting.view` y `accounts.deposits.approve`, sin cartera limitada y con sucursal
válida. El contrato manual anterior continúa. [Formato, tablas, seguridad y límites](../backend/docs/accounts/BANK_STATEMENT_ASSISTANCE.md).

## Reintento manual191 —2026-11-13

POST `/api/accounts/autodebit/exceptions/:executionId/retry`, body estricto
`reason/idempotencyKey/expectedVersion`; permisos existentes de aprobar débito Y
crear pago desde cuenta. Servicio limitado invoca el runner canónico, una sola
transacción con request191, intento171, cobro170 y auditoría. GET detalle añade
versión, capacidad y constancia manual; ninguna concesión desde el navegador.
[Contrato y recuperación](../backend/docs/accounts/AUTODEBIT_MANUAL_RETRY_PROPOSAL.md#implementación-autorizada-2026-11-12-cierre2026-11-13).

## Evidencias bancarias192 —2026-11-13

`bank-document.service.ts` vincula stored_files a operación bancaria con metadatos192,
sin DML financiero. Un BankEvidenceComponent en depósito, bandeja, extracto y conciliación;
API aplica autenticación/alcance en cada acceso. [Contrato](../backend/docs/accounts/BANK_OPERATION_DOCUMENTS.md).


### Historial de Suscripción en pestañas —2026-11-16

GET /subscription/billing/payments admite filtros opcionales q/status/method además de
page/desde/hasta, con25filas y validación estricta. Paginación externa usa IDs y total de
#8; búsqueda adicional consulta el espejo por SQL/RLS y declara scope=CONFIRMED_MIRROR.
No hay filtros externos inventados ni cambios de cobro. [Alcance y contrato](../frontend/docs/SUBSCRIPTION_TABS_HISTORY_2026-11-16.md).

### Licencia de cuentas Enterprise (2026-11-16)

`includesCustomerAccounts` centraliza la selección por identificador canónico del plan.
`account-license.ts` restringe escrituras HTTP después de RBAC/alcance con una lista
explícita de salida. Capacidad valida de nuevo solicitudes y aprobaciones en su transacción;
no utiliza el cupo de clientes. `requireWritableSubscription` utiliza la misma clasificación
para excepciones de salida, verificando recurso y empresa; el servicio selecciona la finalidad
y revalida en la transacción. Las guardas financieras existentes continúan aplicándose.
[Limitaciones de transición y pruebas](../backend/docs/accounts/ENTERPRISE_LICENSING_2026-11-16.md).

## R2.4-D · Contrato de extractos con saldos

Contabilidad expone consulta e importación de extractos bajo `/accounting/bank-statements`.
El candidato 221 conecta la evidencia original del 190 con sus partidas
normalizadas. Sus propuestas y decisiones de solo adición vinculan las partidas
con líneas existentes del mayor. El Centro de Reportes usa la misma consulta
para pantalla y exportaciones. [Contrato, permisos y estado de validación](../database/staged/r24d-221/README.md).

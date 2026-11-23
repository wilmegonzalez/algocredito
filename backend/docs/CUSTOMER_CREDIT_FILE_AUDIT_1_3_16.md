# Customer / Credit File Audit — AlgoCrédito 1.3.16

Fecha: 2026-10-06. Alcance: expediente del cliente y dependencias inmediatas
de documentos, historial, consulta de préstamos y exportación `CLIENTS`.
Auditoría local y correcciones de autorización/consistencia; sin producción,
commit, push, tag, migraciones ni cambios de cálculos financieros.

## Inventario y arquitectura reutilizada

`clients` es la autoridad del cliente prestatario: identidad, contacto,
domicilio, ocupación, notas, revisión, responsable y sucursales. No se confunde
con `users` (identidad autenticable) ni `memberships` (usuario dentro de tenant).
No hay un segundo modelo de personas/contactos del cliente que deba reemplazarlo.
`organizations.PERSON/COMPANY` y RNC identifican a la empresa/tenant; **no**
implementan un prestatario jurídico. `employees`/nómina describen personal de la
empresa, no empleo o ingresos de sus clientes.

Fuentes existentes:

- Backend: `src/modules/customers/{customers.service,customers.routes,customers.schemas,client-workflow.service,client-lifecycle.service,client-lifecycle.rules}.ts`.
- Datos: `clients`, `client_approval_events`, `portfolio_officer_history`,
  `client_identity_documents`, `stored_files`, `geolocation_records`, `audit_logs`.
- Relaciones crediticias: `loans.client_id`, `installments`, `payments`,
  allocations, cobranza/promesas/acuerdos, contratos, garantes y garantías.
  Se consultan sus autoridades existentes; no se recalculan ni copian saldos.
- UI: `frontend/src/app/features/customers/`: directorio, formulario,
  expediente, documentos, aprobación y lifecycle. Timeline, geolocalización,
  exportaciones y préstamos se reutilizan desde sus módulos existentes.

`withTenant` y PostgreSQL aplican tenant/RLS y contexto de sucursal. El alcance
`portfolio.assigned`/COLLECTOR viene de la identidad verificada, nunca de query
parameters. La consulta de préstamos del cliente pertenece al router de Loans
y requiere `loans.view`; la ficha del cliente requiere `clients.view`.

## Matriz de capacidades — estado posterior a las correcciones

| Capacidad | Estado | Reutilizada | Gap | Propuesta |
| --- | --- | --- | --- | --- |
| Persona física | EXISTE Y CUMPLE | `clients`, formulario y schemas | Sin verificación gubernamental de identidad | Mantener; no afirmar KYC externo |
| Persona jurídica prestataria | NO EXISTE | RNC/COMPANY existentes son del tenant | Sin razón social/representantes del cliente | Definir necesidad y contrato antes de extender `clients`; no duplicar clientes |
| Identificación | EXISTE Y CUMPLE | CEDULA/PASSPORT, país emisor, índices normalizados | Cédula admite formato genérico de 5–30 dígitos; no valida dígito oficial RD | No imponer otra política nacional sin definición de alcance |
| Duplicados por documento | EXISTE Y CUMPLE | Índices únicos tenant/tipo/documento; pasaporte añade país | Preview omitía país y revelaba expedientes restringidos: corregido | DB sigue siendo validación definitiva y concurrente |
| Duplicados por email | EXISTE Y CUMPLE | `normalized_email`, índice único por tenant | Ninguno demostrado; email opcional según política | Reutilizar normalización e índice |
| Teléfono | EXISTE Y CUMPLE | `clients.phone`, validación 7–20 dígitos, UI | Un teléfono; no es único | No bloquear teléfonos familiares/compartidos sin regla explícita |
| Emails/contactos múltiples | EXISTE PARCIALMENTE | Email y teléfono principales | Sin colección de contactos, tipo/prioridad | Definir si se necesita; preservar campos existentes |
| Matching combinado | NO EXISTE | Búsqueda y restricciones deterministas | Sin matching probabilístico por nombre/contacto | No implementar fuzzy matching ni bloqueo por homónimos |
| Direcciones | EXISTE Y CUMPLE | Dirección/provincia/municipio/sector; geolocalización CLIENT | GPS sujeto a configuración/permisos; no sustituye domicilio textual | Reutilizar ubicación primaria/laboral y su historial |
| Empleo del cliente | EXISTE PARCIALMENTE | `clients.occupation`, notas; ubicación WORK_ADDRESS | Sin empleador, antigüedad o contrato laboral | Definir datos necesarios antes de una extensión aditiva |
| Ingresos del cliente | NO EXISTE | `guarantors.monthly_income` corresponde al garante | Sin ingresos propios ni evidencias/frecuencia/moneda del prestatario | No copiar ingresos del garante, ni sueldo de empleados, ni crear otra nómina |
| Referencias personales | EXISTE PARCIALMENTE | Notas permiten texto de referencias | Sin personas/teléfonos/consentimiento verificables estructurados | Definir propósito/retención; extender sin duplicar contactos existentes |
| Documentos de identidad | EXISTE Y CUMPLE | FRONT/BACK, PDF/JPEG/PNG, versiones, expiración, `stored_files` | Rutas auxiliares omitían protección de archivados: corregido | Mantener scanner, storage privado, historial y permisos específicos |
| Adjuntos de crédito | EXISTE PARCIALMENTE | Identidad en cliente; respaldos/contratos/garantías en préstamo | No repositorio genérico de cualquier anexo de cliente | Extender catálogo documental existente solo con tipos/retención definidos |
| Notas | EXISTE Y CUMPLE | `clients.notes`, notas de cobranza en su dominio | Una nota actual, no conversación/versionado de notas | Mantener separación; auditoría registra nombres de campos, no copia PII |
| Estados y revisión | EXISTE Y CUMPLE | ACTIVE/INACTIVE; PENDING_APPROVAL/APPROVED/REJECTED/RETURNED_FOR_CORRECTION | Ninguno demostrado en este alcance | Conservar revisión, devolución, reapertura y permisos existentes |
| Archivo/anonimización/retención | EXISTE Y CUMPLE | Lifecycle con restricciones por estado, relaciones y retención | Historial/documentos/export/preview permitían lectura incoherente: corregido | Mismo acceso de la ficha; no alterar historia ni borrados |
| Préstamos anteriores/activos | EXISTE Y CUMPLE | `/clients/:clientId/loans`, Loans y resumen del cliente | Directorio filtraba cliente pero agregaba cartera ajena; UI fallaba sin `loans.view`: corregido | Conservar cálculos y estados existentes; filtrar acceso server-side |
| Historial crediticio interno | EXISTE Y CUMPLE | Timeline UNION de fuentes, revisión y préstamos | Timeline omitía scope por cada préstamo/permisos: corregido | No crear tabla de historia paralela |
| Mora histórica consolidada | EXISTE PARCIALMENTE | Cuotas, mora persistida, allocations y sucesos de cobranza | Sin KPI de máximo atraso/veces en mora en cliente | Requiere definición y autorización si cambia semántica financiera; no implementar otro motor |
| Búsqueda y paginación | EXISTE Y CUMPLE | Directorio existente, `q`/`search`, CLI/ref préstamo | Conteo no incluía CLI/ref: corregido | Misma selección, scope y conteo |
| Audit trail | EXISTE Y CUMPLE | `audit_logs`, eventos de aprobación, historial de oficiales/documentos | No pretende contener snapshots completos de cada dato personal | Reutilizar acciones existentes; no segundo audit log |
| Exports y privacidad | EXISTE Y CUMPLE en CLIENTS probado | Exportador CSV, `sensitive.export`, DATA_EXPORTED | Error de aridad SQL y falta de scope/archivo: corregidos | Mantener máscaras y límites; otros catálogos financieros no se auditan integralmente aquí |

“CUMPLE” se limita al contrato existente y a los escenarios descritos;
no significa que incluya las capacidades opcionales ausentes de la matriz.

## Defectos reproducidos y correcciones

No hubo P0 monetario o cross-tenant demostrado. P1 corregidos:

1. **Paginación:** búsqueda por CLI/ref encontraba una fila pero contaba cero.
   Se alineó el WHERE del conteo con el de la página.
2. **Cartera:** un cliente compartido con préstamos asignados a A y B revelaba
   ambos conteos/saldos y coincidía con la referencia privada de B.
   Se aplicó el scope existente a cada subconsulta. Fixture: A=100, B=900;
   A ve un préstamo/100; owner sigue viendo dos/1000. `loanBalanceSql`, monedas,
   estados y aritmética permanecen iguales.
3. **Disponibilidad documental:** omitía país de pasaporte y devolvía ID/nombre
   fuera de cartera. Ahora compara país cuando se proporciona y devuelve
   `available:false, existing:null` para duplicado restringido. No permite
   duplicados: el índice único sigue rechazándolos.
4. **Ficha sin permiso de préstamos:** `forkJoin` hacía una llamada prohibida,
   propagaba403 e impedía ver un cliente permitido. Se reutilizó el resultado
   vacío existente, se ocultó la pestaña y se selecciona aprobación. Backend
   conserva el permiso requerido; no hay bypass frontend.
5. **Timeline:** resolver el cliente no filtraba cada préstamo. Ahora filtra
   el CTE y eventos de oficial ligados a préstamos; exige permiso del tipo de
   expediente, `loans.view` para sus sucesos y `clients.documents.view` para
   documentos del cliente. Rechazo estable403 `TIMELINE_FORBIDDEN`.
6. **Exportación:** `pg` rechazaba cinco argumentos para una consulta de cuatro.
   Se envían los argumentos usados por cada consulta; CLIENTS añade actor,
   scope y acceso al archivo. Se conservaron columnas, máscaras, fórmulas,
   delimitador, límite y auditoría. No se auditaron todas las reglas financieras
   de otros tipos de exportación.
7. **Archivo:** timeline, aprobación, documentos y CSV permitían acceder a un
   cliente rechazado/archivado sin el permiso que requiere la ficha. Se
   reutilizó su regla (`clients.archive/anonymize/purge`) en una función de
   `client-lifecycle.rules.ts`; rutas auxiliares devuelven404 cuando corresponde.
   El preview sigue indicando duplicado, sin metadata restringida. Upload
   también comprueba ese acceso antes de almacenar. Originales e historia no
   se modifican, anonimizan ni reparan automáticamente.

La ausencia de contactos múltiples, empleador, ingresos o referencias
estructuradas **no es un defecto P1 demostrado del contrato existente**.
Incorporarlos requiere decidir datos, validación, evidencias y retención.

## Contratos compatibles

- `GET /api/clients/document-availability`: añade `issuingCountry` opcional
  (ISO2 normalizado). Un consumidor antiguo sin país conserva búsqueda amplia;
  es orientativa, no autoridad de unicidad. Angular envía el país y reconsulta
  al salir del campo. `available:false` puede tener `existing:null`; la UI
  muestra un aviso genérico. La respuesta no incluye el boolean interno de scope.
- No se crearon endpoints, tablas, modelos de cliente, almacenes de documentos
  ni servicios financieros paralelos. Schema/baseline/EXPECTED: **146→146**.
- Clientes.view conserva el resumen autorizado que ya exponía la ficha.
  El detalle de acciones/préstamos y documentos no concede permisos adicionales.

## Privacidad y límites de la evidencia

- Tenant desde autenticación; RLS/FORCE RLS y contexto de sucursal existentes.
  Pruebas reales con rol de fixture sin BYPASSRLS, cartera y dos tenants.
  Las pruebas focalizadas llaman handlers/servicios con identidad sintética de
  servidor; no son un nuevo E2E de login/DPoP de navegador.
- Campos sensitivos CSV siguen enmascarados sin `sensitive.export`. La exportación
  conserva `DATA_EXPORTED`; documentos conservan eventos de consulta/descarga.
- Archivos privados usan permisos0700/0600, firma de contenido, límites y
  scanner existentes. API usa `Cache-Control:no-store`. No se introdujo
  cifrado propio ni se declara aquí una nueva validación física de ClamAV.
- Logs de producción omiten URL/query. **P2:** Morgan de desarrollo usa `dev`,
  que puede registrar el documento enviado por query; evitar datos reales en
  esa modalidad. No se modificó logging global durante esta tarea.
- **P2:** borradores actuales guardan datos del formulario en localStorage con
  TTL de7 días. Definir necesidad/retención y uso en equipos compartidos antes
  de ampliarlos; no se afirma cifrado en reposo de esos borradores.
- **P2/testing:** no se ejecutó un escenario concurrente de cambio de
  identidad/asignación/archivo durante la subida documental entre validación
  inicial y persistencia. No se declara atomicidad de ese escenario ni se
  presenta una hipótesis como defecto reproducido. Tampoco se validó identidad
  externa, buró de crédito ni automatización completa de navegador.
- **P2 UX/DTO existente:** ocupación, dirección y notas se capturan/editan,
  pero no se presentan completas en la ficha; clientCode/creador/revisor no
  tienen DTO uniforme entre listado/detalle. No se rediseñó ni amplió esta fase.

## Pruebas y protección financiera

RED real previo: PostgreSQL falló en búsqueda, scope, pasaporte, timeline y
exportación. Pruebas adicionales reprodujeron200 de historia/documentos de
archivo, metadata restringida y acceso a storage antes del rechazo. Frontend
reprodujo la ficha rota403 y falta de reconsulta de país. Fixtures sintéticos,
bases efímeras loopback restauradas del baseline y limpiadas al terminar.

| Validación | Resultado final |
| --- | --- |
| Focalizadas PostgreSQL customer/credit file | PASS22/22,0 FAIL/0 SKIP (incluye contenedor) |
| Focalizadas frontend nuevas | PASS7/7, Chrome Headless real, template/componentes |
| Backend completo | PASS963;0 FAIL;162 skips justificados (161 raíces PG separadas y1 revisión Dart sin proyecto móvil) |
| PostgreSQL completo, incluidas suites P0 financieras | PASS558/558,103 archivos,0 FAIL/0 SKIP |
| Frontend completo | PASS1176/1176 |
| Typecheck app/spec | PASS |
| Build backend/frontend producción | PASS ambos |
| Migration integrity | Incluida en backend; sin migraciones modificadas |
| git diff --check | PASS |

Comandos: `npm run test:build` y `npm run build` en backend;
`bash deployment/tests/postgres-complete.test.sh` desde raíz; `npm test --
--watch=false --browsers=ChromeHeadless`, `npm run typecheck`,
`npm run typecheck:spec`, `npm run build -- --configuration production` en frontend.
El runner backend sin DB omite raíces PG; su resultado no sustituye el runner
PostgreSQL completo. Revisión Dart omitida por ausencia de proyecto móvil.

Se compararon667 archivos financieros/core tests del inventario protegido
contra el estado de entrada: **0 cambios**. Esta comparación temporal solo
comprueba preservación de esta tarea; no crea hashes/gates persistentes ni
protección técnica. Los P0 existentes se ejecutan sin editar expectativas.

## Archivos de esta tarea

| Archivo | Clasificación | Cambio |
| --- | --- | --- |
| `backend/src/modules/customers/customers.service.ts` | MEJORADO | Conteo, scope de lecturas/lookup/aprobación; misma autoridad de datos |
| `backend/src/modules/customers/client-lifecycle.rules.ts` | MEJORADO | Reutiliza regla de lectura de archivo y catálogo RBAC; no altera lifecycle |
| `backend/src/shared/http/request-helpers.ts` | MEJORADO | País opcional del lookup; resto de schemas sin cambios |
| `backend/src/modules/documents/documents.service.ts` | MEJORADO | Acceso a cliente archivado; storage/readiness/versiones sin cambios |
| `backend/src/modules/timeline/{timeline.service,timeline.repository}.ts` | MEJORADO | Scope y permisos de lectura; mismas fuentes y sucesos |
| `backend/src/modules/exports/{exports.service,exports.repository}.ts` | MEJORADO | Parámetros SQL y scope/archivo CLIENTS; exportador reutilizado |
| `frontend/src/app/features/customers/data-access/customers-api.service.ts` | MEJORADO | País del pasaporte en preview |
| `frontend/src/app/features/customers/pages/client-detail.page.{ts,html}` | MEJORADO | Consultas/pestaña según permiso real |
| `frontend/src/app/features/customers/pages/clients.page.ts` | MEJORADO | Aviso sin metadata y país al consultar |
| `frontend/src/app/features/customers/components/client-form-dialog.component.html` | MEJORADO | Reconsulta al salir del país emisor |
| `backend/test/postgres-customer-credit-file.test.ts` | NUEVO | Casos de gaps no cubiertos; reutiliza fixtures/cleanup oficiales, DB real |
| Frontend `client-detail.page.spec.ts`, `clients-document-availability.spec.ts`, `client-document-country.spec.ts` | NUEVO | Cobertura de los errores reproducidos; no duplica pantallas |
| Este documento, `docs/ARCHITECTURE.md`, `docs/PROJECT_STATE.md` | NUEVO / MEJORADO | Matriz, contrato y evidencia actual |

## Orden recomendado para capacidades ausentes

1. Revisar esta matriz y definir los datos mínimos de empleo/ingreso/referencias.
2. Si se autorizan, extender expediente/documentos de forma aditiva conservando
   `clients` y sus IDs; no crear segundo cliente ni copiar otro dominio.
3. Mejorar visualización de campos ya capturados y DTOs, con alcance separado.
4. Definir indicadores históricos de crédito con sus autoridades existentes;
   cualquier cambio financiero exige autorización y recertificación protegida.

No declara READY FOR PRODUCTION ni resuelve pendientes de release, restore,
AlgoBack/3DS o hardware YubiKey de otras fases.

## Expediente Cliente 360° — corte local

La ficha se reorganizó en el worktree `codex/cliente-360`, a partir de
`54b309fa` (1.5.14, esquema 194). El grupo de Crédito usa los saldos y
conteos existentes por moneda y estado. Ahorro usa el resumen del titular
existente y conserva el formato decimal exacto. La ficha enlaza a Pagos
del préstamo y a Operaciones y garantías sin duplicar esos módulos.
Cumplimiento conserva la revisión independiente y Documentos muestra
la fecha de vencimiento registrada, cuando existe.

Al abrir la ficha se consulta el cliente y, con autorización, el resumen
de ahorro y las sucursales disponibles para traslado. Las listas y la
historia se leen al abrir su pestaña. Cambiar de sección o filtro cancela
solicitudes pendientes. Si una consulta secundaria falla, el expediente
sigue disponible. Actividad reutiliza el historial disponible
en su módulo e incluye las observaciones ya registradas del cliente.

Pruebas locales en datos sintéticos. `verify` y tipos del backend aprobados.
Frontend 1970/1970. PostgreSQL con rol de ejecución restringido 41/41
(garantías, alcance, permisos de módulo y aislamiento). E2E Cliente 360°
3/3 Chromium y 1/1 WebKit. E2E Apertura y KYC 3/3 WebKit. Los saldos en DOP
y USD se comprobaron con respuestas simuladas en frontend. El navegador
usó el escenario real desechable con un préstamo y sin cuentas.

Una coincidencia de garante se basa en tipo, país y documento normalizado.
Los bienes sin identidad vinculada se muestran por su relación registrada
con el expediente. No se deduce la propiedad por nombre. El contrato
vigente de historial conserva su límite y su aviso de truncado.

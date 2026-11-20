# GUARANTORS / COLLATERAL AUDIT — AlgoCrédito 1.3.16

Fecha: 2026-10-06. Schema de entrada/salida: **146 → 146**. Sin migración,
commit, push, tag ni deploy. Auditoría del código vigente y ejecución local
con datos sintéticos, PostgreSQL real desechable y almacenamiento temporal.
No se consultaron datos productivos. El alcance no certifica obligaciones
legales nuevas ni valoración profesional de bienes.

## A. Arquitectura existente

**Garantes:** `guarantors` pertenece al tenant y a un `client_id` prestatario.
`loan_guarantors` es el vínculo M:N con préstamos, con relación personal,
`conditions_snapshot`, requisito de producto, estado de validación y archivo.
Un préstamo admite cero, uno o varios garantes. El mismo registro respalda
varios préstamos **del mismo cliente**; no es una persona global reutilizable
entre prestatarios distintos. El índice de identidad activa abarca el tenant,
no solamente el cliente. No hay una entidad de codeudor.

**Garantías:** `collateral_assets` pertenece al cliente; permite `guarantor_id`
opcional, tipo libre, descripción, valor estimado, propietario y referencia.
`loan_collateral` enlaza múltiples bienes a múltiples préstamos del mismo
cliente, con condiciones y archivo. Propietario es texto, no otro modelo de
personas ni una prueba de titularidad legal.

**Documentos:** `guarantee_documents` apunta a exactamente uno de garante/bien
mediante un CHECK XOR. Reutiliza `stored_files`, carga privada, detección de
contenido PDF/JPEG/PNG, límite de tamaño, SHA256 de archivo y scanner existente.
En producción el scanner ClamAV es obligatorio por configuración; las pruebas
locales de ACL usan el modo de desarrollo, **no certifican detección antivirus**.
Las versiones y archivos originales se conservan al archivar; no hay DELETE
público. Un documento no se vincula directamente a un préstamo: acompaña a la
persona/bien y puede aparecer en todos sus préstamos.

**Servicios/API:** `backend/src/modules/guarantees/{guarantees.routes,
guarantees.controller,guarantees.service,guarantees.repository,guarantees.schemas}.ts`.
La transacción canónica `repository.withTenant` aplica tenant/RLS/contexto de
sucursal. Validación, vínculo, archivo y auditoría se guardan en la misma
transacción que la actualización de readiness existente. El archivo físico
se escribe antes de la transacción documental, tras preautorizar; se revalida
bajo lock y se limpia el archivo ante fallo. No es una transacción distribuida.

**Loans:** `loan-readiness.service.ts` cuenta vínculos activos validados según
`product_snapshot.requiredGuarantees`; utiliza el mismo motor de readiness y
los mismos locks del préstamo. `workouts.service.ts` copia relaciones activas
al sucesor, conservando las del origen. No copia personas, bienes ni archivos.
La UI es la pantalla existente de operaciones del préstamo; no otro módulo.

### Inventario de endpoints reales

Prefijo `/api`; tenant/permisos proceden de la sesión confiable.

| Método/ruta | Permiso canónico | Función |
| --- | --- | --- |
| GET `/loans/:loanId/guarantees` | guarantees.view | Personas, bienes, vínculos y documentos, incluidos históricos |
| POST `/clients/:clientId/guarantors` | guarantees.create | Alta de garante asociado al cliente |
| POST `/loans/:loanId/guarantors/:guarantorId` | guarantees.create | Vínculo/upsert con condiciones propias del préstamo |
| POST `/clients/:clientId/collateral` | guarantees.create | Alta de bien; ubicación opcional exige geolocation.capture |
| POST `/loans/:loanId/collateral/:collateralId` | guarantees.create | Vínculo/upsert del bien |
| POST `/guarantors/:id/validate` | guarantees.validate | Validación global y propagación a vínculos activos |
| POST `/collateral/:id/validate` | guarantees.validate | Validación global del bien y readiness de sus préstamos |
| POST `/guarantee-documents` | guarantees.create | Archivo binario y headers de metadata, con versión |
| GET `/guarantee-documents/:id/content` | guarantees.view | Contenido privado; `download=1` solicita descarga |
| POST `/guarantee-documents/:id/archive` | guarantees.archive | Archivo lógico con motivo |
| POST `/loan-guarantors/:id/archive` | guarantees.archive | Desvinculación lógica del préstamo |
| POST `/loan-collateral/:id/archive` | guarantees.archive | Desvinculación lógica del préstamo |

No existen endpoints de edición de perfil de garante/bien, tasación formal,
liberación legal, devolución física ni borrado de estos registros. No se
inventaron rutas. Las tablas nacen en upgrade026; la auditoría usa el baseline
146 vigente y sus restricciones/RLS, sin editar migraciones históricas.

## B. Existing-first

**REUTILIZADO:** personas/clients existentes sin fusión; seis tablas anteriores;
repositorio/transacciones, RBAC `guarantees.*`, cartera asignada, sucursales/RLS,
readiness, workouts, documentos privados, geolocalización y audit_logs.
Se reutilizaron `canReadArchivedClients` y `hasAtMostTwoDecimals`, autoridades
existentes de privacidad y validación de precisión.

**MEJORADO:** autorización contextual dentro del mismo servicio, versiones
concurrentes de documentos, headers privados, DTO de alta en el formulario y
precisión de metadata de valor estimado.

**NUEVO:** únicamente pruebas de auditoría/contrato/autorización y este informe.
No existía una matriz conjunta que ejercitara estos bypasses auxiliares con
PostgreSQL real y cruzara el payload Angular con el schema estricto existente.
No se creó modelo, repositorio, pantalla, motor ni workflow comercial nuevo.

## C. Matriz de capacidades

“Funciona” se limita al contrato existente y los escenarios ejecutados. Las
inspecciones de UI/reportes/workouts se distinguen de E2E de navegador.

| Capacidad | Estado | Implementación actual | Gap | Prioridad | Recomendación |
| --- | --- | --- | --- | --- | --- |
| Garante/fiador | EXISTE Y FUNCIONA | guarantors + loan_guarantors; altas/vínculos/validación | Entidad ligada a prestatario, no persona global | — | Reutilizar |
| Varios garantes/préstamo | EXISTE Y FUNCIONA | Tabla de vínculos sin máximo comercial; mínimo por producto | No catálogo de límites adicionales | — | Conservar contrato |
| Mismo garante, varios préstamos | EXISTE Y FUNCIONA | Vínculos distintos del mismo cliente, UNIQUE por pareja | Entre prestatarios distintos no soportado | P2/negocio | Definir reutilización antes de extender |
| Alta desde formulario | EXISTE PERO TIENE DEFECTO → CORREGIDO | Mapper enviaba relationshipToClient al DTO personal strict | Campo del vínculo provocaba 400 | P1 corregido | Separación de payloads existentes |
| Identidad/duplicados | EXISTE PARCIALMENTE | Índice único activo normalizado por tenant/tipo/país/documento; unicidad probada | Documento admite longitud genérica, sin patrón/checksum de cédula; país opcional para CEDULA/OTHER | P2/negocio | Reutilizar validación de identidad si se define para garantes, sin fuzzy matching ni romper legacy |
| Contacto/ocupación/ingreso | EXISTE PARCIALMENTE | DTO/columnas actuales | UI no expone todos los campos; ingreso cero por API se rechaza, UI envía null | P2 | Definir cero vs desconocido; mejorar UI incrementalmente |
| Cliente existente como garante | NO REQUERIDO / REQUIERE DEFINICIÓN DE NEGOCIO | Entidades separadas; guarantor.client_id identifica prestatario | No enlace del garante a un client persona | P2/negocio | No duplicar ni fusionar personas automáticamente |
| Codeudor/coprestatario | NO EXISTE | loans.client_id único prestatario; no relación de deuda solidaria | Responsabilidades/contratos/cobranza no definidos | P2/negocio | Definir contrato antes de construir |
| Bienes/colaterales | EXISTE Y FUNCIONA | collateral_assets + loan_collateral | Propiedad textual, no registro jurídico | — | Reutilizar |
| Tipos de bien | EXISTE PARCIALMENTE | asset_type texto tenant-owned; UI campo libre | Sin catálogo formal ni campos específicos por tipo | P2/negocio | No inventar catálogo |
| Relación bien-garante | EXISTE PARCIALMENTE | guarantor_id opcional, mismo cliente validado en servicio | Formulario actual manda null | P2 | Extender selector existente si negocio lo requiere |
| Valor estimado | EXISTE PERO TIENE DEFECTO → CORREGIDO | numeric(14,2); API ahora exige máximo dos decimales | Antes 100.001 podía persistir 100.00 | P1 corregido | Reutilizar precisión existente |
| Valor declarado/tasado/aceptado | EXISTE PARCIALMENTE | Solo estimated_value | Sin distinción, fecha, perito o historial de tasaciones | P2/negocio | No motor de valoración paralelo |
| Moneda de valoración | NO EXISTE | Bien no tiene currency; UI muestra moneda del préstamo | No conversión ni garantía multimoneda formal | P2/negocio | Definir contrato; no atribuir moneda garantizada al dato actual |
| Relación préstamo/cliente/tenant | EXISTE Y FUNCIONA | FKs compuestas tenant/id; API exige client_id coincidente | DB no expresa igualdad de cliente entre ambos extremos con otra FK | P2 | Defensa adicional solo mediante migration nueva autorizada, si necesaria |
| Scope auxiliar | EXISTE PERO TIENE DEFECTO → CORREGIDO | Validación y archivos ahora resuelven recurso/cartera/sucursal/lifecycle | Antes solo tenant en varios handlers | P0 corregido | Autoridad backend, 404 sin revelar recurso |
| Documentos/versiones | EXISTE PERO TIENE DEFECTO → CORREGIDO | guarantee_documents/stored_files + lock del destino | MAX+1 podía repetir versión simultánea | P1 corregido | Conservar documentos/almacén únicos |
| Documentos privados/cache | EXISTE PERO TIENE DEFECTO → CORREGIDO | Content protegido y private,no-store | Antes acceso por ID fuera de cartera y sin Cache-Control específico | P0/P1 corregidos | Reutilizar storage y auditoría |
| Aprobación/desembolso | EXISTE Y FUNCIONA según regla actual | Snapshot de producto/readiness existente | Requisitos genéricos salvo PERSONAL_GUARANTOR; no tasación/LTV por tipo | P2/negocio | Documentar semántica actual, sin modificar el engine |
| Cambios tras aprobación/desembolso | EXISTE PARCIALMENTE | Vínculo/archivo/validación auditados, sin restricción de loan.status | Sin congelación/reaprobación específica de condiciones de garantía | P2/negocio | Definir política expresa; cualquier cambio de readiness requiere autorización financiera |
| PAID/liberación | NO EXISTE liberación formal | PAID no archiva automáticamente vínculos | No devolución/certificado/responsable de liberación | P2/negocio | Definir workflow legal, no implementarlo en esta fase |
| DEFAULTED/cobranza/castigo | EXISTE PARCIALMENTE | Vínculos consultables por préstamo/cartera, reportes de cartera | Sin ejecución judicial o realización de garantía | P2/negocio | No alterar mora/préstamos |
| Workout/refinanciación | EXISTE Y FUNCIONA en arquitectura vigente | Copia vínculos activos al sucesor, mantiene origen | No nueva aceptación jurídica del garante ni nueva tasación | P2/negocio | Reutilizar y definir requisitos si se necesitan |
| Historial/auditoría | EXISTE PARCIALMENTE | Audit de alta/vínculo/validación/archivo/acceso/carga | No editor/historial formal de perfiles/tasaciones | P2 | Extender audit existente cuando existan esas acciones |
| Reportes | EXISTE PARCIALMENTE | Cartera, antigüedad y tasas: tipos/valor estimado/ratio y filtros | No exposición global por fiador ni liberadas | P2/negocio | Extender reportes existentes, no recalcular deuda paralelamente |
| UX | EXISTE PARCIALMENTE | Operaciones del préstamo, formularios, badges, descargas | Inactivos no claramente diferenciados; alta+vínculo son dos llamadas; sin selector de existentes | P2/P3 | Mejora incremental posterior, sin rediseño |

## D. Garantes

### Datos y clasificación

| Dato | Estado | Representación |
| --- | --- | --- |
| Nombre/apellido | EXISTE | first_name/last_name, validación personName |
| Identificación/tipo/país | EXISTE | CEDULA/PASSPORT/OTHER; país ISO2 obligatorio para PASSPORT |
| Teléfono/email/dirección | EXISTE | phone obligatorio; email/address opcionales |
| Ocupación | EXISTE | occupation opcional |
| Empleador | NO EXISTE | No campo; necesidad no establecida |
| Ingreso mensual | EXISTE | monthly_income nullable numeric(14,2), no cálculo de solvencia |
| Relación con prestatario | EXISTE | relationship_to_client en vínculo, no en persona |
| Notas | EXISTE PARCIALMENTE | validation_notes; no notas generales de perfil |
| Documentos | EXISTE | guarantee_documents por garante |
| Estado | EXISTE | PENDING/VALIDATED/REJECTED + is_active; vínculo tiene archivo propio |

**Duplicados:** índice `guarantors_tenant_document_key`: documento normalizado
alfa-numérico uppercase, tipo y `COALESCE(issuing_country,'--')`, solo activos.
Pruebas: variante con guiones rechazada; igual pasaporte en DO/US admitido;
dos altas simultáneas producen una persona y un conflicto. El handler global
existente traduce 23505 a 409 genérico, sin devolver ID/nombre de otro cliente.
El DTO exige longitud3–80, no patrón/dígito verificador de cédula ni consulta
externa. La validación de garante es manual y auditada, no validación registral
automática. No índice único de email/teléfono; no fuzzy matching. No se añade restricción
por nombre. El país opcional en CEDULA/OTHER sigue siendo parte de la clave:
no se cambió la política de identidad ni se repararon registros históricos.

**Scope/permisos:** lista y vínculos heredan préstamo; altas reutilizan cliente
asignado **o préstamo asignado**; documentos/validación comprueban entidad real,
préstamos relacionados y sucursales visibles por RLS. Si ya hay vínculos, el
permiso de cliente solo no abre préstamos ajenos; para entidad sin vínculos se
usa el cliente visible. Cambios globales requieren acceso a todos los préstamos
activos afectados. Un usuario autorizado sobre uno de dos préstamos compartidos
puede leer la evidencia compartida, pero no validar globalmente fuera de scope.

**Lifecycle:** no edición ni DELETE públicos. La validación global registra
notas/actor/fecha, propaga estado a vínculos activos y reevalúa readiness.
El archivo del vínculo conserva persona, condiciones, actor, fecha y motivo;
el upsert permite volver a activarlo. No equivale a liberación legal.

## E. Codeudores

**NO EXISTE — REQUIERE DEFINICIÓN DE NEGOCIO.** No se encontró entidad/ruta/DTO
ni relación de varios deudores contractuales. Un fiador no se interpreta como
coprestatario. `guarantor.client_id` apunta al prestatario cuyo expediente lo
contiene, no a un cliente que presta la fianza. No se crea una segunda persona
ni se fusionan users/memberships/clients. Definir obligaciones, consentimiento,
contrato, responsabilidad solidaria y derechos de consulta antes de extender.

## F. Garantías

No catálogo fijo de vehículos/inmuebles/etc.; el tipo es texto, no enum.
Un cliente posee varios bienes y cada préstamo varios vínculos; `guarantor_id`
opcional permite origen en garante, validado por el mismo cliente en API.
Descripción, propietario textual, referencia y ubicación consentida ya existen.
Geolocalización reutiliza su captura/historial/permisos, no un segundo mapa.

**Valor:** únicamente estimado, persistido numeric(14,2), >=0; API conserva
cero y rango vigente, rechaza precisión >2 con el helper existente. No suma
nuevas fórmulas ni cambia cálculos financieros. JSON usa Number en la presentación
de datos numeric existentes, no otra autoridad monetaria. No valor tasado,
aceptado, moneda propia, fecha de valoración, perito ni engine automático.
No UPDATE de tasación público; el audit de creación conserva estimatedValue.

**Documentos:** códigos libres validados `[A-Z0-9_]{2,60}`, no catálogo tipado
obligatorio de títulos/matrículas/tasaciones. No se afirma soporte especializado
solo porque se pueda adjuntar PDF. Versiones no sobrescriben binarios, archivo
lógico preserva evidencia. Lectura histórica de documento archivado sigue
permitida al actor autorizado por diseño de la lista histórica.

## G. Aprobación / desembolso

Estados reales observados: DRAFT, PENDING_APPROVAL,
APPROVED_PENDING_DOCUMENTS, READY_FOR_DISBURSEMENT, DISBURSED, ACTIVE, PAID,
REJECTED, CANCELED y DEFAULTED. No se añadieron estados.

Readiness cuenta `PERSONAL_GUARANTOR` por vínculo activo VALIDATED. Para los
**demás códigos** cuenta bienes activos vinculados con validación VALIDATED,
sin distinguir asset_type ni valor/LTV. “Requisito por tipo específico” no es
una garantía del contrato actual; se requiere definir códigos/correspondencias
antes de exigir hipoteca/vehículo/tasación formal. Documentos de garantía no
satisfacen automáticamente `requiredDocuments`: estos se cuentan en
`loan_supporting_documents` por requirement_code. No otro readiness engine.

Antes de desembolso, vínculo/validación/archivo refrescan el estado existente:
APPROVED_PENDING_DOCUMENTS ↔ READY_FOR_DISBURSEMENT. Desembolso reevalúa
readiness bajo lock, según el core existente. Las condiciones del vínculo son
JSON mutable por upsert con audit; no se incrementa terms_revision por ellas.
Después del desembolso/PAID los handlers siguen admitiendo esas acciones si
actor/scope lo permiten, y refresh no cambia loan.status. La prueba nueva
caracteriza PAID sin modificar esta regla. No se encontró contrato expreso de
congelación/reaprobación de garantías; no se inventa uno ni se llama defecto
financiero a una política no definida. Si el negocio lo exige, debe autorizar
específicamente el cambio del contrato/readiness del Financial Core.

## H. Paid / liberación

PAID no libera automáticamente persona/bien ni devuelve documentos.
Archivo auditado de vínculo existe, pero **no es liberación contractual**, no
registra acta/certificado/devolución. Gap que requiere decidir quién autoriza,
condiciones, deuda/otras obligaciones cubiertas y tratamiento jurídico. No se
implementó automatismo ni se alteraron préstamos pagados o historia real.

## I. Workout / refinanciación

`workouts.service.ts` inserta nuevas relaciones mediante SELECT de vínculos
activos del origen, copiando conditions_snapshot, required_by_product y estado
de validación del garante; el bien mantiene su validación global. Las personas,
bienes y archivos siguen siendo los mismos. Origen y sucesor mantienen enlaces
históricos/predecessor/workout. No segunda garantía/documento ni nueva tasación
implícita. Las regresiones existentes ejecutan workouts/SOURCE_CHANGED/copia y
reversos financieros; no se afirma prueba de aceptación jurídica del fiador.
No se modificaron workouts ni su fuente. Los reportes de cartera toman
relaciones activas y valor estimado incluso sin VALIDATED; son indicadores de
metadata, no certificación de cobertura o tasación. Se preservó esta regla
informativa, sin redefinir cálculos de reporting protegido.

## J. Seguridad y privacidad

- **Tenant:** FKs compuestas en las seis tablas, tenant_id en consultas y
  RLS/FORCE RLS. Rol de prueba sin BYPASSRLS. Otros tenants obtienen 404 y
  relaciones inválidas fallan por RLS/FK. Nada depende de tenant enviado por UI.
- **Portfolio:** corregidas rutas auxiliares que solo comprobaban tenant.
  Validación global exige TODOS los préstamos activos afectados, no solo uno.
  La prueba adicional reproduce y corrige el caso de otra sucursal aun sin
  `portfolio.assigned`; RLS de loans decide la visibilidad de cada relación.
- **Documents:** reautoriza el destino antes de almacenar/escaneo y dentro de
  transacción; metadata no basta para acceso. Contenido no revela ruta física
  ni URL pública/signed pública. Descarga privada usa el mismo permiso view.
  Cache-Control `private, no-store`, Content-Type real y `nosniff` conservados.
- **Archived:** reutiliza canReadArchivedClients de customers. Sin permisos
  clients.archive/anonymize/purge ni `*`, los endpoints no descubren expedientes
  archivados/anonimizados. Documento/vínculo histórico no se borra.
- **Authorization:** 12 rutas reales respondieron HTTP403 con permisos ausentes.
  Las pruebas HTTP usan sesión sintética confiable para aislar RBAC; no afirman
  login/DPoP de navegador. PostgreSQL prueba ACL de recursos con consultas reales.
- **Exports/logs:** no exportador documental público nuevo, no ruta de storage
  expuesta. Reportes financieros existentes se inspeccionaron sin cambiarlos;
  no se ejecutó una exportación productiva ni se registró PII real. Audit recibe
  IDs/status/motivo/SHA existentes; JSON conditions sigue siendo dato libre que
  requiere disciplina de minimización, sin introducir campos sensibles nuevos.

## K. Defectos reproducidos

| ID | Severidad | RED | Causa | Estado |
| --- | --- | --- | --- | --- |
| GC-01 | P0 | Validación de garante/bien ajeno 200; lectura de archivo ajeno devuelve bytes; carga/archivo ajeno admitidos | Autorización tenant-only en handlers auxiliares | CORREGIDO |
| GC-02 | P0 | Validación de persona compartida modifica vínculos fuera de cartera; también con préstamo en otra sucursal sin portfolio.assigned | Scope solo por entidad, sin todos los préstamos afectados | CORREGIDO |
| GC-03 | P1 | Alta desde préstamo propio con cliente asignado a otro oficial devuelve 404 | Alta solo miraba clients.assigned_to, contrariando acceso existente del expediente | CORREGIDO |
| GC-04 | P1 | Payload Angular real contiene relationshipToClient; schema personal strict lo rechaza | Mapper mezcla datos personales con condición del vínculo; DTO frontend replica error | CORREGIDO |
| GC-05 | P1 | Dos cargas simultáneas asignan misma versión | MAX(version)+1 sin lock de destino | CORREGIDO |
| GC-06 | P1 | Lectura permitida sin Cache-Control privado específico | Handler documental omitía política de cache | CORREGIDO |
| GC-07 | P1 | API admite estimatedValue=100.001 mientras numeric(14,2) redondea | DTO sin validación de dos decimales | CORREGIDO |
| GC-08 | P1 | Ruta de garantías/content descubre cliente archivado con permisos ordinarios | Acceso auxiliar omitía lifecycle de ficha | CORREGIDO |
| GC-09 | P1 | Validación concurrente rechaza persona mientras vínculo nuevo copia VALIDATED previo | Lectura del status precedía espera por lock/FK, creando metadata desactualizada | CORREGIDO |

P0/P1 **demostrados abiertos: 0** en el alcance probado. No se rebajó ningún
hallazgo probado para el veredicto. P2/P3 son gaps y decisiones enumerados en
matriz/recomendaciones; no se implementaron por preferencia técnica.

## L. Correcciones realizadas

| Archivo | Clasificación | Cambio mínimo / razón |
| --- | --- | --- |
| backend/src/modules/guarantees/guarantees.service.ts | MEJORADO | Resolver contextual local reutiliza cartera/client-lifecycle/RLS; aplica a validación/documentos, scope global de préstamos afectados, alta desde cliente o préstamo asignado; lock del destino para versiones y cache privado; al vincular garante, persona antes de préstamo y relectura autorizada del préstamo para copiar validación vigente |
| backend/src/modules/guarantees/guarantees.schemas.ts | MEJORADO | hasAtMostTwoDecimals para valor estimado, sin cambiar cero/rango o cálculos |
| frontend/src/app/features/loans/domain/loan-operations-page.logic.ts | MEJORADO | Payload personal explícito; relación continúa en payload del vínculo |
| frontend/src/app/features/loans/domain/loan-operations-page.types.ts | MEJORADO | Elimina relación del DTO personal; conserva form y DTO de vínculo |
| frontend/src/app/features/loans/domain/loan-operations-page.logic.spec.ts | MEJORADO | Prueba ahora verifica separación de persona y vínculo; no cambia assertions financieras/workouts |
| backend/test/postgres-guarantors-collateral-audit.test.ts | NUEVO | Inexistente cobertura conjunta real de recursos fuera de scope/lifecycle y concurrencia; reutiliza fixtures/purge/transacciones existentes |
| backend/test/guarantors-collateral-contract.test.ts | NUEVO | Cruza mapper frontend real con Zod backend, precisión y 12 denegaciones HTTP reales |
| backend/docs/GUARANTORS_COLLATERAL_AUDIT_1_3_16.md | NUEVO | Informe canónico solicitado |
| docs/ARCHITECTURE.md, DECISIONS.md, INVARIANTS.md, TESTING.md, PROJECT_STATE.md | MEJORADO | Contrato de autorización/privacidad y evidencia de la misma corrección, sin borrar fases anteriores |

**RED:** suite PostgreSQL nueva detectó bypasses y carrera de versiones; contrato
real detectó persona/vínculo y precisión. Una segunda reproducción aisló acceso
a préstamo de otra sucursal por validación global. La carrera controlada con parent lock/FK real de
validación/vínculo reprodujo persona REJECTED y vínculo VALIDATED; se bloquea
la persona antes de copiar su estado y antes de bloquear el préstamo, siguiendo
el orden de la validación global existente. Fallos de fixture (longitud
de código, timezone obligatorio y expectativa RLS vs FK) se corrigieron en el
test antes de considerarlos evidencia; no se clasifican como defectos de app.

**GREEN:** mismas negativas vuelven 404 antes de mutación/acceso exitoso;
legítimas conservan 200/201, las cargas obtienen versiones distintas, mapper
pasa DTO strict sin relajar backend, dos decimales se preservan y exceso se
rechaza. Sin borrar casos, convertir defectos a skip ni relajar permisos.

### Concurrencia: alcance probado

| Caso | Mecanismo | Resultado / límite |
| --- | --- | --- |
| Dos altas de igual identidad | Índice único de identidad activa | Una persona + conflicto, sin duplicado |
| Dos vínculos iguales | Loan FOR UPDATE + UNIQUE + upsert existentes | Mismo linkId, una sola relación |
| Dos cargas al mismo destino | FOR UPDATE de garante/bien; MAX+1 después del lock | Versiones diferentes; ambas evidencias conservadas |
| Validación compartida fuera de scope | Consulta de todos los vínculos activos y préstamos visibles | 404 sin estado alterado, probado cartera y sucursal |
| Validación + vínculo a otra cartera | Parent lock real, FK y nuevo orden persona→préstamo en vínculo; relectura del préstamo bajo lock | Persona/vínculo conservan validación consistente; si nuevo vínculo precede, scope global rechaza, o se serializa detrás de la validación legítima |
| Cambio durante aprobación/readiness o reasignación | Inspección de locks/transacciones existentes | No se ejecutó una carrera específica de aprobación/reasignación: no se afirma serialización de esos workflows |

No se afirma atomicidad distribuida de archivo/DB ni aislamiento serializable
global. Alta y vínculo son dos llamadas UI: si falla segunda, persona/bien queda
sin vínculo, no se borra automáticamente. Es mejora operacional P2; reutilizar
selector/flujo existente cuando se defina recuperación. Se mantienen audit y
las compensaciones de almacenamiento del handler.

## M. Funcionalidades faltantes

**REALMENTE FALTA:** editor de perfiles de garante/bien, selector UI de registros
existentes, datos completos en respuesta/pantalla, catálogo/documentos tipados
formal, historial de tasaciones y reporting por exposición de garante.
No se implementan automáticamente si la necesidad no está definida.

**REQUIERE DECISIÓN DE NEGOCIO:** codeudores, cliente como persona garante,
reuse entre prestatarios, congelación/reaprobación posterior, garantías por tipo,
moneda/valor tasado/aceptado, tasaciones, liberación/devolución/certificado,
consentimiento en workout y realización de bienes/castigo. Cualquier cambio
que altere readiness/contratos financieros debe contar con autorización
específica de semántica protegida y recertificación P0.

**NO REQUERIDA ACTUALMENTE:** motor nuevo de scoring/valoración, nueva persona,
segundo almacén/audit/RBAC/readiness, fuzzy matching o duplicar garantías.

## N. Tests

| Gate | Resultado de esta ejecución |
| --- | --- |
| Focused PostgreSQL garantías | **29/29 PASS**, 0 FAIL/0 SKIP (28 subcasos + raíz), después del último cambio |
| Contrato mapper/DTO, precisión y autorización focal | **3/3 PASS**; la raíz HTTP prueba las 12 rutas canónicas con permiso ausente |
| Frontend dominio focal | **12/12 PASS**, ChromeHeadless |
| Backend completo | **966 PASS**, 0 FAIL; **163 SKIP JUSTIFICADO**: 162 raíces PostgreSQL deshabilitadas en test:build, ejecutadas aparte; 1 revisión Dart sin proyecto móvil en este checkout |
| PostgreSQL completo | **587/587 PASS**, 104 archivos, 0 FAIL/0 SKIP; cluster real nuevo sin BYPASSRLS; incluye fixtures, migraciones, aislamiento y suites P0 |
| Frontend completo | **1176/1176 PASS**, 0 FAIL, ChromeHeadless |
| Authorization + migration integrity dirigidos | **14/14 PASS**, 0 SKIP; incluye 12 rutas garantías, 12 acciones Loans y 52 Accounting denegadas por HTTP real; 9 pruebas de migration integrity |
| P0-1/P0-2/P0-3 | **PASS**: suites protegidas ejecutadas en backend/PostgreSQL completos sin modificar fuentes/assertions; los conteos históricos 21/149/200 no se presentan como una selección nueva |
| P0-4 Financial E2E | **31/31 PASS**, 30 subcasos + raíz, dentro del runner completo |
| Typecheck backend | **PASS**, tsc --noEmit |
| Typecheck frontend app/spec | **PASS**, incluye noUnusedLocals/noUnusedParameters |
| Production builds backend/frontend | **PASS** |
| Migration integrity | **PASS** en pruebas dirigidas/completas y checksum del baseline146 antes de pg_restore; database/migraciones/baseline no modificados |
| git diff --check | **PASS** tras código y documentación finales |

El aumento respecto a 558 PG de entrada son las 29 verificaciones de la nueva
suite; no se excluyó ninguna anterior. Backend aumenta de 963 a 966 por los
tres tests de contrato/HTTP. Frontend conserva 1176, mejorando la assertion del
mapper existente sin eliminar casos. Los skips del runner general están
visibles y explicados; el runner PostgreSQL completo termina con **0 SKIP**.

Comandos canónicos:

```bash
bash deployment/tests/postgres-complete.test.sh
cd backend
npm run test:build
npx tsc -p tsconfig.json --noEmit
npm run build
cd ../frontend
npm test -- --watch=false --browsers=ChromeHeadless
npm run typecheck
npm run typecheck:spec
npm run build -- --configuration production
cd ..
git diff --check
```

Para la ejecución real se redirigieron logs a `/tmp` y se estableció
FILE_STORAGE_ROOT temporal en el runner PostgreSQL; no se lee .env ni se usa DB
existente. Full PG restaura baseline146 comprobado en cluster loopback temporal
con rol sin BYPASSRLS, ejecuta todas sus suites y elimina cluster/storage.
La prueba focalizada usa la misma preparación canónica, seleccionando solo
`postgres-guarantors-collateral-audit.test.ts`. No sustituye el runner completo.

Evidencia local de esta tarea: `/tmp/algocredito-guarantees-{red,branch-red,green,
contract-red,concurrency-red,backend-full,postgres-full,frontend-full,frontend-green}.log`,
además de logs typecheck/build con el mismo prefijo. No contienen datos reales.
No hay validación manual autenticada de navegador ni infraestructura externa;
no se declara PASS para esa cobertura. El contrato Angular/backend sí se probó
con sus funciones/schema reales y ChromeHeadless ejecutó la suite frontend.

## O. Financial Core

**Estado: PROTECTED. FINANCIAL CORE SEMANTICS MODIFIED: NO.**

Comparación con entrada: 667 paths de fuentes/tests protegidos existentes.
664 permanecen byte a byte iguales. Los tres restantes son archivos compartidos
`loan-operations-page.logic.ts`, `.types.ts`, `.logic.spec.ts`: únicamente cambia
el payload **personal** de alta de garante, su tipo y la prueba de dicho payload.
No cambian workflows/cálculos/workouts, condiciones del vínculo ni pruebas P0.
La protección es semántica según política canónica, no un bloqueo por ruta.
No se introduce protección técnica ni se rebaselinea automáticamente.

Loans/amortización/payments/cash/accounting/reporting, readiness/workouts y
sus suites financieras P0 no recibieron modificaciones. Las autoridades ya
existentes de autorización se aplican antes de efectos del handler; el cálculo
ni la regla de readiness cambian. El lock de persona previo al vínculo conserva
la validación vigente como dato de entrada; no redefine estados elegibles ni
requisitos de aprobación/desembolso. Se preservan todos los cambios previos;
no se edita database, baseline ni EXPECTED_SCHEMA_VERSION. No se accedió ni
reparó historia productiva. Esta auditoría **no significa READY FOR PRODUCTION**.

## P. Recomendaciones

**P0:** no demostrados abiertos tras las correcciones y las pruebas.

**P1:** no demostrados abiertos en el alcance probado. Conservar ACL de recurso
server-side y tests adversariales; no delegar autoridad al frontend.

**P2:** acordar primero persona reutilizable/codeudor/liberación/tasación/moneda;
si se necesita congelación contractual, autorizar explícitamente cambio de
readiness/Loans. Extender UI existente para tipo de documento/país/contacto,
selector de personas/bienes y recuperación del alta-vínculo. Definir cero vs
null en ingreso, patrón/país de identificación y tipos/documentos de garantía. Añadir carreras específicas
reasignación/aprobación antes de afirmar atomicidad de esos workflows. Defensa
DB adicional (cliente coincidente/versiones únicas) solamente con siguiente
upgrade ADDITIVE justificado, no tocar026 ni146.

**P3:** indicar claramente vínculos/documentos archivados, mostrar solo acciones
aplicables y mejorar mensajes del conflicto genérico usando códigos existentes.
No rediseño general ni nuevos reportes sin requerimiento.

## VEREDICTO

**GUARANTORS / COLLATERAL ASSESSED**

## Seguimiento del expediente — 2026-11-19

Se amplió el expediente existente con pasaporte y país emisor, contacto,
selector de garantes y bienes del mismo cliente, préstamos respaldados bajo el
alcance autorizado y fechas y motivos de validación o archivo. El alta cuyo
vínculo falló se recupera sin repetir la creación confirmada. Un rol de
consulta de garantías puede abrir la sección con independencia de los permisos
de cobranza, reestructuración y contratos.

| Endpoint adicional | Permisos y alcance |
| --- | --- |
| GET `/api/loans/:loanId/guarantees/options` | `guarantees.view` y `guarantees.create`. Mismo cliente y alcance de cartera/sucursal. Admite la recuperación de un alta propia sin vínculos desde un préstamo visible. |
| GET `/api/loans/:loanId/guarantees/obligations` | `guarantees.view`. Exige un vínculo del registro con el préstamo visible de entrada y lista solo préstamos del alcance. |
| PATCH `/api/guarantors/:id/contact` | `guarantees.view` y `guarantees.create`. Teléfono, correo, dirección y ocupación. Exige alcance sobre todos los vínculos activos y registra la actualización sin copiar los valores en auditoría. |

Una sustitución operativa usa el vínculo del nuevo respaldo y la
desvinculación confirmada del anterior como operaciones independientes.
El archivo conserva el historial del vínculo. La valoración estimada se
muestra con moneda sin especificar porque el bien carece de ese campo.
Quedan por definir tasaciones, cambios de identidad o propiedad ya validadas,
liberación jurídica y políticas posteriores a la aprobación. Se reutiliza el
readiness actual sin cambios en aprobación, desembolso ni reglas financieras.

Validación local con datos sintéticos. Frontend `verify` y 1962/1962 unitarias.
Backend 1188 aprobadas, 0 fallos y 252 omisiones condicionales. PostgreSQL
30/30 con rol real restringido. Chromium y WebKit 1/1 por motor con API y
almacenamiento desechables. La primera ejecución PostgreSQL con el rol
restringido necesitó el helper de limpieza por propietario del arnés,
sin cambios de privilegios en la aplicación.

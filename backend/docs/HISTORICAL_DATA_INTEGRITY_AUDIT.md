# HISTORICAL DATA INTEGRITY & FINANCIAL CONSISTENCY AUDIT

Audit15 · corte de ejecución 2026-10-10. Auditoría transversal de lectura,
con operaciones reales exclusivamente en PostgreSQL desechable. No remediación
financiera, reparación de datos, migración, commit, push, tag ni deploy.

Estado vigente tras Audit15.2: **H15-01/H15-02/H15-03 CORREGIDOS**.
**HISTORICAL DATA INTEGRITY & FINANCIAL CONSISTENCY — REMEDIATIONS COMPLETED**.
Las secciones A–V conservan Audit15 original; W conserva Audit15.1; X registra
la autorización, cambios y validaciones nuevas de Audit15.2. Sus resultados
históricos no sustituyen los actuales de X. No READY FOR PRODUCTION.

## A. Baseline

Producto detectado backend/frontend **1.3.19**; HEAD `43a17b3`. Schema del
repositorio, EXPECTED_SCHEMA_VERSION, manifiesto y baseline: **151**. El runner
restaura ese baseline verificado en un cluster nuevo por ejecución. Base local
persistente: **151**, PostgreSQL17.11, session_user/current_user/current_role
`algocredito`, NOSUPERUSER/NOBYPASSRLS; consultada solo con
`default_transaction_read_only=on`. Producción y datos reales no investigados.
Node24.18.0. No asumir que ownership/ACL de la base local equivalen al runtime.

Entrada:14 paths pendientes de Audit14.1; todos preservados salvo ampliaciones
explícitas de PROJECT_STATE/TESTING para documentar esta tarea. No cambios
concurrentes ajenos detectados al corte. Comparación por contenido al inicio y
al final; no nuevo mecanismo de inmutabilidad ni gate de hashes.

Financial Core **PROTECTED**. La autorización recibida permite inspeccionar,
crear pruebas propias y ejecutar fixtures; no cambiar semántica financiera.

## B. Architecture

| Dominio | Autoridad real / servicio-repositorio | Identidad, estados y tiempo |
| --- | --- | --- |
| Loans / principal | loans; loan-lifecycle.service, loans.service | tenant/id, loan_number, principal, terms_revision, status, created_at/disbursed_at; no inferir historia solo desde status |
| Términos / aprobaciones | loan_term_edits, loan_contracts, audit_logs; lifecycle/review/readiness | editor/revisión/materialidad, contrato terms_snapshot y before/next auditado; SoD por identidad |
| Installments / cronograma | installments; amortization.service, loan-amortization.repository/service | tenant/loan/id, is_active, deactivated_at, installment_number; importes/fecha contractual |
| Saldo vivo / mora | loan-balance.sql, lectores de amortización y loan-accounting.loanSnapshot | snapshot actual; mora exigible distinta de mora causada; no time-travel universal |
| Payments | payments; payment-registration.service | CONFIRMED/VOIDED, payment_type, method, currency, operational_date, created_at, voided_at, clave/huella |
| Allocations / abonos | payment_allocations; registration y engine existente | payment/loan/tenant, componentes principal/interés/mora/cargos/otros, installment_id opcional para abono |
| Evidencia de cobro | payment_financial_snapshots, payment_receipts, payment_reversals | snapshot previo/restaurable, recibo persistido y snapshot de reverso; no duplicar historia con otra tabla |
| Disbursements | loan_disbursements; loan-lifecycle/disbursement reversal | importe histórico propio, moneda, método, operational_date, disbursed_at, CONFIRMED/REVERSED, externo/interno |
| Reversos transversales | financial_reversals y reversos de cada dominio | original+operación compensatoria/referencia; un modelo por contrato existente |
| Cash | cash_sessions, cash_movements, libros de custodia/bóveda/denominaciones | jornada, origen, custodio, cantidades reales, estado y fecha operativa; método bancario no equivale a billetes |
| Accounting | accounting_events, accounting_event_components; accounting-ledger.service | origen tenant/type/id y estado, componentes y mapeos; UNMAPPED es excepción durable, no éxito invisible |
| Journal | accounting_journal_entries, accounting_journal_lines | entry_kind POSTING, originales y compensadores; moneda/operational_date/created_at, referencias al evento |
| Manual / períodos | accounting_manual_entries, accounting_manual_reversal_requests, accounting_periods | DRAFT no posteado; petición PENDING no compensación; solicitante distinto de aprobador; transiciones explícitas |
| Workouts | loan_workouts; workouts.service/repository | source_loan_id/resulting_loan_id, previous/proposed snapshot, applied_at, vínculos de préstamos; no confundir sustitución con cobro |
| Día operativo | operational_day_closures; reconciliation.service/repository | tenant/operational_date, CLOSED/REOPENED, summary actual del último cierre, barrera149 |
| Cierre contable / ejercicio | accounting-close.service/repository, accounting_fiscal_year_closes | cierre activo/reversado, asientos de cierre/transferencia y transiciones; conciliaciones previas |
| Reporting | reports.repository y financial-reporting.repository/service | fuente operacional o mayor según reporte, moneda, dimensiones y corte explícitos |
| Audit Trail | audit_logs; audit(), retención147 y servicios de auditoría | actor, acción, tenant/recurso, metadata, created_at; append-only runtime, mantenimiento acotado |

Arquitectura reutilizada, sin otro motor de reconciliación. Relaciones obligatorias
son tenant-consistentes y referenciales; caja física, banco, fiscal, mapeos y
contabilización dependen del contrato/configuración correspondiente. No exigir
cash_movement físico para toda transferencia ni tratar UNMAPPED como journal
confirmado. Revisiones previas se referencian, no se sustituyen:
[Loans P0-1](LOAN_CORE_P0_AUDIT.md), [Cash P0-2](cash/CASH_P0_2_AUDIT.md),
[Accounting P0-3](ACCOUNTING_CORE_P0_3_AUDIT.md), [Financial E2E](FINANCIAL_CORE_P0_4_AUDIT.md),
[Reversos](OPERATIONAL_CORRECTIONS_REVERSALS_AUDIT.md),
[Cierres](OPERATIONAL_CLOSINGS_RECONCILIATION_AUDIT.md),
[Reportes](REPORTING_AUDIT_1_3_16.md),
[Auditoría](AUDIT_TRAIL_TRACEABILITY_AUDIT_1_3_16.md),
[Dashboard](DASHBOARD_OPERATIONAL_METRICS_AUDIT.md#u-loan-capital-repayment-progress--functional-policy-finalization).

## C. Financial Authority Matrix

Clasificaciones: IV=INVARIANT VERIFIED; IX=INVARIANT VIOLATED;
ED=EXPECTED DIFFERENCE; HI=HISTORICAL INFORMATION INSUFFICIENT;
BD=BUSINESS DECISION REQUIRED; NA=NOT APPLICABLE. Verificado significa ejecución
en el dataset/suites descritos, nunca certificación de datos productivos.

| Invariant | Source A / Source B | Expected relation / time basis | Currency / tenant / transaction boundary | Existing/new evidence | Risk / status |
| --- | --- | --- | --- | --- | --- |
| Principal original vs amortizado | loans.principal / loanSnapshot.principalPaidMinor | solo capital CONFIRMED; void deja de contar, estado vigente | propia moneda y tenant; lectura snapshot Dashboard | dashboard-capital-progress + Financial E2E | IV |
| Payment vs allocations | payments / payment_allocations | componentes persistidos suman cobro exigido por registration | centavos, mismo tenant/payment; misma TX | financial-e2e + financial-reconciliation | IV |
| Parciales / cuotas | allocations / installments + amortization reader | cuotas antiguas primero, mora→interés→cargos→capital | mismo préstamo; lock/TX del motor | loan-core/financial-integrity | IV |
| Abono extraordinario | payment tipo PRINCIPAL / snapshot y schedule | principal aplicado sin cuota válido, dos estrategias | mismos centavos/TX, saldo vigente | dashboard-capital-progress + Financial E2E | IV |
| Reverso de pago | original / snapshots+receipt+cash+accounting | original rastreable, compensación única, no sobrescribir operaciones posteriores | misma moneda/tenant; TX y locks del void | operational-reversals + Financial E2E | IV |
| Desembolso | loan_disbursements / loan+calendar+journal | evento original, no principal actual como importe histórico | fecha propia/misma moneda/TX | disbursement-operations/report + Financial E2E | IV |
| Físico vs control | denominaciones/custodia / mayor | equivalencia explicable; banco no añade billetes | por moneda/custodio; TX productores | Financial E2E F04-03 + cash suites | IV |
| Journal | journal lines / entry | debe=haber por asiento/moneda; original+compensador | tenant/id; misma TX posting | nueva prueba + accounting suites | IV |
| Reverso manual pendiente | reversal request / posted journal | PENDING sin efecto; APPROVED compensador una vez | fecha contable, tenant; TX/SoD | nueva prueba + manual-reversal-sod | IV |
| Mayor canónico | accounting.generalLedger / journal lines | apertura+rango completo; un snapshot SQL | misma cuenta/moneda/tenant | accounting-p0 + nueva prueba | IV |
| Mayor paginado | financial-reporting pages / misma consulta completa/export | mismo lineId debe conservar runningBalance | mismo filtro y fechas, tenant/moneda; consultas separadas, sin escrituras concurrentes en reproducción | H15-01 | P1 / IX |
| Día operativo cerrado | writers / operational_day_closures.summary | escritor antes del corte incluido, después rechazado | tenant/date, empresa completa, moneda separada; shared/exclusive lock149 | operational-closings C12/C14/C19 | IV |
| Reapertura / segunda ronda | dayHistory / audit de cierres | última ronda actual; no archivo completo de rondas anteriores | mismo tenant/day; TX+audit | H15-02 | P2 / HI+BD |
| Período/ejercicio | posted facts / transitions+closing journal | guarda y reapertura explícita; income statement no doble cierre | fecha efectiva, moneda/TX | operational-closings + year-close | IV |
| Workout | origen / resultante+snapshot+ledger | vínculo durable; origen sustituido no 100% amortizado ni deuda duplicada | moneda y fecha applied_at; TX+SOURCE_CHANGED | dashboard-capital-progress + accounting-coverage + loan-core | IV |
| Historial de caja | original / reverso/report | original en fecha propia, compensación en fecha del reverso | mismo alcance/moneda, rangos independientes | cash-movements-report | IV / ED frente a saldo vivo |
| Retención | auditoría147 / clases contables144 | bitácora general24 meses; contable/fiscal/castigos10 años; no WORM | tenant, función acotada; política aprobada | audit-retention-scope + runtime payment | IV para política; HI fuera de ventana |
| Historia vs estado actual | loanSnapshot / cortes mayor/recibos | no son intercambiables; reader vivo no tiene parámetro as-of | explícito en contrato | código + pruebas de reverso con dos cortes | ED, no corrupción por sí sola |

## D. Loan Historical Integrity

Original terms y terms_revision viven en Loans; loan_term_edits148 conserva
identidad/revisión/materialidad para SoD aun si la bitácora operacional vence.
No contiene copia completa de cada valor anterior. LOAN_UPDATED audita previous/
next; contratos versionados conservan terms_snapshot. No prometer reconstrucción
eterna de todo borrador/revisión sin contrato emitido ni audit conservado.

La actualización directa después de desembolso se rechaza; condiciones cambian
mediante autoridades existentes de tasa/workout/adenda. Tests editor-review-sod,
loan-disbursement y disbursement-operations recorren decisiones/transiciones y
rechazos; no se infiere aprobación desde el status actual. Principal original
sigue la autoridad de loans para ese contrato, no el saldo ni el préstamo origen
de un workout. Cronograma activo y cronogramas desactivados no representan la
misma obligación viva. No se reconstruyeron estados reales ni borradores.

## E. Payments & Allocations

Estados reales CONFIRMED/VOIDED; no crear REJECTED/PENDING para esta auditoría.
Errores HTTP/TX no equivalen a pagos confirmados. La guarda de registration
comprueba suma persistida de componentes y cobro. Los productores y snapshots
siguen el orden certificado; parcial/multicuota y loan-level principal
(installment_id NULL) no son asignaciones huérfanas.

REDUCE_TERM y REDUCE_PAYMENT se ejecutan en Audit14.1 + financial-integrity;
void restaura snapshot compatible, cambia estado, conserva receipt/original y
crea evidencia de reverso. No confundir un recibo anulado con evidencia borrada.
Retries y operaciones concurrentes se verifican en Financial E2E; auditoría de
intento fallido puede ser legítima, auditoría falsa de éxito no.

## F. Disbursements

Importe/moneda/fecha son los de loan_disbursements; refinanciación interna no es
un segundo desembolso externo para reportes. Replay no vuelve a desembolsar y
conserva la identidad histórica aun tras reverso. Servicios y pruebas de
operaciones/reportes verifican historia cuando el préstamo se reversa y después
se desembolsa con otra base: el evento previo no se renombra con el capital
actual. Inyección de fallo contable en Financial E2E comprueba rollback de
préstamo, calendario, salida y posting, no reparación posterior.

## G. Cash

Custodia, stock real, movimientos, sesión/arqueo/cierre y ajustes posteriores
reutilizan sus libros. CASH sin materialización no se acepta por declaración
nominal; F04-03 legacy inconsistente continúa detectado. BANK/TRANSFER no
requieren billetes. Reverso tras cierre conserva snapshot y ajuste según el
contrato existente. Reporte cash-movements compara fechas del original/reverso,
no elimina historia por mirar solo estado actual. Caja→banco, tránsito, nómina
y gastos tienen orígenes separados; no reconstruir un cash engine.

## H. Accounting

Journal POSTING produce saldos, no DRAFT ni solicitud pendiente de reverso.
Debe/haber se verifican por asiento y moneda. UNMAPPED permanece durable y puede
recuperarse sin repetir cobro; no se cuenta como journal posteado. Período cerrado
rechaza operaciones incompatibles; SoD no depende solo del rol.

La nueva reproducción real utiliza apertura50 DOP al31-12-2000 y débitos100,
200,300 al1/2/3-01-2001 contra2320. Mayor canónico y lectura completa dan150,
350,650. La API paginada financial-reporting da150,250,350 con los mismos lineId.
XLSX exportado, aun solicitado desde página3/limit1, incluye el filtro completo
y valores150/350/650. No existe desacuerdo en el dinero asentado: H15-01 afecta
la presentación de saldo acumulado en páginas posteriores.

## I. Closings & Snapshots

Primera fecha tenant/day, barrera empresarial149 y OCL-01/02/03/04 se preservan.
Suite operacional prueba primer cierre concurrente, escritor/cierre,
multisucursal/multimoneda, rollback por fallo de audit y reapertura autorizada.
H15-02 ejecuta: cierre vacío→reapertura→apertura real de jornada vacía→nuevo
cierre con acknowledgePending. dayHistory devuelve una sola fila, summary de la
nueva ronda; la reapertura anterior y sus campos se limpian. Audit conserva dos
OPERATIONAL_DAY_CLOSED y un OPERATIONAL_DAY_REOPENED, sin copia de summary.

Es conservación insuficiente para consultar toda ronda anterior, no pérdida de
asientos ni corrupción del snapshot vigente demostrada. La relación de cierre
es deliberadamente única tenant/date; definir archivo/versionado de rondas
requiere decisión humana. No reescribir ni reconstruir historia inexistente.
Períodos tienen transiciones propias; ejercicio conserva cierres/reversos
vinculados. Reabrir día operativo no reabre períodos contables automáticamente.

## J. Workouts

Origen/resultante vinculados por workflow existente, predecessor/workout y
snapshots previous/proposed; aplicación con huella/locks y SOURCE_CHANGED409.
Préstamo origen CANCELED por sustitución no significa cobro de todo el capital;
Audit14.1 prueba25% en origen y0% del nuevo contrato75000. Ledger refleja la
operación existente, no asignaciones de pago ficticias. La cancelación de una
solicitud no aplicada y el reverso comercial de un workout aplicado son
contratos distintos; este último sigue sin definición, NOT APPLICABLE como
operación ejecutable de prueba. Historia antigua ambigua sigue fallando cerrada.

## K. Temporal Consistency

created_at/postedAt son registro, operational_date/accountingDate son fecha
operativa/efectiva; disbursed_at y voided_at no sustituyen automáticamente esas
fechas. Empresa timezone, no timezone de sesión ni UTC truncado arbitrario.
Tests REP-10 cubren día local y cambio de horario; loan-number cubre año local;
la nueva prueba cubre corte31-12→01-01 y monedas separadas.

Mayor derivado de POSTING con operational_date conserva originales anteriores
al corte aunque después se marquen REVERSED: un compensador del02-02 no afecta
el corte01-02. Prueba nueva:690 antes/650 después, enero150/350/650 intacto.
Consultas reflejan hechos por fecha efectiva conocidos al leer: un asiento
registrado después con fecha retroactiva aparece en la próxima consulta del
corte anterior. Eso no es una fotografía bitemporal de lo conocido entonces.
loanSnapshot y Dashboard son actuales, no consultas históricas as-of; snapshots
reales de cobro/contrato/cierre tienen su propósito propio. No prometer time travel.

## L. Reporting Consistency

Mismo tenant, moneda, período, estado y dimensiones antes de comparar. Cartera
actual/no sustituida no se compara con bruto histórico de desembolso; mora
causada no equivale a mora exigible; cobrado bruto no equivale a capital.
Audit14.1 se preserva: Dashboard consume principalMinor/principalPaidMinor, no
importe cobrado/total de cuotas. REP-05/06 y reportes integridad prueban moneda,
reversos, fechas, counts/página y export completo. El mayor paginado tiene H15-01;
no se excluye de los resultados ni se corrige el XLSX para hacer que coincida
con una página defectuosa. No FX ni tasas actuales sobre historia.

## M. Security

RLS/FORCE RLS y claves tenant-consistentes conservados. Nueva ejecución con
runtime no propietario, NOSUPERUSER/NOBYPASSRLS, ACL canónica sin modificación;
setup administrativo se limita a crear fixtures y luego el runner destruye
cluster. TenantB no accede al accountId de A (404). Pruebas de runtime payments
cubren HTTP, scope, append-only, rollback y restore con permisos reaplicados.

Backend sigue siendo autoridad de permisos efectivos y scopes históricos; no
ampliar acceso por antigüedad. Suites audit-retention-scope, rbac-authorization,
authorization-policy, customers/collections y reporting verifican cartera,
sucursal, archivados, roles, permisos y aislamiento. No afirmar cada combinación
posible de recurso histórico×revocación×usuario deshabilitado: se ejecuta la
cobertura existente de middleware y recursos citados; no nueva matriz HTTP
exhaustiva para todos los endpoints. Read models pueden usar gestor actual como
filtro; actor histórico permanece en el evento. No reatribuir autoría por eso.

## N. Database Integrity

PK/FK compuestas tenant/id, checks, índices únicos, guardas de journal/snapshots,
RLS, locks y transacciones son mecanismos existentes. Nuevo dataset comprueba
cero líneas sin entry, cero event_id sin evento y cero compensadores sin original,
además debe=haber. No extrapolar esos ceros a producción ni a toda tabla.
Suites constraints/runtime/tenant y Financial E2E prueban rechazo cross-tenant,
idempotencia, relaciones obligatorias y fallos con rollback. No nuevo constraint,
backfill, ALTER RLS ni ajuste de datos.

Migrations publicadas intactas. Baseline151 verificado/restaurado en los runners;
migration-integrity y PostgreSQL realizan sus controles existentes. Sin schema
nuevo, no repetir todas las matrices históricas de upgrade/fresh-install. El
runner payment-runtime ya verifica restore y reaplica runtime-privileges. No se
invocó backup-restore-runtime/accounting-role-access porque crean un rol backup
BYPASSRLS: el alcance de Audit15 prohíbe usarlo. No cambiar ese contrato legítimo
ni disfrazar la omisión como PASS; restore operativo productivo queda fuera.

## O. Findings — corte original de Audit15

### H15-01 — P1 — saldo acumulado incorrecto al paginar GENERAL_LEDGER

- Clasificación: **INCONSISTENCY CONFIRMED / PROTECTED CORE FIX REQUIRED**.
- Autoridad: journal lines POSTING y mayor completo para misma cuenta/rango,
  DOP, tenantA. Saldo acumulado de cada lineId debe ser independiente de la página.
- RED: esperado150/350/650, actual150/250/350; diferencias0/-100/-300 DOP.
  Ejecución sin escritura concurrente descarta cambio entre consultas.
- Causa: `financial-reporting.service.ts:generalLedger` inicializa running con
  openingBalance y acumula únicamente page.rows. `accountEntryLines` aplica
  LIMIT/OFFSET sin aportar acumulado de filas anteriores del rango.
- Endpoint: `GET /api/accounting/financial-statements/GENERAL_LEDGER`, con
  accountId/from/to/currency/page/limit. Es distinto del mayor canónico
  `GET /api/accounting/ledger`, que acumula antes del límite.
- Impacto: saldo histórico presentado incorrectamente desde página2, API/UI;
  no asientos desbalanceados ni saldo almacenado corrupto en la reproducción.
  XLSX completo y mayor canónico correctos; tenant no fuga. No tamaño productivo
  cuantificado ni IDs/PII reales consultados.
- Propuesta mínima: calcular el running balance sobre el conjunto filtrado
  completo antes de LIMIT/OFFSET (o apertura de página equivalente) reutilizando
  journal y filtros. Mantener subtree, tenant, moneda, fechas y orden estable;
  apertura/líneas/acumulado bajo snapshot coherente. Sin migration prevista.
- Autorización requerida: **modificar exclusivamente GENERAL_LEDGER de Financial
  Reporting protegido para H15-01**, con regresiones de páginas/empty page,
  subtree/filtros, moneda, retroactividad concurrente, export y P0 completos.
- Estado en Audit15: **ABIERTO. No implementado.** Prueba propia permanecía FAIL.
- Estado actual Audit15.1: **CORREGIDO**; autorización limitada, RED → GREEN y
  recertificación en W. Se conserva la evidencia original anterior.

### H15-02 — P2 — archivo de rondas de cierre no disponible

Estado actual Audit15.2: **CORREGIDO, PASS**. Se conserva debajo la evidencia
original; autorización, migración aditiva y recertificación se registran en X.

- Clasificación: **HISTORICAL INFORMATION INSUFFICIENT / BUSINESS DEFINITION REQUIRED**.
- Evidencia ejecutada: history conserva primer summary durante REOPENED, pero
  tras closeDay devuelve último summary en la única fila; audit registra acciones
  y actores sin snapshot. Mismo tenant/date, sin cambios de asientos.
- Causa: closeDay UPSERT sobre REOPENED sustituye summary y limpia campos de
  reapertura; audit de cierre incluye fecha/pendientes/blockers, no copia anterior.
- Impacto: no se puede consultar primera ronda íntegra mediante history después
  de la segunda; demostración cambia sesión abierta0→1, no cuantifica pérdida
  monetaria. No clasificar como corrupción de saldo ni romper OCL-01.
- Propuesta: definir conservación legal/operativa de cada ronda y exposición
  histórica; solo después autorizar un cambio aditivo limitado al cierre existente.
  No inventar ni backfillear snapshots anteriores; no migration en esta auditoría.
- Estado en Audit15: limitación confirmada y **DECISIÓN PENDIENTE**, no corrección automática; resuelto posteriormente en Audit15.2/X.

### H15-03 — P2 — prueba semanal dependiente de hora y vencimientos

Estado actual Audit15.1: **CORREGIDO**, solo test/helper; evidencia original
y diagnóstico conservados abajo. Recertificación y relojes controlados en W.

- Clasificación: **INCONSISTENCY CONFIRMED en la expectativa del test**, no
  discrepancia demostrada entre autoridades monetarias.
- RED: `postgres-weekly-late-fee-flow.test.ts:561`, tanto en runner completo
  como en ejecución focal aislada: 1162 centavos reales frente a 1010 esperados.
- Causa reproducida: UTC-12 → UTC+14 avanza uno o dos días. En esta ejecución,
  09-10 → 11-10; la cuota #4, que vencía el 10-10, comienza a devengar. La
  expectativa `406 + 2 * 151 * dias` cuenta únicamente las cuotas #2/#3 y
  redondea un incremento diario constante; el motor redondea el devengo
  acumulado por cuota conforme a su contrato existente.
- Diagnóstico independiente, reutilizando `annotateLateFees`, sin base ni
  fórmula nueva: para 09/10/11-10 las cuotas #2/#3/#4 dan respectivamente
  0+406+0=406, 151+557+0=708 y 303+708+151=1162 centavos. La diferencia con
  1010 se explica por 151 de la nueva cuota vencida y 1 de redondeo acumulado.
  En la prueba real, motor, cobranza, cuota exigible, cartera y ficha ya habían
  reconciliado esos 1162 antes de fallar la expectativa constante.
- Impacto: gate completo FAIL según la hora; no se demostró cobro incorrecto,
  pérdida de dinero ni divergencia entre lectores en este caso.
- Propuesta: revisar exclusivamente la determinación temporal/expectativa del
  test en una tarea autorizada, preservando casos de uno y dos días y el
  redondeo del contrato; no alterar mora para satisfacer la expectativa.
  **NO corregido, NO skip, NO afirmación de PostgreSQL global PASS.**

## P. Invariant Classification

CONSISTENT: productores y relaciones cubiertos por suites aprobadas; snapshot
actual/compensadores y mayor completo del nuevo dataset.
EXPECTED DIFFERENCE: mora histórica/exigible, efectivo/banco, bruto/neto,
current-state/as-of, workout/pago, actor/gestor actual.
INCONSISTENCY CONFIRMED: H15-01 financiero y H15-03 en expectativa de test.
HISTORICAL INFORMATION INSUFFICIENT: H15-02, fuera de retención operacional,
borradores antiguos sin full audit/contrato; no inventar reconstrucción.
BUSINESS DEFINITION REQUIRED: retención/versionado de todas las rondas,
reverso comercial directo de workout y event-time vs record-time bitemporal si
se desea esa capacidad nueva.
PROTECTED CORE FIX REQUIRED: H15-01, autorización específica aún ausente.
NOT APPLICABLE: estados de Payment inexistentes, desembolso parcial no
implementado y cancelaciones/transiciones nuevas; no generarlas para obtener PASS.

## Q. Files Changed

| Archivo | Cambio | Razón / impacto |
| --- | --- | --- |
| backend/test/postgres-historical-data-integrity.test.ts | NUEVO:9 subcasos + raíz, escenarios reales, RED visible | ledger entre páginas, export/cortes/reverso/cierre/moneda/RLS/orphans; sin motor alternativo |
| backend/docs/HISTORICAL_DATA_INTEGRITY_AUDIT.md | NUEVO: informe canónico Audit15 | autoridades,50 escenarios, defectos y autorizaciones |
| docs/PROJECT_STATE.md | EXTENDIDO: estado y bloqueo H15-01 | no sobreescribir evidencia14.1 |
| docs/TESTING.md | EXTENDIDO: comandos/RED y límites de esta auditoría | no modificar tests P0 |

Ningún archivo financiero protegido ni prueba P0 existente cambia. Scripts
experimentales/logs en /tmp son evidencia temporal, no nuevos gates/plataformas.

## R. Regression Results

Resultados sobre el código final de esta auditoría (sin cambios financieros):

| Validación | Resultado nuevo / límites |
| --- | --- |
| Loans | PASS lifecycle/abonos/concurrencia; FAIL temporal semanal H15-03, separado abajo |
| Payments / Allocations | PASS en suites reales y runtime HTTP; suma, balance, replay, rollback |
| Disbursements / Workouts | PASS suites de operaciones/reportes/coverage y Financial E2E |
| Cash | PASS sesiones, físico, reportes, reversos y fronteras P0-2 |
| Accounting / Journal | PASS productores, posting, SoD, moneda, períodos y reversos; reader paginado no PASS |
| Reversals | PASS suites y compensador concurrente de la nueva prueba |
| Closings | PASS transiciones/concurrencia; H15-02 limita archivo de rondas anteriores |
| Reporting | **FAIL H15-01**; mayor canónico, export XLSX y resto de reporting PASS |
| Dashboard | PASS capital confirmado / casos especiales / scope; Audit14.1 intacto |
| Audit / RBAC | PASS suites backend/PG y runtime; no matriz HTTP histórica exhaustiva adicional |
| Tenant / Branch / Portfolio / RLS | PASS suites existentes; nuevo accountId extranjero 404 con runtime no propietario |
| Loan SoD / Accounting SoD | PASS suites reales, aprobador distinto y rechazo de autoaprobación |
| P0-1 | PASS casos canónicos en backend/PG, incluyendo los 19 PostgreSQL dirigidos; sin editar pruebas |
| P0-2 | PASS suite propia 18/18 y regresiones Cash/Payments; no reutilizar 149 histórico como conteo nuevo |
| P0-3 | PASS suite propia 15/15, idempotencia/libros y regresiones contables; no reutilizar 200 histórico como conteo nuevo |
| P0-4 / Financial E2E | **31/31 PASS**, contando raíz y 30 subcasos; misma ejecución completa |
| Focal Audit15 runtime no propietario | **8 PASS / 2 FAIL / 0 SKIP**; H15-01 + contenedor, un solo defecto |
| Semanal focal | **0 PASS / 1 FAIL / 0 SKIP**, H15-03 reproducido con fixture desechable |
| PostgreSQL full | **913 total: 910 PASS / 3 FAIL / 0 SKIP**, 133 archivos; H15-01 + contenedor + H15-03 |
| Backend full | **980 PASS / 0 FAIL / 192 SKIP JUSTIFICADO**; 191 raíces PG ejecutadas aparte y 1 Dart sin proyecto |
| Frontend full | **1218/1218 PASS**, ChromeHeadless |
| Typechecks | PASS backend, frontend app/spec y nuevo test en modo strict |
| Builds | PASS backend y frontend producción |
| Migration integrity | **9/9 PASS** y controles PG; schema 151 → 151, sin migration |
| Runtime privileges / restore | **10/10 PASS** de `payment-runtime-permissions.test.sh`; HTTP, denegaciones, rollback, dump y restore sintético |
| git diff --check | PASS |
| Fresh install / todas las matrices upgrade | NOT APPLICABLE a cambio sin schema/runtime; no nueva ejecución Debian/producción |
| backup-restore-runtime / accounting-role-access | NOT RUN: sus fixtures usan backup BYPASSRLS, prohibido por el alcance de esta tarea |

Los tres FAIL de PostgreSQL no son tres defectos financieros: el padre de
Audit15 falla por su único subcaso RED, y el restante es H15-03. Los skips del
backend no desaparecen al ejecutar PG aparte: se informan ambas ejecuciones.
No fallaron PDF ni workers en esta ejecución backend secuencial; se conserva
su evidencia histórica sin atribuirles el fallo semanal actual.

Comandos reales: runner `bash deployment/tests/postgres-complete.test.sh`,
backend con archivos de `test:build` y `--test-concurrency=1`, frontend
`npm test -- --watch=false --browsers=ChromeHeadless`, types app/spec/backend,
build backend/frontend production. Nuevas pruebas strict de TypeScript.
No usar resultados anteriores como ejecución final; no sumar suites solapadas.

Runtime focal nuevo se ejecutó reutilizando el launcher existente
`deployment/tests/dashboard-runtime.test.sh` en copia temporal, sustituyendo
solo su línea final por
`node --import tsx --test test/postgres-historical-data-integrity.test.ts`.
ROOT resuelto a este checkout; restaura baseline comprobado, mismos roles
separados y runtime-privileges.sql canónico. No se modifica launcher/version ni
se añade infraestructura duplicada. Para suite canónica completa no hace falta
esa copia: el runner descubre automáticamente el archivo postgres-* nuevo.

Registros temporales: `/tmp/historical-integrity-evidence/`. Fallos iniciales
propios de harness se corrigieron: XLSX representa números150, no texto150.00;
manual draft no cambia dayActivity, por lo que se abrió una jornada real tras
reapertura. No se ajustó código financiero ni se relajó RED de H15-01.

## S. Financial Core

**STATUS: PROTECTED. Financial semantics modified: NO.**
**Protected files changed: NONE.** Comparación con estado de entrada también
preserva cambios14.1 y todo database. No nuevos GRANT, BYPASSRLS, migration,
privilegios, hooks/hash gates ni regularización automática.

## T. Remaining Risks

- P0: ninguno demostrado por esta auditoría.
- P1: H15-01 abierto; no declarar integridad financiera sin esta salvedad.
- P2: H15-02, H15-03, reconstrucción limitada/retención y no bitemporalidad universal.
- P3: mejorar documentación de alcance de cada pantalla histórica sin alterar
  contratos; no se implementa UX adicional.
- Production dependencies: no lectura ni muestreo de datos productivos; no
  certificación de históricos reales, backup operativo, servicios externos ni
  validación completa de instalación/upgrade. No READY FOR PRODUCTION.
- Known test failure: H15-03 permanece FAIL y se reprodujo focalmente; sus
  autoridades coinciden. PDF/workers no fallaron en esta ejecución.

## U. Remediation Recommendations

1. Autorizar H15-01 específicamente; solución mínima en reader Financial
   Reporting, RED→GREEN con consultas completas/páginas/export y P0 intactos.
2. Decidir retención/versionado de rondas operativas (H15-02); un archivo
   aditivo debe integrarse al close/reopen existente, nunca segundo cierre engine.
3. Definir necesidades as-of/event-time/record-time y retención de términos
   antes de proponer capacidades nuevas. No considerar live snapshot un archivo.
4. Auditoría de datos reales solo con autorización futura, lectura acotada y
   evidencia sin PII; cualquier reparación real requiere autorización separada,
   backup, procedimiento revisable y validaciones. No hacerla desde este informe.

## V. Matriz prioritaria de50 escenarios

Esta matriz reutiliza pruebas existentes ejecutadas en el runner final. Una
celda no implica nuevo test ni nueva capacidad. H15-01 es RED explícito;
limitaciones de historia se distinguen de diferencias esperadas.

| Test | Escenario | Evidencia / clasificación |
| --- | --- | --- |
| 01 | Creado/aprobado | loan-editor-review-sod, loan-disbursement; IV |
| 02 | Desembolsado | disbursement-operations + Financial E2E; IV |
| 03 | Cuota completa | financial-e2e, financial-integrity; IV |
| 04 | Parcial | Financial E2E + dashboard-capital; IV |
| 05 | Multicuota | Financial E2E A/B/C; IV |
| 06 | Extra principal | financial-integrity, dashboard-capital; IV |
| 07 | REDUCE_TERM | dashboard-capital04/15; IV |
| 08 | REDUCE_PAYMENT | dashboard-capital04/15; IV |
| 09 | Anulado | payment-void/operational-reversals; IV |
| 10 | Revertido | mismo contrato VOIDED + compensador, no otro estado; IV |
| 11 | Reverso pendiente | manual-reversal-sod + nueva prueba; IV |
| 12 | Reverso autorizado | nueva prueba y operational-closings; IV |
| 13 | Dos reversos concurrentes | nueva prueba + accounting-p0; IV |
| 14 | Dos pagos concurrentes | Financial E2E Y; IV |
| 15 | Idempotencia | Financial E2E W/X; IV |
| 16 | Pago fallido/rollback | Financial E2E guarda allocations/audit failure, runtime payments; IV |
| 17 | Desembolso fallido | Financial E2E fallo posting; IV |
| 18 | Doble desembolso | disbursement-operations y P0-1; IV |
| 19 | Capital amortizado | dashboard-capital; IV |
| 20 | Saldo tras reverso | financial-integrity + Financial E2E; IV |
| 21 | Interés separado | dashboard-capital03 + Financial E2E; IV |
| 22 | Vencida parcialmente pagada | financial-core + E2E F/G; IV financiero; weekly FAIL H15-03 al avanzar fecha |
| 23 | Cancelado | workout CANCELED, reporting-integrity; IV; no nueva cancelación genérica |
| 24 | Workout resultante | dashboard-capital + accounting-coverage; IV |
| 25 | Asiento equilibrado | nueva prueba/accounting suites; IV |
| 26 | Manual pendiente | operational-closings C02; IV |
| 27 | Reverso manual ejecutado | nueva prueba + manual-reversal-sod; IV |
| 28 | Mayor paginado | H15-01; IX |
| 29 | Acumulado entre páginas | H15-01; IX |
| 30 | Cierre diario | operational-closings; IV |
| 31 | Reapertura | H15-02 + operational-closings; IV de transición, HI de archivo |
| 32 | Segunda ronda | H15-02; HI/BD de conservación |
| 33 | Operación/cierre concurrente | operational-closings C12/C14/C19; IV |
| 34 | Snapshot vs actual | E2E void tras cierre y H15-02; ED/HI |
| 35 | Fin de mes | nueva apertura31-12 y cortes enero/contables; IV |
| 36 | Año | nuevo31-12→01-01 + loan-number local; IV |
| 37 | Timezone | loan-report-timezone REP-10; IV |
| 38 | Monedas separadas | nueva prueba, report-integrity, E2E U/V; IV |
| 39 | Empresas A/B | nueva prueba, E2E Z, runtime payments; IV |
| 40 | Sucursales A/B | operational-closings y reporting/audit scope; IV |
| 41 | Carteras A/B | dashboard/audit/collections/rbac tests; IV |
| 42 | Reasignación | cartera actual en queries; autoría permanece; ED; no consulta bitemporal exhaustiva |
| 43 | Cambio permisos | rbac-authorization/authorization-policy; IV cobertura existente; no matriz histórica universal |
| 44 | Archivado | customers/collections/reporting/audit scope; IV |
| 45 | Audit Trail | audit-retention-scope + runtime payments; IV |
| 46 | Orphans | nueva query + constraints/tenant suites; IV solo datasets probados |
| 47 | Dashboard/capital | dashboard-capital runtime/suite completa; IV |
| 48 | Reporte/fuente | nuevo ledger/export, reporting/disbursement/cash suites; IV excepto H15-01 |
| 49 | Cierre conservado | original durante reopen sí, tras nueva ronda no archive; H15-02 HI/BD |
| 50 | Confirmado/componentes | Financial E2E e inyecciones rollback; IV |

## Veredictos

**HISTORICAL FINANCIAL ARCHITECTURE ASSESSED.** Autoridades, estados, relaciones
y límites entre estado vivo/historia identificados.

**LOAN & PAYMENT HISTORICAL INTEGRITY ASSESSED**, limitado a las invariantes
y escenarios ejecutados; no certifica datos productivos. El gate semanal
mantiene FAIL H15-03 por expectativa temporal, aunque sus lectores reconcilian.

**CASH & ACCOUNTING CONSISTENCY ASSESSED**, para productores, asientos,
períodos y compensadores probados. No declara correcto el saldo del reader
GENERAL_LEDGER paginado: H15-01 queda abierto.

**CLOSING & SNAPSHOT INTEGRITY ASSESSED**, para transiciones y snapshots
vigentes; archivo completo de rondas anteriores insuficiente, H15-02.

**CROSS-MODULE RECONCILIATION ASSESSED**, con defecto H15-01 documentado y
diferencias esperadas separadas; no significa que todos los readers concuerden.

**HISTORICAL SECURITY & AUDIT ASSESSED**, para aislamiento/ACL/retención y
referencias cubiertos; límites de combinaciones históricas en M.

### Veredicto general — corte original de Audit15

**HISTORICAL FINANCIAL INTEGRITY — PROTECTED CORE AUTHORIZATION REQUIRED**

H15-01 es P1 confirmado. Solo se propone la remediación mínima de Financial
Reporting; no está autorizada ni implementada. PostgreSQL full permanece FAIL.
No reparación de datos, migración, commit, push, tag, deploy ni declaración de
READY FOR PRODUCTION.


## W. AUDIT 15.1 — REMEDIATION REPORT

### A. Baseline

Corte de remediación: 2026-10-10. Producto detectado **1.3.19**;
repositorio/EXPECTED_SCHEMA_VERSION/baseline **151**. Base local **151**,
151 migraciones aplicadas, PostgreSQL **17.11**; consulta limitada a metadata
con `default_transaction_read_only=on`. Producción no consultada.
Entrada: **16 paths pendientes**, incluidos Audit14.1 y Audit15; se preservan
los cambios anteriores. Los hashes temporales usados para comparar contenido
no son baseline nuevo ni guard técnico. Financial Core permanece protegido.

Autorización humana Audit15.1: modificar exclusivamente la lectura necesaria
para H15-01 y la prueba de H15-03. No autoriza posting, saldos, cuentas,
períodos, cierres, snapshots, productores, migraciones ni reparaciones.

### B. H15-01

- Endpoint existente: `GET /api/accounting/financial-statements/GENERAL_LEDGER`.
- Antes: apertura con `accountSums`, página con `accountEntryLines`, acumulación
  en servicio solo de `page.rows`. Página siguiente perdía el arrastre del rango.
- Archivos autorizados: `financial-reporting.repository.ts` y el bloque
  `generalLedger` de `financial-reporting.service.ts`, más pruebas/docs.
- Después: opción interna `runningBalance` de `accountEntryLines`; el drill-down
  sin esa opción conserva la consulta anterior. No API/DTO nuevo.
- Universo `eligible`: tenant, cuentas/subárbol, POSTING, POSTED/REVERSED,
  moneda y dimensiones existentes; fecha efectiva hasta `to` inclusive.
- Apertura: suma del universo autorizado antes de `from`, en el mismo statement
  SQL que las filas. No añade movimientos ficticios ni usa saldo persistido.
- Acumulación: `SUM(delta) OVER (... ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)`
  sobre el rango inclusivo. `delta` mantiene débitos menos créditos; valores
  acreedores negativos y `normalBalance` conservan la convención anterior.
- Orden: fecha operativa, `entry_number` numérico y UUID de línea; el mismo
  criterio antes de la corrección. Empates de fecha/asiento se resuelven por UUID.
- `paged` aplica LIMIT/OFFSET **después** de ventanas. Materialización acotada
  en PostgreSQL evita recalcular la ventana por fila. Metadata/origen se obtiene
  solo para esa página; no transferencia del libro entero a Node ni N+1 HTTP/DB.
- Moneda: filtro canónico, sin FX. Sucursal explícita/permitida, producto,
  oficial, caja y cuenta bancaria siguen `lineConditions`, tanto en apertura
  como en acumulado. No se inventan filtros de tipo/presentación inexistentes.
- Contrato: mismos campos y formato monetario, apertura/runningBalance y
  page/limit. `COUNT OVER` se conserva: página fuera de rango devuelve total0
  como antes, sin aprovechar esta autorización para cambiar esa metadata.
- Exportación existente sin modificación; consulta completa y paginada
  coinciden por lineId. SQL de lectura ejecutado además en TX READ ONLY.

### C. H15-01 RED → GREEN y rendimiento

RED nuevo previo al cambio con runtime no propietario: 150/250/350 frente
al esperado 150/350/650 DOP, con apertura50 y débitos100/200/300. GREEN
mantiene exactamente la expectativa; no se relajó la assertion. La exportación
ya era correcta. RLS/FORCE RLS y ACL canónica permanecen.

| Criterios GL | Evidencia focal real |
| --- | --- |
| 01–03 | tres páginas limit1: 150/350/650 |
| 04/06/21 | tamaños1/2/3/100, última página incompleta; mismas filas y saldos |
| 05/07/08/24 | rango vacío, página9 vacía, apertura0/50/650; metadata existente |
| 09/10 | cuenta acreedora: -150/-350/-650; importes negativos no válidos no se inventan |
| 11/12 | varias líneas en mismo asiento/fecha, UUID estable y repetición |
| 13–15 | rango inclusivo, apertura entre meses y cambio de año |
| 16 | USD/DOP separados, USD7.25 en apertura del año siguiente |
| 17/19 | runtime NOSUPERUSER/NOBYPASSRLS no propietario; cuenta extranjera404 |
| 18 | HTTP real sin accounting.view403; sucursal restringida rechazada |
| 20 | XLSX completo150/350/650 igual a API con mismas dimensiones |
| 22/23 | TX READ ONLY y digest de journal sin cambio tras lectura |
| 25 | 50 journals reales del productor existente, 10.000 líneas balanceadas, 5.000 elegibles, offset4950/limit50 |

Plan real `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` con runtime, mismo tenant,
cuenta, fecha/moneda y snapshot: apertura anterior **0.046 ms**, página anterior
**81.006 ms**, statement corregido **112.197 ms**. Apertura anterior tenía0 filas
previas en este dataset de volumen; la apertura no nula se verifica por separado.
Son observaciones locales de una corrida, sin SLA ni extrapolación productiva.
El coste adicional observado de ~31 ms corresponde a acumular5.000 movimientos
correctamente; reduce dos lecturas financieras a un statement coherente.

Se rechazaron versiones intermedias de la nueva consulta con ~6.825 ms y
~1.870 ms por reejecución/joins previos al límite. La versión final calcula
ventanas una vez, pagina y enriquece50 filas. Assertion de plan comprueba que
WindowAgg no se reejecuta por fila. No índices, cache ni migraciones nuevas.
El máximo de memoria de ordenamiento reportado es 466 kB; no inferir memoria
RAM total de Node/PostgreSQL desde EXPLAIN. Logs/planes temporales en
`/tmp/audit15-1-evidence/ledger-plans.json`.

### D. H15-03

Prueba existente: `postgres-weekly-late-fee-flow.test.ts`. Antes depende de
reloj JS y SQL reales; cambiar UTC-12→UTC+14 puede avanzar1 o2 días. La #4
vence un día después del corte inicial. La expectation406+2×151×días omitía
la nueva cuota vencida y asumía incremento redondeado diario constante.

Reproducción nueva: a hora real actual pasa; con JS y SQL controlados en
`2026-10-10T11:00:00Z` vuelve a fallar exactamente1162≠1010 centavos. El primer
intento de controlar solo SQL reveló diferencia con lectores JS; se corrigió
el harness para controlar ambos, sin cambiar código productivo.

Autoridad permanece DAILY / ACTUAL_365: devengo sobre saldo diario histórico,
redondeado una vez por cuota, luego resta mora cobrada/condonada. No modificación
de `late-fee`, readers ni políticas. La fixture exige por cuota:

| Avance | #2 | #3 | #4 | Total centavos |
| --- | ---: | ---: | ---: | ---: |
| 1 día | 151 | 557 | 0 | 708 |
| 2 días | 303 | 708 | 151 | 1162 |

Estos valores exactos son expectativas independientes, sin tolerancia ni
consulta al motor para fabricar el esperado. `assertReconciled` sigue cotejando
motor, cobranza, cuota exigible, cartera y ficha contra ellos. Todas las otras
assertions financieras y de concurrencia anteriores se conservan.

Helper test-only `postgres-test-clock.ts`: mock Date de Node y expresiones
CURRENT_TIMESTAMP enviadas a pg.Client; no se alteran defaults, triggers,
funciones DB ni permisos. Rechaza ambiente no desechable y valida instante.
El mock se restaura al terminar el test; no reloj inyectado en producción.

| Criterios WT | Ejecución |
| --- | --- |
| 01 | 2024-02-15T18:00:00Z, semana contenida y avance1 |
| 02 | 2024-03-01T11:00:00Z, febrero bisiesto/marzo y avance2 |
| 03 | 2025-01-01T11:00:00Z, diciembre/enero y avance2 |
| 04/05 | día de vencimiento #4: cero; siguiente: devenga; frecuencia exacta7 días |
| 06 | timezone empresarial explícita UTC-12→UTC+14, reloj JS/SQL coincidente |
| 07/12 | cinco instantes fijos, incluye 2026-10-10 a11 y18 UTC; no reloj del equipo |
| 08/09 | centavos exactos, múltiples cuotas y redondeo acumulado |
| 10 | mismos lectores canónicos, parciales, condonaciones, replay y pagos reales |
| 11 | suite repetida aislada y nuevamente en runner completo |

La frecuencia semanal es intervalo7 días contractual; no se inventa semana
ISO/lunes-domingo para cambiar el significado del producto.

### E. Protected Scope

**PROTECTED WITH NARROW H15-01 EXCEPTION.** La única semántica de lectura
modificada es continuidad del acumulado del mayor paginado autorizada.
Accounting entries, stored balances y resto de Financial Core: **sin cambios**.
H15-03 modifica solo su prueba y añade helper test-only; ninguna suite P0
canónica ni assertion ajena cambia. Schema151→151; ninguna migration,
modificación de DB persistente, reparación, GRANT/BYPASSRLS o deploy.

### F. Regression Results

Ejecuciones del código funcional final, todas el 2026-10-10:

| Grupo / comando canónico | Resultado nuevo |
| --- | --- |
| H15-01 / integridad histórica, runtime no propietario | **19/19 PASS**, también en PostgreSQL completo |
| H15-03 semanal, cinco relojes + raíz | **6/6 PASS**, repetida aislada y en PostgreSQL completo |
| General Ledger / Accounting / Journal / Reporting / exports | **PASS**, suites focales y gate completo; API/XLSX concordantes |
| Reversals / Closings / Reconciliation / Cash | **PASS**; H15-02 continúa como limitación de producto, no se oculta ni modifica |
| Loans / Payments / Allocations / Capital payments | **PASS**, suite completa y regresiones financieras |
| Dashboard / Capital amortizado | **PASS**, trabajo Audit14.1 preservado |
| RBAC / tenant / branch / portfolio / RLS / SoD | **PASS** en suites reales HTTP/PG correspondientes |
| Runtime privileges, HTTP, ACL negativas y restore --no-privileges | **10/10 PASS**, `deployment/tests/payment-runtime-permissions.test.sh` |
| P0-1 | **PASS**, casos dirigidos y regresiones de préstamos en gate completo |
| P0-2 | **PASS**, suite dedicada y regresiones de Caja en gate completo |
| P0-3 | **PASS**, suite dedicada, contabilidad/SoD y regresiones en gate completo |
| P0-4 / Financial E2E | **31/31 PASS** en gate completo |
| PostgreSQL full, `deployment/tests/postgres-complete.test.sh` | **927/927 PASS, 0 FAIL, 0 SKIP**; 343.3 s |
| Backend full, Node/tsx test/*.test.ts | **980 PASS, 0 FAIL, 192 SKIP JUSTIFICADO** |
| Frontend full, ChromeHeadless | **1218/1218 PASS** |
| Types backend / frontend app / spec / tests nuevos | **PASS** |
| Builds producción backend / frontend | **PASS** |
| Migration integrity | **9/9 PASS**; archivos DB sin cambio |
| Deployment contract | **PASS**, `deployment/tests/deployment-contract.test.sh` |
| git diff --check | **PASS** |

Los 192 skips del backend no son una certificación sin omisiones: 191 raíces
PostgreSQL se ejecutan con el runner completo separado (sin skips); un test Dart
requiere proyecto Mobile no presente en este repositorio. No se ejecuta aquí
`accounting-role-access`/restore privilegiado con rol backup BYPASSRLS: el alcance
prohíbe concederlo. La evidencia runtime no propietario y restore sintético
sin privilegios sí se ejecutó; no representa restore productivo ni Debian E2E.
Evidencia temporal: `/tmp/audit15-1-evidence/`, con logs y planes; las conclusiones
persisten en este documento. No se usaron resultados de Audit15 como nuevos.

Comandos de PostgreSQL y runtime/deployment existentes; backend con entorno
sintético de test:build y --test-concurrency=1. Frontend ChromeHeadless,
app/spec types y producción. Se ejecutó PG completo después del último cambio
funcional. No sumar suites superpuestas ni usar conteos anteriores como nuevos.

### G. Remaining Findings

H15-01: **CORREGIDO, PASS**. H15-03: **CORREGIDO, PASS**.
H15-02: **ABIERTO, P2 / BUSINESS DEFINITION REQUIRED**; no se corrigen cierres
ni snapshots en Audit15.1. Sin nuevos P0/P1 demostrados fuera de estas lecturas.
Sin nuevas funcionalidades/gaps P3 implementados; ver límites históricos de Audit15.

### H. Files Changed

| Archivo | Cambio / motivo / autorización |
| --- | --- |
| src/modules/financial-reporting/financial-reporting.repository.ts | H15-01: opción de lectura/window/opening/paginación, resto de callers intacto |
| src/modules/financial-reporting/financial-reporting.service.ts | H15-01: consume acumulado SQL; elimina suma exclusiva de página |
| test/postgres-historical-data-integrity.test.ts | amplía GL01–25, no relaja expected; H15-02 sin cambio |
| test/postgres-weekly-late-fee-flow.test.ts | H15-03: cinco relojes explícitos y expected por cuota/avance |
| test/helpers/postgres-test-clock.ts | NUEVO test-only: no equivalente de reloj JS/SQL encontrado; no mecanismo productivo |
| backend/docs/HISTORICAL_DATA_INTEGRITY_AUDIT.md | informe canónico ampliado, conserva RED original y hallazgo02 |
| docs/PROJECT_STATE.md | estado presente/limitaciones/resultado nuevo |
| docs/TESTING.md | comandos y evidencia real de recertificación |
| docs/DECISIONS.md / INVARIANTS.md | contrato autorizado de continuidad, sin cambio de otras reglas |

Los paths src/test son relativos a backend. Se preserva todo otro trabajo
previo; comparación de contenido con entrada, no mecanismos de inmutabilidad.

### I. Final Verdict

- H15-01: **PASS**.
- H15-03: **PASS**.
- Financial Core: **PROTECTED WITH NARROW H15-01 EXCEPTION**.
- Historical Data Integrity Audit: **REMEDIATION IN PROGRESS**.

H15-02 permanece abierto para remediación independiente. Ninguna declaración
READY FOR PRODUCTION; ninguna modificación de bases persistentes, migración,
commit, push, tag o deploy. La única modificación financiera autorizada es
la continuidad de lectura del saldo acumulado; no cambia asientos ni productores.


## X. AUDIT15.2 — HISTORICAL CLOSING ROUNDS & IMMUTABLE SNAPSHOT PRESERVATION

### A. Baseline

Autorización directa del usuario en Audit15.2, 2026-10-10: remediar exclusivamente
H15-02 mediante persistencia de rondas, reaperturas vinculadas, lectura histórica,
auditoría y, si indispensable, una migración aditiva. No autoriza cambios en
cálculos, posting, saldos financieros, pagos, allocations ni otras reglas.

Producto detectado: **1.3.19**, HEAD `43a17b3`, sin commit nuevo. Repositorio,
EXPECTED_SCHEMA_VERSION y baseline **151 → 152**. Pruebas: schema152,
PostgreSQL17.11 desechable. Base local persistente **151**: consulta read-only
al inicio, sin migración ni escritura. Producción no consultada ni modificada.
Los20 paths pendientes de Audit14.1/15/15.1 se preservan; el test histórico y
los documentos canónicos se amplían expresamente. No cambios paralelos ajenos
nuevos detectados por comparación del contenido inicial/final.

Financial Core: **PROTECTED WITH NARROW H15-02 EXCEPTION**. H15-01/H15-03
permanecen intactos, salvo la extensión autorizada del escenario02 dentro del
mismo archivo histórico; sus readers, reloj y expectativas no cambian.

### B. H15-02 Root Cause

Antes: `operational_day_closures` tiene identidad tenant/date única. `closeDay`
actualiza la misma fila solo si está REOPENED; sustituye `summary`, actor,
fecha/notas del cierre y limpia metadata de reapertura. Esto es correcto para
la proyección operacional vigente, pero era la única persistencia del snapshot.
`GET /api/operational-day/history` leía esa misma fila; `audit_logs` conservaba
acciones/motivos, sin archivar el contenido financiero completo anterior.

RED nuevo con servicio real, runtime no propietario y PostgreSQL: cerrar,
reabrir, abrir una jornada real de Caja y cerrar otra vez. La segunda foto es
distinta; la consulta devuelve1 ronda en vez de2. **0 PASS / 2 FAIL / 0 SKIP**
(escenario + contenedor), sin modificar la expectativa. No fueron reconstruidos
cierres anteriores a partir de operaciones actuales.

### C. Approved Historical Policy

- Identidad de cierre operacional existente: tenant/date y UUID de cierre.
- Cada nueva confirmación: UUID de ronda estable y ordinal1,2,3… por cierre.
- Snapshot de ronda: JSON original, notas, actor y timestamp original exactos.
  UPDATE/DELETE/TRUNCATE ordinarios no pueden alterar/eliminar esa evidencia.
- Reapertura: registro separado e inmutable, vinculado a la ronda que reabre,
  con actor/fecha/motivo. No cambia contenido de la ronda ni genera otro cierre.
- Recierre: captura nueva ronda, mantiene las anteriores y su reapertura.
- Estado actual: sigue siendo CLOSED/REOPENED de `operational_day_closures`.
  Cuando está REOPENED ninguna ronda se presenta como actualmente vigente.
- Audit: mismas acciones OPERATIONAL_DAY_CLOSED/REOPENED y recurso existente;
  metadata añade roundId/roundNumber, sin duplicar el audit log.

La inmutabilidad es una regla del dato confirmado. No introduce inmutabilidad
del source ni guardas de hashes del Financial Core. Un administrador capaz de
alterar DDL/triggers sigue siendo una frontera privilegiada, no WORM certificado.

### D. Architecture

Reutilizados: `reconciliation.service/repository`, `dayActivity`, `companyDay`,
`withTenant`, lock149, contexto empresarial, routers/schemas, audit y pantalla
Operations. No segundo closing/reconciliation/reporting engine.

**NUEVO, indispensable**: `operational_day_closing_rounds` y
`operational_day_round_reopenings`. No existía archivo equivalente de snapshots
por ronda; audit no tiene el contenido necesario y la tabla vigente representa
un estado mutable. Separar reapertura evita modificar la ronda confirmada.

Trigger AFTER INSERT/UPDATE de la fila vigente captura la evidencia en la misma
transacción. Es SECURITY DEFINER, search_path fijo `pg_catalog,public,pg_temp`,
valida contexto tenant y trabaja con FORCE RLS; PUBLIC/runtime no tienen EXECUTE
directo. Su única vía runtime es la transición existente de la fila de cierre.
La función de inmutabilidad es SECURITY INVOKER. No se amplían privilegios en
Loans, Cash, Accounting, audit ni otros productores.

API reutilizada:

| Lectura | Contrato |
| --- | --- |
| `GET /api/operational-day` | estado operacional vigente; closure añade roundId/roundNumber/provenance |
| `GET /api/operational-day/history` | default conserva array y una fila vigente por fecha; no devuelve todas las rondas automáticamente |
| `history?rounds=true&operationalDate=YYYY-MM-DD&limit=30` | rondas de esa fecha, ordinal descendente, contenido original y metadata de reapertura |
| `history?roundId=UUID` | ronda específica del tenant autorizado; inexistente/ajena404, sin enumeración cross-tenant |
| `history?rounds=true&operationalDate=…&beforeRound=N` | siguiente página estable, ordinal estrictamente menor; fecha obligatoria para cursor |

`status` histórico describe si esa ronda fue reabierta; `operationalStatus`
es el estado vigente del día; `isCurrent` exige CLOSED y que sea la última.
Consulta empresarial conserva `reconciliation.view` y canViewAll; selector de
sucursal por sí solo no autoriza. UI muestra historia bajo demanda en la página
existente, sin agregación financiera, rediseño, exportador ni acciones nuevas.
Detalles nativos accesibles, error seguro/reintento, estados vacíos y descarte
de respuesta obsoleta. Los campos ausentes del legado son “No conservado”.
Los UUID de actores son históricos e inmutables; los nombres visibles se
resuelven del usuario actual, no se afirma archivar el nombre anterior.

### E. Migration

**Una migración aditiva indispensable**: `152_operational_closing_rounds`, con
preflight y verify propios. No edición de upgrades/preflight/verify1–151.

FK compuesto tenant/closure/date, UNIQUE tenant/closure/ordinal, UNIQUE
tenant/roundId y UNIQUE tenant/roundId de reapertura; ON DELETE/UPDATE RESTRICT.
La restricción compuesta se añade con IF NOT EXISTS del catálogo, sin DROP.
Índice tenant/date/ordinal soporta historial acotado; la unicidad de ronda sirve
para lookup de última ronda con Index Scan Backward LIMIT1. No snapshots de
otros dominios, cache financiera ni índices ajenos.

RLS/FORCE RLS y tenant_isolation con initplan en ambas tablas. Runtime recibe
SELECT, no INSERT/UPDATE/DELETE/TRUNCATE en historia; funciones sin EXECUTE
ordinario. `runtime-privileges.sql` es la autoridad canónica y reaplica estos
límites tras restore --no-privileges. El runtime no es owner, SUPERUSER ni
BYPASSRLS. Migrator conserva propiedad/DDL; backup administrativo de solo
lectura con BYPASSRLS se usa exclusivamente en clusters desechables.

Preflight valida schema previo/barrera/RLS/snapshot objeto y rechaza estructura
histórica no registrada; no corrige datos. Verify comprueba estructura, FKs,
políticas y triggers. La migración conserva exactamente la foto sobreviviente
como **LEGACY/0**: el ordinal original es desconocido, no una supuesta ROUND1.
Si la fila ya estaba REOPENED, guarda exclusivamente su metadata real existente.

Prueba **151 → 152**, dos aplicaciones: digest de las filas originales idéntico;
2 legados y1 reapertura conocida, sin duplicados; un recierre legítimo produce
CONFIRMED/1 manteniendo el legado. DOP100.25 y USD9.50 permanecen separados en
el JSON original, sin sumar ni reinterpretar. Backup/restore real conserva
identidades/contenidos y permite otra ronda después del restore con runtime.

Baseline152 construido desde toda la historia con el generador canónico,
restauración probada y comparación estructural/data. Manifiesto/fingerprints
actualizados; artefactos151 anteriores intactos. SHA-256 del nuevo artefacto:
`b8e94fdbeb2d2c2a7811f1359d46d98a78b6c75ef5575010e3fc005e15500939`.
Esto es integridad del artefacto DB existente, no un bloqueo nuevo del source.
Fresh install, empty migration, matrix y backup/restore oficial: PASS en los
entornos descritos; no certificación de Debian o restore productivo.

Recuperación: usar backup/restore oficial y verificar schema/ACL/RLS/identidades/
contenido antes de habilitar servicio. No DOWN que borre rondas. Si ya existen
rondas nuevas en152, no restaurar un backup151 como sustituto de toda la historia:
requiere decisión explícita de recuperación y preservar evidencia152. Rollback
de código solo a una versión compatible con el schema, mediante el mecanismo
existente; un binario previo no debe considerarse automáticamente compatible.
No recuperación/backfill de datos reales ejecutados.

### F. Historical Scenarios y matriz de aceptación

P=focal PG `postgres-operational-closing-rounds`; H=histórico existente;
O=operational-closings; U=upgrade151→152; B=backup/restore oficial;
M=fresh/migration matrix; F=frontend. Todas estas referencias corresponden a
pruebas reales nuevas o regresiones ejecutadas en esta tarea, no conteos heredados.

| H15-02 | Escenario / resultado | Evidencia |
| --- | --- | --- |
| 01 | Primer cierre crea identidad/ronda1 | P |
| 02 | Contenido exacto del snapshot original tras recierre | P,H |
| 03 | Reapertura conserva ronda1; metadata separada | P |
| 04 | Segundo cierre crea UUID/ordinal distinto | P,H |
| 05 | Primera foto conserva valores originales | P,H,U |
| 06 | Segunda foto refleja nueva jornada real | P,H |
| 07 | Consulta roundId de ronda1 | P |
| 08 | Consulta roundId de ronda2 | P |
| 09 | Vigente referencia última ronda CLOSED | P |
| 10 | REOPENED deja isCurrent=false en todas | P,F |
| 11 | Tercera ronda legítima | P |
| 12 | Snapshots previos intactos, UPDATE rechazado | P |
| 13 | DELETE/TRUNCATE runtime denegados; guardas owner y FK | P |
| 14 | Retry mantiene409 canónico y no duplica | P |
| 15 | Dos cierres, un confirmado/un409 | P |
| 16 | Cierre/reapertura serializables; dos reaperturas solo una | P |
| 17 | Writer antes/después del closer conserva barrera149 | O C12/C19, sin cambiar sus pruebas |
| 18 | Fallos reales de audit, tabla de rondas y reapertura revierten toda TX | P |
| 19 | Fotos separadas no son cobros repetidos | P,H; lecturas/reportes actuales no consumen historia |
| 20 | DOP/USD originales separados, JSON idéntico | U,F + O C13 de autoridad monetaria |
| 21 | Dos tenants, RLS/IDs/FK sin cruces | P |
| 22 | Sin permiso rechazado | P HTTP/servicio |
| 23 | Usuario autorizado empresarial consulta | P |
| 24 | Sucursal seleccionada sin canViewAll403 | P |
| 25 | Runtime no propietario NOSUPERUSER/NOBYPASSRLS | P,U + accounting-role-access |
| 26 | RLS y FORCE RLS ambas tablas | P,U,M |
| 27 | FK tenant/closure/date y tenant/round | P,U |
| 28 | Lectura no altera digest histórico | P |
| 29 | API default compatible, opt-in/cursor; HTTP real | P,F |
| 30 | Snapshot sobreviviente previo exacto, LEGACY/0 | U |
| 31 | Instalación limpia y ciclo primero/reapertura/segundo sobre schema final | M,P |
| 32 | Upgrade desde inmediato151, dos aplicaciones | U |
| 33 | Backup/restore sintético real y round posterior | U,B |
| 34 | Todas las acciones contienen referencia de ronda, misma TX | P |
| 35 | Fechas mes/año conservadas; timezone empresarial/barrera existente | P + O; no inferir fecha desde timestamp UTC |
| 36 | Default una fila/fecha, sin duplicar totales de reportes | P,H + reporting/closings en gate completo |
| 37 | No fabricar rondas perdidas; solo superviviente | U |
| 38 | Revocación bloquea siguiente consulta HTTP/servicio | P |

No existe exportación dedicada de rondas históricas: **NOT APPLICABLE**;
no se creó para satisfacer la matriz. Las exportaciones financieras existentes
se regresaron; no se cambian ni suman nuevas rondas. No hay idempotencyKey nueva:
se conserva rechazo explícito de repetición, sin afirmar que retorna éxito repetido.

### G. Concurrency

Shared/exclusive `operational_day_lock_149` y row lock existentes se mantienen.
La captura AFTER ocurre en la misma TX del cambio vigente; el ordinal se
asigna bajo esa serialización. UNIQUE protege duplicidad; reapertura tiene
UNIQUE tenant/round. Primeros cierres concurrentes1 éxito/1 conflicto;
reapertura/recierre tienen resultado serializable según el orden adquirido;
dos reaperturas1 éxito/1 conflicto. Ninguna ronda extra por retry.

No modificación de producers/writer guards149. Regresión OCL-02 comprueba
writer concurrente con cierre; se vuelve a ejecutar con schema152. Inyección
real de excepción PostgreSQL en audit o en cada nueva tabla revierte fila
vigente, ronda/reapertura y evento exitoso; no mock del componente de persistencia.

### H. Financial Integrity

Snapshots se copian del `dayActivity` existente; no hay recalculo histórico.
Moneda, precisión, importes y fecha operativa no cambian. Caja, Accounting,
reconciliación, saldos y guards siguen sus autoridades; una ronda es evidencia
de corte, no una operación monetaria. Reportes actuales consultan la proyección
vigente y conservan una fila por día. Historial requiere opt-in y muestra cada
foto individual; no agregado automático. No se generaron asientos, pagos,
ajustes ni saldos para “cuadrar” snapshots. H15-01 y capital amortizado intactos.

### I. Security

Tenant efectivo procede de auth/withTenant, no del query. Consulta filtra tenant
antes del resultado y FORCE RLS lo refuerza. IDs ajenos404, FK cruzados fallan,
SELECT en otro tenant no revela contenido. Company-wide requiere permiso propio
más canViewAll; cartera no redefine una identidad empresarial de cierre.
Roles CUSTOM, revocación y permiso read-only no conceden close/reopen.
Trigger capture requiere contexto tenant, search_path fijo y no EXECUTE directo;
solo escritura acotada de evidencia vinculada al cierre. ACL reaplicada tras
restore; audit conserva append-only y privilegios147. No nuevos roles/permisos
productivos, GRANT ALL, SUPERUSER o BYPASSRLS runtime.

### J. RED → GREEN

RED: una foto tras dos confirmaciones, anterior inaccesible. GREEN: dos UUID
consultables, ambas fotos exactas, y una tercera después de reapertura; estado
vigente coherente. Nueva focal runtime **20/20 PASS, 0 FAIL, 0 SKIP**;
histórico/H15-01 runtime **19/19 PASS**. UI **6/6 PASS** dentro de la suite.
Pruebas negativas, HTTP, concurrencia, rollback real y persistencia inmutable
se detallan en matrizF. No se eliminaron casos ni se relajan assertions P0.

Migration integrity reconocía exclusivamente DROP previo, rechazando guardas
aditivas de catálogo válidas. Se amplió solo el test estático, con negativos
para tabla/nombre/variable distintos, bloque interrumpido y comentarios falsos.
GREEN **11/11 PASS** y migración real aplicada dos veces. No se añadió DROP
ni se modificó una migración preparada para obtener PASS.

### K. Regression Results

Ejecuciones del código funcional final, 2026-10-10; PostgreSQL completo después
del último cambio funcional. Los grupos superpuestos no se suman como tests
independientes. Evidencia temporal en `/tmp/audit15-2-evidence/`; conclusiones,
comandos y límites quedan en este documento y TESTING.

| Grupo | Resultado real de esta tarea |
| --- | --- |
| H15-01 / histórico | **19/19 PASS** con runtime no propietario; también gate completo |
| H15-02 | **20/20 PASS**, runtime separado/HTTP y PG completo |
| H15-03 | **6/6 PASS**, cinco relojes; archivos y expectativas anteriores intactos |
| Dashboard + capital amortizado + H15-01/H15-02, runner runtime canónico | **82/82 PASS**, no propietario/NOSUPERUSER/NOBYPASSRLS,0 SKIP |
| Operational Closings / Reopening / Reconciliation | **PASS**, suite20/20 y nuevos casos de rondas |
| Cash / Accounting / Journal / General Ledger / Financial Reporting | **PASS**, regresiones completas; H15-01 mantiene continuidad paginada |
| Loans / Payments / Allocations / Capital Payments / Disbursements / Workouts | **PASS**, autoridades/productores no editados |
| Dashboard / Capital amortizado | **PASS**, backend/PG/UI; trabajo previo preservado |
| RBAC / Audit Trail / Tenant / Branch / Portfolio / RLS | **PASS**, HTTP/PG real, negativos y scopes empresariales |
| Runtime / Loan SoD / Accounting SoD | **PASS**, suites completas, ACL negativas y roles separados |
| P0-1 / P0-2 / P0-3 | **PASS**, suites originales y regresiones en ambos gates, sin modificar sus tests |
| P0-4 / Financial E2E | **31/31 PASS** en PG completo |
| PostgreSQL completo | **947/947 PASS,0 FAIL,0 SKIP**,342.1 s; también corrida previa947/947 |
| Backend completo | **982 PASS,0 FAIL,193 SKIP JUSTIFICADO**,1175 tests,38.1 s |
| Frontend completo ChromeHeadless | **1224/1224 PASS**, incluye6 casos nuevos |
| Typechecks backend/frontend app/spec y pruebas nuevas | **PASS** |
| Builds producción backend/frontend | **PASS**, build final frontend sin warnings nuevos |
| Migration integrity | **11/11 PASS**; SQL publicado1–151 intacto |
| Fresh install / base vacía | **PASS**, baseline152 y segunda ejecución idempotente |
| Upgrade151→152 / reaplicación | **PASS**, snapshot original sin modificación |
| Backup/restore sintético oficial | **PASS**, herramientas reales/ACL/datos/identidad; no restore productivo |
| Accounting role access | **PASS**, runtime no owner/DDL/TRUNCATE/bypass, RLS dos tenants |
| Runtime payment permissions / restore sin privilegios | **10/10 PASS**, no permisos adicionales de períodos/audit |
| Migration matrix | **PASS**, fresh/v55/v56/v81/v91/v92, equivalencia, linaje, checksums y rollback SQL |
| Deployment contract | **PASS** |
| Shell de scripts modificados/nuevos | **PASS** |
| git diff --check | **PASS** |

Los193 skips backend son192 raíces PostgreSQL ejecutadas aparte sin skips y1
comprobación Dart porque el proyecto Mobile no existe en este checkout. No se
excluyeron casos financieros. El primer backend produjo1 FAIL del verificador
estático descrito en J; tras corrección, se reejecutó completo con0 FAIL. Ningún
fallo PDF u otro fallo global pendiente se observa en estas ejecuciones finales.
No inferir de ello hardware, Debian E2E, bancos o production smoke.

Comandos canónicos: ver TESTING sección Audit15.2. El runner runtime existente
se extiende aditivamente para los dos archivos históricos, conserva Dashboard
y evita que futuras comprobaciones dependan de copias temporales del launcher.
No nuevo motor, plataforma CI ni guarda de hashes del source.

Rendimiento local real con runtime separado:120 confirmaciones y119 reaperturas
legítimas, **361.7 ms** de generación; estado actual + página30 + EXPLAIN en
**3.14 ms**. Lookup de última ronda usa Index Scan Backward de UNIQUE
`operational_round_identity_152`, devuelve1 fila/1 loop,0.009 ms execution y
2 shared hits; no lectura completa en Node ni N+1. La corrida focal anterior
midió405.1/3.14 ms; variación normal local, no comparación productiva ni SLA.
Historia retiene más datos por diseño; la lectura vigente mantiene LIMIT1
indexado y las páginas históricas limitadas. No datos reales en benchmark.

### L. Files Changed

Todos los paths siguientes son relativos al repositorio; no representan el
diff previo de Audit14.1/15.1.

| Archivo | Cambio / razón / impacto y pruebas |
| --- | --- |
| backend/src/modules/reconciliation/reconciliation.repository.ts | MEJORADO: referencia de ronda actual, opt-in histórico/cursor y lectura acotada; UPSERT y cálculos originales conservados; P/H |
| backend/src/modules/reconciliation/reconciliation.service.ts | MEJORADO: roundId/ordinal en mismo audit y404 sin enumeración; companyDay intacto; P/O |
| backend/src/modules/reconciliation/reconciliation.schemas.ts | EXTENDIDO: query opcional, UUID/fecha/cursor validados; contrato default intacto; P HTTP |
| database/algocredito_upgrade_152_operational_closing_rounds.sql | NUEVO indispensable: archivo histórico/reapertura, atomicidad, inmutabilidad y backfill del superviviente; U/M/B/P |
| database/algocredito_preflight_152_operational_closing_rounds.sql | NUEVO: revisión previa sin reparación; U/M |
| database/algocredito_verify_152_operational_closing_rounds.sql | NUEVO: integridad/RLS/FK/guards; U/M/B |
| database/algocredito_baseline.json / algocredito_baseline_fingerprints.json | MEJORADO: nueva versión canónica152, entradas anteriores intactas; generador/matrix |
| database/algocredito_baseline_v152.backup + .sha256/.version | NUEVO: artefacto DB canónico probado;151 intacto; backup binario ignorado por git, regenerable por flujo existente |
| backend/src/core/config/environment.ts | MEJORADO: default EXPECTED_SCHEMA_VERSION152; ninguna configuración financiera cambiada |
| deployment/scripts/lib/runtime-privileges.sql | EXTENDIDO: runtime SELECT-only para historia y funciones sin EXECUTE ordinario; restauración conserva mínimo privilegio; U/B/P |
| backend/test/postgres-operational-closing-rounds.test.ts | NUEVO: no suite equivalente de rondas; reutiliza servicios reales/fixtures/runtime;20 casos contando raíz |
| backend/test/postgres-historical-data-integrity.test.ts | EXTENDIDO: solo H15-02 verifica coexistencia, conserva default y original; otros GL/financieros intactos |
| backend/test/migration-integrity.test.ts | MEJORADO test-only: reconoce IF NOT EXISTS de catálogo, mismos nombres/tablas y negativos;11 PASS |
| deployment/tests/upgrade-151-152.test.sh | NUEVO: upgrade inmediato, legado exacto/reaplicación/ACL/backup/restore y nueva ronda después; sin DB persistente |
| deployment/tests/dashboard-runtime.test.sh | EXTENDIDO: mismo launcher/roles/ACL, añade las dos suites históricas preservando las de Dashboard;82/82 PASS |
| deployment/tests/backup-restore-runtime.test.sh | EXTENDIDO: fixture sintética incluye rondas/reapertura cuando existen; ejecuta backup/restore oficiales y sus comparaciones |
| frontend/src/app/features/operations/models/operations.models.ts | EXTENDIDO: DTO histórico, legado puede carecer de campos; sin zeros ficticios |
| frontend/src/app/features/operations/data-access/operations-api.service.ts | EXTENDIDO: misma ruta history, query opt-in/ordinal,30 filas |
| frontend/src/app/features/operations/pages/operations.page.ts / .html | EXTENDIDO: consulta mínima on-demand, details/metadata/monedas originales, estados seguros y respuesta obsoleta descartada; F |
| frontend/src/app/features/operations/pages/operations-closing-rounds.spec.ts | NUEVO:6 casos UI, sin simular integridad DB |
| backend/docs/HISTORICAL_DATA_INTEGRITY_AUDIT.md | EXTENDIDO: informeX, RED/GREEN/38 criterios; A–W conservan cortes anteriores |
| docs/PROJECT_STATE.md / ARCHITECTURE.md / DECISIONS.md / INVARIANTS.md / TESTING.md | EXTENDIDO: dueños canónicos de estado, API, política, invariantes y validación |
| docs/FINANCIAL_CORE_SCOPE.json / FINANCIAL_CORE_PROTECTED_BASELINE.md | EXTENDIDO documental: nuevos paths históricos y autorización/recertificación; sin hashes/bloqueos del source |
| database/README.md | EXTENDIDO: upgrade152, legado, ACL y recuperación compatible |

### M. Financial Core

**PROTECTED WITH NARROW H15-02 EXCEPTION.** Authorized protected changes:
persistencia histórica de cierres/reapertura y lecturas/trazabilidad descritas.
Unauthorized protected changes: **NONE**.

Financial formulas modified: **NO**. Accounting entries modified: **NO**.
Stored financial balances modified: **NO**. Payments modified: **NO**.
Allocations modified: **NO**. Closing snapshot persistence modified:
**YES — LIMITED TO H15-02**. SQL financiero previo y suites P0 no modificados.
La comparación del contenido de entrada verifica preservación de H15-01,
H15-03 y trabajo paralelo. No bases persistentes/commit/push/tag/deploy.

### N. Remaining Risks y veredicto

P0/P1 nuevos demostrados: **0** en el alcance probado. P2/P3 ajenos no se
corrigen; límites históricos previos y decisiones de negocio permanecen en
las auditorías específicas, no se convierten en fallos de esta remediación.

- Rondas nuevas: todas conservadas. Snapshot previo sobreviviente: migrado
  exactamente como LEGACY/0. Reapertura previa: solo metadata conocida.
- Rondas ya sobrescritas antes de152: **HISTORICAL INFORMATION INSUFFICIENT**.
  No reconstrucción artificial. Backups/exports/audit/recibos externos podrían
  aportar evidencia futura; no se inspeccionaron ni recuperaron datos reales.
- Restore sintético/instalación y upgrade DB no certifican producción, bancos,
  Debian E2E ni snapshot legacy productivo. Migración no aplicada a base local151.
- Memoria/crecimiento: historia durable aumenta almacenamiento por confirmación;
  páginas acotadas e índices evitan cargarla para resolver cierre vigente.
  No SLA ni extrapolación desde el benchmark local.
- Ningún fallo global se oculta; resultados y skips se especifican en K.

- H15-02: **PASS — H15-02 — RESOLVED**.
- H15-01: **PASS**; H15-03: **PASS**.
- **HISTORICAL DATA INTEGRITY & FINANCIAL CONSISTENCY — REMEDIATIONS COMPLETED**.
- Financial Core: **PROTECTED WITH NARROW H15-02 EXCEPTION**, recertificado en
  el alcance probado; ninguna fórmula/productor ajeno modificado.

Permite proponer el cierre técnico de Audit15; no READY FOR PRODUCTION.
Sin commit, push, tag, deploy, escritura en bases persistentes ni recuperación
artificial de datos históricos.

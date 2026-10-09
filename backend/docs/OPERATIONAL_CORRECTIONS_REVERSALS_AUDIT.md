# Correcciones y reversos operativos — auditoría

Fecha: 2026-10-08. Producto 1.3.16, schema 147, sin migración. Auditoría
existing-first de cómo se cancela, corrige, anula, revierte y compensa cada
operación. **Financial Core: PROTECTED; semántica financiera modificada: NO.**
Se corrigió un defecto de trazabilidad (moneda en auditoría y bitácora); el
resto son mecanismos que funcionan, gaps conocidos o decisiones de negocio.

## A. Baseline

- Working tree con cambios de tareas previas y de la tarea visual paralela
  (PDF); no se tocaron sus hunks.
- Autoridades: servicios backend por dominio, PostgreSQL (RLS, UNIQUE, locks,
  guardas de período y de retención), `audit()` en la misma transacción,
  `reverseAccountingEvent` para compensación contable,
  `restoreFinancialSnapshot` para el reverso de cobros, `financial_reversals`
  para el snapshot del reverso, `cash_post_closure_adjustments` para Caja
  cerrada. Catálogo de transiciones: `core/workflow/state-machine.ts`.
- Fallos conocidos al iniciar: 3 PDF paralelos (backend), mora semanal
  dependiente de la hora UTC, EXPLAIN de RLS intermitente.

## B. Definiciones usadas

Cancelación (operación no completada), anulación (VOID de un registro),
reverso (de algo ejecutado), compensación (efecto nuevo que neutraliza),
corrección (dato editable mientras el contrato lo permite), ajuste (hecho
formal), reapertura (autorizada). No se inventó ninguna operación.

## C. Matriz de operaciones

| Dominio | Operación | Estado original | Acción permitida | Autorización | Efecto financiero | Auditoría | Estado | Riesgo |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Loans | Edición (`PATCH /loans/:id`) | DRAFT…READY_FOR_DISBURSEMENT | Corrección; cambio sensible vuelve a PENDING_APPROVAL y reemplaza contratos | `loans.edit` + cartera | Ninguno (sin desembolso) | `LOAN_UPDATED` con antes/después y `sensitiveChanged` | EXISTE Y FUNCIONA | Quien cambió condiciones materiales ya no las aprueba (SOD-01) |
| Loans | Edición tras desembolso | DISBURSED+ | 409 LOCKED; usar workout/adenda | — | Ninguno | Sin evento | EXISTE Y FUNCIONA | — |
| Loans | Cancelar solicitud | DRAFT/PENDING_APPROVAL | Declarada en catálogo, sin endpoint | `loans.edit` (catálogo) | — | — | NO EXISTE | Gap conocido, BLOCKED BY PROTECTED FINANCIAL CORE |
| Loans | Rechazo | PENDING_APPROVAL | REJECTED (terminal) | `loans.approve`, SoD | Ninguno | Decisión + auditoría | EXISTE Y FUNCIONA | — |
| Loans | Cambio de tasa | Vivo | Nuevo cálculo con historia | `loans.interest-rate.change` | Recalcula cuotas futuras | Sí | EXISTE Y FUNCIONA (sin reverso) | Sin deshacer (decisión) |
| Disbursements | Reverso | CONFIRMED | REVERSED + movimiento propio + asiento compensatorio | `financial.disbursements.reverse` + reautenticación | Compensación | `LOAN_DISBURSEMENT_REVERSED` | EXISTE Y FUNCIONA | — |
| Payments | Anulación ordinaria | CONFIRMED (último) | VOIDED; snapshot restaurado; compensación contable/Caja | `payments.void` + cartera + RLS | Compensación | `PAYMENT_VOIDED` (+moneda) | EXISTE Y FUNCIONA | — |
| Payments | Anulación de abono a capital | CONFIRMED | VOIDED; cronograma y totales previos | Igual | Compensación | Igual | EXISTE Y FUNCIONA (REDUCE_TERM y REDUCE_PAYMENT) | — |
| Payments | Anulación con pago posterior / operación posterior | — | 409 `PAYMENT_HAS_LATER_DEPENDENCIES` | — | Ninguno | Sin evento | EXISTE Y FUNCIONA | — |
| Collections | Gestión, promesa, acuerdo | — | Solo alta | `collections.create` | Ninguno | Sí | EXISTE PARCIALMENTE | Editar/cancelar/cumplir: catálogo sin endpoint (decisión) |
| Collections | Condonación de mora | Mora pendiente | Alta con tope y clave; misma clave para otra operación 409 `IDEMPOTENCY_CONFLICT` | `collections.late-fee.waive` + cartera | Reduce mora reconocida | `LOAN_LATE_FEE_WAIVED` (+moneda) | EXISTE Y FUNCIONA (sin reverso) | Revertir condonación (decisión) |
| Workouts | Revisión / aplicación | Solicitud | Aprobar/rechazar; aplicar crea sucesor numerado | `workouts.approve`/`apply`, SoD | Sustituye préstamo | Sí | EXISTE Y FUNCIONA | Revertir reestructuración (decisión) |
| Cash | Reverso de movimiento manual | POSTED, jornada abierta | REVERSED con billetes originales | `cash.movements.reverse` + operador | Compensación | `CASH_MOVEMENT_REVERSED` | EXISTE Y FUNCIONA | — |
| Cash | Movimiento con origen (cobro/desembolso) | — | 409: se revierte por su operación | — | Ninguno | — | EXISTE Y FUNCIONA | — |
| Cash | Anulación con jornada cerrada | CLOSED | Ajuste `cash_post_closure_adjustments` | Igual que anulación | Ajuste compensatorio | Sí | EXISTE Y FUNCIONA | — |
| Cash | Traslados, entregas, arqueos, excepciones de límite | Varios | Cancelar/reversar/decidir | Permisos propios; cancelar excepción solo solicitante u OWNER | Según operación | Sí | EXISTE Y FUNCIONA | — |
| Cash | Jornada rechazada | REJECTED | REOPENED para corregir | `cash.sessions.reopen` | Ninguno | Sí | EXISTE Y FUNCIONA | — |
| Accounting | Asiento manual borrador | DRAFT | Cancelar | `accounting.journal.create` | Ninguno | Sí | EXISTE Y FUNCIONA | — |
| Accounting | Asiento asentado | POSTED | Solicitud de reverso; otra persona la aprueba (reverso enlazado, fecha ≥ original) o la rechaza | `accounting.journal.post` (pedir y decidir), por identidad | Asiento compensatorio al aprobar | `ACCOUNTING_MANUAL_REVERSAL_*` | EXISTE Y FUNCIONA (SOD-02, 148) | — |
| Accounting | Período / ejercicio | CLOSED | Reapertura con permiso propio y motivo; reverso de cierre anual | `accounting.period.reopen`, `accounting.year_close` | — | Sí | EXISTE Y FUNCIONA | — |
| Accounting | Castigo | Solicitud | Aprobar/rechazar (dos personas) | `accounting.charge_off.*` | Castigo | Sí | EXISTE Y FUNCIONA | — |
| Customers | Revisión, reapertura, archivo, anonimización | Varios | Según ciclo de vida | Permisos propios + scope | Ninguno | Sí; supresión de auditoría solo con lápida (147) | EXISTE Y FUNCIONA | — |
| Guarantees | Archivo de garante/garantía/documento | Vínculo | Archivo lógico | `guarantees.archive` + scope | Ninguno | Sí | EXISTE Y FUNCIONA | Liberación legal (decisión) |
| Administración | Roles, miembros, sucursales, cartera | — | Cambios con antes/después | Permisos propios | Ninguno | `ROLE_UPDATED`, `ROLE_DELETED`, `MEMBER_UPDATED` | EXISTE Y FUNCIONA | — |
| Operación | Fecha operativa | CLOSED | Reapertura con motivo | `operational-day.reopen` | — | Sí | EXISTE Y FUNCIONA | — |

## D. Hallazgos

| ID | Dominio | Severidad | Reproducción | Causa raíz | Corrección | Core |
| --- | --- | --- | --- | --- | --- | --- |
| REV-01 | Audit Trail | P2 | Un evento de un préstamo/cobro en USD de una empresa DOP se leía «RD$ …» en la bitácora; `PAYMENT_VOIDED` y `LOAN_LATE_FEE_WAIVED` guardaban importes sin moneda | La bitácora formateaba con la moneda de la empresa; esas dos auditorías no registraban la del hecho | Bitácora usa `metadata.currency` del evento (los antiguos sin moneda conservan la de la empresa); ambas auditorías añaden `currency` | Solo metadata de auditoría y presentación; sin cambio de reparto, saldos, Caja ni Contabilidad |

RED: spec de bitácora (no compilaba sin la moneda por evento) y 2 subcasos PG
(moneda ausente). GREEN: bitácora 16/16, PG 6/6. No se reescriben eventos
históricos.

Ningún P0/P1 técnico demostrado. Probado sin defecto: anular fuera de
empresa, sucursal o cartera (404 sin efectos ni auditoría), sin motivo (400),
dos anulaciones seguidas y simultáneas (una sola: un `financial_reversals`, un
reverso contable, una auditoría; recibo conservado), anular abono a capital
REDUCE_TERM (cronograma y totales exactos), condonación por encima de lo
debido (422), fuera de cartera (404) y dos simultáneas del total (una pasa),
y editar un préstamo desembolsado (409 sin auditoría).

## E. Decisiones de negocio pendientes

- Cancelar solicitudes de préstamo y DEFAULTED/rehabilitación: transiciones
  declaradas sin operación (BLOCKED BY PROTECTED FINANCIAL CORE, ya
  registrado en el ciclo de vida).
- Préstamo desembolsado: no se cancela; el camino es el reverso del
  desembolso (sin cobros) o un workout. Cualquier otra vía es decisión.
- Revertir un workout, una condonación o un cambio de tasa: no existe.
- Promesas y acuerdos: editar, cancelar, cumplir o incumplir no existen como
  operación; el catálogo los declara.
- Reverso de asiento manual por una sola persona y reaprobación por quien
  editó condiciones: resueltos (G y H).
- Devoluciones (refund) al cliente: no existen.
- Liberación jurídica de garantías: sin política.

## F. Límites

Las demás cifras de Caja, Contabilidad, desembolsos, cobros, reportes y
auditoría proceden de las suites existentes (P0-1..P0-4, DIS, REP, AUD) que
se reejecutaron en el runner completo; no se duplicaron. Sin E2E de navegador
ni producción. Resultados en [TESTING](../../docs/TESTING.md#correcciones-y-reversos-operativos-2026-10-08).

## G. Endurecimiento de controles (2026-10-08)

Autorización limitada del usuario: controles de autorización y segregación
alrededor de la reaprobación de préstamos y del reverso de asientos manuales,
sin cambiar cálculos, importes, asientos, saldos ni compensaciones.

### SOD-01 — Reaprobación tras cambios materiales (LOAN APPROVAL SOD HARDENED)

- Antes: solo el creador (no propietario) quedaba fuera de la revisión
  (`LOAN_SELF_REVIEW_FORBIDDEN`); quien editaba condiciones materiales podía
  aprobarlas. Las aprobaciones ya se cuentan por `terms_revision`, así que una
  antigua nunca valía para condiciones nuevas.
- Cambios materiales: la clasificación existente de la edición (producto,
  cliente, capital, tasa, cuotas, frecuencia, primera fecha, propósito,
  garantías, cargos). `LOAN_UPDATED` ahora registra `sensitiveChanged`.
- Regla: `APPROVE` devuelve 403 `LOAN_EDITOR_REVIEW_FORBIDDEN`, sin decisión
  ni cambio, a quien hizo un cambio material con revisión resultante posterior
  a la última aprobación completa (`LOAN_APPROVAL_RECORDED.completed`). Cubre
  varios editores del ciclo; quien editó un ciclo ya aprobado por otra persona
  puede aprobar el siguiente; una edición sin cambio material no impide;
  rechazar sigue permitido. Ediciones anteriores a la marca cuentan como
  materiales (falla cerrado).
- Evidencia de actores: `audit_logs` (misma transacción, solo añadir). La
  lectura es de toda la empresa (`companyWideRead`) para que un traslado de
  sucursal no oculte la edición. Límite de este corte: la retención de 24
  meses de la bitácora; resuelto en H con `loan_term_edits`.
- El propietario conserva su excepción explícita (la misma de la regla del
  creador) y se prueba por separado. La bandeja de aprobaciones sigue
  marcando solo `ownRequest` del creador; el backend decide.
- RED: el editor aprobaba (7 de 8 subcasos). GREEN 8/8.

### NUM-01 — Serie de números de préstamo por sucursal (P1, corregido)

Encontrado al probar SOD-01: el siguiente número se calculaba bajo el alcance
de sucursal de quien creaba, así que un préstamo de otra sucursal con el
último número quedaba invisible y la siguiente alta repetía número y fallaba
con `duplicate key` (500). La lectura de la serie pasa a ser de toda la
empresa (`companyWideRead`); candado y UNIQUE sin cambios. RED: alta tras
trasladar el último préstamo; GREEN 14/14 en la prueba de numeración.

### SOD-02 — Doble control del reverso de asiento manual (DESIGN / AUTHORIZATION REQUIRED)

Implementado después con autorización (sección H). En este corte: no implementado. `accounting_manual_entries` solo admite DRAFT, POSTED y
CANCELED (CHECK `accounting_manual_entry_shape_139`); no existe estado,
tabla ni flujo genérico de solicitudes donde registrar «reverso solicitado».
El reverso actual (`reverseManualEntry` → `reverseAccountingEvent`) se
conserva intacto. Diseño mínimo propuesto para autorizar:

- Migración nueva (148) aditiva: `accounting_manual_reversal_requests`
  (tenant_id, manual_entry_id, requested_by, reason, accounting_date,
  status PENDING/APPROVED/REJECTED/CANCELED, decided_by, decided_at,
  reversal_entry_id), RLS/FORCE, UNIQUE de una solicitud PENDING por asiento
  y CHECK `decided_by <> requested_by`.
- Rutas: solicitar (`accounting.journal.post` o permiso nuevo de solicitud) y
  decidir (`accounting.journal.post`); al aprobar, en la misma transacción y
  bajo lock de la solicitud, se invoca el `reverseAccountingEvent` existente.
  Sin asiento propio ni reverso paralelo.
- Pruebas: autoaprobación denegada aun con roles combinados, aprobación
  simultánea (un reverso, un asiento, una auditoría), período cerrado sin
  reapertura implícita, auditoría de solicitante y aprobador.
- Pendiente: decidir si los reversos del sistema (no manuales) quedan fuera y
  si el propietario tiene excepción.

### WAIVER-01 — Idempotencia de condonación (WAIVER IDEMPOTENCY ERROR CORRECTED)

La misma clave con otra cuota, otro importe u otro préstamo respondía 409
«ya se registró». Ahora: misma operación 409 `REPLAYED` (sin cambios); otra
operación 409 `IDEMPOTENCY_CONFLICT` con «Esta solicitud utiliza una
referencia de operación que ya fue empleada para otro registro.», sin datos
del registro original; también al llegar a la vez. Constraint, importes y
efectos sin cambios. RED en la prueba de reversos; GREEN 7/7.

## H. Remediación final de segregación (2026-10-08, schema 148)

Autorización específica del usuario: workflow de solicitud/aprobación/rechazo
de reversos de asientos manuales, persistencia mínima de evidencia de SoD de
préstamos, contratos de lectura y UX, migración aditiva y pruebas. Sin
cambios de cálculos, importes, asientos, saldos ni de `reverseAccountingEvent`.

### SOD-02 — Reverso de asiento manual con dos personas (ACCOUNTING MANUAL REVERSAL SOD HARDENED)

- Persistencia (148): `accounting_manual_reversal_requests` (empresa, asiento,
  sucursal heredada del asiento, solicitante, motivo, fecha contable pedida,
  PENDING/APPROVED/REJECTED, quien decide, cuándo, motivo de la decisión y
  asiento de reverso). FK compuestas por empresa, RLS forzada por empresa y
  sucursal, CHECK de dos personas (`decided_by <> requested_by`), CHECK de
  forma por estado, índice único de una solicitud pendiente y otro de un solo
  reverso aprobado por asiento, guarda que solo admite PENDING → APPROVED o
  REJECTED una vez y no deja borrar. Sin CANCELLED: retirar una solicitud es
  que otra persona la rechace.
- Contrato: `POST /accounting/journal-entries/:id/reverse` (misma ruta y
  permiso) ahora crea la solicitud (201, sin efecto contable);
  `GET /accounting/manual-reversal-requests[?status]`,
  `GET …/:requestId` (`accounting.view`), `POST …/:requestId/approve` y
  `…/reject` (`accounting.journal.post`). El actor sale de la sesión.
- Aprobar bloquea la solicitud, exige PENDING y persona distinta (también
  OWNER y roles combinados: 403 `ACCOUNTING_REVERSAL_SELF_APPROVAL_FORBIDDEN`),
  revalida asiento, sucursal y fecha, y en la misma transacción ejecuta
  `executeManualEntryReversal` → `reverseAccountingEvent` (la lógica de
  siempre, extraída sin cambios). Si el reverso no procede (período cerrado,
  ya reversado) todo se revierte y la solicitud sigue PENDING.
- Ruta antigua sin bypass: ya no ejecuta. `reverseManualEntry` (reverso
  inmediato) queda sin ruta HTTP, solo para procesos internos y las suites
  protegidas del motor contable. Los reversos del sistema (cobros,
  desembolsos, Caja) no pasan por este flujo.
- Auditoría: `ACCOUNTING_MANUAL_REVERSAL_REQUESTED/APPROVED/REJECTED` (10 años
  como toda auditoría contable), con solicitante, decisor, motivos y asiento
  de reverso.
- UI: «Solicitar reversión», «Reversión pendiente de aprobación · quién»,
  «Aprobar reversión»/«Rechazar» solo si `canDecide`, «La aprueba otra
  persona» para quien la pidió.
- RED: con el controlador anterior la ruta reversaba sola (200, reverso
  creado). GREEN 9/9.

### SOD-03 — Evidencia de ediciones duradera (LOAN APPROVAL SOD RETENTION SAFE)

- Persistencia (148): `loan_term_edits` (empresa, préstamo, revisión
  resultante, editor, material, invalidó una aprobación completa, origen
  EDIT/AUDIT_BACKFILL). Única por revisión, FK compuesta, RLS forzada, guarda
  de solo añadir y, en producción, runtime sin UPDATE/DELETE/TRUNCATE. Se
  escribe en la transacción de la edición; una edición rechazada no deja
  fila. No se purga con la bitácora (solo ids de usuario, sin datos
  personales).
- Regla (`loanReviewRestrictionSql`, una sola expresión para revisión, ficha y
  bandejas): el ciclo vigente empieza en la última edición material que
  invalidó una aprobación completa (sin ninguna, toda la solicitud); quien
  editó material en él no aprueba. `approvalInvalidated` de la bitácora no
  sirve de frontera: también es verdadero en solicitudes aún pendientes.
- Histórico: la migración rellena desde `LOAN_UPDATED` que exista (sin marca,
  material; frontera por el estado previo aprobado). Si falta la constancia
  de alguna revisión, `EVIDENCE_INCOMPLETE`: nadie salvo el propietario
  (excepción vigente) aprueba (403 `LOAN_REVIEW_EVIDENCE_INCOMPLETE`);
  rechazar sigue permitido. No se inventan editores.
- Ya no depende de la bitácora: con los `LOAN_UPDATED` borrados la regla se
  mantiene. La lectura multi-sucursal de NUM-01 sigue para la numeración; la
  constancia solo tiene RLS de empresa.
- RED: la implementación anterior leía `audit_logs`; el subcaso que borra los
  eventos (retención) reproduce la pérdida. GREEN 12/12.

### SOD-04 — Bandejas y ficha alineadas (APPROVAL INBOX SOD ALIGNED)

- Ficha (`GET /loans/:id`): campo aditivo `reviewRestriction`
  (`CREATOR`/`MATERIAL_EDITOR`/`EVIDENCE_INCOMPLETE`/`null`) para quien
  consulta. Angular solo lo traduce (`loanReviewNotice`): creador sin
  Aprobar/Rechazar; editor con Rechazar y «No puedes aprobar este préstamo
  porque modificaste sus condiciones»; sin constancia, «lo aprueba el
  propietario». Tras 403/409 de la revisión se recarga la ficha.
- «Mis tareas» y el centro de aprobaciones usan la misma expresión: el editor
  ve «No puedes aprobarlo: modificaste sus condiciones» sin acción pendiente;
  el centro le deja solo `REJECT` con `reviewBlockedReason`. El dato interno
  no se expone.
- Specs nuevas: motivo por cada caso y botones del encabezado; diario manual
  con pendiente, decisión y error del servidor.

### Prueba protegida actualizada

`frontend/src/app/features/accounting/components/manual-journal.component.spec.ts:61`:
`toContain('Reversar')` → `toContain('Solicitar reversión')`, por el texto que
ordena la autorización (A17). Ninguna otra expectativa ni fixture cambió.


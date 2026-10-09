# P0-1 — Auditoría y endurecimiento del core de préstamos

Fecha: 2026-10-04. Checkout de AlgoCrédito 1.3.12, schema/baseline 145.
Validación exclusivamente local y aislada. Sin commit, push, tag o deploy.

## A. Arquitectura encontrada

Se conserva una única implementación. `loans` representa solicitud y préstamo
desembolsado; producto y política quedan congelados en snapshots. No existe
una segunda entidad de solicitud. `loan_approval_decisions`, contratos y
documentos determinan revisión y readiness. `loan_disbursements` conserva el
hecho de entrega, vinculado a Caja y eventos contables existentes.

`amortization.service.ts` genera los calendarios francés y flat. `installments`
almacena cuotas y sus versiones activas; los snapshots financieros conservan
las versiones necesarias para reversos y lectura histórica. `payments` y
`payment_allocations` conservan el cobro y sus componentes. La mora procede
del motor existente `late-fee.ts`, política del producto, fecha operativa,
pagos confirmados y condonaciones; no se crea otra tabla de saldo de mora.

`loan_workouts` enlaza origen y sucesor mediante `predecessor_loan_id`,
`workout_id` y `resulting_loan_id`. Los eventos, componentes, asientos,
reversos y auditoría reutilizan Contabilidad/Caja/audit existentes.
El servicio coordina una transacción y un `PoolClient`; PostgreSQL conserva
numeric, FKs por tenant, RLS/FORCE RLS, unicidad y locks. Angular presenta.

## B. Máquina de estados real

Estados del préstamo: `DRAFT`, `PENDING_APPROVAL`,
`APPROVED_PENDING_DOCUMENTS`, `READY_FOR_DISBURSEMENT`, `DISBURSED`, `ACTIVE`,
`DEFAULTED`, `PAID`, `REJECTED`, `CANCELED`.

| Operación | Origen permitido / condición | Resultado |
| --- | --- | --- |
| Originación | Cliente activo/aprobado, producto/política/cupos válidos | PENDING_APPROVAL o APPROVED_PENDING_DOCUMENTS según aprobación automática vigente |
| Revisión | DRAFT/PENDING_APPROVAL/APPROVED_PENDING_DOCUMENTS/READY_FOR_DISBURSEMENT, revisión no completada | Rechazo → REJECTED; aprobación suficiente → APPROVED_PENDING_DOCUMENTS y readiness |
| Completar requisitos | Préstamo aprobado; identidad, garantías y documento firmado según política | READY_FOR_DISBURSEMENT; puede volver a documentos pendientes si pierde requisitos |
| Editar términos | Solo los cuatro estados previos al desembolso | Incrementa revisión de términos y exige revisión/documentos coherentes |
| Desembolso | READY_FOR_DISBURSEMENT y readiness vuelto a comprobar bajo lock | DISBURSED; crea calendario y hecho de desembolso una vez |
| Cobro | DISBURSED/ACTIVE/DEFAULTED | Conserva préstamo vivo; PAID solo si calendario y mora exigible quedan cubiertos |
| Abono a capital | Política lo permite, sin cuotas parciales/atrasadas, importe dentro del capital pendiente | Recalcula con el método original; DISBURSED, o PAID si saldo cero sin cargos pendientes |
| Workout | Origen vivo, aprobación y documento firmado, términos del origen aún vigentes | Original CANCELED, sucesor ACTIVE y vínculo histórico |
| Invalidación de workout | Saldo/términos cambiaron desde la solicitud | Workout CANCELED + auditoría; préstamo intacto; nueva solicitud requerida |
| Reverso de pago | Último cobro confirmado, snapshot y sin dependencia financiera posterior | Pago VOIDED, estado/calendario restaurados y compensaciones trazadas |
| Reverso de desembolso | Sin cobros confirmados, origen externo permitido | Desembolso REVERSED, calendario desactivado y préstamo vuelve a preparación documental/readiness |
| Castigo | Flujo contable existente con maker-checker | Registro de castigo/posición contable; no añade estado WRITTEN_OFF al préstamo |

El atraso se deriva de fechas y saldos: no se encontró una acción pública que
automáticamente cambie ACTIVE a DEFAULTED. DEFAULTED pertenece al enum y a
los estados vivos; ahora la ruta de cobro usa esa misma definición.
REFINANCED y RESTRUCTURED no son estados nuevos de `loans`; RESTRUCTURED es
un estado de presentación del calendario sustituido.

## C. Matriz funcional

Estado indicado tras las correcciones y las pruebas de esta fase. “Cumple”
se limita a los escenarios ejecutados y al contrato actual, no certifica
reglas comerciales adicionales ni producción.

| Capacidad | Estado actual | Backend | DB | Frontend | Tests/evidencia | Riesgo / acción |
| --- | --- | --- | --- | --- | --- | --- |
| Solicitud / originación | EXISTE Y CUMPLE | loans.service, schemas, política/entitlements | loans, clientes/productos/policy snapshots | loans, simulador | financial-integrity, entitlements, loan-creation | Reutilizar; no nueva tabla de solicitud |
| Evaluación / aprobación | EXISTE Y CUMPLE | loan-lifecycle/readiness | loan_approval_decisions, revisión de términos | operaciones/documentos | crédito, documentos, HTTP 403 | Mantener excepciones de aprobación automática definidas por política |
| Cliente/sucursal/oficial/garantías | EXISTE Y CUMPLE | contexto tenant, cartera y readiness | FKs/RLS, branches, loan_guarantors/loan_collateral | solicitud/operaciones | RLS isolation matrix, collection-branch-scope, financial-integrity | Sin recrear clientes o RBAC |
| Cronograma | EXISTE Y CUMPLE tras mejora | amortization.service | installments numeric | amortization-schedule | amortization, invariants, 54 fixtures flat adicionales | Tope exacto de capital/interés en centavos |
| Desembolso | EXISTE Y CUMPLE | lifecycle + cash-disbursement | loan_disbursements, unicidad, eventos/asientos | permiso/readiness | postgres-loan-disbursement, accounting/cash | Una ejecución; sin probar entrega bancaria externa |
| Pago completo/parcial/múltiples cuotas | EXISTE Y CUMPLE tras mejora | registration + allocation | payments/allocations/snapshots | payments + preview | payment-concurrency, weekly/biweekly flows | Cierre excluye mora del calendario; reparto no deja remanente |
| Pago adelantado a cuotas | EXISTE Y CUMPLE | mismo INSTALLMENT y waterfall | mismas cuotas/asignaciones | formulario de cobro | allocation, accounting, financial-integrity | Mantener reglas actuales de interés, no introducir prorrateo nuevo |
| Abono a capital | EXISTE Y CUMPLE tras mejora | motor común y pendingChargesMinor | calendario y snapshot anteriores | preview/estrategias existentes | regresión flat+cargos, reduced-term | Conserva método y cargos; cargos pendientes no se perdonan |
| Payoff / cierre | EXISTE Y CUMPLE tras mejora | INSTALLMENT o PRINCIPAL según política | PAID y saldo reconciliado | botón permite último centavo | doble payoff, último centavo, cargos | No se crea endpoint/motor de liquidación nuevo |
| Mora | EXISTE Y CUMPLE tras mejora | late-fee, repository, waiver | allocations/waivers; contabilidad existente | cobranza y detalle | late-fee, SQL parity, flows, cierre | Flat/daily y gracia existentes; cerrado no ofrece mora exigible |
| Lectura de amortización / PDF | EXISTE Y CUMPLE tras mejora | loan-amortization | calendario, movimientos y snapshots | tablas/vistas existentes | postgres-amortization-view y mora diaria real | Separa cuota/mora; conserva mora cobrada histórica y corte de workout |
| Refinanciamiento / reestructuración | EXISTE Y CUMPLE tras mejora | workouts | origen/sucesor + desembolso INTERNAL | operaciones/workouts | accounting-coverage, carreras/reversos nuevos | Snapshot aprobado debe seguir vigente; no entrega efectivo adicional |
| Reverso de pago | EXISTE Y CUMPLE tras mejora | payment-void | VOIDED, financial_reversals, snapshots | dialog/recibo | payment-concurrency, accounting A5, chronology | Historia y compensación; bloquea dependencias posteriores |
| Reverso de desembolso | EXISTE Y CUMPLE | financial-operations | REVERSED, cuotas inactivas, eventos/caja | operación autorizada | disbursement/accounting/cash y rutas 403 | No se permite sobre desembolso interno de workout |
| Anulación genérica del préstamo | EXISTE PARCIALMENTE | rechazo/sustitución y reverso de entrega | REJECTED/CANCELED | estados y acciones existentes | lifecycle/contracts | No hay endpoint genérico para cancelar un préstamo pagado |
| Castigo / recuperación | EXISTE Y CUMPLE | loan-accounting y paymentAccountingComponents | loan_charge_offs y componentes RECOVERY | contabilidad existente | postgres-loan-accounting B2/B3 | No duplicar motor de castigo; timestamp de aplicación real |
| Reverso directo de workout aplicado | NO EXISTE | sin endpoint dedicado | conserva trazabilidad | sin acción equivalente | rechazo del reverso interno | Requiere contrato compensatorio posterior; no improvisarlo |
| Reverso de cargos/condonaciones | EXISTE PARCIALMENTE | cargos en el cobro revierten con su pago; waiver no tiene undo público | histórico de allocations/waivers | flujos actuales | pagos/accounting/mora | No añadir borrado físico ni compensación comercial no definida |
| Auditoría / ledger | EXISTE Y CUMPLE | audit + eventos/asientos comunes | audit_logs, financial_reversals, accounting_* | historial/recibos | accounting-coverage/loan-accounting/financial-integrity | No se crea audit log paralelo |

## D. Defectos demostrados

| Nivel | Defecto antes del cambio | Prueba / corrección |
| --- | --- | --- |
| P0 | Redondeo flat emitía deuda excedente; 500 al 0.0125%, 96 meses: interés 0.95 en vez de 0.50 | Barrido de 54 fixtures; remanentes BigInt acotan cada emisión |
| P0 | Cobrar mora podía cerrar un préstamo con calendario pendiente | 220 de cobro con 20 de penalidad y 20 de cuota aún debida; no cierra hasta el cobro final |
| P0 | Abono a capital cambiaba flat a francés y eliminaba cargos impagos | 200→150 de capital: conserva 3 de interés flat y 10 de cargos |
| P0 | Payoff por capital perdonaba cargos silenciosamente | PRINCIPAL_CHARGES_PENDING 409, sin insertar cobro; preview informa bloqueo |
| P0 | Cambio de tasa eliminaba los cargos de las cuotas sustituidas | Mantiene exactamente 10 de cargos sin duplicarlos |
| P0 | Workout aprobado recreaba capital después de un cobro concurrente | Relectura tras lock; SOURCE_CHANGED 409, cancela/audita solicitud, ningún sucesor |
| P0 | Reverso reabría origen sustituido o sobrescribía cambio de tasa posterior | PAYMENT_HAS_LATER_DEPENDENCIES; original/sucesor y términos conservados |
| P0 | Hora de inicio de transacción confundía el orden real de cobros/reversos | Transacción anterior bloqueada por clave; la aplicada última se puede reversar y deja el primer cobro intacto |
| P1 | Cambio de tasa y apply workout omitían alcance de cartera asignada | Ambas acciones 404 fuera de cartera; historial de tasas también acotado |
| P1 | Reintento de workout devolvía solicitud de otro origen/contenido | Huella canónica + alcance; mismo contenido 200, distinto IDEMPOTENCY_CONFLICT 409 |
| P1 | Workout reinterpretaba cargo CAPITALIZED como cobro en primera cuota | Reutiliza assertSupportedCharges; 422 antes de persistir solicitud |
| P1 | DEFAULTED se trataba como cerrado en cobro/preview | Reutiliza isLiveLoanStatus; cobro real permitido |
| P1 | Amortización descontaba mora del calendario y omitía historial diario | 30 cobrados = 28.92 cuota + 1.08 mora; saldo 191.08, mora histórica persiste tras cierre |
| P1 | Detalle seguía publicando mora diaria exigible de préstamo cerrado y waiver lo mutaba | Mora exigible/diaria cero; waiver directo LOAN_NOT_LIVE 409 |
| P2 | UI impedía cobrar saldo de exactamente 0.01 | Acción disponible con permiso; API cobra el último centavo |

Los defectos monetarios y de flujo se reprodujeron localmente antes de su
corrección. La omisión de alcance en apply workout se constató en la consulta
anterior y se cubrió con ejecución tras corregirla: la prueba conjunta fallaba
primero en cambio de tasa, antes de alcanzar apply.
No se ejecutó inspección/reparación de datos de tenants reales.

## E. Cambios y archivos

| Clasificación | Archivo | Cambio |
| --- | --- | --- |
| MEJORADO | src/modules/loans/amortization.service.ts | Remanentes flat exactos; reduced-term conserva método |
| MEJORADO | src/modules/payments/payment-policy.service.ts | Exporta helper existente para cargos pendientes |
| MEJORADO | src/modules/payments/payment-registration.service.ts | Estados vivos, cierre correcto, cargos/método, guard de reparto y orden temporal bajo lock |
| MEJORADO | src/modules/payments/payment-preview.service.ts | Misma semántica de estado; informa bloqueo de payoff con cargos |
| MEJORADO | src/modules/loans/interest-rate-change.service.ts | Cartera asignada, cargos trasladados, applied_at de aplicación |
| MEJORADO | src/modules/payments/payment-void.service.ts | Bloquea estados cerrados/dependencias posteriores |
| MEJORADO | src/modules/workouts/workouts.service.ts | Huella/replay, alcance, cargos soportados, relectura y cancelación auditada de solicitud stale |
| MEJORADO | src/modules/loans/loan-amortization.service.ts | Separación cuota/mora, historial diario y mora causada histórica |
| MEJORADO | src/modules/loans/loan-amortization.repository.ts | Corte de cierre por workout y orden real de snapshots |
| MEJORADO | src/modules/loans/late-fee.repository.ts | Semántica explícita de no devengo exigible en cerrados |
| MEJORADO | src/modules/loans/loans.service.ts | Detalle cerrado sin mora exigible |
| MEJORADO | src/modules/collections/late-fee-waiver.service.ts | Rechaza mutación sobre préstamo cerrado, error estable |
| MEJORADO | src/modules/accounting/loan-accounting.repository.ts | Solo decided_at de aplicación de castigo usa instante real tras locks; cálculo/contabilización intactos |
| MEJORADO | test/amortization.test.ts | 54 fixtures y reducción de plazo flat |
| MEJORADO | test/postgres-payment-concurrency.test.ts | 19 escenarios reales adicionales, fixtures desechables, concurrencia/control de orden |
| MEJORADO | test/late-fee.test.ts | Fixture incorpora loanStatus que ahora selecciona la consulta real; expectativas monetarias conservadas |
| NUEVO | test/loan-core-authorization.test.ts | HTTP loopback contra routers/permisos reales: 12 acciones críticas bloqueadas |
| MEJORADO | frontend/src/app/features/loans/domain/loan-next-step.ts y .spec.ts | Último centavo y permiso |
| MEJORADO | frontend/src/app/features/loans/components/loan-detail-header.component.ts y .html | Helper global de estados vivos y saldo positivo |
| MEJORADO | frontend/src/app/shared/utils/ui-language.ts | Etiqueta legible de cancelación auditada de workout |
| NUEVO | backend/docs/LOAN_CORE_P0_AUDIT.md | Inventario, defectos, pruebas y alcance |
| MEJORADO | backend/docs/TABLA_AMORTIZACION.md | Semántica de cuota/mora y cierre |
| MEJORADO | docs/ARCHITECTURE.md, DECISIONS.md, INVARIANTS.md, TESTING.md, PROJECT_STATE.md | Contratos e invariantes del mismo cambio; resultado actual |
| REUTILIZADO | Clientes, Caja, accounting, audit, RBAC, política/entitlements, motores/calendarios/snapshots | Sin implementación paralela ni reconstrucción |

Los paths `src/` y `test/` de la tabla pertenecen a `backend/`.
Se verificaron por SHA-256 los 52 archivos dirty de entrada: iguales antes
del cierre documental. Los cinco documentos globales reciben contenido
aditivo; los demás cambios previos permanecen byte a byte iguales.
Ningún archivo DB/baseline ni migración se modifica.

## F. Integridad financiera

PostgreSQL numeric y centavos BigInt siguen siendo autoridad para dinero,
reparto, agregados y mora. El interés del motor usa la fórmula Number ya
existente, normaliza a centavos y se prueba mediante reconciliaciones; no se
declara que toda fórmula exponencial haya sido reemplazada por decimal.

Invariantes ejecutadas: capital del calendario = principal; flat interés =
interés pactado redondeado; total = capital + interés + cargos; último saldo
de capital cero; sin importes negativos; cobro = componentes asignados;
saldo de cuota no disminuye por mora; cash/asientos/reversos existentes
reconcilian. Calendario mensual conserva clamping vigente
(31 enero → 28 febrero → 28 marzo), sin cambiar convención de fechas.

Orden real: por cuota antigua, mora → interés → cargos → capital.
INSTALLMENT puede cubrir varias cuotas o saldo total con mora. PRINCIPAL
requiere política habilitada y ausencia de cuotas parciales/atrasadas,
mantiene reducción de cuota/plazo existente y recalcula interés futuro.
No se introduce cálculo de interés de payoff por días ni penalidades nuevas.

En ejecución de amortización, paidAmount/remainingAmount describen el
calendario; paidLateFee y los movimientos describen mora/efectivo por separado.
La mora causada histórica nunca se muestra inferior a lo confirmado como
cobrado/condonado. Origen sustituido muestra historia a fecha de aplicación
del workout; no ofrece mora exigible posterior ni permite nuevos cobros.

## G. Concurrencia

Ejecutados pagos simultáneos, clave repetida, pago + void, doble desembolso,
doble payoff, pago + apply workout y transacción de cobro anterior que espera
una clave mientras otro cobro se aplica primero.

Se conserva lock de préstamo dentro de transacción, locks de cuotas y
advisory locks existentes. La consulta que esperó un lock no se usa como
autoridad para agregados de workout: otra sentencia lee después de adquirirlo.
created_at nuevo de pagos es monotónico por préstamo bajo ese lock, usando
clock_timestamp y el máximo existente + 1 microsegundo. No se reescriben
timestamps históricos. applied_at/decided_at críticos registran aplicación,
no el inicio de una transacción que pudo esperar.

## H. Seguridad y auditoría

Tenant proviene de contexto autenticado; consultas y FKs siguen acotadas,
RLS/FORCE RLS y rol sin BYPASSRLS se verifican en PostgreSQL aislado.
Pruebas existentes cubren aislamiento de tenant/sucursal; las nuevas cubren
alcance de oficial omitido en operaciones concretas.

HTTP real de loopback monta routers y allowPermission reales con una sesión
sintética de consulta: crear/editar/aprobar/desembolsar/cambiar tasa/cobrar/
reversar/workout se rechazan con 403 antes del servicio. Esta prueba aísla
RBAC; no se presenta como login/DPoP E2E. Sus mecanismos no se modifican.

Reversos conservan pago, recibo, asignaciones y vínculo de compensación;
restauran snapshot solo donde no invalida una operación posterior. Caja
abierta recibe compensación; Caja cerrada usa ajuste posterior existente.
Contabilidad mantiene evento/asiento original y reverso. La invalidación de
workout registra actor, origen, operación, estados y saldos, sin secretos.

## I. Tests finales

| Validación | Resultado | Alcance |
| --- | --- | --- |
| Backend | PASS: 952; 154 SKIP JUSTIFICADO | 153 raíces PostgreSQL deshabilitadas en esta ejecución + 1 prueba Dart sin proyecto |
| PostgreSQL completo | PASS: 429, 0 FAIL, 0 SKIP | Runner canónico en cluster loopback efímero, baseline 145; 19 más que las 410 de entrada |
| Dirigidos P0 | PASS: 21/21 | 2 casos unitarios + 19 PostgreSQL, incluyendo 54 fixtures flat dentro del primer caso |
| HTTP autorización | PASS: 1 prueba / 12 acciones | Routers reales, sesión sintética de solo consulta, sin acceso a DB productiva |
| Frontend | PASS: 1106/1106 | ChromeHeadless; un caso más que las 1105 de entrada |
| Typechecks | PASS | Build TypeScript backend + typecheck app/spec Angular |
| Build producción | PASS | Backend y Angular production |
| Integration | PASS | Servicios/transacciones PostgreSQL, cash/accounting/reversal/RLS y HTTP de permisos |
| Frontend architecture / verify:full | FAIL heredado | explicit-any en financial-reporting.models.ts:36, confirmado ya en HEAD; verify:full aborta ahí, tests/build se ejecutaron aparte |
| Browser E2E del ciclo completo | SKIP JUSTIFICADO | No ejecutado en esta fase; no se reutilizan resultados anteriores como evidencia nueva |
| git diff --check | PASS | Cambios propios y previos |

Los logs locales quedan en `/tmp/algocredito-loan-p0-evidence/`; no contienen
datos de clientes reales. El runner detiene y elimina cada cluster temporal.
No se suman los skips del backend a los 429 casos PostgreSQL: son raíces
que se expanden en subtests cuando se habilitan.

## J. Pendientes / límites

- P0/P1 demostrados en esta fase: corregidos y cubiertos; ninguno abierto
  dentro del alcance local ejecutado.
- P2: verificador de arquitectura frontend falla por tipos any en reportes
  contables ya presentes en HEAD; no se modifica un módulo ajeno para ocultarlo.
- P2/compatibilidad: solicitud histórica de workout sin requestFingerprint
  devuelve 409 al intentar replay. Puede consultarse/continuarse la operación
  persistida; no se concede igualdad de contenido que no puede probarse.
- P2/histórico: no se reparan/reordenan datos anteriores. Si aparecen cobros
  históricos con cronología inconsistente, deben contrastarse con snapshots
  y auditoría antes de autorizar su reverso; no se presume que esta fase
  corrigió datos que no inspeccionó.
- P2/contrato: no hay undo público de workout aplicado ni de condonación.
  Reverso de cobro con cambio de tasa/castigo posterior se bloquea; resolverlo
  requerirá un contrato compensatorio explícito, no restaurar a ciegas.
- P2/contrato comercial: se conserva penalidad fija sobre la cuota vencida
  más antigua y payoff por capital conforme a la política vigente. No se
  promete penalidad única por vida/episodio ni prorrateo diario de payoff
  que el contrato no define. No se añaden reglas regulatorias.
- E2E navegador completo, bancos y entornos reales no se certifican aquí.
  Los bloqueos operacionales de release/backup/producción y los pendientes
  externos AlgoBack/3DS siguen separados de este cierre funcional.

## K. Veredicto

**READY FOR P0-2** para el core y los escenarios locales ejecutados.
No equivale a READY FOR PRODUCTION ni a autorización de despliegue.

## L. Recertificación DIS-01 — idempotencia del desembolso (2026-10-07)

Cambio autorizado por el usuario solo para DIS-01. Antes, la misma clave con
otra operación (método, motivo, actor, caja o billetes) devolvía el desembolso
original como replay. Ahora el replay compara la solicitud validada contra los
hechos persistidos del desembolso y responde 409 `IDEMPOTENCY_CONFLICT` sin
efectos; la misma operación sigue siendo replay. Sin schema; cálculo,
cronograma, Caja, Contabilidad, readiness, estados y reverso sin cambios.
P0-1 (19 raíces PG + unitarios), P0-2 18/18, P0-3 15/15, P0-4 31/31 y
PostgreSQL completo 638/638 PASS. Detalle:
[DIS-01](DISBURSEMENT_OPERATIONS_AUDIT_1_3_16.md#v-dis-01--corrección-autorizada-y-recertificación-2026-10-07).

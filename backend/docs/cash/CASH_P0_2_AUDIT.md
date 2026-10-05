# P0-2 — Auditoría y endurecimiento de Cobros / Caja

Fecha: 2026-10-04. Validación local aislada, producto 1.3.12, schema/baseline
145, sin commit, push, tag ni deploy. Se conserva P0-1; únicamente se añade
una guarda física al reverso existente tras demostrar una inconsistencia
entre Payments y Caja.

## A. Arquitectura encontrada

Se conserva un único dominio de Caja, Payments, Loans, Accounting y Audit/RBAC.
No se añadieron tablas, endpoints, motores financieros ni migraciones.

Tres libros existentes: dinero (`payments`, `cash_movements`, entregas,
transferencias y bóveda), unidades físicas (`cash_*_denomination_movements`)
y contabilidad (`accounting_events`, componentes, asientos y líneas).
Un cobro ligado a una sesión pertenece al libro de dinero por `payments`:
insertar también un ingreso manual duplicaría el recibido.

`cash.service` coordina apertura, movimientos, declaraciones, revisión,
cierre y reportes. Custodia, bóveda/día, entregas, transfers, arqueos,
diferencias, límites y evidencias tienen servicios/repositorios existentes.
Payments registra/compensa cobros; Receipt conserva su snapshot y presenta
HTML/PDF bajo autorización. El módulo Gastos conserva su propia entidad y
Caja únicamente paga/reversa el gasto autorizado mediante su contrato.

Las mutaciones usan `withTenant` y un `PoolClient` dentro de BEGIN/COMMIT;
una excepción revierte el agregado y todos sus hechos derivados.
Frontend consume los estados, permisos y elegibilidad del backend.

### Inventario por capacidad

Paths backend relativos a `src/modules/`; tests relativos a `backend/test/`.

| Capacidad | DB | Backend / API existente | Frontend existente | Tests | Estado / gap / riesgo |
|---|---|---|---|---|---|
| Cajas | cash_registers | cash: registers GET/POST/PATCH/status | cash-overview, register-dialog | cash-cashiers, cash-services | EXISTE Y CUMPLE; separar caja/cajero/sucursal |
| Sesiones/apertura/fondo | cash_sessions, cash_fund_deliveries | cash/sessions; fund-deliveries/confirm | opening/delivery-confirm, overview | cash-p0, cash-services | EXISTE PERO DEBE MEJORARSE → corregido replay/auditoría |
| Cajeros/oficiales | assignments, operational functions, cashier sequences | cash/cashiers, officers y profiles | cash-cashiers/officers | cash-cashiers, custody-handoff | EXISTE Y CUMPLE; SOD y vigencia existentes |
| Cobros/préstamos | payments, allocations, installments | POST payments, preview, due-context | payments.page, payment-form | payment-concurrency, cash-services, cash-p0 | EXISTE Y CUMPLE; P0-1 preservado |
| Métodos | tenant_payment_methods | cash/payment-methods, sessions/eligible | selector y requisitos API | cash-p0, cash-module | EXISTE PERO DEBE MEJORARSE → histórico y elegibilidad corregidos |
| Otros ingresos/egresos | cash_movements, denomination lines | cash/sessions/:id/movements | movement-dialog, session-detail | cash-services, cash-p0 | EXISTE PERO DEBE MEJORARSE → replay estricto |
| Gastos | accounting_operational_expenses/payments, cash_movements | AUTHORIZED_EXPENSE exige expenseId y autorización contable | gastos y movement-dialog | cash-services, operational-accounting | EXISTE Y CUMPLE; no crear segundo módulo |
| Transferencias | cash_transfers, líneas, custodia/tránsito | request/decision/dispatch/receive/reconcile/reverse | cash-transfers, transfer-count | cash-transfers, services, transit, cash-p0 | EXISTE PERO DEBE MEJORARSE → contenido de replay y detalle acotados |
| Caja ↔ banco | bank accounts, movement bank_account_id, journal | DEPOSIT OUTFLOW / WITHDRAWAL INFLOW | movement-dialog y contabilidad operativa | cash-services, operational-accounting | EXISTE Y CUMPLE; no reconoce ingreso/gasto por traslado |
| Recibo préstamo | payment_receipts, cash_sequence_code | payments/:id/receipt, receipts/:id/pdf | payments y loan-payments | receipt-cashier, receipt-pdf, cash-p0 | EXISTE Y CUMPLE; snapshot y unicidad por tenant |
| Comprobante de otro ingreso | movimiento, secuencia, auditoría | movimiento individual y detalle | session-detail | cash-services | EXISTE PARCIALMENTE; no hay equivalente universal al recibo PDF de préstamo; ampliación de producto |
| Reversos | VOIDED/REVERSED, financial_reversals, adjustments | payments/:id/void, cash/movements/:id/reverse | diálogos existentes | payment-concurrency, cash-services, cash-p0 | EXISTE PERO DEBE MEJORARSE → inventario del reverso manual y de cobro protegido |
| Arqueo | cash_surprise_audits, conteos/firmas | cash/audits/declaration/signature/resolution | audits/count/resolution | cash-audits, services | EXISTE Y CUMPLE; congela operaciones durante conteo |
| Diferencias/tolerancias | cash_reconciliation_differences, events/lines | explanation/decision/additional-approval/closure | cash-differences | cash-differences, services, cash-p0 | EXISTE PERO DEBE MEJORARSE → reporte reconoce estados actuales |
| Cuadre/cierre | closures, lines, snapshot | submit/review/decision/close/reopen | session-workflow, detail | cash-services, contract-gaps, cash-p0 | EXISTE PERO DEBE MEJORARSE → submit repetible, sin editar histórico |
| Bóveda/custodia/día | vaults, vault_days, officer_custodies, movimientos | vault/day/custody/funding/returns | cash-vault, day, custody | vault-inventory-day, custody-handoff, vault-custody | EXISTE Y CUMPLE; cierres terminales y arrastre |
| Conciliación bancaria | accounting_bank_* y journal lines | accounting operacional | conciliación existente | operational-accounting | EXISTE Y CUMPLE bajo contrato actual; no se auditó todo el core contable |
| Reportes | hechos monetarios/diferencias | cash/daily-summary, reports, reports.csv; detalle por sesión | overview y detalle | cash-p0, reporting-suite, cash-services | EXISTE PARCIALMENTE; diario agrega cobros por método/persona/caja/sucursal/canal; no es un consolidado universal de todo egreso/ingreso manual |
| Auditoría/RBAC/RLS | audit_logs, roles/memberships, políticas/FKs | middleware y servicios existentes | permisos/scope para UX | HTTP cash-p0, RLS, cash-cashiers | EXISTE PERO DEBE MEJORARSE → IDOR detalle de transferencia corregido |

## B. Máquina de estados real

- Caja: ACTIVE, INACTIVE, ARCHIVED. Caja física y jornada son diferentes.
- Sesión: PENDING_FUNDING, OPEN, SUBMITTED, UNDER_REVIEW, APPROVED, REJECTED,
  REOPENED, CLOSED, CANCELLED. CANCELLED está declarado; no se encontró
  servicio que lo produzca. Una caja asignada abre por entrega confirmada;
  una no asignada abre OPEN con cero. OPEN/REOPENED → SUBMITTED →
  UNDER_REVIEW/APPROVED/REJECTED → CLOSED; propietario responsable conserva
  cierre directo. Solo estados previos autorizados pueden volver REOPENED,
  sin devolución confirmada y con fecha abierta; CLOSED es terminal en API.
- Movimiento: POSTED → REVERSED; originales y unidades no se borran.
  Genérico solo para movimiento sin origen financiero y sesión abierta.
- Cobro/recibo: CONFIRMED → VOIDED, original y snapshot retenidos, con marca
  de anulación y referencia de reverso. Reimpresión no crea otro cobro/recibo.
- Entrega: PENDING_CONFIRMATION → CONFIRMED/REJECTED/CANCELLED; terminales.
- Transferencia: REQUESTED → APPROVED cuando aplica → DISPATCHED →
  RECEIVED → RECONCILED; rechazos/cancelaciones según estado y motivo.
  RECEIVED/RECONCILED → REVERSED con nueva transferencia inversa. Despacho
  rechazado vuelve al origen antes de cerrar su diferencia; nunca se cancela
  simplemente dinero ya despachado.
- Día de bóveda: OPEN/CLOSING/CLOSED (el servicio cierra en una transacción);
  CLOSED terminal. Custodia conserva la máquina de estados documentada.

La secuencia de sesión se valida en servicios, además de unicidad e
inmutabilidad DB; no se afirma que PostgreSQL tenga un trigger que valide
todas sus transiciones. Las guardas de transfers/entregas sí refuerzan
transiciones específicas. Detalle: [STATE_MACHINES](STATE_MACHINES.md).

## C. Matriz funcional: antes / hallazgo / corrección / después

| Capacidad / antes | Hallazgo reproducido | Corrección | Estado final |
|---|---|---|---|
| Esperado de sesión: EXISTE PERO DEBE MEJORARSE | TRANSFER 20 desaparecía al desactivar método; cierre podía ignorarlo | Retiene método con cobros confirmados | EXISTE Y CUMPLE |
| Reverso manual: EXISTE PERO DEBE MEJORARSE | Entrada 100 y salida 100; reversar entrada dejaba −1 billete | Verifica inventario bajo lock antes de compensar | EXISTE Y CUMPLE |
| Reverso de cobro: EXISTE PERO DEBE MEJORARSE | Cobro 100, billete gastado y void aceptado dejaban inventario negativo | Comprueba compensación neta de denominaciones bajo lock; 422 revierte todos los hechos | EXISTE Y CUMPLE |
| Movimiento: EXISTE PERO DEBE MEJORARSE | Misma clave y 10→99 devolvía éxito anterior | Compara monto, sentido, tipo, motivo, evidencia, banco/gasto y denominaciones | EXISTE Y CUMPLE |
| Transferencia: EXISTE PERO DEBE MEJORARSE | Misma clave y 10→11 devolvía operación anterior | Lock de clave, lectura previa y comparación contra hecho persistido | EXISTE Y CUMPLE |
| Apertura: EXISTE PERO DEBE MEJORARSE | Replay duplicaba CASH_SESSION_OPENED | `inserted` discrimina replay; caja distinta devuelve 409 | EXISTE Y CUMPLE |
| Cierre: EXISTE PERO DEBE MEJORARSE | Timeout/retry de submit ya confirmado devolvía 409 | Clave/huella en snapshot existente; devuelve mismo cierre | EXISTE Y CUMPLE |
| Reporte diferencias: EXISTE PERO DEBE MEJORARSE | Contaba PENDING, omitía PENDING_EXPLANATION | Usa estados canónicos y fecha/moneda de expediente, todos sus orígenes | EXISTE Y CUMPLE para campos existentes |
| Reporte reversos: EXISTE PERO DEBE MEJORARSE | Reverso en sesión abierta daba cero | Cuenta pagos VOIDED en fecha del reverso, sin doble contar ajuste | EXISTE Y CUMPLE |
| Transferencia detalle: EXISTE PERO DEBE MEJORARSE | cash.view podía leer operación ajena que el listado ocultaba | Mismo permiso view-all o participación sender/receiver; 404 | EXISTE Y CUMPLE |
| Elegibilidad: EXISTE PERO DEBE MEJORARSE | Owner CASH recibía sessionRequired=false aunque cobro exige sesión | Respuesta refleja obligación actual; banco conserva modo directo | EXISTE Y CUMPLE |
| P0-1 y flujos ya correctos | No se requirió cambiar core de préstamos | Reutilizados; regresión real | EXISTE Y CUMPLE en alcance ejecutado |

## D. Flujo Préstamo → Caja, con valores

Escenario real `postgres-cash-services` §4, ejecutado nuevamente: préstamo
200 de capital + 20 de interés, dos cuotas de 110; efectivo cobrado 100.

| Paso | Entidad / persistencia | Valor | Transacción / idempotencia | Rollback/reverso |
|---|---|---|---|---|
| Cobro | payments CONFIRMED | 100.00 | misma transacción; lock préstamo + clave de pago | VOIDED, original conservado |
| Reparto | payment_allocations | interés 10.00 + capital 90.00 = 100.00 | misma transacción | snapshot y reverso P0-1 |
| Cuotas | installments | primera cuota paid_amount 100.00 | misma transacción | restaura snapshot compatible |
| Dinero en sesión | payments.cash_session_id | esperado 210000→210100 | payments es origen, sin ingreso manual duplicado | 210000 tras void abierto |
| Billetes | cash_denomination_movements | IN 1×100 | misma transacción; origen payment y líneas únicas | OUT 1×100 al anular |
| Recibo | payment_receipts | amount 100, reparto 90+10 | misma transacción; UNIQUE tenant/payment y tenant/número | snapshot marcado VOIDED, reimprimible |
| Contabilidad | evento/diario existente | Dr Caja 100 / Cr cartera 90 / Cr interés 10 | misma transacción, origen único | asiento compensatorio y original REVERSED |
| Auditoría | PAYMENT_RECEIVED / PAYMENT_VOIDED | payment, loan, recibo, monto, actor | misma transacción | ambos eventos retenidos |

En `cash-p0`, otro escenario confirma pago 100 = allocations 100 = receipt.amount 100,
un evento contable, sin duplicar el movimiento manual. Transferencia 20 ligada
a sesión aumenta su línea TRANSFER, efectivo sigue 0. Services §4 verifica
Dr Bancos 100, sin billetes. No se mezclan los valores de ambos fixtures.

Un fallo de evidencia después del insert revierte pago y efectos completos:
payments 0, paid_amount 0.00. Generación PDF es presentación posterior a
snapshot persistido; no es una segunda transacción de cobro.

## E. Invariantes financieras

1. Pago = suma de allocations; autoridad y waterfall P0-1 intactos.
2. Neto físico recibido = denominaciones recibidas − cambio = cobro CASH
   cuando el contrato exige denominaciones (caja con cajero habilitado).
3. Receipt.amount = Payment.amount; mismo reparto y moneda.
4. Pago ligado cuenta una sola vez: no se añade cash_movement manual espejo.
5. Banco/tarjeta no son efectivo; CashSummary separa método de efectivo.
6. Esperado = apertura + CASH confirmado + movimientos POSTED netos +
   entregas/transferencias en su momento contractual. Apertura asignada no
   se vuelve a sumar como entrega adicional.
7. Diferencia = declarado − esperado; no se cambian movimientos para cuadrar.
8. Desactivar un método impide nuevos cobros, no elimina el histórico.
9. Reverso manual y de cobro no entrega denominaciones inexistentes; original
   intacto si falla. El void considera también el cambio compensado. No se introduce un flujo nuevo para devolver billetes distintos.
10. Cobro, snapshot, recibo, contabilización y auditoría se confirman o
    revierten juntos; mapeo faltante queda como evento UNMAPPED explícito,
    con cola/bloqueadores vigentes, nunca se presenta como POSTED.
11. Reverso posterior al cierre crea ajuste único sin cambiar lo contado.
12. Claves repetidas no vuelven a crear dinero, recibo, billetes o asiento.

Dinero persistido NUMERIC y cálculo exacto BigInt/centavos. Number/float de
serialización/presentación existentes no sustituyen autoridad; no se hizo
conversión masiva ni se tocaron fórmulas P0-1.

## F. Defectos: corregidos y abiertos

| Nivel | Corregidos |
|---|---|
| P0 | Cobro omitido del cierre por método desactivado; reverso manual y de cobro con inventario físico negativo; replay monetario distinto aceptado silenciosamente en movimiento/transferencia |
| P1 | Retry cierre fallaba; apertura duplicaba auditoría; acceso indebido a detalle de transferencia; diferencias y reversos omitidos en reporte; elegibilidad de efectivo contradictoria |
| P2 | Ningún redesign ni refactor especulativo |

No quedan P0/P1 demostrados abiertos dentro del alcance local ejecutado.
El acceso indebido fue dentro de la misma empresa; no se encontró ni se
rebajó un cross-tenant a P1. Pendientes P2 y externos en N.

## G. Correcciones por archivo

| Archivo | Clasificación | Cambio / razón |
|---|---|---|
| src/modules/cash/cash.service.ts | MEJORADO | Replay apertura/cierre/movimiento; huella de declaración en snapshot; elegibilidad coherente; inventario de reverso manual |
| src/modules/cash/cash.repository.ts | MEJORADO | inserted apertura; datos persistidos de movimiento para comparación; métodos usados retenidos; diferencias/reversos completos |
| src/modules/cash/cash-transfers.service.ts | MEJORADO | Detalle con mismo alcance que listado; replay compara términos antes de disponibilidad mutable |
| src/modules/cash/cash-transfers.repository.ts | MEJORADO | Consulta por la clave natural existente de transferencia |
| src/modules/payments/payment-void.service.ts | MEJORADO | Única adición al fuente P0-1: guarda del neto físico bajo lock existente; contradicción reproducida en servicios §4, sin cambiar snapshots/reparto/dependencias |
| test/postgres-cash-services.test.ts | MEJORADO | Extiende §4: gastar billete, rechazo íntegro del void, retorno seguro y void correcto |
| test/cash-module.test.ts | MEJORADO | Corrige expectativa estática obsoleta de reversos solo posteriores al cierre; respaldada por ambas ejecuciones PG |
| test/postgres-cash-p0.test.ts | NUEVO | 17 subescenarios + raíz; fixtures y servicios existentes, real PG y 18 rutas HTTP; faltaban estos casos adversariales |
| docs/cash/CASH_P0_2_AUDIT.md | NUEVO | Documento canónico requerido por esta fase |
| docs/cash/adr/ADR-014-replay-y-reconciliacion-operativa.md | NUEVO | Justifica comparación de comandos, reconciliación y stock; complementa ADR existentes |
| docs/cash/README.md, INVARIANTS.md, TEST_TRACEABILITY.md, adr/README.md | MEJORADO | Enlaces/invariantes y trazabilidad aditivos del dominio |
| ../docs/{ARCHITECTURE,DECISIONS,INVARIANTS,TESTING,PROJECT_STATE}.md | MEJORADO | Cierre y contratos vigentes añadidos conservando contenido anterior |
| Loans/Accounting/Expenses/Audit/RBAC/RLS y resto de Payments | REUTILIZADO | Fuentes P0-1 previos preservados, política/esquema/motores intactos; excepción localizada de void indicada arriba |

Los 76 archivos de entrada conservan su contenido previo. Los cinco docs
globales reciben adiciones y un fuente protegido (payment-void) recibe solo
la guarda descrita; al retirar esa adición, su SHA-256 coincide con la entrada.
Los otros 70 archivos conservan su SHA-256 exacto. No se modifica database
ni versión; no se retira ni sobrescribe ninguna corrección P0-1. Verificación
final: 70 archivos idénticos, cinco prefijos documentales y una adición de
16 líneas; HEAD conserva el commit de entrada.

## H. Concurrencia

| Escenario real | Protección / resultado |
|---|---|
| Dos aperturas incompatibles | Lock caja + índices únicos; solo una sesión |
| Dos pagos / misma clave | Locks P0-1 y advisory existente; ninguna actualización perdida, un cobro por clave |
| Cobro + void | Loan lock/snapshots/dependencias P0-1; dinero y calendario reconciliados |
| Cobro + submit | Session lock; pago entra completo en esperado o se rechaza completo con política REVIEW_REQUIRED |
| Dos submit con misma clave | Session lock y snapshot clave/huella; mismo cierre y una auditoría |
| Movimientos paralelos repetidos | Session lock + índice de clave + inserted; una fila/asiento/inventario |
| Transferencias simultáneas | Locks custodia/bóveda/sesión y disponibilidad; servicios existentes prueban escasez y no doble despacho/recepción |
| Solicitud transferencia repetida | Advisory de clave antes de resolver custodia mutable; mismo hecho, cambio de términos: 409 |
| Dos payoff / dos desembolsos | Regresión P0-1, misma autoridad; ejecución única |

Fixtures inicializan la política oficial antes de carreras: la primera
versión sintética con config `{}` disparaba provisión perezosa de política
dentro del cobro y un lock adicional de organizations. Se corrigió la
fixture para representar el tenant inicializado; no se cambiaron locks del
core para ocultar ese comportamiento. El alta real en registration/bootstrap
crea su versión mediante `recordTenantPolicyVersion`; la fixture guardaba
un config vacío en vez de esa política. No se certifica provisión simultánea
de una política heredada incompleta con operaciones de Caja. El deadlock
observado abortó la transacción: no fue un cobro parcial.

## I. Idempotencia

| Operación | Mecanismo / resultado |
|---|---|
| Pago | Clave tenant + fingerprint + advisory P0-1; mismo pago/recibo, contenido distinto: 409 |
| Recibo | UNIQUE tenant/payment y tenant/receipt; insert en cobro; retry/reimpresión no emiten otro |
| Apertura | Clave tenant/responsable; inserted evita nueva auditoría; caja distinta: 409 |
| Movimiento | Clave tenant/sesión; comparación de hecho incluyendo denominaciones; replay incluso después de cerrar, sin mutar |
| Submit/cierre | Lock sesión + clave/huella en snapshot inmutable; misma declaración devuelve cierre anterior; distinta409 |
| Reverso | Estado original, locks y origen único; segundo intento: 409, sin segundo efecto |
| Transferencia | Clave tenant/solicitante + advisory; mismo comando devuelve original; distinto: 409; estados protegen despacho/recepción |
| Accounting | Origen/tramo/idempotency y reverso únicos existentes |

Un retry es la misma clave; otra clave es otra operación. Cierres históricos
sin clave/huella no reciben replay fabricado ni se reescriben: estado no
operable sigue rechazando. Un replay de una revisión anterior conserva ese
cierre, no reabre la sesión ni cambia decisiones posteriores.

## J. Seguridad

Tenant derivado de sesión, `withTenant`, RLS/FORCE RLS, FKs compuestas y
queries tenant-scoped. `cash-p0` demuestra acceso 404 y FK 23503 para sesión
cross-tenant con rol real sin BYPASSRLS; runner completo incluye RLS coverage
e isolation matrix. Cash-cashiers/services y collection-branch-scope cubren
sucursal/cartera; P0-1 no se cambia.

Routers reales de Caja y module middleware real consultando PostgreSQL:
sesión sintética con cash.view recibe 403 para 18 acciones de apertura,
movimiento, reverso, submit/revisión/decisión/cierre/reapertura,
transferencias, arqueo, cierre de diferencia, bóveda y entrega.
Esto aísla RBAC, no certifica login/DPoP ni un navegador autenticado.

Permisos existentes: cash.sessions.{open,operate,review,approve,reopen,fund},
cash.movements.{create,reverse}, cash.transfers.{request,approve,view-all,
extraordinary}, cash.audits.*, cash.differences.*, cash.reports.view y
payments.{create,void}. No se añade segundo RBAC ni se amplían privilegios.
Maker-checker y confirmación de contraparte se mantienen.

## K. Auditoría

Se reutilizan CASH_SESSION_OPENED/SUBMITTED/REVIEWED/APPROVED/REJECTED/
CLOSED/OWNER_DIRECT_CLOSED/REOPENED, CASH_MOVEMENT_POSTED/REVERSED,
PAYMENT_RECEIVED/PRINCIPAL_PREPAYMENT/PAYMENT_VOIDED, CASH_TRANSFER_*,
CASH_AUDIT_* y eventos de diferencias/entregas existentes.

Los vínculos conservan tenant, actor, sucursal, sesión/caja, préstamo, pago,
recibo, monto, estado, motivo y referencia. Replay no registra otra apertura,
cierre o movimiento. Snapshots originales y compensatorios permanecen;
no se usan datos reales de clientes, tokens ni secretos en esta evidencia.

## L. Accounting boundary

Validado ahora: cobro efectivo/banco, cargo/tasa/recuperación P0-1, evento
único, asiento y reverso básicos, gasto autorizado sin gasto duplicado,
traslado Caja↔Banco, tramos despacho/recepción y tránsito, compensaciones y
checkpoint de cierre; UNMAPPED explícito conserva cola/bloqueador.
Las pruebas usan contabilidad real, no un stub para simular posteo.

P0-3: auditoría completa del mayor, devengo, provisión, períodos, adopción,
fiscalidad, mapping bancario detallado, estados financieros y reglas
contables/comerciales. No se encontraron defectos del core contable que
exigieran tocarlo para estas correcciones de Caja.

## M. Tests y matriz A–Z

Todas las pruebas PostgreSQL ejecutadas en cluster loopback efímero,
baseline 145 con checksum validado y rol ops_fixture sin SUPERUSER/BYPASSRLS;
sin .env ni base productiva. Cada runner detiene/elimina su cluster.

| Escenario | Evidencia ejecutada | Resultado |
|---|---|---|
| A apertura | cash-services/cash-p0 | PASS |
| B doble apertura | cash-p0 | PASS |
| C efectivo | cash-services §4, cash-p0 | PASS |
| D transferencia bancaria | cash-services §4, cash-p0 método desactivado | PASS |
| E parcial | cash-p0 + financial-integrity/payment-concurrency | PASS |
| F varias cuotas | payment-concurrency + financial-integrity/frequency flows | PASS |
| G mora | P0-1 + SQL parity/late-fee flows | PASS |
| H DEFAULTED | P0-1 dirigido | PASS |
| I payoff | P0-1, doble payoff y último centavo | PASS |
| J receipt | cash-p0, receipt-cashier/PDF | PASS |
| K retry cobro | cash-p0 + payment-concurrency | PASS |
| L double-click | concurrente con misma clave, cash-services/cash-p0; guards UI saving/confirming inspeccionados | PASS backend; sin click E2E nuevo |
| M reverso | cash-services §4 incluye billete gastado y rollback de pago/recibo/cuotas/asiento; cash-p0 y accounting | PASS |
| N doble reverso | cash-p0 y guardas existentes | PASS |
| O cobro + reverso | payment-concurrency | PASS |
| P cobro + cierre | cash-p0 | PASS |
| Q arqueo exacto | cash-audits/services/vault-inventory-day | PASS |
| R faltante | cash-services/differences/cash-p0 | PASS |
| S sobrante | cash-differences/cash-p0 | PASS |
| T cierre | cash-services/vault-inventory-day | PASS |
| U doble cierre | cash-p0 submit concurrente/replay; estado terminal existente | PASS |
| V scope sucursal | cash-cashiers, RLS isolation matrix, collection-branch-scope | PASS |
| W tenant isolation | cash-p0, RLS coverage/matrix, cash-reconciliation | PASS |
| X RBAC | HTTP real 18 acciones + P0-1 HTTP 12 | PASS |
| Y accounting origin/reversal | cash-services/coverage/source-integrity/cash-p0 | PASS |
| Z report reconciliation | cash-p0 método/diferencias/reversos, breakdown existente | PASS en campos existentes |

| Validación final | Resultado |
|---|---|
| Focused Cash + Payments + recibos + P0-1 | 149/149 PASS; ejecución adicional 131/131 PASS; 149 y runner completo repetidos tras la última guarda |
| P0-2 propio | 18/18 (17 subcasos + raíz) dentro de runner completo |
| P0-1 dirigido | 21/21 PASS, ejecución dirigida independiente |
| Backend | 952 PASS, 155 SKIP JUSTIFICADO: 154 raíces PG ejecutadas aparte y 1 Dart sin proyecto |
| PostgreSQL completo | 447/447 PASS, cero skips; 429 de entrada + 18 nuevos |
| Frontend | 1106/1106 PASS ChromeHeadless; sin redesign |
| Integration/Authorization | PASS servicios PG reales; HTTP 18 Caja y12 P0-1 |
| Typechecks / builds producción | PASS backend y Angular app/spec/build |
| Migration integrity | PASS nueve casos backend + checksum baseline; sin archivos DB modificados |
| git diff --check | PASS, cierre documental incluido |
| Browser/bancos E2E | SKIP JUSTIFICADO: no ejecutados, sin cobros externos |

Se conservan logs en `/tmp/algocredito-cash-p0-evidence/`. La primera regresión
detectó que objetos JSONB ordenan claves de otra manera y el comparador nuevo
rechazaba denominaciones idénticas: se normalizaron campos, sin relajar
comparación. También hubo un timeout de fixture AlgoBack bajo carga, sin
cambios de ese módulo; la suite completa final aprobó 952. La expectativa
estática de reporte reversos se actualizó porque omitía sesiones abiertas.
No se presentan esas ejecuciones fallidas iniciales como PASS.

La revisión final añadió el caso de void después de gastar el billete del
cobro. La prueba en la caja asignada real de services §4 falló por ausencia
del rechazo esperado; sus escenarios dependientes fallaron en cascada. La
guarda localizada usa el neto recibido menos cambio por denominación y el
inventario bajo el lock existente. Tras corregir, services pasa 17/17 y
se repiten runner completo, backend y regresión P0-1. Se verifica que el
rechazo conserva pago/recibo CONFIRMED, paid_amount 100.00 y asiento POSTED.

## N. Pendientes

- P0/P1: ninguno demostrado abierto en este alcance local ejecutado.
- P2 heredados P0-1: explicit-any de reportes contables, fórmulas Number
  existentes, compatibilidad de workout histórico, undo comercial no definido;
  sin cambios especulativos.
- P2/compatibilidad: cierres históricos no guardan clave de submit; no se
  reescriben ni se inventa replay. Clave distinta no autoriza otro cierre.
- P2/producto: comprobante universal para movimientos no préstamo y
  reporte diario consolidado de todo ingreso/egreso manual son capacidades
  parciales, no motores que se reconstruyan ni features añadidas aquí.
- P2/documentación: carpeta Caja describe un corte histórico 131; estado
  vigente 145 y adiciones P0-2 están en contexto e informe actual.
- Dependencias externas: navegador completo, infraestructura productiva,
  banco/AlgoBack/3DS reales y bloqueos operacionales anteriores no se
  certifican ni se resuelven en esta auditoría funcional.
- No se inspeccionaron/repararon datos históricos de tenants reales.

## O. Veredicto

**READY FOR P0-3** para el dominio y escenarios locales ejecutados.
No es certificación de producción ni autorización de despliegue.

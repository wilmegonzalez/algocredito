# P0-4 — Validación financiera transversal

Fecha: 2026-10-04. Producto 1.3.12. Schema/baseline 145.
Alcance: ejecución local aislada, PostgreSQL 17.11, Node 24.18.0,
Angular 22.1.7 y Chrome Headless 154. Sin producción ni servicios externos.

**Resultado vigente P0-4.1: FINANCIAL CORE READY. F04-03 CORREGIDO.**
P0/P1 demostrados abiertos dentro del alcance local probado:0/0.
P0-1 21/21, P0-2 149/149, P0-3 200/200; Financial E2E31/31;
PostgreSQL493/493,0 FAIL,0 SKIP. El control contable permanece estricto.
Esto **no** significa READY FOR PRODUCTION.

Las secciones A–T conservan el diagnóstico y evidencia del corte inicial
P0-4, incluido el RED original25 PASS/2 FAIL y el descubrimiento F04-03.
La tabla de defectos y el veredicto se actualizan; el cierre vigente con
contrato, correcciones y ejecución final está en **V, P0-4.1 A–M**.
No interpretar los FAIL/BLOCKED históricos como resultado actual.

## A. Arquitectura financiera transversal

```text
Loans / loan_disbursements / installments
  loans.service + amortization.service existentes
       ↓
Payments / payment_allocations / snapshots
  payment-registration.service / payment-void.service
       ├─ Caja: payments.cash_session_id + cash_link_status
       │        denominaciones, movimientos independientes y ajustes de cierre
       ├─ payment_receipts: snapshot persistido del recibo
       ├─ audit_logs: acciones y actor existentes
       ↓
Accounting: accounting_events → accounting_event_components
       → accounting_journal_entries → accounting_journal_lines
       ↓
Reporting: Mayor / Balance de comprobación / Balance general / Resultados
       ↓
Reconciliación y cierre: accounting-close + preflight/guardas SQL existentes
```

Servicios reutilizados: `src/modules/loans/loans.service.ts`,
`loans/amortization.service.ts`, `payments/payment-registration.service.ts`,
`payments/payment-void.service.ts`, `cash/cash.service.ts`, servicios de bóveda,
custodia y entrega, `accounting/loan-accounting.repository.ts`,
`accounting/operational-accounting.service.ts`, `payroll/payroll.service.ts`,
`accounting-close/accounting-close.service.ts`,
`financial-reporting/financial-reporting.service.ts` y
`accounting/accounting.repository.ts`. Rutas expresadas respecto a `backend/`.

El cobro y su reparto, vínculo monetario de Caja, denominaciones cuando
corresponden, recibo, evento/asiento y auditoría se ejecutan con el mismo
cliente transaccional del repositorio. Una excepción DB aborta el conjunto.
La excepción contractual es la falta de mapeo: el cobro se conserva con un
evento completo `UNMAPPED`, visible y resoluble después; nunca se presenta
como `POSTED` ni se genera un asiento parcial.

Un cobro vinculado a jornada es fuente del esperado de Caja mediante
`payments.cash_session_id`, no exige insertar además un `cash_movements`
duplicado. Las entradas/salidas manuales sí usan esa tabla; el efectivo con
cajero asignado tiene además movimientos de denominaciones. Banco/control
contable y conciliación bancaria se usan según el productor existente, no
como un segundo motor de pagos.

Las fixtures crean cliente y préstamo aprobado como precondiciones; el
desembolso, calendario y todas las operaciones posteriores llaman servicios
reales. Los importes de originación de la fixture se calculan con
`generateSchedule`, no con otra fórmula. Nómina parte de una fixture ya
calculada; aprobación, devengo, cierre y pago bancario son reales. Esto no
certifica onboarding, cálculo completo de nómina ni interfaz de navegador.

## B. Correlación

| Entidad | ID/reference real | Downstream | Cardinalidad / idempotencia |
| --- | --- | --- | --- |
| Loan | `tenant_id`, `loans.id` | desembolso, cuotas, payments | múltiples cuotas/pagos; desembolso protegido por estado, lock y clave |
| Payment | `payments.id`, `loan_id`, `idempotency_key`, fingerprint | allocations, receipt, evento | una operación por clave compatible dentro del tenant |
| Allocation | `payment_id`, `installment_id`, snapshot de número | saldo/cuotas/cartera | N por pago; abono PRINCIPAL puede usar cuota NULL ya soportada |
| Cash | `cash_session_id`, `cash_register_id`, `cash_link_status` | esperado, denominaciones, cierre | el pago es una fuente monetaria; no un ingreso manual adicional |
| Receipt | `payment_id`, `receipt_number`, `snapshot` | consulta/impresión/anulación | un comprobante persistido por pago; se conserva al reversar |
| Cash movement | `id`, `source_type/source_id` cuando aplican | control contable/denominaciones | movimientos independientes, compensadores y referencias existentes |
| Event | `source_type`, `source_id`, `operation_type` | componentes/asiento/cola | origen original único; compensador enlaza `reversal_of_event_id` |
| Journal | `journal_entry_id`, `source_type/source_id`, `period_id` | líneas/Mayor/reporting | posting único permitido; reverso enlaza `reversal_of_entry_id` |
| Bank payout | gasto/período + clave de pago | bank account, asiento, conciliación | replay conserva el mismo ID y no devenga otra vez |
| Audit | `entity_id`, acción, actor, tenant, metadata | consulta `getEntryAudit` | rastro original + compensación; retries no añaden un segundo cobro |

No se agregó un sistema de correlación, recibos, auditoría o reconciliación.

## C. Invariantes E2E

1. Para nuevos cobros: `payment.amount = SUM(allocations.amount) = SUM(capital +
   interest + late_fee + charges + other)`, persistido y comprobado antes de
   contabilizar/emitir recibo. Se demostró también el rollback si una inserción
   de reparto desaparece silenciosamente.
2. `receipt.snapshot.amount = payment.amount`; original y recibo siguen
   existiendo después de `VOIDED`.
3. El efecto monetario CASH corresponde al importe recibido neto; las
   denominaciones lo demuestran en el circuito físico. **La equivalencia
   física NO se cumple en el circuito nominal: P1 abierto.**
4. TRANSFER no aumenta efectivo ni inventario de billetes; usa banco/control
   según el contrato actual.
5. Todo posting comprobado tiene SUM(debit) = SUM(credit), por moneda.
6. Componentes del evento y asiento suman el cobro; capital reduce cartera,
   interés/mora alimentan sus cuentas de ingreso; desembolso no es gasto.
7. Pago vinculado a Caja no añade otro posting por representar el mismo hecho.
8. Original + compensador dejan neto cero por cuenta para el pago anulado,
   conservan historia y no sobrescriben una operación posterior incompatible.
9. Mayor/Trial Balance/Balance Sheet/Income Statement se consultan desde los
   servicios del ledger, por fecha y moneda; no desde un total UI de Caja.
10. Tenant consistente en los vínculos: APIs/RLS rechazan IDs ajenos y una FK
    rechaza persistir pago A → préstamo B con SQLSTATE 23503.
11. Período cerrado rechaza reverso retroactivo sin tocar dinero/documentos.
12. Los controles nuevos convierten NUMERIC a centavos BigInt; no comparan
    dinero mediante floating point. 0.01 + 0.10 + 0.99 = 1.10 exactamente.

Estas invariantes se ejecutaron sobre fixtures nuevas. No constituyen una
certificación ni reparación retroactiva de datos productivos.

## D. Matriz A–Z

Todas las cantidades siguientes son DOP salvo V. D/C indica débito/crédito
del posting, no un segundo cobro. `—` significa que esa entidad no forma
parte del escenario, no un comprobante faltante. La matriz reutiliza pruebas
P0-2/P0-3 ejecutadas de nuevo para M/N; no duplica sus workflows.

| Caso / initial / operación | Loan | Payment / allocations | Cash/Bank | Receipt | Accounting / journal D=C | Audit | Final / resultado |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A. READY 200 → desembolsar BANK y CASH físico | ACTIVE; cuotas del motor actual | — | BANK -200; CASH físico entrega200→salida200 | no recibo de cobro aplicable | cartera200/control200 | desembolso y posting existentes | un desembolso; retry mismo ID. PASS |
| B. Cuota del préstamo 200 al 24% → pago exacto del remanente tras 50 | PAID | 156.02 = capital154 + interés2.02 | CASH +156.02 | 156.02 | D control156.02 / C cartera154 + ingreso2.02 | PAYMENT_RECEIVED + posting | cartera0; ingresos acumulados6.02. PASS monetario; P1 físico separado |
| C. ACTIVE200 al 24% → parcial50 | cartera154 | 50 = capital46 + interés4 | CASH +50 | 50 | D control50 / C cartera46 + ingreso4 | cobro + posting | cuota parcialmente cubierta; ingreso4. PASS monetario |
| D. Después de C → cubrir varias cuotas156.02 | dos cuotas cubiertas; PAID | reparto por cuota, suma156.02 | CASH total206.02 | 156.02 | D=C156.02 | cobro único | deuda exigible0. PASS monetario |
| E. ACTIVE200 → abono PRINCIPAL50 REDUCE_PAYMENT | calendario recalculado por motor vigente; cartera150 | allocation50 capital con installment NULL | CASH +50 | 50 | D control50 / C cartera50; ingreso0 | PRINCIPAL_PREPAYMENT + posting | reverso vuelve cartera200/CASH0. PASS, P0 corregido |
| F. Cuota vencida, regla fixture FLAT2 → pago10 | cartera196 | mora2 + interés4 + capital4 | CASH +10 | 10 | D10 / C cartera4 + ingresos6 | cobro/posting; void | después de void cartera200/ingreso0. PASS |
| G. Mismo préstamo DEFAULTED → cobrar10 | permite cobro según contrato | mismo reparto F | CASH +10 | 10 | D=C10 | cobro + posting | no se bloquea por tratar DEFAULTED como cerrado. PASS |
| H. Deuda normal hasta último importe156.02; escenarios payoff P0-1 | PAID/cartera0 | remanente completo, cargos/mora preservados por P0-1 | cobro único | importe íntegro | sin perdonar componentes exigibles | cobro/posting | payoff y dos payoff concurrentes pasan. PASS |
| I. Pago final156.02 → void | cartera vuelve154; saldo anterior restaurado | original VOIDED; allocations históricos retenidos | resta156.02, queda CASH50 | mismo recibo VOIDED | compensador; neto0 por cuenta para ese pago | original + PAYMENT_VOIDED + compensación | ingreso neto4, sin borrado. PASS |
| J. Pagos A50/B50 → void A | cartera100 inalterada | ambos CONFIRMED; intento409 | CASH100 sin cambios | ambos preservados | postings intactos | sin segundo hecho financiero | rechazo seguro con operación posterior. PASS |
| K. Gaveta con entrega200 → desembolsar200/cobrar100 con 1×100 | cartera100 | pago100/capital100 | denominaciones y esperado100 | 100 | D gaveta100 / C cartera100 | cobro + posting | inventario = control contable. PASS |
| L. BANK disb200 → TRANSFER100 | cartera100 |100/capital100| CASH0; banco -200→-100 |100| D banco100 / C cartera100 | cobro + posting + void | void deja banco-200/CASH0. PASS |
| M. Transferencias entre custodias/sucursales, suites vigentes | — | — | salida→tránsito→recepción/rechazo/reverso | documento de transferencia existente | origen y tramos reales; sin duplicar posting | transferencias y decisiones existentes | procedencia física, estados, carrera sobre fondos y tránsito válido/inexplicado comprobados. PASS |
| N. Esperado10 / declarado8 o12; custodio ±2000 | — | — | faltante/sobrante2 visible en informe; compensación de custodia2000 | expediente existente, no payment receipt | faltante D5900/C1108 2000; sobrante D1108/C4900 2000 | explicación/aprobación/compensación | libro e inventario de custodia0/0; no editar originales. PASS |
| O. Jornada física depositada→cerrar0; jornada nominal100→cierre operativo→cierre contable | cartera100 | pago previo íntegro | física0/control0; nominal esperado100/físico0 | original preservado | físico reconcilia; nominal control100 vs inventario0 | cierre operativo persistido | gaveta vacía PASS; nominal cierre contable409 CASH_RECONCILIATION_MISMATCH: FAIL P1 |
| P. Gaveta física100 → DEPOSIT100 a cuenta real | cartera100 intacta | pago origen100 intacto | gaveta100→0; banco-1000→-900 | recibo original100; documento de movimiento | D banco100 / C gaveta100 | movimiento/posting | bóveda800 + cartera100 + banco-900; ingreso0. PASS |
| Q. Gasto100 creado vía OA | — | — | sin salida aún | documento OA, no recibo préstamo | D gasto100 / C AP100 | productor OA vigente | resultados100/AP100. PASS |
| R. Pagar Q desde banco; repetir clave | — | bank payout100, mismo ID | banco -100 | documento de pago OA | D AP100 / C banco100 | pago OA vigente | gasto sigue100, AP0. PASS |
| S. Nómina calculada fixture50 → aprobación real → cierre operativo | — | — | sin desembolso de sueldo aún | período/items existentes | D gasto nómina50 / C AP50 | aprobación/cierre vigentes | gasto total150, AP50; cerrar nómina no paga. PASS |
| T. Nómina S → pago bancario50/retry | — | payout50, mismo ID | banco acumulado -150 | documento pago nómina | D AP50 / C banco50 | pago nómina vigente | AP0; banco conciliado: 2 líneas, difference0, RECONCILED. PASS |
| U. Cobro DOP50 y estados DOP | cartera150 | pago/allocs/recibo50 DOP | CASH50 DOP | moneda DOP | D=C50 DOP | cobro/posting | expense DOP0, sin sumar USD. PASS monetario |
| V. Gasto/pago USD3 por circuito soportado | sin crear préstamo USD no expuesto por originación | bank payout USD3 | banco USD -3; cuenta DOP rechaza422 | documento OA USD | devengo y pago D=C3 USD | OA/roles existentes | expense USD3 separado; sin FX. PASS |
| W. Seis retries concurrentes de pago100 | cartera100 | un pago/allocs100 | CASH100 una vez | un receipt100 | un evento/posting100 | un cobro auditado | una creación201; mismos IDs restantes. PASS |
| X. Misma clave anterior, amount99 | cartera100 sin cambios |409; original100 | CASH100 | original100 | no segundo evento | no segundo cobro | conflicto semántico, no falso éxito. PASS |
| Y. Dos pagos50/100; pago50+void50; cobro100+cierre | serialización coherente | ambos pagos distintos válidos; void200 o409 por orden | neto150; o50/100; cierre incluye o rechaza completo | sin pérdida/duplicación | saldos acordes al orden adquirido | hechos completos | interleavings seguros; carrera nominal no resuelve P1 O. PASS de concurrencia |
| Z. Tenant A altera IDs de B | APIs no modifican préstamoB |404, RLS invisible, FK23503 | sesiónB inaccessible; esperadoA1/B100 | receiptB invisible | eventB invisible; audit journalB404 | no efecto cruzado | aislamiento real y links protegidos. PASS |

Referencia principal: `test/postgres-financial-e2e.test.ts` (26 subcasos).
M: `postgres-cash-transfers`, `postgres-transfer-evidence`,
`postgres-provenance-and-leg-integrity`, `postgres-cash-leg-guards`,
`postgres-cash-transit-and-legacy`,
`postgres-cash-services` y casos contables de sucursales en la suite completa.
N: `postgres-cash-p0`, `postgres-cash-services`,
`postgres-accounting-audit-fixes` H3, ejecutados en esta fase.
P0-1 aporta payoff/workout/cargos; P0-3 aporta cierre/posting concurrente,
200 líneas y libros multimoneda. Ver Q para resultados y límites.

## E. Reconciliación

SQL de prueba consulta hechos persistidos, y además llama la reconciliación
de producción `closing.runReconciliation`; no se creó otro reconciliador.

| Check | Evidencia / resultado |
| --- | --- |
| Pago/reparto | SUM componentes=amount, cero mismatches en fixtures nuevas después de corregir PRINCIPAL |
| Pago/recibo | LEFT JOIN + importe snapshot; cero recibos obligatorios ausentes o incompatibles |
| Payment/event/journal | `trace` exige recibo/evento/posting por pago normal; UNMAPPED se valida aparte |
| Posting huérfano/desbalanceado | dashboard JOURNALS_WITHOUT_SOURCE/UNBALANCED sin ERROR; sumas persistidas comprobadas |
| Origen duplicado | group tenant/source/type/operation del original; cero duplicados; retries reales corroboran IDs únicos |
| Currency/link | journal/event misma moneda; payment/loan mismo tenant/moneda; cero mismatch en fixtures válidas |
| Reversal | neto por cuenta0, original retenido, snapshot de cierre inmutable y compensador único |
| Cartera | PORTFOLIO sin ERROR, incluyendo PRINCIPAL50 y su void; antes de la corrección faltaba allocation50 |
| Caja física | circuito con billetes PASS; circuito nominal detecta ERROR, inventario0/control100: P1 abierto |
| Legado/tránsito | suite previa preservada: legacy no regularizado sigue MISMATCH y tránsito sin transferencia explicativa sigue bloqueando |

Los escenarios nominales anotan el ERROR de CASH y no lo convierten en OK;
un caso de aceptación explícito falla al intentar cerrar el período. No hay
un PASS global de reconciliación ni una afirmación de cero inconsistencias
materiales para todos los caminos de Caja.

## F. Reversals

| Original | Reversal | Neto / historia / resultado |
| --- | --- | --- |
| Pago156.02 | void pago vigente | journal neto0 por cuenta; cartera154/CASH50; ingreso4; original y receipt VOIDED retenidos |
| PRINCIPAL50 | void + snapshot financiero existente | cartera200/CASH0/ingreso0; allocation original50 no desaparece |
| DEFAULTED10 | void | mora/interés/capital compensados, cartera200, ingresos0 |
| TRANSFER100 | void | CASH nunca cambia; banco regresa-200 |
| PagoA50 con B posterior | intento voidA |409 sin alterar recibos, cartera, Caja o diarios |
| Pago100/jornada cerrada | void permitido según contrato de Caja | snapshot de cierre idéntico; un `cash_post_closure_adjustments`; segundo void409 |
| Pago100/período contable cerrado | intento retroactivo | SQL ACCOUNTING_PERIOD_CLOSED; pago CONFIRMED/event POSTED/saldos intactos |
| Pago100/void con fallo de audit DB | transacción abortada y retry | sin compensador parcial; retry válido deja neto0 y ambos rastros |

No se implementó borrado físico ni reverso comercial directo de workout.
Los tests P0-1 de refinanciación aplicada, vínculo predecessor y protección
contra sobrescribir cambios posteriores pasan de nuevo.

## G. Concurrencia

| Escenario | Protección reutilizada | Resultado |
| --- | --- | --- |
| 6 retries de pago | advisory por tenant/clave, lock préstamo/sesión, unicidad existente | un pago/receipt/event/journal y un cobro auditado |
| Pago50 y100 | lock del préstamo y sesión; reparto dentro de transacción | sum150, cartera50, sin pérdida |
| Pago50 y void anterior50 | mismos locks/snapshots/dependencias temporales | void primero: neto50; pago primero: void409/neto100 |
| Pago100 y cierre | lock sesión y snapshot de esperado | observado cierre primero: CASH_SESSION_CLOSED y cero pagos; suite P0-2 prueba inclusión o rechazo completo |
| Dos payoff | P0-1/lock préstamo | deuda cerrada/cobrada una vez |
| Dos cierres / aperturas / transferencias | suites Cash vigentes/locks, claves y estados | P0-2 149/149; no segunda transición o salida sin fondos |
| Posting y cierre de período | guardas/locks contables reales | P0-3 posting/period-close y doble cierre verdes; sin bypass SQL |

No se garantiza qué solicitud obtiene el lock primero ni se presenta una
ejecución como un stress test de producción. Se comprueban estados finales
permitidos, rollback e interleavings observados/forzados en suites existentes.

## H. Idempotencia

| Evento | Key/origin | Igual payload | Payload diferente | Resultado |
| --- | --- | --- | --- | --- |
| Payment | clave tenant + fingerprint existente | mismo ID, 1 creación | amount100→99 devuelve409 | PASS |
| Disbursement | clave + estado/origen loan | mismo desembolso después de retry/fallo | protección P0-1 existente preservada | PASS de escenarios ejecutados |
| Receipt / cash link / event | payment/origen persistido | no nuevo comprobante ni segundo efecto | no creación independiente para el retry | PASS |
| Void | estado original y referencia compensatoria | segundo intento409, no otro compensador | no se acepta mutación histórica | PASS |
| Cash close/movement/transfer | claves y contenido existentes | mismo cierre/movimiento, un audit | conflicto semántico409 | PASS P0-2 |
| Expense/payroll bank payout | documento + clave | mismo ID, no doble gasto ni salida | contratos vigentes sin nuevos cambios | PASS igual payload; incompatibles según suites existentes |
| Manual journal | tenant/clave/contenido normalizado | reutiliza documento |409 | PASS P0-3 |

Timeout después del commit se representa mediante repetir la misma solicitud:
la recuperación de efectos se prueba; no se simuló caída de un banco ni un
timeout de un servicio externo. No se inventó transacción distribuida.

## I. Failure boundaries

| Boundary real | Clasificación | Evidencia |
| --- | --- | --- |
| Desembolso → journal_lines INSERT falla | ATOMIC / RETRYABLE | rollback READY, sin cuotas/desembolso/cartera; retry misma clave crea1 |
| Payment insert → cash_sessions UPDATE falla | ATOMIC / RETRYABLE | tablas/saldos iguales a snapshot previo; retry completo100 |
| Cash/allocations → journal_lines INSERT falla | ATOMIC / RETRYABLE | pago, reparto, Caja, receipt, event/journal/audit abortados juntos |
| Posting → payment_receipts INSERT falla | ATOMIC / RETRYABLE | no pago aplicado sin comprobante; retry conserva mismo contrato |
| Receipt → PAYMENT_RECEIVED audit INSERT falla | ATOMIC / RETRYABLE | sin efectos monetarios/documents parciales |
| Allocation INSERT suprimido silenciosamente | FAIL-CLOSED / ATOMIC | PAYMENT_ALLOCATION_MISMATCH409; pago0/CASH0/cartera200 |
| Mapeo INTEREST_INCOME desactivado | RETRYABLE / RECONCILED, eventual | pago/receipt100, evento UNMAPPED completo, journal NULL; dashboard WARNING; configuración restaurada+resolveUnmapped→POSTED una vez |
| Void → PAYMENT_VOIDED audit falla | ATOMIC / RETRYABLE | original CONFIRMED, sin compensador, CASH100; retry void→0 |
| Void retroactivo en período cerrado | FAIL-CLOSED | ACCOUNTING_PERIOD_CLOSED; origen/receipt/journal/saldos intactos |
| CASH nominal → cierre contable | FAIL-CLOSED pero contrato operacional incompatible | cierre bloquea CASH_RECONCILIATION_MISMATCH; P1 abierto, no se elimina control |

Las fallas se inyectaron con triggers tenant-specific exclusivamente en el
clúster desechable y se retiraron en `finally`. No se mockeó posting, Caja,
receipt ni PostgreSQL. No se dejaron triggers ni se creó migración de prueba.
La suite previa comprueba que UNMAPPED pendiente bloquea cierre cuando aplica;
su resolución es una operación posterior, no atomicidad eventual fingida.

## J. Reporting

| Informe real | Validación después de cobros/reversos/gastos/pagos |
| --- | --- |
| General Ledger | cuenta/fecha/moneda efectiva; cartera200→154→0→154; capital no es ingreso |
| Trial Balance legacy y Financial Reporting | débitos=créditos, por moneda, antes/después de void |
| Balance Sheet | `totals.current.difference = 0.00`, sin validaciones ERROR |
| Income Statement | parcial50: income4; final156.02: income total6.02; void final: income4; PRINCIPAL50: income0; mora10: income6→void0 |
| Gastos/nómina | devengo100+50=expense150; pagos150 cancelan AP, no reconocen otros150 de gasto |
| USD separado | expense USD3; expense DOP0 en fixture multimoneda; banco USD-3; ningún total mixto/FX |

Se comprobaron servicios contables/SQL, no screenshots de navegación E2E.
Balance contable no demuestra inventario físico correcto: el P1 sigue visible.

## K. Seguridad

- Tenant/RLS: `withTenant` con rol local NOBYPASSRLS; dos tenants reales,
  pago/loan/receipt/event/sesión/journal ajenos rechazados o invisibles.
- Relaciones: SQLSTATE23503 para pago tenantA que intenta préstamo tenantB;
  suites previas adicionales cubren cash movement/FKs/joins y FORCE RLS.
- Branch scope: suites branches, Cash participantes/sucursales y cartera
  P0-1 ejecutadas; no se añadió filtro frontend como control.
- RBAC: routers reales con sesión sintética consultiva; 12 acciones Loans,
  18 Caja y 52 Accounting bloqueadas, 82 en sus matrices. No se certifica
  login/DPoP externo mediante esa fixture de autenticación.
- IDOR: incluso propietario de A obtiene404 para sesión/préstamo/pago/asiento
  B; el owner no autoriza cruce de tenant.
- Auditoría: consulta de trail por journal verifica acción financiera y
  posting existentes; un retry no añade otro PAYMENT_RECEIVED/
  PRINCIPAL_PREPAYMENT. Original/void conservados.

No cambios de permisos, RLS, HMAC, DPoP, tokens, entitlements o endpoints
externos. Pruebas sintéticas sin PAN/CVC/Authorization/token real en evidencias.

## L. Defectos encontrados

| ID / prioridad | Estado | Reproducción / capa responsable |
| --- | --- | --- |
| F04-01 P0 | CORREGIDO | PRINCIPAL50 cobraba/emitía receipt/posteaba50 sin allocation: SUM0 vs pago50. Cartera/provisión basada en reparto podía seguir considerando ese capital vivo. `payment-registration.service` |
| F04-02 P1 | CORREGIDO | Cajero asignado con gaveta vacía esperaba/declaraba0, pero cierre exigía una denominación con cantidad positiva; imposible expresar conteo vacío. `cash.service.submit` |
| F04-03 P1 | CORREGIDO P0-4.1 (ver V) | Diagnóstico inicial: Propietario sin cajero asignado cobra CASH100 sin billetes, cierra esperado/declarado100; inventario físico0, control1105=100. Reporting CASH ERROR y closePeriod409/CASH_RECONCILIATION_MISMATCH |
| F04-04 P2 | OBSERVADO, sin cambio | Unit de worker-loop con espera muy corta falló bajo ejecución simultánea pesada; suite completa repetida953 PASS. Sensibilidad temporal de test heredado, no pérdida financiera demostrada |

F04-03 se reproduce tras corregir F04-01/F04-02 y restaurar byte por byte la
consulta de conciliación protegida P0-3. Contabilidad hace bien en impedir
un cierre físicamente inconsistente; el defecto es permitir una operación
nominal sin contrato compatible para completar ese circuito. No es dinero
perdido demostrado, por lo que se clasifica P1 operacional importante.

Una modificación solo del informe no cierra el defecto: la guarda SQL exige
inventario físico y la regularización legacy no cubre automáticamente pagos
SESSION_LINKED. No se inventaron billetes ni un asiento de ajuste; no se
relajó la guarda, cambió schema144 ni se convirtió el owner en bypass.

En el corte inicial: P0 abiertos0, P1 abiertos1. En P0-4.1:0/0 (ver V).

## M. Correcciones realizadas

| Archivo | Clasificación | Causa/cambio | Pruebas |
| --- | --- | --- | --- |
| `src/modules/payments/payment-registration.service.ts` | MEJORADO | Inserta allocation capital del abono parcial usando installment NULL ya soportado; añade igualdad de totales persistidos en centavos antes de accounting/receipt, con 409 estable al discrepar | red PRINCIPAL50/SUM0; anticipo/reverso; trigger suprime allocation; P0-1/P0-2/P0-3 |
| `src/modules/cash/cash.service.ts` | MEJORADO | Permite denominationLines vacías solo cuando CASH declarado0; siguen obligación de declaración, validación de inventario, suma, diferencias/snapshot y denominaciones para monto no cero | circuito físico entrega→disb→cobro→depósito→close0; close100 sin denominaciones sigue422 |
| `src/modules/loans/loan-amortization.repository.ts` | MEJORADO | Dependencia inmediata de F04-01: la consulta de movimientos a nivel préstamo excluía cualquier allocation y dejaba de mostrar el abono nuevo. Excluye solo reparto vinculado a cuota o número snapshot; mantiene abonos sin cuota y legado visible, sin duplicarlos | lectura real EXECUTION: movimiento50 una vez, después del void mismo movimiento VOIDED una vez; prueba red antes de ajustar consulta |
| `test/postgres-financial-e2e.test.ts` | NUEVO | No existía una suite única que correlacionara estas cadenas financieras y sus failure boundaries. Reutiliza fixtures/motores/servicios, no implementa negocio. 26 subcasos; aceptación P1 permanece fallando sin skip | 25 PASS, 2 FAIL incluyendo raíz; cero skips |
| `docs/FINANCIAL_CORE_P0_4_AUDIT.md` | NUEVO | Documento canónico P0-4, sin auditoría paralela | evidencia/matriz/alcance y BLOCKED |
| `../../docs/PROJECT_STATE.md`, `TESTING.md`, `INVARIANTS.md`, `DECISIONS.md`, `ARCHITECTURE.md` | MEJORADO | Adiciones de estado real, comando/skip, invariante persistida, decisión y error409; contenido previo conservado | preservación SHA/prefijo y diff check |

Sin cambios en frontend, SQL, baseline, migration, release, catálogo,
accounting.repository, workouts ni infraestructura durante esta fase.

Preservación: snapshot de entrada104 archivos dirty y HEAD
`3d9e2a76f7f7aa4197478eef377b7f260268d0eb`. Las tres fuentes solo recibieron los cambios localizados
anteriores (contenido previo reconstruido y SHA comprobado). Las cinco
adiciones globales conservan íntegro el prefijo de entrada. No se descartaron
cambios previos ni se hizo commit/push/tag/deploy.

## N. Regresión P0-1

**PASS 21/21, cero skips.** Redondeo flat, mora/deuda exigible, payoff con
cargos, último centavo, DEFAULTED, locks y orden temporal, snapshot/reversos,
rate changes, SOURCE_CHANGED409, refinanciación/predecessor y scope siguen
verdes. No otro schedule/payment engine ni cambio del orden de imputación:
cuota más antigua → mora → interés → cargos → capital.

## O. Regresión P0-2

**PASS 149/149, cero skips.** Caja/custodia/bóveda/entregas, arqueos,
compensaciones, recibos, idempotencia semántica, tránsito/procedencia física,
legacy no regularizado, transfers, sucursales, concurrency/close/void y
autorización se ejecutaron otra vez. El P1 transversal nuevo no estaba
cubierto por esa aceptación previa; no cambia su resultado histórico.

## P. Regresión P0-3

**PASS 200/200, cero skips.** Core/coverage/source-integrity, integración
préstamos/Caja/OA, close/year-close/adoption, journals/currency/manual replay,
bank reconciliation, payroll y financial reporting. La consulta Cash de P0-3
queda idéntica a la entrada; legado sin regularizar sigue reportándose.

## Q. Tests del corte inicial P0-4 (históricos; vigentes en V)

| Validación | Resultado ejecutado | Evidencia local |
| --- | --- | --- |
| Financial E2E focused | FAIL: 27 tests (26 subcasos + raíz), 25 PASS / 2 FAIL / 0 SKIP. Un único escenario P1 + fallo de raíz | acceptance-final.log |
| P0-1 | PASS 21/21, 0 SKIP | p01-final.log |
| P0-2 | PASS 149/149, 0 SKIP | p02-final.log |
| P0-3 | PASS 200/200, 0 SKIP | p03-final.log |
| Backend | PASS 953; 0 FAIL; 157 SKIP justificados de esta ejecución unitaria | backend-retry-final.log |
| PostgreSQL completo | FAIL: 489 tests en 98 archivos; 487 PASS / 2 FAIL / 0 SKIP. Mismo único P1; resto verde | postgres-acceptance-final.log |
| Frontend | PASS 1108/1108, Chrome Headless154 | frontend-final.log |
| Integration | PASS cadenas reales focalizadas, rollback/retry/reversal e integración previa; cierre nominal/contable FAIL P1 | focused + complete PG |
| Authorization | PASS matrices HTTP Loans12/Cash18/Accounting52 sobre routers reales | logs regresión + backend |
| Typechecks | PASS backend tsc; frontend app/spec | backend-build-final.log; frontend-types-final.log |
| Builds | PASS backend y frontend producción | backend-build-final.log; frontend-build-final.log |
| Migration integrity | PASS tests de huellas/registro/inmutabilidad en backend y baseline real145 en PG | backend-retry-final.log; complete PG |
| git diff --check | PASS al cierre | comprobación final registrada junto con preservación |

489 = 462 de la suite previa + 27 del archivo P0-4; no se suman las
regresiones focalizadas de nuevo porque se solapan. Los dos FAIL no son dos
defectos distintos: una aceptación falla y Node marca también su contenedor.
Los 157 SKIP del backend: 156 raíces PostgreSQL deshabilitadas en la pasada
unitaria, todas habilitadas en la suite DB aparte, y 1 revisión Dart sin
proyecto móvil en este checkout. Cero skips en la suite PostgreSQL real.

Se conserva el resultado inicial del backend (un fallo temporal worker-loop
bajo carga) y la repetición completa953 PASS; no se modificó el worker ni se
ocultó el fallo inicial. El build inicial detectó acceso posiblemente
undefined a `rows[0]` de la guarda nueva; corregido mediante comprobar
`persistedTotals` antes del acceso, y build repetido PASS.

Comandos canónicos reproducibles, desde el repositorio:

```sh
bash deployment/tests/postgres-complete.test.sh
cd backend
npm run test:build
npm run build
```

Desde `frontend/`:

```sh
npm test -- --watch=false --browsers=ChromeHeadless
npm run typecheck
npm run typecheck:spec
npm run build -- --configuration production
```

El runner PG crea y elimina un clúster loopback desechable, verifica baseline
y emplea NOBYPASSRLS; no lee `.env` ni usa la DB instalada. El comando
completo devuelve error mientras siga F04-03. La pasada focalizada usa la
misma preparación aislada con solo `test/postgres-financial-e2e.test.ts`.
Logs de esta ejecución en `/tmp/algocredito-financial-p0-4-evidence/`;
temporales, sin datos productivos, resumidos de forma duradera aquí.

SKIP JUSTIFICADO: E2E de navegador para toda la matriz, bancos/AlgoBack/3DS,
certificación operacional/backup real/VM/ClamAV/release externo y auditoría
de datos históricos de producción. No se convierten en PASS ni se reabren
como refactors de esta fase. Shell/deployment no cambiaron aquí.

## R. Schema

Antes145 → después145. Sin migración, SQL funcional o baseline nuevos.
El modelo nullable de allocation ya existe; la corrección lo reutiliza.
Migraciones publicadas intactas. Un futuro cambio probado de la política
SQL de cierre requiere la siguiente versión additive, preflight/verify y
tests; no editar144/145 por conveniencia.

## S. Pendientes del corte inicial P0-4 (resolución en V)

- **P0:** ninguno demostrado abierto en el alcance local probado.
- **P1:** F04-03, definir/cerrar de forma compatible el circuito CASH sin
  cajero asignado: operación nominal, tratamiento del inventario físico,
  reconciliación/cierre y manejo de historia. Reproducido, no externo.
  Criterio de cierre: test de aceptación nominal/contable verde sin ocultar
  discrepancia, sin inventar efectivo y conservando tránsito/legacy/cierres.
- **P2:** sensibilidad temporal de test worker-loop; Number residual con
  normalización existente, workouts históricos ambiguos409, reverso
  comercial de workout/anulación de condonaciones sin contrato completo,
  explicit-any/DTO/UX read-only y FK histórica NOT VALID ya documentados.
- **Dependencias externas:** certificación operacional pendiente según
  PROJECT_STATE, artefacto limpio/release commit, backup operativo real,
  VM/ClamAV equivalente producción y E2E bancos/AlgoBack/3DS. No desplegados.

Los abonos PRINCIPAL históricos que pudieron generarse sin allocations no
se backfillearon. No se accedió a datos reales para afirmar que existan o
cuantificarlos. Antes de release aplicar la reconciliación vigente al conjunto
autorizado; una reparación de datos debe tener evidencia y contrato propios,
sin fabricar cuotas ni editar historia financiera.

## T. Riesgo residual

UNMAPPED separa la conservación del hecho de su posting: el cobro puede
estar confirmado sin journal temporalmente. Se preserva cola/evento íntegro,
visibilidad y guardas de cierre; una tarea posterior resuelve configuración
y posting sin cobrar otra vez. No se afirma consistencia instantánea para
ese boundary eventual.

Caja vinculada a pago y su importe nominal son consistentes monetariamente,
pero no siempre materializan inventario de billetes. Una consulta que sume
nominal al físico podría ocultar procedencia no acreditada y seguiría
contradiciendo la guarda SQL. Por eso F04-03 bloquea el veredicto.

No se certifican datos históricos productivos, aislamiento de sistemas
externos, stress bajo carga productiva ni entrega efectiva bancaria. Los
tests usan fixtures/sesión sintética y triggers aislados; no prueban login
completo, autorizaciones de un banco ni fallas distribuidas. TOCTOU externo
de billing permanece separado. Financial readiness tampoco equivale a
production readiness.

## U. VEREDICTO VIGENTE

**FINANCIAL CORE READY**

F04-03 CORREGIDO por el contrato físico existente, sin debilitar Accounting,
fabricar denominaciones ni reparar historia. P0-1/P0-2/P0-3, Financial E2E
y PostgreSQL completo PASS. No significa READY FOR PRODUCTION.
Sin commit, push, tag o deploy. Evidencia detallada en V.

## V. Cierre F04-03 — P0-4.1

Fecha2026-10-04. Producto1.3.12/schema145. Ejecución local aislada.
Se conserva RED inicial en `/tmp/algocredito-p04-1-evidence/red.log`.

### A. Causa raíz

`resolvePaymentCashContext` admitía sesión del owner sin cajero asignado
correctamente. `postPayments` vinculaba el pago a esa sesión y su esperado
sumaba100, pero escribir `PAYMENT_RECEIVED/PAYMENT_CHANGE` dependía de
`assignedCashierForRegister`. Sin assignment, no había movimiento físico.
`submit` también limitaba a esa asignación la exigencia de desglose; un
importe manual100 no acreditaba ninguna unidad del libro.

Por eso esperaba100/declaraba100/physical0/control100. La reconciliación
SQL y de servicios detectaba exactamente lo correcto. El cierre retorna
409 `ACCOUNTING_PERIOD_CLOSE_BLOCKED` con blocker
`CASH_RECONCILIATION_MISMATCH` en `details.preflight.blockers`.
No se cambió ninguno de esos controles.

### B. Contrato existente encontrado (respuestas A–G)

| Concepto | Contrato/evidencia existente |
| --- | --- |
| Owner | Rol/permisos habilitan operar su propia sesión. No prueban existencia de billetes. ADR-002 reconoce owner sin assignment; openSession permite responsable activo y opening0 |
| Session owner / responsible | `cash_sessions.responsible_user_id` persistido e inmutable: responde por la gaveta. Es el custodio físico elegido por `addMovement` y reversos ya existentes |
| Cashier assigned | Asignación dated en `cash_register_assignments`; no deriva del rol. Habilita entregas, vigencias y secuencias. No cambia responsable de una sesión existente |
| Custodian | En gaveta, el responsable de sesión; en oficial, `cash_officer_custodies`; en bóveda, libro y día de vault. Se conservan esas identidades y cadena de custodia |
| Register owner | No hay un propietario persistido independiente de register equivalente a responsible. Register identifica contenedor, sucursal y moneda |
| Denominations | Catálogo `currency_denominations`; libro append-only `cash_denomination_movements` y líneas originales del cobro. No se crea billete ni denominación nueva |

A/B: responsible representa custodia de gaveta; owner/cashier/official no
son conceptos intercambiables. C: la entrega confirmada, cobro recibido y
cambio, movimientos, desembolsos, reversos, transferencias y compensaciones
explícitas son productores físicos existentes. D: la excepción descrita
en ADR-002 punto5 omitía denominaciones para pagos owner. E: sí puede recibir
CASH sin assignment, pero su gaveta debe acreditar unidades reales. F:
reutiliza recibido/cambio y el mismo libro, ligado a responsible. G: si no
se dispone del desglose, se rechaza dentro de la transacción de Payments,
antes de INSERT payment, reparto, posting, recibo o auditoría exitosa.

Declarado antes podía ser un número manual en esa ruta; ahora submit exige
conteo por denominaciones para toda gaveta con importe no cero. El conteo
es declaración física del usuario, comparada con inventario derivado del
libro; **no** inserta recibido ni sustituye el inventario. Declared0 admite
líneas vacías y conserva diferencias explícitas, como exige F04-02.

### C. Decisión

**Opción B del contrato existente**, sin tercer modelo. ADR-015 reemplaza
solo la excepción nominal de ADR-002 punto5, que la reproducción probó
incompatible con los controles físicos posteriores. El responsable actual
custodia la gaveta, tenga o no nombramiento de cajero. No se asigna un
cajero implícito, no se usa OWNER como bypass y no se suman nominales al libro.

CASH sin recibido falla con el código existente422
`CASH_DENOMINATION_REQUIRED`. Con desglose, recibido−cambio coincide
exactamente con el pago en centavos. Una salida exige disponibilidad de
cada denominación. TRANSFER/BANK, depósitos y payouts conservan sus contratos;
CASH directo con módulo físico apagado sigue el contrato previo separado.

DOP conserva su catálogo existente, cuya menor denominación activa es1.
Los fixtures de importes fraccionarios .01/.10/.99 y el remanente156.02
usan método bancario soportado; no se redondea deuda ni inventan monedas
DOP. La matriz mantiene pago parcial CASH50 y el circuito físico completo.
El helper `physicalCashLines` declara únicamente tender sintético de
fixtures a partir del catálogo real; no existe autocompletado productivo.

### D. Corrección por archivo

Rutas respecto a raíz del repositorio. Todas las fuentes de negocio son
**MEJORADO** sobre mecanismos existentes; no hay nuevo motor, tabla ni API.

| Archivo | Cambio localizado | Razón/invariante |
| --- | --- | --- |
| `backend/src/modules/cash/cash-payment-link.service.ts` | Contexto interno obtiene `custodianUserId` desde responsible bajo lock de sesión | No derivar custodia de assignment mutable ni del navegador |
| `backend/src/modules/payments/payment-registration.service.ts` | Guarda de recibido antes del INSERT; denomina para el responsable bloqueado; secuencia solo cuando assignment pertenece a ese responsable | Nominal y físico se escriben juntos; fingerprints y reparto P0-1/P0-4 conservados |
| `backend/src/modules/cash/cash.service.ts` | addMovement exige líneas para toda gaveta; submit valida conteo owner también, preservando0 vacío | Ni movimientos owner nominales ni declaración manual sustituyen inventario |
| `backend/src/modules/cash/cash-disbursement.service.ts` | Verifica disponibilidad/importe y escribe OUT también para owner | Un desembolso posterior no vuelve a separar nominal y físico |
| `backend/src/modules/payments/payment-void.service.ts` | Compensa notas originales disponibles aun después de cierre operativo, con fecha efectiva del reverso | Reproducción adicional: el camino antiguo bajaba control y retenía físico100; snapshot y ajuste de cierre siguen intactos |
| `frontend/src/app/features/payments/domain/payments-page.types.ts` | Expone los dos arrays existentes de backend | Enviar recibido/cambio sin identidad de custodio |
| `frontend/src/app/features/payments/pages/payments.page.ts` y `.html` | Consulta DenominationsApiService existente, borra desglose al cambiar contexto y pasa catálogo al diálogo | Camino válido de cobro; error útil/retry si catálogo falla |
| `frontend/src/app/features/payments/components/payment-form-dialog.component.ts` y `.html` | Reutiliza CashDenominationGrid; cantidades iniciales0, recibido/cambio explícitos y botón bloqueado al descuadrar en FULL/QUICK | UX refleja backend, sin fabricar billetes ni seguridad basada en ocultar |
| `backend/test/helpers/cash-fixture.ts` | Helper de tender/conteo sintético con catálogo existente | Solo precondición de test; rechaza cantidades no representables |
| `backend/test/postgres-cash-disbursement.test.ts` | Fondo inicial de fixture lleva unidades explícitas del catálogo | Un nominal de test no equivale a billetes disponibles |
| `backend/test/postgres-cash-p0.test.ts` | Fixtures válidas declaran recibido, movimientos y conteos físicos | Conserva las149 verificaciones, sin eliminar negativas |
| `backend/test/postgres-financial-e2e.test.ts` | Mantiene F04-03 y añade cuatro escenarios de cambio, assignment/movimiento concurrentes y legado |30 subcasos + raíz, todos habilitados; no excluye el RED original |
| `frontend/src/app/features/payments/components/payment-components.spec.ts` | Conteo explícito, cambio, modo rápido, reset sin autofill y BANK sin billetes | Flujo productivo reutilizado verificable |
| `frontend/src/app/features/payments/pages/payments.page.spec.ts` | Fixture de catálogo existente | Pruebas del contenedor sin acceso externo |

**REUTILIZADO:** catálogo/cuadrícula, custodio responsible, locks, libro,
recibos, idempotencia, excepciones, reparto, compensación, Accounting/RBAC/RLS.
**NUEVO:** ADR-015 y cuatro subcasos de aceptación, porque no existían pruebas
de owner físico que cubrieran esas fronteras. No son capacidades paralelas.

Documentación actualizada: este informe canónico, cash INVARIANTS,
TEST_TRACEABILITY, ERROR_CATALOG y registro de ADRs; ADR-002 solo marca
reemplazada su excepción. PROJECT_STATE/ARCHITECTURE/DECISIONS/INVARIANTS/
TESTING reflejan contrato y resultados, no nueva auditoría P0-4.

### E. Atomicidad e idempotencia

Rechazo inicial y retry misma key sin recibido: Loan/cartera sin cambio,
Payment0, allocations0, receipt0, expected0, physical0, nuevo evento0,
journal0 y auditoría de éxito0. El test compara conteos reales de todas
esas tablas antes/después, además de expected/control/cartera. ID de
denominación desconocido y suma incorrecta abortan toda la transacción.

El rechazo no consume la key: el mismo request financiero y key, al añadir
legítimamente billetes reales, se registra una vez. No se cambian los
fingerprints financieros existentes. Repetición de un cobro registrado
retorna el hecho original sin nuevas notas/allocations/receipt/posting.
El mismo key con importe distinto mantiene409, probado por W/X existentes.
Se mantienen las seis repeticiones concurrentes y fallos inducidos de
posting, recibo, allocation y audit con rollback/retry completos.

### F. Reconciliación física (aceptación real)

| Operación | Expected | Declared | Physical | Accounting control1105 |
| --- | --- | --- | --- | --- |
| Intento owner CASH100 sin recibido |0| No cierre necesario |0|0|
| Mismo key con billete real100; owner sin assignment; cierre válido |100|100, derivado de notas declaradas |100|100|
| Cobro100 con recibido200/cambio100 sobre fondo100 |200| Conteo posterior independiente |200|200|
| Depósito de todo el saldo a banco, cierre0 |0|0, líneas vacías |0|0|
| Void permitido tras cierre con billetes aún disponibles |0 neto del pago | Snapshot100 conservado; ajuste compensatorio trazable |0 neto del pago |0 neto del pago |
| Legado SESSION_LINKED nominal100 sembrado |100| No se fabrica conteo |0|100: mismatch conserva bloqueo |

El escenario principal cierra también el período contable real y verifica
status CLOSED. La reconciliación CASH es obligatoria en el helper común de
la matriz; ningún escenario exitoso tolera CASH ERROR. El test histórico
negativo verifica específicamente blocker CASH_RECONCILIATION_MISMATCH,
no simplemente cualquier409.

### G. Historia

No se reparan filas antiguas ni se accede a producción. Una fixture
histórica explícita SESSION_LINKED100 sin notas, sembrada solo como
precondición, sigue expected100/control100/physical0 y bloquea cierre.
RunReconciliation/closePeriod no añaden inventario ni ajustes. Reverso
nuevo usa exclusivamente notas originales disponibles; si ya se depositaron,
rechaza íntegramente, conservando pago confirmado y snapshot. El libro
histórico y sus guardas append-only permanecen.

### H. Concurrencia

| Escenario PostgreSQL real | Resultado |
| --- | --- |
| Assignment creado mientras CASH llega | Payment completo; responsible original y todas las notas siguen al owner |
| Retirada de assignment + CASH | Retirada409 por sesión activa, CASH completo, sin cambio de custodia |
| CASH + close | Serialización existente: cobro íntegro incluido/ajustado según política o rechazado CASH_SESSION_CLOSED; nunca medio hecho |
| Dos CASH distintos | Ambos hechos completos y expected/physical/control150; no pérdida de saldo |
| CASH + depósito de denominaciones | Saldo100 físico/nominal/control; ambos hechos trazables bajo lock de sesión |
| Pago + reverso | Orden financiero P0-1 preservado: reverso completo o409; nunca sobrescribe pago posterior |
| Seis retries | Un solo Payment/Allocation/Receipt/posting e inventario, distintos términos409 |

Loan FOR UPDATE y session FOR UPDATE existentes fijan el orden operativo.
Movimientos y cierre bloquean esa misma sesión. La mejora no cambia nivel
de aislamiento, no afirma una transacción distribuida ni simula billetes.
La serialización local se demuestra en esos escenarios, no certifica stress
ni concurrencia de infraestructura productiva.

### I. Regresiones

P0-1 **21/21 PASS**, P0-2 **149/149 PASS**, P0-3 **200/200 PASS**;
P0-4 **31/31 PASS**. Reparto antigua→mora→interés→cargos→capital,
snapshots, payoff/DEFAULTED, workouts/SOURCE_CHANGED409, reversos,
locks/idempotencia, tenant/RLS/branch scope y Accounting se conservan.
No sumar estos conteos solapados al total PostgreSQL.

### J. Tests y límites de evidencia

Logs locales: `/tmp/algocredito-p04-1-evidence/`, temporales y sintéticos.
Resultados resumidos aquí para evidencia duradera.

| Validación | Resultado final | Log |
| --- | --- | --- |
| Financial E2E | PASS31/31,0 FAIL,0 SKIP; también incluido completo | directed-acceptance.log / postgres-acceptance-final.log |
| P0-1 | PASS21/21,0 SKIP | p01-final.log |
| P0-2 | PASS149/149,0 SKIP | cash-second.log |
| P0-3 | PASS200/200,0 SKIP | p03-final.log |
| Backend completo | PASS953,0 FAIL,157 SKIP justificados | backend-final.log |
| PostgreSQL completo | PASS493/493,98 archivos,0 FAIL,0 SKIP | postgres-acceptance-final.log |
| Frontend completo | PASS1109/1109 Chrome Headless154 | frontend-acceptance-final.log |
| Authorization | PASS Loans12/Cash18/Accounting52 acciones críticas en routers reales | cash-second.log / p03-final.log / authorization-migration-final.log |
| Typechecks | PASS tsc backend y frontend app/spec | backend-build-final.log / ejecución frontend app/spec |
| Production builds | PASS backend y frontend | backend-build-final.log / frontend-build-acceptance.log |
| Migration integrity | PASS9 tests; baseline145 checksum/restore y suites de schema/RLS reales | authorization-migration-final.log / PG completo |
| git diff --check | PASS final | final-checks.log |
| Arquitectura frontend adicional | FAIL heredado: financial-reporting.models.ts:36 explicit-any, byte idéntico a HEAD; no causado por P0-4.1 | frontend-verify.log |

493 = 462 anteriores a P0-4 +31 (30 subcasos+raíz). Los dos FAIL iniciales
se eliminan resolviendo F04-03; además hay cuatro casos nuevos. No se
ocultan los157 skips de la pasada unitaria:156 raíces PG se habilitan en
la suite DB completa;1 revisión Dart carece de proyecto móvil. PostgreSQL
real tiene0 SKIP. Arquitectura adicional FAIL sigue deuda P2 explicit-any
ya conocida; no se presenta npm verify como PASS ni se refactoriza Accounting
fuera de alcance. Checks de entitlements de frontend PASS.

No se ejecutó navegador E2E completo, producción, bancos/AlgoBack/3DS,
backup operativo real ni certificación VM/ClamAV. Tampoco es una afirmación
sobre datos históricos productivos. No se reemplaza evidencia runtime por
inspección estática. Conservados los RED intermedios y correcciones de
fixtures sin relajar expectativas, controles o guardas.

### K. Schema y fuentes protegidas

Antes145 → después145. **No migration**. Producto1.3.12 y HEAD permanecen.
No se modifica database, baseline, checksum,144/145, Accounting ni workouts.
Se preservan los106 archivos dirty de entrada: los cambios intencionales
se limitan a fuentes/fixtures documentadas y contexto canónico; el resto
conserva SHA-256 de entrada. Comparación final registrada en final-checks.log.
No se descartan cambios previos ni se hace commit/push/tag/deploy.

### L. Pendientes

- P0:0 demostrados abiertos dentro del alcance local probado.
- P1:0 demostrados abiertos dentro del alcance local probado. F04-03 CORREGIDO.
- P2: explicit-any heredado y sensibilidad temporal worker-loop; Number
  normalizado residual, contratos incompletos de workout/condonaciones,
  DTO/UX read-only y FK histórica NOT VALID previamente documentados.
- Externos: certificación operacional de producción, release commit/artefacto
  reproducible, backup operativo real y VM/ClamAV, E2E de navegador/bancos/
  AlgoBack/3DS; siguen separados y no obtienen PASS de esta validación.

### M. Veredicto

**FINANCIAL CORE READY**

P0 abiertos0, P1 abiertos0 dentro del alcance probado. Financial E2E y
PostgreSQL completo PASS; P0-1/P0-2/P0-3 PASS. Contabilidad sigue bloqueando
historia inconsistente y no se inventa efectivo. **No significa READY FOR
PRODUCTION.** Sin commit, push, tag ni deploy.

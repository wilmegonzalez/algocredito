# Reporting — auditoría de reportes financieros y operativos (1.3.16)

Fecha: 2026-10-07. Producto 1.3.16, schema 146 (sin cambios). Baseline de
entrada posterior a DIS-01 (corregido y recertificado). No se creó motor de
reportes, exportación ni PDF. **Financial Core: PROTECTED; DIS-01:
PRESERVED; semántica financiera modificada: NO.**

## A. Baseline

- Schema 146; `EXPECTED_SCHEMA_VERSION` 146; sin migración nueva.
- Entrada: PostgreSQL 638/638; frontend 1178/1178; backend 964 PASS, 3 FAIL
  (PDF de la tarea visual paralela), 165 skips.
- DIS-01: corregido y recertificado; no se tocó.

## B. Inventario

| Superficie | Implementación | Cantidad |
| --- | --- | --- |
| Reportes detallados paginados | `reports` (`report-catalog`, `reports.repository`) — `/reports/:code`, export PDF/XLSX | 33 (LOANS 10, COLLECTIONS 4, PAYMENTS 1, CLIENTS 3, OPERATIONS 5, CASH 2, PAYROLL 8) |
| Resumen general | `/reports` y `/reports/export` (CSV/PDF): cartera, cobros, flujo, estados, cobradores, morosos, próximos, anulaciones — por moneda | 1 |
| Exportaciones de datos | `exports` (`export-catalog`): CLIENTS, LOANS, PAYMENTS, OVERDUE_INSTALLMENTS, PAYMENT_PROMISES, DISBURSEMENTS, USERS, RECONCILIATION_FINDINGS | 8 |
| Estados financieros | `financial-reporting` (diario asentado, una moneda por estado; protegido) | 5 rutas |
| Dashboards | `/dashboard` (KPIs por moneda), inicio (`home`), centro operativo, bandeja | 4 |
| PDFs con motor compartido | `shared/modern-pdf` (reportes, amortización, contratos, workouts, nómina) | 5 consumidores |
| Otros | aging (`portfolio-aging`), tasas (`portfolio-rates`), resumen diario de caja (CSV) | 3 |

## C. Existing-first

- Reutilizado: catálogo, consultas, `LIVE_LOAN_STATUSES_SQL`, `csvCell` de
  `exports/export-catalog`, `modern-pdf`, RLS de tenant y sucursal, alcance
  de cartera.
- Extendido: `runDetailedQuery`/`unpackRows` (totales por moneda y conteo
  fuera de rango con la misma consulta sin página), columnas exportadas.
- Corregido: REP-01 a REP-05 (ver V).
- Nuevo: pruebas `postgres-reporting-integrity` y `report-export-csv`.

## D. Matriz de reportes

Fuente común: cartera = `loans` + `schedulePaidByLoanSql`; vencido = cuotas
activas impagas con `due_date` < fecha operativa; cobros = `payments`
CONFIRMED; desembolsos = `loan_disbursements`; caja = `cash_movements`/
sesiones; contabilidad = líneas POSTING. Alcance: tenant (RLS), sucursal
(RLS 043 + filtro), cartera asignada. Filas y conteo salen de la misma
consulta (`COUNT(*) OVER()`); el total también, ahora por moneda.

| Reporte | Totales | Estado | Gap | Prioridad |
| --- | --- | --- | --- | --- |
| LOANS, PORTFOLIO, ENDING_SOON, COMPLETED_LOANS | saldo por moneda | CORREGIDO (REP-08, sección AF) | — | — |
| OVERDUE_LOANS | saldo por moneda | CORREGIDO (REP-02) | — | — |
| INSTALLMENTS | pendiente por moneda | PARCIAL | lista cuotas de préstamos sustituidos (histórico) | P3 |
| COLLECTION_PROJECTION | pendiente por moneda | CORREGIDO (REP-02) | — | — |
| AGING_BALANCE | por tramo y moneda | CORREGIDO (REP-02) | tramos fijos del reporte ≠ tramos configurables del módulo de aging (otra métrica) | P3 |
| PRINCIPAL_PREPAYMENTS, PAYMENTS_RECEIVED, COLLECTIONS_PERIOD/MONTHLY | cobrado por moneda | FUNCIONA (CONFIRMED) | — | — |
| PORTFOLIO_BY_COLLECTOR | cobrado y vencido por cobrador y moneda | CORREGIDO (REP-07, sección AC) | — | — |
| PAYMENT_PROMISES | prometido por moneda | FUNCIONA | — | — |
| CLIENTS / ACTIVE / DELINQUENT | saldo por moneda | CORREGIDO vencido (REP-02) y moneda (REP-09, sección AG) | una fila por cliente y moneda (contrato, no defecto) | — |
| DAILY_CASH_FLOW, MOVEMENTS | neto por moneda | FUNCIONA (CONFIRMED, solo desembolso real) | — | — |
| DISBURSEMENTS | bruto/reversos/neto externo e interno por moneda | CORREGIDO — OPCIÓN C (DIS-03) | — | — |
| OPERATIONAL_SUMMARY | por fila y moneda | CORREGIDO (REP-02/REP-03) | — | — |
| GENERAL_BALANCE (comprobación) | débitos/créditos por moneda | FUNCIONA (filas por moneda; total corregido) | — | — |
| CASH_REGISTERS | saldo por moneda | FUNCIONA (POSTED) | — | — |
| CASH_MOVEMENTS | neto por moneda | CORREGIDO (REP-06, sección AB) | libro histórico de eventos: original en su fecha y reverso como evento compensatorio en la suya | — |
| Nómina (8) | por período/concepto | FUNCIONA | sin columna de moneda en exportación de una sola moneda | P3 |

## E. Autoridades financieras

- Loans: saldo `total_payable − pagado` con `schedulePaidByLoanSql`; vivos =
  `LIVE_LOAN_STATUSES` (DISBURSED, ACTIVE, DEFAULTED).
- Payments: CONFIRMED; desglose del resumen desde el snapshot del recibo
  (allocations), no redistribuido.
- Collections: vencido por cuotas; MORA ≠ DEFAULTED (preservado).
- Cash: movimientos POSTED y sesiones; sin cambios.
- Accounting: líneas POSTING del diario; estados financieros en su módulo.
- Disbursement: `loan_disbursements` (status, origin) y `financial_reversals`.
- Workouts: origen CANCELED; resultante con desembolso interno
  (`WORKOUT_RESTRUCTURE_INTERNAL`, método `INTERNAL`).
- Charge-offs: Accounting; ningún reporte operativo los infiere del estado
  del préstamo (visibilidad sigue como gap P3).

## F. Multimoneda

- Revisadas: las 15 agregaciones `SUM(...) OVER()` de reportes detallados, el
  resumen general (ya por moneda), el dashboard (ya por moneda), exportaciones
  (sin totales) y estados financieros (una moneda por estado).
- Contrato: la moneda de la empresa puede cambiar y aplica a préstamos nuevos
  (`currencyAppliesTo: NEW_LOANS_ONLY`), así que una cartera con DOP y USD es
  real.
- Defecto REP-01: el total sumaba todas las monedas y se etiquetaba con la
  moneda de la primera fila (RED: desembolsos 2500 «DOP» = 2000 DOP + 500
  USD; préstamos 3410 «USD»). Ahora: una moneda → `Total` con su moneda; varias
  → `Total DOP`, `Total USD` del resultado completo (no de la página), con la
  misma consulta sin página. Sin FX.
- REP-03: «Cartera vencida» del resumen de operaciones sumaba todas las monedas
  con la moneda de la empresa; ahora una fila por moneda.
- Exportación: PDF/XLSX añaden la columna Moneda cuando hay varias monedas o
  una distinta de la de la empresa (la pantalla ya formateaba por fila).

## G. DIS-03

- Previous behavior: total `SUM(loan.principal)` de todas las filas.
- Rows: una fila por desembolso: CONFIRMED y REVERSED (la descripción del
  catálogo dice «confirmados y reversados»), real (CASH/TRANSFER/CHECK) e
  interno de reestructuración; el reversado sigue como fila con su estado.
- Currency behavior: mezclaba monedas → **CORREGIDO** por REP-01 (total por
  moneda).
- Reversal behavior: el total suma el reversado como si siguiera vigente.
- Workout/internal behavior: el total suma el desembolso interno, que no
  entregó dinero (el código de workouts lo marca «para que ningún reporte… lo
  trate como una salida»; flujo diario y movimientos ya lo excluyen).
- Root cause: el reporte es un listado histórico de hechos de desembolso; su
  total no tiene una semántica definida (bruto/neto/externo).
- Final classification: **CORRECTED — OPTION C** (2026-10-07, opción aprobada
  por el usuario). Ver sección AA.

## H. Loans / Portfolio

Saldo, vencido y capital pendiente se calculan con las autoridades
existentes. REP-02 corregido: el préstamo de origen de una reestructuración
quedaba CANCELED con cuotas activas y se contaba vencido, en aging, en la
proyección, en el resumen general (vencido 990 → 550, capital pendiente 2600 →
1800) y en el dashboard (1980 → solo deuda viva). Principal original, saldo y
total pagadero siguen siendo columnas distintas.

## I. Collections / Aging

OVERDUE y aging consumen cuotas vencidas; MORA ≠ DEFAULTED preservado. Los
tramos del reporte (1–30…120+) son una vista fija distinta de los tramos
configurables del módulo de aging, que sigue siendo la autoridad de
riesgo; no se fusionan.

## J. Payments

Solo CONFIRMED; anulados aparte en «Anulaciones» del resumen. Desglose
capital/interés/mora desde el snapshot de asignación del recibo.

## K. Cash

CASH_REGISTERS usa movimientos POSTED. CASH_MOVEMENTS listaba también
movimientos REVERSED (histórico) y su neto los sumaba, y omitía los cobros
anulados (REP-06): el reverso genérico marca el original REVERSED sin
movimiento compensatorio. Corregido como libro histórico de eventos (sección
AB). Resumen diario de caja (CSV en `cash.service`): su `csvCell` local no
neutralizaba fórmulas; corregido con el formateador canónico (sección AD).

## L. Accounting

GENERAL_BALANCE agrupa por cuenta y moneda; débitos y créditos del resumen
ahora por moneda. Estados financieros (módulo protegido): una moneda por
estado, sin cambios.

## M. Disbursements

Ver G. Exportación DISBURSEMENTS conserva alcance de sucursal y cartera.

## N. Workouts / Charge-offs

LOAN_WORKOUTS lista origen y resultante sin importes. Castigo: sin reporte
operativo propio (gap P3); no se infiere del estado del préstamo.

## O. Customers / Guarantees

Clientes: vencido solo de préstamos vivos (REP-02). Garantías: ningún reporte
de este catálogo presenta `estimated_value` como tasación ni inventa moneda.

## P. Dashboard

KPIs por moneda. `portfolio` usa DISBURSED/ACTIVE y los reportes incluyen
DEFAULTED (estado que hoy ningún flujo asigna): diferencia documentada, no se
fuerza. Vencido y «vence pronto» ahora excluyen préstamos no vivos.

## Q. Reports vs Exports

Exportación detallada = la misma consulta paginada a 500 hasta el total;
mismo resumen. Exportación de datos (`exports`) con su propio catálogo y
`csvCell` canónico; OVERDUE_INSTALLMENTS ya filtraba préstamos vivos.

## R. PDFs

- Data semantics: el PDF/XLSX lleva resumen y filas de la consulta; ahora con
  totales y moneda por fila cuando hacen falta.
- Parallel visual failures: los 3 fallos (amortización, 2 de nómina) siguen
  idénticos; son de la tarea visual paralela, no de reporting.

## S. Security / Privacy

- Tenant: RLS; `postgres-reporting-suite` ejecuta los 33 reportes bajo RLS.
- Branch: RLS 043 y filtro `$8`; totales y conteo usan la misma consulta.
- Portfolio: `assigned_to = usuario` en filas, conteo y totales.
- Sensitive: exportación de datos enmascara con `sensitive.export`.
- REP-04 corregido: el CSV del resumen general no neutralizaba fórmulas en
  nombres de clientes/cobradores; ahora reutiliza `csvCell` canónico
  (los importes negativos se escriben como cifra).
- Audit: `REPORT_EXPORTED` con filtros y conteo, sin el dataset.
- SQL: códigos por enum; filtros parametrizados; sin SQL dinámico de usuario.

## T. Date / Timezone

Cobros, desembolsos y caja por `operational_date` (rangos inclusivos). Fecha
operativa del tenant. LOANS filtraba `created_at` contra `$2::date`/`$3::date + 1`,
que PostgreSQL interpreta en la zona de la sesión, no la del tenant (REP-10,
P3): reproducido y corregido (sección AI).

## U. Concurrency / Snapshot

La exportación pagina con varias sentencias en la misma transacción (READ
COMMITTED): un alta concurrente puede desplazar filas entre páginas. Analizado,
no reproducido; P3.

## V. Defectos reproducidos

| ID | Severidad | RED | Causa | Cambio | GREEN |
| --- | --- | --- | --- | --- | --- |
| REP-01 | P2 | total 2500 «DOP» = DOP 2000 + USD 500; 3410 «USD» | `SUM() OVER()` sin moneda; etiqueta de la primera fila | totales por moneda del resultado completo | PASS |
| REP-02 | P1 | préstamo CANCELED por reestructuración en vencidos, aging, proyección, clientes morosos, resumen (990/2600) y dashboard (1980) | consultas sin filtro de préstamo vivo | `liveLoan` (autoridad `LIVE_LOAN_STATUSES`) en vencido, aging, proyección, capital pendiente, panel | PASS |
| REP-03 | P2 | «Cartera vencida» DOP 1265 = DOP + USD + sustituido | CTE sin `GROUP BY currency` | fila por moneda | PASS |
| REP-04 | P2 | `=HYPERLINK(...)` sin neutralizar en CSV | formateador local | `csvCell` canónico | PASS |
| REP-05 | P3 | página fuera de rango: conteo 0 | conteo de la primera fila | misma consulta sin página | PASS |
| REP-07 | P2 | PORTFOLIO_BY_COLLECTOR: cobrador con DOP 1200 y USD 50 vencidos que cobró en DOP mostraba solo DOP; resumen sin vencido (Total DOP 100, Total EUR 0) | `overdue` unido solo a la moneda de lo cobrado | una fila por cobrador y moneda de su actividad + total vencido por moneda (sección AC) | PASS |
| REP-07.1 | P3 | PORTFOLIO_BY_COLLECTOR: cobrador sin actividad con `DOP 0.00/0.00` y, con solo esos cobradores, `Total 0.00 / Total vencido 0.00` | `COALESCE(activity.currency, organization.currency)` | moneda e importes nulos sin actividad (sección AH) | PASS |
| REP-10 | P3 | LOANS (y préstamos por estado del resumen): con sesión UTC, el día 2026-10-01 de Santo Domingo traía el préstamo de las 23:30 del 30 y perdía el de las 23:30 del 1 | `created_at` (timestamptz) contra `$2::date` en la zona de la sesión | límites del día local con `organizations.timezone` (sección AI) | PASS |
| REP-09 | P3 | CLIENTS: cliente sin préstamos con moneda `DOP` y saldo/vencido 0.00; empresa solo con esos clientes daba `Total DOP 0.00` | `COALESCE(portfolio.currency,'DOP')` y `COALESCE(...,0)` | moneda, saldo y vencido nulos sin préstamos (sección AG) | PASS |
| REP-08 | P3 | LOANS: no desembolsados con «Saldo» 1150 (total pagadero) y origen CANCELED 950; Total DOP 10900 en vez de 3050 | `total_payable − pagado` para todo estado | saldo canónico de Loans: solo con dinero fuera, si no 0 (sección AF) | PASS |
| REP-06 | P2 | CASH_MOVEMENTS: neto DOP 2100 / USD 30 con 7 filas (reversados con su efecto y sin compensación; cobros anulados borrados de su día) | la consulta tomaba el estado actual del hecho como su historia | eventos históricos: original + evento compensatorio fechado (sección AB) | PASS |

## W. Capacidades faltantes

- REALMENTE FALTA: estado de cuenta consolidado del cliente; constancia de
  saldo cero; comprobante de desembolso; reporte de castigos; exposición por
  garante.
- REQUIERE DECISIÓN DE NEGOCIO: ninguna en reportes. REP-07 (sección AC) y
  REP-08 (sección AF) resultaron defectos técnicos.
- NO REQUERIDO ACTUALMENTE: FX, «liquidar hoy» en reportes (consumiría el
  payoff existente), caches.

## X. Tests

- Focused: `postgres-reporting-integrity` 8/8 (RED 7 subcasos antes);
  `report-export-csv` 2/2 (RED antes); `reporting-suite` y
  `postgres-reporting-suite` sin cambios, PASS.
- Authorization/Exports: `postgres-reporting-suite` (33 reportes bajo RLS),
  `reporting-suite` (binding de tenant/filtros/página/sucursal y PDF/XLSX),
  exportaciones de Collections sin cambios: PASS.
- Backend: 966 PASS, 3 FAIL, 166 skips justificados. Los 3 FAIL son
  PREEXISTING PARALLEL PDF FAILURES (amortización y 2 de nómina), idénticos al
  baseline; no atribuibles a reporting.
- PostgreSQL: 646/646 en 107 archivos, 0 FAIL, 0 SKIP.
- Frontend: 1178/1178 (sin cambios de frontend).
- DIS-01: `postgres-disbursement-operations` 27/27 (replay y 409) PASS.
- P0-1: 19 raíces PG y sus unitarios PASS. P0-2: 18/18. P0-3: 15/15.
  P0-4 Financial E2E: 31/31. Ninguna prueba P0 se editó.
- Typechecks backend y frontend app/spec, builds de producción, integridad de
  migraciones (suite backend) y `git diff --check`: PASS.

## Y. Financial Core

STATUS: PROTECTED. DIS-01: PRESERVED. Semántica financiera modificada: NO.
Cambios solo en `reports.repository`, `report-export.service` y
`dashboard.service` (lectura y presentación; no protegidos). Ninguna
autoridad, tabla ni transición financiera cambió.

## Z. Recomendaciones

- P0: ninguna.
- P1: ninguna abierta (REP-02 corregido).
- P2: ninguna abierta. DIS-03 corregido (opción C); REP-06 (sección AB) y
  REP-07 (sección AC) corregidos.
- P3: castigos visibles. REP-08 (AF), REP-09 (AG), REP-07.1 (AH) y REP-10 (AI)
  corregidos. CSV del resumen de caja
  corregido (sección AD).

## AA. DIS-03 — corrección opción C (2026-10-07)

Contrato canónico (DECISIONS): una fila histórica de desembolso permanece
visible sea externa, interna o reversada, sujeta a filtros y autorización.
Los resúmenes monetarios se separan por moneda, distinguen externo de
interno, exponen bruto externo, reversos externos y neto externo, y **el neto
externo excluye los desembolsos internos de reestructuración**. Sin FX.

- Clasificación (datos existentes, sin columna nueva):
  - EXTERNAL: `loan_disbursements.origin = 'REAL_DISBURSEMENT'` (121), método
    CASH/TRANSFER/CHECK.
  - WORKOUT_INTERNAL: `origin = 'WORKOUT_RESTRUCTURE_INTERNAL'`, método
    `INTERNAL` (lo exige el CHECK de 121); lo escribe la aplicación del workout.
    El servicio de reverso lo rechaza (`WORKOUT_INTERNAL`): no hay reversos
    internos, por eso no se muestran.
  - Reversado: `status = 'REVERSED'`, con `reversed_at/by/reason` obligatorios
    (CHECK de 026) y su `financial_reversals`, fijados por el servicio de
    reverso en la misma transacción. El original sigue como fila.
- Métricas por moneda del resultado filtrado completo: bruto externo (externos
  vigentes y reversados), reversos externos (externos REVERSED), neto externo
  = bruto − reversos (en centavos exactos), reestructuración interna. Un
  reverso se descuenta una sola vez; lo interno nunca entra en el neto.
- Filas: origen (`origin` técnico + `originLabel`: Externo / Reestructuración
  interna), método (`method` + `methodLabel`), estado. El importe y la moneda
  son los del hecho (`loan_disbursements.amount/currency`, con el capital del
  préstamo solo para historia sin importe): un desembolso reversado y vuelto a
  desembolsar con otro capital ya no muestra el capital nuevo en la fila vieja.
- Filtros reales: fechas (fecha operativa del desembolso; un reverso cuenta en
  el período del desembolso original, no del reverso), sucursal, producto,
  estado, usuario asignado, cliente, búsqueda, cartera. No hay filtro de moneda
  ni de método: no se inventaron. Con estado REVERSED, bruto = reversos y neto
  0 del subconjunto filtrado.
- Una moneda: etiquetas «Bruto externo», «Reversos externos», «Neto externo»,
  «Reestructuración interna»; varias: con sufijo de moneda. Cada concepto lleva
  `metric` estable (`EXTERNAL_GROSS`, `EXTERNAL_REVERSALS`, `EXTERNAL_NET`,
  `INTERNAL_WORKOUT`).
- Pantalla, PDF y Excel usan el mismo resumen y las mismas filas del backend;
  el frontend solo formatea. La exportación de datos `exports` DISBURSEMENTS
  (CSV de filas con `origin`, `method` y `status` técnicos, sin resumen) no se
  modificó.
- Implementación: `reports.repository` (consulta existente con columnas
  `_metric_*` y resumen en `runDetailedQuery`), `report-catalog` (columnas
  Origen y Método), modelo frontend (`metric` opcional). Sin schema ni
  migración; ninguna autoridad financiera cambió.
- RED: «Total DOP 3200» sumaba externo, reversado (con el capital actual 450 en
  vez de 400) e interno; 7 de 9 subcasos fallaban (8 con la raíz). GREEN: 10/10 (raíz + 9).
- Validación de la corrección: `postgres-disbursement-report` 10/10;
  reporting integrity, reporting suite y DIS-01 (`postgres-disbursement-operations`
  27/27) 46/46 en conjunto. PostgreSQL completo: 656 tests en 108 archivos,
  655 PASS y 1 FAIL horario ya documentado (`postgres-weekly-late-fee-flow`,
  1162n vs 1010n antes de 12:00 UTC; no usa reportes), que pasa al reejecutarlo
  a las 12:09 UTC sin cambios; 0 SKIP. P0-1 19 raíces + unitarios, P0-2 18/18,
  P0-3 15/15, P0-4 31/31. Backend 966 PASS, 3 FAIL PDF paralelos, 167 skips;
  frontend 1178/1178; typechecks, builds y `git diff --check` PASS.
- Cierre final (2026-10-07): `createDetailedReportPdf` y `createDetailedReportXlsx`
  reciben el mismo objeto del servicio de exportación (resumen de la primera
  página de 500 y todas las filas de la misma consulta). Nuevo caso PDF en
  `postgres-disbursement-report`: el resumen de una página de pantalla es
  idéntico al de exportación, y el texto del PDF contiene cada concepto por
  moneda (`EXTERNAL_GROSS`, `EXTERNAL_REVERSALS`, `EXTERNAL_NET`,
  `INTERNAL_WORKOUT`) y las 7 filas con origen, método, estado, importe del
  hecho (`loan_disbursements.amount`; reversado 400.00) y moneda. Sin cambios
  en `modern-pdf` ni en código de producción. Focal 11/11; PostgreSQL completo
  657/657 en 108 archivos, 0 FAIL/0 SKIP (DIS-01 27/27 y reporting integrity
  8/8 dentro). La prueba de mora semanal dependiente de la hora pasó porque
  corrió después de 12:00 UTC; su fragilidad sigue documentada y no se tocó.
  Frontend: specs de reportes 21/21 y typechecks PASS; `git diff --check` PASS.
  **DIS-03 FULLY CLOSED.**

## AB. REP-06 — neto histórico de CASH_MOVEMENTS (2026-10-07)

Decisión canónica (DECISIONS): **CASH MOVEMENT REPORTING IS HISTORICAL.**
Reversals do not erase prior-period cash history. A reversal affects the
reporting period in which its compensating cash event actually occurred. Net
cash movement is calculated from effective signed Cash events within the
filtered period and scope.

- Modelo real de reverso en Caja (sin cambios):
  - Reverso genérico (`cash.service.reverseMovement`): el original pasa a
    REVERSED con `reversed_at/by/reason` (CHECK 049); no se escribe otra fila
    en `cash_movements` (`original_movement_id` existe pero ningún flujo lo
    usa). Compensa el libro de billetes y reversa el asiento con la fecha de la
    jornada. Solo con la jornada OPEN/REOPENED, y nunca sobre un movimiento con
    origen (desembolso, diferencia, traspaso): siempre el importe completo.
  - Reverso de desembolso en efectivo: el original sigue POSTED y entra su
    propio movimiento `loan_disbursement_reversal` INFLOW (116).
  - Anulación de cobro: el cobro pasa a VOIDED (`voided_at/by`, `void_reason`);
    con la jornada cerrada Caja registra además el ajuste
    `cash_post_closure_adjustments` PAYMENT_REVERSAL OUTFLOW con la fecha
    operativa de la anulación. El ajuste LATE_PAYMENT acompaña a un cobro que
    ya es fila propia y no se suma. Anulación siempre total.
- Antes: el neto sumaba los movimientos REVERSED como vigentes (sin evento
  compensatorio) y la consulta solo leía cobros CONFIRMED, así que anular un
  cobro borraba retroactivamente su efecto del día original.
- Ahora (solo `reports.repository`, consulta existente): cuatro ramas del mismo
  libro, todas con la jornada, caja y sucursal del hecho, el mismo filtro de
  sucursal y fecha y la misma población para filas, conteo y neto:
  1. cobro CONFIRMED o VOIDED: evento ORIGINAL INFLOW en su fecha operativa;
  2. cobro VOIDED: evento REVERSAL por su importe, en la fecha del ajuste
     PAYMENT_REVERSAL o, si se anuló con la jornada abierta, en la fecha de
     esa jornada (la jornada deja de esperarlo);
  3. movimiento de caja: evento ORIGINAL en su fecha, con su estado actual;
  4. movimiento REVERSED: evento REVERSAL en sentido contrario en la fecha de
     su jornada (el reverso solo ocurre con ella abierta).
  Un reverso con fila propia ya es POSTED y no se deriva otra vez: sin doble
  ajuste. Nuevas columnas `event` / `eventLabel` (Original / Reverso) y
  `movementId`; el estado sigue siendo el del hecho (status ≠ efecto). El
  neto firmado (entrada +, salida −) usa el mecanismo existente: «Total» con
  una moneda y «Total MONEDA» por moneda con varias, del resultado completo.
- Sin schema, migración, columna ni cambio en Cash, Payments, Accounting,
  reversos, DIS-01 ni DIS-03. Frontend sin cambios: columnas y resumen vienen
  del backend; no recalcula. PDF/XLSX consumen las mismas filas y resumen.
- RED (`postgres-cash-movements-report`): rango D1–D3 daba DOP 2100 / USD 30
  con 7 filas; 12 de 13 subcasos fallaban. GREEN 14/14 (raíz + 13): DOP 1400 /
  USD 80 con 16 eventos; D1 DOP 1800 (el cobro anulado el D3 conserva su +400);
  D3 DOP −400 (solo el reverso); D2 vacío; entrada +1000/−1000 y salida
  −300/+300 en su jornada; desembolso y su reverso propio sin evento derivado;
  no reversados intactos; página parcial; sucursal principal/norte, caja en
  dólares; estado REVERSED/VOIDED netea 0; otra empresa aislada; Excel con el
  mismo neto y la columna Evento.
- Límite: la fecha de una anulación con la jornada abierta se toma de la
  jornada (Caja no guarda otra fecha operativa en el cobro; su asiento usa la
  del tenant, que coincide mientras la jornada esté abierta en su día).
- Validación: focal 14/14; PostgreSQL completo 671/671 en 109 archivos, 0
  FAIL/0 SKIP (dentro: P0-2 18/18, P0-4 Financial E2E 31/31, DIS-01 27/27,
  DIS-03 11/11, reporting integrity 8/8). Una corrida previa dio 670/671: la
  aserción EXPLAIN de `postgres-rls-isolation-matrix` (índice elegido sobre
  `loans` con la carga paralela) falló una vez; aislada pasó 2/2 y la
  reejecución completa sin cambios pasó; no lee reportes. Backend 966 PASS, 3
  FAIL PDF paralelos, 168 skips; frontend: specs de reportes 21/21,
  typechecks app/spec y build de producción PASS; backend typecheck/build y
  `git diff --check` PASS. **REP-06 CORRECTED.**

## AC. REP-07 — cartera por cobrador con varias monedas (2026-10-07)

Defecto técnico, no decisión de negocio: el resumen general (panel de
cobradores) ya informaba cada moneda; el reporte detallado no.

- Antes: `PORTFOLIO_BY_COLLECTOR` agrupaba cobrado y vencido por (cobrador,
  moneda), pero unía el vencido con `overdue.currency = collected.currency`
  cuando había cobros. Un cobrador que cobró en DOP perdía su vencido en USD
  (u otra moneda); si cobró solo en USD y debía en DOP, perdía todo el
  vencido. Solo el cobrador sin cobros mostraba todas sus monedas. El resumen
  traía solo el cobrado («Total»), nunca el vencido; la cartera asignada se
  repetía en cada fila.
- Ahora (solo `reports.repository`): se reutiliza el patrón del panel de
  cobradores, una fila por cobrador y moneda real de su actividad (`LATERAL`
  con la unión de monedas de cartera asignada, cobrado y vencido), sin códigos
  de moneda fijos. Préstamos y clientes asignados se cuentan en la moneda de
  cada préstamo, así que no se repiten entre filas. Un cobrador sin actividad
  conserva su fila en la moneda de la empresa, como antes. El resumen añade
  «Total vencido» (una moneda) o «Total vencido MONEDA» por moneda, junto al
  «Total» de cobrado, del resultado completo y con la infraestructura existente
  (`_overdue` / `_overdueTotal`). Sin FX.
- Autoridades reutilizadas sin cambios: vencido = cuotas activas con saldo y
  vencimiento anterior a la fecha operativa, de préstamos vivos
  (`LIVE_LOAN_STATUSES`: el origen CANCELED de una reestructuración no cuenta,
  REP-02 preservado; DEFAULTED cuenta solo si tiene cuotas vencidas, mora ≠
  DEFAULTED); alcance `detailedLoanScope` (tenant, sucursal de servicio,
  cartera asignada, usuario, cliente, producto).
- Sin asignar: el reporte no tiene bucket para préstamos sin cobrador y no se
  inventó (se preserva). Los de membresías inactivas tampoco aparecen.
- Frontend sin cambios: columnas y resumen vienen del backend y se formatean
  con la moneda de cada fila. Excel/PDF añaden la columna Moneda cuando hay
  varias (convención existente); no recalculan.
- RED (`postgres-collector-report`): cobrador A (DOP 1200 y USD 50 vencidos,
  cobró DOP 100) sin la fila USD; resumen `Total DOP 100`, `Total EUR 0`, sin
  vencido; 6 de 10 subcasos fallaban. GREEN 11/11 (raíz + 10): A DOP 100/1200
  y USD 0/50; B DOP 0/700 y EUR 0/30.25 (tercera moneda); resumen cobrado y
  vencido por moneda (vencido DOP 1900, USD 50, EUR 30.25) también desde una
  página; sucursal principal sin el USD de la norte; una moneda con «Total» y
  «Total vencido»; cartera asignada sin el vencido de B; otra empresa aislada;
  Excel con las mismas cifras y la columna Moneda.
- Validación: PostgreSQL completo 682/682 en 110 archivos, 0 FAIL/0 SKIP
  (REP-06 14/14, DIS-03 11/11, DIS-01 27/27, reporting integrity 8/8,
  Collections 24/24, P0-2 18/18, P0-4 Financial E2E 31/31). Backend 966 PASS,
  3 FAIL PDF paralelos, 169 skips; frontend: specs de reportes 21/21,
  typechecks app/spec y build PASS; backend typecheck/build y
  `git diff --check` PASS. **REP-07 CORRECTED.**

## AD. CSV del resumen diario de Caja — inyección de fórmulas (2026-10-07)

**DAILY CASH CSV INJECTION CORRECTED.** Autorización limitada a la
codificación de salida del CSV; ninguna semántica de Caja cambió.

- Antes: `GET /cash/daily-report.csv` (`dailySummaryCsv`) usaba un `csvCell`
  local que solo entrecomillaba. Los nombres de sucursal, persona que cobró,
  método, caja y canal salen de datos de negocio: un nombre `=1+1`,
  `+SUM(1,2)`, `@SUM(1,2)` o `-SUM(A1:A2)` llegaba a la hoja como fórmula.
- Protección canónica reutilizada: `csvCell` de `exports/export-catalog`
  (catálogo de exportaciones, cartera, reportes): antepone `'` cuando el texto
  empieza por `=`, `+`, `-`, `@`, TAB o CR, y escapa comillas. La envoltura que
  conserva cifras (`-1000.50` sigue siendo número) existía como función
  privada de `report-export.service`; se movió al mismo módulo canónico como
  `csvReportCell` y ahora la usan ambos exportadores (sin duplicado ni doble
  escape: cada celda pasa una sola vez).
- Cambio en `cash.service`: el `csvCell` local se reemplaza por
  `csvReportCell`; columnas, separador, BOM, consultas, totales, permisos y
  alcance de sucursal sin cambios. Todas las celdas de texto del archivo pasan
  por la protección. Ese export no registra auditoría y no se añadió ninguna.
- Fuera de la política canónica (sin cambiar): un espacio inicial antes de
  `=` no se neutraliza; Excel lo abre como texto.
- Hallazgo aparte: la descarga de lotes de exportación contable tenía el mismo
  defecto; corregido después con autorización limitada (sección AE).
- RED (`cash-daily-csv.test.ts`, sobre el serializador real): `=1+1` sin
  neutralizar. GREEN: seis vectores neutralizados; coma, comillas, salto de
  línea y unicode intactos; `1500.00`, `-1000.50`, `-25.10`, `1.5`, `0`,
  `0.00` como cifras; vacío y nulo vacíos; seis columnas por fila.
- Validación: focal y exportación de reportes 10/10; backend 967 PASS, 3 FAIL
  PDF paralelos, 169 skips; PostgreSQL completo 682/682 en 110 archivos, 0
  FAIL/0 SKIP (P0-2 18/18, P0-4 31/31, REP-06 14/14, REP-07 11/11, reporting
  integrity 8/8); typecheck, build y `git diff --check` PASS.

## AE. Exportación contable CSV — inyección de fórmulas (2026-10-07)

**ACCOUNTING CSV INJECTION CORRECTED.** Autorización explícita del usuario,
limitada a la serialización CSV de la exportación contable; ninguna consulta,
asiento, saldo ni permiso cambió.

- Antes: `GET /accounting/exports/:batchId/download`
  (`accounting.service.downloadExport`) usaba un `csvEscape` local que solo
  entrecomillaba celdas con coma, comillas o salto de línea. Descripción del
  asiento, nombre de sucursal y nombre de cuenta (datos editables) llegaban a
  la hoja como fórmula: `=1+1 asiento`, `+SUM(1,2)…`, `-SUM(1,2)…`,
  `@SUM(1,2)…`, y sucursal/cuenta con TAB o CR inicial.
- Ahora: cada celda de datos pasa una sola vez por `csvReportCell`
  (`exports/export-catalog`, sin moverlo ni copiarlo): cifras como cifras,
  texto con la neutralización canónica (`'` ante `=`, `+`, `-`, `@`, TAB, CR).
  Se eliminó `csvEscape`. Las 12 columnas, el separador `,`, el encabezado sin
  comillas, la consulta `exportBatchEntries`, el orden, las filas y los
  importes no cambian. Las celdas de datos ahora van siempre entrecomilladas
  (CSV RFC 4180 válido; antes solo las que lo necesitaban). Todos los campos
  exportados son NOT NULL, así que no hay cambio de nulos. El lote y su
  auditoría (`ACCOUNTING_EXPORT_CREATED`) no se tocaron; la descarga no audita.
- Importes contables siempre positivos (débito/crédito en columna propia): el
  negativo real queda cubierto por `csvReportCell` y su prueba del CSV diario.
- RED (`postgres-accounting-export-csv`, flujo real: asientos manuales
  preparados y asentados por personas distintas, lote CSV, descarga):
  `=1+1 asiento` sin neutralizar. GREEN 3/3 (raíz + 2): seis vectores
  neutralizados en descripción, sucursal y cuenta; filas = líneas del lote
  (14), importes `1500.00`, `0.10`, `25.50`… iguales; coma, comillas, salto de
  línea, unicode y códigos de cuenta intactos.
- Validación: PostgreSQL completo 685/685 en 111 archivos, 0 FAIL/0 SKIP
  (P0-3 `postgres-accounting-p0` 15/15, P0-4 31/31, REP-06 14/14, REP-07
  11/11, reporting integrity 8/8, P0-2 18/18); backend 967 PASS, 3 FAIL PDF
  paralelos, 170 skips (CSV diario de Caja PASS); typecheck, build y
  `git diff --check` PASS. Frontend no participa (descarga el archivo).

## AF. REP-08 — saldo del reporte de préstamos (2026-10-07)

Clasificación: **REPORT READ-MODEL DEFECT** (B). El contrato ya existía; no
era decisión de negocio.

- Conceptos (autoridades existentes, sin cambios): monto del préstamo
  `principal`; total pactado `total_payable` (capital + interés); pagado al
  calendario `schedulePaidByLoanSql`/`schedulePaidSql` (cobros confirmados sin
  la mora); saldo `loanBalanceSql` = total pagadero − pagado al calendario, con
  suelo en cero.
- Contrato encontrado: `loans.service` (listado, préstamos del cliente,
  detalle) solo calcula ese saldo cuando el estado es DISBURSED, ACTIVE, PAID o
  DEFAULTED (`DISBURSED_LOAN_STATUSES`) y devuelve 0 en cualquier otro estado.
  La pantalla de préstamos muestra «Saldo pendiente» solo con dinero fuera y
  «Monto solicitado» antes. «Saldo» del reporte significa saldo pendiente, no
  total pactado.
- Antes: LOANS/PORTFOLIO/ENDING_SOON/COMPLETED_LOANS calculaban
  `total_payable − pagado` para todo estado. DRAFT, PENDING_APPROVAL,
  APPROVED_PENDING_DOCUMENTS, READY_FOR_DISBURSEMENT y REJECTED mostraban como
  saldo su total pagadero (1150 en la prueba), y el origen CANCELED de una
  reestructuración su remanente (950) con su vencido, duplicando la deuda que
  vive en el préstamo resultante (residuo de REP-02). El total sumaba todo:
  DOP 10900 en vez de 3050.
- Ahora (solo `reports.repository`): el saldo de la fila, el total y el filtro
  de ENDING_SOON usan la regla canónica (solo con dinero fuera; si no, 0), y el
  vencido de la fila solo cuenta préstamos vivos, como el resto de reportes. Ni
  el cálculo del saldo ni lo pagado cambiaron (misma consulta de pagado a la
  fecha operativa). `principal` y `totalPayable` siguen en cada fila. La
  población no cambia (LOANS sigue listando todos los estados del período),
  salvo ENDING_SOON, que ya exigía saldo > 0 y deja de incluir préstamos sin
  dinero fuera.
- Nulo vs cero: se sigue el contrato canónico de Loans, 0 (el concepto no
  aplica y no hay deuda); el estado de la fila dice por qué. No se añadió un
  null que la API de préstamos no usa.
- Frontend sin cambios: presenta el saldo del backend. Excel/PDF usan las
  mismas filas y resumen.
- RED (`postgres-loan-report-balance`): 6 de 6 subcasos dependientes fallaban
  (no desembolsados 1150, CANCELED 950, Total DOP 10900, READY Total 2300).
  GREEN 7/7 (raíz + 6): no desembolsados y REJECTED 0 con principal 1000 y
  total pactado 1150 conservados; DISBURSED 1150, ACTIVE pagado en parte 850,
  PAID 0, DEFAULTED 1050, iguales a `loanBalanceSql`; CANCELED 0 de saldo y
  vencido; DISBURSED conserva su vencido; Total DOP 3050 y USD 1100 también
  desde una página; filtro de estado y sucursal; otra empresa vacía; Excel.
- Validación: PostgreSQL completo 692/692 en 112 archivos, 0 FAIL/0 SKIP (P0
  y Financial E2E 31/31, DIS-01 27/27, DIS-03 11/11, REP-06 14/14, REP-07
  11/11, reporting integrity 8/8); backend 967 PASS, 3 FAIL PDF paralelos, 171
  skips; frontend reportes 21/21, typechecks app/spec y build PASS; backend
  typecheck/build y `git diff --check` PASS. **REP-08 CORRECTED.**

## AG. REP-09 — moneda del reporte de clientes (2026-10-07)

Clasificación: **REPORT READ-MODEL DEFECT** (A). La consulta ya define la
moneda; `DOP` era solo un relleno.

- Semántica existente: CLIENTS/ACTIVE_CLIENTS/DELINQUENT_CLIENTS agrupan la
  cartera por (cliente, `loan.currency`); `currency` es la moneda de los
  préstamos del cliente y da sentido a saldo y vencido de esa fila. Un cliente
  con préstamos en dos monedas tiene una fila por moneda (contrato, sin
  cambios). Incluye todos los estados del préstamo: un cliente con solo
  historia (PAID) o solo préstamos sin desembolsar conserva su moneda con saldo
  0 (REP-08). La moneda de la empresa no es la moneda de un cliente.
- Antes: `COALESCE(portfolio.currency,'DOP')` y `COALESCE(...,0)` daban a un
  cliente sin préstamos moneda DOP y saldo/vencido 0.00, y una empresa cuyos
  clientes listados no tienen préstamos mostraba `Total DOP 0.00`.
- Ahora (solo `reports.repository`): sin préstamos, `currency`, `balance` y
  `overdue` son nulos y `activeLoans` 0 (un conteo). Pantalla «—», PDF «-» y
  Excel celda vacía, por el formateo existente de nulos; el frontend solo usa
  la moneda de la empresa para dar formato a un importe que exista. Los totales
  por moneda ignoran esas filas: con todas sin préstamos solo queda
  «Registros». Saldos, vencidos, población y filtros no cambian. Sin cambios de
  frontend, export, clientes, préstamos ni schema.
- RED (`postgres-client-report-currency`): cliente sin préstamos con
  `DOP / 0.00 / 0.00` y `Total DOP 0.00` ficticio; 3 de 7 subcasos fallaban.
  GREEN 8/8 (raíz + 7): sin préstamos `null / 0 / null / null` (también en
  otra sucursal); DOP, USD y multimoneda en dos filas; historia PAID y
  préstamo sin desembolsar con su moneda y saldo 0; totales DOP 2300 / USD
  2300 también desde una página; sin totales con solo clientes sin préstamos;
  mora sin el cliente sin préstamos; Excel sin DOP en su fila.
- Fuera de alcance: el relleno genérico `'DOP'` de `moneySummary` para
  reportes sin columna de moneda no se usa aquí (con algún importe hay moneda
  real). La diferencia con cartera por cobrador se cerró en REP-07.1 (AH).
- Validación: PostgreSQL completo 700/700 en 113 archivos, 0 FAIL/0 SKIP
  (REP-08 7/7, REP-07 11/11, REP-06 14/14, DIS-03 11/11, DIS-01 27/27,
  reporting integrity 8/8, expediente del cliente 22/22, Financial E2E 31/31);
  backend 967 PASS, 3 FAIL PDF paralelos, 172 skips; frontend reportes 21/21,
  typechecks app/spec y build PASS; backend typecheck/build y
  `git diff --check` PASS. **REP-09 CORRECTED.**

## AH. REP-07.1 — cobrador sin actividad sin moneda inventada (2026-10-08)

Clasificación: **REPORT READ-MODEL DEFECT**. Mismo relleno que REP-09; no
había contrato explícito que lo justificara (el comentario de REP-07 solo
describía el comportamiento preservado).

- Antes: `COALESCE(activity.currency, organization.currency)` y
  `COALESCE(...,0)` daban a un cobrador sin cartera, cobros ni vencido en el
  alcance la moneda de la empresa con `0.00/0.00`; con solo esos cobradores el
  resumen mostraba `Total 0.00` y `Total vencido 0.00`.
- Ahora (solo `collectorDetailQuery`): sin actividad, `currency`, `collected` y
  `overdue` son nulos («—») y no entran en totales; préstamos, clientes y
  cobros siguen en 0 (conteos). Con cartera asignada aunque sus importes sean
  0, la moneda real se conserva (USD 0.00/0.00). Orden con `NULLS LAST` para
  que los sin actividad no encabecen el listado. Monedas por cobrador, vencido,
  alcance y totales reales (REP-07) sin cambios.
- RED (`postgres-collector-report`, ampliado con un cobrador C de cartera USD
  sin cobros ni vencido): 4 subcasos fallaban (sin actividad en DOP, totales
  ficticios, sucursal y cartera asignada). Se actualizaron las dos
  aserciones de REP-07 que fijaban el relleno antiguo. GREEN 13/13.

## AI. REP-10 — día local de la empresa en filtros de préstamos (2026-10-08)

Clasificación: **REP-10 CONFIRMED / CORRECTED** (read model).

- Contrato de fecha: LOANS filtra por fecha de creación (`loans.created_at`,
  timestamptz); el resumen general cuenta préstamos por estado creados hasta
  la fecha final; el resto de reportes de préstamos usa fechas `date`
  (vencimiento, pago, desembolso) y no depende de la sesión. No cambia la
  fecha usada.
- Defecto: `created_at >= $2::date AND created_at < $3::date + 1` convierte la
  fecha en medianoche de la zona de la sesión de PostgreSQL (la aplicación no
  la fija; depende del servidor). Reproducido con la misma consulta bajo
  sesiones `UTC`, `America/Santo_Domingo`, `America/New_York` y `Asia/Tokyo`:
  con sesión UTC, LOANS del 2026-10-01 de una empresa de Santo Domingo devolvía
  el préstamo de 2026-09-30 23:30 (03:30Z) y omitía el de 2026-10-01 23:30
  (03:30Z del día 2); en Nueva York, el 2026-11-01 (fin del horario de verano,
  25 horas) igual; el resumen contaba 2 en vez de 3.
- Corrección (solo `reports.repository`): `tenantDayStart(fecha)` =
  `(fecha)::timestamp AT TIME ZONE organizations.timezone`, la misma autoridad
  de zona que la fecha operativa y otros reportes (`AT TIME ZONE
  organization.timezone`). Inicio inclusivo del primer día local y fin
  exclusivo al inicio del día local siguiente, para filas, conteo y totales
  (una sola consulta). Sigue siendo un rango sobre `created_at` contra un
  valor calculado una vez, compatible con `idx_loans_tenant_created_080`; no
  se midió un plan nuevo. Sin zona fija ni cambios de fechas financieras.
- RED (`postgres-loan-report-timezone`): 4 de 4 subcasos fallaban con sesión
  UTC. GREEN 5/5: LOANS en Santo Domingo y en Nueva York con cambio de
  horario, cartera sin filtro de fecha estable y resumen por estado, todo
  idéntico bajo las cuatro zonas de sesión.

Validación conjunta AH + AI: PostgreSQL completo 707/707 en 114 archivos, 0
FAIL/0 SKIP (REP-07 13/13, REP-10 5/5, REP-09 8/8, REP-08 7/7, REP-06 14/14,
DIS-03 11/11, DIS-01 27/27, reporting integrity 8/8, Collections 24/24,
Financial E2E 31/31; mora semanal y matriz RLS pasaron); backend 967 PASS, 3
FAIL PDF paralelos, 173 skips; frontend reportes 21/21, typechecks app/spec y
builds PASS; backend typecheck/build y `git diff --check` PASS.
**REPORTING TECHNICAL DEFECTS CLOSED.**

# DASHBOARD & OPERATIONAL METRICS AUDIT

Auditoría 14 · 2026-10-09 · evidencia local aislada. Existing-first.

## A. Baseline

| Elemento | Detectado en esta tarea |
| --- | --- |
| Producto | 1.3.17 en backend/frontend; no se asumió 1.3.16 |
| Repository schema / última migración / expected / baseline | 151 / 151 / 151 / 151 |
| Test schema | 151; baseline canónico verificado antes de restaurar clusters desechables |
| Local persistent schema | 151; inspección únicamente de lectura, rol `algocredito`, no superusuario ni BYPASSRLS |
| Producción | No consultada ni modificada; no inferir su schema/ACL/volumen |
| HEAD de entrada | `ed30b3bf5774884a331ea3ab83b50136bbf1d74f` |
| Working tree de entrada | 306 entradas modificadas/no versionadas; se preservaron |
| Financial Core | PROTECTED por semántica; auditorías P0 y cierres previos conservados |

Se capturó el contenido de entrada para comparar exclusivamente los cambios de
esta tarea. Esa comparación diagnóstica no constituye un bloqueo por hashes ni
un nuevo baseline. No commit, push, tag, deploy, migración, DDL ni escritura en
base persistente. Los datos de pruebas y rendimiento son sintéticos y sus
clusters fueron eliminados por los runners.

## B. Existing Architecture

| Superficie | Endpoint / autoridad existente | Presentación / refresco |
| --- | --- | --- |
| Inicio general | GET `/api/dashboard`; `dashboard.service.ts`, repositorio canónico y `schedulePaidByLoanSql` | `dashboard.page.ts/html`; carga de ruta y retry manual |
| Inicio por función | GET `/api/dashboard/home`; `home.service.ts/home.repository.ts`, Cash y agenda/promesas existentes | GENERAL / CASHIER / CASH_OFFICER / BUSINESS_OFFICER; función describe trabajo, no concede permisos |
| Contexto superior | GET `/api/dashboard/context`; contexto del usuario | No sustituye permiso de dominio |
| Pendientes, tareas y aprobaciones | `/api/operations/pending-work`, `/tasks`, `/tasks/summary`, `/work-inbox`, `/approvals`; cada fuente filtra permiso | Operaciones e Inicio; no nuevo motor de tareas |
| Cobranza / mora | `collections`, `late-fee-workbench`, cuotas y estados vivos canónicos | Cartera vencida, resumen diario, promesas, gestión |
| Aging / tasas | `/portfolio-aging/{summary,loans,history}`, `/portfolio-rates/{summary,history}` | `portfolio` Web; snapshots históricos explícitos |
| Metas | `/collection-goals`, `/:goalId/progress`, `/:goalId/details`; repositorio/worker existentes | Meta, avance, proyección, ajustes, historia; refresco explícito y worker |
| Reportes | `/reports`; `reports.repository.ts`, report catalog, `reportData`, exportación existente | Filtros, permisos, masking y auditoría propios |
| Clientes / Préstamos / Pagos | Sus listados y `pagination.total` backend; pagos visibles por página | Directorio, lista, recibos; ninguna suma de la página equivale al total de toda la consulta |
| Caja | Summary, sessionSummary, custodia, movimientos e inventario existentes | `cash-overview.facade`; esperado y físico siguen distintos |
| Contabilidad / conciliación / cierres | Ledger, reporting, reconciliation y snapshot de cierre canónicos | Facades de Contabilidad/Operaciones; no se recalculan en Inicio |
| Métricas de proceso | `/operations/metrics`, `metricsSnapshot`, `workerLoopsHealth`; `audit.view` | Latencia, errores, pool, memoria, workers; no KPI financiero |
| Alertas / jobs | Operaciones, Notifications y workers existentes | `organization.view/manage`; no datos financieros nuevos |

No existe caché de cifras de Dashboard en el servicio ni almacenamiento local
de resultados. Las preferencias de Inicio guardan distribución de widgets,
no saldos. El cambio de empresa/sucursal reconstruye el contexto de ruta.
Las consultas compuestas de `/dashboard` utilizan ahora el opt-in de la
transacción canónica **REPEATABLE READ READ ONLY**, antes de establecer RLS.
El comportamiento por defecto de las transacciones financieras sigue siendo
exactamente `BEGIN`. No se creó otro repositorio, pool ni calculador.

## C. KPI Inventory

Convenciones de la matriz: **T** = tenant autenticado, nunca query del cliente;
**B** = RLS de sucursal + filtros autorizados; **P** = `assignedPortfolioOnly`
sobre asignación vigente del préstamo (un cliente compartido no amplía Loans).
**O** = cartera propia del oficial; clientes propios cuentan asignación del
cliente, no deducen automáticamente todas las relaciones de préstamos.
**R** = nueva consulta al cargar/reintentar, sin caché financiera. Todos los
campos monetarios se agrupan por moneda; no se aplica FX.
`DEFINITION VERIFIED` significa contrato leído y contrastado con fuentes y
regresiones; no afirma validación en producción. La evidencia numérica nueva
es la indicada en I; la de otros dominios procede de las suites canónicas
realmente ejecutadas en Q.

### Inicio general (T/B/P, `dashboard.view`, R)

| KPI / significado | Fuente y fórmula existente | Unidad / moneda | Fecha/período | Permiso adicional / comparación / estado |
| --- | --- | --- | --- | --- |
| activeLoans | COUNT Loans DISBURSED/ACTIVE; no aprobado sin desembolso, ni DEFAULTED | préstamos / N/A | Estado actual al snapshot | Listado con esos estados; DEFINITION VERIFIED |
| activeClients | COUNT clients.status ACTIVE y asignación del cliente si P | clientes / N/A | Actual | Directorio ACTIVE con mismo alcance; DEFINITION VERIFIED |
| portfolioByCurrency | SUM MAX(total_payable − schedulePaidByLoanSql,0), Loans DISBURSED/ACTIVE | dinero / cada moneda | Actual | No capital puro ni toda deuda viva; comparación poblacional explícita; DEFINITION VERIFIED |
| overdueByCurrency | SUM MAX(i.total_amount−i.paid_amount,0); cuota activa no PAID, positiva, vencida; préstamo LIVE | dinero / cada moneda | due_date < fecha operativa | Consume cuotas, no DEFAULTED como sinónimo; Cobranza/aging con mismo corte; DEFINITION VERIFIED |
| collectedThisMonthByCurrency | SUM payment.amount CONFIRMED, sin join que multiplique por allocations | dinero efectivamente cobrado / cada moneda | payment_date en mes local, inicio inclusivo/fin exclusivo | Report collections si operational_date equivale y mismo P/B; DEFINITION VERIFIED |
| portfolioBalance / overdueAmount / collectedThisMonth | Solo componente de los anteriores en moneda de empresa | dinero / organizations.currency | Igual a autoridad respectiva | Campos legacy no consolidan monedas; DEFINITION VERIFIED |
| monthlyCollections | Seis meses, SUM CONFIRMED, ceros por generate_series | dinero / SOLO moneda base, respuesta la identifica | payment_date con timezone de empresa | No comparativo porcentual ni serie USD nueva; DEFINITION VERIFIED |
| dueToday (nombre legacy) | Hasta seis cuotas activas positivas con due_date ≤ hoy+3; incluye atraso; LIVE | cuota/dinero por moneda, identidad | Actual, orden fecha/id | clients.view + (collections.view o loans.view), archivo autorizado; no todo vence hoy; DEFINITION VERIFIED |
| recentLoans | Cinco Loans más recientes, orden created_at/id; pagos CONFIRMED sumados después del LIMIT | fila/importe en moneda del préstamo | Estado actual, incluye estados no activos | clients.view + loans.view, archivo y P/B; DEFINITION VERIFIED |
| Progress de recientes | min(100, amountPaid/totalPayable×100), cero si denominador cero | % / N/A | Actual | amountPaid es cobro bruto; totalPayable es calendario. No afirmar % de capital/deuda cancelada. DEFINITION AMBIGUOUS para interpretación económica |

### Inicio por función (T/B; R; `dashboard.view`)

| KPI | Fuente / fórmula | Unidad, moneda, fecha | Scope / permiso / comparación |
| --- | --- | --- | --- |
| Estado de jornada, saldo inicial | cash_sessions y asignación real; OPEN/REOPENED no inventan estado persistido | jornada / moneda sesión / día operativo | Cajero propio + cash.view; Cash canónico |
| expectedCash | CASH de sessionSummary | dinero / sesión | No constituye inventario físico ni dinero declarado |
| cashFlows.opening | opening_amount | dinero / sesión | Cash summary, propietario de sesión |
| cashPayments / cashPaymentCount | CONFIRMED método CASH vinculado a sesión; SUM/count | dinero/cobros / sesión / jornada | cash.view; no TRANSFER como efectivo |
| otherPayments / otherPaymentCount | Métodos no CASH confirmados de sesión | dinero/cobros / sesión / jornada | cash.view; flujo recibido distinto de gaveta |
| inflows / outflows | Movimientos + movimientos de custodia válidos; centavos con moneyToMinor | dinero / sesión / jornada | Autoridades Cash; no añade pagos no efectivo al esperado |
| cashFlows.expected | opening + cashPayments + inflows − outflows | dinero / sesión | Misma procedencia de Cash; no ajuste físico/contable |
| recentActivity | Pagos/movimientos/custodia reales, máximo 8, orden at/kind/id | operaciones y dinero / moneda del hecho | Sin clients.view no nombres de clientes; archivo/P filtrados |
| differences / differencesInReview | diferencias reales y estados canónicos | diferencias / N/A / actual | Cajero propio, cash.view; no suma importes como cash |
| Custodia viva / allocatedAmount | cash_officer_custodies no CLOSED/CANCELLED | dinero / moneda custodia / día | Oficial propio, cash.view; no es cobranza del mes |
| registerStates | cajas y jornadas, responsable/estado real | cajas / N/A / actual | Sucursales del oficial; cash.view |
| sessionsToReview / sessionsToClose | SUBMITTED/UNDER_REVIEW y APPROVED | jornadas / N/A / actual | B; revisión/cierre por endpoints originales |
| differencesToDecide / auditsOpen | Estados existentes de diferencias y arqueos | casos / N/A / actual | B, dominio Cash; no altera estados |
| transfersToApprove/Dispatch/Receive | REQUESTED/APPROVED/DISPATCHED con sucursal origen/destino pertinente | transferencias / N/A | No duplica dos lados como ingreso |
| limitExceptionsPending | solicitudes PENDING de límite | solicitudes / N/A | Contrato administrativo de Cash; sin nuevo umbral |
| deliveriesAwaitingCashier / returnsToConfirm | entregas PENDING_CONFIRMATION del oficial y dirección | entregas / N/A | Propio, no ingreso realizado |
| businessOfficer.clients/activeLoans/balanceByCurrency/overdueByCurrency | Asignación propia, mismas autoridades de Loans/cuotas; saldo excluye mora cobrada del schedule | cantidad/dinero por moneda / actual | O/B; agregados Inicio no conceden fichas |
| overdueLoans / dueToday | DISTINCT préstamos con cuota atrasada positiva / cuotas positivas que vencen hoy | préstamos/cuotas / N/A / fecha operativa | O/B, LIVE incluye DEFAULTED únicamente si hay cuota vencida |
| pendingApproval/Documents/readyForDisbursement | Estados reales PENDING_APPROVAL/APPROVED_PENDING_DOCUMENTS/READY_FOR_DISBURSEMENT | préstamos / N/A / actual | O/B; no nuevos desembolsos |
| promisesToday / brokenPromises | OPEN con fecha hoy / anterior | promesas / N/A | O/B; promesa no cambia deuda |
| promises[] | Compromisos OPEN del día con nombre/importe | compromiso / moneda Loan | clients.view + collections.view; archivo y O/B |
| tasks.todayCount/overdueCount/items | Agenda PENDING propia, día local; máximo 6, orden scheduled_for/id | tareas / N/A / hoy o antes | agenda.view; relaciones de cliente/Loan/application exigen detalle y P/B; no títulos fuera de scope |

### Otros indicadores operativos ya implementados

| KPI / familia | Fuente, fórmula/unidad y período | Scope/permiso, refresco y comparación | Estado |
| --- | --- | --- | --- |
| Pending clients/loans/documents/disbursement | COUNT estados existentes, no monto aprobado = desembolsado | T/B/P; permiso real de cada grupo, R; fuente de drilldown | DEFINITION VERIFIED |
| Pending overdue/upcoming installments | COUNT cuotas activas con saldo positivo, LIVE; fecha < hoy / hoy..hoy+7 | T/B/P, collections.view; no envejecimiento nuevo | DEFINITION VERIFIED |
| Pending broken/upcoming promises | COUNT OPEN anterior / ventana contractual | T/B/P, collections.view; fuente promises | DEFINITION VERIFIED |
| Pending open/review sessions/differences | COUNT estados de Cash | Sesión propia o B según grupo, permiso Cash correspondiente | DEFINITION VERIFIED |
| Pending critical findings | COUNT hallazgo crítico pendiente; findingScopeSql canónico | T/B/P, reconciliation.view | DEFINITION VERIFIED |
| Pending jobs/users without branch/alerts | COUNT errores/usuarios/alertas existentes | organization.view / team.view; no cartera de clientes | DEFINITION VERIFIED |
| Pending total / critical | SUM de counts visibles / de severidad CRITICAL | T/B/P y permisos de cada fuente; NO entidades únicas entre grupos | DEFINITION VERIFIED |
| Directorio/listados total/totalPages | COUNT backend del filtro; totalPages por pageSize | Permiso clients.view/loans.view/payments.view + T/B/P, búsqueda/estado/fecha/mine existentes | DEFINITION VERIFIED |
| Pagos confirmados, recibos, cobrado hoy en página | Totales canónicos `confirmedPaymentTotals`, receiptCount, operationalTodayPaymentTotals sobre items recibidos | payments.view, T/B/P; moneda por pago; NO total global de búsqueda | DEFINITION VERIFIED; etiquetas corregidas |
| Aging: saldo/capital/interés/mora/cargos, cantidad, % cartera y días promedio por bucket | currentPortfolioCte + cuotas/allocations, buckets configurados; división protegida | reports.view, T/B/P, filtros existentes; currentSummary vs snapshot de misma fecha | DEFINITION VERIFIED; no buckets inventados |
| Aging histórico/migración/recuperación | portfolio_aging_snapshots y hechos del período | reports.view, T/B/P, moneda, months; snapshot histórico no actual | DEFINITION VERIFIED |
| Tasas ponderada/simple, peso, principalBalance, loanCount | SUM(weight×annual_rate)/NULLIF(SUM(weight),0); AVG; peso seleccionado y agrupación método/base/día/moneda | reports.view, T/B/P, filtros de cartera/tasa; actuales o snapshots, no TIR nueva | DEFINITION VERIFIED |
| Tasas: distribución/excepciones | Rangos implementados por motor existente; datos reales de método/tasa | Mismo scope/filtros; no scoring nuevo | DEFINITION VERIFIED |
| TOTAL_COLLECTED / PRINCIPAL_RECOVERED | Pagos confirmados atribuidos / principal allocations canónicas | collection-goals.view; goalById/P, moneda/scope/meta y startsOn..effectiveTo | DEFINITION VERIFIED |
| INTEREST_COLLECTED / LATE_FEE_RECOVERED | Componentes interest / late_fee de hechos canónicos | Mismas dimensiones de meta, no cobro bruto | DEFINITION VERIFIED |
| PAYMENT_COUNT / LOANS_REGULARIZED | Cantidad de pagos / regularización según autoridad existente de meta | Mismo período/scope; enteros, no ingresos | DEFINITION VERIFIED |
| CLIENTS_CONTACTED / PROMISES_KEPT | Contactos/promesas operativos reales, conteos según meta | No pago ficticio, ni modifica installments | DEFINITION VERIFIED |
| OVERDUE_PORTFOLIO_RECOVERED / AGING_BALANCE_REDUCTION | Autoridad de cartera/aging y baseline guardado de meta | Requiere snapshot al cierre histórico; no genera pasado | DEFINITION VERIFIED |
| Metas: % avance/restante/requerido diario/proyección/tendencia/cambio previo | helpers existentes; target explícito, elapsed/remainingDays y previousValue; denominador cero protegido | Mes/meta, timezone de empresa; CLOSED usa finalResult + ajustes, no sobrescribe | DEFINITION VERIFIED; proyección NO dinero recibido |
| Caja summary / arqueo / físico / tránsito | Autoridades de Cash por moneda y estado | cash.view y acciones propias, T/B; no consolidación FX | DEFINITION VERIFIED; P0-2/P0-4 |
| Contabilidad: trial balance/resultado/conciliación/pendientes de período | Asientos/events/periods y reportes financieros canónicos | accounting/reports permissions + company scope cuando corresponde | DEFINITION VERIFIED; P0-3/P0-4 |
| Día operativo: totales moneda/snapshot/pendientes | reconciliation existente, barrera y cierre empresarial OCL | Cierre/reapertura autorizados; consulta snapshot vs actual distintos | DEFINITION VERIFIED; no modificación OCL |
| Infraestructura: request count/error/latency, pool, event loop, memoria/workers | metricsSnapshot y workerLoopsHealth; unidades ms/bytes/requests/estado | audit.view, proceso; no dato de empresa ni KPI de deuda | DEFINITION VERIFIED |

No existe en Inicio un KPI separado de desembolsos del período, capital puro
pendiente, castigo o recuperación neta por reverso. Existen fuentes/reportes
para esos conceptos, pero no se agregó una tarjeta para satisfacer la lista.
Tampoco se añadieron filtros de semana/año/comparativo porcentual/export de
Dashboard donde no existen. Un KPI nuevo requiere contrato y autorización.

## D. Existing-first

- REUTILIZADO: repositorio/transacción/RLS, contexto operativo de Reportes,
  `hasPermission`, `canReadArchivedClients`, portfolio scope, findingScopeSql,
  Loans balance SQL, Cash summary, API services y componentes de error existentes.
- EXTENDIDO: opt-in de snapshot de solo lectura en la misma transacción, flags
  de scope de lectura en Home/pendingWork, cancelación de suscripciones Web.
- CORREGIDO: exposición de detalle, conteos de cartera, mezcla temporal de
  tarjetas/gráfico, estados de error y etiquetas de universo de Pagos.
- NUEVO: pruebas e informe/runner runtime; ninguna entidad/tabla/API financiera,
  calculadora, caché, permiso, workflow ni plataforma paralela.

## E. Financial Accuracy

El saldo del panel sigue el helper financiero existente: monto del calendario
menos pagos confirmados fuera de mora. No se convirtió en capital principal.
La mora sigue cuotas activas positivas de Loans LIVE. DEFAULTED es un estado
formal, no criterio suficiente de vencimiento. Un ACTIVE vencido aparece;
un PAID/CANCELED/READY no añade mora viva. No se cambió la máquina de estados.

Cobranza mensual cuenta el pago una vez, independientemente de allocations.
Incluye el importe recibido, no solo capital/interés. VOIDED no cuenta. Un
abono a capital sigue siendo cobro real y el engine de Payments determina su
aplicación; Dashboard no reparte ni reclasifica. Una solicitud de reverso no
es reverso ejecutado. La cobertura Financial E2E/operational corrections
valida esas transiciones; no se reimplementaron en el panel.

Cash expected, declarado e inventario físico no son equivalentes. Se conservaron
métodos no CASH, custodia, tránsito, cierres e invariantes contables. Totales
contables, devengo e ingresos no se igualan a suma bruta de Payments.
NUMERIC/centavos permanecen en autoridades; conversión Number/float del DTO
es presentación existente, no cambio de persistencia/cálculo protegido.

## F. Multi-Currency

- Fixtures DOP y USD; tarjeta general entrega DOP110 y USD20 separados.
- Scalar legacy DOP110; no 130 ficticio. Portfolio DOP2093 y USD1080 separados.
- Gráfico solo moneda base, identificado por `monthlyCollectionsCurrency`.
- No tasa FX, consolidación, total global de dos monedas ni nueva serie.
- Pagos, Cash, accounting y reporting conservan moneda canónica, probados por
  sus suites. Ausencia de una moneda en un agregado representa cero de esa
  moneda, no error de red; un error HTTP se muestra como error.

## G. Date & Period

La fecha se obtiene en backend con CURRENT_TIMESTAMP AT TIME ZONE de la
organización. No depende del reloj del navegador. `/dashboard` usa un solo
snapshot y fecha. El filtro mensual usa instantes de medianoche local en
payment_date, inicio inclusivo/fin exclusivo, sin función sobre columna en
el rango indexado. USD no contamina gráfico DOP.

Fixture de límite: día primero 03:59:59 UTC en Santo Domingo pertenece al
mes previo: DOP7 en barra anterior, DOP110 en actual. Reportes generales
utilizan operational_date: solo son comparables si corte, población y
clasificación de fecha son equivalentes. Importados/retroactivos pueden
legítimamente diferir entre fecha de operación y timestamp de recepción.
No se cambió la fecha histórica ni se afirmó prueba específica de cada
transición DST/año en Dashboard. Las suites existentes de reporting/date
cubren otros cortes; no se añadió KPI semanal/anual ausente.
Snapshots de aging/metas/cierres conservan corte y semántica; nunca se
sobrescribieron para hacerlos coincidir con el presente.

## H. Authorization

Router exige dashboard.view; prueba HTTP real loopback devuelve 403
PERMISSION_DENIED sin ese permiso. La sesión/autenticación de la fixture se
inyecta para esta prueba de router: no constituye nuevo E2E DPoP de navegador.
El middleware global existente refresca permisos, tenant y scope por solicitud.

Inicio agregado no concede datos personales. due requiere clients.view y
collections.view o loans.view; recientes clients.view y loans.view. Promesas
identificables clients.view+collections.view. Archivo usa la regla canónica.
Cash workspace exige cash.view además de función; sin permiso se presenta
GENERAL, sin aumentar privilegios. Agenda valida las relaciones aunque solo
haya loan_id/application_id y no client_id. La tarea asignada no habilita
lectura de una cartera ajena. Cajero sin clients.view no recibe nombres de
clientes en actividad. RLS/FORCE RLS y scope actual preservados.

Las pruebas emplean CUSTOM con conjuntos efectivos distintos, pérdida de
permisos entre consultas, dos tenants, otra sucursal y cliente compartido.
Drilldown sigue por endpoints autorizados originales; no se otorgó acceso al
recurso por hacer clickable una tarjeta. Sus pruebas RBAC/IDOR/roles custom,
archive y exports se ejecutaron en suites completas. No se certifica una
sesión real multitenant de navegador ni navegación en producción.

## I. Dashboard vs Reporting

Universo numérico nuevo: cartera propia del oficial, mismas sucursales
permitidas, mes local hasta fecha operativa, pagos CONFIRMED, monedas separadas.
Todos son datos sintéticos. La comparación se ejecutó con `reportData` real.

| KPI | Comparación | Panel | Autoridad/reporte | Diferencia | Explicación |
| --- | --- | ---: | ---: | ---: | --- |
| Cobranza DOP propia | collections, mismo período/P/B/DOP | 110 | 110 | 0 | Incluye mora10, allocations50+60 no duplican |
| Cobranza USD propia | collections, mismo período/P/B/USD | 20 | 20 | 0 | No se convierte a DOP |
| Cobranza DOP empresarial | Confirmados de todo scope fixture | 140 | 110 propio +30 otro oficial | 0 | No incluye VOIDED999 ni DOP7 mes previo |
| Portfolio propio DOP | schedulePaidByLoanSql, DISBURSED/ACTIVE | 2093 | 2200−(110−10)−7 | 0 | No principal puro; mismo helper |
| Portfolio propio USD | Mismo helper, ACTIVE | 1080 | 1100−20 | 0 | Moneda separada |
| Vencido DOP propio | Cuotas LIVE activas positivas | 1550 | 450+550+550 | 0 | Incluye DEFAULTED con cuota vencida; excluye PAID/CANCELED |
| Vencido USD propio | Cuota positiva vencida | 550 | 550 | 0 | Pago recibido y actualización de cuota son hechos distintos en fixture |
| ActiveLoans propio | Lista DISBURSED/ACTIVE | 3 | 3 | 0 | READY/DEFAULTED/PAID/CANCELED no active-count |
| Pendientes vencidos propios | Universo de drilldown cuota | 4 | 4 | 0 | Antes5 por préstamo ajeno; D14-05 |
| Actual barra DOP vs tarjeta | Mismo snapshot de respuesta | 110 | 110 | 0 | Inserción concurrente1 no parte respuesta; nueva consulta111 |
| Barra anterior | Mes previo local | 7 | 7 | 0 | 03:59:59 UTC aún día previo local |

No se igualan artificialmente portfolio del panel DISBURSED/ACTIVE y cartera
viva de Reportes que puede incluir DEFAULTED. Tampoco cliente asignado con
cliente accesible por préstamo compartido, cobrado con ingreso devengado,
recibo de página con toda la búsqueda, caja esperada con físico, ni snapshot
cerrado con estado actual. Esas diferencias son poblacionales/temporales,
no prueba de corrupción financiera. La fila USD fixture no pretende demostrar
una aplicación de pago real: para ello se ejecuta Financial E2E canónico.

## J. Frontend

Se conserva diseño, formatos, botones y widgets existentes. Loading termina
en error; no skeleton infinito ni cero falso. Retry útil sin asumir éxito.
Reload limpia resultados/errores y cancela consultas anteriores; OnDestroy
cancela las que sobreviven a cambio de ruta/contexto. Tres regresiones reales
fueron RED (14 PASS/3 FAIL) y GREEN (17/17).

Pagos calculaba resúmenes sobre la página, pero decía TOTAL REGISTRADO /
COBRADO HOY sin aclararlo. Test de DOM RED; etiquetas ahora CONFIRMADOS EN
ESTA PÁGINA / RECIBOS DE ESTA PÁGINA / HOY EN ESTA PÁGINA. No se cambió la suma,
el endpoint, la paginación ni se creó total global. Test y suite Web GREEN.

No se cambió el porcentaje de recientes: cobro bruto y calendario no permiten
prometer porcentaje de capital cancelado, especialmente con mora o abono a
capital que modifica calendario. Definición de ese progreso pendiente P2.
No hubo E2E manual de todo navegador/tenant en esta tarea: DOM/HTTP/PG son
los tipos de evidencia efectivamente ejecutados.

## K. Cache & Freshness

Dashboard no cachea cifras en backend ni localStorage. Reconsulta la fuente;
revocación y nuevo pago se reflejan en la siguiente petición. Requests viejas
ya no pueden sustituir las nuevas. Las preferencias visuales no son caché
financiera. No se agregó TTL, invalidación por evento, polling ni socket.
Snapshots de otros módulos son historia explícita con fecha, no caché actual.

Un snapshot consistente de `/dashboard` no convierte `/home` y
`/pending-work` en una transacción distribuida: son peticiones separadas.
El panel tampoco se actualiza automáticamente mientras queda abierto. Un
cambio en vuelo puede estar en la siguiente recarga; no se afirma realtime.
Home conserva múltiples consultas READ COMMITTED (P2 de corte compuesto),
sin modificar el contrato financiero de Cash. El GET de aging puede sembrar
idempotentemente buckets de configuración con su mecanismo existente; no es
una consulta SQL puramente read-only, pero no registra pagos/asientos/cierres.
No se cambió esa política financiera/configuración protegida.

## L. SQL Performance

Ejecución real con PostgreSQL17/Node24.18, mismo código, canonical ACL runtime
no propietario, FORCE RLS, dos tenants, tres sucursales cada uno y ANALYZE.
No extrapolar a hardware/volumen/contención de producción ni SLA contractual.

| Dataset | Clientes | Loans | Installments | Payments | Allocations | Audit |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Grande | 5000 | 6000 | 72000 | 33600 | 33600 | 100801 |
| Pequeño | 300 | 400 | 4800 | 2240 | 2240 | 6721 |

Benchmark existente perf-bench, seleccionado solo Dashboard, 20 mediciones
seriales luego 4 clientes concurrentes durante5s (sin writes financieros).

| Dataset | Serie p50/p95 ms | Concurrente p50/p95/p99 ms | Peticiones / errores | req/s |
| --- | --- | --- | --- | ---: |
| Grande | 39.2 / 40.2 | 50.6 / 59.5 / 188.9 | 381 / 0 | 75.6 |
| Pequeño | 9.3 / 9.9 | 12.2 / 15.2 / 18.3 | 1610 / 0 | 321.4 |

Deadlocks0 y temp files0 incrementales en ambos ensayos. Warm cache local;
no prueba de arranque frío/restart ni carga de todos los módulos a la vez.

`perf-explain` obtuvo los seis SELECT reales de Dashboard con parámetros y
EXPLAIN ANALYZE BUFFERS. Agregado de monedas31.0ms, meses19.3ms,
counts2.5ms, vencidas0.163ms, recientes0.106ms, contexto0.014ms.
Índices usados: payments_tenant_date_id_135, payment_allocations_late_fee_135,
installments_due, loans_tenant_created_080 y payments_loan_type. El agregado
empresarial de schedule lee pagos del tenant y utiliza hash/parallel append:
secuencial selectivo por universo grande no equivale automáticamente a defecto.
No spills ni N+1 de conexiones: seis consultas constantes; LATERAL de pagos
solo para cinco recientes, no para todos los préstamos. LIMIT aplicado antes
de agregar recientes y filtro de archivo antes del LIMIT.

Ensayo adicional real de scope con ambos tenants: activos3600/240, cada una
de sus tres sucursales contrastada con COUNT canónico; cartera asignada activa
1193/75. Cuatro lecturas asignadas concurrentes consistentes en74.87ms/7.42ms
para cada lote. Setup debió satisfacer elegibilidad y asignación de sucursal
existentes: PostgreSQL rechazó dos setups incompletos; no se debilitó ninguna
barrera. No es p95 de cartera asignada ni benchmark de todos los dashboards.
No nueva migración/índice/cache ni optimización especulativa. Antes de escalar,
repetir con volumen, cardinalidad, hardware y carga simultánea representativos.

## M. Concurrency

D14-04 inserta un pago CONFIRMED real en cluster aislado entre consulta de
importe y consulta de meses usando otra conexión. Queries siguen siendo reales;
solo se observa la frontera entre ellas. RED: tarjeta110/barra111. GREEN:
tarjeta110/barra110; nueva lectura111. El opt-in captura snapshot antes de
set_config/contexto y no bloquea escrituras. Se usa un solo cliente/pool
canónico; no se agregó lock a pagos ni nueva guarda financiera.

Pago/reverso/desembolso/cierre/reasignación conservan contratos y locks
existentes; sus carreras ejecutadas por suites P0, financial operations,
OCL y portfolio transfers siguen PASS. No se atribuye al Dashboard una nueva
prueba de cada combinación interdominio ni atomicidad entre endpoints.
Permisos/contexto frescos y cancelación Web evitan mostrar respuestas previas;
no hay bloqueo de cartera para impedir cambios legítimos mientras se lee.

## N. Findings

Todos los fixes siguientes están autorizados por Audit14 para permisos,
read-model/query/UX sin cambio semántico financiero. No daños en datos reales
observados: se reprodujeron con fixtures aisladas.

| ID / severidad | Expected / actual y autoridad | RED / causa | Fix mínimo / GREEN / impacto |
| --- | --- | --- | --- |
| D14-01 P1 | dashboard.view permite agregado, no ficha/PII ni archivo | Due/recientes devolvían nombres/teléfonos sin permiso cliente/dominio; tests negativos FAIL | Filtrar permisos antes del SELECT y lifecycle antes de LIMIT; runtime GREEN. Privacidad corregida sin cambiar totales |
| D14-02 P1 | Función no concede permiso; tareas/promesas respetan relación real | Home mostraba promesas con dashboard.view; tarea loan-only eludía control de cliente; contexto Cash sin cash.view | Reusar permisos, scope/lifecycle en detalles, vincular application/loan aunque client_id NULL; fallback GENERAL sin cash.view. GREEN, sin alterar Cash |
| D14-03 P2 | Error visible, petición antigua cancelada y retry | Tres tests UI FAIL: spinner/estado anterior/resultados obsoletos | Estados de carga/error separados, reset, unsubscribe y OnDestroy; 17/17 GREEN |
| D14-04 P1 | Misma respuesta, mismo corte monetario | PG real110≠111 entre queries por READ COMMITTED | Opt-in REPEATABLE READ READ ONLY en transacción existente; GREEN110=110, consulta nueva111; ningún payment modificado |
| D14-05 P1 | Count y drilldown misma cartera | OVERDUE_INSTALLMENTS5 vs4; falta assignedOnly en pendingWork | Pasar scope, préstamos/clientes propios y findingScopeSql; cuotas positivas canónicas. GREEN4, sin nuevo cálculo de mora |
| D14-06 P2 | Dashboard consulta no crea versión de política | policyFor fallback legacy intentaba FOR UPDATE/crear versión; snapshot read-only detectó25006 | Reutilizar operationalContext de Reportes (organizations currency/timezone); counts de políticas/facts sin cambios. GREEN |
| D14-07 P2 | Universo de resumen de página explícito | DOM no aclaraba alcance, suma parcial parecía global; test RED | Solo etiquetas de página; test DOM GREEN; no cambio de sumas/API ni nuevo KPI |

No P0 demostrado en Dashboard. P1 encontrados corregidos; no se redujeron
assertions, casos P0 ni protección contable para conseguir GREEN.

## O. Classification

- EXISTS AND WORKS: Loans/cuotas/pagos reales, cálculos, mora LIVE, currencies,
  reportes, metas/aging/tasas, Cash/Accounting/OCL, RLS/RBAC/audit existentes.
- EXISTS PARTIALLY: actualización continua y corte único entre peticiones de
  Inicio; soporte actual es recarga, no realtime ni transacción distribuida.
- DEFECT CONFIRMED: D14-01..07, corregidos y comprobados según N.
- DEFINITION AMBIGUOUS / BUSINESS DECISION REQUIRED: progreso de recientes
  como porcentaje económico, no simplemente fórmula visual; si debe medir
  capital o deuda cancelada, definir contrato y autoridad antes de modificarlo.
- MISSING: KPI de desembolso del período/export/comparativo/semana/año de
  Dashboard no existen como tales; existen reportes equivalentes reutilizables.
- PROTECTED CORE CHANGE REQUIRED: ninguno implementado/requerido para fixes
  demostrados. Redefinir dinero/cálculo del progreso no está autorizado aquí.

## P. Files Changed

Paths relativos a raíz de repositorio. Cambios de esta tarea, separados del
diff acumulado anterior.

| Archivo | Clase / cambio | Motivo / impacto / pruebas |
| --- | --- | --- |
| backend/src/core/database/connection.ts | EXTENDIDO: opt-in de transacción read-only snapshot | D14-04; default BEGIN intacto; concurrencia y suite completa |
| backend/src/core/database/repository.ts | EXTENDIDO: pasar opción al mismo withTenant | Sin otro repositorio ni pool; mismos tests |
| backend/src/modules/dashboard/dashboard.service.ts | CORREGIDO: permiso detalle, lifecycle, contexto readonly y snapshot | D14-01/04/06; agregados financieros sin fórmulas nuevas |
| backend/src/modules/dashboard/home.service.ts | CORREGIDO: permisos Cash/promesas/tareas y scope de detalle | D14-02; no dinero/estados Cash |
| backend/src/modules/dashboard/home.repository.ts | CORREGIDO: filtros de PII/archive/portfolio y desempates | D14-02; relaciones existentes, no modelo nuevo |
| backend/src/modules/operations/operations.service.ts | CORREGIDO: pasar assignedOnly | D14-05; permiso de cada grupo preservado |
| backend/src/modules/operations/operations.repository.ts | CORREGIDO: scope de pendientes/findingScopeSql/positividad | Read-model, no engine de mora ni cierre |
| frontend/src/app/features/dashboard/pages/dashboard.page.ts/html | CORREGIDO: error/retry/cancelación/reset | D14-03; sin rediseño |
| frontend/src/app/features/dashboard/pages/dashboard.page.spec.ts | EXTENDIDO: 3 regresiones de HTTP/race | No suite financiera P0 tocada |
| frontend/src/app/features/payments/components/payments-overview.component.html | CORREGIDO: etiquetas de universo | D14-07 presentación; sumas intactas |
| frontend/src/app/features/payments/components/payments-overview-metrics.spec.ts | NUEVO: prueba DOM de alcance | No existía prueba de etiqueta financiera de página |
| backend/test/postgres-dashboard-audit.test.ts | NUEVO: 27 contando raíz, fixtures/services/PG reales | Precisión/read/privacy/scope/concurrencia; no motor paralelo |
| deployment/tests/dashboard-runtime.test.sh | NUEVO: runner aislado con propietario/runtime distintos | Reutiliza restore/ACL canónicos, no mecanismo nuevo de privilegios |
| Este informe; docs/PROJECT_STATE.md, ARCHITECTURE.md, DECISIONS.md, INVARIANTS.md, TESTING.md | Documentación | Estado, contrato de lectura y comandos; no auditoría P0 paralela |

## Q. Regression Results

Ejecuciones finales sobre implementación de esta tarea; no conteos históricos
presentados como reejecución. Resultados solapados NO se suman.

| Gate | Resultado / evidencia |
| --- | --- |
| Dashboard SQL/privacy/scope + runtime | PASS27/27, sin skip, rol dashboard_runtime no owner/super/BYPASS; FORCE RLS |
| Dashboard Web | PASS17/17 dentro de suite; 3 RED corregidos |
| Payment page summary DOM | PASS1/1 dentro de suite; RED antes de etiqueta |
| Reporting/Exports/Customers/Loans/Portfolio/Collections/Payments/Delinquency/Disbursement/Cash/Accounting/Closings | PASS casos PG y backend relevantes en suites completas; fallo PDF de amortización separado abajo |
| Tenant/branch/portfolio/RLS/custom roles/revocation/archive/sensitive export/Audit/Notifications/Loan SoD/Accounting SoD | PASS suites canónicas existentes de backend/PG; no nuevas reglas de autorización |
| P0-1 | PASS 19 PG de payment-concurrency + unitarios P0 de redondeo/reduced-term; dentro de runs finales |
| P0-2 | PASS raíz+17 subcasos cash-p0 y suites Cash/Payments/receipts existentes; no se fija149 por cambios de inventario |
| P0-3 | PASS raíz+14 accounting-p0 y suites accounting/ledger/periods/close/reporting existentes; no se fija200 histórico |
| P0-4 / Financial E2E | PASS31/31, raíz+30, dentro de PostgreSQL completo |
| PostgreSQL full | PASS887/887, 131 archivos,0 FAIL/0 SKIP; cluster aislado151; incluye nuevo27 |
| Backend full (serial final) | FAIL global:971 PASS/3 FAIL/190 SKIP, total1164 |
| Backend full (primera corrida con carga paralela) | 970 PASS/4 FAIL/190 SKIP: tres PDF + worker backoff temporal; serial final vuelve a pasar worker sin tocarlo |
| Frontend full | PASS1213/1213, ChromeHeadless |
| Typechecks | PASS backend, test nuevo estricto, frontend app y spec |
| Production builds | PASS backend y frontend después de correcciones |
| Migration integrity | PASS dentro de backend; no schema/migraciones/baseline cambiados |
| Runtime privileges | PASS runner runtime nuevo + regresiones deployment; ACL canónicos sin cambio |
| Deployment contract | PASS; incluye baseline vigente/backup-role/preload y contratos existentes |
| Upgrade/fresh install/backup-restore operativo | No se reejecutaron como instalación real: no cambio de schema/package/ACL. Restore de baseline y reaplicación runtime ACL sí ejecutados. Evidencia operativa previa en PROJECT_STATE, no nueva certificación |
| Frontend architecture | FAIL explicit-any preexistente financial-reporting.models.ts:36; no se modificó |
| git diff --check / shell syntax runner | PASS |

Los190 skips backend son tests dependientes de PostgreSQL ejecutados en runner
completo separado y prueba Dart sin proyecto correspondiente; no se ocultan.
PostgreSQL completo tiene0 skips. Tres FAIL backend son los conocidos:
`exports the amortization view as a user-friendly PDF`,
`una nómina sin cerrar avisa de que puede cambiar`,
`los días trabajados solo aparecen cuando se prorrateó`.
Constaban en PROJECT_STATE al inicio, siguen iguales; no se alteró código PDF,
reglas/tests financieros ni assertions para ocultarlos.

### Matriz prioritaria 40 escenarios

PASS indica ejecución en prueba focalizada o regresión existente identificada;
STATIC describe inspección, no se transforma en PASS de ejecución.
NOT APPLICABLE no crea una capacidad inexistente.

| # | Escenario | Resultado / evidencia |
| --- | --- | --- |
| 01 | A no observa B | PASS PG nuevo27/runtime; aggregates/detail y volumen aislados |
| 02 | Sucursal restringida | PASS PG nuevo y tres sucursales/dataset benchmark |
| 03 | Cartera propia | PASS shared customer/other loan y pendingWork |
| 04 | OWNER empresarial autorizado | PASS agregado empresarial fixture y benchmark3600 |
| 05 | Rol personalizado limitado | PASS CUSTOM con permisos parciales, sin PII y función sin cash.view |
| 06 | Permiso revocado | PASS router403 y lectura siguiente sin detalle |
| 07 | Aprobado no desembolsado | PASS READY no active count; no KPI desembolsos nuevo |
| 08 | Anulado no infla | PASS VOIDED999 excluido; Financial E2E reversos |
| 09 | Pago parcial | PASS DOP cuota450 y helper paid100, no duplicación |
| 10 | Abono a capital | PASS P0-1/P0-4/operational corrections canónicos; panel conserva recibido bruto |
| 11 | Dos allocations | PASS50+60 produce110, no220 |
| 12 | Loan cerrado | PASS PAID/CANCELED no mora viva, Financial E2E |
| 13 | Vencida parcialmente pagada | PASS450 en DOP1550 |
| 14 | Cuota totalmente pagada | PASS PAID excluida y P0-4 |
| 15 | Denominador cero | PASS helpers de metas/tasas en suites; fórmula de progreso inspeccionada, sin índice nuevo |
| 16 | Null porcentaje | PASS portfolio/goals suites; no delta de Dashboard inexistente |
| 17 | Dos monedas | PASS DOP/USD y P0-4 |
| 18 | Día/timezone | PASS03:59:59UTC pertenece mes previo local |
| 19 | Último día de mes | PASS ese instante pertenece día previo/último mes; no prueba especial de todas las zonas DST |
| 20 | Comparación períodos | PASS actual110/prior7 y suites metas/historia; delta Dashboard NOT APPLICABLE |
| 21 | Mismo reporte/período | PASS reportData real110/20, diferencia0 |
| 22 | Snapshot vs actual | PASS suites aging/goals/OCL; no confundir poblaciones/cortes |
| 23 | Archivado | PASS detalle oculto/agregado preservado/acceso con permiso explícito |
| 24 | Ranking sin permiso | PASS detalle[], consulta negada por permisos |
| 25 | Drilldown ajeno | PASS suites loan/customer/collections RBAC/IDOR; Dashboard no concede permiso |
| 26 | Cambio rápido filtros/contexto | PASS reload cancela anterior y destroy; no nuevo filtro inexistente |
| 27 | HTTP no cero | PASS UI500/403, error visible/no loading perpetuo |
| 28 | Caché empresas | No caché Dashboard (STATIC); PASS tenant reads distintos |
| 29 | Caché carteras | No caché Dashboard (STATIC); PASS scoped reads y revocación |
| 30 | Paginación estable | PASS rankings date/id; suite reports/exports y listados existentes |
| 31 | Pago concurrente | PASS RED110/111→GREEN110/110→nueva111 |
| 32 | Reverso solicitado sin ejecutar | PASS operational corrections/Financial E2E/accounting reversal requests; no equivalencia solicitud=VOIDED |
| 33 | Negativo legítimo | PASS P0-3/P0-4 compensadores/reporting; cashflow distinto de cobrado bruto; no negativo nuevo en KPI |
| 34 | Export filtro Dashboard | NOT APPLICABLE export Dashboard no existe; PASS export/report scopes existentes, sin crear export |
| 35 | Read sin side effects | PASS counts payments/accounting/audit/sessions/policyVersions constantes; READ ONLY de dashboard |
| 36 | Volumen sin cross-tenant | PASS6000/400,3600/240 y branch/assigned counts contrastados |
| 37 | Sucursales permisos distintos | PASS RLS runtime y suites branch access; tres branches fixture/perf |
| 38 | Reasignación | PASS suites portfolio officer/transfer concurrency; autoridad asignación actual conservada |
| 39 | Usuario multiempresa | PASS suites identidad/membership existentes; tenant fixtures; no sesión manual multitenant browser nueva |
| 40 | Widget oculto sigue seguro API | PASS runtime/HTTP backend permission cases, frontend no autoridad |

Logs locales diagnósticos no versionados: `/tmp/dashboard-pg-full.log`,
`dashboard-runtime-final.log`, `dashboard-backend-serial.log`,
`dashboard-frontend-final.log`, `dashboard-perf.log`,
`dashboard-perf-scopes.log`, `dashboard-test-types.log`,
`dashboard-types-backend-final.log`, `dashboard-build-backend.log`,
`dashboard-build-frontend-final.log`, `dashboard-deployment.log`.
RED: `dashboard-red.log`, `dashboard-ui-red.log`, `dashboard-snapshot-red.log`,
`dashboard-pending-red.log`, `dashboard-tasks-red.log`,
`dashboard-page-metrics-red.log`. Esos logs temporales no son requisito de
operación; las pruebas/versionado del código y este informe son la evidencia
reproducible. No incluyen datos de producción ni secretos.

## R. Financial Core

STATUS: **PROTECTED**. Financial semantics modified: **NO**.

Comparación contra entrada: ninguna autoridad en Loans/Payments/Cash/
Accounting/Reporting/Workouts ni migración/test P0 cambió durante esta tarea.
La única presentación Payments tocada son etiquetas; fórmulas/cálculos intactos.
Shared connection/repository mantiene default BEGIN/locks/RLS/rollback; snapshot
solo opt-in de Dashboard. Operations cambia lectura/scope, no cierres.
No actualización de baseline financiero ni recertificación silenciosa.

## S. Remaining Risks

- P0 Dashboard demostrado abierto:0. P1 Dashboard demostrado abierto:0.
- P2: definición económica del progreso de recientes; lectura compuesta Home
  READ COMMITTED y endpoints separados; necesidad de recargar para frescura.
  Aging GET puede inicializar configuración, distinto de lectura SQL pura.
- P3: promesa autorizada por collections.view puede enlazar ficha Loans que
  además exige loans.view; un usuario parcial puede encontrar403 legítimo.
- Business decisions: qué representa progreso (cobro bruto/calendario vs
  capital/deuda); no inventar fórmula ni SLA/realtime/FX. Si cambia autoridad
  financiera, pedir autorización específica.
- Performance: ensayo local limitado a dos datasets y4 lectores; no cold
  start, soak prolongado ni producción; revisión de índices solo con plan real.
- Protected changes: ninguno necesario para remediaciones demostradas.
- Known unrelated:3 PDF FAIL y explicit-any gate; worker backoff fluctuó bajo
  carga pero pasó serial final sin cambios. Advertencia pg.query simultánea en
  tests/código heredado para futura compatibilidad pg9; no upgrade aquí.
- Production: artefacto reproducible limpio, release commit, restore operativo,
  Debian/headers/hardware/servicios externos según pendientes canónicos.
  No se declara producción lista ni se resuelven tareas externas por inferencia.

## T. Recommendations

1. Revisar el diff acotado y usar tests/runtime nuevos para futuras lecturas
   de Inicio; mantener clientes/archivo/cartera como backend authority.
2. Antes de producción, resolver gates PDF/arquitectura en sus tareas, realizar
   validaciones operativas pendientes y repetir benchmark representativo.
3. Definir progreso de recientes antes de cambiar su significado; reutilizar
   saldo/allocations canónicos si se autoriza. No crear motor de KPI paralelo.
4. Si se exige un corte único adicional de Home o frescura automática, diseñar
   explícitamente su contrato y pruebas; no prometer coherencia entre endpoints
   separados mediante una nueva transacción distribuida o caché monetaria.

### Veredictos

- **DASHBOARD ARCHITECTURE ASSESSED**: inventario/fuentes/filtros documentados.
- **FINANCIAL KPI ACCURACY ASSESSED**: autoridades y números probados, con la
  interpretación de progreso claramente pendiente; no nueva definición.
- **TENANT / BRANCH / PORTFOLIO METRICS SECURITY ASSESSED**: alcance local
  HTTP/PG/RLS/permissions probado, no afirmación de despliegue autenticado real.
- **DASHBOARD / REPORTING CONSISTENCY ASSESSED**: universos equivalentes
  comparados numéricamente y diferencias de población/corte explicadas.
- **DASHBOARD UX & FRESHNESS ASSESSED**: errores/cancelación probados; frescura
  es recarga, no realtime ni atomicidad entre endpoints.
- **DASHBOARD PERFORMANCE ASSESSED**: volumen/plans/latencia/limits reales,
  límites de evidencia explícitos.

**DASHBOARD & OPERATIONAL METRICS ASSESSED**

**DASHBOARD — BUSINESS DECISIONS PENDING** en el corte Audit14 (interpretación
del progreso); resuelta por la autorización y remediación Audit14.1 en §U.

ASSESSED no significa backend global PASS ni READY FOR PRODUCTION.

## U. LOAN CAPITAL REPAYMENT PROGRESS — FUNCTIONAL POLICY FINALIZATION

Audit14.1 · 2026-10-10. Remediación focalizada autorizada por el usuario.
Esta sección resuelve la decisión de progreso pendiente de Audit14; las
secciones anteriores conservan la evidencia histórica de aquel corte.

### A. Baseline

- Producto detectado: **1.3.19**, backend/frontend; HEAD de entrada
  `43a17b3` (release existente). No se creó commit.
- Repository schema / expected / baseline / última migration: **151**.
  Base local consultada exclusivamente en modo read-only: **151**, PostgreSQL
  **17.11**, `session_user=current_user=algocredito`. Producción no consultada.
- Working tree de entrada: **limpio**. Comparación de contenido contra el
  estado de entrada; trabajo ajeno preservado, sin reparación de datos reales.
- Financial Core: **PROTECTED**. Sin cambios a sus motores, contratos, saldos,
  migrations, estructuras financieras, auditorías P0 ni fixtures/assertions P0.

### B. Previous Behavior

Etiqueta **Progreso**; Angular calculaba
`min(100, amountPaid / totalPayable * 100)`, o cero sin denominador.
`amountPaid` era todo el cobro CONFIRMED y `totalPayable` el calendario, no
capital. Por tanto, intereses/mora/cargos podían avanzar la barra y el límite
visual podía ocultar una inconsistencia. Era una definición pendiente, ahora
formalmente resuelta: **Capital amortizado**.

### C. Approved Definition

Se consume **`loan-accounting.repository.loanSnapshot(..., false)`**, autoridad
existente de la posición financiera del préstamo, en la misma conexión y
snapshot read-only del Dashboard:

| Dato | Autoridad / tratamiento |
| --- | --- |
| Capital original | `snapshot.principalMinor`, procedente de `loans.principal` NUMERIC. No monto solicitado, total de cuotas ni saldo pendiente. |
| Capital amortizado confirmado | `snapshot.principalPaidMinor`: componentes `payment_allocations.principal_amount` unidos a su Payment por tenant/id y restringidos a ese loan y `CONFIRMED`. Se reutiliza el lector; Dashboard no copia esa consulta ni reparte cobros. |
| Disponibilidad | `loans.disbursed_at`, escrito por desembolso confirmado o workout aplicado; no inferir solo desde status. Reverso de desembolso limpia esa evidencia mediante el contrato existente. |
| Cuotas y parciales | Solo el componente principal decidido por el engine, no el importe bruto ni el número de cuotas. |
| Abonos extraordinarios | La autoridad incluye allocations a nivel Loan con cuota NULL. Tanto REDUCE_TERM como REDUCE_PAYMENT dejan el principal original intacto y aportan el capital confirmado. |
| Reverso ejecutado / anulación | Payment VOIDED deja de contribuir. Se conserva historia original; no restar por segunda vez un evento contable compensatorio. |
| Reverso pendiente | No hay workflow de solicitud pendiente de reverso de Payment en el modelo vigente: el endpoint de anulación ejecuta el reverso. Una intención/no ejecución no cambia CONFIRMED. No fabricar otro workflow para la prueba; las solicitudes contables de reverso de asiento son otro dominio. |
| Cambios de tasa | No cambian el capital original ni el reparto de cobros anteriores. |
| Workout | El origen mantiene su capital y su historia cobrada aun al quedar CANCELED. El resultante tiene su propio `loans.principal` aprobado y desembolso interno trazable; no hereda porcentaje ni pagos del origen. La capitalización autorizada pertenece a la base del nuevo contrato; no se cuenta como pago de capital. |

Único cálculo nuevo: **cociente de presentación** entre los dos valores
oficiales. Centavos BigInt para multiplicación/división; dinero no pasa por
Number. Ratio truncado a cuatro decimales porcentuales y convertido a Number
solo en el borde JSON. Importes originales viajan como strings decimales
exactos. La truncación no cambia dinero; 99.6 y 99.9999 siguen siendo parciales,
100 solo se obtiene cuando el principal aplicado iguala el original.

### D. Existing-first

- REUTILIZADO: loanSnapshot sin lock, money helpers, withTenant READ ONLY /
  REPEATABLE READ, RBAC/archivo/cartera/sucursal/RLS, componentes de Inicio,
  utilitario `quantity`, fixtures y servicios financieros reales de pruebas.
- EXTENDIDO: DTO de recentLoans con `capitalRepayment`; contrato aditivo,
  mantiene `principal`, `totalPayable` y `amountPaid` legacy sin cambiar significado.
- CORREGIDO: barra, etiqueta, texto y accesibilidad del progreso Web.
- NUEVO: pruebas de presentación y PostgreSQL para esta política; ninguna
  tabla, permiso, fuente de saldo, motor o API financiera paralela.

### E. Financial Scenarios

| Caso requerido | Resultado / evidencia |
| --- | --- |
| 01 Sin amortización con base válida | Desembolso real sin pago: 0%. |
| 02 100,000 / 25,000 | Payment real: 25%. |
| 03 Capital + intereses | Parcial solo de interés: 0%; tras aplicar interés restante +10,000 a capital: 10%. No inventar reparto cuando un pago cruza a otra cuota. |
| 04/15 Abono extraordinario, dos estrategias | REDUCE_TERM y REDUCE_PAYMENT: 25%, incluyendo allocation sin cuota. |
| 05 Anulado / reverso ejecutado | 25% antes; 0% después de void real, historia persistida. |
| 06 Amortizado completo | Payment real 100,000: 100%. |
| 07 Base inválida | Unit de proyección con base ausente/cero/negativa: null / INVALID_BASE. No relajar CHECK PostgreSQL para sembrar capital inválido. |
| 08 Aprobado no desembolsado / nuevo DRAFT | null / UNDISBURSED, UI No disponible. |
| 09 Empresa ajena | Fila y datos derivados excluidos del endpoint. |
| 10 Cartera no autorizada | Excluido para otro cobrador; visible para asignado. Sucursal ajena también excluida por RLS. |
| 11 Cambios de condiciones | Revisión de tasa real: base 100,000, capital amortizado 25,000, conserva 25%. |
| 12 Frontend = backend | DOM real ChromeHeadless: 25% del DTO aunque cobro bruto sea 32,000/120,000. |
| 13 Cerrado sin amortización completa | RESTRUCTURING y REFINANCING aplicados: origen CANCELED conserva 25%; resultante base 75,000 y 0%, sin pago ficticio. |
| 14 Decimales | 1,000.05 / 996.05 → ratio mostrado 99.6%; 1/3 centavos → 33.3333%; casi completo→ 99.9999%, nunca 100 por redondeo. |
| Anomalía fuera de rango | Test de proyección, no dinero fabricado: se conserva ratio 125% o negativo y estado INCONSISTENT; UI Datos inconsistentes sin barra, no clamp. No se detectó una anomalía real en los escenarios válidos. |
| Pago/reverso pendiente o rechazado | No son estados de Payment en el contrato actual; no se implementaron ni se generaron hechos artificiales. Solo CONFIRMED aporta. |
| Desembolso parcial | No existe en el contrato inspeccionado: el desembolso real usa `loan.principalText` completo. No se introdujo otro denominador. |

### F. Backend

`GET /api/dashboard` → `dashboard.service.getDashboard` → repositorio canónico
+ loanSnapshot. Primero se filtran las cinco filas autorizadas por tenant,
cartera, cliente/archivo y RLS de sucursal; después se lee el snapshot de esas
filas. Sin nuevos permisos, roles, rutas ni parámetros tenant del cliente.
Todo permanece dentro del mismo corte READ ONLY / REPEATABLE READ.

`capitalRepayment` expone:
`originalPrincipal: string|null`, `amortizedPrincipal: string|null`,
`percentage: number|null`,
`state: AVAILABLE|UNDISBURSED|INVALID_BASE|INCONSISTENT`.
No se exponen allocations, PII extra ni fecha interna de desembolso.
Se reutiliza el lector de tres consultas por Loan, acotado a un máximo de
cinco filas (máximo 15 lecturas adicionales). El patrón por fila está acotado
a ese máximo, no crece con la cartera completa; no añade caché financiera ni modifica el lector protegido.
No se afirma benchmark de producción ni se optimiza el core incidentalmente.

### G. Frontend

`DashboardPage`, mismo listado móvil y tabla desktop. Etiqueta **Capital
amortizado** y explicación «Porcentaje del capital original que ha sido
amortizado». Consume porcentaje backend; no divide cobrado/calendario ni
amortiza dinero en Angular. `quantity(value,4)` conserva convención visual.

Estados sin base/desembolso: **No disponible**, sin barra 0 ficticia. Anomalía:
**Datos inconsistentes**, sin límite visual. Progressbar con aria-label,
aria-valuenow/min/max y aria-valuetext; estilos, navegación por clic/teclado,
responsive, permisos, cancelación de lecturas y errores existentes preservados.
Al recargar se limpia data; una respuesta fallida no muestra un porcentaje
anterior como vigente. Cobrado/Monto total siguen sus magnitudes independientes.

### H. RED → GREEN

- RED PostgreSQL: endpoint real no devolvía capitalRepayment; assertions de
  política fallaban sobre pagos/desembolsos reales. Durante preparación se
  corrigieron exclusivamente requests de test para usar campos de revisión de
  tasa existentes y aprobador distinto; ningún contrato financiero fue cambiado.
- RED ChromeHeadless: etiqueta/porcentaje conforme a la definición nueva no
  existían. Ejemplo actual anterior: cobro 32,000 / calendario 120,000 produce
 26.666…%; principal 25,000 / original 100,000 debe representar 25%.
- GREEN: lector oficial reutilizado y proyección/presentación focalizada.
  Nuevos tests DOM envían respuestas mediante el API service de test y la
  recarga real del componente; no relajan assertions ni cambios financieros.

### I. Regression Results

| Gate | Resultado ejecutado sobre implementación final |
| --- | --- |
| Dashboard unitarios de capital | **6 PASS**, sin DB mock ni cálculo de allocations. |
| Dashboard capital PostgreSQL | **16/16 PASS**, 15 subcasos+raíz; productores reales, sin skips. |
| Dashboard runtime no propietario | **43/43 PASS**, dos archivos; loanSnapshot con ACL canónica, FORCE RLS y dueño separado. |
| Frontend Dashboard | **22/22 PASS**, DOM ChromeHeadless; incluido en suite completa. |
| P0-1 | **PASS**: 19 raíces dirigidas PostgreSQL + 2 fixtures unitarios de redondeo/FLAT. |
| P0-2 | **18/18 PASS** del contenedor propio; todos los tests Cash/Payments/receipts/concurrencia también incluidos en PostgreSQL completo. No reutilizar149 como conteo nuevo de una selección no ejecutada separadamente. |
| P0-3 | **15/15 PASS** del contenedor propio; core/ledger/períodos/posting/closing/SoD/reporting incluidos en PostgreSQL completo. No reutilizar200 como conteo de selección nueva. |
| P0-4 Financial E2E | **31/31 PASS**, incluido F04-03 físico y regresiones concurrentes. |
| Loans/lifecycle/Payments/capital/allocations/amortization/reversals | **PASS** en unitarios y PostgreSQL completos; sin editar sus fixtures/assertions. |
| Collections/reporting/portfolio/RBAC/tenant/branch/portfolio/RLS/Loan SoD/Accounting SoD | **PASS** en suites globales y runtime Dashboard; sin nuevos permisos. |
| PostgreSQL completo | **903/903 PASS**, 132 archivos, 0 FAIL/0 SKIP en dos ejecuciones completas; la segunda sobre el estado final de código y tests. |
| Backend completo | Final secuencial **980 PASS,0 FAIL,191 SKIP JUSTIFICADO**:190 raíces PG habilitadas en el runner aparte +1 prueba Dart sin proyecto móvil en esta copia. |
| Frontend completo | **1218/1218 PASS**, ChromeHeadless. |
| Typechecks | **PASS** backend, app/spec y comprobación strict de los dos tests nuevos. |
| Builds | **PASS** backend y frontend production. |
| Migration integrity | **9/9 PASS** dentro de backend; database/migrations/baseline sin cambios. |
| Shell syntax / git diff --check | **PASS**. |

Comandos reales: `bash deployment/tests/postgres-complete.test.sh`,
`bash deployment/tests/dashboard-runtime.test.sh`,
`npm run test:build` en backend, `npm test -- --watch=false --browsers=ChromeHeadless`
en frontend; `npm run typecheck`, `npm run typecheck:spec`, `npm run build`
en cada proyecto (frontend `-- --configuration production`).
Repetición backend usa exactamente los mismos archivos de `test:build` con
`node --import tsx --test --test-concurrency=1 test/*.test.ts` y configuración
sintética del script, sin `.env` ni base instalada. No sumar suites solapadas.

La primera pasada backend bajo carga simultánea dio978 PASS/2 FAIL/191 SKIP:
las dos assertions temporales de `worker-loop.test.ts`. La repetición completa
secuencial dio980 PASS/0 FAIL sin cambiar test/worker. Las tres fallas iniciales
frontend pertenecían a tests nuevos que asignaban el campo sin recorrer la
actualización de vista: se corrigió el harness usando API service+recarga real,
sin cambiar producción por esos fallos. Repetición completa 1218 PASS.
Los tres PDF históricos de Audit14 **no fallaron en este checkout**; no se
modificó PDF. Warning Angular NG01354 y advertencia pg.query simultánea son
heredados de otras superficies, no corregidos aquí.

Clusters nuevos, loopback, baseline151 íntegro verificado antes del restore;
fixture/roles/DB temporales eliminados por trap. Ningún test escribió base
persistente ni producción. La base local solo recibió SELECT en read-only.

### J. Files Changed

| Archivo | Cambio / motivo | Impacto / evidencia |
| --- | --- | --- |
| backend/src/modules/dashboard/dashboard.service.ts | EXTENDIDO: lector canónico sin lock, ratio de presentación, estados | Solo read-model; unit/PG/runtime |
| frontend/src/app/features/dashboard/models/dashboard.models.ts | EXTENDIDO: DTO aditivo | Typechecks / specs |
| frontend/src/app/features/dashboard/pages/dashboard.page.ts | CORREGIDO: consume porcentaje y formatter existente | Specs UI |
| frontend/src/app/features/dashboard/pages/dashboard.page.html | CORREGIDO: label/texto/estados/ARIA, misma barra | DOM / navegación / responsive existentes |
| frontend/src/app/features/dashboard/pages/dashboard.page.spec.ts | EXTENDIDO: política y estados en DOM, conserva casos existentes | ChromeHeadless |
| backend/test/dashboard-capital-progress.test.ts | NUEVO: precisión, base inválida/anomalías de presentación | Unit, sin engine financiero |
| backend/test/postgres-dashboard-capital-progress.test.ts | NUEVO: servicios reales y snapshot oficial | PG / runtime no propietario |
| deployment/tests/dashboard-runtime.test.sh | EXTENDIDO: ejecuta también nueva evidencia con ACL canónica | Sin cambiar permisos ni infraestructura |
| backend/docs/DASHBOARD_OPERATIONAL_METRICS_AUDIT.md | Sección canónica de cierre 14.1 | Conserva evidencia 14 histórica |
| docs/PROJECT_STATE.md, docs/DECISIONS.md, docs/INVARIANTS.md, docs/TESTING.md, docs/ARCHITECTURE.md | Estado/política/invariante/comandos/DTO actualizados | Sin documento paralelo |

### K. Financial Core

**STATUS: PROTECTED. Financial semantics modified: NO.**
La comparación de entrada/final comprueba fuentes financieras, migrations y
pruebas P0 intactas. La proyección nueva no modifica reglas de pagos, cuotas,
amortización, balances, desembolsos, Caja, Accounting, reversos ni cierres.

### L. Remaining Risks

- P0/P1 del KPI: ninguno demostrado abierto en el alcance probado.
- P2: evidencia local, no validación de volumen/caché/red en producción.
  Lector acotado a cinco préstamos; cualquier optimización del core se trata
  separadamente con autorización apropiada.
- P3: futuras semánticas de desembolso parcial/capital mutable requerirían
  contrato propio. No existen en el modelo vigente; no anticiparlas.
- Business decisions del progreso: definición aprobada aplicada a contratos
  actuales; no se cambió la semántica de capitalización/workout.
- Protected changes: ninguno requerido ni autorizado en esta tarea.
- Known unrelated failures: ningún FAIL en las suites finales ejecutadas.
  Los fallos temporales iniciales y su repetición están registrados en I;
  el gate adicional de arquitectura frontend conserva deuda explicit-any
  documentada por Audit14 y no forma parte de los typechecks ejecutados.
  No se corrigieron incidentalmente otros dominios.
- Esto no declara READY FOR PRODUCTION ni autoriza commit/push/tag/deploy.

### Veredicto Audit14.1

**LOAN CAPITAL REPAYMENT PROGRESS FINALIZED**.

Capital confirmado, abonos y reversos respetan la autoridad financiera;
scopes intactos y PostgreSQL completo PASS. Financial Core PROTECTED, sin
modificación semántica. Este cierre no declara READY FOR PRODUCTION.

# P0-3 — Auditoría y cierre local del core contable

Fecha: 2026-10-04. Producto 1.3.12. Schema/baseline 145. Evidencia ejecutada
en PostgreSQL temporal, loopback, sin `.env`, credenciales ni datos productivos.
Este cierre habilita P0-4; no certifica una instalación productiva.

## A. Arquitectura contable encontrada

Se reutiliza un único core. Los fuentes canónicos son
`src/modules/accounting/`, `accounting-close/`, `financial-reporting/` y
`fiscal/`. Los productores siguen en loans, payments, workouts, cash y
payroll. Angular consume los contratos; no calcula ni autoriza el posting.

| Capa | Activo existente | Responsabilidad |
| --- | --- | --- |
| Origen | loans/disbursements, payments/allocations, cash movements/transfers/differences, payroll periods, operational expenses/payments | Hecho económico y workflow propios |
| Hecho contable | accounting_events, accounting_event_components, accounting_unmapped_operations | Referencia real, moneda, fecha, importe, reparto, clave y cola explícita |
| Motor | accounting-ledger.service.ts + accounting.repository.ts | Mapeos/roles, partida doble, posting y compensación |
| Mayor | accounting_journal_entries + accounting_journal_lines | Única fuente de saldos asentados |
| Diario manual | accounting_manual_entries/lines, accounting-journal.service/repository.ts | Borrador, maker-checker y posting en el mismo mayor |
| Configuración | accounting_settings, accounting_chart_of_accounts, accounting_chart_templates, accounting_account_roles, accounting_operation_mappings | Plantillas, árbol, clases, hojas y cuentas de control por empresa |
| Control | accounting_periods/transitions; accounting-close | Cierre blando/formal/anual, reapertura excepcional y adopción |
| Tesorería | accounting_bank_accounts, accounting_operational_expenses, accounting_expense_payments, accounting_payroll_payments, accounting_bank_reconciliations/lines | AP, pago bancario y conciliación del mayor |
| Informes | financial-reporting.repository/logic/service; accounting.repository | Libros, estados, drill-down y exportación |
| Trazabilidad | audit_logs, accounting_entry_supports, correlaciones y enlaces de reverso | Historia conservada; soportes de solo añadir |
| Fiscal | fiscal; documentos y mapeos fiscales existentes | Lee origen/mayor; no crea un segundo posting |

`repository.withTenant` ejecuta BEGIN/contexto/COMMIT o ROLLBACK con un mismo
cliente. Los productores registran origen y hecho contable en esa transacción.
Un mapeo faltante conserva `UNMAPPED` y el origen, en vez de aparentar un
asiento: figura en cola, salud, cobertura y bloqueadores de cierre. Tesorería
explícita rechaza inconsistencias y revierte su transacción.

Referencias de modelo: [CONTABILIDAD_MODELO.md](CONTABILIDAD_MODELO.md),
[CONTABILIDAD.md](CONTABILIDAD.md), [P0-1](LOAN_CORE_P0_AUDIT.md) y
[P0-2](cash/CASH_P0_2_AUDIT.md). No se reemplazó ningún activo.

## B. Máquina de estados real

| Entidad | Estados/transiciones existentes | Autoridad |
| --- | --- | --- |
| Hecho | PENDING/READY → POSTED o UNMAPPED; UNMAPPED → POSTED al resolver; POSTED → REVERSED; pendientes anulados → CANCELED; NO_GL_EFFECT cuando no tiene efecto | Motor y guardas de origen SQL |
| Asiento | POSTED → REVERSED mediante compensador enlazado | Función formal; inmutabilidad SQL |
| Tipo/clase | OPERATIONAL, MANUAL, OPENING_BALANCE, REVERSAL, CHECKPOINT, CLOSING; entry_kind POSTING/CHECKPOINT | CHECKPOINT no contribuye al mayor |
| Documento manual | DRAFT → POSTED por otra persona, o DRAFT → CANCELED por preparador | Servicio y función SQL; POSTED no se edita |
| Período | OPEN/REOPENED → SOFT_CLOSED; cierre formal de estados admitidos → CLOSING → CLOSED; CLOSED → REOPENED con permiso/motivo | Workflow SQL + auditoría |
| Ejercicio | Cierre CLOSED; reversión formal REVERSED y nuevo cierre permitido según preflight | accounting-close y funciones 144 |
| Gasto | PENDING → PAID al pagar; pago documentado POSTED/REVERSED según origen | Tesorería y guardas SQL |
| Conciliación bancaria | OPEN → RECONCILED; match/unmatch solo OPEN | Locks de banco/conciliación y triggers |

`UNMAPPED` no es POSTED. Un período cerrado no admite nuevos asientos ni
reversos retroactivos. La reapertura de una conciliación bancaria RECONCILED
no tiene contrato implementado; no se agregó uno.

## C. Matriz funcional

Abreviaturas: AC = accounting; JC = accounting-journal; LA = loan-accounting;
OA = operational-accounting; CLOSE = accounting-close; FR = financial-reporting.
Rutas relativas a `/api/accounting`. Las pruebas indicadas son archivos bajo
`backend/test/`, salvo donde se especifica deployment. Backend/API/frontend
existentes se conservaron.

| Capacidad | DB | Backend/API | Frontend existente | Tests ejecutados | Estado anterior → final / gap y riesgo |
| --- | --- | --- | --- | --- | --- |
| Catálogo y tipos | chart/settings/templates | AC; accounts/settings | catálogo | postgres-accounting-chart | EXISTE Y CUMPLE; clase y hojas validadas |
| Jerarquía/contracuentas | parent/level/normal_balance | AC/FR | catálogo/balance | chart, financial-reporting | EXISTE Y CUMPLE; no doble conteo de padres |
| Mapeos y roles | roles/mappings | AC; mappings/account-roles | configuración | core, source-integrity, chart | EXISTE Y CUMPLE; faltante visible, no cuenta arbitraria |
| Hechos/orígenes | events/components | ledger | hechos/pendientes | core, coverage, source-integrity | EXISTE Y CUMPLE; fuente real obligatoria |
| Asientos/líneas | journal entries/lines | ledger; entries | libros/detalle | journal, source-integrity | EXISTE Y CUMPLE; inmutabilidad y cuadre |
| Posting operacional | origen + evento + asiento | ledger/productores | según módulo | core, coverage, cash-services | EXISTE Y CUMPLE; transacción o UNMAPPED contractual |
| Manual/apertura | manual entries/lines | JC; journal-entries | diario manual | journal, accounting-p0 | EXISTE PERO DEBE MEJORARSE → EXISTE Y CUMPLE; replay distinto rechazado |
| Ajustes | loan adjustments/manual | LA/JC | cartera/diario | loan-accounting, accounting-p0 | EXISTE Y CUMPLE; no edición del saldo |
| Reversos | enlaces original/compensador | ledger + origen | acción del origen/diario | journal, audit-fixes, coverage, p0 | EXISTE Y CUMPLE para contratos implementados |
| Períodos/cierre | periods/transitions | AC; periods/* | períodos/preflight | close, period-lock, audit-fixes, p0 | EXISTE Y CUMPLE; SQL bloquea bypass y carreras |
| Reapertura excepcional | periods/transitions | AC; periods/:id/reopen | períodos | year-close-adoption, autorización | EXISTE Y CUMPLE; permiso separado y motivo |
| Cierre anual/adopción | year closes/adoptions | CLOSE; year-end/adoptions | cierre/adopción | year-close-adoption | EXISTE Y CUMPLE; doble aprobación y historia preservada |
| Mayor | journal lines/entries | AC; ledger | Libros | accounting-p0, journal | EXISTE PERO DEBE MEJORARSE → EXISTE Y CUMPLE; mezcla de monedas corregida |
| Diario general | journal lines/entries | JC; journal | Libros | accounting-p0, journal | EXISTE PERO DEBE MEJORARSE → EXISTE Y CUMPLE; totales/páginas por moneda |
| Balance comprobación | mayor agregado por moneda | AC/FR; reports/trial-balance | Libros/estados | journal, financial-reporting | EXISTE Y CUMPLE; reversos, vacío y contracuentas |
| Situación financiera | mayor + mappings | FR; financial-statements | estados | financial-reporting, year-close | EXISTE Y CUMPLE; A = P + patrimonio con resultado |
| Resultados | mayor + mappings | FR | estados/comparativo | financial-reporting, year-close | EXISTE Y CUMPLE; cierre anual no borra resultado histórico |
| Flujo efectivo/patrimonio | mayor + reglas/dimensiones | FR | estados | financial-reporting | EXISTE Y CUMPLE; muestra sin clasificar, no inventa regla |
| Exportación | export batches + mayor | AC; exports | exportación con filtro moneda | accounting-p0, módulo | EXISTE PERO DEBE MEJORARSE → EXISTE Y CUMPLE; bloquea mezcla ambigua |
| Préstamos/pagos | disbursements/payments/allocations + mayor | LA/ledger | cartera/cobros | loan-accounting, core, P0-1 | EXISTE Y CUMPLE; capital no es ingreso |
| Workout/castigo | workouts/charge-offs/adjustments | LA/ledger | cartera | coverage, loan-accounting, P0-1 | EXISTE Y CUMPLE en contrato probado; reverso comercial directo de workout sigue no definido |
| Caja/transferencias | cash + mayor | cash/ledger | Caja | cash-services, accounting-audit-fixes, P0-2 | EXISTE Y CUMPLE; efectivo/tránsito/banco separados |
| Nómina/devengo/pago | payroll + payroll payments | payroll/OA/ledger | nómina/tesorería | coverage, audit-fixes, operational | EXISTE Y CUMPLE; aprobar devenga, cerrar no paga |
| Gastos/AP | operational expenses/payments | OA | tesorería | operational, accounting-p0 | EXISTE Y CUMPLE; gasto, impuesto y retención sin doble gasto al pagar |
| Bancos/movimientos | bank accounts + líneas mayor | OA | tesorería | operational, accounting-p0 | EXISTE Y CUMPLE; cuenta/moneda/sucursal validadas |
| Conciliación bancaria | bank reconciliations/matches | OA | conciliación | operational, accounting-p0 | EXISTE Y CUMPLE; cierre/unmatch y doble cierre probados |
| Reabrir conciliación bancaria | — | — | — | no contrato | NO EXISTE; extensión funcional futura, no se inventó |
| Conciliación/salud | runs/coverage + mayor/subledger | CLOSE/AC/LA | tablero/salud | year-close, coverage, close | EXISTE Y CUMPLE; diferencias informadas, no ajustadas silenciosamente |
| Fiscal/DGII | fiscal docs/mappings | fiscal/CLOSE | fiscal | fiscal-layer, year-close | EXISTE Y CUMPLE para integración local; externo no certificado |
| Soportes/auditoría | supports/audit/retention | CLOSE/AC | detalle/historial | year-close, p0 | EXISTE Y CUMPLE; añadir sin borrar historia |
| Tenant/sucursal/RBAC | FORCE RLS/FKs + permisos | middleware/servicios/contexto | UX consultiva | source-integrity, audit-fixes, autorización, roles | EXISTE Y CUMPLE en alcance local |

## D. Invariantes contables

1. En cada POSTING, débitos = créditos; una línea positiva tiene un solo lado.
2. Cada importe y suma se conserva en NUMERIC/centavos BigInt; no se convierte
   a Number para resolver los nuevos controles ni totales.
3. Un hecho real produce como máximo el posting original permitido; compensación
   y ajustes son operaciones trazables distintas, no duplicados del origen.
4. Mismo tenant en origen/evento/asiento/línea/cuenta; IDs ajenos no enlazan.
5. Capital a cartera, no ingreso; gasto/AP/pago no duplican gasto; devengo de
   nómina y pago de nómina son hechos distintos.
6. POSTED no se edita/borra; REVERSAL invierte cuentas, importes y dimensiones.
7. El período se valida en SQL dentro de la operación, no solo en preflight/UI.
8. Los saldos proceden de POSTING, incluyendo original y compensador en sus
   fechas; CHECKPOINT no suma dinero.
9. No se suman DOP y USD en un saldo o total sin conversión definida. No existe
   una nueva regla FX: los libros se consultan por moneda.
10. Un intento DB fallido revierte cabecera/líneas/auditoría; un retry válido
    puede usar la clave que no llegó a persistir.

## E. Integración Préstamos

| Evento | Débito | Crédito | Origen/idempotencia comprobados |
| --- | --- | --- | --- |
| Desembolso 10,000.00 | Cartera 1200: 10,000 | Banco 1120: 10,000 | loan_disbursement; origen real y clave canónica |
| Comisión/seguro 400.00 | Cargo por cobrar 1230: 400 | Comisión diferida 1295: 300 + tercero 2910: 100 | loan_accounting_adjustment/FEE_RECOGNITION; no ingreso inmediato |
| Cobro 110.00, política de fixture básica | Control efectivo: 110 | Cartera 100 + interés 8 + mora 2 | payment + allocations; clave/origen único y componentes persistidos |
| Cobro bajo política devengada | Control medio cobro | Por cobrar ya reconocido; solo futuro realizado va a ingreso según política | LA sincroniza posición; no Caja reinterpretando distribución |
| Mora/provisión/castigo | Cuentas configuradas por roles | Contrapartida definida por política vigente | ajustes; castigo maker-checker/provisión antes de pérdida |
| Workout | Nuevas posiciones/condonación según componentes | Posiciones origen/capitalización según componentes | workout vinculado; SOURCE_CHANGED 409 preservado |

Los códigos de la tabla son los de las fixtures ejecutadas, no códigos nuevos
hardcoded. La resolución productiva usa roles/mapeos. La mora exigible, payoff,
DEFAULTED, snapshots, locks e imputación P0-1 permanecen sin cambios.

## F. Integración Caja

En el escenario P0-2 reejecutado: Payment 100 = allocations 100 = Receipt 100;
impacto único en Cash Movement y Accounting. En el fixture contable adicional:
Payment 110 = 100 capital + 8 interés + 2 mora = débito control efectivo 110
= créditos contables 110. El reverso conserva original y asiento compensatorio.

Ingreso/egreso/manual autorizados pasan por el contrato Cash existente.
Transferencias usan tramos y efectivo en tránsito; recepción no duplica ingreso.
Diferencias faltante/sobrante usan compensaciones aprobadas. Cierre físico
produce checkpoint, no otro cobro/gasto. Métodos bancarios no se contabilizan
como billetes. El gasto autorizado de Caja utiliza su origen de gasto/pago
canónico, sin volver a asentarlo como gasto manual independiente.

## G. Nómina / Gastos / Bancos

Nómina: GROSS_EARNINGS contra NET_PAY, WITHHOLDING y ADVANCE_OFFSET según
componentes existentes. Aprobar genera PAYROLL_ACCRUAL; cerrar el período no
genera un pago ficticio. Pago bancario de 50: débito AP/neto 50, crédito banco
50. Se validan aprobación, moneda, fecha, saldo y devengo previo; escenarios
con adelantos no soportados por ese flujo fallan explícitamente.

Factura ejecutada: gasto 100 + impuesto 18 = retención 5 + AP 113. Al pagar:
AP débito 113 = banco crédito 113, sin un segundo débito al gasto. Registro
directo bancario usa otro contrato existente, probado con salida 40.

Bancos: cuenta GL vinculada y restricciones de moneda/sucursal. Conciliación
compara movimientos del mayor y estado bancario, exige diferencia cero y
ningún pendiente para cerrar. Match/unmatch conserva auditoría; RECONCILED
es inmutable. No se agregaron conexión bancaria, FX ni reapertura comercial.

## H. Double-entry e integridad financiera

PostgreSQL verifica balance al confirmar y protege source/event/entry,
inmutabilidad, cuentas no posteables, cuentas controladas y períodos. El motor
normaliza/agrupa líneas, no omite partidas de un asiento persistido.

Prueba nueva: 200 líneas de 999,999,999,999.99, 100 por lado, conservan
exactamente 99,999,999,999,999.00 en cada lado. Es un total superior al rango
seguro de centavos de JS. También se ejecutan 0.01, 0.10 y 0.99 sin pérdida.
Los tests existentes validan balance financiero, contracuentas, reversos,
jerarquía, comparativos y cierre anual. No se hizo conversión masiva de fórmulas
residuales que ya normalizan importes.

## I. Idempotencia

| Operación | Mecanismo existente/reutilizado | Resultado |
| --- | --- | --- |
| Evento/posting | Claves/origen únicos, upsert bloqueado, guardas SQL | PASS: paralelo produce un asiento |
| Crear manual | Advisory lock tenant+UUID y documento único; comparación normalizada + lock de documento añadidos | PASS: seis reintentos iguales, un documento; contenido concurrente distinto, un éxito y 409 |
| Manual post | FOR UPDATE y función formal | PASS: doble post devuelve mismo asiento |
| Reverso | Lock original, clave REVERSAL:entry y enlaces | PASS: un compensador, original conservado |
| Gastos/pagos | Clave y comparación semántica/origen único | PASS; retry incompatible 409, nunca doble gasto |
| Devengo/provisión/castigo | Ajustes/posición y corridas canónicas | PASS: cuatro sync simultáneos, sin duplicación |
| Conciliación/cierre | UNIQUE banco+fecha; locks banco+conciliación | PASS: dos cierres, un evento de auditoría |
| Cierre formal | Función SQL con FOR UPDATE y transición | PASS: un cierre; segundo rechazado, sin auditoría duplicada |

Manual replay compara con el documento persistido actual; no se almacena un
segundo historial de payload. Si se editó el borrador, reenviar el contenido
anterior devuelve 409. Montos equivalentes `0.1`/`0.10` son el mismo contenido.
Orden, cuentas, conceptos y dimensiones diferentes no son equivalentes.

## J. Reversals

Se reutilizó reverseAccountingEvent. Invertir líneas conserva moneda,
préstamo/cliente/producto/sucursal y correlación; el original cambia mediante
función formal, con reverso enlazado y auditoría. Reversos posteriores no
reescriben reportes del período cerrado. Si falta mapping y no hubo posting,
anular cancela el evento pendiente; adopción ya aprobada bloquea el reverso
incompatible. No se implementó DELETE como compensación.

Payment/disbursement/ajuste se revierten mediante sus servicios autorizados,
no editando directamente el mayor. Reverso comercial directo de workout y
anulación genérica de condonaciones siguen sin contrato completo: pendientes
heredados, no fallos de un endpoint nuevo presentado como disponible.

## K. Period close y concurrencia

| Carrera | Protección existente | Ejecución |
| --- | --- | --- |
| Posting/close | Lock de período y función formal; auditoría colocada antes del lock según corrección histórica | PASS; period-lock + audit-fixes, conexiones reales |
| Posting/reverso manual | Documento FOR UPDATE; origen/compensador | PASS; termina POSTED o original REVERSED con compensador completo |
| Mayor + posting retroactivo | Apertura/líneas/saldo corrido en una sola sentencia SQL | PASS: no mezcla snapshots; siguiente lectura refleja el nuevo hecho |
| Dos reversos | Original serializado y clave única | PASS; compensación neta cero |
| Ajustes independientes | Transacciones, numeración tenant única, balance SQL | PASS; asientos distintos, ambos balanceados, sin huérfanos |
| Dos cierres formales | Función SQL FOR UPDATE | PASS; un CLOSED auditado; segundo falla |
| Conciliar/cerrar + unmatch | Locks SQL de conciliación y banco | PASS; CLOSED conserva todos los matches, o queda OPEN para corrección |
| Dos cierres bancarios | Lectura bajo lock y replay RECONCILED | PASS; una auditoría |
| Retry simultáneo manual | Advisory lock y comparación bajo lock | PASS; sin éxito sobre otro contenido |

Preflight vuelve a calcularse server-side para toda la empresa. No se aceptó
un estado enviado desde UI. Cierre anual/reapertura excepcional, bloqueadores
cash, pendientes sin mapping y cobertura de adopción se probaron en suites
existentes. No se cambiaron migraciones SQL ni estados.

## L. Tenant isolation / RLS

Suite completa bajo rol NOSUPERUSER/NOBYPASSRLS y FORCE RLS. Se ejecutan
orígenes/FKs tenant-compuestos, tenant ajeno, sucursal limitada y SQL directo.
Guardas impiden origen falso, referencias cruzadas y spoof por pg_temp.

Prueba adicional `deployment/tests/accounting-role-access.test.sh`: baseline
real con roles separados y grants canónicos. Runtime no es dueño, no es
superusuario ni bypass, no puede ALTER/desactivar triggers/RLS ni TRUNCATE;
sin contexto no ve períodos y cada tenant ve solo el suyo. Migrator posee
objetos. Backup tiene BYPASSRLS **deliberado y existente** para respaldo completo,
pero solo SELECT: INSERT/DELETE fallan y puede leer secuencias. No se amplió
ningún permiso de instalación ni se dio BYPASSRLS al runtime.

Backup-role-access y backup-restore-runtime también PASS. Este último restaura
datos sintéticos con roles/grants/secuencias/RLS completos; no es evidencia de
restore de un backup operativo productivo.

## M. RBAC

Prueba HTTP nueva sobre routers reales: **52 acciones críticas** devuelven 403
PERMISSION_DENIED a sesión sintética de consulta. Incluye chart/mappings,
diario create/edit/cancel/post/reverse, gasto/pago, nómina, match/unmatch/close,
devengo/provisión/castigo, cierre/reapertura, adopción, soportes, conservación
y mapeos de estados financieros. El pago de nómina exige además payroll.approve.
Maker-checker real se prueba tanto en servicio como PostgreSQL. P0-1 (12 acciones)
y P0-2 (18) conservan su autorización. No equivale a certificar login/DPoP o un
banco externo; no se modificaron JWT, HMAC, DPoP ni entitlements.

## N. Reportes y performance

Mayor, Diario, Balance, situación, resultados, patrimonio y flujo usan mayor
POSTING. Subledgers se usan para comparación/drill-down, no como segunda suma
de cifras financieras. FR ya filtraba moneda; las correcciones afectan los
libros legacy AC/JC y exportación, que sí mezclaban monedas.

Mayor/Diario aceptan query opcional `currency`; al omitirla resuelven la base
de accounting_settings en backend. Respuesta añade `currency`. Se filtran
saldo inicial, saldo corrido, líneas, totales y paginación. Frontend mantiene
la moneda al navegar y rotula el total; pruebas Angular verifican USD.
Exportación sin moneda en rango mixto devuelve 409
ACCOUNTING_EXPORT_CURRENCY_REQUIRED **antes de insertar lote/marcar asientos**.
El Mayor conserva apertura y movimientos en un único snapshot de sentencia, incluso sin filas. Una transacción retroactiva concurrente se ve completa en la próxima lectura. El formulario existente ya permite indicar moneda; no se creó otro exportador.

Se ejecutó EXPLAIN ANALYZE/BUFFERS/JSON de cinco consultas reales capturadas del
Mayor (una), balance, agregados de situación/resultados y conciliación de
cartera (dos). Las duraciones medidas se conservan en los logs de la fixture. No es benchmark productivo.
Hay índices tenant/cuenta/sucursal/fecha/número/préstamo existentes. No se
demostró necesidad de añadir índices. Listado de conciliaciones (máximo 24)
hace consultas por conciliación: deuda P2 acotada, sin refactor especulativo.

## O. Reconciliación

Se reutilizan coverage, tablero/health 144, reportes Cash/Loans/Bank y
financial-reporting. Pruebas detectan origen inexistente, evento sin asiento
salvo pendiente contractual, duplicates, descuadre, cash transit sin explicación,
castigo/posición incompatible y retención. Los tests nuevos comprueban cero
asientos descuadrados/huérfanos tras ajustes concurrentes y cero lotes tras
rechazar la exportación mixta. Reversal conserva ambos lados.

Fiscal continúa leyendo comprobantes/relaciones y mayor sin escribirlo. La
prueba fiscal-layer valida exportes/IR-2/referencias, no una presentación real
ante DGII ni certificación legal externa.

## P. Defectos

| Nivel/ID | Evidencia anterior a corrección | Corrección/estado |
| --- | --- | --- |
| P0-3-01 / P0 | Mayor con DOP 100 + USD 3: runningBalance USD 103 | MEJORADO: filtro único por moneda en la consulta canónica; cerrado |
| P0-3-02 / P0 | Diario del mismo rango: débito/crédito 103 y páginas mixtas | MEJORADO: moneda en líneas/listado/totales/páginas; cerrado |
| P0-3-03 / P0 | Exportación mixta aceptada con total 103 | MEJORADO: 409 sin persistencia parcial; cerrado |
| P0-3-05 / P0 | Posting retroactivo entre dos SELECT: apertura10 y saldo corrido3 | MEJORADO: una sentencia conserva snapshot apertura0/saldo3; lectura siguiente10/13; cerrado |
| P0-3-04 / P1 | Misma clave manual con otro concepto/monto/fecha devolvía éxito | MEJORADO: contenido normalizado completo y lock; cerrado |

P0/P1 demostrados abiertos dentro del alcance local: **0/0**.
No se rebajó un hallazgo de dinero a deuda UX. Log red inicial conserva los cuatro
fallos y ledger-concurrency-red.log conserva el quinto; prueba de 200 líneas ya aprobaba antes de modificar el motor.

## Q. Correcciones por archivo

| Archivo | Clasificación | Cambio/justificación |
| --- | --- | --- |
| backend/src/modules/accounting/accounting-journal.service.ts | MEJORADO | Replay semántico/lock; diario con moneda backend |
| backend/src/modules/accounting/accounting-journal.repository.ts | MEJORADO | Filtro de moneda en selección y totales |
| backend/src/modules/accounting/accounting.schemas.ts | MEJORADO | currency opcional en contratos existentes ledger/journal |
| backend/src/modules/accounting/accounting.service.ts | MEJORADO | Mayor resuelve moneda base y devuelve moneda |
| backend/src/modules/accounting/accounting.repository.ts | MEJORADO | Mayor por moneda y snapshot único; exportación mixta falla antes de escribir |
| frontend/src/app/features/accounting/models/accounting.models.ts | MEJORADO | Moneda efectiva en respuestas de libros |
| frontend/src/app/features/accounting/data-access/accounting-api.service.ts | MEJORADO | Propaga query currency |
| frontend/src/app/features/accounting/components/accounting-books.component.ts | MEJORADO | Navegación conserva moneda |
| frontend/src/app/features/accounting/components/accounting-books.component.html | MEJORADO | Selector existente accesible en libros; totales con moneda real |
| frontend/src/app/features/accounting/components/accounting-books.component.spec.ts | MEJORADO | Dos regresiones de consulta/rotulación USD y contrato DOP |
| backend/test/postgres-accounting-p0.test.ts | NUEVO | No existía reproducción de estos defectos; reutiliza fixtures/servicios/DB real; 15 tests contando raíz |
| backend/test/accounting-core-authorization.test.ts | NUEVO | No existía matriz HTTP conjunta de estas 52 mutaciones contables; routers/middleware reales |
| deployment/tests/accounting-role-access.test.sh | NUEVO | Baseline contable real con tres roles; pruebas previas genéricas/restore no verificaban estos intentos DDL contra Accounting |
| backend/docs/ACCOUNTING_CORE_P0_3_AUDIT.md | NUEVO | Informe canónico solicitado; no segundo modelo |
| backend/docs/CONTABILIDAD_MODELO.md | MEJORADO | Adición del contrato de moneda y replay, sin reescribir historia |
| docs/ARCHITECTURE.md, DECISIONS.md, INVARIANTS.md, PROJECT_STATE.md, TESTING.md | MEJORADO | Solo adiciones del contrato/decisión/invariantes/estado/testing exigidas por AGENTS |

REUTILIZADO sin edición: ledger motor, LA, todos los productores financieros,
core Cash, Audit/RBAC/RLS, períodos/SQL/migrations/baseline y fiscal/FR.
Los 89 archivos de entrada se comprobaron por SHA-256. Al cerrar, los cinco
docs globales solo tienen adiciones; los otros 84 permanecen byte a byte.
HEAD no cambia. No se tocó loan-accounting.repository protegido ni Payments.

## R. Regresiones

P0-1 dirigido 21/21: redondeo, mora, snapshots, payoff simultáneo, DEFAULTED,
workout stale/SOURCE_CHANGED, reversos/orden temporal/scope. P0-2 149/149:
efectivo, parcial/varias cuotas, cierre, transferencias, reversos, denominaciones,
idempotencia semántica, reportes, participación/sucursal y autorización.
La suite completa también ejecuta las nuevas y antiguas pruebas financieras.

## S. Tests

| Validación | Resultado ejecutado | Evidencia local |
| --- | --- | --- |
| Accounting focalizado | PASS 200/200; 0 skip (184 anteriores + 15 PG P0-3 + 1 HTTP) | focused-final.log |
| P0-1 | PASS 21/21; 0 skip | p0-1-final.log |
| P0-2 | PASS 149/149; 0 skip | p0-2-final.log |
| Backend | PASS 953; 0 fail; 156 skips explícitos | backend-final.log |
| PostgreSQL completo | PASS 462/462; 97 archivos; 0 fail/skip | postgres-final.log |
| Frontend | PASS 1108/1108; focalizadas Libros 3/3 | frontend-final.log / frontend-focused.log |
| Integration | PASS servicios/productores reales + PostgreSQL; core/coverage/cash/loan/operational/fiscal/reporting | focused-final.log y postgres-final.log |
| Autorización | PASS 52 mutaciones contables + regresiones P0-1/P0-2 | backend-final.log / focalizadas |
| Runtime/migrator/backup | PASS, baseline/grants reales | accounting-roles.log / backup-roles.log |
| Restore sintético aislado | PASS oficial schema145/RLS/ownership/grants/secuencias | restore-runtime.log |
| Migration integrity | PASS suite backend; upgrade144→145 preflight/verify/repetibilidad y 46 tests | backend-final.log / migration-145.log |
| Deployment contratos | PASS; incluye sintaxis/integridad y baseline | deployment-contract.log |
| Typechecks | PASS backend build y frontend app/spec | backend-build-final.log / frontend-typecheck.log |
| Builds producción | PASS backend/frontend | backend-build-final.log / frontend-build-final.log |
| Shell | PASS bash -n del test nuevo | ejecución final |
| ShellCheck | SKIP JUSTIFICADO: no instalado | no se afirmó PASS |
| git diff --check | PASS | ejecución final |
| E2E navegador/bancos/DGII externos | SKIP JUSTIFICADO: no entorno/contrato externo autorizado; no requerido para sustituir las invariantes PG | no se afirmó PASS |

Los 156 skips unitarios son **155 raíces PostgreSQL**, ejecutadas habilitadas
por separado con sus subtests, y **1 revisión Dart** sin proyecto móvil en esa
ruta. No equivalen a 156 escenarios pendientes ni se ocultan como PASS.
447 PG de entrada + 15 nuevos = 462; 952 backend + 1 HTTP = 953;
1106 frontend + 2 regresiones USD = 1108.

Logs de esta ejecución: `/tmp/algocredito-accounting-p0-evidence/`.
La prueba red inicial figura en `directed-red.log`; cuatro defectos reproducidos.
Los errores intermedios de fixtures (nombre contractual de campo bancario y
fixture Angular) se corrigieron en tests, sin relajar contrato ni código para
hacerlos pasar. Los resultados finales son los de la tabla; la carrera adicional del Mayor motivó repetir todas las regresiones.

Reproducción: comandos generales de [TESTING](../../docs/TESTING.md). Para PG
P0-3 usar el runner canónico aislado completo, que incluye el archivo nuevo.
Roles: `bash deployment/tests/accounting-role-access.test.sh` desde raíz;
requiere CLI PostgreSQL, Python, sha256sum y rg. No requiere producción.

### Matriz contable A–Z ejecutada

Importes variables significan el importe calculado en la fixture determinista
y comprobado contra las líneas, no un nuevo monto comercial. Los roles son
configurables; no se infiere una regla nueva a partir de sus códigos.
P = POSTED; R = original REVERSED + compensador POSTED; A = audit del origen
y ACCOUNTING_ENTRY_POSTED/REVERSED; C = auditoría específica de control.

| Caso | Origin | Journal | Debit | Credit | Total | State | Reversal | Audit | Resultado esperado y prueba PASS |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A Desembolso | loan_disbursement | LOAN_DISBURSEMENT | cartera | banco/caja | 10,000.00 | P | contrato origen | A | No gasto; loan-accounting A1 |
| B Pago exacto | payment/allocations | LOAN_PAYMENT | control método | principal/interés/mora | 110 = 100+8+2 | P | enlazado | A | Un posting; core §1 |
| C Parcial | payment | LOAN_PAYMENT | banco | cargos/interés por cobrar | suma del pago fixture | P | origen | A | No nuevo ingreso de devengo ya reconocido; loan-accounting A3 |
| D Varias cuotas | payment/allocations | LOAN_PAYMENT | control método | reparto real | amount = sum allocations = créditos | P | snapshots P0-1 | A | Pago y GL coherentes; coverage/P0-2 |
| E Mora | loan_accounting_adjustment | ajuste mora | por cobrar | ingreso mora | devengo fixture | P | ajuste trazable | A | Exigible vs cobrado conservados; loan-accounting B1 |
| F Payoff | payment | LOAN_PAYMENT + ajuste diferido | banco | cartera/cargos/futuro realizado | saldo schedule fixture | P, loan PAID | vuelve posición | A | Saldos 1200/1210/1230/1295 cero; LA A4/P0-1 |
| G Reverso payment | payment | REVERSAL | créditos originales | débitos originales | importe original | R | un compensador | A | Original/snapshots/caja restaurados; core/LA A5 |
| H Reverso desembolso | loan_disbursement | REVERSAL | medio origen | cartera | importe compatible | R | origen protegido | A | Solo compatible; financial-operations/source-integrity/P0-1 |
| I Workout | workout | componentes canónicos | nueva cartera/writedown | origen/capitalización | componentes balanceados | P | no nuevo contrato comercial | A | Vínculo y replay/saldo correctos; coverage/P0-1 |
| J Ingreso caja | cash_movement | mapping ingreso | control efectivo | contrapartida configurada | movimiento fixture | P | movimiento compensatorio | A | Sin doble cobro; cash-services/core |
| K Egreso caja | cash movement/expense payment | mapping egreso o pago AP | contrapartida/AP | efectivo | movimiento fixture | P | origen, no DELETE | A | No doble gasto; cash-services |
| L Transferencia | cash_transfer | tramos envío/recepción | tránsito/destino | origen/tránsito | monto transferido por tramo | P | workflow Cash | A | Débito = crédito por tramo; audit-fixes/transit/P0-2 |
| M Diferencia | cash_difference/compensación | componentes diferencia | cuenta definida por faltante/sobrante | control/contrapartida | diferencia fixture | P | trazable | A+C | Cuadra custodia, sin borrar movimientos; audit-fixes §3 |
| N Gasto | operational_expense | OPERATIONAL | gasto100+tax18 | retención5+AP113 | 118.00 | P, gasto PENDING | origen | A | Devengo único; operational |
| O Pago gasto | operational_expense_payment | OPERATIONAL | AP113 | banco113 | 113.00 | P, gasto PAID | contrato pago | A | No segundo gasto; operational |
| P Nómina devengo | payroll_period | PAYROLL_ACCRUAL | bruto | neto+retenciones+adelantos | bruto fixture | P | cancelación con compensador | A | Aprobar devenga; coverage/audit-fixes §9 |
| Q Nómina pago | accounting_payroll_payment | OPERATIONAL | neto/AP50 | banco50 | 50.00 | P | origen trazable | A | Cerrar no paga; operational |
| R Movimiento banco | operational expense directa | OPERATIONAL | gasto40 | banco40 | 40.00 | P | origen | A | No efectivo; accounting-p0/operational |
| S Conciliación | bank_reconciliation | lee mayor, no nuevo journal | existentes | existentes | saldo banco = GL | RECONCILED | no reverso económico | C | Diferencia0/sin pendientes; operational/p0 |
| T Unmatch/reopen | bank match | sin nuevo journal | no modifica | no modifica | sin efecto monetario | solo OPEN | RECONCILED rechaza | C | Unmatch/cierre concurrente seguro; p0; reapertura bancaria inexistente |
| U Adjustment | manual/loan adjustment | MANUAL/OPERATIONAL | partidas autorizadas | contrapartidas | 0.01/0.99 y fixtureLA | P | enlazado | A | Balance/posición y maker-checker; p0/LA |
| V Period close | accounting_period | sin posting adicional mensual | — | — | saldo preservado | CLOSED | reapertura formal | C | Un cierre, un audit; p0/close |
| W Posting cerrado | manual/event | rechazado | no nueva línea | no nueva línea | 0 persistencia nueva | CLOSED intacto | reverso retroactivo rechazado | fallo sin falso POSTED | SQL rechaza; p0/audit-fixes/year-close |
| X Double posting | mismo event/manual | un posting | una vez | una vez | original | P | un compensador | una decisión | Unique/lock; core/journal/p0 |
| Y Concurrent posting | ajustes independientes | dos posting distintos | balances exactos | iguales | cada amount exacto | P | posting/reverso seguro | A | Numeración/origen/invariantes; p0/LA C1 |
| Z Cross-tenant | ID ajeno | no posting | no nueva línea | no nueva línea | 0 efecto ajeno | origen intacto | ajeno rechazado | no éxito indebido | RLS/FKs/scope; source-integrity/coverage/roles |

## T. Pendientes

P0: ninguno demostrado abierto dentro del alcance local.
P1: ninguno demostrado abierto dentro del alcance local.

P2 conservados: FK histórica loans_workout_fk NOT VALID (sin huérfanos en
fixture); explicit-any heredado; presentación Angular de importes extremos
usa conversiones Number aunque el API/DB preservan centavos; N+1 acotado de
conciliaciones; reverso comercial directo de workout y condonación genérica
parciales/no definidos; ShellCheck y prueba Dart no disponibles.
No se implementaron features para completar esos contratos.

Dependencias externas conservadas: E2E navegador completo/bancos/DGII,
AlgoBack/3DS y TOCTOU ya documentado, DTO/UX read-only P2, restore operativo,
release limpio y certificación de instalación equivalente a producción.
Este trabajo no convierte esos pendientes en PASS ni en nuevos hallazgos
contables. No se desplegó, modificó ni restauró producción.

## U. VEREDICTO

**READY FOR P0-4**

Alcance: core contable y sus integraciones probadas localmente, sin P0/P1
demostrados abiertos. Schema145/version1.3.12 permanecen; sin nuevos motores,
tablas, migraciones ni endpoints. No commit, push, tag ni deploy.

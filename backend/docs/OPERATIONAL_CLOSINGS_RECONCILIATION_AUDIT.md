# Operational Closings & Reconciliation Audit

Fecha de evidencia: 2026-10-08. Validación local aislada; no producción,
commit, push, tag ni deploy. Este documento es el informe canónico de esta
tarea. Las auditorías P0 anteriores conservan su evidencia histórica.

**Remediación final OCL-04: CORRECTED. OCL-01/02/03/04 cerrados en el alcance
probado.** La aceptación actual está en la sección OCL-04 al final; los
conteos RED de la sección S documentan la ejecución anterior, no el estado
vigente. Backend global conserva tres fallos PDF preexistentes.

## A. Baseline

| Dato | Entrada | Estado de esta tarea |
| --- | --- | --- |
| Producto | 1.3.16 | 1.3.16 |
| Schema del repositorio / esperado | 148 | 149 |
| Baseline | v148 | v149, generado desde historia canónica |
| Base local del usuario | 148; 148 versiones aplicadas | Sin modificación |
| Producción | No consultada | No consultada |
| Working tree | 218 entradas previas sin commit | Preservadas; cambios propios enumerados en R |
| Core | PROTECTED, certificación financiera previa | Protección vigente; OCL-04 corregido con autorización limitada y aceptación al final |

La lectura de identidad local confirmó session_user/current_user/current_role
algocredito, sin superusuario ni BYPASSRLS, pero propietario de tablas críticas.
SELECT y UPDATE de accounting_periods estaban disponibles al inspeccionar;
esto difiere del incidente anterior. No se afirma que esa base represente un
runtime instalado correctamente. No se reasignó ownership ni se migró.

La suite backend de entrada ya fallaba en tres comprobaciones de presentación
PDF: amortización y dos casos de nómina. La repetición final conserva exactamente
esos fallos. No se modificaron generadores PDF ni sus expectativas.

## B. Arquitectura existente

| Autoridad | Implementación reutilizada |
| --- | --- |
| Transacción tenant / contexto de sucursal | core/database/connection.ts, branch-request-context.ts; BEGIN, SET LOCAL y rollback |
| Jornadas, arqueo y decisiones | modules/cash/cash.service.ts, cash.repository.ts, cash.schemas.ts |
| Físico, custodia, entregas y bóveda | cash-denomination.repository.ts, servicios de custody/handoff y cash-vault-day.service.ts |
| Día operativo | modules/reconciliation/reconciliation.service.ts y reconciliation.repository.ts; operational_day_closures |
| Períodos | accounting.service.ts y funciones canónicas 124/136; accounting_periods y transiciones |
| Asientos manuales | accounting-journal.service.ts; borrador separado del asiento contabilizado |
| Reverso manual maker-checker | accounting-manual-reversal.service.ts y accounting_manual_reversal_requests, schema 148 |
| Ejercicio | accounting-close.service.ts / repository; accounting_fiscal_year_closes y dos hechos contables vinculados |
| Conciliación contable | accounting-close: mayor contra cartera, efectivo físico/control, banco y cobertura de hechos |
| Hallazgos operativos | detector SQL 067, financial_reconciliation_findings; revisión sin modificar dinero |
| Histórico/reporting | financial-reporting.service.ts; fuentes contables y cortes/currencies existentes |
| Auditoría y permisos | audit_logs, allowPermission y scopes existentes; append-only 147 y SoD 148 preservados |

No hay un cierre universal que sustituya Caja, día operativo, banco, período y
ejercicio. Son contratos distintos con guardas e historia propias.

## C. Existing-first

- REUTILIZADO: motores de Caja, préstamos/pagos, contabilización, conciliación,
  estados, permisos, auditoría, runners y backup/restore oficiales.
- MEJORADO: UPSERT de cierre diario, barrera entre corte y escritores,
  representación multimoneda y runner de restore con baseline vigente.
- NUEVO: función de coordinación transaccional 149, su preflight/verify y
  pruebas de auditoría. No había una barrera común entre la guarda de escritura
  y el primer snapshot diario; no se creó otro motor de cierre.
- No se crearon tablas financieras, ajustes automáticos, denominaciones,
  tolerancias, monedas, estados comerciales ni workflows de aprobación.

## D. Inventario de cierres

| Dominio / capacidad | Estado | Precondición / autoridad | Permiso / actor | Efecto, auditoría e historia | Riesgo / acción |
| --- | --- | --- | --- | --- | --- |
| Abrir jornada | EXISTE Y FUNCIONA | Caja/sucursal habilitada, sesión compatible, contexto físico real | cash.session.open; dueño/cajero según política | Apertura y fondos por autoridades existentes | Regresiones Cash |
| Declarar arqueo | EXISTE Y FUNCIONA | Jornada operable; CASH>0 con denominaciones reales; CASH0 permite líneas vacías | cash.session.submit, propietario autorizado | Declaraciones/arqueo, no fabrica inventario | C01 y P0-4 |
| Revisar arqueo | EXISTE Y FUNCIONA | SUBMITTED / UNDER_REVIEW, política y diferencias | Permisos de revisión/decisión de Caja | Decisión y auditoría | Mantener SoD existente |
| Cierre directo del propietario | EXISTE Y FUNCIONA | Excepción explícita existente, custodia y devoluciones conciliadas | Propietario de sesión | CLOSED_DIRECT en metadata, sesión CLOSED | No generalizar excepción |
| Cierre supervisado | EXISTE Y FUNCIONA | Aprobación, diferencias resueltas y físico devuelto | cash.session.close y controles de Caja | Snapshot y auditoría | No alterar movimientos para cuadrar |
| Reabrir arqueo | EXISTE Y FUNCIONA | Estados previos permitidos; no CLOSED; día/bóveda operables | Permiso de reapertura y motivo | Conserva historia | C01 niega CLOSED |
| Reverso tras cierre de sesión | EXISTE Y FUNCIONA | Reverso canónico de pago permitido | Permiso existente de reverso | Compensador + cash_post_closure_adjustments; snapshot intacto | P0-2/P0-4 |
| Día de bóveda | EXISTE Y FUNCIONA | Sin entregas, custodias, traslados ni diferencias pendientes | Workflow del oficial/bóveda | Conteo real, cierre y checkpoint | No confundir con jornada |
| Banco / conciliación | EXISTE Y FUNCIONA | Saldo conciliado con mayor y reglas del período | Accounting/banco existentes | Match/unmatch y cierre propios | P0-3 |
| Día operativo | EXISTE Y FUNCIONA en alcance probado | Tenant/date; pendientes explícitamente reconocibles por contrato | operational-day.close/reopen + scope empresarial | Snapshot y auditoría | OCL-01/02/03/04 corregidos |
| Período formal | EXISTE Y FUNCIONA | Guardas contables y conciliación; cierre bloquea posting | accounting.period.close | OPEN/REOPENED→CLOSING→CLOSED; transiciones | C02–C06, PG 136 |
| Período blando | EXISTE Y FUNCIONA | Política contable y permisos | accounting.period.soft-close/reopen | SOFT_CLOSED permite caminos específicos de manual/apertura | No equivaler a CLOSED |
| Reapertura formal | EXISTE Y FUNCIONA | Período propio y motivo; restricciones de ejercicio | accounting.period.reopen | Transición explícita auditada | Nunca automática |
| Reverso manual pendiente | EXISTE Y FUNCIONA | Revalida fecha al aprobar; otra identidad | accounting.journal.post, SoD sin excepción OWNER | Compensador, solicitud y auditoría en misma transacción | C03/C05 |
| Cierre anual | EXISTE Y FUNCIONA | Ejercicio terminado, períodos previos cerrados, final blando y siguiente apto | Permiso de ejercicio + scope empresa | Resultado y traslado vinculados, auditoría | C07–C09 |
| Reverso anual | EXISTE Y FUNCIONA | Cierre activo y condiciones del período final | Permiso existente específico y motivo | Dos compensadores; original permanece | No borrar ejercicio |
| Conciliación global contable | EXISTE Y FUNCIONA | Scope consolidado; autoridades por moneda | Permisos contables existentes | Ejecución/resultados trazables, sin ajuste automático | Preservar mismatch físico/control |
| Detectar/revisar hallazgos | EXISTE Y FUNCIONA | Detector canónico; revisión/reference para resolución | reconciliation.run/review | Registro operativo, no reescritura de balances | No inventar segundo detector |
| Historial por cada ronda diaria | EXISTE PARCIALMENTE | Fila vigente y bitácora close/reopen | reconciliation.view | Guarda snapshot vigente, motivos/eventos anteriores | Decidir si se requieren snapshots completos de cada ronda |
| FX consolidado | NO REQUERIDO / REQUIERE DEFINICIÓN | No existe conversión que autorice sumar monedas | — | Totales por moneda | No implementar tipos de cambio |

## E. Caja

Estados de sesión reales: OPEN, SUBMITTED, UNDER_REVIEW, APPROVED, REJECTED,
REOPENED, CLOSED, CANCELLED. El estado de financiación/custodia es separado.
No se añadió OPERATING ni un estado nuevo. Las transiciones se ejecutan en
servicio/DB, con locks y permisos existentes, no por ocultar botones.

El esperado nominal deriva de movimientos; el inventario físico deriva de
denominaciones/custodia. El declarado no sustituye evidencia física. Fondos
entregados, recibidos, en tránsito y devueltos explican diferencias legítimas.
El cierre no ajusta automáticamente contabilidad ni reconstruye dinero.
F04-02/F04-03 y CASH_RECONCILIATION_MISMATCH siguen intactos.

## F. Operaciones posteriores al cierre

Una sesión CLOSED no admite nuevos cobros/movimientos ordinarios ni una
reapertura genérica. Un reverso de pago válido posterior al cierre conserva el
original, el recibo anulado, su compensador y ajuste post-cierre; no reescribe
el arqueo. Los reversos de desembolso/gastos/traslados usan sus propios
contratos; no se anuló una fuente vinculada mediante movimiento manual.

Una fecha operativa cerrada rechaza nuevos hechos sujetos a su guarda hasta
reapertura explícita. Un período contable CLOSED bloquea contabilización con
esa fecha: reabrir la fecha operativa no reabre Accounting, ni viceversa.

## G. Día operativo, timezone y cortes

Fecha operativa: autoridad de organización/backend (`operationalDate` y
dateInTimeZone). Payment utiliza fecha del servidor, no una fecha financiera
arbitraria enviada desde navegador. Las pruebas existentes payment-dates
cubren medianoche, instante zonificado, fechas imposibles y vencimiento al
día siguiente; no se hizo una simulación de cambio de fecha en producción.

El contrato diario existente reconoce pendientes si acknowledgePending es
explícito; no se agregó prohibición universal de jornadas abiertas. La fila
operational_day_closures es tenant/date, no branch/date. OCL-04 demostró que
el snapshot heredaba la sucursal seleccionada aunque cerraba todo el tenant.
La remediación autorizada aplica contexto empresarial a toda la transacción
diaria, sin ampliar otros dominios ni permisos.

149 coordina escritores de pagos/desembolsos y guardas físicas por tenant/date.
El escritor comparte lock hasta COMMIT/ROLLBACK; close/reopen toma exclusivo
antes de leer. Dos pagos siguen concurrentes; un pago que espera a CLOSED
relee la guarda después de esperar. No se afirma protección frente a SQL
administrativo arbitrario que evada el workflow ni bajo un aislamiento nuevo
distinto del READ COMMITTED canónico.

## H. Períodos contables

El período se obtiene/bloquea por la función canónica SECURITY DEFINER del
dueño dedicado. Los postings comparten su lock y el cierre toma exclusivo.
Los blockers contables se revalidan en DB. DRAFT no es POSTED: puede existir
un borrador al cerrar, pero no puede contabilizarse en CLOSED (C02).

C04/C05 demuestran resultados completos en carreras posting/aprobación vs
cierre: asiento/compensador previo al cierre o rechazo sin efecto parcial.
No se relajaron reglas, cobertura, débitos/créditos, saldos ni constraints.

## I. Reversos manuales pendientes

La petición schema148 no genera compensador. Otra persona debe aprobar;
requester=approver está prohibido incluso para OWNER. Al aprobar se revalida
el período y la fecha. Fecha explícita cerrada produce ACCOUNTING_PERIOD_CLOSED,
mantiene PENDING, conserva asiento original POSTED y no audita éxito (C03).
Tras reapertura legítima procede el reverso. Cuando el contrato omite fecha,
se usa el día de aprobación vigente: no se inventó obligación retroactiva.
Concurrencia y negativos tenant/actor/duplicación se conservan en la suite SoD.

## J. Reaperturas

Jornada CLOSED: no existe una reapertura contractual ordinaria. Arqueos en
estados previos admitidos: workflow existente. Día operativo CLOSED→REOPENED:
permiso propio, motivo mínimo, auditoría y barrera149. Período: transición
propia, motivo y restricciones del ejercicio; no se infiere de reapertura de
otro dominio. C06/C10 verifican estados/auditoría y rechazos de dobles cierres.

## K. Cierre anual

El cierre anual existente usa cerrojo tenant, validación de ejercicio fiscal
configurado, períodos previos/final/siguiente y unicidad del cierre activo.
Agrupa resultados por sucursal/moneda: asiento de resultado al terminar el
ejercicio y traslado al siguiente día. No se recalculó patrimonio paralelo.

C07: dos solicitudes y retry dejan un cierre, dos asientos y una auditoría;
el estado de resultados histórico no cambia por cerrar. C08: cierre/reverso
concurrentes conservan cierre activo coherente y dos compensadores vinculados.
C09: fallo inyectado de auditoría revierte cierre, hechos y asientos; retry
posterior funciona. La inyección DDL solo vive en el cluster desechable.

## L. Reconciliación transversal

| Comparación | Autoridades existentes | Evidencia |
| --- | --- | --- |
| Pago / allocations / saldo / recibo / movimiento | Payment registration y repositorios canónicos | P0-2/P0-4 y runtime HTTP real |
| Efectivo control / físico / tránsito | Ledger, denominaciones, custodia/traslados | P0-4 y cash-transit/vault |
| Banco / mayor / match | Reconciliación bancaria y Accounting | P0-3, cash/operational-accounting |
| Fuentes / eventos / journals | Coverage/origin/componentes y guardas | PG accounting-source/coverage/P0 |
| Snapshot diario / hechos confirmados | dayActivity y barrera149 | C12: pago100, guardado1, snapshot1 |
| Totales diarios / monedas | NUMERIC agrupado por currency | C13: DOP100.00 y USD100.00; escalar null |
| Snapshot diario / todas las sucursales | Tenant/date vs contexto de lectura | C14 RED1/0→GREEN1/1; C15 A100+B200+C300=600 sin otro tenant |

Invariantes preservadas: no fabricar físico, no aceptar asientos parciales,
no sumar monedas sin FX, original+compensador trazables, cierre no sobrescrito,
guardas de período y tenant efectivas. El último renglón quedó corregido en
OCL-04 sin relajar C14.

## M. Integridad histórica / as-of

Los movimientos, cobros, reversos y reportes financieros conservan fechas de
hechos/compensación. Las suites de movimientos/cierre/annual/reporting cubren
cortes distintos, original/reverso, monedas y scope. C07 compara totales del
estado de resultados antes/después del cierre anual. No se certificó cada
combinación posible de reportes/UI mediante navegador ni se inspeccionó
historia productiva. No hay reparación de sesiones/snapshots legacy.

Una reapertura diaria preserva la foto hasta el siguiente cierre legítimo;
ese nuevo cierre reemplaza la foto vigente y la bitácora conserva cada evento.
Si se requiere reconstruir cada versión completa, hace falta un contrato
adicional; no se fabricó un archivo histórico paralelo.

## N. Seguridad

Tenant procede de autenticación y SET LOCAL. RLS/FORCE RLS, FKs/constraints y
scopes existentes permanecen. HTTP contable real con sesión sintética niega
52 mutaciones a rol consultivo; préstamos conserva sus 12 acciones negativas;
PG Cash mantiene sus pruebas HTTP, tenant y sucursal. La suite148 niega
autoaprobación, otro tenant y approvals duplicadas. Estos contadores son
acciones, no necesariamente cantidad de tests de Node.

El rol runtime aislado no es dueño ni miembro del migrador, no tiene
superusuario/BYPASSRLS/DDL/TRUNCATE. Auditoría sigue INSERT, no UPDATE/DELETE/
TRUNCATE ordinarios. La función149 es SECURITY INVOKER y niega tenant ajeno
(42501); no abre acceso administrativo. No se añadieron SECURITY DEFINER.

Accounting anual/conciliación exige scope empresa. Día operativo ahora
reutiliza ese patrón y exige permiso efectivo y alcance empresarial, también
en consulta/historial para evitar divulgar snapshots a usuarios limitados.
No se afirma que
todos los cierres requieran recent-auth o dos actores: añadirlos sin contrato
sería una política nueva. No se exponen SQL, PII ni credenciales en UX.

## O. Concurrencia e idempotencia

| Escenario ejecutado | Mecanismo / resultado |
| --- | --- |
| Submit vacío concurrente | Lock + contrato idempotente; un cierre/auditoría, C01 |
| Posting + período close | SHARE vs exclusivo; completo o rechazo, C04 |
| Reverso aprobado + close | Revalidación y misma transacción; PENDING o compensador completo, C05 |
| Close + reopen período | Locks/transiciones explícitas, C06 |
| Dos annual closes + retry | Advisory tenant + unicidad; uno y dos journals, C07 |
| Annual close + reverse | Mismo cerrojo; estados y compensadores coherentes, C08 |
| Fallo de audit en annual close | Rollback de todo; retry posterior, C09 |
| Dos primeros daily closes | Exclusivo149 + UPSERT condicionado; éxito1/audit1/409, C11 |
| Cobro en vuelo + daily close | Shared writer / exclusive closer; snapshot incluye COMMIT, C12 |
| Dos writers + closer runtime | Ambos comparten lock; close espera ambos COMMIT |
| Writer detrás de close runtime | Espera y revalida CLOSED; rechazado sin movimiento |
| Scope de daily close | C14 FAIL, independiente de concurrencia |

No se introdujo una transacción distribuida. No se afirma atomicidad de
operaciones que el contrato mantiene separadas. El rollback/redacción y
orígenes idempotentes existentes se ejercitan también en P0-4.

## P. Hallazgos RED → GREEN

| ID | Severidad / estado | RED / causa | Corrección / GREEN | Core |
| --- | --- | --- | --- | --- |
| OCL-01 | P1 CORREGIDO | Dos primeros cierres exitosos, dos audits y overwrite: FOR UPDATE no bloquea fila ausente; UPSERT incondicional | UPDATE solo desde REOPENED; 409 sin audit si no retorna fila. C11 éxito1/audit1 | Autorización explícita «Autorizo la corrección limitada de OCL-01» |
| OCL-02 | P1 CORREGIDO en carrera demostrada | Payment pausado después de guarda confirma tras snapshot0; no barrera común | Migration149 comparte cerrojo writer/closer. C12 guardado1/snapshot1; runtime comprueba ambos órdenes | «Autorizo corregir OCL-02 y OCL-03» |
| OCL-03 | P1 CORREGIDO | DOP100+USD100→collectedAmount200 presentado RD$ | collectedAmounts por moneda; escalar null si multimoneda. C13 + Angular3/3 | Misma autorización explícita |
| OCL-04 | P1 CORREGIDO | Propietario con acceso total selecciona sucursal sin cobros: close tenant/date acepta snapshot0 aunque otra sucursal tiene pago100 | C14 RED→GREEN intacto; contexto ALL tras permiso+scope. C15–C19 y HTTP runtime no propietario PASS | Autorización humana explícita OCL-04, 2026-10-08 |

El origen de OCL-04 es independiente de la carrera OCL-02. Se recibió
autorización explícita adicional; C14 conserva su aserción y queda GREEN,
sin skip. No se modificó una expectativa P0 existente.

## Q. Capacidades faltantes

- OCL-04 cerrado: snapshot tenant completo desde cualquier selección, sin
  tabla, motor ni migración adicional.
- REQUIERE DEFINICIÓN: snapshots completos por ronda diaria, aprobación extra
  de reapertura/acknowledgePending, tolerancias, FX, políticas de cierres
  retroactivos. No implementadas.
- NO REQUERIDO: segundo motor de caja/accounting, reparaciones automáticas,
  nuevos estados globales, segundo audit log o segundo sistema de conciliación.

## R. Cambios y autorización

| Archivo | Clasificación / cambio | Efecto y motivo |
| --- | --- | --- |
| backend/src/modules/reconciliation/reconciliation.repository.ts | MEJORADO: UPSERT condicional; agrupación currency | OCL-01/03 autorizados; no cambia payment amount ni ledger |
| backend/src/modules/reconciliation/reconciliation.service.ts | MEJORADO: rechazo sin fila + lock antes de snapshot/reopen | OCL-01/02 autorizados |
| database/algocredito_*_149_operational_day_serialization.sql | NUEVO: upgrade/preflight/verify | Barrera transaccional; sin tablas, backfill ni saldos |
| backend/src/core/config/environment.ts | MEJORADO: esperado149 | Compatibilidad de arranque con función nueva |
| backend/src/core/http/database-guard-catalog.ts | MEJORADO: mensaje del nuevo código | Gate de catálogo; no cambia seguridad ni código HTTP42501 |
| database/algocredito_baseline.json y artefactos149 | NUEVO/MEJORADO: baseline vigente desde historia | Versiones anteriores intactas; checksum y schemaSha256 reales |
| frontend/.../operations.models.ts | MEJORADO: DTO tipado por moneda | Contrato sin conversión ni suma |
| frontend/.../operations.page.html | MEJORADO: código/importe por moneda | OCL-03, sin rediseño |
| backend/test/postgres-operational-closings-audit.test.ts | NUEVO | Servicios/PG reales, carreras y RED C14; no reemplaza suites P0 |
| frontend/.../operations-day-currency.spec.ts | NUEVO | DOM real Angular: varias monedas, una y vacío |
| deployment/tests/operational-day-serialization.test.sh | NUEVO | Upgrade148→149 y barrera con runtime no propietario |
| deployment/tests/backup-restore-runtime.test.sh / restore-runtime-check.py | EXTENDIDO | Reutiliza backup.sh/restore.sh --test con baseline vigente y verify actual; conserva catálogo/RLS/grants/historia |
| docs de contexto/API/invariantes/testing y database/README.md | MEJORADO | Schema, contrato y estado real; no rebaseline automático |

Upgrade/preflight/verify históricos no se modificaron. 149 quedó lista tras
construcción/validación y ya es inmutable. Las suites financieras P0 existentes
y fuentes Loans/Payments/Cash/Accounting/reporting permanecen como al inicio.
Se compararon los archivos contra una captura local de entrada; no es un
guard técnico ni manifest obligatorio del Financial Core.

## S. Evidencia histórica anterior a la remediación OCL-04

| Validación | Resultado ejecutado | Evidencia local |
| --- | --- | --- |
| Focal cierres antes de C14 | PASS 14/14; 0 fail/skip | /tmp/operational-closings-focused-final.log |
| Focal ampliado C14 | FAIL:13 PASS/2 FAIL (caso y contenedor);0 skip; C12 confirma payment100 y snapshot100 | /tmp/operational-closings-focused-latest.log |
| P0-1 dirigido | PASS21/21, 0 skip | /tmp/operational-closings-p0-1-final.log |
| P0-2 selección ampliada actual | FAIL:162 PASS/1 FAIL PDF, 0 skip; 163 casos actuales | /tmp/operational-closings-p0-2-all-final.log |
| P0-3 dirigido | PASS200/200, 0 skip | /tmp/operational-closings-p0-3-final.log |
| P0-4 Financial E2E | PASS31/31 dentro de PostgreSQL completo anterior a C14 | /tmp/operational-closings-postgres-final.log |
| PostgreSQL completo anterior a C14 | PASS782/782, 0 skip; no representa aceptación de OCL-04 | Mismo log, 324844ms |
| PostgreSQL completo final con C14 | FAIL:781 PASS/2 FAIL,783 tests,0 skip; fallan C14 y su contenedor | /tmp/operational-closings-postgres-latest.log |
| Backend general | FAIL:967 PASS/3 FAIL PDF/181 SKIP JUSTIFICADO | /tmp/operational-closings-backend-final.log |
| Frontend completo | PASS1206/1206; moneda focal3/3 | /tmp/operational-closings-frontend-final.log |
| HTTP authorization / migración / fecha | PASS17 tests, incluye52 acciones contables y12 de Loans | /tmp/operational-closings-authorization-integrity.log |
| Runtime HTTP payment + restore | PASS10/10, sin owner/super/BYPASS; baseline149 | /tmp/operational-closings-runtime-final.log |
| Upgrade148→149 / repeatability / locks | PASS6 comprobaciones reales | /tmp/operational-closings-upgrade-final.log |
| Historia001→149 y checksums | PASS, v1/v2, preflight futuro y verify-only | /tmp/operational-closings-upgrade-history-final.log |
| Matrix / fresh / rolling / SQL rollback | PASS | /tmp/operational-closings-migration-matrix-final.log |
| Clean baseline restore | PASSv149 sin datos operativos | /tmp/operational-closings-clean-install.log |
| Roles Accounting | PASS; rg disponible, no omitida | /tmp/operational-closings-role-access.log |
| Backup.sh + restore.sh --test actual | PASSschema149,214 tablas; checksum, catálogo, RLS, constraints, roles/grants, secuencias, runtime y eliminación temporal | /tmp/operational-closings-backup-restore-final.log |
| Typechecks | PASS backend, nuevo test estricto, Angular app/spec | /tmp/operational-closings-typecheck-audit-final.log; frontend-types-final.log |
| Production builds | PASS backend / Angular | /tmp/operational-closings-build-{backend,frontend}.log |
| Shell / Python / diff whitespace | PASS sintaxis scripts propios/helper; git diff --check | Ejecutados en esta tarea |
| Producción, backup operativo real, Debian E2E, navegador/bancos | SKIP JUSTIFICADO: no autorizados/disponibles en esta tarea | No se reutiliza evidencia sintética como producción |

Los181 skips del backend corresponden a180 nodos PostgreSQL habilitados en
runner separado y1 revisión Dart sin proyecto. No sumar esos nodos a los
casos expandidos ni presentar backend global PASS. La mora semanal y EXPLAIN
intermitente no fallaron en la ejecución registrada. PDF falla ya en entrada,
sin cambio de esas fuentes durante esta tarea.

El restore inicial de esta tarea probó145 porque el runner anterior lo fijaba.
Se extendió para149. Intentar todos los verify históricos sobre el modelo final
falló en026 (fixture anterior a policy_version_id obligatorio); se conservó
el verify145 previo y se añadió el de versión actual, más comparación exacta
de catálogo/constraints/RLS/policies/sequences/data antes/después. No se editó
026, no se relajó la comparación del dump ni se selló el intento fallido.
El PASS de restore final es del flujo real con149, no de inspección estática.

## T. Financial Core

**Estado: PROTECTED.** Semántica modificada en la auditoría acumulada: **SÍ,
exclusivamente OCL-01/02/03/04 con autorización explícita** (corte, barrera,
contrato multimoneda y scope empresarial). No afirmar
NO para ocultar cambios autorizados. Motores financieros restantes, saldos,
allocations, custodia/denominaciones, mayor/períodos y pruebas P0 intactos.

OCL-04 quedó corregido con regresiones financieras PASS. Protección documental
permanece; no hashes CI, hooks, source read-only ni rebaseline automático.
El gate backend general conserva tres fallos PDF. No significa READY FOR PRODUCTION.

## U. Pendientes

- P0 demostrado abierto en esta tarea: ninguno.
- ShellCheck: SKIP JUSTIFICADO, no instalado; sintaxis shell/Python sí ejecutada.
- P1 financiero/operativo demostrado abierto en cierres: ninguno tras OCL-04.
- P2/P3: presentación PDF con3 fallos preexistentes; warnings heredados de
  consultas simultáneas sobre un pg.Client; precisión/as-of de combinaciones
  no ejercitadas. No corregidos por conveniencia durante esta tarea.
- BUSINESS DECISIONS PENDING: snapshots completos por ronda, controles extra
  de aprobación/recent-auth, tolerancias/FX y nuevos workflows de cierre.
- Dependencias operacionales: roles locales separados, aplicar149 al entorno
  elegido mediante upgrade oficial, artefacto/release reproducible y validación
  de instalación/restore operativo externo. No acciones productivas ejecutadas.
- Core protegido: autorización limitada OCL-04 ejecutada; otros cambios
  semánticos siguen requiriendo autorización específica.

## V. Recomendaciones y veredicto

1. OCL-04 corregido con scope consolidado existente y autorización explícita.
2. Focal, PostgreSQL completo y regresiones repetidos; C14 conservado.
3. Resolver presentación PDF en la tarea visual correspondiente y repetir
   gates globales. No alterar fixtures financieros para ocultar esos fallos.
4. Decidir políticas nuevas por separado; completar prerequisitos de release
   e instalación real antes de considerar producción.

**OCL-04 CORRECTED**

**OPERATIONAL CLOSINGS & RECONCILIATION ASSESSED**

OCL-01/02/03/04 corregidos; regresiones financieras verdes, sin P0/P1
demostrado abierto dentro del alcance probado. La sección siguiente contiene
la aceptación final. Los tres fallos PDF preexistentes mantienen el gate
backend global FAIL. No se declara READY FOR PRODUCTION.

## OCL-04 ENTERPRISE-WIDE CLOSING REMEDIATION

Aceptación final: 2026-10-08. Autorización humana explícita limitada a OCL-04,
según la solicitud «OCL-04 ENTERPRISE-WIDE CLOSING REMEDIATION». Esta sección
sustituye el bloqueo OCL-04; conserva la reproducción y los resultados RED
anteriores como evidencia. No hubo commit, push, tag, deploy ni modificación
de una base persistente.

### A. Baseline dinámico

| Dato | Entrada OCL-04 | Salida |
| --- | --- | --- |
| Producto | 1.3.16, obtenido de package.json | 1.3.16 |
| Schema repositorio / esperado / baseline | 149 / 149 / v149 | Sin cambio |
| Último upgrade | 149_operational_day_serialization, listo e inmutable | Sin modificación |
| Base local de diagnóstico | 148, últimas migraciones 148/147/146/145 | 148, solo transacciones READ ONLY |
| Identidad local | session_user/current_user/current_role=algocredito; no super/BYPASS, propietario de accounting_periods | Sin modificación; no representa el runtime separado de aceptación |
| Producción | No consultada | Desconocida, no intervenida |
| Working tree | 233 entradas previas sin commit | Preservadas; diferencias de esta tarea en M |
| Cambios concurrentes | Trabajo PDF confirmado por el usuario; tres fallos ya registrados | Fuentes PDF y expectativas preservadas |

No se aplicó 149 en la base local ni se regularizó su ownership. Las pruebas
restauraron/aplicaron el baseline y upgrades en clusters desechables. No se
confunde schema del repositorio con schema local/productivo.

### B. Causa raíz

`closeDay` abría `withTenant` bajo el AsyncLocalStorage de la petición. Con
`X-Branch-Id` seleccionado, `connection.ts` establecía `app.branch_all=false`
y `app.branch_ids` para esa sucursal. `dayActivity` tenía filtros tenant y
RLS de sucursal correctos para esa selección, pero la fila escrita era global:
`UNIQUE(tenant_id, operational_date)`. El snapshot y todos sus subqueries podían
omitir hechos y pendientes de otras sucursales. Además, las rutas comprobaban
permiso de acción, pero el servicio no exigía alcance empresarial.

Reproducción C14 sin editar: propietario, pago100 en sucursal principal,
selección de otra sucursal vacía, cierre global con confirmedPayments=0.
RED: 13 PASS/2 FAIL (C14 y contenedor), 0 skip. No era un fallo de cálculo,
divisas, allocations ni de la barrera 149.

### C. Existing-first

- REUTILIZADO: `branchContextOf`, `hasPermission`, middleware `allowPermission`,
  `runWithBranchContext`, `withTenant`, consultas `dayActivity`, tabla y
  repositorio diarios, auditoría, barrera149 y runners existentes.
- EXTENDIDO: respuesta diaria con `capabilities.canClose/canReopen` y pruebas
  de serialización para ejecutar el flujo HTTP con runtime separado.
- CORREGIDO: contexto de la transacción del día y autorización de consulta,
  historial, cierre y reapertura; UX consume capacidades del backend.
- NUEVO: helper de prueba runtime. Existía prueba SQL de roles/locks, pero no
  aceptación HTTP del cierre empresarial con ese runtime. No es un servicio,
  tabla, permiso, motor financiero ni plataforma nueva.

Se evaluó `companyWideRead`: conserva tenant y restaura el GUC de sucursal,
pero su contrato es una lectura acotada de integridad, no autoriza divulgar
un snapshot empresarial ni delimita toda una operación de cierre/escritura.
Se reutilizó el patrón de `accounting-close.service.ts`: comprobar scope antes
de un contexto ALL temporal que abarca la transacción completa. No se editó
ese servicio ni el helper compartido.

### D. Alcance empresarial

`companyDay` valida permiso efectivo y `branchContext.canViewAll`, resuelto
en backend. Solo entonces ejecuta el mismo contexto autenticado con
`mode=ALL, branchId=null` dentro de `runWithBranchContext` y `withTenant`.
La petición conserva su selección original para otras operaciones; el pool
usa SET LOCAL y COMMIT/ROLLBACK limpia los GUC de la transacción.

Esto incluye toda `dayActivity`: pagos y divisas, anulaciones, desembolsos,
jornadas, jornadas abiertas, cuadres pendientes, diferencias y hallazgos
críticos. No se corrigió únicamente la suma de cobros. Los pendientes siguen
la política existente: 409 si existen y no se reconocen; `acknowledgePending`
explícito permite el cierre y los guarda en snapshot/auditoría. No se agregó
una prohibición comercial nueva.

Consulta e historial diarios son empresariales: requieren
`reconciliation.view` más alcance global. Un usuario limitado recibe 403
`OPERATIONAL_DAY_COMPANY_SCOPE_REQUIRED`, sin snapshots globales ni totales
ajenos. El listado de hallazgos y sus filtros de sucursal no cambiaron.

### E. Autorización

| Actor / permisos efectivos | Scope empresarial | Consulta/historial | Close | Reopen |
| --- | --- | --- | --- | --- |
| OWNER/ADMIN/CUSTOM con lectura global, sin permisos de acción | Sí | Permitido con reconciliation.view | 403 | 403 |
| OWNER/ADMIN/CUSTOM con close/reopen, contexto limitado | No | 403 aunque tenga reconciliation.view | 403 scope | 403 scope |
| OWNER/ADMIN/CUSTOM con acción y alcance global | Sí | Según reconciliation.view | Permitido según estado | Permitido según estado y motivo |
| Sin permiso de consulta | Cualquiera | 403 PERMISSION_DENIED | No concede acciones | No concede acciones |
| Sucursal de otro tenant enviada por header | No autorizada | 403 del resolver canónico | Sin ampliación de scope | Sin ampliación de scope |

La regla de OWNER para consultar sucursales procede del resolver existente;
no hay una excepción OWNER/ADMIN en `companyDay`. El servicio y router exigen
permiso real de acción. No se concedieron permisos a roles ni se leyó role,
tenant o canViewAll del body. El runtime HTTP utiliza `branchContextFor` real;
solo sustituye la autenticación de sesión por identidades sintéticas de prueba.

Angular usa las capacidades que devuelve el backend. Limpia el resultado
anterior al recargar y no permite iniciar close/reopen sin capacidad vigente.
La ausencia de capacidades falla cerrada para UX. Esto no sustituye el control
server-side.

### F. Reapertura

Mismo permiso existente `operational-day.reopen` y alcance global; motivo
obligatorio, barrera exclusiva, fila bloqueada, tenant y auditoría originales.
Fecha inexistente: 404. Fecha ya reabierta: 409. No se reabre implícitamente
Caja, bóveda, banco, período ni ejercicio. La prueba runtime confirma que
period statuses y número de journals permanecen iguales tras close/reopen.
El snapshot anterior permanece intacto durante la reapertura; solo un cierre
explícito posterior puede sustituir la foto vigente conforme al contrato.

### G. Concurrencia

| Caso real | Resultado |
| --- | --- |
| Dos primeros cierres | C11 PASS: un cierre/una auditoría; segundo 409; OCL-01 preservado |
| Escritor ya pasó la guarda y todavía no confirma | C12 PASS: cierre espera; snapshot incluye payment100 |
| Dos escritores de sucursales distintas, cierre desde tercera | C19 PASS: ambos sostienen shared149, closer espera; snapshot200/2 pagos |
| Pago posterior al cierre en otra sucursal | C15/C19 PASS: rechazado sin nuevo pago |
| Dos writers shared / closer exclusive con runtime no propietario | PASS en runner existente; revalida CLOSED tras esperar |
| Fallo de auditoría del cierre | C18 PASS: cero filas de cierre confirmadas |
| Fallo de auditoría de reapertura | C18 PASS: permanece CLOSED, snapshot intacto, cero auditorías de reapertura exitosa |

La coordinación sigue siendo tenant/date, no branch/date. Se conservaron
exactamente las funciones/guardas149 y su comportamiento READ COMMITTED; no
se añadieron locks ni una transacción distribuida. No se afirma garantía
frente a escrituras administrativas que evadan el workflow.

### H. Monedas

OCL-03 permanece: importes NUMERIC agrupados por moneda, escalar null si hay
varias monedas; no FX ni suma DOP+USD. C16 confirma A:DOP100 + B:DOP200 +
B:USD50 = DOP300 y USD50 separados, tanto preview como snapshot. Angular
presenta códigos e importes existentes; no interpreta deuda ni recalcula.

### I. Seguridad

Runtime de aceptación: `closing_runtime`, session_user=current_user, LOGIN
directo, NOSUPERUSER/NOBYPASSRLS, sin propiedad/herencia de payments ni
operational_day_closures. RLS/FORCE RLS verificados y dos tenants probados:
tenant A600, tenant B900, nunca1500. Scope de una sucursal vuelve a200 en
consulta ordinaria posterior al corte empresarial.

No cambios de privilegios, políticas, triggers, SECURITY DEFINER, bypass de
RLS ni GRANT ALL. Se reaplicó el SQL canónico existente solo en clusters
temporales. Audit append-only y permisos runtime/backup/migrator pasan sus
regresiones. No se mostraron PII ni secretos, ni se persistieron datos reales.

### J. RED → GREEN

| Prueba | Evidencia |
| --- | --- |
| C14 original RED | /tmp/ocl04-red.log: guardado1/snapshot0; aserción esperada1 intacta |
| C14 GREEN | /tmp/ocl04-c14-green.log: guardado1/snapshot1; 15/15 PASS |
| C01–C19 final | /tmp/ocl04-focused-final.log: 20/20 PASS incl. contenedor, 0 fail/skip |
| C15 | Tres sucursales/cualquier selección600; tenantB900 aislado; 404/409; history/reopen/audit |
| C16 | DOP300/USD50; jornada y hallazgo crítico de otra sucursal; pendientes/reconocimiento explícito |
| C17 | HTTP OWNER/ADMIN/CUSTOM, permiso vs scope, 403/404/409 sin efectos y auditoría única |
| C18 | Rollback real inyectando fallo de auditoría en cluster desechable |
| C19 | Dos pagos intersucursal simultáneos, corte espera, pagos posteriores rechazados |
| Runtime separado | /tmp/ocl04-runtime-final.log: 4/4 PASS + seis comprobaciones SQL existentes |
| Frontend focal | /tmp/ocl04-frontend-focused.log: 4/4 PASS; semántica final reejecutada en suite completa |

No se borró, omitió, relajó ni convirtió en skip ningún caso C14/P0. Los
triggers de sincronización/fallo son exclusivos del cluster de prueba y se
eliminan al terminar; no forman parte del producto.

### K. Regresiones financieras

| Suite | Resultado actual | Evidencia |
| --- | --- | --- |
| P0-1 dirigido | PASS21/21, 0 skip | /tmp/ocl04-p0-1.log |
| P0-2 canónico Cash/Payments/recibos/concurrencia/autorización | PASS149/149, 0 skip | /tmp/ocl04-p0-2-canonical.log |
| P0-2 selección ampliada con14 tests de amortización/presentación | FAIL162 PASS/1 FAIL PDF,163 casos,0 skip | /tmp/ocl04-p0-2.log |
| P0-3 | PASS200/200, 0 skip | /tmp/ocl04-p0-3.log |
| P0-4 Financial E2E | PASS31/31, dentro de PostgreSQL completo | /tmp/ocl04-postgres-full.log |
| Payments HTTP runtime + restore | PASS10/10, 0 skip | /tmp/ocl04-payment-runtime.log |
| HTTP authorization + integrity + server date | PASS17/17; incluye52 acciones contables y12 Loans | /tmp/ocl04-authorization-integrity.log |

La selección149 no contiene `amortization.test.ts`; se ejecutó también la
selección ampliada163 y se conserva su FAIL PDF, además del backend completo.
No se usa la selección financiera para esconder el gate general fallido ni
se cambiaron fuentes/assertions P0.

### L. Validación completa

| Gate ejecutado | Resultado | Evidencia |
| --- | --- | --- |
| PostgreSQL completo | PASS788/788, 0 fail, 0 skip | /tmp/ocl04-postgres-full.log |
| Backend completo | FAIL967 PASS/3 FAIL PDF/181 SKIP JUSTIFICADO | /tmp/ocl04-backend-full.log |
| Frontend completo final | PASS1207/1207 | /tmp/ocl04-frontend-full-final.log |
| Backend typecheck/build | PASS | /tmp/ocl04-build-backend.log; tsc --noEmit ejecutado |
| Tests nuevos, typecheck estricto | PASS | tsc dirigido al audit test y helper runtime |
| Angular app/spec typechecks y production build | PASS | /tmp/ocl04-types-front.log; /tmp/ocl04-build-frontend.log |
| Upgrade148→149/repetibilidad/roles/barrera/HTTP diario | PASS | /tmp/ocl04-runtime-final.log |
| Upgrade001→actual, linaje/checksum/verify-only | PASS | /tmp/ocl04-upgrade.log |
| Fresh/rolling/maintenance/equivalencia/SQL rollback | PASS | /tmp/ocl04-migration-matrix.log |
| Clean baseline install/restore | PASSv149, sin datos operativos | /tmp/ocl04-clean-install.log |
| Roles Accounting, runtime/migrator/backup | PASS, rg disponible | /tmp/ocl04-role-access.log |
| Backup oficial + restore.sh --test | PASSv149,214 tablas, RLS/constraints/ownership/grants/sequences/runtime/cleanup | /tmp/ocl04-backup-restore.log |
| Shell syntax / git diff --check | PASS | Ejecutados tras cambios documentales finales |
| ShellCheck | SKIP JUSTIFICADO: no disponible | No se declara PASS |
| Producción / restore operativo externo / Debian con artefacto actual | SKIP JUSTIFICADO: fuera de esta tarea | No equivalen al restore aislado |

Los181 skips backend son180 nodos PostgreSQL habilitados y expandidos por el
runner separado, más1 test Dart sin proyecto. Backend global no es PASS.
Los tres FAIL coinciden con entrada: PDF amortización, aviso de nómina sin
cerrar y texto de días prorrateados. Esas fuentes y expectativas no cambiaron
entre entrada/salida. Mora semanal UTC y EXPLAIN/RLS no fallaron en esta
ejecución; su fragilidad histórica no se oculta ni se afirma resuelta.

### M. Archivos modificados en OCL-04

| Archivo | Clasificación / cambio | Motivo / autorización |
| --- | --- | --- |
| backend/src/modules/reconciliation/reconciliation.service.ts | MEJORADO: companyDay; permisos/scope; ALL temporal; capacidades | Único cambio semántico financiero, explícitamente autorizado OCL-04 |
| backend/test/postgres-operational-closings-audit.test.ts | EXTENDIDO: C15–C19, fixtures de importe/sucursal; C14 intacto | Evidencia de aceptación OCL-04, no suite P0 alterada |
| backend/test/helpers/operational-closing-runtime.ts | NUEVO: fixture administrativa separada y HTTP runtime real | No existía aceptación del cierre empresarial usando runtime separado |
| deployment/tests/operational-day-serialization.test.sh | EXTENDIDO: invoca helper con runtime/admin separados | Reutiliza runner aislado de barrera149 |
| frontend/src/app/features/operations/models/operations.models.ts | EXTENDIDO: capabilities tipadas | Contrato de lectura autorizado |
| frontend/src/app/features/operations/pages/operations.page.ts | MEJORADO: acciones según backend y limpieza de estado anterior | UX mínima, sin redesign ni segundo RBAC |
| frontend/src/app/features/operations/pages/operations-day-currency.spec.ts | EXTENDIDO: capacidades y acciones denegadas | Regresión de UX y divisas |
| backend/docs/OPERATIONAL_CLOSINGS_RECONCILIATION_AUDIT.md | ACTUALIZADO: informe canónico, RED histórico y aceptación | Sin segunda auditoría |
| docs/PROJECT_STATE.md | ACTUALIZADO: estado, resultados y pendientes actuales | Cierre obligatorio de contexto |
| docs/ARCHITECTURE.md | ACTUALIZADO: API/capabilities/scope | Contrato cambiado |
| docs/DECISIONS.md | ACTUALIZADO: autorización y patrón reutilizado | Regla empresarial explícita |
| docs/INVARIANTS.md | ACTUALIZADO: permiso+empresa, tenant/date y consulta coherente | Invariante OCL-04 |
| docs/TESTING.md | ACTUALIZADO: matriz/comandos/resultados | Evidencia reproducible |
| database/README.md | ACTUALIZADO: OCL-04 cerrado sin nuevo schema | Schema149 sigue requiriendo upgrade oficial |

Comparación de contenido contra captura de entrada: ningún archivo eliminado,
ninguna fuente Loans/Payments/Cash/Accounting/Reporting ni prueba P0 cambiada.
Migraciones/preflight/verify, expected schema, baseline y
`FINANCIAL_CORE_SCOPE.json` idénticos a entrada. Es una comparación de esta
tarea, no un mecanismo técnico de inmutabilidad ni rebaseline.

### N. Financial Core

**FINANCIAL CORE: PROTECTED.**

**AUTHORIZED FINANCIAL SEMANTIC MODIFICATION: OCL-04 ONLY.** Alcance
empresarial y autorización de los cuatro servicios diarios, con contrato de
capacidades asociado. **OTHER FINANCIAL SEMANTICS MODIFIED: NO.**

OCL-01/02/03 preservados, tablas/calendario/fechas/monedas/allocations/saldos/
custodia/denominaciones/contabilización/períodos/ejercicio intactos. No se
reconstruyó ningún motor ni se repararon silenciosamente snapshots históricos.
La protección documental continúa; otro defecto financiero requiere nueva
autorización humana específica. No se tocó el inventario protegido.

### O. Pendientes y veredicto

- P0 financiero demostrado abierto dentro de este alcance: 0.
- P1 financiero/operativo demostrado abierto de cierres: 0; OCL-01/02/03/04
  corregidos y regresiones financieras PASS.
- P2: tres fallos PDF preexistentes del trabajo visual; backend global FAIL.
  Fragilidad histórica UTC/EXPLAIN; no falló aquí ni se modificó para ocultarla.
- P3: warnings heredados de consultas simultáneas sobre un pg.Client.
- BUSINESS DECISIONS PENDING: snapshots completos por ronda histórica,
  controles extra de aprobación/recent-auth, tolerancias/FX y workflows nuevos.
- Dependencias operacionales: base local148 requiere upgrade oficial149 y
  separación de ownership por flujo autorizado; no se modificó aquí. Artefacto
  desde commit limpio, restore operativo real externo y smoke de producción
  siguen fuera de la certificación local. No se ejecutó deploy.
- Historia: snapshots antiguos potencialmente parciales permanecen tal cual;
  no se accedió a producción ni se autoajustó su contenido.

**OCL-04 CORRECTED**

**OPERATIONAL CLOSINGS & RECONCILIATION ASSESSED**

No significa READY FOR PRODUCTION ni backend global PASS.

# Cuentas de Clientes — cierre local Fase2C.1

Corte:2026-10-19, America/Santo_Domingo. Autor: ejecución local autorizada por el
propietario; sin commit, push, tag, deploy, producción ni nuevo upgrade persistente.
[Resultados estructurados](accounts-phase2c1-close-2026-10-19.json) ·
[Contrato operativo/API](../../backend/docs/accounts/CUSTOMER_ACCOUNTS_INTEGRITY_PHASE_2C1.md).

**Implementación local completada; regresiones financieras PASS. NO-GO para
activar la fuente actual sobre la base persistente o declararla lista para producción.**
La base continúa164 y la fuente requiere167; falta autorización específica de
upgrade y permanece un fallo conocido de Empleados en verify:full. No se ocultan
estas limitaciones con excepciones de schema, licencias ni cambios de tests.

## 1. Estado verificado

| Dato | Resultado |
|---|---|
| PRODUCT_VERSION |1.4.3 backend/frontend, sin cambio|
| GIT_HEAD |065aa02ead0b879089137b0568c56317f88b7cb6|
| EXPECTED_SCHEMA_VERSION |167|
| TEST_DATABASE_SCHEMA_VERSION |167, PostgreSQL desechable|
| PERSISTENT_DATABASE_SCHEMA_VERSION |164, ::1:5432/algocredito, consulta READ ONLY|
| PRODUCTION_SCHEMA_VERSION |NOT VERIFIED; no consultada|
| Runtime de pruebas |No propietario, NOSUPERUSER/NOBYPASSRLS, sin DDL ni modificación de historia|
| Runtime persistente |algocredito, propietario; no cambiado, NOSUPERUSER/NOBYPASSRLS|
| Readiness del backend completo sobre167 desechable |HTTP200, database/schema/scanner OK|
| Readiness persistente actual |HTTP503, schema164/expected167; incompatibilidad esperada|
| Herramientas |Node24.18.0, PostgreSQL17.11, macOS; dependencias existentes|

Árbol de entrada sucio con fases anteriores: preservado. Los cambios de las fases
2A/2B/2C ya presentes no se atribuyen íntegramente a este cierre. Se verificaron
339 SHA-256 de SQL/preflight/verify<=164: ninguno cambió. Tampoco se editaron
165/166 después de congelarlos: las correcciones fueron166 y167. La base164 y
su conexión no se modificaron. Su backup completo probado del cierre anterior
sigue fuera del repositorio; no se repitió164 ni se confundió un dump por tenant
con respaldo completo.

## 2. Diagnóstico y cambios autorizados del Financial Core

RED reproducido sobre164: OWNER prepara asiento manual al pasivo de depósitos y
otra persona lo contabiliza; el mayor se descuadra del subledger. La guarda124
protegía CASH/LOANS/BANK, pero este pasivo se identificaba por un rol y tenía
controlled_by NULL. No era un defecto de presentación.

| Componente protegido | Cambio mínimo y justificación | Evidencia |
|---|---|---|
| Nueva SQL165: accounting_line_guard_124 |Conserva cuerpo vigente para otros controles; agrega cuentas con historia del rol de pasivo, no códigos fijos. Rechaza manual/apertura/orígenes ajenos.|Manual OWNER/segundo actor rechazado; depósitos/retiros legítimos pasan.|
| Nueva SQL165/166: procedencia diferida |Relaciona tenant, hecho/asiento, depósito/retiro o compensación aprobada, subledger, caja/jornada, denominaciones, reserva, CJ/EG y MOV; impide grafo parcial/falso.|Intento con credenciales runtime reales falla al COMMIT.|
| Nueva SQL165: customer_account_movement_guard_162 |Preserva reglas existentes; admite exclusivamente compensación autorizada con reserva propia y saldo disponible/minimo respetado.|Fondos gastados, retención, sobregiro, duplicado y rollback.|
| cash-account-deposit/withdrawal.service |Metadatos internos de reverso; mismo motor de custodia/denominaciones/cierre y límites. Navegador no puede elegir el origen.|Cash físico, falta de efectivo, CJ/EG y períodos.|
| cash.repository / cash-denomination.repository |Uniones aditivas para origen de compensación.|Build, PostgreSQL, financial E2E.|
| account-deposit.service |Factoriza ejecución existente para reutilizar el mismo PoolClient en depósito aprobado; mismos importes y contabilización.|Depósitos24 y aprobaciones nuevas; transacción completa.|
| account-deposit-reconciliation / account-ledger.service |Mayor neto independiente; original REVERSED aceptado solo con inverso POSTED/compensación íntegra, informa huérfanos.|Conciliación exacta y grafo protegido.|

No se modificaron servicios de Loans, amortización, allocations, cálculos,
Reporting, cierres o el motor canónico accounting-ledger.service. Se reutiliza
`reverseAccountingEvent`; el mayor original marca estado REVERSED/enlace a su
inverso, sin alterar importes. Depósitos/retiros, EG/CJ, MOV, snapshots y referencias
comerciales originales permanecen intactos.

## 3. Funcionalidades implementadas

**Pasivo:** la protección sigue vigente al inactivar la asignación contable;
cuentas ajenas al rol siguen con comportamiento anterior. No excepción OWNER.
Comprobaciones PostgreSQL invoker/RLS y privilegios reales del runtime. No se
promete protección frente a DDL administrativo o un superusuario.

**Reverso de depósito:** solicitud con motivo/evidencia/referencia e importe
completo; reserva disponible, aprobación independiente, comprobación física,
EG nuevo, débito compensatorio, inverso del mayor y MOV nuevo, auditoría e
idempotencia. Si dinero gastado o retenido impide devolverlo: REVIEW_REQUIRED,
sin sobregiro ni caja ficticia. No se implementa regularización discrecional.

**Reverso de retiro ejecutado:** solo con efectivo realmente devuelto y contado;
CJ nuevo, inverso contable, crédito y MOV nuevo. Retiro no ejecutado: cancelar
libera reserva sin reverso contable. Entrega discutida: incidente para investigación,
sin crédito ni CJ inventado. Original cerrado se compensa en jornada operable
actual, sin reabrir el período. Prueba con cierre canónico y conciliación real.

**Aprobación de depósitos:** PENDING→APPROVED→EXECUTED; también REJECTED,
CANCELLED, EXPIRED. No se recibe dinero antes de autorización; pendiente no
incrementa saldo, efectivo ni pasivo. Aprobador diferente de solicitante y ejecutor;
OWNER no tiene excepción. Ejecución revalida producto, titular, licencia,
autorización regulatoria, restricciones, jornada, billetes, versión y vencimiento.

**Vencimientos:** worker del ciclo de vida existente, cada60s, lotes100 por tipo y
empresa activa. Retiro, depósito y reverso pendientes/aprobados, reservas operativas:
SKIP LOCKED, transición/auditoría/liberación exacta en transacción. Recupera tras
fallos y repetir es inocuo. Fecha mínima8h/fin de día empresarial; API y SQL
impiden operar vencidos aunque el job tarde. No asientos por expiración.
Incidencias REVIEW_REQUIRED se conservan para procedimiento autorizado; no se
convierten en dinero ni ejecutan automáticamente. UI no ofrece cancelar una
incidencia cuya vigencia ya terminó.

**Atomicidad:** misma transacción/PoolClient para Caja+numeración+mayor+subledger+
MOV+auditoría. Se induce fallo de comprobante y se comparan huellas de13 tablas,
incluyendo reservas y numeración: sin cambios; luego el reintento ejecuta una vez.
No se crean segundos mayores ni saldos editables. Reimpresión consulta snapshot
y registra auditoría, sin contabilizar otra vez.

## 4. API, permisos y frontend

Nueve rutas nuevas; GET de detalle admite `?print=1` para auditoría de reimpresión.
Listado global y por cuenta paginados, contexto de caja, solicitud, detalle,
aprobación/rechazo/cancelación/ejecución. Rutas/payloads y límites exactos en el
contrato enlazado; frontend no decide tenant ni origen/fecha contable.

Permisos nuevos: accounts.deposits.approve/.execute,
accounts.reversals.request/.approve/.execute, con prerrequisitos existentes.
Solicitud de depósito reutiliza accounts.deposits.create. Consultas accounts.view.
No se asignan permisos automáticamente; doble control por persona, no por etiqueta
del rol. Se conservan conflictos, titular identificado, declaraciones, RLS/FORCE
RLS, restricciones, firma regulatoria e independencia de Préstamos.

Bandeja global y por cuenta, motivos/evidencias, originales y compensaciones,
decisiones e historial, registro físico por denominaciones, estados de vencimiento,
MOV e impresión. Diseño existente y responsive. Backend y SQL mantienen las
validaciones aunque se invoque la API directamente.

## 5. Migraciones, integridad y compatibilidad

- 165: workflow3 tablas/RLS/FORCE RLS, unicidad, pasivo, guardas, reservas y expiry.
- 166: completa guardas de denominaciones, reversos con origen camuflado y snapshot.
- 167: verificador de contrato independiente de filas históricas ausentes en un
 baseline consolidado; no cambia dinero ni reglas financieras.

Cada nueva versión tiene preflight/upgrade/verify. Preflight rechaza historia
incompatible sin reparar o modificar datos financieros automáticamente. Baseline167
creado desde historia y restaurado; manifiesto y fingerprints canónicos. SHA del
artefacto167: `03cc8edb4b925f8d6dcf32c64b92b34dc3c9befcb59393e1e469c07b4e52d29e`.

RED restore166: verify166 incluía165 y exigía fila165; un baseline consolidado solo
lleva166. Se resolvió en167, conservando anteriores. RED deployment contract:
165/166 carecían de header verify-mode. Se clasificaron externamente por SHA exacto
en `algocredito_verify_legacy_modes.json`; migrador mantiene enforcement read-only,
167 verifica restore consolidado. No se modificó SQL inmutable ni se admiten otros
archivos/huellas desconocidos mediante una excepción general.

27 baselines originales140–166→167: migrador oficial, datos sintéticos de dos
empresas preservados, RLS/runtime no propietario y repetición PASS. No afirmar que
los archivos históricos se reconstruyen: requieren artefacto original. Historia
1/2/164 y no-op167 verificados; otras rutas históricas no ensayadas quedan NOT
VERIFIED en la política. Matriz completa prueba equivalencia historia/baseline,
huecos, checksums, maintenance, SQL atómico y rechazo antes de cambios.

## 6. Resultados ejecutados

| Validación | PASS | FAIL | SKIP | Evidencia |
|---|---:|---:|---:|---|
| PostgreSQL completo167 |1219|0|0|postgres167-certified.log|
| Integridad2C.1 (incluida arriba) |19|0|0|integrity167-certified.log|
| Depósitos existentes |24|0|0|Dentro de completo|
| Retiros existentes |30|0|0|Dentro de completo|
| Backend completo |1049|0|207|backend167-isolated.log|
| Frontend completo verify:full |1409|1|0|frontend-certified.log|
| Backend tipos/build/arquitectura |PASS|0|0|backend167-build/architecture.log|
| Frontend tipos app/spec, contrato/arquitectura |PASS|0|0|frontend-certified.log, etapas anteriores a tests|
| Frontend production build separado |PASS|0|0|frontend-build-certified.log|
| Financial E2E, P0-1..P0-4 |PASS|0|0|Runner completo; cálculos/cash/allocations/reporting/reversos|
| Chromium Cuentas |3|0|0|accounts-certified-chromium.log|
| WebKit Cuentas |1|0|0|accounts-certified-webkit.log|
| Chromium Numeraciones |3|0|0|numbering167.log|
| WebKit Numeraciones |1|0|0|numbering-webkit167.log|
| Baselines140–166→167 |27|0|0|compatibility167.log + evidencia v167|
| Upgrades164→165→166→167 / repetidos |PASS|0|0|upgrade165/166/167.log|
| Fresh/matriz/empty/restore/privilegios |PASS|0|0|JSON lista cada harness|
| Nginx/deployment contracts |PASS|0|0|nginx167/deployment-contract167-green.log|
| Compatibility unit |11|0|0|compatibility-unit167.log|
| git diff --check |PASS|0|0|Reejecutado al cierre|

SKIP207 backend: pruebas PostgreSQL condicionales ejecutadas aparte por runner
completo y revisión Dart fuera de este checkout; no sumar raíces al total1219.
FAIL frontend: `employee-form-dialog.component.spec.ts:77:71`, «Expected undefined
to contain Revisa los datos enviados.». Test/implementación Empleados sin cambios;
ya documentado en el corte anterior. verify:full aborta antes de build por ese
fallo; build production se ejecutó explícitamente aparte. No declararlo PASS.

Se conservan también RED y ensayos fallidos: pasivo164, restore166, primer fixture
de período cerrado con caja sintética no conciliada (corregido usando empresa
independiente con apertura cero y cierre canónico), primer navegador con contexto
cerrado anticipadamente (corregido solo harness), Chromium desconectado bajo builds
concurrentes (repetido aislado), worker-loop temporizado bajo carga (1 FAIL;
repetición completa sin cambios1049 PASS). No se alteraron assertions/tolerancias
para ocultarlos. Los logs intermedios no son el resultado certificado final.

## 7. Conciliación, seguridad y pruebas cubiertas

19 pruebas incluyen: manual prohibido OWNER/segundo actor, depósito controlado,
autoaprobación y aprobaciones simultáneas, reversos de ambos tipos, duplicados,
idempotencia, reserva/fondos gastados/retención, incidentes, cancelación/rechazo,
expiry concurrente y job real repetido, no ejecución tardía, falsificación con rol
runtime, evidencia/referencia requeridas, ejecuciones simultáneas, rollback de13
tablas, tenant/RBAC, cancelación de retiro no ejecutado, falta de efectivo y
original en período cerrado. Conciliación debe seguir RECONCILED, sin huérfanos.

La suite completa conserva préstamo sin cuentas y sin FK account_id, desembolsos,
cobros/allocations/abono capital/amortización/mora/intereses, cierres, recibos,
reimpresiones, reversos y reportes. No se añadieron dependencias comerciales de
accounts a Loans. No se autorizaron ni implementaron transferencias, comisiones,
intereses, pagos desde cuentas o débitos automáticos.

## 8. Riesgos, NOT RUN y dependencias

1. Persistente164/fuente167: readiness503 hasta upgrade autorizado. No iniciar
 operaciones nuevas allí ni bajar EXPECTED_SCHEMA_VERSION para ocultarlo.
2. Empleados mantiene1 FAIL; requiere tarea/autorización propia antes de gate UI
 completo verde. No se modifica este módulo en2C.1.
3. Runtime persistente sigue propietario; separación segura solo probada en
 clusters desechables. No transferir propiedad ni cambiar conexión automáticamente.
4. Contrato comercial de accounts con proveedor sigue pendiente según corte
 anterior; no se sustituyó por bandera/licencia ficticia. Operación real exige
 licencia y autorización regulatoria auténticas y vigentes. Firmas/planes de test
 solo se usaron en fixtures desechables.
5. No ensayos de operaciones reales con banco/proveedor ni producción. No restore
 real persistente. No Debian/systemd/flock nativo de despliegue en esta tarea:
 contratos/mocks locales no acreditan infraestructura productiva.
6. Evidencia física significa conteo y declaración de operadores autorizados;
 el software no demuestra por sí solo que se recibió físicamente dinero.
7. Incidentes/insuficiencia de fondos requieren regularización futura autorizada,
 no un ajuste automático para cuadrar. Reversos son completos y en sucursal original.

## 9. Despliegue futuro y recuperación (NO ejecutados)

Primero autorización específica165–167, cierre de gates pendientes, revisión del
candidato y mantenimiento. No publicar este árbol sucio como release certificado.

1. Confirmar destino y versiones; paquete de origen confiable con SHA por archivo,
 artefactos originales requeridos y firma validada si existe.
2. Preflight; detener/aislar API, workers, integraciones y demás escritores.
3. Respaldo completo con rol de lectura total; preparar roles globales necesarios
 por separado (pg_dump no los contiene), SHA y restore desechable con datos,
 estructura, RLS y privilegios comprobados. Si no es completo: detener.
4. Configurar propietario/migrador y runtime no propietario mediante procedimiento
 aprobado probado en copia; no transferencias arbitrarias de propiedad.
5. Camino recomendado Debian: `sudo deployment/scripts/update.sh --maintenance-window
 <paquete-verificado>`; conserva respaldos, compatibilidad, migrador, activación y
 health. Equivalente manual aprobado: mismos controles, migrador oficial
 `deployment/scripts/migrate.sh --maintenance-window database`, verify167,
 privilegios/RLS, activación y readiness200 antes de abrir escritores.
6. Smoke permitido con cuentas/autorizaciones legítimas; revisar jobs, auditoría,
 conciliación, CJ/EG/MOV y préstamo independiente. No usar fixtures sintéticos en
 producción. Si cualquier control falla, no reabrir operaciones.

Rollback solo de código **no seguro**:164 desconoce solicitudes y compensaciones
nuevas; esquemas/guardas/contratos deben corresponder. Ante fallo mantener
mantenimiento, conservar dump/logs/ledger y aislar efectos externos. Preferir
forward-fix revisado en nueva migración. Si no viable: restauración coherente de
DB+roles+config/código del mismo corte probado, tras evaluar pérdida de operaciones
posteriores al backup y reconciliar evidencia/efectivo externo. No marcar
migraciones manualmente, no forzar downgrade, no rollback/restauración automática.

## 10. Archivos de este alcance y evidencia

Nuevos: account-operation{.rules,.service,-worker.service}.ts,
postgres-customer-accounts-integrity.test.ts, account-operation.test.ts;
frontend account-operations.component.{ts,html,scss}, account-operation.spec.ts;
SQL/preflight/verify165,166,167; sidecars/baselines165–167, metadata de verify
inmutable, harnesses upgrade164-165/165-166/166-167; contrato2C.1 e informe/JSON y
política/evidencia de compatibilidad167.

Extendidos: backend accounts.routes/controller, account-deposit.service,
account-deposit-reconciliation, account-ledger.service, cash-account-deposit/
withdrawal.service, cash.repository, cash-denomination.repository, permissions,
database-guard-catalog, server, environment/.env.example; frontend AccountsApi,
models, accounts/account-detail page, tests de spies, ui-language; fixture E2E
accounts y recorrido navegador; runtime-privileges, postgres-complete,
upgrade-numbering-current, deployment-contract; manifiesto/fingerprints/política
baseline; PROJECT_STATE/ARCHITECTURE/DECISIONS/INVARIANTS/TESTING e inventario de
Financial Core. Se preservó trabajo de entrada en los archivos compartidos.

Evidencia privada local: `/tmp/algocredito-phase2c1-20261019/` (directorio0700),
con logs RED/GREEN, `historical-sql-sha256.json`, `readiness167.json` y
`evidence-sha256.json`. Los logs temporales no son almacenamiento permanente;
archivarlos de forma restringida antes de limpiar temporales. Informe y JSON
versionables contienen resultados y huellas, sin credenciales ni datos reales.

**Veredicto:** funcionalidades2C.1 implementadas y regresiones financieras locales
recertificadas. **NO-GO de activación persistente y producción** por las
condiciones explícitas anteriores. No se solicita ni ejecuta despliegue.

# Worker171: investigación de SQLSTATE25P02 —2026-11-02

## Corrección autorizada —2026-11-02 (estado vigente)

El propietario autorizó específicamente los cambios transaccionales171/172.
La investigación que sigue queda como evidencia histórica anterior a la corrección.

- `account-autodebit-runner.service.ts`: SAVEPOINT de locks después de reclamar
  ejecución/mandato; ROLLBACK TO/RELEASE antes de registrar el fallo. El SAVEPOINT
  monetario permanece intacto. Los errores de conexión se propagan; el primer
  SQLSTATE se registra antes de la recuperación, sin parámetros SQL privados.
- `account-autodebit-alerts.service.ts`: candidatos reclamados con KEY SHARE/
  SKIP LOCKED; referencias tomadas explícitamente en orden mandato→préstamo→cuenta.
  Las tres altas (definitivo/agotamiento, técnico repetido y atraso) solo insertan
  candidatos bloqueados de forma segura. Un candidato ocupado espera otro barrido.
  Las transiciones existentes mantienen sus guardas y no cambian identidades/FK.
- No hay cambios de fórmulas, importes, fechas financieras, autorización, RLS,
  elegibilidad, idempotencia, conciliación ni SQL persistido.185/004 inmutables.

**Política de reintentos explícita:**55P03/40P01 usan TECHNICAL_ERROR como los demás
fallos técnicos canónicos. Cada fallo persistido consume un intento; programa
retry_interval_minutes y al alcanzar max_attempts termina FAILED. No se agregan
reintentos inmediatos o ilimitados. Antes el defecto impedía persistir esta misma
política. Se prueba attempts1→2→3, espera efectiva, FAILED al tercero, sin cobro
posterior automático; la recuperación de un fallo transitorio cobra en el segundo
intento, con una única operación económica. Una caída que revierte la transacción
completa no puede dejar intento durable; la ejecución planificada sigue pendiente.

**Evidencia:** `red-authorized.log` reproduce ambas cadenas originales antes del
cambio. `fix-certified-recovery.log`:9/9,0 FAIL/0 SKIP;55P03/40P01 conservados, cero25P02,
registro de intento y recuperación, tres scanners omiten ejecución ocupada,
backend terminado, pérdida de confirmación y SIGKILL antes/después de COMMIT con
3 procesos nuevos. REC/MOV, snapshots, auditoría, saldo y conciliación verificados.
El arnés cambió las expectativas de reproducción del defecto por el contrato
reparado; mantiene las comprobaciones económicas e incorpora el deadlock externo
y el límite de intentos. El test171 original conserva todas sus aserciones.
Backend test:build1145 PASS/225 PG SKIP (ejecutados aparte), build PASS.

**GO técnico local de la corrección171/172.** PostgreSQL completo **1451/1451
PASS,0 FAIL/0 SKIP**, incluyendo P0 y Financial E2E (`fix-postgres-full.log`).
Regresión final **9/9 PASS** (`fix-final.log`), con auditoría durable de cada fallo
recuperado, además de auditoría única de cobro. Arquitectura5/5 y build PASS.
El incidente reproducido queda corregido y recertificado dentro de estos contratos;
no es GO productivo ni garantía frente a cualquier contención futura. Hashes iniciales: solo los dos servicios anteriores
cambiaron entre1695 archivos previos; todas las migraciones/baselines y tests
existentes conservan sus huellas. No se accedió a bases persistentes ni producción;
sin .env, roles persistentes, versión, Billing/AlgoBack, commit/push/tag/deploy.

Riesgos residuales: un bloqueo externo prolongado puede agotar los reintentos
configurados; eso es el contrato existente y exige atención operativa. SKIP LOCKED
posterga alertas ocupadas; no garantiza latencia bajo contención permanente. La
selección recorre ejecuciones abiertas/fallidas y agrega locks de lectura/consultas
por candidato; grandes volúmenes requieren observar duración de barrido. No se
promete ejecución eventual con locks permanentes o base indisponible.


**CAUSA REPRODUCIDA; INCIDENTE NO CORREGIDO. NO-GO para cerrar la fiabilidad del
worker171.** Investigación exclusivamente local, con PostgreSQL17 desechable y
servicios reales. No se modificaron Financial Core, sus tests existentes, schemas,
roles persistentes, .env, Billing, versiones ni bases persistentes. Principal185 y
Admin004 permanecen intactos. No hubo producción, commit, push, tag ni deploy.

## Hallazgo y grado de certeza

25P02 es el error secundario: PostgreSQL ya abortó la transacción. En
`account-autodebit-runner.service.ts`, `processNext` reclama la ejecución con
`FOR UPDATE SKIP LOCKED`, lee el mandato con `FOR SHARE` y llama a `lockForPayment`.
Su `catch` temprano llama a `recordAttempt` sin SAVEPOINT ni rollback previo. Si
el fallo es SQL, el INSERT del intento falla con25P02 y sustituye el error inicial.
El SAVEPOINT que sí existe empieza después de esos locks: protege el cobro, pero
no esta ruta. Una excepción de negocio sin error SQL no aborta la transacción;
por eso no todo fallo de `lockForPayment` produce25P02.

Dos primeros errores comprobados, con el mismo PID/transacción antes de25P02:

1. **55P03**, timeout real de5s al ejecutar
   `SELECT id FROM loans WHERE tenant_id=$1 AND id=$2 FOR UPDATE`.
2. **40P01**, deadlock real al ejecutar
   `SELECT id FROM customer_accounts WHERE tenant_id=$1 AND id=$2 FOR UPDATE`.
   Después, `INSERT INTO customer_account_autodebit_attempts` falla con25P02.

El deadlock tiene esta inversión de locks:

```text
worker:  ejecución FOR UPDATE ──espera──► cuenta FOR UPDATE
scanner: cuenta FK KEY SHARE  ──espera──► ejecución FK KEY SHARE
```

El scanner ejecuta el INSERT real de `OVERDUE_UNPROCESSED` del servicio de alertas172.
Las claves foráneas toman locks implícitos: leer los candidatos sin bloquearlos
previamente permite construir el ciclo con el worker. El orden concreto está
comprobado en el grafo PostgreSQL, no deducido del orden de las FK en el archivo.
El scanner también puede esperar un préstamo por su FK, como muestran los logs.

**No es exclusivamente un defecto del arnés:** las once ejecuciones de la suite
original, sin modificar sus aserciones ni consultas, pasaron21/21; en las pasadas4
y9 PostgreSQL detectó este mismo ciclo y abortó al scanner. Su wrapper registra el
error y retorna `null`, por lo que el test puede pasar pese al deadlock. El scanner
es llamado tanto por los workers que terminan su pasada como por el monitor
operativo independiente (cada15min); el worker de cobros corre cada5min. Varias
instancias pueden coincidir también fuera de las pruebas.

Los logs históricos `artifacts/member-compliance/member-pg-full2.log` y
`artifacts/client-lifecycle/client-lifecycle-postgres.log` conservan25P02 en el
caso12–13 y el stack de `recordAttempt`, pero no el primer error SQL del servidor
ya eliminado. **No se atribuye retrospectivamente cada fallo histórico a40P01.**
El defecto de manejo transaccional y los dos disparadores anteriores sí quedaron
reproducidos sobre el código vigente; explican de forma sustentada la intermitencia.

## Auditoría transaccional e idempotencia

- Planificación y ejecución son transacciones separadas. La obligación planificada
  queda persistida aunque falle la transacción que intenta cobrarla.
- Cada ejecución usa un cliente exclusivo prestado por el pool. `withTenant`
  ejecuta BEGIN/contexto/trabajo/COMMIT y, ante excepción, ROLLBACK antes de devolver
  el cliente. No se encontró una conexión compartida entre workers como causa.
- Con55P03→25P02 se comprobó la reutilización del **mismo PID** mediante `SELECT1`
  después del rollback. No quedó una transacción abortada prestada a otro trabajo.
- El préstamo de conexión escucha errores y descarta conexiones rotas. Se probó
  `pg_terminate_backend` durante una transacción con escrituras económicas; el
  rollback cliente falla por conexión ya rota, pero PostgreSQL revierte todo y el
  trabajo posterior usa una conexión sana.
- Cobro, allocations, movimiento de cuenta, contabilidad, REC/MOV, intento y
  actualización de ejecución comparten transacción. El SAVEPOINT interior cubre
  la ejecución monetaria y sus constraints diferidos.
- Se conservan UNIQUE por tenant/mandato/fecha de obligación, tenant/ejecución/
  número de intento y tenant/ejecución del pago de cuenta; la clave del cobro se
  deriva de ejecución/intento. No se añadieron claves, secuencias ni motores.
- **Defecto operativo confirmado:** al abortar antes del SAVEPOINT, la ejecución
  queda SCHEDULED, con attempts=0, referencias nulas y fecha pendiente original.
  No se registra el resultado fallido ni avanza el contador/reintento de15min.
  La pasada con tenant explícito lanza; el worker global registra y deja esa
  empresa para otra pasada. Contención repetida puede retrasar el lote y no
  consumir el máximo de intentos previsto. No se interpreta esto como cobro
  desaparecido ni como recuperación garantizada en toda carga posible.

El `Promise.all` del test histórico termina al primer rechazo aunque los otros
workers sigan vivos. Esto puede perjudicar el aislamiento temporal respecto de
subtests posteriores; es una observación adicional del arnés, no la explicación
necesaria del deadlock. El diagnóstico espera `allSettled` antes de inspeccionar
resultados/restaurar hooks. No se editó el test protegido ni se relajaron asserts.

## Reproducción y resultados

Runner reproducible fuera de la batería normal de release:

```bash
# Requiere Node24, PostgreSQL17 y dependencias backend ya disponibles en PATH.
INVESTIGATION_RUN=7 bash deployment/diagnostics/autodebit-25p02.sh

# Suite original íntegra, sin modificar deadlock_timeout ni sus aserciones:
INVESTIGATION_SUITE=canonical INVESTIGATION_RUN=12 \
  bash deployment/diagnostics/autodebit-25p02.sh
```

Cada llamada crea un cluster nuevo en `/tmp`, escucha solo en127.0.0.1, restaura el
baseline certificado185 y aplica los privilegios oficiales al rol runtime de
fixture. No lee .env ni utiliza un DATABASE_URL heredado: construye sus URLs de
ese cluster. Los fixtures y servicios corren con rol NOSUPERUSER/NOBYPASSRLS, bajo
las políticas FORCE RLS existentes; no es una recertificación de toda la matriz
runtime. Al salir conserva el log y elimina cluster y archivo temporal.

El modo controlado reutiliza **literalmente** los constructores de fixture del
test171 (comprueba que su frontera sigue existiendo), sin editar ese archivo.
Las barreras solo ordenan consultas que sí se ejecutan; no sustituyen decisiones,
resultados financieros, locks ni constraints. Para escoger determinísticamente al
worker como víctima del ciclo, solo en el cluster desechable se permite configurar
`deadlock_timeout`: worker50ms/scanner4s. El timeout de locks conserva5s. El ciclo
también apareció sin estas barreras/configuración en la suite original.

Resultado final: **7/7 PASS,0 FAIL,0 SKIP** (grupo y seis escenarios). Un ensayo
anterior con los seis escenarios también dio7/7; cuatro ensayos previos con los
primeros cuatro dieron5/5. Un PASS diagnóstico significa **defecto reproducido y
conservación comprobada**, nunca defecto arreglado.

| Escenario final | Resultado comprobado |
| --- | --- |
| Préstamo bloqueado y3 workers |55P03→25P02; cero escrituras monetarias parciales; conexión reutilizable; recuperación única |
| Scanner real contra worker |40P01→25P02; grafo de FK; obligación conservada y cobrada una vez al reanudar |
| Terminar backend antes de COMMIT |Escrituras económicas ya realizadas pero invisibles fuera de la transacción; rollback completo y recuperación |
| Pérdida simulada de respuesta después de COMMIT |SUCCEEDED ya durable; reiniciar no cobra otra vez |
| SIGKILL real del proceso antes de COMMIT |Conexión desaparece; rollback;3 procesos Node nuevos cobran una vez |
| SIGKILL real después de COMMIT y antes del resumen |3 procesos nuevos no vuelven a cobrar |

En cada escenario final, recuperación y pasadas repetidas verifican:

- Una obligación para la fecha original, un intento SUCCEEDED y un pago automático.
- Un allocation, un movimiento de préstamo, un evento contable, un MOV y una
  auditoría de ejecución; Caja no recibe otro movimiento por este pago desde cuenta.
- De20.000DOP se descuentan6.000DOP una sola vez: saldo14.000DOP.
- IDs/importes y números de REC/MOV coinciden entre ejecución y pago; snapshot del
  REC contiene MOV/referencia de mandato correctos; comprobante conserva origen
  AUTO_DEBIT y autorización STANDING_MANDATE. Conciliación RECONCILED y cero pagos
  de préstamo sin enlace.
- En rollback, no hay intento ni pago/REC parcial y el saldo continúa20.000DOP.
- La obligación **ya planificada** sigue recuperable incluso con `asOf` cuatro
  días después, fuera del horizonte de planificación de3días. El reloj financiero
  sigue siendo real; esto no simula cuatro días de devengos o intereses.

No se demostraron duplicación, pérdida de esas obligaciones planificadas,
recibos inconsistentes ni commits parciales. Esto **no prueba riesgo cero**:
retrasos reiterados pueden impedir ejecución oportuna, afectar el importe exigible
según las reglas normales y reducir la trazabilidad de fallos. No se evaluaron
operaciones reales ni todo calendario futuro; no se accedió a producción.
Saltos eventuales de secuencias PostgreSQL no equivalen a dinero perdido y no
justifican renumeración, reuso o reinicio de series.

## Evidencia conservada

Directorio ignorado por Git: `artifacts/autodebit-25p02/`.

- `original-1…10-tests.log`, `canonical-11-tests.log`:11×21/21 originales.
- `original-4-postgres.log:288`, `original-9-postgres.log:288`:40P01 natural,
  víctima scanner, con detalle del ciclo.
- `controlled-6-tests.log` y `controlled-6-postgres.log`: ejecución final7/7,
  primeros errores, PIDs, transacciones y SIGKILL.
- `controlled-6-evidence.json`: snapshots de ejecuciones, saldos, conteos,
  grafo, errores y reinicios de procesos.
- `test-summary.json`, `source-integrity.json`, `initial-source-hashes.json`:
  resumen e integridad de1695 archivos previos en backend/src, backend/test,
  database y database/admin del proyecto hermano; **cero cambios**.

No se repitieron frontend/Admin, P0 ni Financial E2E globales: no cambió el código
runtime. La ejecución nueva es focal e investigativa; no sustituye su futura
recertificación después de una corrección autorizada.

## Propuesta concreta — NO APLICADA

1. **Restaurar transacción antes de registrar un fallo de locks.** Crear un
   SAVEPOINT después de reclamar ejecución/mandato y antes de `lockForPayment`;
   ante55P03/40P01, ROLLBACK TO/RELEASE y registrar el resultado transitorio con el
   mecanismo canónico, ya en transacción válida. Conservar la ejecución reclamada,
   límites de intentos, política de espera y auditoría; conexiones perdidas deben
   propagarse al rollback exterior, no intentar escribirse en ellas. Mantener el
   SAVEPOINT monetario actual y revalidaciones. Validar explícitamente qué locks
   permanecen y que fallos de negocio conservan su contrato.
2. **Eliminar inversión en el scanner172.** Reclamar candidatos de ejecución
   antes del INSERT con locks compatibles/`SKIP LOCKED`; tomar referencias de
   mandato/préstamo/cuenta en orden compatible con los cobros y omitir candidatos
   ocupados para otra pasada. Revisar las tres rutas de INSERT y las transiciones,
   incluyendo convivencia con pagos manuales: una CTE de ejecución aislada no
   garantiza eliminar ciclos de FK préstamo/cuenta. Conservar FK, guardas,
   deduplicación, RLS y auditoría; no serializar globalmente tenants ni quitar locks.
3. **Conservar el primer SQLSTATE** en un registro estructurado acotado, sin
   parámetros privados, junto con contexto worker/tenant/ejecución. Evitar que
   recordAttempt o un rollback fallido sustituyan el primer error.
4. **Pruebas protegidas:** reproducir RED de ambas cadenas antes de corregir;
   tras la autorización, exigir resultado durable de fallo/reintento, ausencia
   del ciclo, reinicios antes/después de COMMIT, varios procesos, períodos y
   conciliación. Ajustar `Promise.all` a espera completa conservando todas sus
   aserciones. Recertificar PostgreSQL completo y P0-1/2/3/4/Financial E2E afectados.

**Riesgo y alcance de la futura corrección:** transacciones, orden de locks y
registro de reintentos del worker y scanner; puede cambiar cuándo un fallo
consume un intento. Requiere autorización financiera específica para este defecto,
no cambios de fórmulas/importes/acreedores/saldos. La propuesta es de backend; no
se identifica necesidad de migración. Si la implementación probara indispensable
cambiar un contrato SQL persistido, usar exclusivamente el siguiente upgrade
libre, preservando185/004 y todas las versiones anteriores.

**Decisión:** GO para el diagnóstico y su reproducibilidad. **NO-GO para declarar
resuelto el incidente o recertificada la fiabilidad del worker171.** No se aplicó
la corrección al Financial Core porque el alcance vigente autoriza investigar y
proponer, no modificarlo. No se requiere tocar datos financieros para reproducir
ni corregir posteriormente el defecto.

# Rendimiento de PostgreSQL

Cómo está diseñada la base para responder rápido con volumen, qué se midió,
qué se cambió y cómo se investiga cuando algo se degrada. Complementa a
`RENDIMIENTO_Y_RESPALDOS.md` (mediciones de las rondas 069 y 080) y a
`../../algocredito-database/DISENO_MULTITENANT.md` (seguridad por fila).

Estado analizado: PostgreSQL 17, esquema **136**, 165 tablas, 152 con RLS
forzada, 194 políticas, 142 disparadores, 156 funciones (6 `SECURITY DEFINER`,
todas con `search_path` fijado).

## 1. Arquitectura de rendimiento

- **Una consulta por pantalla, con su alcance en el `WHERE`.** El planificador
  solo puede usar un índice si ve la constante. Los alcances escondidos en un
  `WITH scope AS (SELECT $1 …)` se materializan y ciegan al planificador
  (medido en la ronda 080: 517 ms → 6 ms al sacarlos).
- **Lo caro solo para la página.** Las pantallas que ordenan y paginan
  (cartera en mora, listados) calculan primero lo barato para todos los
  candidatos —fecha de la cuota más antigua, saldo— y lo caro —reparto por
  componente desde `payment_allocations`— únicamente para las 25 filas que se
  devuelven.
- **Índices parciales para lo vivo.** Las cuotas sin saldar, los desembolsos
  confirmados, las asignaciones con mora: lo que se consulta a diario es una
  minoría de la tabla en una cartera madura, y un índice parcial no crece con
  lo cerrado.
- **La mora no se almacena.** Se deriva por cuota desde la fecha operativa
  (`late-fee.ts`); el análisis de cartera replica la fórmula en SQL y una
  prueba obliga a que coincidan al centavo. Nada que mantener por la noche,
  nada que pueda quedar viejo.
- **RLS evaluada una vez por consulta.** Ver §4.
- **Transacciones cortas con orden fijo de cerrojos.** Ver §6.
- **Sin caché de cifras financieras.** Los totales del panel y de cobranza se
  calculan en cada petición; un contador de mora desactualizado es peor que
  uno lento. Lo que sí se materializa son los cortes diarios de antigüedad
  (`portfolio_aging_snapshot_*`), que son históricos por definición.

## 2. Cómo se midió

```bash
# Empresa grande + varias pequeñas (cada ejecución crea una empresa nueva).
cd outputs/algocredito-database
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v client_count=20000 -v loan_count=30000 -f algocredito_perf_seed.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v client_count=300 -v loan_count=400 -f algocredito_perf_seed.sql

# Pantallas reales, en serie (p50/p95/p99) y bajo carga concurrente.
cd ../algocredito-backend
APP_BENCH_TENANT=<uuid> APP_BENCH_OUT=/tmp/bench.json npm run bench:perf

# Planes reales (EXPLAIN ANALYZE con los parámetros de la aplicación) de una pantalla.
APP_BENCH_TENANT=<uuid> APP_BENCH_SCENARIO='cobranza: cartera en mora' npm run bench:explain
```

`tools/perf-bench.ts` ejecuta los manejadores de los módulos, no copias del
SQL. `tools/perf-explain.ts` intercepta cada consulta de lectura y la explica
con sus parámetros reales: es la única forma de ver el plan que corre en
producción, porque la misma consulta con constantes escritas a mano se
planifica distinto.

Volumen medido: **20 000 clientes, 30 000 préstamos, 360 000 cuotas
(147 000 vencidas: cartera deliberadamente pesimista), 168 000 pagos con su
distribución y recibo, 504 000 filas de auditoría**, más cuatro empresas
pequeñas en la misma base. `pg_stat_statements` y `auto_explain` activos
durante toda la sesión de medición.

### Resultados (p50 en serie, misma máquina, misma base)

| Pantalla | Antes | Después | Qué cambió |
| --- | ---: | ---: | --- |
| Banco de mora (`/collections/late-fees`) | 14 647 ms | 2 029 ms | dos consultas por préstamo → una lectura por lotes (`annotatedInstallmentsByLoan`) |
| Cartera en mora, página 1 | 1 125 ms | 213 ms | dos fases: ordenar con lo barato, repartir componentes solo para la página; sin ordenación en disco (42 MB → 0) |
| Ficha 360° del préstamo | 129 ms | 5 ms | el capital pendiente agregaba las 168 000 asignaciones de la empresa; ahora solo las del préstamo |
| Panel (dashboard) | 490 ms | 178 ms | saldo por préstamo sin subconsulta lateral por pago; índice parcial de mora cobrada |
| Resumen diario de cobranza | 288 ms | 189 ms | parte de las cuotas pendientes (índice parcial), no de préstamo en préstamo |
| Contadores de trabajo | 60 ms | 36 ms | RLS una vez por consulta |
| Búsqueda de clientes | 52 ms | 26 ms | RLS una vez por consulta |
| Listado de préstamos, página 40 | 36 ms | 25 ms | RLS una vez por consulta |
| Análisis de antigüedad (resumen y detalle) | **> 10 min** (cancelado por `statement_timeout` a 15 s) | 1 540 ms | subconsulta correlacionada por cuota vencida sobre el CTE entero (cuadrática) → ventana por préstamo; condonaciones e historial solo para cuotas vencidas o parciales |
| Reportes: resumen | ≈ 500 ms | ≈ 850 ms | el capital pendiente sale ahora de las asignaciones (corrección de la cascada, no de rendimiento); agregación de toda la cartera, ver §9 |
| Búsqueda global | 256 ms | 259 ms | sin cambio: `ILIKE '%…%'` sobre seis columnas, ver §9 |

Recorrido completo de `payments` (168 000 filas) con el rol de la aplicación,
antes y después de la 135: **83 ms → 13 ms** con alcance «todas las
sucursales», **171 ms → 12 ms** con sucursales concretas; sin RLS, 13 ms.

Fase concurrente (8 clientes, todas las pantallas en rotación): 2,7 → 9,3
peticiones/s; p50 140 → 86 ms; p95 23 966 → 5 308 ms (el p95 lo fijan el banco
de mora y el análisis de antigüedad, las dos pantallas que recorren la
cartera entera). Archivos temporales durante la fase: 158 → 0. Interbloqueos:
0 en ambas.

Los JSON de ambas ejecuciones quedan en `outputs/algocredito-database/perf/`.

## 3. Índices

### Añadidos en la 135 (cada uno con su consulta)

| Índice | Consulta que lo usa |
| --- | --- |
| `idx_payment_allocations_late_fee_135 (tenant_id, payment_id) INCLUDE (late_fee_amount) WHERE late_fee_amount > 0` | saldo del préstamo = pagado − mora cobrada (`loan-balance.sql.ts`): ficha, listados, panel, reportes, cartera activa |
| `idx_payments_tenant_date_id_135 (tenant_id, payment_date DESC, id DESC)` | listado de pagos `ORDER BY payment_date DESC, id DESC`; sustituye a `idx_payments_date`, su prefijo |
| `idx_payment_promises_tenant_loan_135 (tenant_id, loan_id, promised_date DESC)` | historial de cobranza por préstamo, resumen del oficial, borrado de clientes |

### Retirados en la 135 (duplicados exactos o cubiertos)

`idx_payment_allocations_tenant_payment_069` (⊂ `payment_allocations_goal_payment_idx`),
`idx_payment_receipts_tenant_payment_069` (= clave única),
`idx_loan_disbursements_confirmed_069` (⊂ `loan_disbursements_confirmed_loan_key`),
`notifications_recipient_feed_idx` (= `notifications_recipient_recent_075`),
`idx_roles_tenant_name`, `idx_client_identity_documents_history`,
`accounting_entry_one_per_event_120` (= `accounting_entry_one_event_131`),
`idx_payments_date` (prefijo del nuevo). Un índice duplicado no acelera
ninguna lectura y cobra en cada escritura.

### Los que sostienen las pantallas

- `idx_installments_pending_amounts_086 (tenant_id, due_date, loan_id) INCLUDE (total_amount, paid_amount) WHERE is_active AND status <> 'PAID'`:
  cartera vencida, bandeja, resumen diario, contadores. Recorrido solo-índice.
- `installments_active_number_key (tenant_id, loan_id, installment_number) WHERE is_active`: cuotas de un préstamo.
- `idx_loans_tenant_created_080 (tenant_id, created_at DESC, id DESC)`: listado paginado.
- `payments_goal_period_idx`, `payments_cash_daily_048`: cobros por período, caja diaria.
- `idx_payment_allocations_installment_execution (tenant_id, installment_id, created_at, id)`: reparto por cuota, historial de pagos de la mora.

Claves foráneas sin índice propio: hay muchas hacia `memberships`, `users`,
`branches` (`created_by`, `approved_by`, `recorded_by`…). Solo importan cuando
se borra o cambia la fila padre, y esos padres no se borran en ningún flujo
del producto (se desactivan). Se dejan sin índice a propósito: cada uno
costaría en cada cobro sin acelerar nada. Si algún día se implementa borrado
de miembros, indexar antes.

Estadísticas extendidas (`CREATE STATISTICS`) se evaluaron sobre
`installments (tenant_id, status, is_active, total_amount > paid_amount)` y
`loans (tenant_id, status, servicing_branch_id)`: no mejoraron ninguna
estimación (las desviaciones vienen de `due_date < fecha` y de parámetros,
que las estadísticas multicolumna no cubren) y no se crearon.

## 4. Seguridad por fila

Las políticas se escriben con la sesión leída **una vez por consulta**:

```sql
-- empresa
USING (tenant_id = (SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid))
-- sucursal (restrictiva)
USING (
  (SELECT COALESCE(NULLIF(current_setting('app.branch_scope_enabled', true), ''), 'false') <> 'true')
  OR (SELECT COALESCE(NULLIF(current_setting('app.branch_all', true), ''), 'false') = 'true')
  OR branch_id = ANY(((SELECT COALESCE(string_to_array(NULLIF(current_setting('app.branch_ids', true), ''), ',')::uuid[], '{}'::uuid[])))::uuid[])
)
```

Cada `(SELECT …)` se convierte en un InitPlan que PostgreSQL evalúa una vez y
compara con cada fila como un parámetro. Escrita como expresión directa,
`current_setting` se llamaba tres o cuatro veces por fila y
`string_to_array(...)::uuid[]` se recalculaba en cada una: 6–12× más lento en
recorridos completos. La función `branch_scope_allows_043` sigue existiendo
pero ninguna política la llama: una función SQL con subconsultas no se
integra en el plan (medido: 730 ms en la misma prueba).

Lo que no cambió: qué ve cada empresa y cada sucursal, `FORCE ROW LEVEL
SECURITY` en las 152 tablas, nombres, tipo y comando de cada política. La
verificación 135 falla si alguna política vuelve a leer la sesión por fila o
si aparece una tabla con `tenant_id` sin política. La prueba
`postgres-rls-isolation-matrix.test.ts` intenta leer, cambiar, borrar e
insertar filas de otra empresa por tabla, join, subconsulta, función SQL y
servicio, y comprueba que el plan muestra InitPlan y no la función.

**Toda tabla nueva** escribe sus políticas con esta forma.

## 5. Configuración recomendada

### Sesión de la aplicación (viaja con el código, `.env`)

| Variable | Valor | Por qué |
| --- | --- | --- |
| `DB_POOL_MAX` | 20 | un proceso Node; 20 conexiones cubren la concurrencia de una sucursal con margen |
| `DB_STATEMENT_TIMEOUT_MS` | 15000 | ninguna pantalla debe tardar 15 s; una que lo haga es un plan que investigar (§7) |
| `DB_LOCK_TIMEOUT_MS` | 5000 | esperar más de 5 s por un préstamo o una caja es contención real; se responde 409 `DATABASE_CONTENTION` y se reintenta |
| `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS` | 30000 | una transacción abandonada suelta sus cerrojos y deja de frenar VACUUM |
| `DB_WORK_MEM_MB` | 16 | por operación de ordenación/hash; con los 4 MB del servidor la cartera vencida ordenaba 42 MB en disco por página |
| `application_name` | `APP_SLUG` | identifica las sesiones en `pg_stat_activity` |

`work_mem` es por operación, no por conexión: 16 MB × 20 conexiones × (2–3
operaciones) ≈ 1 GB en el peor caso simultáneo, que solo se alcanza si las 20
conexiones ordenan a la vez.

### Servidor (Ansible, modo local; derivado de la máquina, no escrito a mano)

| Parámetro | Fórmula | 4 GB / 2 vCPU | 16 GB / 4 vCPU |
| --- | --- | --- | --- |
| `shared_buffers` | 25 % RAM, [256 MB, 8 GB] | 1 GB | 4 GB |
| `effective_cache_size` | 50 % RAM | 2 GB | 8 GB |
| `maintenance_work_mem` | 5 % RAM, [64 MB, 1 GB] | 204 MB | 819 MB |
| `autovacuum_max_workers` | vCPU / 2, [2, 6] | 2 | 2 |
| `max_wal_size` / `min_wal_size` | 2 GB / 512 MB | | |
| `checkpoint_completion_target` | 0.9 | | |
| `random_page_cost` | 1.1 (SSD); `app_postgres_random_page_cost: 4` en discos giratorios | | |
| `effective_io_concurrency` | 200 (SSD) | | |
| `default_statistics_target` | 200 | | |
| `shared_preload_libraries` | `pg_stat_statements` | | |
| `log_min_duration_statement` | 2000 ms | | |
| `log_lock_waits`, `log_temp_files` (10 MB), `track_io_timing` | on | | |
| `idle_in_transaction_session_timeout` | 5 min (red de seguridad para sesiones que no son de la aplicación) | | |
| `max_connections` | 100 (por defecto): 20 de la aplicación + respaldo + migraciones + operador; sobra | | |

Con base remota (`app_database_mode: remote`) el servidor no lo administra
Ansible: aplicar la misma tabla a mano y comprobar con `ops/health.sql`.

### PgBouncer

No hace falta hoy: un proceso Node con pool de 20 no agota las 100 conexiones
ni el coste de un backend por conexión. Evaluarlo cuando (a) haya más de un
proceso Node (`DB_POOL_MAX × procesos > 60`), (b) `ops/health.sql` muestre
conexiones cerca de `max_connections`, o (c) la base sea remota con latencia
> 2 ms y el coste de conexión pese. Modo `transaction`, recordando que
`set_config(..., true)` es local a la transacción (compatible) y que las
sesiones no pueden depender de `SET` de sesión (por eso `work_mem` se fija en
cada conexión nueva del pool, no como `SET` único).

## 6. Cerrojos y contención

Orden de adquisición en todos los flujos que tocan un préstamo:

```
loans (FOR UPDATE) → installments (FOR UPDATE) → cash_sessions (FOR UPDATE OF session) → INSERT payments/allocations → UPDATE cash_sessions.last_activity_at
```

- Cobro: préstamo → cuotas → jornada de caja.
- Anulación: pago + préstamo en una sentencia → cuotas. Nadie más bloquea un
  pago antes que el préstamo, así que no hay ciclo con el cobro.
- Condonación: préstamo. Abono a capital: mismo camino que el cobro.
- Cierre de caja: jornada → cierres; lee pagos sin bloquearlos. Un cobro que
  llega durante el cierre espera la jornada y, al soltarse, la encuentra
  cerrada y falla con `CASH_SESSION_CLOSED`.
- Previsualización y cuota exigible: sin cerrojos (solo lectura).
- Análisis de antigüedad y metas: solo lectura; los cortes diarios usan
  `pg_advisory_xact_lock` por empresa para no sembrar tramos dos veces. La
  lectura comprueba primero si los tramos existen y solo bloquea la primera
  vez: dieciséis lecturas concurrentes ya no se ponen en fila.
- Período contable (136): cada asiento toma la fila del período `FOR SHARE`;
  el cierre la toma `FOR UPDATE`. Asientos entre sí no se esperan; el cierre
  espera a los asientos en vuelo y ningún asiento entra en un período que se
  está cerrando. El primer hecho contable de un mes nuevo crea el período y,
  hasta su COMMIT, los demás asientos de ese mes esperan una vez.

Dos cobros simultáneos sobre el mismo préstamo se serializan en el préstamo
(el segundo ve el saldo ya actualizado). Cobros de préstamos distintos en la
misma jornada de caja se serializan en la jornada: es lo esperado, una
jornada tiene un cajero. Cobros de empresas distintas no se esperan.

No se hace nada externo dentro de una transacción: el aprovisionamiento en
AlgoBack, el correo y el escaneo antimalware ocurren fuera. Ninguna
transacción de la aplicación supera unas decenas de sentencias.

Pruebas: `postgres-payment-concurrency.test.ts` (dos cobros, cobro + anulación,
misma clave de idempotencia), `postgres-rls-isolation-matrix.test.ts` (cobro
+ cobro + anulación + condonación + previsualización + cobro de otra empresa,
a la vez, tres rondas: sin 40P01 ni 55P03, cuotas cuadradas),
`postgres-aging-buckets-race.test.ts`.

## 7. Diagnóstico

Todos los scripts están en `outputs/algocredito-database/ops/` y se ejecutan
con el rol de la aplicación (`psql "$DATABASE_URL" -f ops/<script>.sql`):

| Script | Responde |
| --- | --- |
| `blocking.sql` | ¿quién bloquea a quién? PID bloqueado y bloqueador, cuánto espera, edad de la transacción, ambas consultas, tipo de cerrojo y relación; transacciones ociosas abiertas |
| `slow-queries.sql` | consultas por tiempo total, tiempo medio, bloques leídos y archivos temporales, con llamadas, filas, WAL y `queryid` (requiere `pg_stat_statements`) |
| `index-usage.sql` | índices por tamaño y uso, sin lecturas, candidatos a duplicado, recorridos secuenciales por tabla |
| `bloat-and-vacuum.sql` | tuplas muertas, proporción HOT, último vacuum/analyze, hinchazón estimada, edad de transacción, autovacuum en curso |
| `health.sql` | tamaño, conexiones por aplicación y estado, cache hit, temporales, interbloqueos, checkpoints y WAL, tablas más grandes |

Percentiles por pantalla: `npm run bench:perf` contra la base de producción
en una ventana tranquila (solo lee), o el JSON del último despliegue en
`perf/`. p95/p99 en vivo: `pg_stat_statements` da media y desviación por
consulta; los percentiles por petición HTTP salen de los registros del
proceso (`log_min_duration_statement` en el servidor marca las que pasan de
2 s).

### Procedimiento cuando algo se degrada

1. `ops/health.sql`: ¿cache hit bajo, temporales creciendo, conexiones al
   tope, checkpoints por volumen? Cada uno apunta a una causa distinta
   (memoria, `work_mem`, pool, `max_wal_size`).
2. `ops/blocking.sql`: si hay esperas, el bloqueador es la pista; una
   transacción `idle in transaction` vieja es un cliente colgado.
3. `ops/slow-queries.sql`: la consulta que más tiempo total consume y la de
   mayor media. Con su `queryid`, el texto completo.
4. `npm run bench:explain` con la pantalla afectada contra una empresa con
   volumen: el plan real. Buscar `Seq Scan` en tablas grandes, `Sort Method:
   external`, `loops=` de miles en un lateral, estimaciones (`rows=`) muy
   lejos de lo real.
5. `ops/bloat-and-vacuum.sql`: si una tabla caliente tiene muchas tuplas
   muertas y su último autovacuum es viejo, el planificador y los recorridos
   solo-índice sufren; un `VACUUM (ANALYZE) tabla` manual confirma la causa.
6. `ops/index-usage.sql`: `seq_scan` creciendo en una tabla grande es un
   índice que falta para un filtro nuevo.

## 8. Mantenimiento

- `installments`: `autovacuum_vacuum_scale_factor 0.05`, `analyze 0.02`. Cada
  cobro actualiza `paid_amount` y `status`, ambos indexados, así que la
  actualización no es HOT (medido: 28 % HOT) y deja versiones muertas en
  tabla e índices; con el 20 % por defecto se acumulaban 72 000 antes de
  limpiar. `payments`, `payment_allocations`: `vacuum 0.10`, `analyze 0.02`
  (crecen por inserción; lo que importa es que el planificador vea el día en
  curso). `audit_logs`: `vacuum 0.10`, `analyze 0.05`.
- `fillfactor`: no se cambia. No haría HOT una actualización que toca
  columnas indexadas, y las tablas de inserción no lo necesitan.
- Retención: `purgeExpiredAuditLogs`, `purgeExpiredAuthSessions`,
  `purgeExpiredGeolocationRecords` ya existen (`retention.service.ts`).
- `VACUUM FULL` / `REINDEX`: nunca programados. Solo si
  `bloat-and-vacuum.sql` muestra hinchazón persistente tras corregir la
  causa, en ventana de mantenimiento y con `REINDEX INDEX CONCURRENTLY`.
- Wraparound: `xid_age` en `bloat-and-vacuum.sql`; por encima de 1 000
  millones, atención inmediata.

## 9. Crecimiento: qué se degradará primero y cuándo mirar

| Tabla / pantalla | Hoy (30 000 préstamos) | Umbral para actuar | Qué hacer entonces |
| --- | --- | ---: | --- |
| `audit_logs` (3 filas por cobro, sin borrado salvo retención) | 504 000 filas, 127 MB | > 20 M filas o > 10 GB | particionar por mes (`created_at`); la retención ya elimina por fecha, así que el `DROP PARTITION` sustituye al `DELETE` masivo |
| `payments` + `payment_allocations` (una fila por cobro) | 168 000 / 168 000 | > 10 M filas | revisar `ops/index-usage.sql`; particionar por `operational_date` solo si los reportes «a fecha» dominan y el listado por cursor ya está |
| Análisis de antigüedad (recorre las cuotas vivas y todas las asignaciones) | 1,5 s | > 500 000 cuotas vivas o > 3 s | materializar por cuota los componentes pagados (tabla mantenida por el cobro y la anulación, misma transacción); el corte diario ya se guarda |
| Banco de mora (sin paginar, devuelve todos los préstamos con mora) | 2 s / 16 500 préstamos | > 5 000 préstamos con mora en una empresa | paginar la respuesta (`/collections/late-fees?page=`) y leer por lotes por página |
| Reportes: resumen (agrega toda la cartera) | 0,85 s | > 3 s | agregación incremental por día (tabla resumen alimentada por cobro/desembolso) |
| Búsqueda global y por texto (`ILIKE '%…%'`) | 0,26 s | > 1 s o > 100 000 clientes | extensión `pg_trgm` con índices GIN sobre nombre, documento, teléfono, número de préstamo y recibo; añadir la extensión al rol de Ansible |
| Conteos exactos de los listados (`COUNT(*)` por página) | 26–70 ms | > 300 ms | paginación por cursor (`created_at, id` ya está en los índices) y conteo aproximado o solo en la primera página |

Particionamiento: ninguna tabla lo justifica hoy. Se evalúa cuando la
retención por fecha, el tamaño de índice o el mantenimiento (vacuum que no
termina) lo pidan, nunca por moda. Un tenant grande no degrada a los
pequeños: cada consulta entra por `tenant_id` y una empresa pequeña usa el
índice aunque comparta tabla con una grande (comprobado en la matriz de
aislamiento); lo que sí comparten es la memoria y el vacuum de las tablas.

## 10. Instalación limpia

Todo lo anterior nace con la instalación: las políticas, índices y ajustes de
autovacuum viven en el baseline v136 y en las migraciones 135 y 136 (`verify`
las comprueba); los límites de sesión viajan en `.env` desde `app.env.j2`; los
parámetros del servidor y `pg_stat_statements` los aplica el rol
`postgresql` de Ansible antes de crear la base. No hay ningún script que
ejecutar después. Validado con `fresh-install`, `migration-matrix`,
`restore-determinism`, `verify-readonly`, `release-integrity` y
`failure-paths`.

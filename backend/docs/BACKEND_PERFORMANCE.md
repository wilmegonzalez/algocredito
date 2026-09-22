# Rendimiento del backend

Cómo está construido el backend para responder rápido bajo carga, qué se
midió con tráfico HTTP real, qué se cambió y cómo se opera. Complementa a
[`DATABASE_PERFORMANCE.md`](DATABASE_PERFORMANCE.md) (la base) y a
[`ARQUITECTURA_PLATAFORMA.md`](ARQUITECTURA_PLATAFORMA.md).

Runtime: Node.js 24 (`engines >=24 <25`), Express 5, `pg` 8, TypeScript
estricto, ESM. Un proceso por instancia, sin cluster; los trabajos de fondo
corren dentro del mismo proceso con guardas que permiten varias instancias
(§10).

## 1. Arquitectura

Monolito modular: `*.routes.ts` (método, ruta, middleware, controlador),
`*.controller.ts` (HTTP: parse, validación con Zod, llamada al servicio,
respuesta), `*.service.ts` (casos de uso, autorización contextual y la
transacción), `*.repository.ts` (SQL parametrizado). Un caso de uso que toca
varios dominios tiene **un** servicio dueño de la transacción y todos
comparten el mismo `PoolClient`; nunca se abren transacciones anidadas ni
independientes dentro de la operación.

Cadena por petición autenticada:

```
requestId → helmet/CORS/límite de cuerpo (100 kB) → rate limit por IP
→ requireAuth (una transacción: sesión, DPoP, horario, sucursales)
→ contexto de sucursal (sin base: usa lo que leyó requireAuth)
→ suscripción escribible (solo escrituras) → módulos del plan (solo rutas opcionales)
→ controlador → servicio → withTenant(BEGIN, contexto, trabajo, COMMIT)
```

Cada `withTenant` fija `app.tenant_id` y el alcance de sucursal en **una**
sentencia y la seguridad por fila de PostgreSQL hace el resto. El tenant sale
del JWT verificado y de la fila de sesión, nunca de la entrada del cliente; la
conexión del pool no arrastra contexto entre peticiones porque `set_config(…,
true)` es local a la transacción y se cierra con COMMIT/ROLLBACK.

## 2. Cómo se midió

```bash
# Empresa con volumen (ver DATABASE_PERFORMANCE.md §2).
cd outputs/algocredito-backend
API_RATE_LIMIT_MAX=10000 API_RATE_LIMIT_WINDOW_MS=10000 \
APP_BENCH_TENANT=<uuid> APP_BENCH_OUT=/tmp/http.json npm run bench:http
```

`tools/http-bench.ts` levanta la aplicación real en el proceso, inicia sesión
con contraseña y DPoP (ES256, `ath`, nonce), y ataca las rutas con toda la
cadena de middleware. Por escenario: peticiones/s, p50/p95/p99, **consultas
SQL por petición**, bytes por respuesta, retardo p99 del bucle de eventos,
uso máximo del pool y memoria; después una fase mezclada sostenida con heap
antes y después de recolectar; después cobros concurrentes reales (préstamos
distintos, mismo préstamo, misma clave de idempotencia) y una comprobación de
integridad: lo asignado a cuotas es exactamente lo cobrado, ninguna cuota
sobrepagada, la clave repetida produjo un solo pago.

Volumen: empresa de 20 000 clientes, 30 000 préstamos, 360 000 cuotas,
168 000 pagos; 16 clientes concurrentes; misma máquina para Node y
PostgreSQL. Los JSON quedan en `outputs/algocredito-database/perf/http-*.json`.

### Resultados (16 clientes concurrentes; antes → después)

| Ruta | req/s | p50 | p95 | SQL por petición |
| --- | ---: | ---: | ---: | ---: |
| `GET /notifications/unread-count` (la más ligera) | 946 → 1 192 | 16 → 13 ms | 24 → 17 ms | 27 → 11 |
| `GET /dashboard/home` | 830 → 1 134 | 17 → 14 ms | 35 → 18 ms | 29 → 13 |
| `GET /payments/loans/:id/due-context` | 663 → 774 | 22 → 20 ms | 40 → 26 ms | 31 → 15 |
| `GET /loans` página 1 | 272 → 302 | 58 → 52 ms | 77 → 72 ms | 28 → 12 |
| `GET /loans/:id` | 488 → 456 | 31 → 34 ms | 46 → 46 ms | 32 → 16 |
| `GET /clients?q=` | 179 → 186 | 87 → 85 ms | 121 → 116 ms | 28 → 12 |
| `POST /payments` préstamos distintos | 71 → 157–189 | 97 → 37 ms | 174 → 48 ms | 66 → 49 |
| `POST /payments` misma clave (reintento) | 281 → 355 | 28 → 22 ms | 32 → 24 ms | 34 → 17 |
| `POST /payments` mismo préstamo | 79 → 54 | 100 → 141 ms | 105 → 149 ms | 66 → 49 |
| `GET /portfolio-aging/summary` | 2 (13 fallos 409) → 2 (0 fallos) | 5,0 → 9,8 s | | 28 → 14 |

Lo que no cambió está limitado por la base, no por Node: dashboard (≈ 800 ms,
33 consultas de agregación), cartera en mora (≈ 700 ms), reportes (≈ 2,2 s y
**1,6 MB** de respuesta, §12), búsqueda global (≈ 1 s, `ILIKE`). El mismo
préstamo cobrado a la vez desde 8 conexiones se serializa en su fila —es lo
correcto— a ~18 ms por cobro.

Fase sostenida (60 s, lectura mezclada): heap tras GC 48 MB → 51 MB en 2 751
peticiones; retardo p99 del bucle de eventos 18 ms; pool 16/16 sin esperas.

Trabajos y tráfico a la vez (`postgres-worker-stability.test.ts`): 16
lectores concurrentes más el despacho de notificaciones y la gestión de
cartera en pasadas continuas durante 3 s: 29 555 transacciones, pool máximo
18/20, espera máxima 0, cero fallos; el outbox procesa lotes de 30 por
empresa en 140–230 ms por pasada sobre 46 empresas.

## 3. Lo que se encontró y se corrigió

**P0/P1**

1. **Cuatro transacciones por petición solo para autenticar.** `requireAuth`
   abría una para la membresía, otra para reservar la prueba DPoP (más un
   `DELETE` de pruebas caducadas y un `UPDATE` de «visto por última vez» en
   cada petición), otra para la política de horario, y el contexto de
   sucursal abría la cuarta. 25 sentencias antes del controlador; un GET
   trivial hacía 27 consultas. Ahora es **una** transacción con las mismas
   comprobaciones en el mismo orden, las sucursales autorizadas viajan en
   `res.locals` al middleware de sucursal, «visto por última vez» se escribe
   como mucho una vez por minuto por sesión y el barrido de pruebas caducadas
   una vez por minuto por proceso. Además, la fila de `auth_sessions` se
   actualizaba en cada petición: 16 peticiones concurrentes de la misma
   sesión se serializaban en su propia fila (3,7 ms de media por `UPDATE`).
2. **`FOR UPDATE` sin `OF` en el cobro.** La consulta que bloquea el préstamo
   unía `clients` y `users`, así que bloqueaba también la fila del usuario que
   cobra: todos los cobros de un cajero, de cualquier préstamo, se ponían en
   fila (72 ms de espera media). `FOR UPDATE OF l`: cobros sobre préstamos
   distintos 71 → 157 req/s.
3. **El período contable se bloqueaba en exclusiva por cada asiento.**
   `accounting_period_for_date_124` hacía `INSERT … ON CONFLICT DO UPDATE`,
   que deja la fila del período bloqueada hasta el COMMIT: todos los hechos
   contables de una empresa y un mes se serializaban (24 ms de espera media
   por cobro). Migración **136**: `SELECT … FOR SHARE`, con creación solo si
   no existe. Un cierre de período (`FOR UPDATE`) sigue esperando a los
   asientos en vuelo y viceversa; los asientos ya no se esperan entre sí.
   Probado con tres conexiones reales (`postgres-accounting-period-lock`).
4. **Cerrojo consultivo en la ruta de lectura del análisis de cartera.**
   `ensureDefaultBuckets` tomaba `pg_advisory_xact_lock` en cada consulta del
   análisis para sembrar tramos que ya existían: dieciséis lecturas
   concurrentes se ponían en fila y las últimas superaban `lock_timeout`
   (13 fallos 409 en la medición). Ahora comprueba primero y solo bloquea la
   primera vez.
5. **Recuento de toda la cartera en cada escritura.** La comprobación de
   suscripción escribible contaba préstamos vivos (dos veces), clientes,
   sucursales, usuarios y productos para decidir si se puede escribir
   (8,5 ms por escritura). Ahora pide solo lo que decide (`includeUsage:
   false`) y los usos completos únicamente para explicar un bloqueo.
6. **Traspaso de cartera fila a fila.** Dos sentencias por cliente y por
   préstamo dentro de la transacción que ya tenía la cartera bloqueada.
   `recordOfficerChanges` escribe el historial en dos sentencias por tipo.
7. **Exportación de vencidas con la fecha del servidor.** `CURRENT_DATE` en
   vez de la fecha operativa de la empresa; ahora recibe la misma fecha que
   cobranza y la ficha.
8. **Dependencias con avisos** (`morgan` < 1.12 log forging, `qs` < 6.15.3):
   actualizadas dentro de la misma versión mayor; `npm audit --omit=dev` en
   cero.

**Sin cambio, por evidencia:** el reparto del pago, la mora y los saldos ya
salen de una sola fuente (ver `TABLA_AMORTIZACION.md`); no hay `readFileSync`
ni `execSync` en la ruta de petición (solo al arrancar y en la verificación
de recibos de tienda); no hay interpolación de entrada en SQL (las
interpolaciones son fragmentos constantes); el cliente de AlgoBack tiene
timeout (`AbortController`), reintento solo en GET o con `Idempotency-Key`,
backoff exponencial con jitter, `Retry-After` respetado y estados inciertos
(POST con 5xx/409) tratados como tales; la red de AlgoBack ocurre **antes** de
abrir la transacción de negocio.

## 4. Transacciones

- `withTenant`: BEGIN → una sentencia de contexto → trabajo → COMMIT. Un
  fallo hace ROLLBACK y, si la conexión se rompió, se devuelve al pool
  marcada para destruirla.
- Duración: el cobro completo son 49 sentencias en una transacción de
  ~18 ms de base. Nada externo dentro: AlgoBack, correo, antimalware y PDF
  ocurren fuera de la transacción.
- Una transacción que supere `DB_SLOW_TRANSACTION_MS` (1 000 ms) deja una
  línea JSON en el registro (`db.slow_transaction`) con duración, espera de
  conexión (`connectWaitMs`), tiempo en la base (`sqlMs`, incluye la espera
  de cerrojos: `lock_timeout` la acota), tiempo en Node (`nodeMs`), número
  de sentencias, empresa, `requestId` si es una petición o `worker` y
  `operation` si es un trabajo, y el estado del pool en ese instante. Sin
  parámetros ni datos.
- Límites de sesión que viajan con la aplicación: `statement_timeout` 15 s,
  `lock_timeout` 5 s, `idle_in_transaction_session_timeout` 30 s,
  `work_mem` 16 MB, `application_name`.

## 5. Cerrojos y concurrencia

Orden en todos los caminos que tocan un préstamo: `loans` → `installments` →
`cash_sessions` → inserciones → período contable (`FOR SHARE`). El detalle y
los flujos de caja están en `DATABASE_PERFORMANCE.md` §6. Pruebas con
conexiones reales: dos cobros a la vez, cobro + anulación, misma clave de
idempotencia, cobro + anulación + condonación + previsualización + cobro de
otra empresa en tres rondas (sin 40P01 ni 55P03), período contable compartido.
La contención que queda es la correcta: el mismo préstamo desde varias
conexiones se cobra de uno en uno.

## 6. Idempotencia

- `POST /payments`: clave en el cuerpo o en `Idempotency-Key`; cerrojo
  consultivo por (empresa, clave) al entrar, reproducción del pago existente
  si la huella de la petición coincide y 409 `IDEMPOTENCY_CONFLICT` si la
  misma clave llega con otro contenido. Índice único parcial
  `(tenant_id, idempotency_key)`. Medido: dos envíos simultáneos con la misma
  clave, un solo pago (`postgres-payment-concurrency`, y la fase de reintento
  de `bench:http`: 355 req/s devolviendo el mismo pago).
- Condonaciones, desembolsos, traspasos de caja, entregas de fondo,
  operaciones AlgoBack y cortes de cartera: clave única o `ON CONFLICT DO
  NOTHING` en la base, no en memoria (§10).

## 7. Pool de conexiones

`DB_POOL_MAX` 20 por proceso, `connectionTimeoutMillis` 5 s,
`idleTimeoutMillis` 30 s; todo acceso pasa por `withTenant` o por los tres
trabajos de retención, y los cinco `pool.connect()` del código liberan en
`finally`. Presupuesto: 20 (API) + trabajos de fondo del mismo proceso (usan
el mismo pool) + 1 respaldo + 1 migraciones + 1 operador ≪ 100
(`max_connections`). Con N instancias: 20 × N + 3; por encima de 60 en total,
PgBouncer en modo `transaction` (ver `DATABASE_PERFORMANCE.md` §5). Bajo la
carga medida el pool no encoló ninguna petición (`waiting` 0 con 16
clientes); si `database.pool.waiting` de las métricas crece de forma
sostenida, el cuello es la base, no el número de conexiones: subir el pool
solo añade cola dentro de PostgreSQL.

## 8. Bucle de eventos y memoria

- CPU por petición: verificación JWT (HS256), verificación de la prueba DPoP
  (ES256) y `bcrypt` en el inicio de sesión (coste 12, ~250 ms, asíncrono por
  tramos). Los recibos PDF se generan con `simple-pdf.ts` (documentos de una
  página) y los CSV están acotados (`inlineRowLimit`).
- Retardo p99 del bucle bajo carga: 11–18 ms. Un p99 por encima de 100 ms en
  `/operations/metrics` señala trabajo síncrono nuevo.
- Memoria: heap estable tras GC en carga sostenida (48 → 51 MB). Estructuras
  en memoria acotadas: rate limit (10 000 claves, se poda), métricas (512
  muestras por ruta, 200 rutas).

## 9. Timeouts y reintentos

| Dependencia | Timeout | Reintento |
| --- | --- | --- |
| PostgreSQL | `statement_timeout` 15 s, `lock_timeout` 5 s, conexión 5 s | ninguno automático; 55P03/40P01/40001 → 409 `DATABASE_CONTENTION` y el cliente reintenta |
| AlgoBack | `ALGOBACK_BILLING_TIMEOUT_MS` por petición (`AbortController`) | solo GET o POST con `Idempotency-Key`; 429/5xx; backoff exponencial con jitter; `Retry-After`; un POST 5xx/409 queda «incierto» y lo resuelve la reconciliación |
| ClamAV | `MALWARE_SCAN_TIMEOUT_MS` | ninguno |
| HTTP entrante | `requestTimeout` 30 s, `headersTimeout` 32 s, `keepAliveTimeout` 5 s | — |

## 10. Trabajos de fondo y varias instancias

Todos los trabajos del proceso (notificaciones, cola de trabajos, gestión de
cartera, metas, análisis de antigüedad, tasas, monitor de alertas,
retención) corren en el mismo bucle, `startWorkerLoop` en
`shared/worker-lifecycle.ts`: una pasada nunca se solapa con la anterior (la
siguiente se programa al terminar, no a intervalo fijo), ningún error escapa
al proceso (la lista de empresas —la primera consulta— también va dentro del
`try`), cuando la base no responde la siguiente pasada espera el doble hasta
un tope de cinco minutos, y `stop()` devuelve la pasada en vuelo para que el
cierre la espere antes de cerrar el pool. Cada pasada lleva el nombre del
trabajo en su contexto y las transacciones lentas lo anotan. Su estado
(pasadas, fallos, última causa, próxima ejecución) sale en
`/api/operations/metrics` bajo `workers`.

Un cliente prestado por el pool (`acquireClient`, que usan `withTenant`, la
retención y los pocos usos directos) escucha `error` mientras está fuera del
pool: una conexión que muere debajo de una transacción
(`pg_terminate_backend`, failover, `idle_in_transaction_session_timeout`)
falla esa transacción y se descarta del pool; antes tumbaba el proceso entero
con «Connection terminated unexpectedly» porque `pg` lo emite sin escucha.

Notificaciones y cola de trabajos toman filas con `FOR UPDATE SKIP LOCKED`;
la gestión de cartera usa `SKIP LOCKED` e idempotencia por clave; cortes de
antigüedad, tasas y metas insertan con `ON CONFLICT DO NOTHING` sobre claves
únicas por fecha; las alertas se deduplican por huella; la retención usa
`pg_try_advisory_lock`. Dos instancias no procesan dos veces. Lo que **sí**
es por proceso: el rate limit por IP (con N instancias, N veces el límite) y
las métricas de §11; ambos se documentan y no afectan a la integridad.

## 11. Observabilidad

- `X-Request-Id` en cada respuesta, propagado por `AsyncLocalStorage` a
  auditoría, registro HTTP (`morgan`) y a las transacciones lentas.
- `GET /api/health/live` (proceso vivo, sin base), `GET /api/health`
  (base responde), `GET /api/health/readiness` (base, esquema, antimalware:
  200/503 para el balanceador).
- `GET /api/operations/metrics` (permiso `audit.view`): por ruta, muestras
  recientes p50/p95/p99, errores 5xx, peticiones en curso, clases de estado,
  pool (total/ocioso/en espera/fallos ociosos), transacciones lentas, retardo
  del bucle de eventos p50/p99/máx, memoria.
- Servidor PostgreSQL: `pg_stat_statements` y los scripts de
  `outputs/algocredito-database/ops/`.

## 12. Diagnóstico de un endpoint lento

1. `GET /api/operations/metrics`: ¿qué ruta tiene el p95 alto? ¿Sube
   `database.pool.waiting`? ¿Sube `eventLoop.p99Ms`?
2. Registro: líneas `db.slow_transaction` con `requestId`; con él, la línea
   HTTP de `morgan` y la auditoría de la misma petición.
3. `ops/slow-queries.sql`: la consulta normalizada que consume; `npm run
   bench:explain` con el escenario para ver el plan real.
4. Si el pool espera y la base está ociosa: es el número de conexiones; si
   la base está saturada: es la consulta (§3 de `DATABASE_PERFORMANCE.md`).
5. `npm run bench:http` antes y después del cambio, misma empresa, misma
   máquina.

## 13. Límites

Cuerpo JSON 100 kB; subida `APP_MAX_UPLOAD_BYTES` (10 MB); páginas de 5 a 100
filas (`limit` ≤ 100, `page` ≤ 10 000–100 000 según la ruta); búsqueda global
mínimo 2 caracteres y máximo 20 resultados por grupo; exportaciones con
`inlineRowLimit` y aviso de recorte; rate limit `API_RATE_LIMIT_MAX` por
`API_RATE_LIMIT_WINDOW_MS` y otro específico para inicio de sesión.

## 14. Operación

Arranque: la configuración se valida una vez con Zod (`environment.ts`); el
proceso comprueba el esquema esperado y la seguridad de la base **antes** de
escuchar y sale con código 1 si algo falla. Cierre: SIGTERM/SIGINT paran los
trabajos, dejan de aceptar conexiones, dan 1,5 s a las peticiones en curso,
cierran el pool y salen; límite duro 4 s; systemd `TimeoutStopSec=20s`,
`Restart=on-failure`. Una promesa rechazada sin capturar se registra y el
proceso sigue; una excepción no capturada cierra ordenadamente para que
systemd levante uno limpio.

## 15. Lo que queda y cuándo abordarlo

| Hallazgo | Prioridad | Umbral |
| --- | --- | --- |
| `GET /reports` devuelve el catálogo de **todos** los clientes (20 000 → 1,6 MB por carga) para un `<select>` | P2 | cambiar a un selector con búsqueda cuando una empresa pase de ~2 000 clientes; contrato nuevo, no se cambia sin acordarlo |
| Banco de mora sin paginar (todos los préstamos con mora en una respuesta) | P2 | > 5 000 préstamos con mora |
| Rate limit en memoria por proceso | P2 | al pasar a varias instancias detrás de un balanceador sin afinidad, mover el contador a PostgreSQL (`UNLOGGED`) o aceptar N× |
| Cobro: 49 sentencias por transacción (cuotas, asignaciones, recibo, instantánea, caja, contabilidad, auditoría, buzón) | P3 | solo si el p95 del cobro supera 100 ms sin contención; candidatas: insertar asignaciones en una sentencia, instantánea financiera en JSON ya calculado |
| Conteos exactos por página (`COUNT(*)` sobre 168 000 pagos ≈ 26–70 ms) | P2 | > 300 ms: paginación por cursor + conteo solo en la primera página |
| Búsqueda global `ILIKE '%…%'` | P2 | `pg_trgm` (ver base §9) |
| `bcrypt` coste 12 en inicio de sesión (~250 ms de CPU) | P3 | correcto para credenciales; no bajar |
| `CURRENT_DATE` en vigencias de asignaciones de función operativa y cartera | P3 | usan la fecha del servidor para rangos `effective_from/until`; migrar a fecha operativa cuando se toque ese dominio |

# Rendimiento, respaldos y pruebas E2E

## Medición con volumen (upgrade `069`)

```bash
# Carga una empresa desechable con datos representativos.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f algocredito_perf_seed.sql

# Mide las consultas que más se usan.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -v tenant="'<uuid-que-imprimió-el-seed>'" -f algocredito_perf_bench.sql
```

Volumen medido: **5.000 clientes, 6.000 préstamos, 72.000 cuotas, 33.600
pagos, 3 sucursales**. La carga tarda unos 8 segundos.

### Resultados

| Consulta | Antes | Después | |
| --- | ---: | ---: | --- |
| Listado de clientes paginado | 8,03 ms | **0,10 ms** | 80× |
| Cartera vencida | 0,81 ms | **0,62 ms** | — |
| Pagos de un año | 58,08 ms | **26,29 ms** | 2,2× |
| Centro de tareas | 17,59 ms | **7,70 ms** | 2,3× |
| Exportación de pagos (10.000) | 23,81 ms | **23,84 ms** | — |
| Detector de inconsistencias | 203,65 ms | 210,47 ms | — |

El detector no baja de tiempo porque en los datos sintéticos devuelve 76.080
hallazgos legítimos: el seed crea pagos sin distribución ni recibo. Lo que sí
cambió es el plan — desapareció el `Seq Scan on payment_allocations` con
`loops=33600`, sustituido por un `Hash Anti Join`. Con distribuciones reales
esa diferencia es la que cuenta.

### Qué se corrigió

Cada índice del `069` corrige un `Seq Scan` observado en un plan real, no una
sospecha:

| Índice | Qué arregla |
| --- | --- |
| `idx_payment_allocations_tenant_payment_069` | El detector recorría la tabla **una vez por pago confirmado** |
| `idx_clients_tenant_created_069` | El listado escaneaba la tabla entera para 25 filas |
| `idx_installments_pending_due_069` | El conteo de vencidas escaneaba las 72.000 cuotas (índice parcial) |
| `idx_payment_receipts_tenant_payment_069` | Mismo patrón que el primero, con recibos |
| `idx_loan_disbursements_confirmed_069` | Desembolso vigente por préstamo (índice parcial) |

Los parciales solo indexan lo que se consulta: no crecen con las cuotas ya
pagadas ni con los desembolsos revertidos, que en una cartera madura son la
mayoría.

## Paginación de servidor y segunda ronda de medición (upgrade `080`)

```bash
# Empresa desechable con volumen representativo.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f algocredito_perf_seed.sql

# Mide ejecutando el código real del repositorio, no una copia del SQL.
cd outputs/algocredito-backend
APP_BENCH_TENANT=<uuid-que-imprimió-el-seed> npm run bench:perf
```

Volumen medido: **20 000 clientes, 30 000 préstamos, 360 000 cuotas,
120 000 pagos**. De esos préstamos, 24 185 están vivos y acumulan 130 234
cuotas vencidas: es una cartera deliberadamente pesimista.

`tools/perf-bench.ts` llama a las mismas funciones que sirven las pantallas.
Un banco de pruebas con el SQL copiado a mano deja de parecerse a producción
en cuanto alguien toca una de las dos copias y no la otra.

### Lo que estaba mal no era solo la velocidad

Tres listados no paginaban. Eso no es una optimización pendiente: es una
pérdida de datos en pantalla.

| Pantalla | Antes | Qué implicaba |
| --- | --- | --- |
| Clientes | `LIMIT 200` sin desplazamiento | Con 20 000 clientes, **los 19 800 más antiguos no existían** para quien miraba la lista. La búsqueda, además, se hacía en el navegador: solo miraba entre las 200 que habían llegado |
| Préstamos | **sin tope** | Pedía las 30 000 filas de la empresa unidas a sus 120 000 pagos en cada carga |
| Pagos | `LIMIT 250` sin desplazamiento | El pago 251 era inalcanzable |

Los tres devuelven ahora `{items, pagination}` con `page`, `limit`, `q`, y la
búsqueda se resuelve en PostgreSQL sobre la tabla entera. El tamaño de página
tiene techo (100): sin él, `?limit=1000000` devuelve el mismo problema por la
puerta de atrás.

### Resultados

| Consulta | Antes | Después | |
| --- | ---: | ---: | --- |
| Listado de préstamos | 1 091,9 ms | **3,0 ms** | 364× |
| Bandeja: cuotas vencidas | 517,7 ms | **6,1 ms** | 85× |
| Panel: contadores de trabajo | 268,7 ms | **102,9 ms** | 2,6× |
| Listado de clientes | 15,7 ms | **1,1 ms** | 14× |
| Listado de pagos | 3,9 ms | **1,2 ms** | 3× |

Los conteos que acompañan a cada página —trabajo nuevo, ver más abajo— añaden
35 ms en pagos, 20 ms en préstamos y 45 ms en clientes.

Medido también, y ya rápido antes de tocar nada —se deja escrito para que
nadie lo "optimice" sin motivo—: préstamo 360° (0,6 ms), sus cuotas
(0,05 ms), préstamos de un cliente (0,2 ms), búsqueda global (30 ms
clientes / 81 ms préstamos), antigüedad de cartera (36 ms resumen, 38 ms
listado) y reportes (146 ms).

### La causa raíz: el alcance escondido en un `WITH`

La bandeja de trabajo y los contadores del panel armaban su alcance así:

```sql
WITH scope AS (SELECT $1 AS tenant_id, $4 AS operational_date, ...),
     visible_loans AS (SELECT loan.* FROM loans, scope WHERE ...)
```

Lee bien y esconde dos cosas al planificador:

1. **Las constantes.** Detrás de un `CTE Scan`, PostgreSQL deja de ver que
   `i.due_date < $4` recorta el índice, así que empieza por los préstamos y
   construye 130 234 filas intermedias para devolver 20.
2. **La materialización.** `visible_loans` se consultaba **siete veces** en
   los contadores del panel. Un CTE referenciado más de una vez se
   materializa: copiaba los 30 000 préstamos a una tabla de trabajo y la
   recorría entera siete veces.

El índice que hacía falta —`idx_installments_pending_due_069`— ya existía
desde el `069`. El problema no era que faltara: era que el planificador no
podía usarlo. Escrito el alcance como condiciones sueltas, el recorrido se
detiene en la fila 22.

Dos pruebas impiden que vuelva: `la bandeja parte de las cuotas, no de los
préstamos` y `los contadores del panel no materializan la cartera` fallan si
alguien reintroduce el `WITH`.

**Se comprobó que el resultado no cambia**: mismas 130 234 cuotas vencidas,
cero diferencias en los identificadores, y los catorce contadores del panel
idénticos uno a uno.

### El único índice nuevo

`080` añade uno solo, `idx_loans_tenant_created_080 (tenant_id, created_at
DESC, id DESC)`. Paginar cambió lo que la base tiene que hacer: antes había
que leer las 30 000 filas de todas formas, ahora el orden decide si se leen
25 o se ordenan 30 000 para tirar 29 975. Medido: 13,6 ms → 1,5 ms.

Lleva `id` a propósito. Sin él, dos préstamos creados en el mismo instante
pueden cambiar de sitio entre una página y la siguiente: uno no se ve nunca
y el otro sale dos veces.

### Lo que se midió y se deja como está

- **Contador de cuotas vencidas del panel: 103 ms.** Es una cuenta exacta
  sobre 130 234 filas; no hay índice que evite tocarlas. El plan ya es el
  correcto. En una cartera real, donde la mora no alcanza al 36 % de las
  cuotas, la cifra baja en proporción. No se cachea: un contador de mora
  desactualizado es peor que uno lento.
- **Búsqueda global: 30–81 ms.** Son `ILIKE '%texto%'` sobre seis columnas;
  el comodín inicial impide usar un índice normal. `pg_trgm` lo arreglaría,
  pero a este volumen no hace falta y añadir una extensión al despliegue por
  una mejora que nadie percibe no sale a cuenta. Si la cartera se multiplica
  por diez, este es el primer sitio donde mirar.

### Paginar trae su propio coste: el conteo

Una página necesita saber cuántas hay en total, y ese conteo es trabajo nuevo
que antes no existía. Escrito como el listado —`JOIN loans JOIN clients`—,
contar los pagos de la empresa costaba **666 ms**: recorría los 120 000 y se
traía el préstamo y el cliente enteros para no mirar ni una columna de
ninguno de los dos.

Escrito con `EXISTS`, PostgreSQL para en la primera fila que encuentra y ni
siquiera evalúa la comprobación del cliente cuando no hay búsqueda: **35 ms**
en pagos, 20 ms en préstamos, 45 ms en clientes.

La comprobación del préstamo **no** va detrás de la guarda a propósito. El
listado se une con `loans` para sacar el número de préstamo, así que un pago
cuyo préstamo queda fuera del alcance de sucursal no aparece en la lista. Si
el conteo no exigiera lo mismo, la pantalla diría «120 000 pagos» y enseñaría
menos. Cuesta 15 ms más y evita que el número mienta.

### La exportación de pagos pasa al servidor

Paginar rompió algo que antes funcionaba por accidente: «Exportar CSV»
armaba el archivo con lo que había en memoria. Con 250 filas la diferencia
era pequeña; con 25 sería un archivo de 25 líneas llamado «pagos», y quien
lo abre no tiene forma de saber que le faltan los otros 119 975.

Ahora llama a `GET /api/exports/PAYMENTS`, que ya existía, aplica el mismo
permiso `payments.view` y el mismo alcance de cartera, y llega hasta 10 000
filas. `paymentsCsv` y las dos funciones de búsqueda del navegador
—`clientsWithSearch`, `paymentsWithSearch`— se retiran: buscar en el
navegador sobre una página que el servidor ya filtró solo puede enseñar
menos filas de las que el contador anuncia.

### El móvil

Los tres listados también cambian para la aplicación instalada, que ya
aceptaba el sobre `{items}`. Ahora lee además `pagination.total` y avisa al
final de la lista: «Se muestran 50 de 20 000 clientes». Sin ese aviso, una
lista de 50 filas se ve exactamente igual en una empresa que tiene 50 y en
una que tiene 20 000, y quien no encuentra a alguien concluye que no existe.

## Respaldos

### El respaldo exige un rol que pueda evitar la RLS

AlgoCredito fuerza `ROW LEVEL SECURITY` en todas las tablas con datos de
empresa, y eso **alcanza también al propietario de la tabla**. Un `pg_dump`
con el rol de la aplicación falla a mitad del volcado:

```text
pg_dump: error: query would be affected by row-level security policy
```

Antes esto se descubría con el respaldo ya a medias. Ahora `backup.sh` lo
comprueba **antes de volcar** y explica cómo resolverlo:

```sql
CREATE ROLE app_backup LOGIN PASSWORD '<clave-larga-y-unica>' BYPASSRLS;
GRANT CONNECT ON DATABASE <base> TO app_backup;
GRANT USAGE ON SCHEMA public TO app_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO app_backup;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT ON TABLES TO app_backup;
```

Ese rol **solo lee**: no puede escribir ni administrar la base. `DATABASE_URL`
del archivo de entorno del respaldo debe apuntar a él.

### Otras dos correcciones

- `tar --test` solo existe en GNU tar. En BSD/macOS hacía fallar la
  verificación de un archivo perfectamente válido. Ahora usa `tar -tzf`, que
  funciona en ambos.
- `APP_BACKUP_ROOT`, `APP_BACKUP_RETENTION_DAYS` y
  `BACKUP_STATUS_PATH` ya se leen del archivo de entorno. Antes solo se
  tomaban de variables de entorno: ponerlas en el archivo no daba error, se
  ignoraban en silencio y el respaldo acababa en la ruta por defecto.

## Pruebas E2E

```bash
cd outputs/algocredito-frontend
npm run e2e            # headless
npm run e2e:headed     # viendo el navegador
```

Usan **la API y la base de datos reales** de un entorno controlado, no
simulaciones: un `mock` escondería justo los fallos de integración que estas
pruebas existen para encontrar.

`e2e/global-setup.ts` crea una empresa desechable con una **contraseña
generada en cada ejecución** —no hay ninguna credencial fija en el
repositorio—; `e2e/global-teardown.ts` la borra al terminar.

Dos defensas del sistema condicionan cómo están escritas, y ninguna se
esquiva:

- **El límite de intentos** (20 cada 15 minutos) impide que cada prueba
  inicie sesión por su cuenta. Se abre una sola sesión por archivo.
- **La rotación del token de refresco** impide reinyectar un `storageState`
  guardado: la segunda prueba presentaría un token ya consumido. Las pruebas
  comparten un navegador con la sesión viva y corren en serie.

**Resultado: 8 de 8 en 14,6 s** contra la API y la base reales.

## Upgrade y rollback: qué se probó y qué no

**Probado:**

- Las migraciones `066`–`069` se aplicaron sobre una base **con datos**
  (5.000 clientes, 6.000 préstamos, 72.000 cuotas, 33.600 pagos), no vacía.
- Las cuatro son **idempotentes**: reaplicarlas no produce ningún error.
- Sus verificaciones pasan: `066` 8/8, `067` 8/8, `068` 8/8, `069` 4/4.
- Respaldo de documentos ejecutado, verificado y **restaurado**: el contenido
  extraído es idéntico byte a byte al original.
- El respaldo escribe su estado tanto en éxito como en fallo. Un fallo no pasa
  en silencio.

**No probado, y por qué:**

| | Motivo |
| --- | --- |
| `restore.sh --test` | Crea una base temporal, y el rol de esta máquina no puede crear bases |
| Rollback completo | Necesita restaurar sobre una base nueva |
| `migrate.sh` de principio a fin | Exige ejecutarse como root |
| `pg_dump` completo | Exige el rol con `BYPASSRLS` descrito arriba |

Estas cuatro requieren un servidor con privilegios de administración. Son
exactamente las que la empresa debe ejecutar antes de salir a producción: un
respaldo sin restauración probada no cuenta como respaldo.

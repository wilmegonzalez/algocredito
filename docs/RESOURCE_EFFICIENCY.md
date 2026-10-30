# Eficiencia de recursos — desarrollo local y configuración de producción

Corte: 26 de octubre de 2026. Documento propietario de este trabajo. Producto
1.4.7; HEAD de procedencia `6e6f0631cd81b471ac7809ac8a8121ab6ca27255`, árbol
con cambios previos preservados. Schema fuente y persistente 176. Sin migraciones,
dependencias, versiones, cambios productivos ni operaciones monetarias sintéticas
en la base persistente. No se modifican Billing, AlgoBack ni semántica financiera.

## Cambios conservados y comparación

Las cifras de formato y métricas son medianas de tres ejecuciones alternadas
antes/después; cada ejecución contiene siete rondas. Son microbenchmarks del código
real, no capacidad HTTP ni porcentajes de ahorro de toda la aplicación.

### A. Frontend

| Problema | Cambio final | Antes | Después | Mejora medida | Riesgo / regresión |
| --- | --- | ---: | ---: | --- | --- |
| Se construía un Intl.NumberFormat por valor | Reutilizar hasta 16 formateadores por opciones; no guardar valores ni identidades | 240,19 ms por 15.000 formatos | 5,76 ms | 97,60% menos tiempo en este ensayo | Mismas cadenas, precisión y errores de Intl; roundMoney intacto |
| Consulta periódica de notificaciones con pestaña oculta | Cancelar su temporizador, liberar coordinación entre pestañas y consultar al volver; programación fuera de Angular | 2 GET en 65 s ocultos | 0 GET | 100% de esas consultas ocultas | Solo contador visual; sesión, MFA, alertas del servidor y workers continúan |
| Caché y prebundle como posible mejora de desarrollo | **DESCARTADO Y REVERTIDO**; angular.json conserva su configuración original desactivada | Arranque 12,29 s; RSS CLI en reposo 156,92 MiB | Candidato: 9,47 s; RSS 892,09 MiB | Arranque 22,92% más rápido, pero mayor memoria | Regresión de RAM; no se conserva ni se presenta como mejora final |
| Bundle inicial | Conservar lazy loading y optimización productiva existentes | 429,24 kB raw / 116,56 kB transferencia estimada | 429,25 / 116,67 kB | Sin reducción relevante | Pequeña variación; no se tocaron budgets, guards ni funciones para reducir tamaño |

El ensayo de desarrollo usa tres arranques por variante, el mismo puerto,
directorio temporal, Node y código. Mide diez segundos de reposo tras dos de
estabilización y un GET del entry point; no es una prueba de navegación Vite completa
ni de memoria retenida durante horas. El candidato consumió 36,74 MiB de caché al
terminar y tuvo trabajo adicional de optimización en su primera ventana de reposo.
Las mediciones anteriores que cambiaban de puerto no deciden el resultado.
No se fuerza GC ni se reduce el heap. Los mapas de código y HMR permanecen disponibles.

### B. Backend y PostgreSQL

| Problema | Cambio final | Antes | Después | Mejora medida | Seguridad y operaciones |
| --- | --- | ---: | ---: | --- | --- |
| Cada snapshot ordenaba tres veces cada ventana HTTP | Ordenar una copia por ventana y reutilizarla para p50/p95/p99 | 16,25 ms | 5,82 ms | 64,17% menos tiempo; 50 rutas × 512 muestras | Mismos contadores y percentiles; reservas acotadas y permisos intactos |
| Tráfico del contador oculto llega a autenticación/PG | Suprimir únicamente ese GET desde la interfaz oculta | 2 HTTP / 65 s | 0 | Reducción HTTP probada; número SQL ahorrado **NO MEDIDO** | No se cachean saldos, permisos ni autorización; backend sigue validando cada petición |
| Pool / consultas financieras / workers | Conservar configuración y contratos | Máximo pool 20; adquisición bajo demanda | Sin cambios | No se atribuye ahorro | No se cambian locks, aislamiento, SQL monetario, fechas ni frecuencias |

## Diagnóstico y prioridades

- Angular 22.2.2 ya separa rutas con loadComponent, selección de precarga por sesión
  y permiso, builds optimizados y fuentes locales. No se introduce otra arquitectura
  de estado ni una dependencia. El contador de tareas ya filtra pestaña oculta,
  agrupa navegación y cancela al destruir; el polling de asignaciones tiene cancelación.
- El coste demostrado de formato procede de construir objetos Intl repetidos, no
  de calcular dinero. El caché contiene exclusivamente opciones de presentación,
  con expulsión acotada; no es autoridad financiera ni caché multiempresa de datos.
- Las notificaciones tenían coordinación entre pestañas, pero el líder oculto
  continuaba consultando. Ahora solo las visibles participan. Una petición que ya
  estaba en vuelo puede terminar; la espera de 250 ms se vuelve a filtrar antes de
  enviar. Logout/cambio de empresa/destrucción cancelan suscripciones y transporte.
- El backend ya tiene métricas y muestras acotadas, timeout de conexiones y
  devolución de PoolClient. No se demostró una fuga que justificara cambiarlo.
- Los principales candidatos al trabajo periódico observado son los recorridos de
  empresas con los workers existentes: despacho de notificaciones cada 5 s, jobs cada 30 s,
  vencimientos cada minuto, débitos cada 5 min, alertas cada 15 min e intereses cada
  30 min. No se amplían intervalos ni se omiten empresas para maquillar el reposo;
  no hay atribución SQL exacta por worker en esta medición.
- PostgreSQL persistente contiene 81 empresas. No se instaló pg_stat_statements;
  track_io_timing está apagado. La observación global incluye otros clientes locales
  y no permite atribuir una consulta lenta concreta. Cero delta de deadlocks y
  temporales en las ventanas observadas; esto no prueba ausencia bajo cualquier carga.
- No se justifica un índice nuevo con este volumen y sin un plan problemático
  reproducido. No se ejecutó EXPLAIN ANALYZE sobre operaciones persistentes.

## Alcance de las mediciones de aplicación

El harness reutiliza onboarding-local-e2e: PostgreSQL nuevo en loopback, baseline
176 verificado, runtime no propietario, autenticación/DPoP reales y fixtures
sintéticos de cuentas y préstamos. No lee backend/.env ni llama proveedores externos.
No arranca workers financieros en ese servidor de UI; no se atribuye a él su coste.

| Escenario solicitado | Evidencia y límite |
| --- | --- |
| Reposo | Observación read-only de procesos locales y PG; ventanas visibles/ocultas de navegador de 65 s reales |
| Inicio de sesión | Acceso real; 483 y 720 ms hasta inicio en las primeras muestras. N pequeño y equipo compartido: **no hay mejora de login demostrada** |
| Navegación | Tres vueltas a Clientes, Préstamos y Cuentas; comportamiento correcto. Tiempos mezclados: no atribuir ganancia end-to-end ni publicar SLO |
| Clientes / préstamos | Listados reales con volumen pequeño; no representan una cartera productiva |
| Cuentas / movimientos | Listados perfilados; saldos, movimientos y operaciones cubiertos funcionalmente por E2E integral. Perfil individual de movimientos: **NO MEDIDO** |
| API de lectura | Respuestas y duración capturadas desde navegador; no es carga sostenida ni capacidad máxima. p95/p99 por ruta con suficiente muestra: **NO MEDIDO** |
| Workers | Señal operativa existente, duración y estado; lectura de PG. Sin cambiar ni desactivar planificación |
| Uso prolongado | Observación de minutos; fuga/crecimiento durante horas: **NO MEDIDO** |

No se presenta RSS de un microbenchmark como reducción de memoria del servidor.
La copia histórica de metrics importa también una dependencia que referencia el
módulo actual; su RSS no constituye una comparación de heap equivalente. Solo se
utiliza su tiempo de cálculo y la prueba independiente de resultados idénticos.

Los contadores de CPU de procesos hijos que desaparecen no se restan como si
fueran un proceso estable: el observador los marca no comparables. RSS no es heap,
memoria física exclusiva ni PSS; macOS puede comprimir/paginar procesos y PostgreSQL
comparte páginas. La suma tampoco incluye todo el navegador ni el resto del equipo.
El JSON de evidencia conserva agregados y las observaciones intermedias; no atribuye
el aumento de RSS tras recompilar a una fuga ni afirma ahorro global de RAM/CPU.

Último contraste local, ventanas de60 s con los workers normales y sin carga
financiera sintética (medianas RSS de cada árbol de procesos):

| Procesos observados | RSS antes / final (MiB) | CPU media antes / final |
| --- | ---: | ---: |
| API + watcher |77,52 /102,08|1,52% /2,05%|
| Angular + hijos |24,84 /23,31|0,23% /0,13%|
| Clúster PostgreSQL persistente |40,47 /47,02|2,37% /**NO MEDIDO comparable** (cambiaron procesos hijos)|
| Mediana de la suma en cada muestra |150,03 /154,92|**NO MEDIDO comparable**|

La mediana de sumas no es la suma de medianas. Estas cifras incluyen estados de
compresión/paginación de macOS, otros clientes de PostgreSQL y trabajo programado;
no incluyen todo el navegador ni son memoria física exclusiva. PostgreSQL observó
3.447 /3.541 commits por ventana (incluido el observador), cero nuevos deadlocks y
cero bytes temporales. No hay ahorro global de RAM, CPU o transacciones demostrado.
Durante la navegación sintética se observó un heap JS estabilizado alrededor de
11,4 MiB en Chromium; el coste completo RAM/CPU bajo actividad normal por operación
es **NO MEDIDO**. No se extrapola ese heap a una institución con volumen productivo.

## Pruebas y seguridad

- RED inicial: 4 FAIL / 22 PASS en los casos focalizados (reutilización del
  formateador y pausa/coordinación oculta). GREEN: 26/26, sin reducir aserciones.
- Métricas RED: ordenamientos redundantes; GREEN: 2/2, con tiempo controlado y
  equivalencia de HTTP/DB. Ninguna prueba P0 se modifica.
- Backend: 1.111 PASS / 218 SKIP / 0 FAIL. Los wrappers PG se omiten aquí y se
  ejecutan realmente en el harness PostgreSQL: 1.392 PASS / 0 SKIP / 0 FAIL.
- PostgreSQL incluye Caja, contabilidad, RLS/runtime separado, concurrencia,
  idempotencia y Financial E2E. Las operaciones sintéticas se limitan a ese clúster.
- Frontend: verify:full, 1.514 PASS; tipos, arquitectura y producción compilada.
  El fallo histórico employee-form-dialog no se reprodujo; Empleados no se toca.
- UI de recursos: Chromium antes/después y WebKit final, un caso por ejecución.
  Visibilidad simulada mediante eventos en ambos motores, sin acelerar el reloj;
  no se afirma haber medido consumo del SO con la ventana realmente minimizada.
- E2E integral de Cuentas: Chromium escritorio/tablet 2 PASS y WebKit tablet 1 PASS;
  depósitos/retiros, pagos desde cuenta, reversos, intereses y recargas/errores reales.
- Nginx render y operación real PASS en hosts juntos y separados: TLS, SPA/API,
  headers, gzip y caché. Se usa Python 3.11 con Jinja existente, sin instalar nada.
- Dos warnings existentes conservados: optional chaining en my-integrity y budget
  de subscription.page.scss. No se alteran esos módulos para ocultarlos.

## Configuración productiva y propuestas descartadas

No se cambió Nginx: ya comprime estáticos y conserva cache/headers; la API mantiene
su política de privacidad y gzip desactivado. No habilitar compresión de respuestas
sensibles indiscriminadamente. El empaquetado habitual no incluye caché de Angular
ni stats.json de diagnóstico. No se prepara ni publica un release en esta tarea.

Conservar presupuesto de conexiones por proceso: sumar todos los pools, identidades
técnicas y herramientas administrativas antes de dimensionar el servidor. El máximo
20 es una capacidad, no conexiones preabiertas; la señal observada muestra pocas
conexiones y sin cola. DB_ADMISSION_ENABLED sigue apagado; no se activa una
política por este ensayo. No aumentar max_connections ni reducir memoria de Node
arbitrariamente. Registrar métricas del servidor real antes de cambiar estos valores.

Descartados: caché/prebundle por la RAM observada; compresión/cache de API sensible;
cachés de saldos/permisos; aumentar conexiones; retrasar workers; quitar RLS o
validaciones; índices especulativos; nueva infraestructura; migraciones y refactors
financieros. Ninguna de esas opciones es necesaria para las tres mejoras conservadas.

## Continuidad y veredicto

**GO técnico local para los cambios conservados**, con verificaciones registradas
en PROJECT_STATE y el JSON de evidencia. **No certifica producción ni
reducción global de RAM/CPU**, ni capacidad de 50.000 solicitudes. El runtime local
sigue siendo propietario y el bloqueo jurídico del emisor representado continúa;
no se amplía ni se resuelve ese trabajo pendiente aquí.

Reproducir con Node 24/PG 17 del proyecto, secuencialmente para medición:

```sh
node frontend/scripts/bench-number-format.mjs
DOTENV_CONFIG_PATH=/dev/null DATABASE_URL=postgresql://build@127.0.0.1:1/build \
  JWT_SECRET=solo-para-compilar-no-es-un-secreto-real-0001 \
  node --import tsx tools/metrics-snapshot-bench.ts # desde backend/
node frontend/scripts/bench-development.mjs
bash deployment/tests/resource-efficiency-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/resource-efficiency-ui-local.test.sh
node deployment/tools/resource-observe-local.mjs --seconds 60 --pids PID_API,PID_UI,PID_PG --out /tmp/muestra.json
```

Para comparar una implementación anterior se admite un módulo copiado en un
directorio privado mediante FORMAT_BENCH_MODULE/METRICS_BENCH_MODULE; no cambiar el
working tree para alternar versiones. RESOURCE_EVIDENCE_DIR debe empezar por
/tmp/algocredito-resource-. Los resultados crudos privados de esta sesión están en
/tmp/algocredito-resource-20261025; no incluyen credenciales en el informe público.
El observador carga únicamente la conexión habitual local con consultas READ ONLY.
No detiene procesos existentes. Cada harness limpia solo sus procesos y base propios.

Archivos de producto modificados: backend/src/core/http/metrics.ts,
frontend/src/app/shared/format/number-format.ts y
frontend/src/app/features/notifications/application/notification-state.service.ts.
Pruebas y herramientas: sus specs, backend/tools/metrics-snapshot-bench.ts,
frontend/scripts/bench-number-format.mjs y bench-development.mjs,
frontend/e2e/resources/resources.e2e.ts, frontend/playwright.resources.config.ts,
deployment/tests/resource-efficiency-ui-local.test.sh y
deployment/tools/resource-observe-local.mjs. Contexto compartido: este documento,
PROJECT_STATE, TESTING, ARCHITECTURE y el
[JSON de evidencia y lista exacta de archivos](../deployment/reports/resource-efficiency-2026-10-26.json).
angular.json no tiene cambios netos. Datos/roles/.env y migraciones176 permanecen
intactos; no se aplica el upgrade nuevamente. Las limitaciones de medición anteriores
no requieren un cambio financiero ni infraestructura nueva para conservar estas mejoras.

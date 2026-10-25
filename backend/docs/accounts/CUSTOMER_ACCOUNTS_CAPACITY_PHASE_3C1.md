# Fase 3C.1 — arquitectura de escalabilidad y capacidad

Corte local del 24 de octubre de 2026. Versión, HEAD y estado operativo vigentes
en [PROJECT_STATE](../../../docs/PROJECT_STATE.md). Autorización: diagnóstico,
admisión, instrumentación y pruebas aisladas; no reglas financieras, producción,
Billing/AlgoBack, precios, migraciones, roles ni conexiones persistentes.

**Conclusión:** mecanismo de protección validado localmente, optativo y apagado por
defecto. **NO-GO para certificar 50,000 solicitudes concurrentes.** La mejora acota
colas y protege empresas frente a una empresa ruidosa; no crea capacidad de cómputo.
No se debe confundir rechazo más rápido con mayor throughput aceptado.

## 0. Cierre de la solicitud: evidencia vigente y límites

Este cierre completa el diagnóstico y las mejoras técnicas autorizadas. No cierra
el objetivo productivo de50,000 ni convierte los pendientes de infraestructura en
PASS. Los apartados1–9 conservan el corte inicial; esta sección sustituye su
conclusión de capacidad demostrada y el estado pausado del API, no borra evidencia.

### Fallos de transporte aislados de la aplicación

El control reproducible `backend/tools/capacity-transport-diagnostic.ts` no importa
AlgoCrédito ni usa PostgreSQL: HTTP mínimo, loopback y respuestas de5ms. Con fetch
sin preparación:100/100,228/500 y357/1,000; los rechazos fueron272/643 ECONNRESET.
Preparando1,000 conexiones con lotes16 antes de emitir los GET:1,000/1,000 respuestas,
425.36ms de preparación y77.62ms HTTP en ese control mínimo. No son cifras de negocio.
Se reproduce interferencia en el establecimiento masivo de conexiones del entorno;
no se ha probado el mecanismo exacto del kernel ni se afirma que cada reset previo
tenga idéntica causa. Esto impide atribuir aquellos resets únicamente a la API/SQL.

El harness conserva `CAPACITY_TRANSPORT=fetch` para reproducir el ensayo inicial;
ahora usa `prepared` por defecto. Solo se escalona el establecimiento TCP: luego
se lanzan todas las solicitudes HTTP del lote, sin reintentos ni cola monetaria.
La autenticación, DPoP, RLS, permisos, límites y cuerpos de las órdenes siguen
siendo reales. Son20 sesiones de propietarios sintéticos, no50,000 operadores
con roles/carteras diferentes; la matriz de permisos se prueba aparte. Se mide y publica aparte la preparación; la latencia de HTTP
siguiente **no incluye** abrir TCP, TLS ni red productiva. El control no demuestra
un SLO de conexiones nuevas. [Contrato de Agent](https://nodejs.org/docs/latest-v24.x/api/http.html#agentcreateconnectionoptions-callback).

### Comparación final: mismo checkpoint, tres políticas

20 empresas,5,000 clientes adicionales, schema173 desechable/runtime no dueño,
pool20 y PostgreSQL limitado a50. Una misma copia del checkpoint se restaura entre
cada variante. No se tocaron max_connections/configuración del servidor persistente.

| Variante | Admisiones simultáneas / tenant | Cola global / tenant | Espera máxima |
| --- | ---: | ---: | ---: |
| Sin admisión | pool20, sin gate | cola del pool |2s conexión |
| Piloto128 |16 /4|128 /8|500ms|
| Alternativa1024 |20 /4|1,024 /64|2s|

El tercer perfil se solicita con `CAPACITY_INCLUDE_TUNED=1`. Es una alternativa
medida, **no configuración aprobada ni activada en .env**. El opt-in de aplicación
sigue apagado y sus defaults no se cambiaron. No se reservan cuatro conexiones
para workers: raw pool.query y el importador siguen fuera del gate.

p95/p99 de respuestas **exitosas**, throughput de cada ráfaga:

| Variante | HTTP ofrecidas | Éxito/rechazo | p95/p99 ms | Éxitos/s |
| --- | ---: | ---: | ---: | ---: |
|Sin admisión|100|100/0|211.67/215.29|416.81|
|Sin admisión|500|500/0|772.48/787.15|591.56|
|Sin admisión|1000|1000/0|1343.92/1368.89|684.39|
|Piloto128|100|100/0|220.74/224.73|399.85|
|Piloto128|500|144/356|303.23/309.70|425.16|
|Piloto128|1000|144/856|372.26/375.78|355.34|
|Alternativa1024|100|100/0|264.53/266.07|345.43|
|Alternativa1024|500|500/0|757.73/775.79|599.62|
|Alternativa1024|1000|1000/0|1590.88/1615.77|586.32|

En el piloto, todos los rechazos de500/1,000 fueron503 QUEUE_FULL:356 y856.
No hubo errores de transporte en las tres variantes preparadas. El piloto128
es **NO-GO para admitir esas ráfagas sin rechazos**; el rechazo temprano no es
más capacidad. La alternativa1024 completó1,000 pero tampoco mejora por sí sola
el throughput respecto del pool sin admisión. Su beneficio probado es límite de
espera/cantidad y reparto, no multiplicar cómputo ni una conexión por HTTP.

Los1,000 HTTP estuvieron en vuelo en cliente y se observaron hasta1,000 activos
en el servidor. El pool fue20; el gate de la alternativa llegó a20, y el monitor
observó hasta22 conexiones totales con su conexión/importador. Una misma petición
puede usar varias transacciones secuenciales. La mezcla es25% por ruta (clientes, cuentas, saldo, reportes); el índice del
generador asigna una ruta fija a cada tenant, no toda la mezcla a cada uno.
Las lecturas HTTP también incluyen
escrituras de seguridad de sesiones/DPoP; no son un benchmark SQL puramente lector.

La preparación TCP de la ráfaga1,000 tardó476.44/466.79/453.36ms respectivamente;
p99 de handshake4.70/4.89/3.16ms, separados de HTTP. En el muestreo PG, el campo
histórico `peak.activeTransactions` cuenta sentencias activas incluidas las del
monitor: **no es conteo exacto de transacciones abiertas**. No usarlo como uno;
`longestXactSeconds`, pool y waiters aportan otras observaciones. No hubo delta de
deadlocks en ninguna etapa; el muestreo250ms puede omitir esperas breves.

Cola máxima observada del pool980 frente a1 en las dos políticas acotadas. Para
la alternativa, cola máxima/espera reciente de admisión están en el JSON, sin
presentar su traslado fuera del pool como desaparición de la espera total.
RSS API máximo336.80/305.52/320.28MB; generador146.94/179.14/150.84MB;
suma RSS PG1500.72/1258.59/1545.27MB, que duplica memoria compartida y no es PSS.
Ninguna etapa activó el corte de recursos. El Mac compartido no es infraestructura
productiva ni un entorno de medición libre de ruido.

Sostenido16 en vuelo/100ms think time/5s:696,707 y720 éxitos, cero errores;
p95 29.26/27.29/27.71ms. Sostenido4/100ms/30s:987,975 y983 éxitos, cero errores;
32.76/32.39/32.68 éxitos/s, p95 35.36/36.49/35.39ms. Son perfiles de demanda
cerrada y baja concurrencia, **no máximo throughput ni una prueba de larga duración**.
Se respetó el rate limit300/min/IP; la misma demanda sostenida con16 puede llegar
al límite por empresa/IP y no debe ensayarse elevándolo silenciosamente.

Ruido80+20:100/0;28/72;84/16. Todos los rechazos de las dos políticas pertenecen a
la empresa ruidosa; las20 consultas de las otras19 empresas pasaron. La etiqueta
global capacityAccepted continúa falsa en los perfiles con rechazos: el script
termina exit2, no oculta ese resultado como PASS. No prueba equidad de una flota.

### Integridad y pruebas del cierre

En **cada una** de las tres copias:20/20 depósitos,20/20 retiros,20/20 transferencias,
20/20 pagos de préstamos y20/20 aperturas;8 llamadas duplicadas de depósito con4
efectos. Balances exactos800/700 según el caso y conciliación RECONCILED en20 empresas;
las aperturas no cambian movimientos, asientos ni pagos. No se suman las etapas
como una sola ráfaga de operaciones monetarias. Los workers del API están apagados
en este perfil: sus ejecuciones funcionales de la semilla no son una medida de
capacidad combinada de intereses/débitos/reportes/HTTP.

Backend completo del cierre:1095 PASS/0 FAIL/215 SKIP (PG separado); build/tipos,
strict typecheck del harness, arquitectura5, render3 y contratos de despliegue PASS.
Runtime no dueño:1 PASS real de leases y contexto/RLS; pruebas de transporte2 PASS.
PostgreSQL completo RED del cierre: **1359 PASS /2 FAIL /0 SKIP**. Una comprobación
de concurrencia integrada y su suite contenedora esperaban REVERSED pero leían
NOTHING_DUE. La copia diagnóstica, sin alterar servicios ni la prueba canónica,
mostró dos ejecuciones del mandato: la de noviembre sin pago (NOTHING_DUE), y la
de octubre vinculada al pago, que pasó SUCCEEDED→REVERSED correctamente. El SELECT
sin vínculo al pago elegía la primera; es idéntico a HEAD antes de corregir
(SHA2569e1f5e5ab5b925205628b71b2f311d6ca07b4fbd3967d6d464233b9a4e68bc21).
No se observó un reverso financiero omitido en esa reproducción. El intercalado
manual/automático explica por qué unas corridas pasaban y otras ejercitaban el
assert. No se concluye que un PASS anterior garantice ausencia del defecto de prueba.

**Autorización específica recibida:** «Sí, corregir solo la selección de la prueba».
Única edición protegida: backend/test/postgres-customer-accounts-integration.test.ts,
SELECT por tenant+mandato+payment_id real y assert de que esa ejecución existe.
Se conservan REVERSED, ausencia de recobro, balances, conciliación y todas las
aserciones anteriores. Sin orden forzado para ocultar filas ni cambios de servicios,
SQL financiero, reglas, fixtures monetarios o migraciones. Se repite la suite completa:
**GREEN completo:1361 PASS /0 FAIL /0 SKIP**, incluidos P0/Financial E2E y
concurrencia. Tres repeticiones focales:14/14 cada una; se ejercitaron tanto
pago presencial como AUTO_DEBIT, comprobando REVERSED en el segundo caso.
La política de regresión es20/20, cola256 y10s para las barreras deterministas;
no intercambiarla con las políticas de capacidad.
Frontend verify:full1485 y Chromium3/WebKit1 de configuración fueron ejecutados
el mismo día en la tarea UX posterior al corte inicial; esa evidencia se conserva
en su [documento dueño](CUSTOMER_ACCOUNTS_CONFIGURATION_UX.md). No se repitió
verify:full en este cierre sin cambios de runtime frontend. La nueva ejecución del
recorrido principal de Cuentas detectó un sondeo del menú antes del montaje del
shell y selectores anteriores a UX (productos/estado/documento/débitos). Solo se
espera el montaje y se actualizan textos/selectores de presentación, incluidas
las dos coincidencias de la pestaña Productos; sin cambiar operaciones ni relajar
aserciones financieras. GREEN nuevo: recorrido principal de Cuentas Chromium3/3
(escritorio/tablet/móvil), WebKit1/1 (móvil), ambos con alternativa20/4/1024/64/2000.
Apertura presencial WebKit1/1 adicional valida el selector de Productos actualizado
sin efectos monetarios. El integral separado Chromium2/WebKit1 del corte inicial
no se mezcla con estos recuentos. RED de navegador conservado: menú fuera del
viewport por sondeo prematuro, coincidencia ambigua de Productos y etiqueta antigua
de débitos; se resolvieron en el driver de test, sin modificar UI runtime.

No se modificó código runtime/Financial Core en este cierre. Los ocho archivos
runtime de admisión/instrumentación coinciden con las huellas del corte inicial;
las nuevas mediciones utilizan esos mismos servicios. Se añadieron transporte
preparado/control mínimo y pruebas; se extendió el harness con30s y tercer perfil.
Después de medir se endureció únicamente la limpieza del harness si falla la
captura inicial o recibe una señal; no se cambiaron cargas, políticas ni resultados.

Readiness del API local **preexistente**:HTTP200, producto1.4.6/schema173/173.
Se consultó el endpoint de salud de solo lectura; no se arrancó, detuvo, migró ni
reconfiguró ese backend. La pausa registrada en el primer corte es histórica.
La base persistente no recibió datos sintéticos, migraciones ni cambios de roles.
Producción no consultada ni modificada.

### Veredicto y siguiente paso

- **GO local limitado**: admisión/leases/telemetría y harness reproducible.
- **GO de regresión financiera local**: RED documentado y corrección autorizada
  de selector; GREEN completo1361/1361, sin cambios de motores ni reglas.
- **Capacidad demostrada limitada**: ráfagas1,000 lecturas HTTP en20 empresas con
  TCP preparado; alternativa acotada20/4/1024/64/2000 y pool20. No1,000 monetarias.
- **NO-GO del SLO candidato más estricto** para esa ráfaga: p95 lectura supera500ms
  y p99 supera1s. El criterio auxiliar del harness de p99≤2s es más laxo y no
  equivale a aprobar el SLO del propietario.
- **NO-GO de50,000 y producción**:500 empresas no ensayadas;5,000/10,000/50,000
  NOT RUN por límite seguro; no generador externo, flota balanceada, carga monetaria
  combinada con workers, cardinalidad financiera productiva ni soak prolongado.
  Siguen pendientes rate limit distribuido, archivos compartidos y drenado Debian.
  No se publicó coste de infraestructura sin datos suficientes.

La entrega de diagnóstico/diseño/mejoras locales queda cerrada; los pendientes
anteriores son condiciones para una certificación de infraestructura futura,
no autorizaciones para desplegar ni para retirar controles. Próxima ejecución:
SLO/mezcla aprobados y entorno dedicado, dos APIs con presupuesto de conexiones,
medición por tenant y workers, progresión segura y conciliación. No activar el gate
mediante esta tarea ni prometer50,000 por haber completado el control mínimo HTTP.

[Evidencia final estructurada y huellas](../../../deployment/reports/accounts-capacity-phase3c1-close-2026-10-24.json).

## 1. Arquitectura actual y diagnóstico

Un proceso Express por servicio systemd; middleware de seguridad/rate limit,
JWT/DPoP/sesión/roles/sucursal y suscripción antes de los controladores. La sesión,
pruebas DPoP e idempotencias financieras se conservan en PostgreSQL. Cada proceso
comparte un pool `pg` entre peticiones y workers, máximo predeterminado20; el
importador regulatorio usa otro pool de máximo2, abierto bajo demanda. No se crea
un pool por empresa. Los workers arrancan dentro del proceso API tras sus guardas
de schema/seguridad; comparten recursos con HTTP.

Configuración existente: espera de conexión5s (el ensayo usa2s), sentencia15s,
lock5s, idle-in-transaction30s, work_mem16MB por operación, idle del pool30s.
No se aumentaron esos límites ni max_connections; el clúster desechable se limita
a50 conexiones y64MB de shared_buffers. No es configuración productiva recomendada.

La lectura de acquireClient/withTenant confirmó liberación en finally y descarte
de conexiones rotas; no se inventó una fuga no reproducida. La espera anterior
se acumulaba en la cola del pool sin límite de cantidad y sin equidad por empresa.
La autenticación también usa withTenant: limitar únicamente un controlador deja
esa fase sin protección. Una petición puede abrir varias transacciones secuenciales;
no equivale a una única conexión retenida durante toda su vida HTTP.

En el ensayo con1,000 peticiones: cola máxima del pool775, p95 reciente de adquisición
593.46ms, frente a p95 de transacción33.54ms y SQL observado5.77ms. Es evidencia de
espera importante por conexión, no una medición de SQL puro ni un plan de consultas
productivo. Con admisión: cola máxima1, adquisición p95 0.38ms, espera trasladada a
una cola **acotada** cuyo p95 reciente fue144.80ms; solicitudes excedentes recibieron
503. No se eliminó trabajo financiero ni autenticación para conseguir esas cifras.

Las ráfagas500/1,000 también produjeron ECONNRESET (y EPIPE en una corrida preliminar)
en el transporte del generador al API. No son timeouts de PostgreSQL ni fallos
contables. El origen TCP exacto no está demostrado; falta contrastar generador,
keep-alive, cola de aceptación y proxy desde otro equipo con trazas apropiadas.
No atribuir esos errores al motor financiero ni inferir capacidad de producción.

No se eliminaron consultas de autorización por supuesta redundancia. La consolidación
previa de autenticación ya existe; cachear sesión/permisos/saldos sin invalidación
verificable reduciría seguridad o frescura y queda fuera de esta optimización.

## 2. Modelo de concurrencia

| Magnitud | Significado |
| --- | --- |
| Usuarios concurrentes | Personas con sesión abierta; pueden estar leyendo o inactivas |
| HTTP simultáneas | Solicitudes emitidas y todavía sin respuesta; incluyen esperas |
| Monetarias simultáneas | Intenciones financieras atendidas; no todas contabilizan a la vez |
| Transacciones activas | BEGIN/COMMIT en curso; pueden esperar bloqueos o CPU |
| Espera | En cliente/transporte, admisión, pool o PostgreSQL; medirlas por separado |

50,000 HTTP no exige50,000 conexiones. En régimen estable C≈λ×W:50,000 usuarios
que emiten0.1 petición/s ofrecen5,000 req/s; con0.2s de respuesta representan
aproximadamente1,000 solicitudes en vuelo, no50,000. Son ejemplos aritméticos,
no resultados del producto. Drenar una ráfaga de50,000 en2s exigiría al menos
25,000 respuestas exitosas/s durante ese intervalo; todavía no está demostrado.

### Matriz de carga y recursos compartidos

| Clase | Flujo | Perfil candidato y bloqueo relevante |
| --- | --- | --- |
| Lectura | Clientes/búsqueda | Paginación e identidad reales; volumen por tenant, no solo filas vacías |
| Lectura | Listado de cuentas | Producto/estado/sucursal y permisos; no escribe saldos |
| Lectura | Saldo | Subledger/holds; nunca cachear como autoridad monetaria |
| Escritura no monetaria | Apertura | Reserva cupo/solicitud/idempotencia; sin efectivo ni asiento |
| Monetaria | Depósito/retiro | Jornada, denominaciones/CJ-EG, período, MOV y cuenta |
| Monetaria | Transferencia | Período, MOV exclusivo, cuentas en UUID determinista |
| Monetaria | Pago/principal desde cuenta | Préstamo, período, MOV, cuenta; intención vigente y REC |
| Worker monetario | Autodébito | Ejecución/mandato + mismo motor del pago; SKIP LOCKED |
| Worker monetario | Intereses | Devengo por cuenta/período; acreditación añade MOV, sin efectivo |
| Lectura pesada | Reportes | Cardinalidad, joins, memoria/temp; no tratarlos como GET trivial |

MOV/CJ/EG/REC son módulos distintos. Compartir tenant/MOV, cuenta, préstamo o
jornada puede serializar; tenants distintos no comparten el namespace de numeración.
Un cierre espera a los escritores del período. Espera normal no equivale a40P01.
[Mapa financiero existente](CUSTOMER_ACCOUNTS_CONCURRENCY_3A01.md) conservado íntegro.

Modelo productivo por validar: mezcla nominal60% consultas clientes/cuentas,
20% saldos,10% aperturas y operaciones monetarias,10% reportes; ventanas separadas
para trabajos y ráfagas. Distribuciones uniforme,80/20 y una empresa ruidosa;
cuentas/préstamos distintos frente a una misma cuenta/jornada. Estos porcentajes
son **candidatos**, no demanda observada ni SLO aprobado. En el ensayo de lectura
se utilizó25% de cada una de cuatro rutas, no esa mezcla nominal futura.

## 3. Optimización implementada

```mermaid
flowchart LR
  H[HTTP y controles existentes] --> A[withTenant: admisión opcional]
  W[Workers existentes] --> A
  A --> Q[Cola acotada por empresa]
  Q --> P[Pool existente]
  P --> T[BEGIN y contexto RLS local]
  T --> F[Servicios financieros existentes]
  F --> C[COMMIT o ROLLBACK]
  C --> R[Devolver cliente y permiso]
  A --> B[503 con Retry-After si excede límites]
```

`FairDatabaseAdmission` admite antes de pool.connect, mantiene límites globales y
por tenant, y rota entre empresas elegibles. No retiene una conexión mientras
espera admisión. El tenant procede de argumentos internos de withTenant/contexto
del worker; en autenticación procede del JWT verificado criptográficamente antes
de las comprobaciones de sesión en la base. Nunca se toma de headers/body.

El permiso dura hasta client.release, no hasta cerrar el socket HTTP. Un aborto
solo cancela la espera pendiente; no cancela consultas/transacciones ya admitidas.
La liberación es idempotente; timeout/cancelación/fallo de pool no deja permisos
retenidos. Las estructuras de tenants se eliminan al vaciarse: memoria proporcional
a activos+cola, no a todas las empresas históricas.

Respuestas503 específicas: DATABASE_QUEUE_FULL, DATABASE_TENANT_BUSY,
DATABASE_QUEUE_TIMEOUT y DATABASE_REQUEST_ABORTED, con Retry-After1s y mensaje
comprensible. La llamada sigue siendo síncrona: no202, no servicio de cola nuevo,
no garantía de durabilidad en memoria. Un fallo en una consulta posterior al COMMIT
puede dejar una respuesta incierta, igual que una caída de conexión: se conserva
la clave idempotente/intención y se comprueba/reintenta la misma operación; jamás
se deduce «no se cobró» por recibir503 ni se genera otra orden automáticamente.

Configuración piloto ensayada: pool20, admisión16, máximo4 adquiridos por tenant,
cola128 global/8 por tenant y espera500ms. DB_ADMISSION_ENABLED=false por defecto.
Los valores son **por proceso**, no cupos comerciales ni límites distribuidos.
El máximo activo efectivo nunca supera DB_POOL_MAX. El template de despliegue y
.env.example documentan el opt-in; no se cambió .env persistente. Una primera
calibración con cola64 rechazaba20/100: se aumentó a128 y se volvió a medir.

**Cobertura limitada:** las llamadas directas pool.query y el pool regulatorio
no pasan por este gate. Comparten el presupuesto real de PostgreSQL y se deben
seguir supervisando; el gate no reserva de forma estricta cuatro conexiones para
workers, no limita todo socket HTTP ni evita saturación de CPU antes del SQL.
No se modificaron esas rutas globales/Billing para ampliar silenciosamente el alcance.

Observabilidad nueva en `/api/operations/metrics`, con `audit.view` intacto:
cola/picos/admisión/rechazos agregados sin IDs de tenant, adquisición, transacciones,
SQL observado, CPU del proceso y máximo HTTP activo. Muestras recientes acotadas512;
no son percentiles de toda la vida. SQL incluye red y espera de bloqueos y solo
consultas del wrapper transaccional; no incluye todos los pool.query ni mide
exclusivamente CPU SQL. Los cierres HTTP incompletos se cuentan una sola vez como
499 para que active no quede inflado; no implican cancelar dinero.

## 4. Prueba reproducible y seguridad del entorno

`deployment/tests/accounts-capacity-local.test.sh` restaura baseline comprobado,
crea runtime no dueño/NOBYPASSRLS e importador regulatorio separados y reutiliza
la semilla canónica de Cuentas/Clientes/Caja/Préstamos. Usa20 empresas,250 clientes
sintéticos adicionales por empresa (5,000 adicionales) y las cuentas/préstamos/
asientos canónicos, cuya cardinalidad sigue siendo pequeña. Autorizaciones de
prueba firmadas solo en ese clúster; sin llamadas a proveedores externos.

Login real, DPoP por petición, nonce, sesión, RBAC, RLS, suscripción y rate limits
vigentes. Se modela una IP por empresa tras un proxy loopback confiable; no se
elevó ningún límite. No representa una NAT compartida: ese escenario puede recibir
429 y debe ensayarse aparte. El generador/API/PG están en el mismo Mac8GB/8CPU,
no en infraestructura productiva ni con latencia de red real.

Antes/después usan el mismo código instrumentado y el mismo checkpoint sintético,
restaurado entre procesos; cambia solo el opt-in de admisión. No se restauró la
base persistente. Node heap384MB API/256MB generador, pool20 y PostgreSQL50;
parada de etapas posteriores si API RSS>650MB, generador>400MB o suma RSS PG>1800MB.
Esta última suma duplica memoria compartida: no es RAM física única. Muestreo250ms
puede omitir bloqueos breves. CPU API usa delta process.cpuUsage; PG aproxima delta
de tiempo CPU de sus procesos con ps. No se hizo tuning global del Mac.

Ráfagas100/500/1,000; sostenido5s de hasta16 peticiones en vuelo con100ms de think
time, no un máximo de throughput; prueba80 peticiones de una empresa +20 de otras19.
Operaciones reales:20 depósitos,20 retiros,20 transferencias,20 pagos desde cuentas,
20 solicitudes de apertura y8 llamadas duplicadas a4 depósitos. El límite local
del harness es1,000:5,000/10,000/50,000 quedan NOT RUN, no PASS sintético.

Se guardan éxito/rechazo y causa, latencias separadas, throughput aceptado, reparto
por tenant, pool, adquisición, SQL observado, CPU/RSS, esperas/contadores de deadlock.
No se guardan tokens, contraseñas, cuerpos de clientes ni SQL con parámetros.
El harness devuelve **exit2** si los criterios candidatos fallan; contabilizar
respuestas no equivale a PASS. Un fallo de integridad es fatal y detiene el ensayo.

## 5. Medición del corte inicial con volumen

Cifras del corte inicial con transporte fetch, conservadas como evidencia histórica;
la sección0 contiene la última corrida preparada, sin seleccionar el mejor resultado.
Evidencia estructurada enlazada al cierre. p95/p99 siguientes son **solo éxitos**:

| Ráfaga | Sin gate éxito/rechazo | p95/p99 ms | Con gate éxito/rechazo | p95/p99 ms |
| --- | ---: | ---: | ---: | ---: |
|100|100/0|216.46/220.53|100/0|226.11/230.58|
|500|386/114|644.93/656.76|183/317|343.85/353.90|
|1,000|795/205|1168.85/1182.01|173/827|385.27/400.09|

Con gate,500:155 ECONNRESET +159 QUEUE_FULL +3 TENANT_BUSY. Con gate,1,000:
251 ECONNRESET +572 QUEUE_FULL +4 TENANT_BUSY. Sin gate, los fallos de esas etapas
fueron ECONNRESET. Ninguna de esas ráfagas grandes cumple aceptación.

p95/p99 de **errores**:500 sin gate34.55/34.69ms y con gate155.89/181.33ms;
1,000 sin gate43.65/43.89ms y con gate196.34/229.56ms. No mezclar estos percentiles
con los exitosos para anunciar una latencia mejor.

Sostenido:675/0 vs695/0 en unos5.1s,132.18 vs136.75 req/s aceptadas;
p95 29.88 vs27.72ms, p99 34.88 vs35.56ms. No es un techo demostrado de throughput.
Empresa ruidosa:100/0 frente a32/68; las20 solicitudes de las otras19 empresas
pasaron en ambas variantes. Los68 rechazos fueron de la ruidosa; no prueba equidad
absoluta ni una política distribuida entre réplicas.

Monetarias, cada fase20/0: depósito p95 244.74→232.26ms; retiro176.65→168.71;
transferencia188.85→149.12; pago de préstamo231.33→228.09. Apertura20/0,53.32→57.56.
Duplicados8 respuestas/4 efectos nuevos. No sumar estos lotes como si fueran una
única ráfaga100 ni extrapolar desde cuentas/préstamos de poca cardinalidad.

Pool:775→1 peticiones en cola máxima; conexiones de aplicación nunca sobre20,
observadas totales hasta22/21 con monitor/importador. API RSS máximo334.23→271.02MB;
generador184.31/188.13MB; suma RSS PG1397.11/1202.02MB (no PSS). En ráfaga1,000,
CPU API aproximada90.3%/86.7% de un núcleo y PG4.88s/1.08s de CPU acumulada entre
procesos. El segundo trabajo procesa muchas menos solicitudes: **no equivale a
optimización del coste por operación**. No se disparó el corte por recursos.
Contador de deadlocks: delta0; el muestreo no observó esperas Lock, sin garantía
sobre esperas breves. Las corridas anteriores sin volumen/calibración se conservan
como diagnóstico, no sustituyen esta evidencia final ni son promedios comparables.

## 6. Integridad y regresiones

Después de cada variante se verificaron balances exactos, único efecto por clave
de depósitos duplicados y conciliación RECONCILED en las20 empresas. Las solicitudes
de apertura no cambiaron los conteos de movimientos, asientos ni pagos. Movimientos,
CJ/EG/MOV/REC, roles, declaraciones, condiciones y motores financieros son los
canónicos. No se cambió orden de locks ni SQL de negocio.

RED real: clase de admisión inexistente; GREEN3 unitarios de límites/equidad/
timeout/cancelación/liberación. Otro unitario comprueba HTTP desconectado sin doble
conteo. Prueba PG no dueño: aborto de socket no libera cliente vivo, espera vence,
cliente se devuelve, contexto tenant A/B no se fuga entre transacciones.

PostgreSQL completo con gate activado:1361 PASS/0 FAIL/0 SKIP, P0/Financial E2E y
matriz de concurrencia incluidos. Para no confundir las barreras deterministas con
un ensayo de saturación, esa suite usa admisión20/20, cola256 y espera10s. La carga
HTTP y los navegadores usan la política piloto16/4/128/8/500ms. Son validaciones
distintas y no se intercambian sus cifras.

Backend1092 PASS/215 SKIP; los PG se ejecutan por separado. Build/tipos y arquitectura5
PASS, contratos de despliegue y render del fragmento de configuración3 PASS.
Chromium integral2/WebKit1 PASS con gate piloto activado. Frontend verify:full
NOT RUN en esta fase (sin cambios de frontend); último1483 pertenece a3C, no a esta
nueva ejecución. No se cambió Empleados ni se relajaron aserciones financieras.

## 7. Escalamiento horizontal

| Aspecto | Estado/evidencia y requisito |
| --- | --- |
| Sesiones/DPoP | Persistidas en PostgreSQL; claves/issuer/audience/origen y reloj deben coincidir entre réplicas. No se ensayó failover HTTP entre dos procesos en esta fase |
| Idempotencia | Constraints/locks compartidos; financieros con dos workers probados en PG, no certificado con balanceador productivo |
| Workers | Jobs/outbox usan SKIP LOCKED; intereses/débitos revalidan y usan unicidad. Cada API inicia sus workers: multiplicar réplicas duplica barridos; separar/presupuestar su ejecución antes de autoscalar |
| Rate limit | Mapas en memoria por proceso. N réplicas pueden multiplicar el límite efectivo: falta un límite compartido en el ingreso o diseño distribuido equivalente, sin retirar el actual |
| Admisión | Por instancia; no mutex ni equidad global. Reparto del balanceador debe considerarlo |
| Archivos | FILE_STORAGE_ROOT local; múltiples hosts requieren almacenamiento coherente/compartido y validar permisos, análisis y descargas |
| Proxy/DPoP | Nginx actual usa upstream loopback; no ampliar trust proxy por comodidad. Validar URI canónica/headers en la topología real |
| Cierre | Señal cooperativa existente espera trabajo en vuelo; nueva cola no aborta transacciones. Ensayo systemd/LB/drenado en Debian pendiente |

Presupuesto, nunca una conexión por HTTP: **N×(P+R)+W+O+H≤C**, donde P es pool
API, R pool regulatorio (máximo2), W pools de workers separados si se introducen,
O monitor/mantenimiento y H reserva administrativa; hoy workers comparten P.
Ejemplo aritmético con C100, O6 y H10:2 réplicas P20/R2 consumen60 presupuestadas;
4 consumirían104, incompatible.4 réplicas P10/R2 consumirían64. No se propone
cambiar max_connections ni se afirma que esos tamaños rindan el objetivo.

Arquitectura candidata: balanceador con TLS/admisión/límites compartidos, APIs con
pools pequeños presupuestados, workers coordinados según contratos existentes,
PostgreSQL no dueño/runtime y observabilidad independiente. Primera prueba: dos
instancias y generador externo con datos restaurados, sin autoscaling ilimitado.
No instalar nuevos componentes ni habilitar una cola monetaria asíncrona.

### PgBouncer

Pool de sesión conserva afinidad y es candidato operativo, pero no multiplica
capacidad SQL por sí solo. Pool transaccional devuelve el servidor al COMMIT y no
conserva locks de sesión; el repositorio usa esos locks en retención y en
withOperationLock de AlgoBack, incluso alrededor de HTTP externo. Por eso no es un
cambio transparente. El contexto RLS SET LOCAL dentro de BEGIN y los locks xact
son una base compatible, pero no bastan para certificar el conjunto. Pool de
sentencia no admite las transacciones requeridas. [Mapa oficial de funciones](https://www.pgbouncer.org/features.html).

También se deben ensayar parámetros de arranque (work_mem/options, timeouts),
recuperación, TLS y planes preparados. No se encontraron consultas con nombre
preparado en los caminos revisados; el soporte de planes de protocolo requiere
configuración max_prepared_statements y no equivale a SQL PREPARE/DEALLOCATE.
No ignorar parámetros de arranque para hacer que conecte, perdiendo sus controles.
[Configuración oficial](https://www.pgbouncer.org/config.html),
[pool por flota en node-postgres](https://node-postgres.com/guides/pool-sizing).
Nada de PgBouncer fue instalado, modificado ni certificado aquí.

## 8. SLO candidatos y plan de validación

**Requieren decisión del propietario.** No son promesas ni cambios de negocio:

- Nominal: lecturas p95≤500ms/p99≤1s; operaciones monetarias p95≤1s/p99≤2s.
- Errores técnicos inesperados≤0.1%; rechazos de capacidad nominal≤0.1%.
  Negativas legales/financieras esperadas se clasifican aparte, nunca se ocultan.
- Ráfagas declaradas de1s/10s/60s; medir recuperación de cola y latencia posterior.
  Sin reintentos automáticos que amplifiquen la carga o cambien intención.
- Regresión financiera:0 diferencias, sobregiros, duplicados o efectos parciales;
  PAYMENT_INTENT_STALE intacto. Esta condición no se negocia por throughput.
- Probar500 tenants, datos/roles/ramas diversos, demanda uniforme y80/20, cuentas
  calientes y préstamos independientes. Separar carga de workers/reportes.

Secuencia: aprobar SLO/cardinalidad/mezcla; reproducir en generador separado;
1 y2 APIs con presupuesto fijo;100→500→1,000 y solo con recursos seguros
5,000→10,000→50,000; cargas sostenidas más largas y restauración/conciliación;
validar tasa global, almacenamiento y drenado. Un error de integridad detiene
el ensayo; rechazo masivo nunca se convierte en PASS por terminar el harness.

No hay datos suficientes para cotizar proveedor, región, tamaño productivo ni
coste operativo. Faltan volumen real, retención, RPO/RTO, red y SLO aprobado.
Las mediciones de un Mac no justifican comprar un servidor concreto. Dimensionar
API, PostgreSQL, almacenamiento, backups y vigilancia como presupuesto conjunto.

## 9. Archivos, límites y veredicto

Implementación de esta fase: core/database/admission.ts y timing.ts; connection.ts
solo adquisición/liberación/medición, sin cambiar BEGIN/COMMIT/ROLLBACK/contexto;
core/http/metrics.ts y request-context.ts; app.ts y error.middleware.ts para
cancelar espera y presentar503; environment.ts/.env.example/template e inventario
Ansible. Pruebas database-admission, http-metrics-lifecycle y helper PG runtime;
fixture canónico con modo de capacidad/reutilización (modo UI habitual intacto),
tools/capacity-http.ts, harness local y prueba del render. Documentos compartidos
y evidencia de esta fase. Working tree previo3B/3C/sidebar preservado.

No migración, nueva dependencia, cambio de producto, Financial Core/Billing/AlgoBack,
instalación, commit/push/tag/deploy. Base persistente solo consultada en READ ONLY.
El watcher local preexistente se detuvo deliberadamente antes de editar para evitar
reinicios de workers sobre esa base; no se reanuda como parte del ensayo aislado.
Readiness200/173 fue observado antes de la pausa; los procesos de pruebas usaron
su propio schema173. No presentar el API persistente pausado como disponible.

**GO local limitado**: admisión acotada, seguridad de leases, telemetría y regresión
financiera. **NO-GO de rendimiento objetivo y NO READY FOR PRODUCTION**:50,000 HTTP
no ensayadas,500/1,000 no aceptadas, reinicios/failover/rate limit distribuido,
almacenamiento, vigilancia y recuperación productiva siguen pendientes. Las
pruebas de workers/intereses aseguran corrección, no capacidad monetaria500×100.


## Reproducción y evidencia

[Evidencia estructurada, medidas por tenant y SHA-256](../../../deployment/reports/accounts-capacity-phase3c1-2026-10-24.json).
Logs privados temporales en /tmp/algocredito-phase3c1. No son un release ni una
certificación de infraestructura productiva. Comandos desde la raíz:

```bash
# Mac: herramientas ya existentes; no modifica .env ni la base algocredito.
PATH="/Library/PostgreSQL/17/bin:/opt/homebrew/bin:$PATH" /opt/homebrew/bin/bash deployment/tests/accounts-capacity-local.test.sh
# El directorio de evidencia se imprime; exit2 corresponde a NO-GO de capacidad.
bash deployment/tests/accounts-hardening-local.test.sh
# backend/: npm run test:build; npm run build; npm run test:architecture
```

La configuración fuente queda apagada; una activación futura debe fijar explícitamente
los seis DB_ADMISSION_* del piloto aprobado (y su presupuesto por instancia) mediante
el flujo habitual de configuración. No modificar ahora roles/conexión persistentes.
La indicación de reanudar el API pertenecía al corte inicial. Al cierre posterior
se observó su proceso preexistente y readiness200/173; no se inició ni se detuvo
en la continuación. No reiniciar workers persistentes como parte de un benchmark.

### Reproducción del cierre

```bash
# Desde backend/: control HTTP sin aplicación ni PostgreSQL
APP_TEST_DISPOSABLE_DATABASE=1 node --import tsx tools/capacity-transport-diagnostic.ts
# Desde raíz: tres políticas sobre el mismo checkpoint desechable
CAPACITY_INCLUDE_TUNED=1 PATH="/Library/PostgreSQL/17/bin:/opt/homebrew/bin:$PATH" /opt/homebrew/bin/bash deployment/tests/accounts-capacity-local.test.sh
# Para reproducir el transporte inicial: CAPACITY_TRANSPORT=fetch (contar todos los errores)
```

El control mínimo completado no certifica la API. El cierre guarda evidencia en
/tmp/algocredito-phase3c1-close; datos/copias/credenciales del clúster se eliminan
al terminar. Las huellas de los JSON públicos de resultados permiten detectar
alteraciones sin exponer contraseñas ni tokens.

### Archivos adicionales del cierre

- backend/tools/capacity-transport.ts y capacity-transport-diagnostic.ts;
  extensión de capacity-http.ts y del harness local existente.
- backend/test/capacity-transport.test.ts (2 casos).
- backend/test/postgres-customer-accounts-integration.test.ts: solo selector
  autorizado y assert de vínculo al pago, con RED/GREEN completo.
- frontend/e2e/accounts/accounts.e2e.ts y accounts-opening/opening.e2e.ts: esperar
  shell y seleccionar textos actuales sin ambigüedad; ninguna aserción monetaria
  retirada ni modificada.
- Informe/evidencia del cierre y contexto compartido PROJECT_STATE, TESTING,
  ARCHITECTURE e inventario de alcance protegido.

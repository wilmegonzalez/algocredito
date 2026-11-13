# Apertura de cuentas y revisión de cumplimiento — rediseño UX, 2026-11-12

## Alcance y estado

GO técnico local del cambio de presentación y coherencia de acciones. Solo frontend:
sin backend, API, RBAC/RLS, segregación de funciones, Financial Core, migraciones,
baselines ni versión. Preparar y aprobar siguen siendo personas distintas; no se
añadieron requisitos regulatorios, comprobaciones externas ni políticas.

## Qué cambió

**Solicitud de apertura** (`accounts.page.html/ts/scss`)
- Tres pasos compactos: Titular → Producto → Solicitud.
- Buscador y resultados son bloques sucesivos (antes se superponían): lista de selección
  con nombre y documento, estado vacío junto al buscador («No hay clientes aprobados…»)
  en vez de un error al pie del modal.
- Al elegir al titular la lista se reemplaza por su ficha con «Cambiar», que conserva los
  resultados. Se retiró el botón redundante «Revisar requisitos» (la comprobación es automática).
- Requisitos pendientes como lista accionable por producto; las acciones solo se ofrecen a
  quien tiene el permiso y, si no, se dice quién lo completa. Al volver a la ventana con
  requisitos pendientes el estado se vuelve a comprobar solo.
- El botón de envío explica por qué está inactivo (`openingSubmitHint`).
- Condiciones del producto en un resumen de 4 datos; textos largos recortados.

**Revisión de cumplimiento** (`compliance-reviews.page.ts`, `client-accounts-panel.*`)
- Bandeja y expediente en dos columnas (≥1100 px): lista con riesgo y «preparada por ti»,
  fila seleccionada resaltada; apilado en tableta/móvil. Un solo bloque de búsqueda/actualización.
- Expediente por secciones: estado → **siguiente paso con una acción principal** → veredicto
  (riesgo, debida diligencia, persona expuesta) → datos del perfil → evaluación → decisión del
  revisor → documentos y evidencias → historial plegado → formulario agrupado en
  Perfil / Evaluación de riesgo / Evidencia.
- Acción principal por estado: sin perfil, devuelto o vencido → preparar; pendiente y revisable
  → aprobar/devolver; pendiente sin permiso o preparada por uno mismo → explicación; vigente →
  solo informativo.
- Se retiraron las 12 tarjetas repetidas, el enlace a la bandeja cuando ya se está en ella y
  el título duplicado del cliente.

**Permisos y mensajes**
- Quien no administra usuarios (`team.manage`) no recibe instrucciones ni enlaces para asignar
  permisos: ve «queda en espera de una persona habilitada». Solo quien administra ve el detalle
  de requisitos del revisor y «Gestionar usuarios y permisos».
- El estado de revisión se refresca solo al volver a la ventana.

## Capacidades no implementadas (documentadas, sin desarrollar)
- Documentos y evidencias: se listan los documentos de identidad vigentes y se enlaza al
  expediente; no hay visor embebido ni carga de otras evidencias de debida diligencia.
- No existe verificación automática contra listas (PEP/sanciones): la persona documenta su
  verificación en la evaluación, como ya definía el flujo.

## Pruebas (local)
- Unitarias: accounts/customers 282/282; suite completa 1800/1800; `verify` (tipos, spec,
  contrato de entitlements, arquitectura 670 archivos) PASS. Nuevas: búsqueda vacía/cambiar
  titular, explicación del envío, acción principal por estado, revisor ausente con y sin
  `team.manage`.
- E2E `accounts-opening` (recorrido cliente → socio → documento → cumplimiento → revisión
  independiente → apertura → aprobación independiente): Chromium escritorio/tableta/móvil 6/6,
  WebKit móvil 2/2. Verifica no solapamiento buscador/resultados y ausencia de desbordamiento.
  Se actualizaron selectores del test (`check()`→`click()`: la lista se reemplaza por la ficha).
- Pendiente previo ajeno: `e2e/accounts/accounts.e2e.ts` falla en HEAD antes del tramo de
  apertura (`.accounts-filters select` ambiguo y alineación de «Buscar» por el filtro de
  inactividad). No se modificó más que `.check()`→`.click()` en sus dos selecciones de titular.
- Límites: temas claro/oscuro verificados visualmente solo en la captura existente del panel
  del cliente; las vistas nuevas se revisaron en claro. Firefox, Windows/Edge y lectores de
  pantalla reales no ejecutados.


## Corrección posterior: bandeja estándar y vista de detalle — 2026-11-12

La estructura de dos columnas se sustituyó por el patrón del resto del producto. Solo frontend; sin cambios de
API, reglas KYC, RBAC/RLS, segregación, Financial Core, migraciones ni versión.

- **Bandeja** (`/clientes/cumplimiento`): cabecera con enlace «Clientes», búsqueda con selector «Por página»
  (10/20/50), tabla `data-table` en `table-wrap` con columnas Cliente, Riesgo, Estado, Preparada, Responsable y
  acción, `app-pagination-bar`, estados de carga (skeleton), vacío, sin resultados y error con «Reintentar».
  Paginación y búsqueda **en el servidor** (`search`, `page`, `pageSize`); una respuesta tardía no pisa a la actual.
- **Detalle** (`/clientes/cumplimiento/:clienteId`, vista propia con «Bandeja de revisión» y «Ver ficha del
  cliente»): estado y siguiente acción → evaluación de riesgo y debida diligencia → información del cliente →
  revisión y decisión → documentos y evidencias → historial plegado. `?cliente=` válido redirige al detalle.
- **Acciones**: «Revisar» (principal) solo si la persona tiene `clients.compliance.review` y no preparó la
  evaluación; si no, «Consultar» (secundaria). Nunca se ofrece aprobar una evaluación propia. Se eliminó
  «Gestionar usuarios y permisos» del flujo de cumplimiento para todos; sin otro revisor solo se informa el estado.
- Contexto de apertura (`accountOpeningToken`) y retorno a la apertura se conservan entre bandeja y detalle.

### Filtros que el API actual no permite (no implementados)
`GET /clients/compliance-reviews` es estricto: solo `search`, `page` y `pageSize` (máx. 50), orden fijo por fecha
de preparación y solo evaluaciones pendientes; no devuelve sucursal. Por eso **no** hay filtros por estado
(todas son «Pendiente de revisión»), riesgo, sucursal ni responsable, ni columnas ordenables: filtrarlos en el
navegador sería parcial e incorrecto con miles de expedientes. Requiere decisión: autorizar una extensión aditiva y
de solo lectura del endpoint (parámetros opcionales `risk`, `preparedBy`, `branchId`, `sort`).

### Pruebas
Unitarias 1809/1809 (nuevo `compliance-reviews.spec.ts`: parámetros al servidor, tabla, acción Revisar/Consultar,
carga/vacío/error, respuesta tardía, `?cliente=`, detalle sin acceso a usuarios), `verify` PASS (672 archivos).
E2E `accounts-opening`: Chromium 9/9 (escritorio/tableta/móvil) y WebKit móvil 3/3, con una prueba de **240
expedientes simulados** (API simulado solo en esa prueba) que verifica página, tamaño de página y búsqueda enviados
al servidor y ausencia de desbordamiento. Defecto corregido: el texto `visually-hidden` de la columna «Acciones»
ensanchaba la página en móvil; la tabla ahora contiene su posicionamiento. No ejecutado: Firefox, Windows/Edge,
lector de pantalla; temas claro/oscuro revisados en capturas de la bandeja.


## Filtros y orden de la bandeja — 2026-11-12 (endpoint ampliado con autorización expresa)

`GET /clients/compliance-reviews` sigue siendo de solo lectura y compatible: las solicitudes con `search`, `page` y
`pageSize` funcionan igual y la forma anterior de cada fila se conserva. Se añaden parámetros **opcionales y validados**
(esquema estricto: cualquier otro se rechaza):

| Parámetro | Valores | Efecto |
|---|---|---|
| `risk` | `LOW`, `MEDIUM`, `HIGH` | riesgo de la evaluación pendiente |
| `branchId` | UUID | sucursal del cliente (`servicing` o, si no hay, `origin`); se valida con `assertAuthorizedBranch` (403 si no está autorizada) |
| `preparedBy` | UUID | quien registró la versión pendiente |
| `sort` | `preparedAt` (por omisión), `client`, `risk`, `preparedBy`, `branch` | lista permitida; nunca se interpola texto del cliente |
| `order` | `asc` (por omisión), `desc` | el desempate siempre es la fecha de preparación ascendente |

La respuesta añade por fila `preparedById`, `branchId` y `branchName`, y los campos `sort`, `order` y
`filters: {preparers, branches}` (opciones calculadas en PostgreSQL sobre lo pendiente **dentro del alcance**, sin aplicar
los filtros elegidos). Búsqueda, filtros, orden y paginación ocurren en una consulta con `LIMIT/OFFSET`.

**Alcance.** Los filtros solo estrechan: empresa, RLS de sucursal y cartera asignada se aplican siempre; pedir una sucursal
no autorizada da 403 y un preparador de otra empresa devuelve cero filas y ninguna opción ajena. La bandeja sigue limitada
a evaluaciones **pendientes** (sin ampliar estados).

**Preparador, no responsable.** El sistema no almacena asignación de revisor ni «responsable» de un expediente pendiente;
solo quién preparó la versión. Por eso la columna pasó a «PREPARADO POR» y no se muestra información de asignación.
No existe, y no se inventó, filtro por revisor ni por estado (todas las filas son «Pendiente de revisión»).

**Interfaz.** Los mismos controles de filtro de Auditoría/Supervisión, selector «Por página», encabezados ordenables
(`aria-sort`, botón con teclado), columna y filtro «Sucursal» solo con más de una sucursal con pendientes, y «Preparado por»
solo con más de un preparador. Un filtro devuelve a la primera página; «Restablecer» limpia búsqueda, filtros y orden.

### Pruebas
- PostgreSQL (rol de runtime, RLS real) `postgres-compliance-queue-filters.test.ts`: 3000 expedientes sintéticos
  y un modelo independiente; combinaciones de filtros, cinco órdenes en ambos sentidos con páginas intermedias y
  recorrido completo, validación de la lista permitida, alcance por sucursal, cartera asignada y otra empresa, y versión nueva.
  Tras la carga masiva se ejecuta `ANALYZE` (como el autovacuum en una base real): sin estadísticas la primera consulta
  tardaba ~3,7 s; con ellas, ~7 ms por consulta.
- Unitarias del frontend y E2E con una bandeja de 240 expedientes (API simulado solo allí) y el recorrido real.

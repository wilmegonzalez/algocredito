# Gestión de cartera — selección progresiva y asignación guiada

Cierre local: 2026-11-08. **GO técnico local de UX/UI; no certifica producción.**

## Diagnóstico y recorrido conservado

El módulo ya tenía cuatro etapas válidas: Selección, Resultados, Asignación e
Historial. El problema era la presentación simultánea de los 32 campos de
criterios, siete listas múltiples nativas y el formulario de guardado de vistas.
Había poca distinción entre consultar, seleccionar préstamos y asignar todo el
resultado. La selección podía permanecer al consultar criterios distintos.

Se conserva el recorrido, el endpoint paginado de previsualización, los segmentos
guardados, exportación, destinos, creación de equipos/rutas/campañas, asignación
individual/masiva, trabajo en cola y consulta de asignaciones/reasignaciones.
El frontend presenta los saldos devueltos por el servidor, separados por moneda;
no suma monedas ni recalcula resultados financieros.

## Cambios implementados

- Búsqueda y sucursal visibles. Los otros 30 campos están en seis secciones
  expandibles inicialmente cerradas, con contador y limpieza independiente.
- Cliente y préstamo: productos, estados y monedas. Situación financiera:
  importes originales, capital, vencido, riesgo y promesas. Antigüedad y fechas:
  tramos, desembolsos y próximos vencimientos. Ubicación: provincia, municipio,
  sector y ruta. Garantías: existencia, tipos, valor y relación saldo/garantía.
  Responsables y seguimiento: cobradores, campaña, contacto y días sin gestión.
- Casillas con etiquetas y agrupación semántica sustituyen las listas múltiples
  de filtros y de integrantes de destinos: sin Ctrl/Cmd, con desplazamiento
  contenido y sin cambiar los valores enviados.
- Indicadores de criterios activos, limpieza de un campo/sección y limpieza
  completa. Editar criterios retira la identificación de vista guardada, sin
  modificar la vista persistida. Guardar se despliega cuando se necesita.
- Resultados: cantidad, capital/vencido por moneda, selección por préstamo y
  página, contador entre páginas, quitar selección y acceso a Asignación.
- Una respuesta de búsqueda queda ligada a una copia de sus criterios. Cambiar
  criterios avisa que hay que actualizar; impide asignar/exportar resultados
  desactualizados. Una consulta exitosa con otros criterios limpia la selección;
  paginar sin cambiarlos la conserva.
- Confirmación con alcance explícito (seleccionados o todos los coincidentes),
  responsable, destino, vigencia y motivo. Se conservan el mapper, clave de
  idempotencia, procesamiento y auditoría existentes. Confirmación y peticiones
  pendientes bloquean envíos repetidos.
- La falta de cobradores elegibles tiene explicación. Un fallo de historial se
  muestra como error con reintento, no como ausencia de asignaciones.
- En móvil se ven las cuatro etapas en dos columnas. Encabezados y acciones
  ajustan su distribución. Tablas con scroll contenido y región enfocable por
  teclado; se mantienen todas sus columnas. Secciones nativas accesibles con
  teclado, etiquetas y estados sin depender solo del color.

## Consultas y seguridad

Abrir secciones, marcar casillas o limpiar una sección no consulta cartera.
«Ver resultados» consulta explícitamente; aplicar una vista, limpiar todo y
actualizar conservan sus consultas existentes. Se mantienen la primera consulta
paginada, la carga de opciones/segmentos, el historial y el sondeo del trabajo
existentes; no se carga la cartera completa en el navegador.

Solo cambian presentación y coordinación de su estado. No se modifican backend,
API, filtros SQL, fechas operativas, asignaciones persistidas, RBAC/RLS,
restricciones de sucursales, Financial Core, Billing, Admin, migraciones,
baselines ni versión. No se cambia una regla de destino o reasignación para
hacerla encajar en la interfaz.

## Evidencia y ejecución

- `npm run verify:full` en frontend: PASS; **1693/1693**, verificadores de tipos,
  contratos de entitlements, arquitectura y build de producción.
- Específicas de página/dominio de gestión: **16/16 PASS**, incluidas en la suite
  completa. Preservación de criterios guardados, consultas explícitas,
  selección entre páginas/cambios de filtros, permisos y confirmación.
- `LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.portfolio-ux.config.ts bash
  deployment/tests/onboarding-local-e2e.test.sh`: **4/4 PASS** Chromium/WebKit.
  Dos recorridos de UI real y dos ejecuciones de la regresión del servidor.
- Las suites existentes `portfolio-management.test.ts` y
  `postgres-portfolio-management.test.ts`: **8/8 pruebas únicas PASS**, con filtros,
  historial, colisión, aislamiento RLS y contratos de permisos. Se ejecutan con
  `onboarding_runtime`, sin superusuario/BYPASSRLS; no se reducen aserciones.
- El recorrido real inicia sesión, abre criterios con teclado, filtra moneda sin
  consultar hasta confirmarlo, guarda una vista, selecciona un préstamo, solicita
  asignación y ejecuta el worker oficial. Comprueba trabajo completado, historial
  visible y asignación persistida en la base desechable.
- **80 combinaciones visuales**: cuatro etapas × 320/375/768/1024/1440 px ×
  claro/oscuro × Chromium/WebKit. Aserciones de desborde de documento y límites
  horizontales de botones de navegación/acciones.

El arnés crea PostgreSQL temporal y usuarios/empresa/cobrador sintéticos. Prepara
los tramos canónicos con `ensureDefaultBuckets` y el cobrador con el helper
oficial de responsables comerciales. No vuelve elegible al OWNER cambiando
permisos del producto. El worker se invoca explícitamente en el arnés, mediante
`processTenantQueue`; no es una simulación de su respuesta. No se usan bases
persistentes ni servicios productivos.

Logs y capturas, ignorados por Git, en `artifacts/portfolio-ux/`:
`verify-full.log`, `unit.log`, `e2e.log`, `backend.log`,
`chromium-light-1440.png`, `webkit-dark-375.png`, y por etapa
`{motor}-{tema}-{ancho}-{results|assignment|history}.png`.
También se capturan filtros desplegados y el diálogo de confirmación.

## Antes / después

Antes: captura aportada por el propietario, formulario extenso de criterios y
listas múltiples nativas. Después: criterios esenciales y seis secciones:

![Selección reorganizada](../../artifacts/portfolio-ux/chromium-light-1440.png)

![Selección móvil en oscuro](../../artifacts/portfolio-ux/webkit-dark-375.png)

![Resultados móviles](../../artifacts/portfolio-ux/chromium-light-320-results.png)

![Confirmación de asignación](../../artifacts/portfolio-ux/chromium-confirmation.png)

## Límites y continuación segura

Las tablas conservan scroll horizontal en móvil: no se ocultan datos ni acciones.
Las pruebas ejercitan un cobrador individual; no certifican manualmente todas las
combinaciones de destino, filtros, tamaño de cartera o navegadores instalados.
Firefox, Chrome/Edge instalados y Windows: **NOT RUN** para este cierre.
No es una certificación WCAG completa ni una prueba de carga.

El build mantiene avisos preexistentes de otros módulos (encadenamiento opcional,
imports y presupuesto de estilos de Suscripción), sin errores de compilación.
No se repiten PostgreSQL global/P0/Financial E2E por no tocar semántica financiera
ni backend: se ejecuta la regresión afectada sobre PostgreSQL real.

Sin bloqueos conocidos en el alcance probado. Sin commit, push, tag o deploy.
Los desarrollos previos del árbol permanecen. No es necesario actualizar schema
ni base de datos para esta mejora. Para continuar, usar este informe y la suite
específica; no reconstruir ni ampliar contratos financieros.

## Seguimiento: alineación de encabezados —2026-11-08

Corregidas las seis secciones, abiertas y cerradas: `space-between` repartía el
espacio entre título, contador y pseudoicono según el ancho de cada texto. Ahora
comparten tres columnas: título flexible, contador de ancho uniforme alineado a
la derecha e icono de 22 px. En móvil se reduce el ancho del contador y el título
puede ocupar varias líneas sin desplazar los otros elementos. Solo CSS del módulo.

Chromium/WebKit 4/4 PASS, regresión afectada 8/8 y typecheck:spec PASS. La matriz
existente añade aserciones geométricas de alineación entre las seis filas antes
y después de expandirlas, a cinco anchos y ambos temas, y capturas `*-expanded.png`.
La semilla de este recorrido queda en su directorio temporal propio (0600),
para evitar interferencias con `e2e/.tenant.json` de otros recorridos simultáneos;
setup y teardown usan exclusivamente el arnés desechable. No se cambia el seed
compartido ni el producto para resolver el fallo de preparación observado.
No se repite la suite financiera global por este ajuste visual. Sin commit.

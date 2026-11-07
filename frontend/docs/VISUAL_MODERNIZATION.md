# Controles y distribución responsive —2026-11-05

## Corte vigente: selectores y calendarios propios

Sustituye la sección «Sistema compartido» en lo relativo a los popups nativos, que ya no se conservan
en select simple ni `date`. Lo demás sigue vigente como evidencia del corte anterior.

| Problema | Corrección |
| --- | --- |
| Menú de select pintado por Windows/macOS, distinto del diseño. | Panel propio en 299 selects menos los `multiple`, con búsqueda desde 9 opciones, sin editar plantillas. |
| Calendario distinto en cada navegador. | Calendario propio en 90 `date`: rango min/max, teclado, Hoy y Limpiar (oculto si es obligatorio). |
| Menú cortado o bajo el modal por overflow/z-index. | Popover en capa superior, dentro del modal cuando existe. |
| Texto vertical en acciones. | Causa: `overflow-wrap:anywhere` en `.button`; corte anterior más una línea en celdas de tabla. |
| Texto de filtros mayor que sus botones. | Tamaño único en campos (.875rem; 16px en móvil se conserva). |
| Campo de fecha sin icono por CSS de página. | Icono garantizado en la base compartida. |
| «FECHA OPERATIVA» cortada en la barra superior. | La fecha no cede espacio; cede la sucursal, con título completo. |
| Barra del plan de cuentas pegada al borde en tablet. | Fila flexible que se ajusta. |

Componentes en `shared/ui/popup`: `NativeControlPopupService`, `SelectPanelComponent`, `DatePanelComponent`.
Botones, tablas y búsquedas siguen en `_controls.scss`.

**Verificado:** 41 rutas a 1440/768/375px, con 94 selectores y 17 calendarios abiertos en cada uno de Chromium,
WebKit y Firefox; un modal, táctil emulado a 390px y tema oscuro. Se abren hasta3 selectores por pantalla.
**No abierto uno a uno:** selectores en modales y pestañas fuera de ese recorrido; usan el mismo servicio y varios
pasan por las regresiones E2E. Una ficha de cliente/préstamo/cuenta entra en la matriz de geometría, no en el recorrido.

**Evidencia:** `artifacts/visual-modernization/native-controls/<motor>/` (capturas e informe) y `after-popup/`.
El «antes» del menú nativo no se puede capturar: lo pinta el sistema fuera de la página.

**Pendientes:** Chrome y Edge en Windows (no hay entorno; nada de esto se atribuye a Windows), Safari instalado e
iOS/Android físicos, lectores de pantalla, auditoría WCAG 2.2 AA formal; `select[multiple]` (solo estilo), `time`
y `datetime-local` conservan popup nativo; los segmentos del `date` siguen el idioma del navegador; Firefox
muestra su propio icono; presupuesto CSS de Suscripciones (aviso previo).

**GO técnico local. NO-GO para declarar uniformidad certificada en Windows o conformidad WCAG.**


## Alcance real y límites

Trabajo exclusivamente en el frontend público. Inventario automático completo:
186 plantillas externas/inline,129 hojas previas (130 después),52 rutas declaradas,
2266 controles y32 agrupaciones de fuentes. El inventario incluye todos los módulos,
no solo Cuentas. No equivale a inspeccionar manualmente cada estado condicional.
`artifacts/visual-modernization/source-inventory*.json` permite revisar archivo por
archivo. Se preservan los cambios ajenos de contratos/PDF, pruebas PostgreSQL y docs.

Recorrido autenticado real, API y PG186 desechables, runtime con RLS y semilla canónica:
41 rutas estáticas más4 fichas con datos (cliente, préstamo, operaciones de préstamo,
cuenta),45 vistas. Cada una se recorre a320,375,768,1024 y1440px en claro/oscuro,
450 combinaciones por navegador,1350 en Chromium/Firefox/WebKit. Caja se comprueba
con el módulo habilitado por la semilla existente, sin eludir su guard. Los reportes
JSON conservan dirección solicitada/resuelta y campos sin nombre accesible.

Pendientes explícitos: Chrome/Edge nativos en Windows, dispositivos físicos y lectores
de pantalla reales; detalle de empleado/nómina y cada reporte parametrizado con sus
propios datos; acceso/recuperación/cambio obligatorio de contraseña en esta matriz;
el alias de notificaciones se excluye porque redirige. Tampoco se abren todas las
variantes posibles de los modales financieros ni todas las combinaciones de permisos.
Las fuentes correspondientes sí están incluidas en el inventario y heredan los estilos.
No se declara auditoría visual integral cerrada ni conformidad WCAG completa.

## Hallazgos y correcciones

| Problema comprobado | Cambio y evidencia |
| --- | --- |
| Los campos fuera de form-grid/modal/settings quedaban con fondo/borde nativos. | `_controls.scss` da una base de baja especificidad a búsqueda, texto, fecha, select, textarea, archivos y checkbox/radio, usando tokens existentes. Las variantes específicas conservan prioridad. |
| `.button` permitía partir palabras por cualquier letra y encogerse en una celda. | Ancho intrínseco, sin contracción flex ni separación por letras; iconos no se comprimen. El caso extremo reproduce el texto vertical usando el CSS de HEAD anterior y lo elimina con el CSS nuevo en los3 navegadores. |
| Acciones largas de Plantillas se salían por la izquierda a320px al reservar su ancho correcto. | El grupo permite varias filas y usa ancho completo en teléfonos estrechos, conservando todas las acciones. |
| Fecha Desde/Hasta de Auditoría fuera de pantalla a320px. | Una columna hasta420px; no se retira ningún filtro. |
| El menú de fila no trasladaba el foco al portal, ni ofrecía flechas/Home/End. | Foco después del render Angular, navegación entre opciones habilitadas, Escape/Tab y retorno al disparador. Se mantienen las acciones/emit y disabled. Ancho/alto limitados al viewport; textos extensos ajustables. |
| La primera solución de foco ocurría antes de retirar hidden en el navegador real. | `afterNextRender` sustituye esa carrera; unidad y navegador verifican foco real. |
| Cinco selectores de asignación de Clientes no tenían nombre accesible. | `aria-label` con el nombre completo del cliente; no cambia asignación ni permisos. |
| Caja, Operaciones y Empresa añadían un main dentro del main del shell. | Son section con los mismos roles tabpanel/region, IDs y relaciones ARIA; el shell conserva el único main. |

El CSS global comprimido pasa de45637 a49455 bytes (gzip9080→9776, +696 bytes);
comparación orientativa entre Sass del corte anterior y CSS del build actual.
No se añadieron librerías ni se cambiaron versiones. No se tocaron handlers de negocio,
API, guards, RBAC, RLS, MFA, segregación, cálculos, SQL, baselines ni Admin. No se
hicieron cambios en bases persistentes, commit, push, tag, deploy o producción.

## Sistema compartido

La base sigue siendo `styles.scss` + `shared/styles/_experience.scss`. El nuevo mixin
`shared/styles/_controls.scss` se emite una vez después de la base. Reutiliza la paleta,
los radios, los objetivos táctiles, el foco y los temas existentes. Añade tokens para
altura, relleno, borde y fondo de controles. Los componentes especializados siguen
gobernando su estructura; no hay MutationObserver, adaptación en caliente del DOM,
otro sistema de formularios o bibliotecas visuales nuevas.

Se conservan select, date y checkbox/radio nativos, con presentación del control
normalizada y semántica/validación/teclado del navegador. El popup de opciones, el
calendario y ciertos indicadores de SO siguen siendo nativos: no se promete identidad
pixel a pixel entre Windows y macOS. Sustituirlos todos requeriría una biblioteca
accesible y una migración funcional específica; no se fabrica un combobox manual.

Las tablas conservan columnas y acciones; las que no caben usan scroll contenido.
La prueba extrema exige que el botón pueda verse completo al desplazar la tabla.
No se confunde ese scroll intencional con un desbordamiento de la página. No se
convierten filas en botones ni se ocultan acciones para hacerlas caber.

## Pruebas y resultados

- `npm run verify:full`:PASS,1600/1600 ChromeHeadless, tipos app/spec, contrato de
  entitlements, arquitectura632 TS y build de producción.
- Matriz real:Chromium450,Firefox450,WebKit450, sin errores JS, respuestas429,
  controles sin nombre en la muestra o incidencias geométricas registradas.
- Teclado: menú de fila con Enter/flechas/Home/Escape y devolución de foco; selector
  nativo/tabulación; modal de usuarios dentro del viewport en las5 anchuras.
- Cambios sin guardar: formulario sintético editado; Escape pide confirmación,
  «Continuar editando» conserva el formulario, «Salir sin guardar» lo cierra. No se
  sustituye la confirmación por un cierre incondicional.
- Ampliación de texto CSS al200% y verificación geométrica. No se presenta esta
  prueba como zoom nativo del navegador/Windows.
- `controls-presentation.spec.ts`:4/4; texto de controles/primario con contraste
  mínimo4.5:1 en ambos temas, controles fuera de grid, opciones disabled, botón de
  tabla y foco real. No es una certificación de contraste de todo el producto.
- Galería de estrés con CSS real anterior/actual:60 combinaciones (3 navegadores,
  5 anchos,2 temas,2 versiones). Selección, checkbox y disabled conservan su función;
  compresión previa reproducida y ausente después, con acción alcanzable por scroll.
- Regresión existente de apertura (`accounts-opening-ui-local.test.sh`):Chromium6/6
  (escritorio/tablet/móvil) y WebKit2/2 móvil, requisitos/membresía/cumplimiento/
  permisos y formularios, contra PG desechable.

La compilación conserva avisos Angular de nullish/optional chaining y AppDatePipe
sin usar; Suscripciones supera el aviso de CSS12kB (13.67kB), pero no el límite de
error. No se elevan presupuestos ni se corrigen fuentes ajenas para ocultar avisos.
No se repiten P0/Financial E2E PostgreSQL globales: no se modificó semántica económica.
Cada harness restaura su PG desechable, comprueba sus10 casos existentes de onboarding
y se elimina al terminar. No se usa ni modifica PostgreSQL persistente.

Los primeros recorridos fallaron por mains anidados/selector estricto, acumulación
de peticiones y esperas de animaciones pausadas en Firefox. El arnés ahora navega por
SPA (enlaces existentes o historial real para rutas sin enlace), respeta el presupuesto
HTTP sin cambiar los límites del backend, y no espera indefinidamente animaciones
pausadas. El fallo de cierre en Firefox reveló una confirmación legítima de cambios,
que la prueba ahora verifica. No se eliminaron aserciones ni controles para obtener PASS.

## Evidencia visual

Capturas de vistas reales con datos sintéticos: `artifacts/visual-modernization/before/`
y `after/` (Cuentas, Clientes, Usuarios, Empresa, Comunicaciones, Productos de préstamo,
formularios por tamaño y ambos temas). El primer corte puede mostrar una carga parcial
de filas; no se usa para certificar contraste o atribuir un cambio de datos al CSS.

Comparación reproducible de controles con contenido extremo, misma estructura y valores,
sin APIs ni decisiones de negocio: `controls-comparison/*-{before,after}.png`. Su CSS
anterior se compila desde el commit e16f90d10bb868b73c108f1a2970445bede275be sin alterar
el árbol; `baseline.json` registra la referencia. El reporte distingue esta galería
sintética del recorrido integrado real.

## Repetición

Desde la raíz, con Node24/PostgreSQL17 y navegadores Playwright instalados:

```bash
cd frontend
node scripts/audit-visual.mjs ../artifacts/visual-modernization/source-inventory.json
npm run verify:full
node scripts/check-controls-browser.mjs
cd ..
```

Para ChromeHeadless, configurar `CHROME_BIN` al ejecutable existente de Chromium/Chrome.
El comparador permite `VISUAL_BASELINE_REF` si se requiere otra referencia histórica.

```bash
ACCOUNTS_UI_E2E=1 ACCOUNTS_INTEGRATION_UI_E2E=1 CASH158_UI_E2E=1 \
  LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.visual-audit.config.ts \
  bash deployment/tests/onboarding-local-e2e.test.sh
```

Repetir con `VISUAL_BROWSER=firefox` y `VISUAL_BROWSER=webkit`. Todos los datos y
servicios son desechables/loopback; no hay providers externos. Las capturas y logs
no guardan cookies, tokens, HAR, vídeo ni trazas de sesión. `VISUAL_PATH_FILTER`
restringe el recorrido para diagnóstico y no se usa para certificar la matriz completa.

## Clasificación

**GO técnico local de los cambios compartidos probados.** **NO-GO para declarar cerrada la auditoría integral en
todos los sistemas operativos/estados**: permanecen los pendientes de cobertura listados.

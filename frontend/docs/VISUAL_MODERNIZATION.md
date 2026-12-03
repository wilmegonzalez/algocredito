# Controles y distribución responsive —2026-11-05

## Menú del sistema sin estilos en selectores — 2026-11-28

Reportado por el propietario en el selector de sucursal de la barra superior: a veces se abría el menú del sistema.
Causa: el menú propio vive en un fragmento diferido; un gesto antes de que terminara de cargar, o una carga fallida (por
ejemplo, un fragmento de la versión anterior tras publicar otra), dejaba pasar el menú nativo y nunca se reintentaba.
Ahora el gesto espera la carga y abre el menú propio; si la carga falla, abre el del sistema y el siguiente gesto la
reintenta. Afecta a todos los selectores y calendarios, sin cambiar valores ni eventos. Pruebas: popups 23/23 (dos
nuevas sustituyen la que fijaba el comportamiento anterior), frontend 2038→2039 y `verify` PASS, recorrido real de
controles Chromium 4/4 y WebKit 4/4.

## Caja y Arqueos — 2026-11-22

- **Arqueos y diferencias.** El conteo por denominación identifica cada cantidad
  y su subtotal. El total permanece visible junto a «Declarar conteo» aunque se
  desplace el formulario. El conteo a ciegas conserva su alcance. El detalle
  agrupa esperado, contado, sobrante o faltante, participantes y decisiones.
- **Caja y bóveda.** Filtros de historial uniformes, navegación por flechas,
  Inicio y Fin, y desplazamiento por teclado en tablas desbordadas. Los
  diálogos reutilizan el manejo de foco existente. Bóveda destaca el saldo
  registrado y custodia destaca el efectivo bajo responsabilidad del oficial.
  El cuadre distingue la diferencia de la jornada del conteo físico.
- **Observaciones.** `vaultDayCountSchema` usaba una nota obligatoria en un
  campo opcional. En apertura y cierre de bóveda acepta ausencia, vacío o
  espacios. Una nota no vacía conserva el mínimo de cinco y el máximo de mil
  caracteres, con mensajes en español. La guarda de cierre 195 se conserva.
- **Centro Operativo.** La navegación por teclado, el campo de observaciones
  y la confirmación sensible ya estaban implementados. Se validaron en ambos
  motores sin cambios en esa pantalla.

Validación local con datos sintéticos. Backend Caja 42/42, TypeScript backend,
frontend `verify` y 1969/1969 unitarias. Caja y Arqueos E2E 6/6 en Chromium
(escritorio, tableta y móvil) y 2/2 en WebKit móvil. Centro Operativo 3/3 por
motor con respuesta simulada. El E2E de Caja confirma foco, total visible,
apertura con observaciones vacías y rechazo 409 al cerrar con arqueo activo.
El E2E comprueba la captura del conteo y cancela antes de declarar el arqueo.
No se ejecutó en dispositivos físicos.

## Selector por fila y editor de roles —2026-11-08

**GO técnico local; no es GO productivo.** Solo presentación: sin cambios de permisos, roles, RBAC, API ni datos.

**Selector por fila (`row-select`).** El aspecto del selector «Asignado a» de Clientes pasa a ser una clase compartida
en `shared/styles/_controls.scss`: en reposo se lee como texto con su flecha; al pasar, enfocar o abrir el panel
(`aria-expanded`) recupera el aspecto de campo. Se aplica a los selectores que **guardan al cambiar dentro de una fila**:
Clientes → «Asignado a» y Usuarios → Horarios de acceso → «Horario efectivo», que antes tenía borde completo. No se
aplica a selectores que son campos de un formulario con su propio botón (contabilidad fiscal, pago de gastos y nómina,
líneas de asiento): ahí deben seguir pareciendo campos por rellenar.

**Editor de roles.** El último grupo («Empleados y nómina») y el último permiso quedaban bajo el pie del diálogo y no se
podían marcar. Causa: el cuerpo se topaba con un alto fijo (`88vh - 150px`) que no coincidía con cabecera y pie reales,
y el diálogo recortaba el resto. Ahora usa el patrón compartido de diálogos largos (`form-modal` + `panel-body`):
cabecera y pie fijos, solo el cuerpo se desplaza. Medido antes/después (fondo del último grupo / límite visible, px):
1440×900 780/764 → 744/751; 1280×720 612/595 → 576/583; 768×1024, último permiso 931/840 → 854/868; 390×844 786/764 →
739/752.

Pruebas: `LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.role-editor.config.ts bash deployment/tests/onboarding-local-e2e.test.sh`
(`VISUAL_BROWSER`, `ROLE_EDITOR_DIR`, `ROLE_EDITOR_STAGE=before`): en cinco tamaños lleva al final cada zona con scroll,
exige que el último grupo y el último permiso queden por encima del pie y marca ese permiso; comprueba el selector por
fila en reposo, al pasar y con teclado. Chromium, WebKit y Firefox 6/6; revisión visual 4/4; frontend verify:full
1703/1703. No probado: Safari/Edge instalados, Windows y dispositivos físicos.

## Revisión de tarjetas, cobro, expediente y clientes —2026-11-07

**GO técnico local; no es GO productivo.** Sobre las cinco capturas del propietario. Solo presentación: sin cambios de reglas financieras, API, permisos, datos ni versión.

| Captura | Causa raíz | Corrección | Archivo |
| --- | --- | --- | --- |
| 1. Tarjeta con estado largo | Cabecera flexible sin salto y estado que no se parte: el estado estrechaba el nombre y partía el número; los tres datos no cabían en una tarjeta estrecha y se salían | El estado baja a su línea si no cabe; el número no se parte; la tarjeta es contenedor y, si es estrecha, oculta el icono decorativo de los datos | `loans.page.scss` |
| 2 y 3. Formulario de cobro | El cuerpo del diálogo es a la vez rejilla y contenedor con scroll de alto limitado: el navegador encogía las filas al mínimo, 0 en los resultados (12px de caja, no se podía elegir) y 62px en «Fecha del cobro», que se salía | `grid-auto-rows: max-content` en el cuerpo con scroll de todos los diálogos largos | `styles.scss` |
| 4. «Asignado a» por fila | Borde y fondo completos en cada fila; alto fijo 34px contra el mínimo de 42px del sistema | En reposo se lee como texto con su flecha y al pasar o enfocar es un campo; mínimo de 36px; nombre del cliente con ancho mínimo en la tabla | `clients-overview.component.scss` |
| 5. Expediente | La tarjeta de sucursales tenía `margin-top: -8px` y montaba su borde sobre la fila de favoritos. Sin desembolsar, el resumen decía «Liquidado» y «0 / 0» | Márgenes sin solape; sin cronograma dice «Sin cuotas aún», «—» y «Sin cronograma» | `loan-detail.page.scss`, `loan-overview-panel.component.ts` |

Los tres archivos de Préstamos figuran como protegidos por ruta en el inventario: el cambio es de presentación y el texto del resumen sale de la misma cifra de cuotas.

### Evidencia

`e2e/visual-review/review.e2e.ts` (config `playwright.visual-review.config.ts`) siembra el estado más largo, un nombre de seis palabras y un préstamo desembolsado, y mide a 360, 768, 1280 y 1440 px. Antes, con los mismos datos y el código de
partida restaurado de forma temporal, en los tres motores y los cuatro anchos: número en 2 líneas, nombre en 5, tarjetas que se salen, favoritos y sucursales montados (−8px), «Liquidado» sin desembolsar, resultados de búsqueda en
12px y fecha del cobro desbordada (71>68 px). Después, en modo estricto (`VISUAL_REVIEW_STRICT=1`): **Chromium, WebKit y Firefox 4/4**, sin ningún problema medido.

| Prueba | Resultado |
| --- | --- |
| Revisión visual estricta, 4 anchos | Chromium 4/4, WebKit 4/4, Firefox 4/4 |
| Matriz de 45 vistas × 5 anchos × 2 temas (`playwright.visual-audit.config.ts`) | 450 visitas, 0 incidencias, en cada motor |
| Préstamos, recibo y responsive (`loans-ui-local`) | Chromium 40/40, WebKit 40/40 |
| Consistencia visual | Chromium 9/9, WebKit 9/9 |
| Frontend `verify:full` | 1686/1686, con las 2 pruebas nuevas del resumen sin cronograma |

Capturas `antes-*` y `despues-*` por motor y ancho en `artifacts/visual-review/`, sin versionar.

### Límites

- **No probado:** Windows, Edge, Safari y Chrome instalados, y dispositivos físicos. Edge y Chrome usan el motor de Chromium, probado aquí; las fuentes de Windows son más anchas, así que el rótulo compacto se dejó con margen.
- **Fuera de alcance:** el resto de la tabla de clientes y otras pantallas sin queja se revisaron solo con la matriz. El selector de cada fila sigue siendo uno por cliente porque asignar es por cliente; solo se aligeró su aspecto.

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

## Calendario compartido: clic en el campo, escritura y rangos — 2026-11-19

El calendario propio (`shared/ui/popup`, desde 2026-11-05) cubría los 96 campos `type="date"`, pero
solo se abría con el icono (40 px) o F4/Espacio/Alt+↓: un clic en el texto no mostraba nada.

- Un clic o toque en cualquier parte del campo abre el calendario. Con el ratón el foco se queda
  en el campo para seguir escribiendo DD/MM/AAAA; lo escrito mueve el calendario. Alt+↓ entra en
  los días; Escape cierra solo el calendario (no el modal); Tab o enfocar otra cosa lo cierra.
- Botones de año anterior/siguiente además de mes y del año editable; «Hoy» y «Limpiar» siguen.
- Fecha elegida en DD/MM/AAAA bajo la cuadrícula. El valor del control sigue siendo AAAA-MM-DD,
  calculado con cadenas y `Date.UTC`: ni el calendario ni el cambio de año desplazan el día.
- Rangos Desde/Hasta reconocidos por nombre o etiqueta (desde/from/start ↔ hasta/to/until/end) en
  el mismo grupo: se resaltan los días intermedios y el otro extremo, y un «Hasta» vacío abre en el
  mes del «Desde». Solo presentación: `min`, `max`, `required` y validaciones no cambian.
- Campo con ancho mínimo de 9 rem para mostrar la fecha completa con el icono.
- En reposo el campo muestra cursor de mano y realza el borde al pasar el ratón (se lee como
  pulsable); con el foco vuelve el cursor de texto para escribir. Deshabilitado: no permitido.
- «Hoy» (y cualquier día) dentro de un diálogo modal no hacía nada en Safari: Safari no enfoca el
  botón pulsado y pasa el foco al diálogo, que contiene el panel; el calendario lo tomaba como
  salida y se cerraba antes del clic. Ahora ignora el foco que va a un contenedor del panel; un
  clic fuera lo sigue cerrando. Unitaria RED sin la corrección y 22/22 con ella; E2E del diálogo
  «Cambiar función operativa» Chromium, WebKit y Firefox 3/3
  (`playwright.date-dialog.config.ts`); calendario WebKit 3/3.

Excluidos: `datetime-local` y `time` (sin calendario de fecha simple), campos deshabilitados o de
solo lectura, el vencimiento de tarjeta `MM/AA` (texto con máscara) y lo marcado con
`data-native-picker`. El orden del texto dentro del campo nativo lo decide el navegador según su
idioma (en es-DO, DD/MM/AAAA); el calendario y su leyenda siempre usan DD/MM/AAAA.

Pruebas: unitarias del calendario 21/21 (RED: 4 de las 5 nuevas fallan con el código anterior);
frontend 1962/1962 y `npm run verify`. E2E `playwright.date-picker.config.ts` (es-DO,
America/Santo_Domingo) en Auditoría a 1440, 768 y 375 px, Chromium 3/3 y WebKit 3/3: clic en el
texto, escritura manual, fecha inexistente, año siguiente/anterior, cruce dic→ene, rango Hasta y
valores enviados a la API sin desplazamiento. Recorrido de 42 pantallas × 3 anchos
(`playwright.native-controls.config.ts`, ahora abre con clic en el texto): Chromium y WebKit 4/4,
114 selectores y 18 calendarios, sin desbordes.

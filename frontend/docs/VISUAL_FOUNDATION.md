# Lenguaje visual global — referencia Suscripciones

## Alcance

Los detalles comunes de Suscripciones se trasladaron a
`src/app/shared/styles/_experience.scss`, incluido desde la hoja global
`src/styles.scss`. Se conserva la paleta existente y los temas claro/oscuro.
La presentación es compartida; los módulos conservan sus estructuras, datos,
permisos, confirmaciones y reglas. No hay dependencias nuevas.

Herencia automática de los patrones existentes:

- PageHeader: antetítulo, título, descripción y jerarquía de acciones.
- `.surface` y `.collection-card`: radios, bordes, separación y sombras discretas.
- `.record-fields`: etiquetas y valores agrupados en bloques de lectura.
- `.button`, `.status`, `.notice`: pesos de acción, estados con texto y punto,
  foco visible y separación. Se conservan colores semánticos y estados deshabilitados.
- `.data-table`: encabezados y filas legibles, foco dentro de la fila y cifras
  tabulares. `.compact` mantiene su densidad. No se convierten filas de datos en
  botones ni se ocultan columnas para hacerlas caber.
- `.filter-tabs` y `.segmented-control`: selección, borde, fondo, hover y teclado.
- `details > summary` dentro de página o modal: indicador circular +/−, foco y
  comportamiento nativo. No se cambia el valor open ni la carga de datos.
- Selectores nativos simples: flecha consistente con el tema. Múltiples/listas
  quedan excluidos. Teclado, opciones y popup siguen siendo nativos.
- Formularios y diálogos: radios, separación y foco, manteniendo scroll y acciones.
- Menús de fila y paginación: tokens comunes y objetivos táctiles mayores.

La hoja de Suscripciones reutiliza el mixin de selección; sus plegables heredan
el patrón global. El indicador anterior del historial de sucursales se retiró
para evitar dos iconos. En readiness, un contenedor de texto mantiene juntos título
y explicación al heredar el indicador común. No cambió ninguna acción o validación.

## Tokens y mantenimiento

Tokens `--ui-radius-panel`, `--ui-radius-control`, `--ui-radius-inset`,
`--ui-space-panel`, `--ui-hit-target`, `--ui-shadow-panel` y `--ui-focus-ring`
referencian la paleta semántica actual. No se añade una segunda paleta verde.

Las pantallas nuevas deben usar los componentes/clases comunes y los tokens;
no copiar CSS de Suscripciones ni replicar constantes por ruta. Los mixins
`experience.segmented` y `experience.disclosure` se reservan a variantes que
necesiten estilos encapsulados. `foundation` se emite una sola vez, globalmente.

Los CSS específicos conservan medidas necesarias para cada pantalla. Los mínimos
accesibles de 44px en pantallas estrechas/táctiles y los overrides de alto contraste
son excepciones intencionales de prioridad, como la regla existente de movimiento
reducido. Un ratón/teclado conectado no debe reducir controles de un teléfono.

El atributo opcional `data-native-disclosure` excluye un details del indicador
común si existe una necesidad justificada de presentación nativa. No debe usarse
para evitar el foco ni alterar el comportamiento de expansión.

## Seguridad y semántica

Cambio de presentación únicamente. No se modifican handlers de negocio, servicios,
contratos, rutas, permisos, tenant, cálculo, importes o estados. El backend y
PostgreSQL continúan decidiendo autorización y resultados financieros. No se
ocultan acciones por CSS ni se alteran guards. El significado de los estados y
los textos de las operaciones permanecen iguales.

No se cambió schema, versión del producto, datos persistentes o producción en
esta intervención. Se preservaron los cambios anteriores de Billing/onboarding
que ya estaban presentes en el working tree. Sin commit/push/deploy.

## Validación ejecutada

- `npm run verify`: tipos app/spec, contrato de entitlements y arquitectura PASS
  (567 archivos TypeScript comprobados).
- Frontend completo ChromeHeadless: **1351 SUCCESS**. Incluye seis pruebas nuevas
  del sistema visual: selección simple/múltiple, expansión nativa, deshabilitados,
  densidad compacta, cifras intactas y herencia en ambos temas.
- `npm run build -- --configuration production`: PASS. Conserva avisos de optional
  chaining y presupuesto de CSS de Suscripciones; no se elevaron presupuestos.
  Comparación Sass comprimido con HEAD:14048→13755 bytes en esa hoja.
- E2E Chromium: **3 PASS**, escritorio1440/tablet768/móvil390. Cada recorrido
  verifica Clientes, Usuarios, Roles, Empresa, Sucursales, Puesta en marcha,
  Préstamos y Pagos, en claro/oscuro. Sin overflow de documento ni excepciones JS.
- E2E WebKit móvil: **1 PASS**, mismo recorrido y formulario real, simulando un
  navegador de la familia Safari; no equivale a validación en un iPhone físico.
- Navegación real autenticada/DPoP, foco/activación por teclado, plegables nativos,
  menú sin recortes y Escape, formulario existente sin enviar, controles44px y
  fuente16px en móvil. No hubo mutaciones de negocio desde el recorrido visual.
- Movimiento reducido comprobado; alto contraste comprobado en Chromium.
- Regresión de Suscripciones, contrato actualizado, simulador loopback:
  **12 E2E PASS** (6 Chromium y 6 WebKit móvil). El harness ejecutó además su matriz PostgreSQL SaaS existente: **101 PASS**.
  Ningún contacto con AlgoBack, tarjeta o banco real.
- RED reproducible: el primer recorrido detectó que una regla local de grid
  anulaba la presentación de alto contraste. Otro detectó controles38px al cambiar
  la modalidad de entrada en móvil. Se corrigió prioridad accesible y fallback
  por ancho; mismas comprobaciones repetidas en GREEN. Las recargas excesivas de
  la primera fixture activaron el rate limit existente: se corrigió el recorrido
  usando navegación SPA, sin elevar límites ni cambiar autenticación.

Clústeres PostgreSQL desechables, app real y roles runtime sin superusuario.
Las capturas contienen únicamente empresas/usuarios sintéticos. Están en
`/tmp/algocredito-ui-foundation`, con prefijos de navegador y viewport. Las primeras
capturas tomadas durante una transición no se usaron para evaluar contraste;
el runner espera las animaciones finitas antes de capturar.

## Repetición local

Desde frontend:

```bash
npm run verify
npm test -- --watch=false --browsers=ChromeHeadless
npm run build -- --configuration production
```

Desde la raíz, con PostgreSQL, dependencias locales y navegadores instalados:

```bash
bash deployment/tests/ui-foundation-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/ui-foundation-local.test.sh
BILLING_E2E_UPDATED_CONTRACT=1 bash deployment/tests/billing-local-e2e.test.sh
```

El wrapper visual reutiliza el harness aislado de onboarding, seleccionando una
configuración Playwright distinta. No lee .env ni usa una DB persistente. Traces,
HAR y vídeo permanecen deshabilitados para no guardar material de sesión.

## Archivos del cambio visual

- `frontend/src/styles.scss` y `shared/styles/_experience.scss`.
- `shared/styles/_settings-card.scss` y `features/organization/pages/company-settings.page.scss`.
- `shared/ui/pagination-bar.component.ts` y `row-actions-menu.component.ts` (solo styles).
- `features/subscription/pages/subscription.page.scss` (solo presentación).
- `features/security/pages/users.page.modals.scss`.
- `features/readiness/pages/readiness.page.html/.scss` (agrupación visual del summary).
- `shared/ui/visual-foundation.spec.ts`, `e2e/design-system/foundation.e2e.ts`,
  `playwright.design-system.config.ts` y wrapper `deployment/tests/ui-foundation-local.test.sh`.
- Parámetro opcional LOCAL_UI_PLAYWRIGHT_CONFIG del harness onboarding existente.

La herencia es global para los patrones descritos. Se revisaron visualmente las
rutas de la matriz; no se afirma una revisión manual de todas las pantallas del
producto ni validación productiva. Un futuro smoke debe comprobar datos reales y
las combinaciones de permisos habituales, sin alterar reglas del negocio.

## Corrección de alcance: sidebar

El primer cambio global no incluía la hoja encapsulada del sidebar. Se integra
ahora mediante `experience.sidebar`, aplicado desde app-shell.component.scss.
Los grupos usan rótulos discretos sin marcos ni fondos permanentes, chevrons
simples y contadores sin cápsulas. La selección tiene un fondo tenue y el perfil
se separa con una línea, sin otra tarjeta. Marca y tarjeta del plan conservan
los radios compartidos. Se reduce el espaciado entre grupos sin reducir el área
de pulsación. Se mantienen los tokens
propios nav-* para contraste sobre el menú oscuro en ambos temas.

No cambia la estructura de grupos, rutas, filtros de permisos, favoritos,
contadores, inert ni aria-expanded. La marca conserva tinta oscura sobre el
acento en ambos temas. Solo nav hace scroll; marca y perfil permanecen visibles.

Validación adicional:31 pruebas shell/base visual PASS; verify/tipos/arquitectura
PASS; recorridos Chromium escritorio/tablet/móvil3 PASS y WebKit móvil1 PASS.
Se comprueba expansión por teclado, grupos cerrados inert, grupo abierto visible,
control44px, altura del menú dentro del viewport y perfil visible. Capturas de
sidebar claro/oscuro y expandido en el mismo directorio sintético de pruebas.
Build de producción local ejecutado. Sin cambios de negocio o despliegue.

Refinamiento posterior solicitado: retirar el aspecto de botones resaltantes en
los grupos. Se mantienen contadores, avisos urgentes, indicador de sección actual
y foco visible exclusivo de interacción por teclado. En las capturas neutras se
retira el foco después de comprobarlo, para no confundirlo con un marco permanente.
Validación del refinamiento:25 pruebas shell PASS, verify PASS y matriz visual
Chromium escritorio/tablet/móvil ejecutada. Sin cambios funcionales.

## Consistencia cotidiana — 2026-10-28

Alcance autorizado: botones, jerarquía, avisos, formularios y navegación visual local.
No se modifican handlers, condiciones de habilitación, permisos, MFA, doble aprobación,
contratos API, lógica financiera o legal, Billing/AlgoBack, schema ni datos persistentes.
Se conserva el trabajo anterior, incluido el onboarding contextual. No hay nuevas
bibliotecas, temporizadores, animaciones, cambio de versión, commit/push/tag/deploy.

### Hallazgos reproducidos y correcciones

- En Configuración de cuentas había seis enlaces de configuración sin clase de acción.
  Se aplican las variantes existentes `.button.secondary` y `.button.primary`, conservando
  `RouterLink`, query params y semántica de enlace para navegación. Un enlace a otra
  pantalla no se convierte en submit ni recibe un role de botón que altere su teclado.
- Crear producto pasa a primaria. Revisar una habilitación firmada se rotula como revisión,
  no como habilitación nueva. Desvincular, suspender y desactivar usan peligro visible;
  no cambian confirmaciones, reautenticación o condiciones para ejecutar esas acciones.
- El sistema compartido impedía ajustar etiquetas largas con nowrap. Ahora limita ancho,
  permite ajuste de texto y añade espacio vertical para varias líneas. Conserva tamaños
  táctiles, estados disabled/busy, foco, tokens, temas y movimiento reducido existentes.
- Avisos con texto y botones se apilaban mal por hijos flex anónimos. El patrón
  `.notice-copy` conserva título y explicación juntos; la acción es un bloque separado.
  Se define success con tokens vigentes; información, advertencia y error conservan
  sus clases y significados. Ningún mensaje se elimina para hacer caber la pantalla.
- Habilitación: jerarquía h2/h3 más contenida; aviso editable en una fila con acción
  lateral (apilada en móvil); resumen institucional en tres columnas en escritorio;
  botones de registro del operador ajustados al contenido, no a todo el ancho.
  Las identificaciones protegidas siguen sin enlace engañoso. La representación sigue
  bloqueada por coherencia de fondos/comprobantes con Caja y Contabilidad.
- ApiErrorComponent mantiene explicación y acción habituales. Código, referencia y
  permisos diagnósticos se conservan bajo un details cerrado y accesible; los permisos
  conservan su filtro por administrador. No se altera el catálogo ni la normalización.
- Productos de préstamo y Sucursales: desactivar usa la variante danger existente.
  Se retira únicamente el CSS local ghost-danger sustituido, no reglas del producto.

### Matriz de revisión

Se recorren con autenticación y API locales reales: Dashboard, Onboarding, Empresa y
políticas, Productos de préstamo, Clientes, Préstamos, Caja, Cuentas de clientes,
Personal/Empleados, Usuarios, Roles y Configuración de cuentas (productos/habilitación).
Se revisan claro/oscuro y anchos1440/768/390. Los módulos funcionales se conservan;
no se rediseñan pantallas que ya cumplen su función. La clasificación editable de
identidad en las capturas es una sustitución de lectura para probar presentación;
no se guarda ni concede autorización. Los demás datos son fixtures sintéticos del
arnés existente, exclusivamente en clústeres desechables.

### Reproducción

```bash
# Node24, PostgreSQL17 y navegadores Playwright en el entorno local.
VISUAL_STAGE=before bash deployment/tests/visual-consistency-ui-local.test.sh
bash deployment/tests/visual-consistency-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/visual-consistency-ui-local.test.sh
```

`before` debe ejecutarse antes de editar las fuentes para que la comparación sea real;
no se reconstruye desde HEAD porque perdería desarrollos previos. No desactiva guardas
ni cambia límites: usa navegación SPA y respeta la ventana de rate limit anunciada.
Capturas originales en /tmp/algocredito-visual-2026-10-28, conservadas también bajo
artifacts/visual-consistency-2026-10-28 (ignorado por Git). No contienen datos reales.

### Resultado final y límites

- `frontend verify:full`: **1527 PASS / 0 FAIL**, tipos app/spec, contrato de
  entitlements y arquitectura PASS; build de producción PASS. Se añaden2 pruebas
  de diagnóstico plegado y1 de mensajes contradictorios. El aviso heredado de
  my-integrity y el presupuesto SCSS de Suscripción permanecen sin elevar límites.
- Auditoría real nueva: **Chromium3/3 y WebKit3/3 PASS**, los tres viewports en ambos
  temas;13 rutas, sin overflow ni excepciones JS ni escrituras de negocio desde
  el recorrido. Foco visible, semántica/nombres accesibles, modal Usuarios y sus
  teclas, cierre sin cambios, campos y estados disabled. Contraste mínimo4.5:1
  para botones primarios/de peligro habilitados encontrados, no para toda la página.
- Regresión de Configuración de cuentas existente: **Chromium9/9 y WebKit móvil3/3**:
  identidad protegida, navegación/regreso, cambios sin guardar, documentos,
  aceptación explícita, bloqueo representado, borradores y suspensión. Solo datos
  sintéticos del arnés; no nuevas operaciones monetarias en la suite visual.
- Suite PostgreSQL onboarding del arnés:10 PASS por ejecución; no se suman las
  repeticiones como casos adicionales. No se reejecuta certificación financiera.
- Regresiones corregidas: puntuación del aviso regulatorio al separar título/cuerpo
  (assertion original conservada); éxito viejo frente a error/busy y aviso informativo
  de identidad que no debe verse como confirmación de éxito. No se relajan asserts.
- Ajustes del arnés: navegación SPA para evitar refresh/rate-limit por recargas
  artificiales; lectura atómica de contrastes para controles reemplazados; foco real
  comprobado explícitamente en WebKit; details usa visibilidad efectiva, no rectángulos.
- Recursos: sin librerías, animaciones o polling nuevos. Initial429.69kB/CSS45.31kB
  frente al último build local previo registrado429.25/44.87kB (aprox.+0.44kB de CSS).
  Capturas y logs son artefactos ignorados y no se incluyen en el bundle.
- `git diff --check` PASS. No backend funcional modificado. Producción, PostgreSQL
  persistente, VoiceOver manual y dispositivos físicos NOT RUN. Las comprobaciones
  de roles/nombres/foco no equivalen a certificación WCAG completa.

[Comparación antes/después](../../artifacts/visual-consistency-2026-10-28/comparacion.md)
· [Resultados y hashes de logs](../../deployment/reports/visual-consistency-2026-10-28.json).
Los artefactos locales deben conservarse al revisar o transferir la tarea. No se
presentan como nuevos PASS los resultados históricos superiores de este documento.


## Corrección del espaciado del estado vacío — 2026-10-28

La captura del propietario mostró un caso que faltaba en la matriz anterior: ningún
producto y ningún tipo configurable. El CTA estaba después del cierre de `.surface`,
con margen superior0; darle estilo de botón no corrigió esa composición.

Se proyecta ahora dentro de `app-empty-state`, centrado y separado del texto/bordes.
Se conserva también el acceso cuando quedan productos históricos y ya no hay tipos
configurables, dentro de un pie con padding en la misma tarjeta. Condiciones de
permisos, RouterLink y destino intactos. El contenedor compartido `.empty-actions`
alinea y separa acciones, y `.collection-actions` añade gap8/flex-wrap para otras
tarjetas; no se añaden márgenes generales a todas las superficies.

Verificación: frontend verify:full1527 PASS y build; prueba nueva del escenario sin
tipos: Chromium3/3 y WebKit3/3, anchos1440/768/390 y ambos temas. Se mide que la acción
permanezca dentro de la tarjeta, con al menos16px respecto al texto y18px respecto a
los bordes. Navegación a habilitación PASS, cero escrituras de negocio. Clasificación
de disponibilidad sustituida solo en lectura de la prueba; no altera autorizaciones.
El arnés sigue ejecutando10 casos PostgreSQL de onboarding sobre clúster desechable.
Inspección visual escritorio y móvil PASS; git diff --check PASS. No se repite toda
la auditoría ni se atribuyen nuevos resultados a las demás pantallas.

`VISUAL_FOCUS=spacing bash deployment/tests/visual-consistency-ui-local.test.sh` y
`VISUAL_FOCUS=spacing UI_E2E_BROWSER=webkit bash deployment/tests/visual-consistency-ui-local.test.sh`
permiten repetir la prueba dirigida. El comando sin filtro incluye ahora también
este escenario. Evidencia en
[visual-spacing](../../deployment/reports/visual-spacing-2026-10-28.json),
captura original y resultados en artifacts/visual-consistency-2026-10-28/spacing.
Sin backend, Financial Core, Billing/AlgoBack, migración, datos persistentes, versión,
producción ni commit/push/tag/deploy. Trabajo anterior preservado.


## Revisión global de espaciado — 2026-10-28

Solicitud posterior del propietario: extender la corrección a cualquier otro lugar
que la necesite. El corte inicial de13 rutas y el ajuste puntual de Cuentas no eran
una comprobación de todo el frontend. Se preservan íntegros sus desarrollos.

Inventario con el parser Angular/TypeScript existente:148 plantillas externas,
31 internas y126 SCSS, sin errores de parseo;85 ubicaciones candidatas de acciones
revisadas en su contexto (no85 defectos). `frontend/scripts/audit-spacing.mjs` genera
el inventario sin editar fuentes ni conectarse a una base. No añade dependencias.
Los vacíos con padding, pies de modal, rejillas con gap y filas de tabla no reciben
márgenes generales. Se conservan los ajustes compartidos anteriores de EmptyState
 y collection-actions, y se corrigen los casos adicionales demostrados:

- Plantillas y documentos: error-state no tenía estilo definido. Reutiliza notice
  con texto agrupado y acción separada, padding y rol de alerta.
- Reportes: estado de error sin padding interior; se añade28px/20px y gap12.
- Análisis de cartera/tasa ponderada: separación interna del error de6 a12px.
- Cierre contable: barra de título/acción con padding solo derecho; ahora tiene
  separación interior vertical y horizontal, sin duplicar margen del título.
- Operaciones de cuentas: diez botones usaban btn-primary/btn-secondary sin reglas
  visuales compartidas. Usan button primary/secondary y mantienen sus handlers,
  condiciones disabled, atributos y adaptación móvil. No cambia ninguna operación.

Validación final: frontend verify:full1527 PASS, tipos/arquitectura y build PASS;
Chromium3/3 y WebKit3/3, cada uno con38 rutas de menú, anchos1440/768/390, ambos
 temas, sin botones visibles pegados a bordes (<7px) ni overflow del documento.
Se prueba además una carga fallida de Plantillas con texto largo, botón de reintento
y margen interior mínimo10px. Capturas de escritorio y datos de geometría revisados.
La ruta de facturación se excluye. La previsualización de cartera usa POST para
SELECT: se verificó servicio/repositorio y se clasifica como lectura, sin cambiarlo.
No hubo solicitudes de mutación de negocio; auth y fixtures desechables conservan
su funcionamiento. Los10 casos PostgreSQL de onboarding del arnés se repiten por
 ejecución y no se suman como nuevos casos. No se repite certificación financiera.

Ajustes del arnés: los grupos planos del menú no tienen toggle; se comprueba su
existencia. Los controles dentro de details cerrados pueden conservar rectángulos:
se usa visibilidad efectiva para no reportar como desborde algo que está plegado.
No se relajan las comprobaciones de los controles realmente visibles.

Reproducción desde frontend: `node scripts/audit-spacing.mjs`. Desde raíz:
`VISUAL_FOCUS=system bash deployment/tests/visual-consistency-ui-local.test.sh` y
`VISUAL_FOCUS=system UI_E2E_BROWSER=webkit bash deployment/tests/visual-consistency-ui-local.test.sh`.
[Inventario, cobertura, límites y evidencia](../../deployment/reports/system-spacing-2026-10-28.json).
Artefactos completos en artifacts/visual-consistency-2026-10-28/system (ignorado).

Esta cobertura recorre las pantallas accesibles del menú de un OWNER sintético;
no acredita cada combinación posible de rol/dato, expediente, modal, dispositivo
físico o servicio externo. Es revisión global de fuentes y de esas38 rutas, no
una certificación financiera/productiva. No se cambian backend, lógica financiera,
contratos legales/API, Billing/AlgoBack, PostgreSQL persistente, schema, versión,
ni se realiza commit/push/tag/deploy. git diff --check PASS.

## Operadora y suscriptor — 2026-10-28

`app-financial-operator-summary` comparte lectura de identidad, estado textual,
historial plegable y separación20px entre bloques en Empresa y habilitación.
Mantiene tokens/paleta, columnas adaptables y quiebre de textos extensos. Identidad
fiscal solo lectura; acciones de nombre/representación usan botones existentes,
MFA y guardas de cambios sin guardar. La alerta de fiscalidad es contextual y
su enlace solo aparece con permiso; apunta a Contabilidad, sección Fiscal.
Capturas locales en `artifacts/single-financial-operator-2026-10-28/{chromium,webkit}`.
Son escenarios de lectura UI sintéticos; la prueba monetaria representada real
está separada en PostgreSQL. [Contrato](../../backend/docs/accounts/SINGLE_FINANCIAL_OPERATOR.md).

## Controles y distribución —2026-11-05

La ampliación vigente se documenta en [VISUAL_MODERNIZATION](VISUAL_MODERNIZATION.md).
Sustituye la política anterior de permitir `overflow-wrap:anywhere` en botones:
las palabras reservan ancho intrínseco y las tablas conservan scroll contenido.
El nuevo mixin controls completa los campos fuera de los contenedores originales,
sin reemplazar su semántica nativa. Ver cobertura y límites, no inferir certificación
Windows/WCAG integral a partir del inventario de fuentes.

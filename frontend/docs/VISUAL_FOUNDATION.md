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

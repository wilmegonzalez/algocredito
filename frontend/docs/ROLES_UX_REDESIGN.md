# Roles y función operativa — cierre UX, 2026-11-09

**GO técnico local del alcance probado.** Aplicación pública exclusivamente.
Se preserva el trabajo previo de membresías. Esta intervención solo modifica
presentación y coordinación frontend; no crea endpoints, permisos, migraciones,
roles automáticos, dependencias ni cambios de versión. No se modifica Admin,
Financial Core, bases persistentes o producción. Sin commit, push ni deploy.

## Requisitos de permisos y delegación del Propietario — 2026-11-29

El editor usa las dependencias devueltas por la API, incluidas las indirectas. Al elegir un permiso o un grupo con requisitos faltantes, «Añadir permisos requeridos» muestra cuáles se añadirían al borrador. Al cancelar se conserva la selección previa. Los bloqueos de concesión se muestran junto a las acciones del formulario. La validación del servidor sigue siendo obligatoria.

La capacidad de delegar permisos explícitos del Propietario efectivo se aplica al catálogo y a la asignación de roles en ambas entradas de administración. Los permisos operativos de Cumplimiento y la comprobación de designación independiente siguen vigentes. Véase [DECISIONS](../../docs/DECISIONS.md) y la [guía de designación C1](../../docs/compliance/COMPLIANCE_C1_FOUNDATION.md).

Validación focal del cambio: frontend verify y 23 pruebas, 10 pruebas de contratos backend, 38 pruebas PostgreSQL con datos desechables y cuatro E2E (Chromium escritorio, tableta y móvil, WebKit móvil). El E2E verifica cancelar y aceptar los requisitos, crear el rol con permisos explícitos, presentar una designación y confirmarla con la segunda cuenta. El techo de los administradores delegados permanece vigente.

## Texto íntegro de función operativa —2026-11-09

Corrección de la regresión visual reportada: `min-inline-size:0`, límite100% y
`overflow-wrap:break-word` permitían partir General. Ahora el botón reserva ancho
intrínseco, usa una rejilla de texto max-content e icono24px y mantiene nowrap.
Se aplica al template común de Fichas/Tabla/Lista. No cambia el handler ni reglas.

RED3/3 motores con celda estrecha72px: etiquetas en varias líneas. GREEN9/9 en
Chromium/WebKit/Firefox, incluidas las90 combinaciones de vista/ancho/tema, con
General, Cajero, Oficial de caja y Oficial de negocios comprobados en una sola
línea bajo la restricción. Se conserva la comprobación de texto sin recorte,
controles visibles, teclado, apertura, cierre y foco. Una primera adaptación flex
falló en WebKit/Firefox por ancho intrínseco; la rejilla resuelve esos dos fallos
sin relajar aserciones. Frontend verify:full1727/1727 y build PASS; compilación final
adicional tras ajustar la rejilla PASS (`nowrap-build-final.log`). El primer build adicional
falló porque faltaba temporalmente sod-supervision.page.scss de trabajo paralelo; al
reaparecer el archivo, se repitió sin modificar ese módulo y pasó. Logs
`artifacts/roles-followup/nowrap-{red,green,verify,build,build-final}.log`.
Sin backend, API, permisos, datos, versiones, migraciones, commit, push o deploy.

## Control contextual de función operativa —2026-11-09

**GO técnico local del ajuste visual.** La cápsula con peso850 y lápiz era una
preferencia visual a mejorar, no una pérdida de funcionalidad. Ahora el dato usa
una acción inline: texto de peso650, icono Settings2 existente sobre superficie
suave, esquinas10px, borde transparente en reposo y feedback hover/active/focus.
Se elimina el tooltip nativo redundante; conserva el nombre accesible completo.
Toda la zona sigue siendo un botón, con36px mínimo y44px para pointer:coarse.
Las funciones especializadas conservan sus tonos y la lectura sin autorización
sigue siendo una etiqueta estática. El patrón se reutiliza en las tres vistas.

Archivos de producto: `pages/users.page.{html,scss,ts}`; únicamente presentación
más icono y tabindex explícito. Mismos permisos, condiciones, handler, modal y API.
Sin cambios de función, roles, Caja, cartera, contratos, SQL, versión o bases persistentes.

Validación:

- Comparativa previa: Chromium/Firefox2 PASS; WebKit1 FAIL al recorrer el botón
  con Tab/Shift+Tab. Se reprodujo también tras cambiar estilos. El tabindex0
  explícito resolvió el recorrido sin interceptar teclas ni añadir un focus trap.
- GREEN **9/9** en Chromium/WebKit/Firefox: conserva los6 casos reales anteriores
  y añade3 de control contextual. Tres vistas × cinco anchos320/375/768/1024/1440
  × dos temas =30 combinaciones por motor,90 en total. Comprueba tamaño, contenido
  sin recorte, límites horizontales, Tab/Shift+Tab, foco visible, Enter, Escape y
  restauración al origen. El tamaño táctil se conserva en CSS; no certifica un
  dispositivo físico ni zoom nativo.
- Frontend `verify:full` del árbol actual: **1727/1727**, tipos, arquitectura,
  entitlements y build producción PASS. No se añadieron unitarias para espejar
  este cambio de estilo; se preserva el trabajo paralelo y sus pruebas.
- Siguen visibles avisos ajenos de imports/optional chains y presupuestos CSS;
  no se modifican presupuestos. No se repiten P0 ni pruebas económicas: no se
  cambió su semántica. Sin commit, push ni deploy.

Comando habitual: `LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.roles-followup.config.ts bash deployment/tests/onboarding-local-e2e.test.sh`.
`ROLES_FUNCTION_VISUAL_ONLY=1` limita el ensayo comparativo a los tres casos
visuales; la certificación GREEN anterior ejecutó el grupo completo sin ese filtro.
Logs `artifacts/roles-followup/inline-{before,after,verify}.log`.

[Antes en tabla](../../artifacts/roles-followup/before-chromium-inline-tabla-1440-light.png) ·
[Después en tabla](../../artifacts/roles-followup/after-chromium-inline-tabla-1440-light.png) ·
[Lista móvil](../../artifacts/roles-followup/after-chromium-inline-lista-375-light.png) ·
[Foco con teclado](../../artifacts/roles-followup/after-chromium-inline-focus.png).

## Seguimiento: funciones de Caja y etiqueta Principal —2026-11-09

**GO técnico local de este seguimiento.** Sustituye la conclusión de cobertura de
funciones y etiquetas del corte anterior; conserva sus mejoras y evidencia histórica.
No hubo cambios de backend, API, RBAC/RLS, autorizaciones, Financial Core, datos
persistentes, migraciones, dependencias, versión o Admin. Sin commit/push/deploy.

### Causas verificadas

1. El template ocultaba Cajero y Oficial de caja con `cashModuleEnabled=false`,
   tanto al crear como al editar. Además `UsersPage.memberOperationalFunctions`
   reemplazaba la función canónica de Caja por General en ese escenario. No era
   una pérdida del registro: era una proyección frontend incorrecta.
2. `primary-badge` usaba texto `--text-neutral-muted` sobre `--bg-neutral-muted`.
   Ese fondo es gris medio, no una superficie tenue. Contraste medido en claro
   **1.2457:1**, con apariencia de botón deshabilitado. No era una nueva opción de
   asignación ni una mutación de cuál rol es principal.

El contrato vigente reconoce exactamente General, Cajero, Oficial de caja y
Oficial de negocios. Cobrador, Administrador y otros nombres del catálogo son
roles, no funciones adicionales. No se agregan funciones inventadas.

### Corrección y recorrido

- Ambos selectores usan el mismo catálogo de etiquetas y presentan las cuatro
  funciones. Las opciones bloqueadas permanecen visibles, con razón junto al
  campo, nombre accesible estable y descripción asociada. Se conserva el selector
  y su menú/teclado compartidos; no se introduce otro control.
- Si Caja está apagada, Cajero y Oficial de caja siguen bloqueados por el requisito
  real. La guía indica **Configuración → Empresa y políticas → Empresa → Módulo de
  Caja** (tarjeta Modalidad operativa). La UI no lo activa automáticamente. Permisos
  insuficientes también se explican y no se eluden.
- Listado Fichas/Tabla/Lista y ficha personal conservan la función enviada por el
  backend, aunque el módulo esté apagado. La ficha separa la función de la asignación
  física. Oficial de negocios muestra que no es una asignación de Caja; su columna
  de Caja dice No aplica. El formulario operativo no aparenta configurar una bóveda.
- El guardado valida también la disponibilidad de la opción y falla cerrado si
  no pudo cargar el perfil real. Conserva formulario y datos ante ese error. La
  API vuelve a validar; no se retiran guardas del servidor.
- Activo/Inactivo y Principal reutilizan `StatusBadgeComponent`: altura, tipografía,
  superficie y alineación consistentes en Roles y en la ficha de Usuarios. Principal
  es informativo, con ayuda de sustitución y sin comportamiento de botón. Una alta
  adicional no se etiqueta erróneamente como principal.

### Pruebas y evidencia

| Comprobación actual | Resultado |
| --- | --- |
| RED unitario | 2 fallos esperados /14: catálogo incompleto y función de Caja convertida a General |
| RED navegador | 6 fallos esperados: selector con2 opciones y contraste1.2457, en los tres motores |
| GREEN seguimiento | **6/6**, Chromium/WebKit/Firefox; catálogo, menú real, teclado/Escape/foco,4 nombramientos reales y auditoría |
| Regresión de diseño | **12/12**, tres vistas, detalle, selección, error, doble envío y restricciones |
| Regresión membresías | **3/3**, altas/bajas bidireccionales y roles protegidos |
| Frontend verify:full | **1725/1725**, tipos, entitlements, arquitectura y build producción PASS |

Cinco unitarias nuevas; se conserva todo caso previo. La prueba actualiza el
componente mediante su ChangeDetectorRef real, evitando una lectura obsoleta al
mutar propiedades directamente en el arnés unitario. Las aserciones de estado no
se relajan. Para opciones nativas se comprueba su propiedad `disabled`; para el
menú real, `aria-disabled`, teclado y foco.

En PostgreSQL desechable los cuatro cambios autorizados usan el endpoint real:
Cajero → Oficial de caja → Oficial de negocios → General. Se comprueba cada fila
canónica,4 auditorías, roles exactamente iguales y cero nuevas jornadas o asignaciones
físicas de cajero/oficial. El requisito de módulo en pruebas se configura únicamente
en la empresa sintética; no se toca configuración de usuarios reales. Backend,
importes, saldos y guardas de Caja permanecen intactos; no se recertifica P0 global.

Principal se comprueba desde ambos extremos de la relación a320/375/768/1024/1440,
claro/oscuro, con contraste mínimo4.5:1, ausencia de interacción y contención en el
viewport. El suite de diseño conserva también su estrés de zoom CSS200%.

Los dos grupos UI se ejecutan en arneses separados. Una tanda combinada de18 casos
alcanzó el límite real de renovaciones desde la misma IP (13 PASS/5 FAIL); no es
un PASS ni se desactiva el limitador. Se separaron sus configuraciones explícitas,
con12/12 y6/6 completos, sin omitir pruebas ni modificar límites. El seguimiento
usa `playwright.roles-followup.config.ts`; el rediseño usa `playwright.roles-design.config.ts`.

```sh
LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.roles-followup.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.roles-design.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.role-memberships.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
```

Logs/capturas actuales: `artifacts/roles-followup/{red-unit,red-e2e,green-e2e,regression-design,regression-memberships,verify-full}.log`.
La ejecución focalizada intermedia no pasó; el resultado final es verify:full1725.

- [Principal antes](../../artifacts/roles-followup/before-chromium-primary-320-light.png)
  y [después móvil](../../artifacts/roles-followup/after-chromium-primary-320-light.png),
  [después escritorio](../../artifacts/roles-followup/after-chromium-primary-1440-light.png).
- [Menú con las cuatro funciones](../../artifacts/roles-followup/after-chromium-functions-menu.png),
  [requisito de Caja explicado](../../artifacts/roles-followup/after-chromium-cash-disabled.png),
  [nombramiento de Cajero móvil](../../artifacts/roles-followup/after-chromium-function-CASHIER.png).
- [Principal desde Usuarios](../../artifacts/roles-followup/after-chromium-user-primary.png).

Se mantienen los límites documentados abajo: Windows/Edge, dispositivos físicos,
lectores reales y zoom nativo no certificados; avisos CSS anteriores visibles.
No hay un bloqueo demostrado dentro de este seguimiento local.

## Corte anterior: rediseño de Roles

## Problemas y decisiones

| Confirmado | Corrección |
| --- | --- |
| Acciones repetidas, métricas dispersas y altura excesiva de roles | Identidad y acciones reutilizadas en Fichas, Tabla y Lista; métricas al pie o columnas estables; un menú contextual |
| Contador sin acceso directo a miembros | Botón con nombre accesible y cantidad canónica; abre Usuarios del rol |
| Detalle largo sin jerarquía ni navegación por teclado entre secciones | Cabecera compacta, cierre por icono, pestañas ARIA con flechas/Home/End, cuerpo desplazable |
| Agregar usuarios sin distinguir elegibilidad y selección | Buscador con Disponibles/Asignados/No elegibles, motivos, radio individual y resumen; una operación atómica por vez |
| Selección podía perderse al salir del detalle | Confirmación de descarte; cancelar conserva selección; cierre bloqueado durante petición |
| WebKit no enfocaba el botón pulsado antes de abrir | Se fija el origen antes de usar AccessibleDialogDirective; Escape restaura ese foco |
| Tabla y lista desbordaban en ancho reducido y zoom | Región de tabla contiene sus etiquetas ocultas; distribución según ancho útil, nombres largos envueltos; pestañas con columnas minmax(0,1fr) |
| Función operativa escondida en edición general y condicionada a Caja | Acción independiente «Cambiar función operativa» en menú y en la etiqueta de función de las tres vistas |
| Propietario/usuario propio no podían abrir esa edición por la protección de acceso | Diálogo separado que solo usa el PATCH operativo existente; editar roles/identidad conserva sus protecciones |
| Seleccionar función antes de cargar el perfil podía revertir la selección | Control deshabilitado mientras se obtiene el perfil real |
| No había perfil inicial para Oficial de negocios | Plantilla revisable en Nuevo rol, usando creación y validación existentes; sin asignación automática |

## Recorrido y límites de autorización

**Usuarios → General (icono de edición)** o **⋮ → Cambiar función operativa**.
Muestra sucursal actual como lectura, función, vigencia y motivo aplicables.
La confirmación explica que roles, permisos, identidad y horario se conservan.
No se envía el PATCH general del usuario ni una asignación de roles/sucursales.
Se mantienen validaciones y autorizaciones del endpoint operativo existente.
Si falla, el diálogo conserva datos y muestra el error; durante guardado no cierra.
Un usuario sin autorización no obtiene la acción; cuentas inactivas no la ofrecen.

**Roles y permisos → Nuevo rol → Perfil inicial → Oficial de negocios** prepara
nombre, descripción y estos permisos ya existentes, sujetos a revisión:
`dashboard.view`, `clients.view`, `loans.view`, `payments.view`, `collections.view`,
`agenda.view`, `notifications.view`, `branches.view`, `portfolio.assigned`.
No incluye desembolsos, cobros, aprobaciones, operación de Caja ni administración de
oficiales. El administrador puede revisar la selección conforme a su autorización.
Solo al confirmar Crear rol se persiste mediante el servicio habitual. La plantilla
no instala un rol de sistema, no modifica los catálogos de tenants existentes y no
nombra ni asigna usuarios automáticamente. La función de Oficial de negocios se
establece en Usuarios; sus accesos se asignan por separado.

El selector de miembros es individual porque el contrato es una alta/baja atómica
por usuario/rol. Evita aparentar una transacción masiva que el backend no ofrece.
Propietario y principal permanecen protegidos, las operaciones propias/superiores
siguen denegadas, y cada alta/baja conserva confirmación, auditoría y tratamiento
de sesiones del pipeline existente. La interfaz no decide permisos financieros.

## Archivos de implementación

- `src/app/features/security/pages/roles.page.{ts,html,scss}`: tres vistas, métricas,
  detalle, pestañas, acciones y perfil inicial.
- `src/app/features/security/components/role-memberships.component.{ts,html,scss}`:
  componente compartido por Roles y Usuarios, clasificación, búsqueda y selección.
- `users-member-profile-dialog.component.ts`: consulta al componente compartido
  antes de descartar una selección pendiente.
- `src/app/features/security/pages/users.page.{ts,html,scss}`: acceso directo y
  modo operativo del diálogo existente, sin duplicar la API ni el formulario base.

## Evidencia RED/GREEN

La ejecución previa archivada en `artifacts/roles-design/red.log` produjo tres
fallos esperados (uno por motor) por el contador interactivo inexistente; capturó
las vistas originales y su detalle. Seis casos solo GREEN no se ejecutaron en esa
etapa diagnóstica; no se cuentan como PASS. El recorrido operativo se añadió
posteriormente: su causa se comprobó en las condiciones reales del template y
las protecciones de edición, sin afirmar una ejecución RED retrospectiva.

Durante GREEN se detectaron y corrigieron desbordamientos, restauración de foco
en WebKit y distribución de pestañas en Firefox. La regresión de membresías
conserva su comprobación textual de cantidades; se añadió un espacio real entre
cifra y etiqueta en vez de quitar la aserción. La prueba de doble envío emite dos
activaciones mientras la operación está pendiente y cuenta las peticiones reales.
La simulación de error HTTP es únicamente negativa; las altas, bajas, nombramiento
y creación del perfil usan backend/PostgreSQL reales.

Resultados finales, sin fallos ni casos omitidos en GREEN:

| Validación | Resultado |
| --- | --- |
| Frontend `verify:full` | **1720/1720**, tipos app/spec, entitlements, arquitectura654 TS y build PASS |
| Recorrido nuevo | **12/12**: cuatro casos en Chromium/WebKit/Firefox |
| Regresión bidireccional Roles/Usuarios | **3/3**, un caso completo por motor |
| Editor de permisos y selectores por fila | **18/18**, seis por motor; todos los grupos y última opción alcanzables |
| PostgreSQL/RLS y autorización, runtime real | **29/29**, cero FAIL/SKIP; concurrencia, IDOR, roles protegidos, auditoría y sesiones |
| Build final tras alinear métricas de Lista | PASS |

Nueve unitarias adicionales respecto al cierre de membresías1711; ningún caso
previo se elimina. La matriz nueva recorre las tres vistas a320/375/768/1024/1440,
claro/oscuro y zoom CSS100/200%:60 combinaciones por motor. El detalle añade20
combinaciones por motor. Capturas en zoom100%; comprobaciones de geometría y
teclado también en el estrés200%. Se verifican0/1/2 miembros, rol protegido,
solo lectura, selección/descarte, error y reintento, doble envío, alta/baja real,
nombramiento operativo con roles SQL inalterados y creación explícita del perfil.

En la regresión móvil del editor, el scroll automático de Playwright aún podía
cerrar el menú recién abierto (el componente deliberadamente lo cierra al mover
el viewport). El arnés ahora termina el scroll antes del clic; no usa force, no
omite el menú, no modifica el componente compartido ni reduce sus aserciones.
Las cuatro primeras pruebas habían pasado, la quinta falló y la sexta no se
alcanzó; se repitió el grupo íntegro con6/6 en cada motor, incluida la sexta.

Logs finales: `green.log`, `regression-memberships.log`,
`regression-editor-{chromium,webkit,firefox}.log`, `postgres.log`,
`verify-full.log` y `build-final.log` dentro de `artifacts/roles-design/`.

## Comparativas y capturas locales

Capturas y logs ignorados por Git en `artifacts/roles-design/`:

| Pantalla | Antes | Después |
| --- | --- | --- |
| Fichas | [Antes](../../artifacts/roles-design/before-chromium-cards.png) | [Después](../../artifacts/roles-design/after-chromium-cards-1440-light.png) |
| Tabla | [Antes](../../artifacts/roles-design/before-chromium-table.png) | [Después](../../artifacts/roles-design/after-chromium-table-1440-light.png) |
| Lista | [Antes](../../artifacts/roles-design/before-chromium-list.png) | [Después](../../artifacts/roles-design/after-chromium-list-1440-light.png) |
| Detalle | [Antes](../../artifacts/roles-design/before-chromium-detail-members.png) | [Después](../../artifacts/roles-design/after-chromium-detail-1440-light.png) |

[Selector móvil](../../artifacts/roles-design/after-chromium-picker-mobile.png),
[función operativa móvil](../../artifacts/roles-design/after-chromium-function-mobile.png),
[perfil inicial](../../artifacts/roles-design/after-chromium-business-role-template.png).
Hay equivalentes de los tres motores, cinco anchos y ambos temas.

## Reproducción local

Con Node24/PostgreSQL17 en PATH, ejecutar desde raíz, secuencialmente (comparten
build y semillas, no ejecutar dos arneses UI simultáneamente):

```sh
LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.roles-design.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.role-memberships.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
VISUAL_BROWSER=chromium LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.role-editor.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
VISUAL_BROWSER=webkit LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.role-editor.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
VISUAL_BROWSER=firefox LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.role-editor.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
SECURITY_TEST_FILES='test/postgres-role-memberships-management.test.ts test/postgres-membership-roles.test.ts test/postgres-rbac-authorization.test.ts test/postgres-team-roster.test.ts' bash deployment/tests/security-sweep-local.test.sh
```

Desde frontend, CHROME_BIN apuntando a Chromium instalado: `npm run verify:full`.
El arnés crea y elimina su clúster desechable y bloquea peticiones no loopback.
El caso de lectura usa una suscripción sintética ACTIVE/LOCAL_LEGACY para permitir
el segundo usuario, conservando el límite real de seats de TRIAL sin cambiarlo.
No usa .env privado ni bases instaladas.

## Riesgos y cobertura pendiente

Zoom200% es estrés CSS, no certificación de zoom nativo de cada navegador.
No se ejecutó Windows/Edge, dispositivos físicos ni un lector de pantalla real;
ARIA, nombres y teclado se comprueban mediante DOM/Playwright. No certifica WCAG
completa. El listado reutiliza la consulta autorizada existente: no se certifican
miles de usuarios, operaciones masivas ni sincronización instantánea entre pestañas.
No hay recertificación global financiera: este cierre no modifica su semántica.
Avisos de compilación se mantienen visibles; no se elevan presupuestos para ocultarlos.
El estilo de Roles ahora mide13.18kB frente al aviso de12kB (exceso1.18kB);
no alcanza el umbral de error. También siguen los avisos existentes de AppShell,
Suscripciones y del import AppDatePipe ajeno a esta tarea. Es deuda de tamaño de
estilos, no un fallo ocultado. No se añaden librerías ni se amplía este cierre a
optimizar estilos de otros módulos.

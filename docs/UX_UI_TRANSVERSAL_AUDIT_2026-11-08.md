# Auditoría transversal UX/UI — fase 1

Fecha: 2026-11-08. Alcance: aplicación pública, exclusivamente local.
**Corte original: auditoría y reproducción, sin correcciones.**

**Estado posterior:** UX-01/02 y UX-03/05 corregidos y probados exclusivamente en local.
Ver cierres [P1](#cierre-de-remediación-p1--ux-01-y-ux-02) y [fase 2](#cierre-de-remediación-fase-2--ux-03-y-ux-05). UX-04 sigue pendiente.
Se preservan los desarrollos anteriores y las mejoras de préstamos, cartera,
metas y recibos. Sin cambios de API, RBAC/RLS, Financial Core, migraciones,
baselines, versión, bases persistentes, Admin, commit, push o deploy.

## Conclusión ejecutiva

Se confirman cinco hallazgos que requieren remediación: accesibilidad del modal
de empleados; nombres accesibles de dos filtros; superposición en la cabecera
compartida; selector inicialmente vacío de destinatarios; y acceso por teclado
al desplazamiento de tablas en WebKit. No se demuestra pérdida de datos,
asignaciones incorrectas ni un nuevo defecto de persistencia financiera.

La fase 1 está documentada, pero **no es una certificación UX/UI o WCAG completa**.
Quedan estados y dispositivos sin comprobar; en especial Caja operativa y
operaciones privilegiadas. No corresponde declarar la aplicación íntegramente
libre de problemas porque dos barridos no detecten desbordes de documento.

## Método y cobertura verificable

- Lectura de estado/documentación y revisión de router, estilos globales,
  controles, diálogo accesible, menús de fila, paginación y formularios dueños.
- PostgreSQL desechable mediante `onboarding-local-e2e.test.sh`; backend y frontend
  reales, sin cambiar roles/reglas del producto para entrar a una pantalla.
  Se bloquean peticiones del navegador fuera de 127.0.0.1. No se usa producción.
- Barrido extraído de las rutas literales del router: **42 direcciones**, cinco
  anchos (320, 375, 768, 1024, 1440 px), dos temas y tres motores. Incluye inicio,
  clientes, cumplimiento, cuentas, productos, préstamos, pagos, cobranza,
  condonaciones, cartera/tasas/metas, empleados, nómina/conceptos, contabilidad,
  reportes, notificaciones/comunicaciones, usuarios, roles, horarios, auditoría,
  operaciones/tareas/conciliación, perfil y configuración institucional.
- Chromium: **420 observaciones**, recorrido completo. Firefox: **420**, completo.
  WebKit: **301**, incompleto por timeout al capturar Auditoría; no se cuenta PASS.
  Total **1141 observaciones**, no 1141 operaciones financieras ni pantallas únicas.
- Reproducción enfocada independiente: **3/3 recorridos ejecutados** en Chromium,
  WebKit y Firefox; siete altas en diálogo, foco/Shift+Tab/Escape/restauración,
  menú de fila, árbol accesible, cabecera, detalles con cliente y préstamo
  sintéticos y regiones de tabla. Anchos estables 320/768/1440 y cabecera
  960/1024/1200/1280/1440. **PASS significa medición ejecutada**, no ausencia de
  defectos: los problemas se guardan como observaciones para esta fase.
- `frontend npm run verify`: PASS (tipos de aplicación y tests, entitlements,
  arquitectura). No se vuelve a ejecutar P0/PostgreSQL financiero ni una
  recertificación de cálculos: no se modifica producto o semántica financiera.

### Condiciones y exclusiones explícitas

El barrido usa una empresa inicialmente vacía y registra la ruta realmente
alcanzada. `/caja` redirige a `/pagos` por su contexto operativo: **Caja no queda
certificada**. Planes devuelve 503 por AlgoBack no disponible en este entorno;
no se interpreta como defecto productivo ni se conecta a ese servicio.

La reproducción enfocada usa `seedTenant` y su purga oficial para incluir
cliente y préstamo reales sintéticos, plan avanzado y siete formularios.
No completa altas ni guarda decisiones empresariales/financieras desde el
navegador. No cubre todos los estados de error/guardado o todas las transiciones.
Las evidencias anteriores de metas/recibos/préstamos/cartera siguen siendo
históricas, no nuevas ejecuciones atribuibles a esta auditoría.

## Hallazgos confirmados y priorizados

Prioridades: **P1**, barrera significativa de interacción; **P2**, problema
localizado de comprensión/acceso; **P3**, mejora sin bloqueo demostrado.
No se ha demostrado P0 en este alcance. La prioridad es UX, no una calificación
de seguridad financiera.

### UX-01 · P1 · Funcional/accesibilidad: alta de empleado sin ciclo de foco del diálogo

**Reproducido en los tres motores**, vacío, a 320/768/1440:
Empleados → Nuevo empleado, abrir con Enter, comprobar foco, situarse en el
primer control y pulsar Shift+Tab, luego Escape.

El foco inicial queda fuera; Shift+Tab escapa al fondo y Escape no cierra el
formulario. La página declara `aria-modal=true`, pero no contiene la interacción
como los otros seis diálogos comprobados. Se puede cerrar con el botón: no se
confunde con un fallo de guardado.

**Causa:** `employee-form-dialog.component.ts:43` no importa
`AccessibleDialogDirective`; la plantilla declara role/aria pero no obtiene
su gestión de foco/teclado. El botón de cierre ya usa `data-dialog-close`.
**Impacto:** usuario de teclado o lector puede recorrer/activar el fondo de un
formulario modal sin una secuencia coherente.
**Solución propuesta:** reutilizar la directiva y el protocolo existentes,
conservando `requestClose`, advertencia de cambios y bloqueo durante guardado.
No crear otro focus trap ni cambiar políticas de empleado/salario.
**Aceptación:** foco inicial dentro, ambos extremos de Tab contenidos, Escape
llama a la cancelación autorizada, conserva borrador ante «Continuar editando»
y restituye el foco al cerrar; éxito/error siguen el contrato del formulario.
**Evidencia:** `*-focused.json`, registros `form /empleados`; captura
`chromium-stable-_empleados-320.png` y fuente del componente.

### UX-02 · P1 · Accesibilidad: filtros sin nombre accesible

**Tres motores, árbol accesible comprobado:** Auditoría muestra `textbox:` sin
nombre para `input[name=search]`; Configuración de notificaciones muestra
`combobox:` sin nombre para agregar destinatario.

**Causa:** `security/pages/audit.page.html:48–51` envuelve el input con una etiqueta
que solo contiene un icono; el placeholder no sustituye un nombre persistente.
`notifications/pages/notifications.page.html:155` tiene un select sin label ni
ARIA que lo asocie a la función del control.
**Impacto:** difícil identificar el filtro por voz/lector y reencontrarlo después
de escribir. No es falta de permisos ni error del endpoint.
**Propuesta estructural:** patrón de campo/búsqueda con label asociado, nombre
accesible y ayuda opcional; aplicar una comprobación de nombres en formularios
compartidos. No limitarse a otro placeholder.
**Aceptación:** nombres reconocibles en árbol accesible, asociación válida,
misma función en teclado/táctil, sin alterar filtros enviados.
**Evidencia:** `*-focused.json` → `audit-accessibility` y
`notifications-accessibility`; capturas del barrido de ambas rutas.

### UX-03 · P2 · Visual/responsive: cabecera superpone Sucursal y Fecha operativa

**Tres motores:** los rangos de texto se solapan unos **66 px a 960/1024** y
**6 px a 1200**, con el contexto/identidad sintéticos del recorrido enfocado.
A 1280/1440 del mismo escenario ya no se solapan. No se extrapola que toda
identidad falle en todos los anchos.

**Causa:** `layout/app-shell.component.scss:116–120`, partes flexibles con
`min-width:0`; el valor tiene elipsis pero el rótulo `small` conserva nowrap sin
recorte equivalente. El diseño compartido reserva espacio fijo para la fecha,
pero no el mínimo real del rótulo Sucursal.
**Impacto:** se mezclan etiquetas que explican el contexto de toda operación.
**Propuesta:** contrato adaptable del chip compartido: columnas/mínimos claros,
truncado o disposición alternativa de etiquetas, y breakpoint según capacidad.
No cambiar sucursal efectiva ni fecha operativa.
**Aceptación:** rectángulos de texto sin intersección con nombres largos,
contextos de caja, zoom y cinco anchos; valor completo disponible accesiblemente.
**Evidencia:** `*-focused.json` → `context-width`; fuente y capturas de cabecera.

### UX-04 · P2 · Comprensión del formulario: destinatario inicia visualmente vacío

En Configuración de notificaciones el selector aparece en blanco aun teniendo
una opción «Agregar destinatario…». Los tres motores registran
`selectedIndex=-1` y valor vacío, no una selección explícita del placeholder.

**Causa:** `recipientSelection` inicia como `{}` y se enlaza una clave todavía
undefined, frente a una opción con valor `''`; Angular deja la selección sin
opción coincidente. Es distinto de UX-02: una etiqueta accesible no corrige
por sí sola el estado visible del selector.
**Impacto:** cuesta entender qué agregar, especialmente junto al botón genérico
«Agregar». No se demuestra que el backend asigne destinatarios incorrectamente.
**Propuesta:** inicializar/normalizar solo el estado de edición vacío en el patrón
reutilizado de selección, conservando los IDs/valores y la autoridad del backend.
**Aceptación:** instrucción inicial visible; seleccionar y limpiar mantienen
modelo/vista coherentes; no guardan un destinatario por omisión.
**Evidencia:** `notifications-accessibility` en tres `*-focused.json` y captura
`chromium-_configuracion_notificaciones-1440.png`.

### UX-05 · P2 · Teclado/tablas: regiones horizontales sin acceso portable ni nombre

En Reportes → Resumen a 320 px hay cuatro regiones con scroll horizontal.
No declaran nombre/rol/tabindex. Chromium y Firefox pueden enfocarlas por su
comportamiento nativo; **WebKit no acepta el foco en esas regiones**, comprobado
con `focus()` y `document.activeElement`.

**Causa:** envoltorios `.table-wrap` usados solo como contenedores visuales;
los estilos de foco compartidos no hacen enfocables los elementos. No se señala
el scroll horizontal en sí como desborde de página.
**Impacto:** acceso desigual por teclado al contenido situado a la derecha,
con especial dificultad en regiones sin controles enfocables interiores.
**Propuesta:** wrapper de tabla compartido con foco cuando desborda, nombre
vinculado al encabezado y ayuda contextual. Reutilizar el patrón ya aplicado en
Gestión de cartera; no convertir cada pantalla a otra tabla ni ocultar columnas.
**Aceptación:** Tab alcanza la región y flechas desplazan horizontalmente en
WebKit; no atrapar Tab ni crear tab stops innecesarios si no hay desborde.
**Evidencia:** `*-focused.json` → `populated /reportes/resumen`; la medición de
`scrollTables` del barrido identifica otras ubicaciones candidatas, sin declarar
que todas tengan el mismo defecto de teclado hasta comprobarlas.

## Candidatos y oportunidades: no confundir con defectos confirmados

| ID | Tipo/prioridad provisional | Observación y siguiente paso |
| --- | --- | --- |
| C-01 | Accesibilidad, P2 candidato | Empresa y políticas usa role=tablist/tab sin roving tabindex ni manejador de flechas en su plantilla; Préstamos sí tiene ambos. Reproducir el patrón completo de teclas y revisar las otras 20 plantillas con tablist antes de consolidar una directiva. No se afirma que el módulo sea inaccesible por Tab. |
| C-02 | Consistencia, P3 fuente confirmada, recorrido pendiente | Cambio de estado de caja utiliza window.prompt para motivo y después ConfirmationService. Evaluar diálogo compartido de motivo/confirmación; preservar validaciones, permisos y auditoría. La ruta Caja no quedó operativa con el actor del barrido. |
| O-01 | Organización, P3 oportunidad | Nuevo producto y Nuevo empleado muestran 18 controles en DOM; algunos condicionales. Evaluar progresividad por tarea con usuarios, sin quitar requisitos. El número bruto no demuestra formulario innecesario. |
| O-02 | Eficiencia, P3 oportunidad | Roles ofrece 196 permisos, buscador, grupos y seleccionados. Conservar esas ayudas; medir tareas reales antes de proponer pasos/perfiles adicionales. No se considera defecto por ser una lista extensa. |
| O-03 | Organización, P3 oportunidad | Auditoría muestra siete criterios en móvil antes de resultados. Estudiar búsqueda principal más filtros avanzados; no copiar automáticamente la estructura de cartera ni perder criterios. |

Preferencias estéticas (más sombra, otros radios, otro verde/tamaño de título)
no se incorporan como defectos ni justifican una reescritura del diseño.

## Qué se conserva y falsos positivos descartados

- Sin desborde horizontal de documento, botones recortados o controles fuera del
  ancho en las 1141 observaciones registradas, con las limitaciones del detector.
  No garantiza todos los estados poblados o menús.
- Clientes, Usuarios, Productos, Roles, Metas y Pagos: en la reproducción estable,
  foco contenido desde primer control, Escape y devolución de foco correctos.
- Menú de fila: Enter abre, Escape cierra y devuelve foco en los tres motores.
- Modales medidos inmediatamente tras resize dieron coordenadas negativas;
  tras dos frames/estabilización y captura de viewport caben. **Descartado** como
  defecto. Las capturas fullPage de elementos fixed tampoco son prueba suficiente
  de su tamaño real de viewport.
- Los dos switches de Notificaciones tienen nombre mediante aria-label del
  label contenedor. El detector inicial solo leía texto: **falso positivo**,
  descartado al consultar el árbol accesible real.
- El número bruto de controles en DOM puede incluir contenido de details cerrado
  y no debe usarse para afirmar sobrecarga visible, en particular en cartera.
- No hay pageerror en los tres registros. El 503 de planes es una dependencia
  no disponible del ensayo. No se fuerza un plan o excepción para ocultarlo.
- No se reproduce un nuevo fallo de cierre tras guardar: ese caso requiere
  guardar y sus errores reales, fuera de estos recorridos observacionales.
  La evidencia anterior de Nueva meta se conserva y no se revierte su solución.

## Plan de remediación por fases (pendiente de autorización)

1. **Accesibilidad funcional mínima, UX-01/02.** Reutilizar diálogo accesible y
   patrón de campo etiquetado. Pruebas unitarias y E2E de teclado, lector/árbol,
   cancelación con cambios, cierre/error y foco; tres motores. Sin retocar negocio.
2. **Causas compartidas responsive, UX-03/05.** Chip de contexto y contenedor de
   tabla. Matriz de anchos, temas, nombres largos y zoom 200%; alcance gradual
   a envoltorios con el defecto realmente reproducido. No parches por cada ruta.
3. **Coherencia del estado de edición, UX-04.** Selección vacía del destinatario,
   manteniendo payload/API. Probar estado inicial, seleccionar, limpiar, guardar
   rechazado y conservar datos.
4. **Validar candidatos y optimizar tareas, C-01/02 y O-01/03.** Medir recorridos,
   decidir semántica de pestañas y consolidar adaptadores compartidos. La división
   de formularios debe conservar contexto, borradores, requisitos y permisos.
5. **Ampliar certificación.** Caja con actor/jornada autorizados, estados densos y
   vacíos, menús anidados, errores reales y éxito de creación en módulos pendientes;
   completar WebKit por lotes pequeños con capturas acotadas. Dispositivo real,
   VoiceOver/NVDA y Chrome/Edge Windows, contraste y zoom real al 200%.

Cada fase se entrega por defecto reproducido y criterio de aceptación, no por un
objetivo de cambiar todas las pantallas. No crear dependencias ni reemplazar
motores de formularios, seguridad o finanzas.

## Evidencia, comandos y estado de pruebas

Archivos de observación nuevos, sin cambios de aplicación:
`frontend/e2e/ux-audit/{audit,focused}.e2e.ts` y
`frontend/playwright.ux-audit.config.ts`.

Desde la raíz, Node/PG locales en PATH:

```sh
LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.ux-audit.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
UX_AUDIT_FOCUSED=1 LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.ux-audit.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
```

Resultados: barrido **2 PASS / 1 FAIL** (WebKit timeout de captura, no PASS
simulado); enfocado final **3 PASS / 0 FAIL**; `npm run verify` **PASS**.
El arnés también ejecuta su suite de onboarding 10/10; no se presenta como nueva
certificación de este alcance. Solo mediciones sintéticas, sin credenciales en
los JSON. Evidencia ignorada por Git en `artifacts/ux-transversal-audit/`:
`run.log`, `focused.log`, `frontend-verify.log`, `*-audit.json`, `*-focused.json`
y capturas por ruta/ancho/motor.

Capturas representativas:

- [Empleado móvil](../artifacts/ux-transversal-audit/chromium-stable-_empleados-320.png).
- [Notificaciones, selector vacío](../artifacts/ux-transversal-audit/chromium-_configuracion_notificaciones-1440.png).
- [Auditoría móvil](../artifacts/ux-transversal-audit/chromium-_auditoria-320.png).
- [Rol con buscador/grupos ya existentes](../artifacts/ux-transversal-audit/chromium-stable-_roles-1440.png).

Pendientes reales: estados enumerados arriba y ejecución completa WebKit.
No se implementó ninguna de las propuestas. La siguiente acción es elegir una
fase de remediación con estos límites, no desplegar ni modificar bases.


## Cierre de remediación P1 — UX-01 y UX-02

2026-11-08. **GO técnico local exclusivamente de esta fase.** Autorización del
propietario limitada a UX-01/02. No se implementan otras propuestas del informe.

### Corrección mínima implementada

- El diálogo laboral importa `AccessibleDialogDirective`, sin modificar la
  directiva compartida ni crear otro focus trap. Obtiene foco inicial, recorrido
  circular Tab/Shift+Tab y Escape mediante el botón `data-dialog-close` existente.
- Los botones de alta/edición fijan el foco en su origen antes de montar el
  diálogo, siguiendo el patrón de Nueva meta. Safari/WebKit no enfoca siempre
  botones al hacer clic; así la misma directiva puede restaurar un origen concreto.
- `requestClose()` sigue decidiendo descarte y bloqueo durante guardado. Se
  presentan cerrar/cancelar deshabilitados durante `saving`, `aria-busy` en el
  diálogo y errores anunciados con `role=alert`. Se mantienen el servicio de
  cambios pendientes, borrador en memoria, validación, creación, edición y mensajes.
- Auditoría añade un label persistente asociado a `audit-search-query`.
- Notificaciones añade un label asociado al ID del select de destinatarios de
  la regla seleccionada. Ambas etiquetas usan `visually-hidden`, patrón existente;
  no dependen del placeholder y no cambian la distribución visual.
- No cambia ningún valor, mapper, filtro, payload, endpoint, permiso o validación
  del servidor. El estado inicial vacío del destinatario (UX-04) no se corrige.
  Salario, reglas de empleados/nómina, fechas, historia y Financial Core intactos.

### Evidencia RED/GREEN

**Antes de modificar producto:** la suite `ux-p1/accessibility.e2e.ts` reproduce
9/9 fallos esperados, tres en cada motor: búsqueda sin nombre, selector sin
nombre y foco inicial fuera del diálogo. `artifacts/ux-p1/red-e2e.log`.

**Después:** 9/9 PASS, sin skips, en Chromium/WebKit/Firefox. El mismo recorrido:

1. Abre alta con ratón, comprueba foco inicial; Tab y Shift+Tab a 320/768/1440.
2. Cancela un formulario intacto con Escape y comprueba foco en el botón de alta.
3. Escribe un nombre, Escape solicita descarte; «Continuar editando» conserva
   nombre y foco en el campo que originó la confirmación.
4. Envía datos válidos desde UI; para el caso negativo se altera solo el payload
   en tránsito a `firstName=''`. El backend real responde 400. No se simula
   aprobación ni se cambia contrato: la UI conserva su modelo válido para reintentar.
5. Reintenta y retiene la respuesta HTTP tras el 201 real. Durante la espera
   Escape no cierra y cerrar/cancelar están deshabilitados. Liberada la respuesta,
   el diálogo cierra, lista/confirmación se actualizan y el origen recupera foco.
6. Abre edición, comprueba teclado, modifica Departamento, cancela el descarte,
   guarda realmente y confirma cierre/aviso. Reabre, descarta otra modificación
   y verifica que persiste el valor guardado, no el descartado.
7. Localiza ambos filtros por su nombre accesible. Auditoría envía el mismo
   parámetro `search`; seleccionar destinatario conserva `TYPE:ADMIN` sin guardar.

La confirmación vuelve al elemento que la abrió, no siempre al botón Cerrar:
una expectativa inicial de la prueba pedía ese botón tras usar Escape desde la
raíz del diálogo. Se ajustó el recorrido para originar Escape en Nombre y exigir
que vuelva a ese mismo campo; no se cambió la directiva compartida para satisfacer
una expectativa incorrecta.

### Pruebas unitarias y cierre completo

`frontend verify:full`: **1698/1698 PASS**, tipos, arquitectura, entitlements y
build de producción PASS. Cuatro casos nuevos (+4 desde1694), ninguno retirado:
dos de diálogo (foco/cierre y descarte/guardado/error), uno de Auditoría y uno
de Notificaciones. Se conservan las pruebas previas de empleados, salarios,
préstamos, cartera, metas, pagos y seguridad.

El primer montaje unitario aislado dio 24/26: un cambio programático no marcaba
la vista para revisión, y el selector del test buscaba `[name]` manejado por
NgModel. Se corrigió únicamente el montaje/consulta (markForCheck e ID asociado).
La suite completa posterior1698/1698 valida ambos casos. Se conserva el log
inicial `unit.log`; el resultado final está en `verify-full.log`.

### Regresiones preservadas

| Familia | Chromium | WebKit | Evidencia |
| --- | ---: | ---: | --- |
| Metas: éxito, rechazo, cancelación, formato y distribución | 4/4 | 4/4 | Parte aprobada de `regressions.log` |
| Préstamos: expediente, pestañas, anexo y traslado | 8/8 | 8/8 | Chromium en `regressions.log`; `regression-loan-webkit.log` |
| Cartera: filtros/vistas, asignación/historial y regresión PostgreSQL | 2/2 | 2/2 | `regression-portfolio-chromium.log`; WebKit en `regressions.log` |
| Recibos: vista, impresión, PDF, integridad, acceso y configuración | 8/8 | 8/8 | `regression-receipt-{chromium,webkit}.log` |

**44 casos/motor cubiertos con éxito en las tandas indicadas**, no una única
primera tanda44/44. La tanda combinada dio26 PASS/4 FAIL/14 no ejecutados: colisión
de la semilla de sucursal NORTE entre motores y saturación de autenticación/API
al concatenar suites concebidas para ejecutarse separadas. No se considera PASS.
Las partes fallidas y no alcanzadas se repitieron con PostgreSQL nuevo por
familia/motor; no se cambiaron límites, permisos, pruebas existentes ni aserciones.
Préstamos, cartera, metas y recibos no fueron modificados durante esta fase.

Regresión de recibos con `E2E_EDGE_HEADERS=1`: CSP real renderizada del template
Nginx, sin relajar sandbox ni política. Prerrequisito Jinja2 preparado en un
Python temporal; no se introduce dependencia de aplicación o cambios de lockfile.
El arnés también ejecuta sus10 pruebas de onboarding, separadas del conteo anterior.
No se repiten P0/global financiera por no modificar semántica o backend; la suite
PostgreSQL afectada de cartera se ejecuta con runtime real y RLS.

### Reproducción y archivos

```sh
LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.ux-p1.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
cd frontend
npm run verify:full
```

Regresiones aisladas desde raíz, con Node24/PG17 en PATH y Python con Jinja2:

```sh
PYTHON=/ruta/python-con-jinja E2E_EDGE_HEADERS=1 UX_P1_REGRESSION=receipt UX_P1_BROWSER=webkit LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.ux-p1-regression.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
```

Familias soportadas: `receipt`, `loan`, `portfolio`. Metas mantiene su config
oficial `playwright.goal-modal.config.ts`. Cada ejecución levanta PostgreSQL
desechable. No ejecutar varias suites que compartan `.tenant.json` simultáneamente.
`UX_P1_RED=1` solo acorta el timeout de expectativa durante la reproducción RED;
no omite pruebas ni cambia comprobaciones.

Código afectado: `employee-form-dialog.component.{ts,html}`, origen de foco en
`employees.page.{ts,html}`, etiquetas en `audit.page.html` y
`notifications.page.html`. Pruebas unitarias dueñas y
`notifications-accessibility.spec.ts`; E2E `ux-p1/accessibility.e2e.ts` y dos
configuraciones de test nuevas. Directiva compartida sin cambios.

Evidencia en `artifacts/ux-p1/`: RED, GREEN, verify completo, matriz de regresiones,
logs y capturas `chromium-employee.png`, `webkit-employee.png`, `firefox-employee.png`.
Sin credenciales ni tokens en la documentación.

### Riesgos residuales y límites

No hay bloqueo conocido en UX-01/02 dentro del alcance probado. No certifica
WCAG global, lector de pantalla humano, Safari instalado ni Windows/Edge.
El build mantiene avisos preexistentes de otros módulos. UX-03/04/05 siguen
pendientes y no se declaran corregidos por esta entrega. No autoriza deploy.
Sin acceso a producción ni bases persistentes; sin migraciones, versión,
reglas financieras, permisos, commit, push ni tag. Se conserva todo trabajo previo.


## Cierre de remediación fase 2 — UX-03 y UX-05

2026-11-08. **GO técnico local del alcance UX-03/05.** Sin ampliación a UX-04,
cambios financieros, API, permisos, versión, dependencias, schema o bases persistentes.
Se preserva el working tree previo; no se realiza commit, push, tag ni deploy.

### Causas y correcciones compartidas

**UX-03:** el contenedor flex permitía encoger las partes del contexto, pero sus
rótulos no contenían su texto. El ancho total de ventana tampoco representaba el
espacio disponible tras la barra lateral y el zoom. Se contienen rótulos y valores
con elipsis y se distribuye la cabecera mediante consultas al ancho de su área de
trabajo: búsqueda, contexto y acciones pasan a filas cuando es necesario. No se
ocultan acciones para hacerlas caber. Los textos completos permanecen en DOM,
títulos y nombre accesible del grupo; el selector conserva las opciones completas.
No cambia la selección efectiva de sucursal, empresa ni fecha operativa.

**UX-05:** el scroll horizontal no tenía acceso portátil mediante Tab ni asociación
consistente con su encabezado. Nueva `AccessibleTablesDirective`, aplicada una vez
al contenido del shell, reutiliza los contenedores existentes `.table-wrap`,
`.table-wrapper` y `.table-scroll` que contienen una tabla real. Solo añade una
parada de Tab cuando existe desbordamiento horizontal desplazable; cuando cabe,
`tabindex=-1` evita también el foco implícito de Chromium. Respeta nombres y roles
autorizados existentes, y asocia los demás con caption/encabezado precedente.
El contorno de foco compartido incluye los tres contenedores.

WebKit necesitó atender flechas izquierda/derecha cuando la propia región tiene
foco; no se interceptan controles de las celdas, modificadores, Tab ni Shift+Tab.
El foco puede salir normalmente. ResizeObserver y MutationObserver reconocen
cambios de ancho, contenido y navegación; se agrupan mediciones por frame fuera
de Angular. Al retirar elementos o destruir el shell se liberan observadores,
referencias y atributos generados. No cambia columnas, acciones ni datos.

Inventario estático: 59 archivos candidatos en
`artifacts/ux-p2/table-container-candidates.json`; **no equivale a 59 pantallas
validadas manualmente en todos sus estados**. Grillas sin tabla HTML, overlays
fuera del contenido principal y tabindex negativos deliberados no se incorporan
automáticamente. No se reconstruyen componentes ni contratos de los módulos.

### Evidencia RED y ajustes de las pruebas

La auditoría original conserva el solapamiento medido: aproximadamente66px a
960/1024 y6px a1200 en tres motores (`artifacts/ux-transversal-audit/*-focused.json`).
La reproducción automatizada nueva dio **6 fallos esperados**: tres por nombre
accesible estático que no conservaba el contexto completo y tres por ausencia de
`tabindex=0` en una tabla realmente desbordada. El primer fallo de cabecera corta
antes de terminar la matriz; no se presenta como una nueva medición completa del
solapamiento. Evidencia: `artifacts/ux-p2/red.log` y capturas `red-*`.

La medición de controles a200% encontró además botones fuera del ancho disponible
a320/768: se corrigió la distribución del shell, manteniendo las aserciones.
La verificación posterior de una tabla que pasa de desbordada a ajustada falló
inicialmente solo en WebKit: Tab omitía el botón implícitamente enfocable usado
como siguiente control del montaje. Se usó un input explícito como destino estable;
se sigue exigiendo que Tab salte la región ajustada y llegue al control siguiente.
No se relajó ninguna aserción ni se cambió el producto para satisfacer ese montaje.

### Resultados GREEN del árbol final

| Validación | Resultado |
| --- | --- |
| Unitarias de la directiva compartida | 5/5 PASS |
| `frontend npm run verify:full`, incluido build de producción | 1703/1703 PASS; tipos, arquitectura y entitlements PASS |
| Fase2, Chromium/WebKit/Firefox | 6/6 PASS |
| Regresión UX-01/02, tres motores | 9/9 PASS |
| Préstamos, Chromium/WebKit | 8/8 por motor |
| Cartera, Chromium/WebKit | 2/2 por motor; regresión backend/PostgreSQL afectada con RLS |
| Recibos, Chromium/WebKit y CSP real del template | 8/8 por motor |
| Metas, Chromium/WebKit | 4/4 por motor |

Las cuatro últimas familias suman44 ejecuciones de casos entre ambos motores,
todas con éxito en tandas separadas; no44 por navegador. PostgreSQL es desechable y el navegador bloquea
peticiones externas. No se ejecutan nuevas suites financieras globales/P0 porque
solo cambia presentación y teclado; esto no constituye recertificación financiera.

Matriz de fase2:320,375,768,960,1024,1200,1280 y1440px; claro/oscuro; zoom CSS100/200%.
Por motor:32 combinaciones de cabecera,32 de tabla real y un caso dinámico que
comprueba la eliminación de la parada de Tab al desaparecer el desbordamiento.
Además, tres capturas por motor con sucursal elegida larga y empresa larga.
Se comprueban límites de los controles, ausencia de superposición, nombre accesible,
Tab, flechas y salida de foco. No basta un screenshot para dar esos pasos por probados.

Evidencia local ignorada por Git: `artifacts/ux-p2/green.log`, `unit.log`,
`verify-full.log`, `regression-*.log`, `{chromium,webkit,firefox}-{header,tables}.json`,
96 capturas `green-*` y nueve `*-long-branch-*.png`. Ejemplos:

- Antes: `artifacts/ux-p2/red-webkit-960-light-1.png`.
- Después: `artifacts/ux-p2/green-webkit-960-light-1.png`.
- Ancho1024/200%: `artifacts/ux-p2/green-webkit-1024-light-2.png`.

### Reproducción y límites

Desde raíz, con Node24 y PostgreSQL17 en PATH:

```sh
LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.ux-p2.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
```

Desde frontend, con CHROME_BIN apuntando al Chromium instalado:

```sh
npm run verify:full
```

`UX_P2_RED=1` acorta únicamente el timeout de expectativas; no deshabilita
comprobaciones. El E2E rechaza bases distintas del arnés temporal autorizado.
Las regresiones usan los comandos de P1, PostgreSQL nuevo por familia/motor y
Python con Jinja2 para las cabeceras CSP de recibos.

**Límites:** zoom CSS200%, no automatización de la barra de zoom del navegador;
los media queries se validan también con los ocho tamaños independientes. Motores
Playwright locales, no Windows/Edge ni Safari instalado ni lector de pantalla
humano. No certifica WCAG global ni todos los estados de los59 archivos candidatos.
El build termina correctamente con avisos de imports/optional chains y presupuestos
CSS: el shell queda en12.64kB frente al aviso de12kB; no se elevan los presupuestos.
UX-04 continúa pendiente, fuera de esta fase. No hay bloqueo demostrado en UX-03/05
dentro de la cobertura ejecutada; este GO local no autoriza ni certifica producción.

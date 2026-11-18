# AlgoBack billing P3: tarjetas y 3DS


> Contrato vigente de recuperación: cuentas vinculadas no crean sesiones al
> abrir la vista, y no reciben tokens de eliminación sin evidencia por ID de
> tarjeta/obligaciones. Los flujos de las etapas previas descritos abajo quedan
> sujetos a esa protección. Estado terminal y nuevas altas posteriores requieren
> contrato verificable. Véase [Billing recovery](ALGOBACK_BILLING_FINAL.md#billing-recovery--subscription-lifecycle--recuperación-focalizada).

P3 mantiene schema 108. Una sesión de pago es efímera y no pertenece a la
base de datos.

## Fronteras

- Angular pide `POST /api/subscription/billing/payment-session` con uno de tres
  propósitos (`elegir_tarjeta`, `agregar_tarjeta`, `eliminar_tarjeta`). El
  backend obtiene el tenant de la sesión y exige `subscription.manage` y
  vínculo. Elegir/agregar aplican reglas de suscripción; la eliminación delega
  elegibilidad al contrato #22 de AlgoBack. Luego llama #12 con HMAC.
- La respuesta interna contiene únicamente `token`, `expiresAt` y
  `modalBaseUrl`. Ninguna credencial S2S sale del backend.
- Angular guarda el token solo en una propiedad privada en memoria. Usa
  `fetch` directo a `/pago-externo/*`, `credentials: omit`, sin interceptores,
  stores, storage, telemetry ni proxy de la aplicación.
- PAN, expiración y CVC viven solo en el formulario, viajan Angular → AlgoBack
  y se borran después de enviar, cerrar, expirar o destruir el componente.

## Contrato oficial de alta y elegibilidad

La respuesta oficial de AlgoBack del 2026-10-02 especifica para el POST
directo `/pago-externo/metodos-pago` los campos `cardNumber`, `expiration`,
`cvc`, `nombreTarjetahabiente`, `marcarPredeterminado` y `browserInfo`. La forma
interna de `browserInfo` se entrega junto con credenciales; mientras esa
especificación no esté incorporada aquí, los campos concretos de navegador
requieren confirmación de AlgoBack antes de afirmar validación real. El
formulario envía los datos directamente a AlgoBack y los borra después.

Antes de contratar, Angular crea una sesión nueva `elegir_tarjeta` y consulta
`GET /pago-externo/metodos-pago` desde el navegador. La respuesta solo incluye
métodos activos y no permite validar fecha de vencimiento ni recencia; el
frontend ya no habilita por una lista no vacía: exige verificación explícita
y coincidencia por ID con aptitud fresca de #21. La consulta es automática
al entrar. Inmediatamente antes de crear o cambiar una suscripción, backend llama mediante HMAC el
`GET /api/w/clientes/:tenant_id/metodo-pago` (#21). El esquema valida tenant,
tarjeta seleccionada, vencimiento, número de tarjetas y `apta_para_cobro`.
Solo se envía #2 si AlgoBack devuelve `apta_para_cobro: true`. El resultado se
usa en memoria y no se persiste ni se confía en un valor del navegador. #21 y
#2 son peticiones distintas y la condición no es atómica.

AlgoBack cobra la tarjeta predeterminada o, si ninguna está marcada, la activa
más reciente. Su respuesta #21 describe exactamente esa tarjeta y calcula su
vigencia con fecha de República Dominicana. Una tarjeta sin vencimiento legible
no es apta. La tarjeta recurrente de una suscripción sigue derivándose de
`GET /api/w/suscripciones/:id`, distinto de la lista de métodos del tenant.

## Eliminación de tarjeta

La respuesta oficial ahora define `DELETE /pago-externo/metodos-pago/:id`
con un token de payment-session cuyo propósito es exclusivamente
`eliminar_tarjeta`. La UI pide confirmación y una sesión nueva, llama la ruta
directamente desde el navegador con el ID real, muestra el mensaje contractual
y vuelve a consultar #13. Se preservan los errores remotos `403`, `404` y
`409` sin simular cambios locales. AlgoBack es autoridad de cobros en curso,
suscripciones activas/suspendidas y dependencias de otras empresas. Al borrar
una predeterminada, AlgoBack asigna la más reciente según el contrato.

## 3DS

Actualización de finalización 2026-11-17: se reconoce `data.estado=procesando`
como no terminal. Se conserva iframe/polling en la autorización original;
vencimiento sin resultado queda indeterminado, recuperable por lectura. El
registro 3DS se cierra automáticamente solo tras aprobación y método exacto en
lista autorizada. No cambia el motor de pagos ni `/pagos-3ds/term` remoto.
[Corrección, RED/GREEN y resultados](../../frontend/docs/PAYMENT_METHOD_3DS_FINALIZATION_2026-11-17.md).


La máquina local usa `method`, `challenge`, `processing`, `approved`,
`rejected`, `expired` y `error`. Solo acepta los estados contractuales de
AlgoBack, valida que cada iframe use exactamente el origen configurado, evita
continuaciones concurrentes y consulta estado cada 2.5 segundos. Todo timer,
request e iframe se elimina en estados terminales y al destruir el componente.

Un 200 al registrar o elegir tarjeta no convierte localmente la suscripción en
READY. Si ya existe una suscripción remota, Angular solicita reconciliación y
el backend confirma el estado con #4. Durante la prueba puede agregarse una
tarjeta antes de contratar; en ese caso no se consulta el historial ni se pide
reconciliación hasta que exista la suscripción remota.

## Despliegue

Nginx añade únicamente `ALGOBACK_BILLING_MODAL_BASE_URL` a `connect-src` y
`frame-src`. No agrega wildcard ni cambia `script-src`. El CORS de AlgoBack
debe permitir el origen HTTPS exacto del frontend; el CORS del backend de la
aplicación no se amplía.

Las pruebas automatizadas usan respuestas locales simuladas. No se ejecutan
tarjetas ni operaciones monetarias; E2E queda bloqueado hasta disponer de un
ambiente inequívocamente identificado como sandbox/test.


## Hotfix de registro 3DS — evidencia y alcance (2026-10-12)

### A–C. Causa comprobada y contrato

Producto detectado 1.3.23; schema 153. Se preservó el diff anterior de cobranza.
La captura del operador muestra sesión interna 201 y POST directo de tarjeta 200
con success=true, requiere3DS=true, paso=method, sid y methodFormUrl. No es una
aprobación. `AlgoBackPaymentApiService.readFlow` exigía iframes.method y
iframes.challenge simultáneos y lanzaba RESPONSE_INVALID al no existir ese objeto.
El componente convertía ese código en el mensaje reportado. La prueba que usa
la estructura real, con valores sintéticos, reprodujo exactamente la excepción.

La búsqueda de fuente y documentación vigente local encontró las rutas #15
GET `/pago-externo/3ds/:sid/estado` y #16 POST `/continuar` con body vacío en
la matriz canónica. El consumidor anterior valida success/estado
(aprobada/rechazada/pendiente), y metodoPago cuando viene. La misma matriz
conserva el formato anterior iframes.method/challenge. P0 cita
PROMPT-ALGOCREDITO-INTEGRACION-PAGOS.md y ENTREGA-ALGOCREDITO.md, que no están
incluidos en este checkout. La forma de respuesta de #16 explícitamente no
está especificada en el consumidor anterior; no se convierte esa ausencia en
evidencia de compatibilidad con un nuevo challenge.

### D–E. Cambios y flujo soportado

- Se acepta la etapa inicial paso=method con methodFormUrl y SID válido,
  aplicando el mismo control de origen HTTPS. Challenge pasa a ser opcional
  en el modelo local; no se construye ni inventa su URL.
- Se conserva el formato anterior con ambos iframes. Tras cargar method se
  reutiliza #16 y se consulta #15. Si no hay URL challenge documentada en la
  respuesta inicial y #15 sigue pendiente, se muestra procesamiento, con
  polling y expiración existentes. Nunca se declara éxito por iframe/load.
- El resultado aprobado debe identificar una tarjeta activa incluida en la
  lista autorizada de la sesión, antes y después de marcarla predeterminada.
  Se eliminó la inferencia por cualquier ID nuevo, que podía seleccionar una
  tarjeta agregada en otra pestaña. Reconciliación de suscripción permanece
  separada y delegada a #4. No se inicia cargo por este cambio.
- Cancelación/expiración invalidan respuestas tardías y limpian transporte,
  formulario e iframe. POST fallido/incierto termina la sesión de tarjeta; no
  hay replay automático. Un nuevo intento debe consultar los métodos antes.
- La apertura desde contratación expande la sección nativa details que
  contiene el modal. El E2E reprodujo el diálogo invisible; el test de página
  reprodujo details.open=false después de abrir. Corrección únicamente visual.
- Mensajes de verificación y fallos evitan exponer RESPONSE_INVALID/JSON/SQL
  al usuario. Se conserva un código interno estable, sin logs de payloads.

### F. Seguridad y datos de tarjeta

DPoP/autenticación/permisos/tenant permanecen en la sesión interna. El navegador
continúa con Bearer efímero solo hacia el origen de AlgoBack, credentials=omit,
redirect=error, timeout=15s y sin interceptores, almacenamiento ni logs de PAN/CVC.
No se añaden postMessage ni callbacks considerados prueba de éxito. La
confirmación viene de respuestas autenticadas del proveedor y consulta de lista.
No se cambiaron CSP, CORS, sandbox, permisos ni Financial Core.

La captura muestra Access-Control-Allow-Origin exacto de AlgoCrédito. Una
consulta pública HEAD de la portada de AlgoCrédito confirmó frame-src y
connect-src con el origen de tarjetas. Las cabeceras restrictivas de JSON/API
no prueban las cabeceras de las páginas method/challenge. Sin una sesión
legítima de prueba no se verifican esas páginas: quedan por confirmar sus
frame-ancestors/X-Frame-Options y la CSP de AlgoBack para el emisor.

Safari real no se certifica con Chromium. Sus reglas de cookies/almacenamiento
requieren verificar el documento real del proveedor; no se desactiva ninguna
protección. Referencias primarias: [WebKit](https://webkit.org/tracking-prevention/)
y [eventos iframe](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe).

PAN/CVC se capturan en un formulario servido por AlgoCrédito y existen
transitoriamente en su DOM/JavaScript, aunque no pasan por su backend ni se
persisten. Esto no equivale a un formulario enteramente alojado por el proveedor
ni certifica exclusión del alcance PCI. Debe validarse ese alcance con el
proveedor/adquirente; el hotfix no rediseña la captura ni proclama cumplimiento.

### G–J. Pruebas, archivos y límites

RED comprobados: estructura inicial real → RESPONSE_INVALID; aprobación de
método ausente en lista → éxito falso; modal dentro de details cerrado; POST
timeout que mantenía abierta la sesión de alta. Pruebas agregadas conservan
los escenarios positivos y usan exclusivamente valores sintéticos.

Archivos funcionales: API directa de tarjetas TS; componente tarjetas TS/HTML;
página de suscripción TS/HTML. Pruebas: sus specs, billing.e2e.ts y fixture
billing-e2e-server.ts. Este último solo agrega la estructura inicial observada
al simulador; la aprobación/challenge son respuestas del contrato local
anterior, no evidencia del protocolo nuevo en producción. No se alteran
backend productivo, migraciones, versión, DB persistentes ni el core financiero.

Dependencia concreta: confirmar cómo #16/#15 entregan el challenge en el
contrato vigente después de una respuesta que solo contiene methodFormUrl, y
cómo identifican el método registrado al terminar. No hay payload actual de
esa etapa ni originales contractuales en el checkout; no se inventan campos
como challengeFormUrl ni rutas derivadas. Idempotencia efectiva del proveedor
y restricciones de SID/tenant requieren validación externa.

Veredicto: PARTIALLY COMPLETED. La incompatibilidad inicial y defectos locales
demostrados se corrigen; challenge actual completo, Safari y registro real
siguen pendientes de contrato/entorno seguro del proveedor. No se utilizaron
los tokens enviados por el operador, tarjetas reales ni cargos reales. No
commit, push, tag ni deploy; no se declara READY FOR PRODUCTION.


### Resultados finales del hotfix

| Validación | Resultado final |
| --- | --- |
| Frontend suscripciones focal | 97/97 PASS |
| Frontend completo verify:full | 1258/1258 PASS; tipos app/spec, arquitectura y build producción PASS |
| Backend relacionado (contratos/seguridad/arquitectura) | 112/112 PASS, 0 SKIP |
| Typecheck y build backend | PASS |
| PostgreSQL billing aislado dentro del E2E | 12/12 PASS, 0 SKIP; runtime NOSUPERUSER/NOBYPASSRLS |
| E2E oficial loopback | 32/32 PASS; nuevo methodFormUrl más flujo anterior, sin tarjetas/cargos reales |
| Render Nginx/CSP | PASS; Jinja2 instalado exclusivamente en entorno temporal de pruebas |
| git diff --check | PASS |

E2E RED de diálogo invisible: 1 FAIL/31 NOT RUN. Después surgieron selectores
retirados/ambiguos del mismo gate; se corrigió únicamente la selección de la
acción existente y el mensaje autorizado, conservando assertions y timeout
productivo de 15s. Recorrido final completo PASS con todos los casos. No se
convierten esas respuestas simuladas en contrato confirmado del nuevo
challenge ni en validación Safari real. Los primeros intentos de render fueron
omitidos por Jinja2 ausente; se ejecutó el test final mediante un venv temporal
y pasó, sin cambios de dependencias distribuidas.

Archivos exactos de esta tarea (diff separado del estado de entrada):

- `backend/docs/ALGOBACK_BILLING_P3.md`
- `backend/test/fixtures/billing-e2e-server.ts`
- `docs/ARCHITECTURE.md`
- `docs/DECISIONS.md`
- `docs/PROJECT_STATE.md`
- `docs/TESTING.md`
- `frontend/e2e/billing/billing.e2e.ts`
- `frontend/src/app/features/subscription/components/algoback-payment-methods.component.html`
- `frontend/src/app/features/subscription/components/algoback-payment-methods.component.spec.ts`
- `frontend/src/app/features/subscription/components/algoback-payment-methods.component.ts`
- `frontend/src/app/features/subscription/data-access/algoback-payment-api.service.spec.ts`
- `frontend/src/app/features/subscription/data-access/algoback-payment-api.service.ts`
- `frontend/src/app/features/subscription/pages/subscription.page.html`
- `frontend/src/app/features/subscription/pages/subscription.page.spec.ts`
- `frontend/src/app/features/subscription/pages/subscription.page.ts`


## Reconciliación final de tarjeta aprobada (2026-10-12)

Entrada detectada: producto 1.3.24, HEAD ce96346, schema 153, working tree limpio.
La operación real del usuario confirma POST continuar 201 con success=true,
data.verificado=true y anulacionOk=true; GET estado 200 con success=true,
data.estado=aprobada y data.metodoPago.verificado=true. No se repitió esa operación
real ni se utilizaron tarjetas o credenciales del operador.

### Causa y RED

`AlgoBackPaymentApiService.threeDsStatus` leía estado/metodoPago en la raíz.
Rechazaba el envelope data y además el lector de método solo admitía cuatro
campos, excluyendo verificado. Prueba RED: la estructura observada lanza
RESPONSE_INVALID. `AlgoBackPaymentMethodsComponent.approved` trataba método
todavía ausente, timeout o fallo posterior de lista/selección como error
terminal, borrando el resultado confirmado. RED adicional: se esperaba
confirmación pendiente y se obtenía error. La lectura de estado perdida después
de un POST verificado también se reprodujo como error de red.

### Corrección y estados

Se conserva el envelope anterior y se incorpora data. El método usa la misma
validación de metadata segura que la lista; no se guardan los campos completos
ni se amplían claves para PAN/CVC. Si la aprobación trae metadata incompleta,
se conserva solo su ID entero válido y se busca exactamente ese ID en la lista.
Sin ID no se infiere una tarjeta por coincidencias ni por cualquier nuevo método.

Estados adaptados al componente existente:

| Concepto | Estado UI | Condición |
| --- | --- | --- |
| VERIFYING | method / challenge / processing | Aún sin confirmación remota |
| VERIFIED_SYNCING | verified-syncing | Aprobación remota conservada, actualizando lista |
| COMPLETED | approved | Método identificado presente en lista y selección original confirmada |
| PENDING_CONFIRMATION | pending-confirmation | Falta información, demora, permisos, expiración o lectura posterior fallida |
| FAILED | rejected / error / expired | Rechazo real o fallo/expiración anterior a confirmación |

La sincronización permite tres rondas de lectura, separadas por 2500ms cuando
la lista falta o hay fallo transitorio. Si debe ejecutarse la selección
predeterminada original, se hace una vez y se añade una lectura inmediata para
confirmarla (máximo cuatro GET de lista por ronda de recuperación). No se
reintentan automáticamente alta de tarjeta, continuar, selección ni cargos.
429, errores de contrato y autorización no generan retry automático.

POST continuar verificado no se convierte por sí solo en registro final: si
GET estado falla, queda una verificación confirmada pero pendiente de identidad
del método. La consulta manual renueva únicamente payment-session elegir_tarjeta
y usa GET estado si falta ID, seguido de las lecturas de lista. Conserva la
referencia 3DS exclusivamente en memoria hasta cerrar; no la registra ni persiste.
Una selección cuyo POST quedó incierto se confirma por lectura sin repetirlo.

Mientras sincroniza se muestra «Tarjeta verificada. Actualizando métodos de
pago...». Pendiente ofrece consulta segura; nunca muestra FAILED por un timeout
posterior a aprobación. Al completar aparece «Tarjeta registrada correctamente.».
La sección Tarjetas y pagos actualiza su resumen desde la misma lista autorizada.
Un fallo de reconciliación de suscripción sigue siendo separado y no revoca el
registro de tarjeta. Se eliminó el texto de error duplicado del terminal.

### Seguridad y alcance

Sesión del tenant, DPoP interno, Bearer efímero, origen HTTPS, CSP/CORS, sandbox
y permisos originales intactos. No se añadieron listeners postMessage ni
confirmación por iframe/load. Cancelación/expiración cancela esperas y descarta
respuestas de generaciones anteriores. Tras confirmar, expiración conserva
la aprobación como pendiente. Sin nuevas migraciones, versión, datos persistentes,
Nginx, backend productivo ni Financial Core.

### Pruebas y límites

Pruebas cubren aprobación disponible; lista vacía/demorada; red/timeouts;
recuperación con nueva sesión; ID mínimo o inválido; selección incierta;
expiración anterior/posterior a aprobación; cancelación; doble clic; rechazo
auténtico; actualización de resumen; ausencia de alta adicional y recarga.
El E2E usa respuestas observadas con datos sintéticos y proveedor de loopback.
La primera ejecución ampliada llegó a 31 PASS, 1 FAIL y 2 NOT RUN por HTTP 429
del límite real de API; se conserva la evidencia. El harness ahora respeta
RateLimit-Remaining/Reset entre escenarios, sin elevar límites ni ocultar
rechazos ni relajar assertions.

La operación real es evidencia del usuario. Las pruebas de esta tarea no
certifican una nueva operación productiva, un challenge bancario real en Safari
ni el contrato completo de todas las respuestas de challenge. Pendientes
externos del addendum anterior conservan su alcance independiente.


### Resultado final de reconciliación

| Validación | Evidencia final |
| --- | --- |
| Suscripciones frontend dirigido | 115/115 PASS |
| Frontend completo verify:full | 1276/1276 PASS; tipos app/spec, arquitectura (558 archivos), producción PASS |
| E2E oficial billing loopback | 34/34 PASS, sin casos omitidos |
| PostgreSQL billing dentro del gate | 12/12 PASS, 0 SKIP, runtime no privilegiado |
| git diff --check | PASS |

COMPLETED para el falso error y reconciliación final descritos. No significa
validación nueva de producción ni de challenge real en Safari. Versión/schema
no cambiaron (1.3.24/153). Financial Core permanece protegido y sin cambio
semántico. No commit, push, tag ni deploy.

Archivos de esta tarea:

- frontend/src/app/features/subscription/data-access/algoback-payment-api.service.ts y spec: envelope, metadata y conservación de verificación POST.
- frontend/src/app/features/subscription/components/algoback-payment-methods.component.ts/HTML/spec: sincronización acotada, pendiente, recuperación, cancelación y UX.
- frontend/e2e/billing/billing.e2e.ts: escenarios reales de consumidor con simulador y ritmo basado en headers del límite real.
- backend/test/fixtures/billing-e2e-server.ts: respuestas observadas sanitizadas y demora/fallo de lista, solo pruebas.
- ALGOBACK_BILLING_P3, ARCHITECTURE, DECISIONS, PROJECT_STATE y TESTING: decisiones, contratos y evidencia.


## Presentación del registro de tarjetas — pulido UX (2026-10-12)

Entrada detectada limpia: producto 1.3.25, HEAD 1672311, schema 153. Cambios
exclusivamente de presentación y navegación sobre el componente existente.

- Confirmación final compacta con icono, marca y últimos cuatro dígitos del
  método ya confirmado en la lista; no se muestra una tarjeta inferida.
- Verificando/confirmando usan una presentación de progreso consistente.
  Se anima el ancho y la altura mínima durante 220ms, sin alterar timers o
  estados del pago. prefers-reduced-motion desactiva las animaciones.
- La captura móvil inicial mostró espacio vacío al confirmar: esa etapa
  usa ahora el mismo ancho compacto y altura automática de la confirmación.
  Las pruebas de navegador comprueban el tamaño tanto al sincronizar como
  al completar; no se reduce el espacio del iframe del banco.
- Confirmación/pendiente/rechazo dejan de ocupar toda la pantalla en móvil.
  Las etapas con iframe conservan dimensiones, sandbox, URL y evento load
  anteriores. No se ocultan ni eliminan recursos antifraude.
- Se elimina la frase operativa sobre confirmación de suscripción por AlgoBack.
  El aviso de privacidad conserva la identidad del proveedor y precisa que
  el formulario no guarda número completo/CVC; no afirma que AlgoBack borre
  datos al cerrar. No es certificación PCI ni una nueva declaración legal.
- Tras éxito se ofrece Listo; Elegir plan solo si no hay suscripción vinculada
  y la política existente canSelectPaidPlan permite esa acción. La acción
  cierra el modal y llama scrollToPlans existente; no contrata, cobra ni
  reactiva una suscripción. Estados vinculados conservan sus acciones actuales.
  El encabezado de planes recibe el foco para continuar con teclado.
- Se reutiliza AccessibleDialogDirective: foco, restauración, Tab y Escape
  hacia el mismo cierre existente. No modifica el documento del emisor.

Pruebas y evidencia visual usan exclusivamente el simulador de loopback.
Las capturas opcionales solo se generan cuando no hay campos de entrada
de tarjeta, y se guardan bajo /tmp/algocredito-card-ux/. Traces/HAR/video y
capturas automáticas permanecen deshabilitados. No se capturan tarjetas reales.

El runner canónico admite elegir Chromium/Chrome, WebKit o Firefox para una
base efímera nueva por ejecución; móvil configura viewport 390×844 y touch.
No se salta ningún caso del gate ni se modifica el producto para el test.
WebKit automatizado no es Safari instalado ni una prueba de un banco real.

Comparación de entrada/salida: submitCard, onThreeDsFrameLoad, applyThreeDs,
approved y recuperación permanecen intactos; API de tarjetas, backend
productivo, schema, baseline, Financial Core, Nginx, CSP/CORS y dependencias
del producto no se modifican. No commit/push/tag/deploy.

Diagnósticos intermedios: el primer recorrido móvil falló al intentar abrir una
sección con el menú lateral cerrado; el test ahora utiliza el botón existente
Abrir menú. Firefox se detuvo en el selector de contraseña durante el login
del fixture; se selecciona el input existente por name/autocomplete, evitando
el texto combinado del botón Mostrar contraseña. No se modificaron sidebar,
autenticación, límites ni permisos para superar esas pruebas. Ambos intentos
fallidos quedaron registrados (1 FAIL/34 NOT RUN cada uno).

Archivos del pulido UX:

| Archivo | Cambio / razón |
| --- | --- |
| frontend/src/app/features/subscription/components/algoback-payment-methods.component.html | Progreso, confirmación, tarjeta enmascarada, acciones y aviso de privacidad |
| frontend/src/app/features/subscription/components/algoback-payment-methods.component.scss | Tamaños compactos, transiciones, móvil y reduced-motion |
| frontend/src/app/features/subscription/components/algoback-payment-methods.component.ts | Datos de presentación, navegación explícita, diálogo accesible y mensajes de usuario |
| frontend/src/app/features/subscription/components/algoback-payment-methods.component.spec.ts | Elegibilidad, método confirmado y ausencia de contratación implícita |
| frontend/src/app/features/subscription/pages/subscription.page.html | Reutilización de permisos/política y destino de planes |
| frontend/src/app/features/subscription/pages/subscription.page.ts | Navegación con foco y reduced-motion |
| frontend/e2e/billing/billing.e2e.ts | Dimensiones, navegación sin cargos, capturas sintéticas y navegación del fixture entre navegadores/móvil |
| frontend/playwright.billing.config.ts | Selección opcional del motor y emulación móvil, solo pruebas |
| backend/docs/ALGOBACK_BILLING_P3.md | Evidencia canónica del pulido |
| docs/TESTING.md | Comandos reproducibles y límites de navegador/privacidad |
| docs/PROJECT_STATE.md | Estado local de la mejora |

### Validación final del pulido UX

| Validación | Resultado sobre código final |
| --- | --- |
| Frontend suscripciones dirigido | 118/118 PASS |
| Frontend completo verify:full | 1279/1279 PASS |
| Tipos app/spec y arquitectura | PASS, 558 archivos de arquitectura |
| Build producción | PASS |
| E2E canónico Chrome | 35/35 PASS |
| E2E canónico WebKit escritorio | 35/35 PASS |
| E2E canónico WebKit móvil 390×844 | 35/35 PASS |
| E2E canónico Firefox | 35/35 PASS |
| PostgreSQL billing dentro de cada gate | 12/12 PASS, 0 FAIL/0 SKIP, cuatro bases efímeras independientes |
| git diff --check | PASS |

Revisión visual de capturas sintéticas: confirmación y sincronización compactas,
sin recorte horizontal; marca/últimos cuatro dígitos, aviso de privacidad y
acciones legibles. En móvil la sincronización dejó de ocupar una pantalla
vacía; el iframe del emisor mantiene su altura y sandbox. La matriz conserva
rechazo, cancelación, expiración, pendiente, recuperación, refresco automático y
persistencia tras recarga. El caso nuevo comprueba foco en planes y ausencia
de POST de contratación/cobro al elegir esa navegación.

COMPLETED en el alcance de presentación validado localmente. WebKit emulado
no certifica Safari instalado ni un iPhone físico. No se ejecutó un challenge
bancario real, operación productiva o cargo real. Backend/PostgreSQL global
no se repitieron: no cambió código productivo backend ni Financial Core.
Los doce casos PostgreSQL billing de cada gate sí se ejecutaron con runtime
no privilegiado. No cambia versión/schema; no commit/push/tag/deploy.

## Selección automática y protección de tarjetas — alcance parcial

### A. Causa raíz y reutilización

Entrada de esta tarea: producto 1.3.25/schema 153; once archivos modificados
del pulido anterior preservados. SubscriptionPage reiniciaba la disponibilidad
a UNKNOWN; ngOnInit del componente solo cargaba historial. #13 se consultaba
al abrir el modal o justo antes de contratar. El helper consideraba suficiente
una lista no vacía, incluso con activo=false o verificado=false. La regla
comercial aprobada ahora exige verificación y aptitud, no presencia o default.

Se reutilizan el componente/formulario, SubscriptionApiService, el cliente
directo de tarjetas, el bridge S2S, #12/#13/#21, la guarda de alta, permisos,
DPoP, locks, comandos durables y auditoría existentes. No otro motor, almacén
de tarjetas, endpoint externo, permiso, tabla, migración o versión.

### B. Consulta automática y estados

Al entrar, usuarios con subscription.manage consultan una sesión elegir_tarjeta
y la lista; el modal permanece cerrado. Se comparte un precheck en curso.
Para una lista no vacía se pide la aptitud a la API existente con
checkPaymentMethod=true. El backend consulta #21 mediante HMAC con el tenant
de sesión, valida identidad y devuelve solo chargeable y methodId; null
representa desconocido. No guarda tarjeta/vencimiento ni acepta esos valores
del navegador. El GET de billing conserva su preparación de vínculo previa;
la nueva comprobación remota es lectura, no un comando de suscripción/cobro.

| Evidencia disponible | Selección / acción |
| --- | --- |
| Consulta en curso | Deshabilitada; Comprobando tus métodos de pago |
| Lista vacía | Deshabilitada; Para contratar un plan, primero debes registrar una tarjeta / Agregar tarjeta |
| Tarjeta verificada de #13, no marcada inactiva, ID coincide con #21 cobrable | Habilitada automáticamente, según estado/permisos de suscripción existentes |
| #21 no cobrable | Deshabilitada; agregar otra tarjeta |
| verificado=false | Deshabilitada; registrar mediante verificación bancaria existente |
| Verificación ausente o ID de #21 ausente en la lista | Deshabilitada; confirmación insuficiente / Reintentar |
| Falla de consulta | Deshabilitada; No pudimos comprobar tus métodos de pago / Reintentar |

Reintentar solo repite lecturas y obtiene una sesión efímera nueva; no registra,
verifica, contrata ni cobra. Agregar tarjeta abre el formulario ya existente.
Una actualización de lista después del alta/default/eliminación invalida la
aptitud anterior y vuelve a comprobarla. Una respuesta antigua no puede
habilitar tras un fallo más nuevo. Si la consulta de aptitud falla después
de una aprobación bancaria, no convierte el registro aprobado en rechazo.
La lista confirmada continúa mostrándose separada de la elegibilidad.

### C. Backend y operaciones directas

RED adicional: changePlan con suscripción existente no llamaba #21 y aceptaba
un cambio aunque el fixture oficial devolviera tarjeta no apta. Se reutiliza
la guarda requireChargeablePaymentMethod para alta y cambio; comprueba identidad
y apta_para_cobro antes de preparar/enviar el comando. No modifica precio,
ciclo, impuestos, primer cobro, cancelación o renovación. Conserva locks,
idempotencia y la confirmación de entitlements por #4. La API no recibe un
flag de elegibilidad ni un ID de tarjeta del cliente para contratar.

Garantía limitada: #21 demuestra aptitud/vence, pero el contrato actual no
incluye verificación server-side. La UI sí exige verificado=true de #13;
eso NO constituye una garantía para solicitudes HTTP directas de contratación.
No se declara cumplida la regla de verificación backend con este contrato.

### D. Eliminación y tarjeta vinculada

Se conserva #22 directo con sesión nueva eliminar_tarjeta, tenant resuelto en
backend y subscription.manage. El proveedor devuelve los rechazos de uso,
cobro en curso o dependencias. La UI no borra ni muestra éxito si falla; muestra
un texto seguro y bloquea solo el ID rechazado, permitiendo consultar otras
tarjetas. IDs ajenos a la lista no se envían desde el componente. La sesión de
propósito, titularidad y la exclusión de cobros en curso dependen del servidor
externo; no se presentan las simulaciones como prueba de su enforcement real.

#4 devuelve tarjeta_recurrente como máscara, no ID. No se compara marca/last4
para decidir permisos. Estado activa, suspendida, cancelada_pendiente,
cancelada, vencida o expirada no demuestra por sí solo dependencias por tarjeta.
Las restricciones de las sesiones en estados terminales/cancelación se
conservan; no se habilita un bypass para facilitar eliminación. Sigue sin
demostrarse la matriz completa de eliminación por suscripción, renovación,
reintento, otra empresa y estado desconocido en el proveedor real.

### E. Sustitución y dependencias externas

#17 marca una predeterminada. Su acción ahora se llama Marcar predeterminada,
requiere verificación conocida en UI y no se presenta como sustitución de la
tarjeta de una suscripción. Registrar otra tarjeta sigue permitido en los
estados existentes, sin cancelar; no prueba cambio de vínculo ni libera la
anterior. No se implementó un falso Cambiar tarjeta, ni se modificaron
referencias locales para simularlo.

El usuario confirmó que no dispone de documentación adicional. Para cerrar
estas partes se necesita contrato/evidencia auténtica de:

1. Verificación server-side de la tarjeta seleccionada y rechazo de alta/cambio
   si no está verificada; #21 actual solo informa aptitud/vigencia.
2. Identidad estable del método vinculado y autoridad de dependencias por ID,
   sin inferencias de máscaras; #22 debe verificar tenant/titularidad y rechazar
   atómicamente eliminación durante suscripción/renovación/cobro/reintento.
3. Sustitución autorizada y confirmable del vínculo, con conservación de la
   tarjeta anterior ante fallo y liberación solo sin obligaciones pendientes.
4. Serialización del proveedor entre #21/#2/#10 y #22/renovación. Los locks
   locales no hacen atómicas llamadas separadas ni controlan su scheduler.

No se inventan URLs, payloads o campos externos para cubrir esas dependencias.
Un eventual contrato nuevo o cambio de frontera debe aprobarse antes de
implementarlo. No hay cargos reales, contacto autenticado al proveedor ni
modificación de otro proyecto AlgoBack.

### F. Seguridad, alcance y validación

Financial Core permanece PROTECTED, semántica sin cambios. No se tocaron
Loans/Payments financieros/Amortization/Cash/Accounting/Closings ni sus tests P0.
Sin migraciones, cambios de permisos/RLS, versión, base persistente,
Nginx/CSP/CORS o dependencias. Se preservan datos previos y cambios paralelos.

RED frontend: 3 FAIL/118 PASS (consulta automática ausente, inactiva/sin
verificar habilitadas). RED PostgreSQL de lectura: respuesta sin proyección
de aptitud; RED de cambio de plan: ausencia del rechazo esperado. GREEN focal
del lifecycle: 19/19 PASS, PostgreSQL desechable. Las expectativas de lista no
vacía/sin verificar cambian por la política explícita del usuario, no para
ocultar un fallo. Los fixtures representan verificado=true solo en tarjetas
sintéticas verificadas; falso y ausente tienen casos negativos propios.

Los resultados completos finales se registran abajo. PASS local significa
consumidor probado frente al simulador; no prueba las partes bloqueadas del
proveedor. La matriz de sustitución no se ejecutó porque no existe operación
contractual verificable. Safari instalado/iPhone físico y proveedor real no
se certifican con WebKit emulado. Veredicto global: PARTIALLY COMPLETED.

### G. Archivos de esta tarea (23, frente al estado de entrada)

| Archivos | Cambio |
| --- | --- |
| backend/src/modules/subscriptions/algoback/algoback-provisioning.service.ts | Proyección mínima #21 en lectura opcional y guarda reutilizada antes de alta/cambio |
| backend/src/modules/subscriptions/billing.controller.ts | Validación del query opcional del endpoint existente |
| backend/test/postgres-billing-matrix.test.ts | Aptitud, ausencia, vencimiento, error, tenant remoto distinto y ausencia de comandos en lectura |
| backend/test/postgres-algoback-lifecycle.test.ts | RED/GREEN de cambio de plan sin tarjeta apta |
| backend/test/fixtures/billing-e2e-server.ts | Metadata explícita de verificación para tarjetas sintéticas verificadas |
| frontend/src/app/features/subscription/domain/payment-method-availability.ts y .spec.ts | Cruce #13/#21 y casos negativos; no cálculo local de vencimiento |
| frontend/src/app/features/subscription/models/subscription.models.ts | Estados UX y proyección opcional de aptitud |
| frontend/src/app/features/subscription/data-access/subscription-api.service.ts | Reutilización del GET billing con query de comprobación |
| frontend/src/app/features/subscription/components/algoback-payment-methods.component.ts, .html y .spec.ts | Consulta automática/single-flight, descartar lecturas viejas, permisos visuales, bloqueo por ID rechazado, mensajes y pruebas |
| frontend/src/app/features/subscription/pages/subscription.page.ts, .html y .spec.ts | Carga/reintento, acceso al formulario existente, elegibilidad/permisos y foco tras cierre |
| frontend/e2e/billing/billing.e2e.ts | Consulta automática, espera, error/reintento, verificación ausente, mensual/anual y regresión existente; navegación móvil estable |
| backend/docs/ALGOBACK_BILLING_P3.md y ALGOBACK_BILLING_FINAL.md | Contrato actual, evidencia y dependencias sin afirmar garantías externas |
| docs/ARCHITECTURE.md, DECISIONS.md, INVARIANTS.md, PROJECT_STATE.md y TESTING.md | API aditiva, regla aprobada y alcance parcial |

Comparación contra entrada: ningún archivo runtime financiero, migración,
test P0, configuración de versión, baseline o script de privilegios cambia.
Los cambios previos de SCSS y configuración Playwright quedan byte idénticos
a la entrada de esta tarea. HEAD sigue 1672311; no staging/commit/push/tag/deploy.

La aptitud de #21 se refiere al método que el proveedor cobraría. No permite
afirmar aptitud de todas las demás tarjetas ni elegir automáticamente una
predeterminada distinta durante una lectura. Si solo otra tarjeta podría ser
apta, sigue haciendo falta selección explícita y confirmación oficial; no se
inventan reglas de vencimiento ni se hacen mutaciones automáticas.

### H. Resultados finales y límites de la matriz

| Comprobación | Resultado final |
| --- | --- |
| Frontend suscripciones dirigido | 130/130 PASS |
| Frontend completo verify:full | 1291/1291 PASS |
| Tipos frontend app/spec, entitlements, arquitectura y producción | PASS; 558 archivos de arquitectura |
| Backend completo test:build | 987 PASS, 0 FAIL, 193 SKIP documentados |
| Backend tipos y producción | PASS |
| PostgreSQL completo oficial | 950 PASS, 0 FAIL, 0 SKIP |
| Billing E2E Chrome | 38/38 PASS local |
| Billing E2E WebKit escritorio | 38/38 PASS local |
| Billing E2E WebKit móvil 390×844 | 38/38 PASS local |
| Billing E2E Firefox | 38/38 PASS local |
| Matriz PostgreSQL billing del harness | 13/13 PASS por ejecución, runtime no propietario/NOBYPASSRLS |
| git diff --check | PASS |

Los 193 skips backend son raíces PostgreSQL ejecutadas en el runner completo
y Dart sin proyecto Mobile; no se contabilizan como PASS. La primera PG tuvo
947 PASS/3 FAIL: fixture nuevo sin suscripción local (más su contenedor) y
aserción intermitente EXPLAIN/RLS que exigía otro índice. Se completó el fixture
de esta tarea; la consulta/prueba financiera de EXPLAIN permaneció intacta.
El runner completo se repitió, quedando 950/950 verde.

Diagnósticos E2E intermedios fallaron por selectores retirados, expectativas
exactas del fixture sin verificado, foco y navegación móvil. Los selectores y
fixtures se actualizaron para la regla explícita, manteniendo assertions de
verificación. El foco se corrigió en producto con afterNextRender; no se
relajó su assert. En móvil el test espera el botón habilitado después del
precheck, usa un tap real de Playwright y comprueba open del details; espera
la navegación Angular antes de consultar la nueva vista. No force-click,
DOM manipulado, límites aumentados, casos borrados ni skips añadidos.

Matriz de evidencia: carga/espera, vacío, verificada, sin verificar, verificación
ausente, error/reintento, vigencia, mensual/anual, alta, actualización sin
recarga, default, eliminación confirmada/rechazada, 3DS, confirmación pendiente,
cancelación/reactivación y permisos del consumidor sí se probaron localmente.
La guarda #21 de alta/cambio, identidad remota distinta, RLS y runtime se
ejecutaron en PostgreSQL real. La identidad de la tarjeta vinculada por ID,
sustitución, exclusión mutua con cobros/renovaciones y autorización del DELETE
directo cross-tenant del proveedor NO se probaron como garantías reales.
No están implementados en el simulador como sustituto de evidencia auténtica.
Safari instalado/dispositivo físico/banco real tampoco son PASS.

PARTIALLY COMPLETED: se entrega la validación automática y las correcciones
independientes; las garantías comerciales adicionales quedan bloqueadas por
los límites contractuales descritos. No READY FOR PRODUCTION.

## Presentación de Method y Challenge — refinamiento 3DS

### Causa y alcance

Entrada detectada: producto 1.3.26, schema 153, HEAD 9c75253, working tree
limpio. El componente existente presentaba Method y Challenge con el mismo
iframe: altura mínima 430px, fondo blanco y cuerpo de verificación mínimo
490px. Method, aunque no pedía interacción, se mostraba como un gran recuadro
vacío. El salto posterior a processing/approved reducía el modal.
La reproducción local usa los dos formatos ya aceptados: methodFormUrl y
iframes.method/challenge; no inspecciona ni modifica una operación productiva.

EMVCo documenta el Method como recopilación de información del navegador en un
iframe oculto, distinta del desafío interactivo:
[Technical Features — Browser-Based Flow](https://www.emvco.com/dynamic/emv-3-d-secure-whitepaper-v2/improving-risk-emv-3-d-secure-whitepaper-v2-analysis-and-frictionless-flow/technical-features/).
El consumidor ya distingue ambas etapas mediante el contrato existente. Esta
referencia sustenta su presentación, no sustituye evidencia de ejecución real
con AlgoBack ni inventa sus callbacks.

### Cambio mínimo

- Method conserva el iframe montado y su URL validada, sandbox, scripts, forms
  y evento load. Se utiliza un área renderizada de 1×1px con clip-path; no
  display:none, hidden, visibility:hidden ni carga diferida. Solo Method
  queda fuera de la presentación y de la navegación por teclado. Se reutiliza
  el indicador existente: «Estamos verificando tu tarjeta...» y «Esto puede
  tardar unos segundos.»
- Method, processing y verified-syncing comparten la anchura compacta. No se
  crea otro modal, motor 3DS ni indicador duplicado.
- Challenge conserva el área interactiva de 430px, ancho responsive, foco y
  sandbox originales. Un aviso de carga separado aparece antes del documento;
  no se superpone al iframe ni intercepta controles. Se reserva su fila para
  evitar saltos cuando desaparece el aviso. El encabezado dice «Confirma la
  operación con tu banco.» y no tiene tooltip nuevo.
- challengeFrameLoaded es estado exclusivamente visual, reiniciado al cambiar
  o limpiar el iframe. Load no significa que el banco haya aprobado, ni permite
  conocer el estado interno de un documento cross-origin. Los controles del
  banco permanecen visibles incluso antes de load.
- Confirmación, marca/últimos cuatro dígitos y botones existentes se mantienen.
  Ninguna transición agrega registro, cargo o continuación.

Las solicitudes, API directa, polling, timers, aprobación, reconciliación,
DPoP, tokens, autorización, CSP/CORS y backend productivo no cambian. No cambian
reglas de suscripción, Financial Core, versión, migraciones ni bases persistentes.
No se usan mensajes del iframe como confirmación.

### RED → GREEN y evidencia

La nueva prueba de navegador falla antes del cambio porque Method no tiene su
presentación separada: class vacía frente a three-ds-method. RED: 22 PASS,
1 FAIL, 16 no ejecutadas por la matriz serial. El cleanup del route de prueba
se ajustó para esperar su finalización, evitando un doble manejo del route.
Los dos tests nuevos de componente requirieron iniciar el flujo real simulado,
en lugar de mutar campos del fixture sin notificar la vista; no se cambió el
producto para solucionar ese montaje de pruebas.

El simulador existente ahora sirve Method con un script observable y Challenge
con un botón interactivo. El script y el botón no aprueban tarjetas. Las cuatro
pruebas E2E nuevas comprueban: ejecución del Method recortado; carga lenta y
controles accesibles del Challenge; cancelación en carga; error de continuación.
La matriz existente conserva éxito remoto/lista, rechazo, expiración, timeout,
confirmación pendiente, recuperación y ausencia de registros duplicados.

Firefox reportó altura geométrica 429.999969 para CSS 430px. La prueba verifica
height CSS exacto y dimensión redondeada al píxel de presentación, sin alterar
el tamaño del componente ni reducir la validación del contenido interactivo.

### Archivos y reproducción

| Archivo | Cambio |
| --- | --- |
| frontend/src/app/features/subscription/components/algoback-payment-methods.component.html | Presentación separada de Method/Challenge; progreso reutilizado y carga sin overlay |
| frontend/src/app/features/subscription/components/algoback-payment-methods.component.scss | Method renderizado y recortado; Challenge responsive con espacio reservado |
| frontend/src/app/features/subscription/components/algoback-payment-methods.component.ts | Bandera de carga exclusivamente visual |
| frontend/src/app/features/subscription/components/algoback-payment-methods.component.spec.ts | Dos pruebas de presentación usando el flujo existente |
| frontend/e2e/billing/billing.e2e.ts | Cuatro casos de navegador; ejecución, interacción, cancelación y comunicación |
| backend/test/fixtures/billing-e2e-server.ts | HTML del emisor simulado, sin aprobación por script/interacción |
| backend/docs/ALGOBACK_BILLING_P3.md | Este addendum de alcance, evidencia y limitaciones |

Comandos reutilizados (desde frontend salvo el harness, desde raíz):

```sh
npm test -- --watch=false --browsers=ChromeHeadless --include='src/app/features/subscription/**/*.spec.ts'
npm run verify:full
bash deployment/tests/billing-local-e2e.test.sh
BILLING_E2E_BROWSER=firefox bash deployment/tests/billing-local-e2e.test.sh
BILLING_E2E_BROWSER=webkit bash deployment/tests/billing-local-e2e.test.sh
BILLING_E2E_BROWSER=webkit BILLING_E2E_MOBILE=1 bash deployment/tests/billing-local-e2e.test.sh
git diff --check
```

El harness restaura el baseline vigente solo en PostgreSQL efímero y ejecuta
la matriz billing con runtime no propietario, NOSUPERUSER/NOBYPASSRLS.
Las capturas opcionales se generan mediante BILLING_E2E_VISUAL_DIR bajo
/tmp/algocredito-card-ux/, sin formulario de tarjeta, credenciales ni capturas
Network. Se revisaron Method compacto, Challenge cargando/interactivo,
sincronización, confirmación y estado pendiente. Ningún secreto ni evidencia
bancaria privada se incorpora al repositorio.

### Límites de evidencia

No se ejecutó AlgoBack ni un banco real. WebKit/viewport móvil no significa
Safari instalado, iPhone físico ni certificación de todos los emisores. Load
solo finaliza el aviso de carga del documento exterior; no permite inspeccionar
ni confirmar la carga interna de un banco cross-origin. Si el proveedor entrega
una interfaz interactiva en una etapa marcada Method, ese contrato necesita
revisión específica; no se ocultaría arbitrariamente un Challenge.

Este cambio es de presentación local y no cierra las dependencias anteriores
sobre verificación server-side, vínculo de tarjeta, sustitución, enforcement de
eliminación o payloads adicionales del proveedor. No READY FOR PRODUCTION.
No commit, push, tag ni deploy.

### Resultados finales locales

| Validación | Resultado |
| --- | --- |
| Frontend focalizado suscripción | 132 PASS, 0 FAIL |
| Frontend completo verify:full | 1293 PASS, 0 FAIL |
| Typecheck app/spec | PASS |
| Contrato entitlements | PASS |
| Arquitectura frontend | PASS, 558 archivos TypeScript |
| Build de producción frontend | PASS |
| Billing E2E Chrome | 42/42 PASS |
| Billing E2E Firefox | 42/42 PASS |
| Billing E2E WebKit escritorio | 42/42 PASS |
| Billing E2E WebKit móvil 390×844 | 42/42 PASS |
| PostgreSQL billing en cada harness terminado | 13 PASS, 0 FAIL, 0 SKIP |
| git diff --check | PASS |

Los últimos cambios del producto se validaron con las suites finales. Después
solo se corrigió la comprobación geométrica del test para Firefox y se añadió
esta documentación. La comparación de entrada confirma que ningún otro archivo
tracked cambió; HEAD permanece. Las omisiones de matrices RED seriales y los
fallos de montaje intermedios no se cuentan como PASS de esos intentos.

Veredicto: COMPLETED para el refinamiento visual local de Method/Challenge.
El iframe necesario para Method sigue cargando/ejecutando y el desafío
interactivo conserva su presentación; ninguna autenticación se declara exitosa
por load o por ocultar un recurso. Los límites externos y el estado parcial de
la mejora comercial anterior permanecen abiertos e independientes.

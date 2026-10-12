# AlgoBack billing P3: tarjetas y 3DS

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
frontend usa una lista no vacía solo como prevalidación UX. Inmediatamente
antes de crear una suscripción, backend llama mediante HMAC el nuevo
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

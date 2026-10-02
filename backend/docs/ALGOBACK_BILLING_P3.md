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

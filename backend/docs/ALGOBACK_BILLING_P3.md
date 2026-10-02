# AlgoBack billing P3: tarjetas y 3DS

P3 mantiene schema 108. Una sesión de pago es efímera y no pertenece a la
base de datos.

## Fronteras

- Angular pide `POST /api/subscription/billing/payment-session` con uno de dos
  propósitos. El backend obtiene el tenant de la sesión, exige
  `subscription.manage`, vínculo y estado válido, y llama #12 con HMAC.
- La respuesta interna contiene únicamente `token`, `expiresAt` y
  `modalBaseUrl`. Ninguna credencial S2S sale del backend.
- Angular guarda el token solo en una propiedad privada en memoria. Usa
  `fetch` directo a `/pago-externo/*`, `credentials: omit`, sin interceptores,
  stores, storage, telemetry ni proxy de la aplicación.
- PAN, expiración y CVC viven solo en el formulario, viajan Angular → AlgoBack
  y se borran después de enviar, cerrar, expirar o destruir el componente.

## Contrato pendiente del alta de tarjeta

El repositorio implementa y prueba localmente el POST directo a
`/pago-externo/metodos-pago`, pero no contiene una especificación autorizada de
AlgoBack para el cuerpo de ese POST ni para la forma del método devuelto. La
implementación existente no demuestra por sí sola que esos nombres de campo
sean el contrato vigente del proveedor. No se cambiará ni ampliará ese cuerpo
por conjetura; hace falta la especificación o un ejemplo sandbox sin datos de
tarjeta ni token.

El frontend consulta también `GET /pago-externo/metodos-pago` con una
payment-session nueva antes de enviar una selección de plan y exige que la
respuesta incluya un método con `predeterminado: true`. La comprobación evita
que el flujo web normal inicie el alta sin un método predeterminado observado
recientemente; no la aplica el endpoint backend de selección de plan.

No se encontró contrato ni implementación de eliminación de métodos de pago,
ni consulta S2S documentada para que el backend verifique métodos antes de
crear una suscripción. No se debe inventar una ruta `DELETE`, reglas para
eliminar la tarjeta predeterminada ni una consulta remota de servidor. Para
cerrar estos puntos, AlgoBack debe proporcionar sus operaciones y restricciones
oficiales; ver `PROJECT_STATE.md`.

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

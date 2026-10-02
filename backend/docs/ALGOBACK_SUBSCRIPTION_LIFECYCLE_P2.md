# AlgoBack: provisioning y ciclo de suscripción (P2)

## Alcance

Esta fase conecta organizaciones de AlgoCredito con clientes y suscripciones de
AlgoBack. No captura tarjetas, no inicia 3DS y no ejecuta cobros, pagos ni
anulaciones. Los pagos reflejados son una proyección de solo lectura separada
de `payments`, que pertenece al negocio de préstamos.

## Flujo durable

1. El registro local crea organización, suscripción local y vínculo pendiente;
   luego confirma la transacción.
2. `ALGOBACK_PROVISIONING` ejecuta `POST /api/w/clientes` fuera de esa
   transacción. Se envían nombre, correo de notificaciones y, solo si es una
   empresa con RNC válido, `rnc`.
3. Persona física y empresa se provisionan igual: AlgoBack no exige
   identificación fiscal para crear el cliente. Una cédula nunca se envía como
   `rnc` ni en un campo inventado. El registro deja el vínculo en `PENDING` y
   el job lo lleva a `TENANT_CREATED` con `algoback_tenant_id`.
   - `WAITING_FISCAL_ID` queda solo como estado histórico: un vínculo que
     quedó así con la regla anterior se provisiona en el siguiente intento
     (al agregar tarjeta o al contratar).
   - Una identidad declarada y ya provisionada (`algoback_tenant_id`) no se
     edita desde el perfil: PostgreSQL lo impide (`TENANT_IDENTITY_LOCKED_133`)
     y el servicio responde `TENANT_IDENTITY_LOCKED`. El cambio de identidad
     legal es un flujo controlado pendiente de definir.
4. Con tenant externo confirmado, una selección explícita de plan/ciclo ejecuta
   `POST /api/w/suscripciones`. El precio y la moneda nunca se envían.
5. La suscripción queda `PAYMENT_SETUP_PENDING` hasta confirmar un método de
   pago.

## Precondición del flujo web de contratación

La interfaz web exige ahora consultar los métodos con una payment-session
nueva directamente desde el navegador a AlgoBack y encontrar un método marcado
como predeterminado antes de enviar la selección de plan al backend. Sin
métodos, la interfaz ofrece agregarlos; con métodos pero sin uno predeterminado,
ofrece administrarlos.

Esto ordena el flujo habitual como método predeterminado → selección de plan →
creación de suscripción, pero no cambia el ciclo backend descrito arriba ni
convierte la precondición en una regla de servidor. `changePlan` todavía puede
crear una suscripción sin tarjeta cuando se invoca directamente. El repositorio
no documenta una consulta S2S autorizada de métodos del tenant; no se debe
inferir una ni confiar en una afirmación del navegador para endurecer esa ruta.
La garantía backend queda pendiente de un contrato oficial de AlgoBack para
verificar el método predeterminado sin pasar PAN/CVC por AlgoCrédito.

Sesión de pago (`POST /subscription/billing/payment-session`): exige
`algoback_tenant_id` (si falta, primero intenta el alta; si sigue sin él, 409
`ALGOBACK_TENANT_NOT_LINKED`). Durante la prueba local (`TRIALING`) y sin
suscripción remota, permite `agregar_tarjeta` (el cuerpo remoto es solo
`tenant_id` y `proposito`); `elegir_tarjeta`, una cuenta fuera de la prueba o
un alta de suscripción sin resolver responden 409
`ALGOBACK_SUBSCRIPTION_NOT_LINKED`. Con suscripción remota se mantienen las
reglas: `PAYMENT_SETUP_PENDING`/`READY` y estado remoto no cancelado ni
expirado.

Estados persistidos: `PENDING`, `WAITING_FISCAL_ID`, `TENANT_CREATING`,
`TENANT_CREATED`, `SUBSCRIPTION_CREATING`, `PAYMENT_SETUP_PENDING`, `READY`,
`FAILED_RETRYABLE`, `FAILED_TERMINAL` y `RECONCILIATION_REQUIRED`.

Un reinicio recupera estados confirmados. Un POST de creación con resultado
incierto o un 409 ambiguo nunca se reintenta ni se vincula por inferencia: queda
en reconciliación manual.

## Sincronización y acceso

`GET /api/w/suscripciones/:id` confirma estado, plan, ciclo, próximo cobro y
tarjeta enmascarada. Solo esa confirmación actualiza el entitlement. Una
`cancelada_pendiente` conserva acceso hasta el corte confirmado; la cancelación
final lo retira según la política P1.

Los cambios de plan/ciclo y estado se serializan por suscripción, se registran
en `algoback_operations` y luego se reconcilian. Si el comando remoto se
confirma pero el refresh falla, el comando no se presenta como fallido ni se
amplía el entitlement: queda confirmación pendiente.

`GET /api/w/suscripciones/:id/pagos` se proyecta idempotentemente en
`saas_billing_payment_mirrors`. Esa tabla usa RLS/FORCE RLS y no es una fuente
financiera independiente.

La lectura bajo demanda refresca snapshots stale. Si AlgoBack no está
disponible, las operaciones crediticias continúan y se conserva el último
entitlement confirmado por hasta siete días, según configuración P1.

## API interna

- `GET /api/subscription`
- `GET /api/subscription/billing`
- `GET /api/subscription/billing/payments`
- `GET /api/subscription/integration-status`
- `POST /api/subscription/billing/plan`
- `POST /api/subscription/billing/plan/cancel`
- `POST /api/subscription/billing/plan/resume`

La API no expone claves, firmas HMAC, credenciales AlgoBack ni datos de otros
tenants. `payment-session`, tarjetas y 3DS siguen fuera de alcance.

## Bloqueos contractuales

- Recuperación automática de `POST /api/w/clientes` con respuesta perdida.
- Contrato definitivo de marcar pagada (#6).
- Reversos/reembolsos de tarjeta.
- Provisioning PERSON o sin RNC.

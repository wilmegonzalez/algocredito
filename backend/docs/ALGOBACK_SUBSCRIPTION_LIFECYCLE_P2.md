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
   transacción. Solo se envían nombre, RNC y correo de notificaciones.
3. Sin RNC empresarial válido queda `WAITING_FISCAL_ID`; PERSON no se transforma
   ni usa cédula como RNC.
   - Desde la migración 133 el registro declara la identidad del titular
     (`entity_type` PERSON→`tax_id_type` CEDULA / COMPANY→RNC, `tax_id` solo
     dígitos, `identity_declared_at`). Sin identidad declarada no hay
     provisioning, suscripción ni pago.
   - **Persona física (cédula): punto pendiente del contrato.** `POST
     /api/w/clientes` solo documenta `nombre`, `rnc` y `email_notificaciones`.
     No se inventa un campo para la cédula: el vínculo queda en
     `WAITING_FISCAL_ID` con `last_error_code =
     ALGOBACK_PERSON_CONTRACT_PENDING`, la pantalla lo explica y la
     contratación responde 409 con ese código hasta que AlgoBack publique el
     campo. La capa interna sigue usando `customer_type` / `document_type` /
     `document_number` sin depender de cómo lo represente AlgoBack.
   - Una identidad declarada y ya provisionada (`algoback_tenant_id`) no se
     edita desde el perfil: PostgreSQL lo impide (`TENANT_IDENTITY_LOCKED_133`)
     y el servicio responde `TENANT_IDENTITY_LOCKED`. El cambio de identidad
     legal es un flujo controlado pendiente de definir.
4. Con tenant externo confirmado, una selección explícita de plan/ciclo ejecuta
   `POST /api/w/suscripciones`. El precio y la moneda nunca se envían.
5. La suscripción queda `PAYMENT_SETUP_PENDING`. El método de pago será una fase
   posterior.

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

# Cuentas de Clientes — fase 2A: subledger, saldos y retenciones

Estado: **IMPLEMENTADO Y VALIDADO EN LOCAL (migración 162), 2026-10-18.** Las
cuentas tienen subledger, pero **no admiten operaciones monetarias**: no hay
depósitos, retiros, transferencias ni pagos. Los tipos de movimiento reales
existen en el catálogo como `RESERVED` y exigen hecho contable; habilitarlos es
trabajo de las fases 2B/2C, con su integración de Caja y Contabilidad.

Autorización del propietario: implementar el subledger financiero del módulo
`accounts` y sus contratos internos. No autoriza cambiar préstamos,
amortización, intereses, mora, pagos, allocations, cierres ni el libro mayor
protegido, y nada de eso se tocó. Billing, AlgoBack, precios y licencias
tampoco cambian.

Continúa la [arquitectura](CUSTOMER_ACCOUNTS_ARCHITECTURE.md) y la
[fase 1.5](CUSTOMER_ACCOUNTS_PHASE_1_5_SECURITY.md).

## 1. Diagnóstico inicial

- HEAD `065aa02`, producto **1.4.3**, código/schema **161**. Base local
  persistente **161** (verificado con una consulta de solo lectura).
- `customer_accounts` no tenía saldo ni movimientos; la API declaraba `0.00`
  fijo. Ninguna tabla monetaria del módulo.
- El mayor (`accounting_events`, asientos) tiene listas cerradas de
  `operation_type` y `source_type`: un depósito contable necesitará ampliar esas
  listas en una migración posterior, que es Financial Core (fuera de 2A).
- El plan de cuentas no tiene un rol de pasivo de depósitos de clientes (R9 de
  la fase 1.5): la conciliación con el mayor no puede calcularse todavía.

## 2. Arquitectura

```text
customer_accounts (1) ──< customer_account_movements  (subledger, inmutable)
                    └──< customer_account_holds      (retenciones / reservas)
                               └──< customer_account_hold_events (historia)
account_movement_types (catálogo global, solo migración)
```

- **La base es la autoridad.** Cada movimiento y cada retención pasan por una
  guarda `BEFORE INSERT` que bloquea la fila de la cuenta (`FOR UPDATE`) y decide
  todo: tipo habilitado, contabilidad, estado, restricción, conflicto de
  interés, secuencia y fondos. El servicio solo prepara comandos y consulta.
- **No hay saldo guardado.** El saldo contable se deriva siempre de los
  movimientos; el verify de 162 falla si aparece una columna `*balance*`.
- **No se creó otro libro mayor** ni asientos: el subledger referencia un hecho
  contable (`accounting_event_id`) cuando exista; no lo produce.

## 3. Tablas y restricciones (162)

| Tabla | Contenido y reglas |
| --- | --- |
| `account_movement_types` | `code`, `direction` CREDIT/DEBIT, `family`, `status` RESERVED/ENABLED, `requires_accounting_event`. Seis tipos reales (`CASH_DEPOSIT`, `CASH_WITHDRAWAL`, `TRANSFER_IN`, `TRANSFER_OUT`, `INTEREST_CREDIT`, `FEE_DEBIT`) RESERVED y con contabilidad. Solo admite RESERVED→ENABLED; nada más se edita ni se borra; runtime sin escritura. Viaja en el baseline (`KEEP_DATA_TABLES`). |
| `customer_account_movements` | id, tenant, cuenta, `sequence` por cuenta (asignada bajo el bloqueo), tipo, dirección, `amount numeric(18,2) > 0`, moneda, fecha operativa, `recorded_at`, responsable, origen (`source_module/type/id`), clave idempotente única por tenant con huella, `document_references` (jsonb ≤20), descripción, correlación, `accounting_event_id` (FK, único), `reversal_of` (FK, un reverso por movimiento), `consumed_hold_id` (FK, un consumo por reserva). Sin UPDATE/DELETE/TRUNCATE para nadie (trigger) y sin privilegio para el runtime. |
| `customer_account_holds` | ADMINISTRATIVE (retención) u OPERATIONAL (reserva), importe, moneda, motivo, estado ACTIVE/RELEASED/CONSUMED/EXPIRED, vencimiento opcional, origen, clave idempotente, quién la colocó y cerró, versión. Identidad inmutable; solo transiciones desde ACTIVE; no se borra. |
| `customer_account_hold_events` | PLACED/RELEASED/CONSUMED/EXPIRED con actor, motivo y movimiento; solo añadir. |

Todas con `tenant_isolation` y `FORCE ROW LEVEL SECURITY`. El alcance de
sucursal se aplica a través de la cuenta: guarda y servicio leen
`customer_accounts` (con su política de sucursal) antes de escribir o consultar;
una política con subconsulta propia no se usa porque el verify 135 lo prohíbe
(lectura de sesión por fila).

Cierre de cuenta (`customer_account_close_guard_162`): rechaza `CLOSED` con
saldo contable distinto de cero (`ACCOUNT_CLOSE_BALANCE_NOT_ZERO`) o con
retenciones activas (`ACCOUNT_CLOSE_HOLDS_ACTIVE`).

Todas las guardas lanzan códigos `P0001` traducidos por el catálogo de errores
(409 con mensaje en español), nunca texto crudo de la base.

## 4. Modelo de saldos

| Saldo | Definición |
| --- | --- |
| Contable | Σ créditos − Σ débitos confirmados (`customer_account_ledger_balance_162`); a una fecha, hasta esa fecha operativa. |
| Retenido | Σ retenciones y reservas `ACTIVE` no vencidas (`customer_account_held_balance_162`). |
| Mínimo requerido | `min_balance` de la versión del producto de la cuenta. |
| Disponible | contable − retenido − mínimo. **Sin recorte**: puede ser negativo (una retención administrativa mayor que el saldo, o un mínimo sobre una cuenta vacía) y se muestra así, con aviso. |

- Importes como texto decimal exacto en API y frontend (`numeric` en la base);
  nunca `Number`. La pantalla agrupa miles sobre el texto.
- Débito normal: exige disponible ≥ importe. Compensación de un crédito: exige
  que el contable no quede negativo. No hay productos con sobregiro.
- A una fecha pasada solo el contable es reconstruible; retenido y disponible
  se informan al momento actual (nulos en la respuesta `asOf`).

## 5. Retenciones y reservas

- **Retención administrativa** (embargo, investigación): API, permiso nuevo
  `accounts.holds.manage` (solo concedible por OWNER). No cambia el contable;
  puede superar el disponible. Exige declaración vigente y ausencia de
  conflicto, también para OWNER. **La libera otra persona** (servicio y base:
  `ACCOUNT_HOLD_SELF_RELEASE`).
- **Reserva operativa**: contrato interno `reserveFunds` para un débito futuro
  sujeto a aprobación (retiros de 2C). Exige cuenta activa, débitos permitidos y
  disponible suficiente bajo el bloqueo. Se **consume** con su débito
  (`postMovement` con `consumedHoldId`, mismo importe, una sola vez) o se
  **libera** (`releaseReserve`) si la operación no procede.
- **Vencimiento**: una retención con `expires_at` deja de contar en cuanto vence;
  `customer_account_holds_expire_162` (contrato `expireHolds`) deja constancia
  `EXPIRED` para el mantenimiento.

## 6. Concurrencia e idempotencia

- Orden de bloqueo: fila de la cuenta (`FOR UPDATE`) y después la reserva que se
  consume. Las liberaciones bloquean solo la retención. Las futuras
  transferencias entre cuentas deben bloquear las cuentas por id ascendente.
- La secuencia por cuenta se calcula bajo el bloqueo y es única
  (`UNIQUE tenant/cuenta/secuencia`): sin huecos ni duplicados (probado con 12
  créditos simultáneos).
- Dos débitos simultáneos de 70 sobre 100: uno pasa y el otro recibe
  `ACCOUNT_INSUFFICIENT_FUNDS`; saldo final 30.
- Idempotencia: `pg_advisory_xact_lock` por clave, consulta de la huella y
  `UNIQUE (tenant, idempotency_key)`. El mismo comando devuelve el mismo
  movimiento/retención; otro comando con la misma clave → `IDEMPOTENCY_CONFLICT`.

## 7. API (todas de consulta salvo retenciones)

| Método y ruta | Permiso |
| --- | --- |
| `GET /api/accounts/:id/balance?asOf=` | `accounts.view` |
| `GET /api/accounts/:id/movements?from&to&type&direction&page&pageSize` | `accounts.view` |
| `GET /api/accounts/:id/movements/:movementId` | `accounts.view` |
| `GET /api/accounts/:id/holds?status=` | `accounts.view` |
| `POST /api/accounts/:id/holds` `{amount, reason, expiresAt?, idempotencyKey}` | `accounts.holds.manage` |
| `POST /api/accounts/:id/holds/:holdId/release` `{version, reason}` | `accounts.holds.manage` |
| `GET /api/accounts/ledger/reconciliation` | `accounts.view` + `accounting.view` |
| `GET /api/me/accounts/:id/balance`, `GET /api/me/accounts/:id/movements` | sesión; solo cuentas con vínculo CONFIRMED (fase 1.5); ajena = 404 |

El historial devuelve saldo corrido (`balanceAfter`), saldo de apertura del
período y totales de créditos/débitos. La vista propia oculta operador y hecho
contable. Las cuentas en listados y detalle incluyen `ledgerBalance`,
`heldBalance`, `minimumBalance`, `availableBalance`, `balanceSource:
'SUBLEDGER'` y `monetaryOperations: 'NOT_IMPLEMENTED'`.

No existe ninguna ruta que registre movimientos: `postMovement`,
`reserveFunds` y `releaseReserve` son contratos internos para 2B/2C (una prueba
unitaria lo comprueba sobre el controlador).

## 8. Frontend

- Detalle de cuenta: cuatro saldos (contable, disponible, retenido, mínimo),
  aviso de disponible negativo, historial paginado con filtros (período,
  sentido), saldo corrido y marcas de compensación; retenciones con estado,
  vencimiento y liberación (solo otra persona). Cuenta nueva: `0.00` y «Sin
  movimientos». Ningún botón de depósito o retiro.
- Listado y Mi perfil muestran saldos del servidor con formato exacto.

## 9. Integración contable preparada (sin habilitar)

Contrato para 2B/2C:

1. En **una sola transacción**: operación de Caja (movimiento físico con su
   numeración CJ/EG) → hecho contable (`accounting_events`) → `postMovement` con
   `accountingEventId`. La guarda exige el hecho para todo tipo con
   `requires_accounting_event` y comprueba moneda e importe iguales; un hecho no
   puede respaldar dos movimientos (índice único).
2. Habilitar un tipo = migración que pasa su fila a `ENABLED` y amplía las listas
   cerradas de `accounting_events` (Financial Core, autorización aparte).
3. **Conciliación** (`GET /accounts/ledger/reconciliation`): totales del
   subledger por moneda frente al saldo de una cuenta de pasivo de depósitos de
   clientes. Hoy responde `generalLedger.status: NOT_CONFIGURED` y
   `status: NOT_RECONCILED`: falta el rol contable del pasivo; no se inventa una
   cifra.

No se crearon asientos ni hechos contables ficticios: las pruebas usan, solo en
el clúster desechable, tipos sintéticos `TEST_*` sin contabilidad registrados
como dueño.

## 10. Seguridad

RLS/FORCE RLS, aislamiento por tenant y sucursal (vía cuenta), RBAC, permiso
nuevo solo del propietario, conflictos de interés en la guarda de movimientos y
retenciones (`account_actor_conflicted_161`), sin excepción OWNER, separación
de funciones en la liberación, auditoría `ACCOUNT_HOLD_PLACED/RELEASED`
(conservada por la purga, prefijo `ACCOUNT_`). El navegador no es fuente de
saldos: solo los presenta.

## 11. Riesgos pendientes

- Sin depósitos/retiros no hay dinero real en el subledger; las pruebas usan
  tipos sintéticos.
- Conciliación con el mayor sin rol de pasivo configurado.
- `account_movement_types` y las listas de `accounting_events` necesitan una
  migración autorizada por tipo habilitado.
- Rendimiento: el saldo se calcula con `SUM` indexado por cuenta; si el volumen
  lo exige, un agregado derivado verificable podrá añadirse sin cambiar la
  autoridad.
- En ON_PREMISES el administrador total del servidor puede alterar datos (límite
  de la fase 1.5).

Resultados de pruebas: [TESTING](../../../docs/TESTING.md), sección 162.

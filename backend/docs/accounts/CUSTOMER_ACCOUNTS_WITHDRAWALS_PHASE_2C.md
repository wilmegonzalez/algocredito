# Cuentas de Clientes — fase 2C: retiros en efectivo

> Actualización contractual3D: [habilitación institucional por declaración OWNER](CUSTOMER_ACCOUNTS_OWNER_ENABLEMENT_PHASE_3D.md)
> complementa el origen firmado anterior sin cambiar claves ni sobres. Este documento
> conserva su corte histórico. La admisión fiscal y la excepción expresamente
> autorizada de devolución de fondos existentes se describen en el contrato3D;
> no cambian fórmulas, asientos ni controles restantes. Estado actual: PROJECT_STATE.

Estado: **IMPLEMENTADO LOCALMENTE (schema 164) — GO técnico local; no READY FOR
PRODUCTION.** Autorización del propietario (2026-10-19): fase 2C completa
(«Autorizo ampliación» de restricciones protegidas de Caja y Contabilidad).
Entrada: HEAD `065aa02`, producto 1.4.3, schema 163. Base local persistente:
**163** (aplicada el 2026-10-19, ver
`deployment/reports/local-schema163-applied-2026-10-19.md`); la 164 **no** se
aplicó a la base persistente (requiere otra autorización). Producción NO
VERIFICADA.

## 1. Qué hace un retiro

`POST /api/accounts/:accountId/withdrawals` (permiso `accounts.withdrawals.request`).

- **Sin aprobación** (el importe no alcanza `dual_control_threshold` del
  producto, o el producto no lo tiene): exige además
  `accounts.withdrawals.execute` y los billetes entregados; se entrega en la
  misma operación y nace `EXECUTED`.
- **Con aprobación** (importe ≥ umbral): nace `PENDING_APPROVAL` con una
  **reserva operativa** (162) por el importe, vigente hasta el fin del día local
  de la empresa (máximo 8 horas). Sin efectivo, sin EG, sin asiento y sin débito.
  Otra persona la aprueba (`accounts.withdrawals.approve`) o rechaza
  (`accounts.withdrawals.reject`, con motivo); quien solicitó o el cajero puede
  cancelarla; al vencer pasa a `EXPIRED`. Rechazo, cancelación y vencimiento
  liberan/vencen la reserva con su evento. La entrega
  (`POST /accounts/withdrawals/:id/execute`, `accounts.withdrawals.execute`)
  consume la reserva exactamente una vez.

Estados: `PENDING_APPROVAL → APPROVED → EXECUTED`; `PENDING_APPROVAL →
REJECTED | CANCELLED | EXPIRED`; `APPROVED → CANCELLED | EXPIRED`. Los
terminales no cambian.

Una entrega confirma, en **una transacción y un solo `PoolClient`**:

1. **Cuentas**: llave comercial, cuenta ACTIVE sin `NO_DEBITS`/`TOTAL`, titular
   vigente (`PRIMARY_HOLDER`) aprobado y con documento, autorización regulatoria
   firmada verificada, declaración vigente y sin conflicto (sin excepción
   OWNER), tope por operación y diario del producto.
2. **Caja** (`cash-account-withdrawal.service.deliverAccountWithdrawal`):
   jornada abierta del propio cajero (`FOR UPDATE`), caja física ACTIVE, día no
   cerrado, sin arqueo abierto, efectivo esperado suficiente, billetes del
   catálogo con existencias en la gaveta y suma exacta, límite `CASH_OUTFLOW`,
   **EG** de la serie global de egresos, movimiento `CUSTOMER_ACCOUNT_WITHDRAWAL`
   (OUTFLOW, origen `customer_account_withdrawal`) y denominaciones
   `CUSTOMER_ACCOUNT_WITHDRAWAL` (OUT).
3. **Contabilidad**: hecho `CUSTOMER_ACCOUNT_WITHDRAWAL` con origen el
   movimiento de Caja y asiento explícito por roles: **débito
   `CUSTOMER_DEPOSITS_LIABILITY`** (sucursal de la cuenta) y **crédito
   `CASHIER_CASH_CONTROL`** (sucursal de la caja). Nunca gasto ni UNMAPPED; sin
   las dos cuentas → `ACCOUNT_WITHDRAWAL_ACCOUNTING_NOT_CONFIGURED` y ROLLBACK.
4. **Comprobante**: número de la serie `ACCOUNT_VOUCHER` (MOV), común con los
   depósitos (nunca se repite entre ambos).
5. **Subledger**: débito `CASH_WITHDRAWAL` con el hecho contable; consume la
   reserva cuando la hay (guarda 162: bloqueo de la cuenta, fondos disponibles,
   reserva vigente de igual importe).
6. **Retiro** (`customer_account_withdrawals`), **comprobante**
   (`customer_account_withdrawal_vouchers`, snapshot inmutable con SHA-256) y
   auditoría `ACCOUNT_WITHDRAWAL_EXECUTED`.

Orden de bloqueos: retiro → jornada de caja → período contable → cuenta →
reserva. CJ (ingreso), EG (egreso), MOV (movimiento de cuenta) y REC (recibo
de préstamo) son series distintas.

## 2. Garantías en la base (164)

- Guarda de inserción: retiro directo solo si el producto no exige aprobación
  (y lo contrario); solicitud con reserva propia (misma cuenta, importe,
  moneda, vencimiento y solicitante). Guarda de actualización: identidad
  inmutable, versión +1, transiciones válidas, decisión por otra persona,
  reserva liberada/vencida en rechazo, cancelación y vencimiento.
- La ejecución exige jornada abierta del cajero, movimiento OUTFLOW con EG de la
  serie `CASH_EGRESS`, billetes `OUT` que suman el importe sin dejar existencias
  negativas, hecho POSTED y asiento de exactamente dos líneas (débito pasivo,
  crédito caja), débito del subledger que consumió la reserva, topes del
  producto (el diario bajo el bloqueo de la cuenta) y aprobación vigente.
- `CHECK` en la tabla: quien decide no solicitó (`decided_by <> requested_by`) ni
  entrega (`decided_by <> executed_by`); piezas de ejecución todas o ninguna.
- Disparadores diferidos a COMMIT: movimiento de Caja de retiro, débito
  `CASH_WITHDRAWAL`, hecho `CUSTOMER_ACCOUNT_WITHDRAWAL` o reserva de retiro sin
  su retiro, y retiro entregado sin comprobante → `ACCOUNT_WITHDRAWAL_INCOMPLETE`.
- Runtime: retiros sin DELETE/TRUNCATE (solo avanzan por la guarda);
  comprobantes sin UPDATE/DELETE/TRUNCATE (también el dueño de los objetos).
  FORCE RLS por empresa.
- Restricciones protegidas ampliadas con el **mismo nombre** y solo valores
  nuevos: `cash_movements_type_valid_116`, `cash_movements_source_valid_118`,
  `cash_denomination_movements_source_valid_118`,
  `accounting_event_operation_valid_140`, `accounting_entry_operation_valid_140`;
  nueva `cash_movements_account_withdrawal_link_164`. `CASH_WITHDRAWAL` pasa a
  ENABLED; transferencias, intereses y comisiones siguen RESERVED. No cambian
  `accounting_line_guard_124`, roles, compatibilidad de roles, orígenes
  contables, préstamos, pagos, allocations, mora, cierres ni recibos.

## 3. Idempotencia y concurrencia

- Solicitud: clave UUID + huella (cuenta, actor, titular, importe, caja,
  billetes, nota), bloqueo consultivo por clave: el mismo contenido devuelve el
  mismo retiro (`replayed`), otro contenido → 409 `IDEMPOTENCY_CONFLICT`.
- Entrega: clave propia + huella; un reintento tras timeout devuelve la misma
  entrega; otra clave para un retiro ya entregado → 409.
- El movimiento de Caja usa el id del retiro como clave; el hecho, su clave
  canónica; el débito, el id del retiro: ninguna pieza se duplica.
- Dos retiros simultáneos de 7,000 sobre 10,000 disponibles: uno se entrega y el
  otro falla con `ACCOUNT_INSUFFICIENT_FUNDS` en la guarda 162; saldo 3,000.
- Aprobaciones y entregas simultáneas de una misma solicitud se serializan por
  la fila del retiro: una sola decisión y una sola entrega.

## 4. Política regulatoria al vencer o revocarse la autorización

Decisión del propietario (2026-10-19): **fallo cerrado**. Sin autorización
vigente de la clase no hay retiros ni depósitos, tampoco la entrega de una
solicitud aprobada antes. La devolución de fondos por cierre de actividad queda
como un flujo futuro explícito (no una excepción implícita).

## 5. Riesgo del pasivo de depósitos (diferido por decisión del propietario)

La cuenta de pasivo con rol `CUSTOMER_DEPOSITS_LIABILITY` no está controlada
por el subledger: un asiento manual o de apertura podría moverla. La
conciliación (`GET /accounts/ledger/reconciliation`) lo detecta como
`DIFFERENCE`. Cambio exacto propuesto, **pendiente de autorización aparte**:
`accounting_account_controlled_by_valid_120` + `CUSTOMER_ACCOUNTS`;
`accounting_line_guard_124` (CREATE OR REPLACE, ramas actuales idénticas) con
una rama nueva que solo admite líneas de origen `cash_movement` con operación
`CUSTOMER_ACCOUNT_DEPOSIT`/`CUSTOMER_ACCOUNT_WITHDRAWAL` o de adopción; asignar
el rol marca la cuenta solo si no tiene líneas de otros orígenes (si las tiene,
el rol se rechaza). Compatibilidad a revisar: cuentas ya mapeadas con historia
manual, adopción y aperturas.

## 6. Pantalla

Detalle de cuenta, «Retiros en efectivo»: titular fijo, saldos del servidor
(disponible, contable, retenido), política del producto (umbral, máximo por
retiro, disponible hoy), caja propia con existencias por denominación,
revisión, confirmación; solicitudes en curso con aprobar/rechazar/cancelar/
entregar según capacidades del servidor; comprobante con EG, MOV, asiento,
movimiento, aprobación y reimpresión. Los totales de ayuda se calculan en
centavos `BigInt`; el servidor decide. `/cuentas` y la ficha del cliente
anuncian depósitos y retiros; transferencias, pagos desde cuentas e intereses
siguen no disponibles.

## 7. Validación (2026-10-19, clústeres desechables)

| Prueba | Resultado |
| --- | --- |
| `postgres-customer-accounts-withdrawals.test.ts` (35 escenarios y extras, 30 nodos) | RED en 163 (28 de 29 subcasos); GREEN 30/30 |
| PostgreSQL completo (P0-1…P0-4, Financial E2E incluidos) | 1200/1200, 0 FAIL/0 SKIP |
| Backend unit | 1048 PASS/0 FAIL/206 SKIP condicionales (205 raíces PG + 1 Dart); build y arquitectura PASS |
| Frontend | verify y build PASS; 1401/1402 (FAIL `employee-form-dialog` preexistente) |
| E2E Cuentas | Chromium 3/3, WebKit 1/1 (depósito y retiro reales con EG y MOV) |
| E2E Numeraciones | Chromium 3/3, WebKit 1/1 (una intermitencia previa del menú móvil, repetida PASS) |
| Upgrade 163→164 | 2 RED + 4 PASS (runtime no dueño, privilegios mínimos, repetición) |
| Batería de migraciones | baselines 140–163→164, historias 153/156–163, upgrades 158→159…163→164, instalación limpia/vacía, matriz, backup/restore, roles, contrato: PASS |

Detalle en `docs/TESTING.md` (sección 164) y
`deployment/reports/baseline-compatibility-evidence-v164.json`.

## 8. Límites y pendientes

- No implementado: transferencias, intereses, comisiones, sobregiros, pagos de
  préstamos desde cuentas, débitos automáticos, representantes y terceros,
  reverso de depósitos y de retiros, doble control de depósitos (umbral →
  rechazo) y control contable del pasivo (sección 5).
- Sin tarea programada de vencimiento: una solicitud vencida deja de reducir el
  disponible en el acto (la reserva vencida no cuenta) y se marca `EXPIRED` al
  intentar decidirla o entregarla (o con `customer_account_withdrawals_expire_164`).
- Llave comercial: el contrato de AlgoBack no publica `accounts`; en CLOUD el
  aviso del plan se mantiene y no hay retiros. No se tocó Billing/AlgoBack.
- `EXPECTED_SCHEMA_VERSION` 164: un backend con este código sobre la base local
  163 reporta no-ready hasta aplicar 164 (requiere autorización).

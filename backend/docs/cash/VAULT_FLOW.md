# Flujo de bóveda: día, custodia, entregas, traspasos, arqueos, expedientes

Todas las operaciones exigen el módulo de Caja activo
(`assertCashModuleEnabled`) y el permiso correspondiente
(`cash.vault.manage`, `cash.custody.*`, `cash.transfers.*`,
`cash.differences.*`).

## 1. Día de bóveda

`cash-vault-day.service.ts`.

### Apertura (`openVaultDay`, `POST /cash/vaults/day/open`)

- Una bóveda no puede tener dos días abiertos (`CASH_VAULT_DAY_ALREADY_OPEN`,
  respaldado por `UNIQUE cash_vault_days_one_open_115`) ni dos días con la
  misma fecha (`cash_vault_days_unique_115`).
- El esperado de apertura es el saldo del libro (`vaultBalance`). Si el
  último cierre declaró un efectivo distinto del que registra el libro, el
  día no abre hasta resolverlo (`CASH_VAULT_CARRY_FORWARD_UNRESOLVED`): el
  cierre aceptado de ayer es la apertura esperada de hoy.
- Se cuenta por denominaciones (`cash_vault_day_count_lines`, fase
  `OPENING`); la diferencia entre lo declarado y el libro abre un expediente
  `VAULT_CLOSURE` (`custody_kind = 'VAULT'`).

### Operar con el día abierto

Fondeo, retiro y apertura de custodia exigen día abierto
(`assertVaultDayOpen` → `CASH_VAULT_DAY_NOT_OPEN`); despacho y recepción de
traspasos lo exigen sobre la bóveda de origen o destino.

### Cierre (`closeVaultDay`, `POST /cash/vaults/day/close`)

- Bloqueado mientras exista trabajo vivo en la sucursal
  (`closingBlockers` → `CASH_VAULT_DAY_HAS_PENDING_WORK`): jornadas de caja
  no `CLOSED`/`CANCELLED`, custodias no `CLOSED`, entregas
  `PENDING_CONFIRMATION`, traspasos `REQUESTED`/`APPROVED`/`DISPATCHED` o
  `REJECTED` despachados sin volver, expedientes fuera de
  `CLOSED_DIFFERENCE_STATUSES`.
- El esperado es el saldo del libro; se cuenta por denominaciones (fase
  `CLOSING`); una diferencia abre expediente `VAULT_CLOSURE`. El día pasa a
  `CLOSED` con `closing_expected`, `closing_declared`, `closing_difference`
  (`CHECK cash_vault_days_closing_state_115`). Checkpoint contable
  `VAULT_CLOSURE` con origen `cash_vault_day`.
- Un día `CLOSED` no vuelve a abrirse ni cambia sus totales (`trigger
  cash_vault_day_guard_115`), y ninguna operación de caja o bóveda con esa
  fecha se acepta después (`cash_assert_business_day_open_118` desde los
  disparadores de `cash_movements`, `cash_vault_movements`,
  `cash_fund_deliveries`; en servicio, `assertBusinessDayOpen`).

## 2. Fondeo y retiro de bóveda

`cash-vault.service.ts:fundVault` (`POST /cash/vaults/fund`) y
`withdrawVault` (`POST /cash/vaults/withdraw`):

- Día abierto; billetes obligatorios que sumen el importe
  (`assertVaultLinesMatchAmount` → `CASH_DENOMINATION_REQUIRED`,
  `CASH_DENOMINATION_SUM_MISMATCH`); en retiros, saldo suficiente
  (`CASH_VAULT_INSUFFICIENT_BALANCE`) e inventario suficiente por billete
  (`assertVaultHasDenominations` → `CASH_VAULT_DENOMINATION_INSUFFICIENT`).
- Movimiento `FUND_IN` (origen `VAULT_FUNDING`) o `WITHDRAWAL` (origen
  `VAULT_WITHDRAWAL`) con `denominated = true`; la base vuelve a sumar las
  líneas (`trigger cash_vault_movement_denomination_sum_114`).
- Asientos `VAULT_FUNDING` (Dr 1100 / Cr 1120) y `VAULT_WITHDRAWAL`
  (Dr 1120 / Cr 1100). Origen `cash_vault_movement`.

## 3. Custodia del oficial

### Apertura (`openCustody`, `POST /cash/custodies`)

- Solo un oficial con asignación activa en esa bóveda
  (`CASH_OFFICER_VAULT_ASSIGNMENT_REQUIRED`); una custodia activa por bóveda
  y una por oficial y moneda (`CASH_CUSTODY_ALREADY_OPEN`,
  `CASH_CUSTODY_OFFICER_ALREADY_OPEN`; índices parciales
  `cash_officer_custodies_one_active_*_053`).
- Día de bóveda abierto; política de custodia vigente
  (`CASH_CUSTODY_POLICY_MISSING`); bóveda con saldo (`CASH_VAULT_EMPTY`); el
  importe no supera el porcentaje de la política sobre el saldo.
- Efectos: movimiento de bóveda `ALLOCATE_TO_OFFICER` (origen
  `OFFICER_ALLOCATION`) con billetes que salen del inventario de bóveda;
  entrada equivalente en el libro de billetes del oficial (origen
  `OFFICER_ALLOCATION`); asiento `OFFICER_FUNDING` (Dr 1108 / Cr 1100).
  `allocated_amount` queda congelado (`trigger cash_officer_custody_guard_118`).

### Disponible del oficial

`cash-vault.repository.ts:custodyAvailableCash`:

```
disponible = allocated_amount
           − entregas OFFICER_TO_CASHIER en PENDING_CONFIRMATION o CONFIRMED
           + devoluciones CASHIER_TO_OFFICER CONFIRMED
           − traspasos que el oficial envía (REQUESTED, APPROVED, DISPATCHED,
             RECEIVED, RECONCILED, REVERSED ya recibido, REJECTED despachado
             y no devuelto)
           + traspasos que el oficial recibe (RECEIVED, RECONCILED,
             REVERSED ya recibido), por el importe confirmado
```

Se descuenta desde que el efectivo se compromete (entrega pendiente,
traspaso solicitado) y se suma solo cuando alguien lo contó. Toda lectura
que decide si hay efectivo se hace con la custodia bloqueada
(`activeCustodyForOfficerForUpdate`), de modo que dos peticiones
simultáneas sobre el último efectivo se serializan y solo una cabe
(ADR-001, M7).

### Cuadre y cierre

- `submitCustodyClosure` (`OPEN`/`REOPENED` → `SUBMITTED`): el esperado
  cierre de jornadas de esa sucursal y moneda y resolución de entregas y
  traspasos pendientes son prerrequisitos; el esperado
  total es el disponible calculado; el esperado por denominación sale del
  libro del oficial (`officerInventory`); los billetes declarados son
  obligatorios si se declara efectivo positivo y deben sumar el total
  declarado; el conteo explícito de cero no inventa billetes. Diferencias → expediente
  `OFFICER_CLOSURE` (`custody_kind = 'OFFICER'`).
- `reviewCustody` (`SUBMITTED` → `UNDER_REVIEW`) y `decideCustody`
  (`SUBMITTED`/`UNDER_REVIEW` → `APPROVED`/`REJECTED`): nunca el propio
  oficial; el propietario cierra la suya directamente sin pasar por aquí
  (`CASH_CUSTODY_OWNER_DIRECT_CLOSE_REQUIRED`); diferencias pendientes solo
  con excepción autorizada.
- `closeCustody` (`APPROVED` → `CLOSED`; propietario también desde
  `SUBMITTED`/`UNDER_REVIEW`): sin jornadas de cajero vivas en la sucursal
  (`CASH_CUSTODY_CASHIERS_PENDING`), sin entregas pendientes
  (`CASH_CUSTODY_DELIVERIES_PENDING`). El remanente declarado vuelve a la
  bóveda: movimiento `RETURN_FROM_OFFICER` (origen `OFFICER_RETURN`) con
  los billetes de la declaración, salida equivalente del libro del oficial
  (origen `OFFICER_RETURN`), asiento `OFFICER_FUND_RETURN` (Dr 1100 /
  Cr 1108) y checkpoint `VAULT_CLOSURE` con origen `cash_officer_custody`.
- `reopenCustody` (`SUBMITTED`/`UNDER_REVIEW`/`APPROVED`/`REJECTED` →
  `REOPENED`): rechaza `OPEN`, `REOPENED`, `CANCELLED` y `CLOSED`
  (`CASH_CUSTODY_REOPEN_INVALID`) y exige la fecha viva en bóveda y en el
  corte operativo; la revisión vigente pasa a `SUPERSEDED`. `CLOSED` es
  terminal también en la base (`cash_officer_custody_status_guard_119`,
  ADR-007): el remanente ya volvió a la bóveda y no se cuenta dos veces.

## 4. Entregas y devoluciones (oficial ↔ cajero)

`cash-fund-delivery.service.ts`. Detalle operativo en `CASH_FLOW.md` §1 y §6.
Reglas que pertenecen a la bóveda:

- La entrega sale de la custodia del oficial que la registra, bloqueada
  `FOR UPDATE`, dentro del disponible (`CASH_CUSTODY_INSUFFICIENT_FUNDS`) y
  con billetes que el oficial realmente tiene
  (`CASH_OFFICER_DENOMINATION_INSUFFICIENT`).
- Idempotencia por `(tenant, custodia, idempotency_key)`: repetir la
  petición devuelve la misma entrega (`deliveryByIdempotencyKey`).
- Confirmación solo por la contraparte con su conteo; una confirmación que
  no coincide rechaza la entrega y abre expediente `FUND_DELIVERY`
  (`custody_kind = 'HANDOFF'`); una entrega rechazada es terminal
  (`trigger cash_fund_delivery_guard_113`).
- Al confirmarse se anota en los dos libros de billetes (oficial y caja),
  se asienta `CASHIER_FUNDING` o `CASHIER_FUND_RETURN` y, si era `OPENING`,
  se activa la jornada.

## 5. Traspasos

`cash-transfers.service.ts`. Doble control de extremo a extremo: nadie
recibe dinero antes de contarlo.

| Paso | Función / ruta | Reglas |
|---|---|---|
| Solicitud | `requestTransfer`, `POST /cash/transfers` | Tipos con aprobación obligatoria: `VAULT_TO_OFFICER`, `OFFICER_TO_VAULT`, `VAULT_TO_VAULT`, `EXTRAORDINARY`. Si un oficial envía: custodia abierta en la sucursal de origen (`CASH_CUSTODY_NOT_OPEN`, `CASH_CUSTODY_BRANCH_MISMATCH`) y disponible suficiente (`CASH_CUSTODY_INSUFFICIENT_FUNDS`); el traspaso queda ligado a la custodia (`custody_id`) y reserva el efectivo desde este momento. Si un oficial recibe: custodia abierta en la sucursal destino. Idempotencia por `(tenant, solicitante, idempotency_key)`; el reintento devuelve la misma fila. |
| Aprobación | `approveTransfer`, `POST /cash/transfers/:id/decision` | Nunca el solicitante (`CASH_TRANSFER_SELF_APPROVAL_DENIED`; `CHECK cash_transfers_approval_shape_060`). `REJECT` cierra el traspaso sin mover nada. |
| Despacho | `dispatchTransfer`, `POST /cash/transfers/:id/dispatch` | Solo quien entrega; `APPROVED` si requería aprobación; billetes que sumen el importe. Sale del origen: movimiento de bóveda `OUT` (origen `CASH_TRANSFER`) con inventario suficiente, o salida del libro del oficial (`assertOfficerHasDenominations`), o salida del inventario de la caja. El efectivo queda `IN_TRANSIT`. |
| Recepción | `receiveTransfer`, `POST /cash/transfers/:id/receive` | Solo quien recibe; solo `DISPATCHED`. Cuenta y confirma: si el importe confirmado coincide → `RECEIVED`, entra al destino (bóveda, libro del oficial con custodia abierta, o caja) y se asienta por tipo (`OFFICER_FUNDING`, `CASHIER_FUNDING`, `CASHIER_FUND_RETURN`, `OFFICER_FUND_RETURN`, `CASH_TRANSFER`). Si no coincide → `REJECTED` y expediente `CASH_TRANSFER` (`custody_kind = 'TRANSIT'`); nada entra al destino. |
| Conciliación | `reconcileTransfer`, `POST /cash/transfers/:id/reconcile` | `RECEIVED` → `RECONCILED`. |
| Cancelación | `cancelTransfer`, `POST /cash/transfers/:id/cancel` | Solo el solicitante y solo `REQUESTED`/`APPROVED`; un traspaso despachado no se cancela (`CASH_TRANSFER_NOT_CANCELLABLE`). |
| Devolución de un rechazo | `reverseTransfer` sobre `REJECTED` despachado | El efectivo vuelve físicamente al origen (movimiento de bóveda `IN`, o libro del oficial `CASH_TRANSFER_RETURN`, o movimiento de caja con origen `cash_transfer_return` sobre una jornada aún abierta); se marca `reversed_at` sin cambiar el estado; auditoría `CASH_TRANSFER_RETURNED`. Hasta entonces el expediente `TRANSIT` no puede cerrarse (`CASH_DIFFERENCE_TRANSFER_PENDING`) y el día de bóveda no cierra. |
| Reverso | `reverseTransfer` sobre `RECEIVED`/`RECONCILED` | El original pasa a `REVERSED`, su asiento se reversa y se crea **otro traspaso** en sentido inverso (`reversal_of_transfer_id`, único por original) que recorre su propio despacho y recepción. |

El disparador `cash_transfer_guard_060` fija en la base las transiciones
válidas y congela tipo, importe, extremos y fecha; `cash_transfer_no_cashier_to_cashier_060`
prohíbe traspasos directos entre cajeros.

## 6. Arqueos sorpresa

`cash-audits.service.ts`:

- Un arqueo abierto por caja, custodio o bóveda; el supervisor no puede
  arquearse a sí mismo (`CASH_AUDIT_SELF_AUDIT_DENIED`; `CHECK
  cash_audits_separation_of_duties_061`). Mientras está `OPEN`/`DECLARED`
  la caja o bóveda no opera (`assertNoOpenAudit` → `CASH_AUDIT_IN_PROGRESS`).
- `declareAudit` fija el conteo; el esperado lo calcula el servidor y desde
  entonces no cambia (`trigger cash_audit_guard_061`,
  `CASH_AUDIT_COUNT_IMMUTABLE`).
- `resolveAudit`: `APPROVED` solo sin diferencia; con diferencia, `OBSERVED`
  o `ESCALATED` y expediente `SURPRISE_AUDIT` obligatorio
  (`CHECK cash_audits_difference_routed_061`), con `custody_kind` según el
  tipo de arqueo (`CASHIER`, `OFFICER`, `VAULT`).

## 7. Expedientes de diferencia

`cash-differences.service.ts`. Un expediente nace de un hecho concreto
(cuadre, arqueo, traspaso, entrega, conteo de bóveda) y termina dejando los
tres libros de acuerdo:

1. `explainDifference` (`PENDING_EXPLANATION` → `UNDER_REVIEW`): solo el
   responsable, con clasificación y explicación.
2. `decideDifference` (`UNDER_REVIEW`/`JUSTIFIED`/`ESCALATED` → `APPROVED` |
   `REJECTED` | `ESCALATED`; `UNDER_REVIEW` → `JUSTIFIED`): nunca el
   responsable.
3. `approveAdditionally`: exigida por monto según política de tolerancia;
   la da alguien distinto del responsable y del revisor.
4. `closeDifference` (`APPROVED`/`REJECTED`/`JUSTIFIED` → `CLOSED`): exige
   `registerCompensation = true` (`CASH_DIFFERENCE_COMPENSATION_REQUIRED`;
   posponer no cierra, ADR-004/M9) y ajusta según `custody_kind`:
   - `VAULT`: `FORMAL_ADJUSTMENT` en el libro de bóveda con billetes
     (origen `DIFFERENCE_COMPENSATION`, clave = id del expediente) y
     asiento `SHORTAGE` (Dr 5900 / Cr 1100) u `OVERAGE` (Dr 1100 / Cr 4900).
   - `CASHIER`: `FORMAL_ADJUSTMENT` en la jornada con billetes y asiento
     `CASHIER_SHORTAGE` / `CASHIER_OVERAGE` contra 1105. La bóveda no se toca.
   - `OFFICER`: solo asiento `OFFICER_SHORTAGE` / `OFFICER_OVERAGE` contra
     1108; lo físico ya se resolvió al devolver el remanente.
   - `TRANSIT`: el traspaso rechazado debe haber vuelto a su origen
     (`REVERSED`/`RECONCILED`/`CANCELLED`, o `REJECTED` con `reversed_at`).
   - `HANDOFF`: nada cambió de manos; el expediente es la constancia.

Una vez `CLOSED` o `RESOLVED` el expediente no cambia de estado
(`trigger cash_difference_guard_062`), y sus importes, origen, responsable y
fecha son inmutables desde que nace.

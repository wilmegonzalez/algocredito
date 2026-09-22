# ADR-001 — Una sola cadena de custodia para el efectivo físico

- Estado: vigente desde la migración 118 (septiembre de 2026).
- Reemplaza: la convivencia de dos circuitos independientes (entregas de
  fondo 053/054 y traspasos 060) sin disponibilidad compartida.

## Contexto

Hasta 117 el efectivo del oficial podía comprometerse por dos vías que no
se conocían entre sí: `cash_fund_deliveries` (oficial ↔ cajero) y
`cash_transfers` (oficial ↔ bóveda, oficial ↔ cajero, bóveda ↔ bóveda). La
disponibilidad de la custodia solo restaba entregas, así que un mismo
billete podía entregarse a un cajero y despacharse en un traspaso. Un
`VAULT_TO_OFFICER` recibido no creaba ninguna representación de custodia y
el cierre del día de bóveda no veía el dinero en tránsito. La auditoría
final lo clasificó como HIGH (H5) y como carrera de concurrencia (M7).

## Decisión

Todo el efectivo está en exactamente un lugar en cada instante: `VAULT`,
`OFFICER`, `CASHBOX`, `IN_TRANSIT` o `BANK` (solo contable). Se materializa
así:

1. **Una sola fórmula de disponibilidad** para el oficial
   (`cash-vault.repository.ts:custodyAvailableCash`), que descuenta entregas
   pendientes y confirmadas, suma devoluciones confirmadas, descuenta
   traspasos que el oficial envía desde que se solicitan (y los rechazados
   tras despacho hasta que vuelven) y suma traspasos recibidos por el
   importe contado.
2. **Los traspasos se atan a la custodia** (`cash_transfers.custody_id`,
   `FK cash_transfers_custody_fk_118`) en la solicitud, tanto si el oficial
   envía como si recibe. Un `VAULT_TO_OFFICER` exige custodia abierta del
   receptor y, al recibirse, entra en su libro de billetes.
3. **Toda decisión sobre disponibilidad se toma con la custodia bloqueada**
   (`activeCustodyForOfficerForUpdate`, `SELECT ... FOR UPDATE`) en
   `registerDelivery`, `requestTransfer` y `dispatchTransfer`. Dos
   peticiones simultáneas sobre el último efectivo se serializan; solo una
   cabe.
4. **El cierre del día detecta dinero fuera de la bóveda**
   (`closingBlockers`): jornadas y custodias vivas, entregas pendientes,
   traspasos en curso o rechazados sin devolver, expedientes abiertos.
5. **Un traspaso rechazado tras despacharse vuelve físicamente a su origen**
   (`reverseTransfer` sobre `REJECTED` con `dispatched_at`), y hasta entonces
   ni el expediente `TRANSIT` se cierra ni el día de bóveda cierra.
6. **La jornada no se reabre si su efectivo ya fue devuelto** al oficial
   (`CASH_SESSION_HANDED_OFF`) y no abre con un fondo declarado por el
   cliente (`opening_amount = 0`; el fondo entra por entrega o por
   `ADDITIONAL_FUND` con billetes).

## Consecuencias

- La base garantiza la unicidad de contenedores activos (índices parciales
  de custodias, jornadas y días), pero **la cantidad disponible no tiene
  constraint**: la protege el bloqueo de fila. Un nuevo camino que
  consuma efectivo del oficial debe tomar el mismo bloqueo o rompe la
  invariante.
- `custodyAvailableCash` es la única fuente del esperado del oficial; su
  fórmula cambia solo por ADR.
- El día de bóveda no puede cerrarse «a la fuerza» con dinero en la calle;
  la operación tiene que resolverse antes.

## Invariantes

VAULT-INV-001, VAULT-INV-003, VAULT-INV-009; CASH-INV-003, CASH-INV-012.

## Evidencia

- `algocredito_upgrade_118_cash_custody_chain.sql` (§ traspasos ↔ custodia,
  libro del oficial), `algocredito_verify_118_cash_custody_chain.sql`.
- `src/modules/cash/cash-vault.repository.ts`, `cash-transfers.service.ts`,
  `cash-fund-delivery.service.ts`, `cash-vault-day.repository.ts`.
- `test/postgres-cash-services.test.ts` §2b (carrera con tres conexiones),
  §9 (cadena única con traspasos), §6 (`CASH_SESSION_HANDED_OFF`).

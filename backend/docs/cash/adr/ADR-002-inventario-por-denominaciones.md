# ADR-002 — Inventario por denominaciones en bóveda, oficial y caja

- Estado: vigente salvo la excepción del punto5, reemplazada por
  [ADR-015](ADR-015-custodia-fisica-de-la-jornada.md) en P0-4.1.
  Caja desde054, bóveda desde114, oficial desde118.

## Contexto

Un libro de importes no distingue «faltan 2.000» de «sobra un billete de
1.000 y faltan tres de 1.000». Los cuadres a ciegas, los arqueos y las
entregas entre personas necesitan comparar billete a billete, y el
esperado por denominación tiene que salir del servidor: cuando el
desglose esperado llegaba en la propia petición (conteos de bóveda
anteriores a 114) el control cuadraba siempre. La auditoría final señaló
además que el oficial no tenía inventario (M5) y que anular un cobro no
devolvía los billetes (M3).

## Decisión

1. Cada lugar de custodia lleva su libro de billetes, de solo inserción:
   `cash_vault_denomination_movements` (bóveda),
   `cash_officer_denomination_movements` (oficial),
   `cash_denomination_movements` (caja). Ninguno admite `UPDATE` ni
   `DELETE` (`trigger cash_vault_denomination_guard_114`,
   `cash_officer_denomination_guard_118`, `cash_denomination_movement_guard_118`).
2. Toda operación que mueve efectivo físico declara líneas cuya suma es
   exactamente el importe, en la moneda del contenedor, y una salida no
   deja el inventario en negativo. Lo valida el servicio en todos los
   casos y la base en los movimientos de bóveda denominados
   (`cash_vault_movement_denomination_sum_114`).
3. El esperado por denominación lo calcula el servidor desde el libro:
   `officerInventory` para la custodia, inventario de bóveda para el día y
   los conteos, inventario de caja para el cuadre. El cliente solo declara
   lo contado.
4. Cada reverso deja líneas en sentido contrario ligadas a su hecho:
   `PAYMENT_VOID`, `CASH_MOVEMENT_REVERSAL`, `LOAN_DISBURSEMENT_REVERSAL`,
   `CASH_TRANSFER_RETURN`, `DIFFERENCE_COMPENSATION`.
5. Excepción explícita: en cajas **sin cajero asignado** (propietario o
   `cash.reconciliation.bypass`) los cobros individuales no exigen
   billetes; el fondo que entra sí los exige. Es una decisión de dominio,
   no un olvido; cambiarla requiere ADR.

## Consecuencias

- El importe y los billetes se mantienen iguales por construcción en
  bóveda; en caja y oficial dependen de que cada servicio valide la suma
  (no hay disparador de suma en `cash_movements`; ver CASH-INV-008).
- Un descuadre físico se ve aunque el total cuadre (origen
  `DENOMINATION_COUNT`).
- Añadir un origen nuevo de billetes exige ampliar los `CHECK
  ..._source_valid_118` por migración.

## Invariantes

CASH-INV-007, CASH-INV-008, CASH-INV-009; VAULT-INV-005, VAULT-INV-006.

## Evidencia

- Migraciones 054, 114, 118 y sus verifies.
- `src/modules/cash/cash-denomination.repository.ts`,
  `cash-vault-denominations.service.ts`.
- `test/postgres-vault-inventory-day.test.ts`, `test/postgres-cash-services.test.ts`
  §1, §4, §5, §7, §9, §10.

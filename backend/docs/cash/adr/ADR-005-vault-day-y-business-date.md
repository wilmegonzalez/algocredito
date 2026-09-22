# ADR-005 — Día de bóveda como corte físico y fecha de negocio independiente del reloj

- Estado: vigente. Día de bóveda desde 115; candado de fecha en base y
  contrato de `date` como texto desde 118.

## Contexto

El corte operativo por conciliación (067) cerraba fechas para cobros y
desembolsos, pero no para el efectivo físico: el día de bóveda (115)
podía cerrarse y una jornada reabrirse después con movimientos del mismo
día (H4). Además `pg` devolvía `date` como `Date` de JavaScript y varios
servicios formateaban con `String(x).slice(0, 10)`, que produce «Fri Sep
11» en filas leídas con `SELECT *`: confirmaciones de entrega, despachos,
resoluciones contables y arqueos fallaban con `22007` (C1).

## Decisión

1. **La fecha de negocio es un dato, no el reloj.** Toda fila de caja
   lleva `operational_date`/`business_date` calculada por el servidor en la
   zona horaria de la empresa (`operationalDate`), inmutable después. Nunca
   se deriva de `created_at` ni la fija el cliente.
2. **PostgreSQL `date` viaja como texto `YYYY-MM-DD`** en toda la
   aplicación: `pg.types.setTypeParser(1082, v => v)` en
   `src/core/database/connection.ts`. `timestamptz` sigue siendo `Date`.
   Ningún servicio del dominio convierte fechas con `instanceof Date`.
   Cuando una comparación necesita microsegundos (último cobro del
   préstamo) se lee `created_at::text`.
3. **El día de bóveda es el corte físico de la sucursal y moneda.** Abre
   contando contra el libro, arrastra el cierre anterior como esperado,
   no cierra con trabajo vivo, y una vez `CLOSED` es terminal.
4. **Dos cortes, ambos en servicio y en base.** Ninguna operación de caja
   o bóveda con una fecha cuyo día de bóveda esté `CLOSED` o cuya fecha
   operativa esté cerrada por conciliación se acepta:
   `cash-guards.ts:assertBusinessDayOpen` antes, y
   `cash_assert_business_day_open_118` al insertar en `cash_movements`,
   `cash_vault_movements` y `cash_fund_deliveries`. Reabrir una jornada
   exige la fecha abierta en los dos cortes.

## Consecuencias

- Cerrar el día de bóveda deja la fecha sellada para el efectivo físico;
  lo que quede por corregir de esa fecha se hace con hechos de fecha
  posterior o reabriendo el corte operativo con motivo (067), nunca
  reabriendo el día de bóveda.
- Cualquier código nuevo que lea una columna `date` recibe texto; un
  `new Date(texto)` reintroduce el desfase de zona horaria y está prohibido
  en el dominio.

## Invariantes

CASH-INV-004; VAULT-INV-002, VAULT-INV-004.

## Evidencia

- Migraciones 067, 115, 118 (`cash_assert_business_day_open_118` y sus tres
  disparadores).
- `src/core/database/connection.ts`, `src/modules/cash/cash-guards.ts`,
  `cash.repository.ts:operationalDate`, `cash-vault-day.service.ts`.
- `test/payment-database-date-contract.test.ts`,
  `test/postgres-vault-inventory-day.test.ts`,
  `test/postgres-cash-services.test.ts` §8, `test/postgres-financial-reconciliation.test.ts`.

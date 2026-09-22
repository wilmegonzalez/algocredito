# ADR-006 — Idempotencia exactamente una vez por clave natural, resuelta en la base

- Estado: vigente. Claves únicas desde 048; replay real con billetes y
  reintento concurrente desde 118.

## Contexto

Las tablas tenían claves únicas de idempotencia desde el principio, pero
un reintento con la misma clave chocaba con `23505` o, peor, reejecutaba
el trabajo previo: reevaluaba límites, escribía otra auditoría e intentaba
reinsertar las líneas de billetes (M1). En redes móviles y con cobradores
en la calle, el reintento es el caso normal, no la excepción.

## Decisión

1. **La clave la aporta el cliente** (`idempotencyKey`, UUID) y es única
   por el ámbito natural del hecho: `(tenant, jornada)` para movimientos,
   `(tenant, bóveda)` para movimientos de bóveda, `(tenant, custodia)` para
   entregas, `(tenant, solicitante)` para traspasos, arqueos y excepciones,
   `(tenant, responsable)` para jornadas, `(tenant, oficial)` para
   custodias, `(tenant, bóveda)` para días. Para los hechos derivados de
   otro agregado la clave es el id del origen: el movimiento del desembolso
   usa el id del desembolso; el compensatorio usa el id del expediente; el
   asiento usa `tipo:origen:id` y su reverso `REVERSAL:<id>`.
2. **La base decide quién insertó**: `INSERT ... ON CONFLICT DO NOTHING
   RETURNING (xmax = 0) AS inserted` (o el patrón equivalente); antes se
   busca la clave para devolver el resultado previo sin reejecutar nada.
   Solo la transacción que insertó continúa con los efectos secundarios
   (billetes, secuencia del cajero, auditoría, asiento); las demás
   devuelven la fila existente con `idempotentReplay: true`.
3. **Los efectos derivados también son idempotentes por su propia clave
   natural**: líneas de billetes únicas por `(movimiento, denominación)` u
   `(origen, id, denominación)`, asientos por clave, incidencias `UNMAPPED`
   por `(origen, id, tipo)`.
4. **La secuencia del cajero se asigna después de saber que la fila es
   nueva** (`setMovementSequenceCode`), para que un replay no consuma
   número.

## Consecuencias

- Un reintento devuelve el mismo id, la misma auditoría y el mismo
  asiento; bajo concurrencia real solo una conexión inserta.
- Una operación nueva del dominio necesita: clave única en base, lectura
  previa por clave, y `inserted` para condicionar los efectos.
- El cliente debe reutilizar la misma clave al reintentar; una clave nueva
  es una operación nueva.

## Invariantes

CASH-INV-010; ACC-INV-005.

## Evidencia

- Índices `*_idempotency_unique_*`, `cash_movements_one_per_source_116`,
  `accounting_journal_entries_tenant_id_idempotency_key_key`.
- `src/modules/cash/cash.service.ts:addMovement`,
  `cash.repository.ts:createMovement`, `movementByIdempotencyKey`,
  `setMovementSequenceCode`; `cash-transfers.repository.ts:createTransfer`;
  `cash-fund-delivery.repository.ts:deliveryByIdempotencyKey`;
  `accounting-ledger.service.ts`.
- `test/postgres-cash-services.test.ts` §3 (tres reintentos paralelos),
  `test/postgres-cash-disbursement.test.ts`, `test/postgres-payment-concurrency.test.ts`,
  `test/postgres-accounting.test.ts`.

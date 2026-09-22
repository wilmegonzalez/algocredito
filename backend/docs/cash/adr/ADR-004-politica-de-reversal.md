# ADR-004 — Corrección solo por reverso; los hechos de negocio se revierten desde su propio flujo

- Estado: vigente. Inmutabilidad desde 048/053/061/062/063, guardas de
  base desde 113, restricción del reverso genérico desde 118.

## Contexto

Un libro de efectivo que admite `UPDATE` o `DELETE` no es un libro. Además
un movimiento de caja puede ser la cara física de un hecho que vive en
otro agregado (el desembolso de un préstamo, la compensación de un
expediente, la devolución de un traspaso): revertirlo por el endpoint
genérico dejaba préstamos desembolsados con la caja reversada y el asiento
posteado (H3). Cerrar un expediente sin registrar el compensatorio dejaba
saldo fantasma (M9).

## Decisión

1. **Nada financiero se edita ni se borra.** Movimientos de caja y de
   bóveda, líneas de billetes, entregas, traspasos, revisiones de cierre,
   expedientes y su historia, arqueos, conteos y días de bóveda, asientos y
   sus líneas: todos tienen guardas de base que rechazan `UPDATE` de sus
   campos esenciales y `DELETE`, y limitan el cambio de estado a las
   transiciones legítimas (`P0001`).
2. **La corrección es un hecho nuevo enlazado al original**: `POSTED →
   REVERSED` con motivo y autor, líneas de billetes en sentido contrario,
   asiento `REVERSAL:<id>` con el original marcado `REVERSED`, traspaso
   inverso con `reversal_of_transfer_id`, `FORMAL_ADJUSTMENT` con origen
   `cash_reconciliation_difference`.
3. **El reverso genérico** (`POST /cash/movements/:id/reverse`) solo
   alcanza movimientos sin `source_type` y no `LOAN_DISBURSEMENT`, sobre
   jornadas abiertas, por el responsable u operador autorizado. Los
   movimientos de hechos de negocio se compensan únicamente desde su flujo:
   reverso de desembolso (`financial-operations.service.ts`), cierre de
   expediente, devolución de traspaso. La base lo repite
   (`cash_movement_source_reversal_118`).
4. **El reverso de un hecho de negocio es atómico**: préstamo + caja +
   billetes + contabilidad en una transacción; si la jornada de origen ya
   no está abierta, se rechaza (`CASH_DISBURSEMENT_REVERSAL_SESSION_CLOSED`),
   no se deja a medias.
5. **Un expediente solo se cierra con su compensatorio registrado**
   (`registerCompensation = true`). Posponer no es cerrar: el expediente
   sigue en su estado y bloquea el cierre del día.
6. Un cobro anulado en una jornada ya no abierta se conserva como ajuste
   posterior (`cash_post_closure_adjustments`), sin reescribir el cierre.

## Consecuencias

- Nunca existe el estado «préstamo desembolsado, caja reversada, asiento
  posteado».
- El historial siempre muestra el error y su corrección; no hay «arreglar
  el dato».
- Cualquier tabla financiera nueva del dominio nace con su guarda 113-style
  (`RAISE EXCEPTION ... P0001`) y su verify.

## Invariantes

CASH-INV-001, CASH-INV-011, CASH-INV-014, CASH-INV-015; ACC-INV-001, ACC-INV-008.

## Evidencia

- Migraciones 048, 053, 061, 062, 063, 113, 116, 118.
- `src/modules/cash/cash.service.ts:reverseMovement`,
  `cash-disbursement.service.ts:reverseCashDisbursement`,
  `cash-differences.service.ts:closeDifference`,
  `src/modules/accounting/accounting-ledger.service.ts:reverseAccountingEvent`.
- `test/postgres-cash-ledger-immutability.test.ts`,
  `test/postgres-cash-differences.test.ts`, `test/postgres-accounting.test.ts`,
  `test/postgres-cash-services.test.ts` §5, §6, §10.

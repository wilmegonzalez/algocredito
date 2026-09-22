# ADR-003 — El método de pago determina el tipo de operación contable; sin mapeo, UNMAPPED

- Estado: vigente desde 118.
- Reemplaza: un tipo fijo por hecho (`LOAN_PAYMENT` → caja, `LOAN_DISBURSEMENT`
  → bancos) para todos los métodos (063–117), y un único par
  `SHORTAGE`/`OVERAGE` contra la bóveda para toda diferencia.

## Contexto

Con un tipo fijo, un desembolso en billetes acreditaba Bancos y dejaba la
gaveta contablemente intacta; un cobro por transferencia debitaba la caja
del cajero. Un faltante de cajero se compensaba en la bóveda aunque ningún
billete hubiera salido de ella. La auditoría final los clasificó HIGH (H1,
H2).

## Decisión

1. El tipo de operación lo decide el método, en un solo lugar
   (`accounting-ledger.service.ts`):
   - `paymentOperationType`: `CASH` → `LOAN_PAYMENT`; `CARD` →
     `LOAN_PAYMENT_CARD`; cualquier otro (`TRANSFER`, `BANK_DEPOSIT`,
     `CHECK`, `DIRECT_DEBIT`, `DIGITAL`, `OTHER`) → `LOAN_PAYMENT_BANK`.
   - `disbursementOperationType`: `CASH` → `LOAN_DISBURSEMENT_CASH`; el
     resto → `LOAN_DISBURSEMENT`.
2. Las diferencias se asientan según en qué manos ocurrieron
   (`custody_kind`): `CASHIER_SHORTAGE`/`CASHIER_OVERAGE` contra la cuenta
   del cajero, `OFFICER_SHORTAGE`/`OFFICER_OVERAGE` contra la del oficial,
   `SHORTAGE`/`OVERAGE` contra la bóveda. Solo el caso `VAULT` y el caso
   `CASHIER` mueven un libro físico, cada uno el suyo.
3. **No se inventan cuentas.** El alta siembra mapeos por defecto solo
   donde existe una cuenta razonable en el plan por defecto
   (`seedDefaultAccounting`). `LOAN_PAYMENT_CARD` no tiene mapeo por defecto
   porque la cuenta de compensación del adquirente es una decisión del
   contable: hasta configurarla, los cobros con tarjeta quedan en
   `accounting_unmapped_operations` y la operación de origen no se bloquea.
4. El reverso busca el asiento por el tipo del método y, si no lo
   encuentra, por el tipo histórico (`legacyOperationTypes`), para que los
   hechos asentados antes de 118 sigan siendo reversibles.
5. El movimiento físico y el asiento comparten `source_type` y `source_id`.

## Consecuencias

- Los tests contables tienen que sembrar el plan y los mapeos como el alta
  real (`test/helpers/cash-fixture.ts`); un PASS con todo `UNMAPPED` no
  demuestra nada.
- Añadir un método de pago nuevo exige decidir su tipo en
  `paymentOperationType`; si cae en el «resto» se contabiliza como bancario.
- Añadir un tipo de operación exige migración (`CHECK
  accounting_*_operation_valid_NNN`) y decidir si lleva mapeo por defecto.

## Invariantes

ACC-INV-002, ACC-INV-003, ACC-INV-006, ACC-INV-007.

## Evidencia

- `algocredito_upgrade_118_cash_custody_chain.sql` (§ tipos contables y
  mapeos), `algocredito_verify_118` (mapeos por tenant, tarjeta excluida).
- `src/modules/accounting/accounting-ledger.service.ts`,
  `accounting.repository.ts:seedDefaultAccounting`,
  `src/modules/cash/cash-differences.service.ts:closeDifference`.
- `test/postgres-cash-services.test.ts` §4, §5, §6; `test/postgres-accounting.test.ts`.

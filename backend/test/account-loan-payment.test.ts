import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  documentLast4, loanMovementType, loanPaymentCreateSchema, loanPaymentFingerprint
} from '../src/modules/accounts/account-loan-payment.rules.js';
import { paymentControlRole, paymentOperationType } from '../src/modules/accounting/accounting-ledger.service.js';
import { buildReceiptDocument, methodLabel } from '../src/modules/receipts/receipt-document.js';

/** Fase 2F (170): pagos de préstamos desde cuentas, reglas puras y contrato de fuente. */
const INTENT = 'a'.repeat(64);
const base = () => ({
  loanId: randomUUID(), amount: '6000', paymentType: 'INSTALLMENT', idempotencyKey: randomUUID(), expectedIntent: INTENT,
  authorization: { identityVerified: true, method: 'SIGNED_FORM', reference: 'FORM-0001' }
});

test('pago desde cuenta: la autorización presencial del titular es obligatoria y el importe es texto exacto', () => {
  const parsed = loanPaymentCreateSchema.parse(base());
  assert.equal(parsed.amount, '6000.00');
  assert.equal(parsed.principalStrategy, null);
  assert.throws(() => loanPaymentCreateSchema.parse({ ...base(), authorization: undefined }));
  assert.throws(() => loanPaymentCreateSchema.parse({ ...base(), authorization: { ...base().authorization, identityVerified: false } }),
    /verificaste la identidad/);
  assert.throws(() => loanPaymentCreateSchema.parse({ ...base(), authorization: { ...base().authorization, reference: 'x' } }));
  assert.throws(() => loanPaymentCreateSchema.parse({ ...base(), amount: '10.001' }));
  assert.throws(() => loanPaymentCreateSchema.parse({ ...base(), amount: '0' }));
  // Abono a capital: exige la estrategia; una cuota no la admite.
  assert.throws(() => loanPaymentCreateSchema.parse({ ...base(), paymentType: 'PRINCIPAL' }), /reducir el plazo/);
  assert.throws(() => loanPaymentCreateSchema.parse({ ...base(), principalStrategy: 'REDUCE_TERM' }), /solo corresponde/);
  assert.equal(loanPaymentCreateSchema.parse({ ...base(), paymentType: 'PRINCIPAL', principalStrategy: 'REDUCE_TERM' }).paymentType, 'PRINCIPAL');
  // Sin campos que el servidor no use: ni método, ni Caja, ni billetes.
  assert.throws(() => loanPaymentCreateSchema.parse({ ...base(), method: 'CASH' }));
  assert.throws(() => loanPaymentCreateSchema.parse({ ...base(), cashSessionId: randomUUID() }));
  // Cierre 2H: sin la intención confirmada (huella de la previsualización) no hay pago presencial desde cuenta.
  assert.throws(() => loanPaymentCreateSchema.parse({ ...base(), expectedIntent: undefined }));
  assert.throws(() => loanPaymentCreateSchema.parse({ ...base(), expectedIntent: 'no-es-una-huella' }), /resumen del pago/);
});

test('pago desde cuenta: huella, tipo de movimiento y constancia de identidad', () => {
  const data = loanPaymentCreateSchema.parse(base());
  const account = randomUUID(), actor = randomUUID();
  assert.equal(loanPaymentFingerprint(account, actor, data), loanPaymentFingerprint(account, actor, { ...data }));
  assert.notEqual(loanPaymentFingerprint(account, actor, data), loanPaymentFingerprint(randomUUID(), actor, data));
  assert.notEqual(loanPaymentFingerprint(account, actor, data),
    loanPaymentFingerprint(account, actor, { ...data, authorization: { ...data.authorization, reference: 'FORM-0002' } }));
  // La intención forma parte de la solicitud: otra intención con la misma clave es otro contenido.
  assert.notEqual(loanPaymentFingerprint(account, actor, data), loanPaymentFingerprint(account, actor, { ...data, expectedIntent: 'b'.repeat(64) }));
  assert.equal(loanMovementType('INSTALLMENT'), 'LOAN_PAYMENT');
  assert.equal(loanMovementType('PRINCIPAL'), 'LOAN_PRINCIPAL_PAYMENT');
  assert.equal(documentLast4('001-1234567-8'), '5678');
  assert.equal(documentLast4(null), null);
});

test('pago desde cuenta: mismo hecho contable que el cobro, con el pasivo de depósitos como control', () => {
  assert.equal(paymentOperationType('CUSTOMER_ACCOUNT'), 'LOAN_PAYMENT_ACCOUNT');
  assert.equal(paymentControlRole('CUSTOMER_ACCOUNT'), 'CUSTOMER_DEPOSITS_LIABILITY');
  // Los demás medios conservan su operación y su control.
  assert.equal(paymentOperationType('CASH'), 'LOAN_PAYMENT');
  assert.equal(paymentControlRole('CASH'), 'PAYMENT_CASH_CONTROL');
  assert.equal(paymentOperationType('TRANSFER'), 'LOAN_PAYMENT_BANK');
  assert.equal(paymentControlRole('CARD'), 'PAYMENT_CARD_CONTROL');
});

test('pago desde cuenta: el recibo identifica la cuenta debitada; los recibos anteriores no cambian', () => {
  const snapshot = {
    receiptNumber: 'REC-2026-000010', paymentDate: '2026-10-21T14:00:00.000Z', operationalDate: '2026-10-21', status: 'CONFIRMED',
    classification: 'INSTALLMENT_REGULAR', company: { name: 'Financiera' }, client: { name: 'Paula Prestataria' },
    loan: { id: randomUUID(), number: 'PRE-2026-000001' }, currency: 'DOP', amount: 6000,
    allocation: { capital: 6000, interest: 0, lateFee: 0, charges: 0, other: 0 }, balanceBefore: 12000, balanceAfter: 6000,
    overdueInstallmentsAfter: 0, method: 'CUSTOMER_ACCOUNT', receivedBy: 'Cajero'
  };
  assert.equal(methodLabel('CUSTOMER_ACCOUNT'), 'Débito a cuenta del cliente');
  const withAccount = buildReceiptDocument({ ...snapshot, accountDebit: { accountNumber: '••••0001', voucherNumber: 'MOV-2026-000020' } });
  const section = withAccount.sections.find(item => item.title === 'Cuenta debitada');
  assert.deepEqual(section?.rows.map(row => row.value), ['••••0001', 'MOV-2026-000020']);
  const legacy = buildReceiptDocument({ ...snapshot, method: 'CASH' });
  assert.equal(legacy.sections.some(item => item.title === 'Cuenta debitada'), false);
});

test('pago desde cuenta: un solo motor de cobros; Cuentas no reparte, no cobra ni escribe préstamos', () => {
  const service = readFileSync(new URL('../src/modules/accounts/account-loan-payment.service.ts', import.meta.url), 'utf8');
  assert.match(service, /registerPayment\(/, 'el cobro es el canónico de Préstamos');
  assert.doesNotMatch(service, /allocateInstallmentPayment|generateSchedule|reducedTermInstallments|recordAllocatedAccountingEvent|recordExplicitAccountingEvent/,
    'Cuentas no reparte, no reprograma ni contabiliza por su cuenta');
  assert.doesNotMatch(service, /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(payments|payment_allocations|payment_receipts|loans|installments|cash_[a-z_]+|accounting_[a-z_]+)\b/i);
  assert.doesNotMatch(service, /cash_movements|receiveAccountDeposit|deliverAccountWithdrawal|nextCashOperationCode|CASHIER_CASH_CONTROL/,
    'sin Caja, CJ ni EG');
  const registration = readFileSync(new URL('../src/modules/payments/payment-registration.service.ts', import.meta.url), 'utf8');
  assert.equal(registration.match(/allocateInstallmentPayment\(/g)?.length, 1, 'un único reparto en el motor');
  assert.match(registration, /export async function registerPayment\(/);
  assert.match(registration, /export const postPayments: RequestHandler/);
  // El cobro de siempre conserva su contexto de Caja; solo una fuente de cuenta lo sustituye.
  assert.match(registration, /funding \? accountDebitCashContext\(funding\) : await resolvePaymentCashContext/);
  const sql = readFileSync(new URL('../../database/algocredito_upgrade_170_customer_accounts_loan_payments.sql', import.meta.url), 'utf8');
  assert.doesNotMatch(sql, /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(public\.)?(payments|payment_allocations|payment_receipts|loans|installments|loan_[a-z_]+|cash_[a-z_]+)\b/i,
    '170 no escribe datos de préstamos, pagos ni Caja');
  assert.doesNotMatch(sql, /ALTER\s+TABLE\s+(loans|installments|payment_allocations|loan_[a-z_]+)\b/i);
  assert.doesNotMatch(sql, /ADD\s+COLUMN[^;]*\baccount_id\b[^;]*;/i, 'ningún préstamo ni pago referencia cuentas');
});

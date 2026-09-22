import assert from 'node:assert/strict';
import test from 'node:test';
import {
  blocksPrincipalPrepayment,
  classifyPayment,
  duePaymentSuggestion,
  principalPrepaymentBlockReason
} from '../src/modules/payments/payment-policy.service.js';

test('suggests the next regular installment when the loan is up to date', () => {
  const result = duePaymentSuggestion([
    { ...installment, installmentNumber: 2, dueDate: '2026-10-25' },
    { ...installment, installmentNumber: 3, dueDate: '2026-11-25' }
  ], '2026-10-20');
  assert.equal(result.kind, 'UPCOMING');
  assert.equal(result.amount, 8_527);
  assert.deepEqual(result.installments.map((item) => item.installmentNumber), [2]);
});

test('suggests the remaining amount of a partial overdue installment', () => {
  const result = duePaymentSuggestion([
    {
      ...installment,
      installmentNumber: 1,
      dueDate: '2026-09-25',
      status: 'PARTIAL',
      paidAmount: 2_527
    }
  ], '2026-10-20');
  assert.equal(result.kind, 'OVERDUE');
  assert.equal(result.amount, 6_000);
});

test('sums every installment already due but not future pending ones', () => {
  const result = duePaymentSuggestion([
    { ...installment, installmentNumber: 1, dueDate: '2026-08-25' },
    { ...installment, installmentNumber: 2, dueDate: '2026-09-25', paidAmount: 527 },
    { ...installment, installmentNumber: 3, dueDate: '2026-11-25' }
  ], '2026-10-20');
  assert.equal(result.kind, 'OVERDUE');
  assert.equal(result.amount, 16_527);
  assert.deepEqual(
    result.installments.map((item) => item.installmentNumber),
    [1, 2]
  );
});

test('returns no amount when there is no pending installment', () => {
  const result = duePaymentSuggestion([], '2026-10-20');
  assert.equal(result.kind, 'NONE');
  assert.equal(result.amount, null);
  assert.deepEqual(result.installments, []);
});

const installment = {
  dueDate: '2026-10-25',
  status: 'PENDING',
  totalAmount: 8_527,
  paidAmount: 0
};

test('allows principal prepayment before and on the due date', () => {
  assert.equal(blocksPrincipalPrepayment(installment, '2026-10-24'), false);
  assert.equal(blocksPrincipalPrepayment(installment, '2026-10-25'), false);
});

test('blocks principal prepayment after a genuinely overdue installment', () => {
  assert.equal(blocksPrincipalPrepayment(installment, '2026-10-26'), true);
});

test('blocks principal prepayment while an installment is partial', () => {
  const partial = { ...installment, status: 'PARTIAL', paidAmount: 1_000 };
  assert.equal(blocksPrincipalPrepayment(partial, '2026-10-24'), true);
  assert.equal(principalPrepaymentBlockReason(partial, '2026-10-24'), 'PARTIAL');
});

test('reports overdue and partial blocks as different financial conditions', () => {
  assert.equal(
    principalPrepaymentBlockReason(installment, '2026-10-26'),
    'OVERDUE'
  );
  assert.equal(
    principalPrepaymentBlockReason(
      { ...installment, status: 'PARTIAL', paidAmount: 1_000 },
      '2026-10-24'
    ),
    'PARTIAL'
  );
});

test('classifies partial, overdue, principal and payoff independently', () => {
  assert.equal(classifyPayment({
    paymentType: 'INSTALLMENT',
    amount: 2_000,
    loanOutstanding: 20_000,
    firstInstallment: installment,
    operationalDate: '2026-10-24'
  }), 'INSTALLMENT_PARTIAL');
  assert.equal(classifyPayment({
    paymentType: 'INSTALLMENT',
    amount: 8_527,
    loanOutstanding: 20_000,
    firstInstallment: installment,
    operationalDate: '2026-10-26'
  }), 'INSTALLMENT_OVERDUE');
  assert.equal(classifyPayment({
    paymentType: 'PRINCIPAL',
    amount: 5_000,
    loanOutstanding: 20_000,
    firstInstallment: installment,
    operationalDate: '2026-10-24'
  }), 'PRINCIPAL_PREPAYMENT');
  assert.equal(classifyPayment({
    paymentType: 'INSTALLMENT',
    amount: 20_000,
    loanOutstanding: 20_000,
    firstInstallment: installment,
    operationalDate: '2026-10-24'
  }), 'PAYOFF');
});

test('classifies a full principal settlement as payoff even when future interest remains', () => {
  assert.equal(classifyPayment({
    paymentType: 'PRINCIPAL',
    amount: 100,
    loanOutstanding: 110,
    principalRemaining: 100,
    firstInstallment: installment,
    operationalDate: '2026-10-24'
  }), 'PAYOFF');
});

test('compares money at cent precision without floating-point tolerance', () => {
  assert.equal(classifyPayment({
    paymentType: 'INSTALLMENT',
    amount: 99.99,
    loanOutstanding: 100,
    firstInstallment: {
      ...installment,
      totalAmount: 100,
      paidAmount: 0
    },
    operationalDate: '2026-10-24'
  }), 'INSTALLMENT_PARTIAL');
  assert.equal(classifyPayment({
    paymentType: 'INSTALLMENT',
    amount: 100,
    loanOutstanding: 100,
    firstInstallment: installment,
    operationalDate: '2026-10-24'
  }), 'PAYOFF');
});

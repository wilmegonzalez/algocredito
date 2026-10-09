import assert from 'node:assert/strict';
import { moneyToMinor } from '../src/shared/money.js';
import test from 'node:test';
import { extractPdfText } from './helpers/pdf-text.js';
import {
  generateSchedule,
  reducedTermInstallments,
  scheduledPayment
} from '../src/modules/loans/amortization.service.js';
import {
  amortizationPdf
} from '../src/modules/loans/loan-amortization.service.js';

test('P0: flat rounding never creates principal or interest beyond the agreed totals', () => {
  for (const principal of [0.50, 500, 123456.78]) {
    for (const annualRate of [0, 0.0125, 18]) {
      for (const installments of [96, 520]) {
        for (const frequency of ['WEEKLY', 'BIWEEKLY', 'MONTHLY'] as const) {
          const periods = { WEEKLY: 52, BIWEEKLY: 26, MONTHLY: 12 }[frequency];
          const schedule = generateSchedule({ principal, annualRate, installments,
            frequency, firstPaymentDate: '2026-01-31', calculationMethod: 'FLAT_INTEREST' });
          assert.equal(schedule.reduce((sum, row) => sum + moneyToMinor(row.principalAmount), 0n),
            moneyToMinor(principal));
          assert.equal(schedule.reduce((sum, row) => sum + moneyToMinor(row.interestAmount), 0n),
            moneyToMinor(principal * annualRate / 100 * installments / periods));
          assert.equal(schedule.at(-1)?.balanceAfter, 0);
          assert.ok(schedule.every((row) => row.principalAmount >= 0 && row.interestAmount >= 0));
        }
      }
    }
  }
});

test('P0: reduced term keeps the flat method and the scheduled payment ceiling', () => {
  const original = generateSchedule({ principal: 1000, annualRate: 120, installments: 12,
    frequency: 'MONTHLY', firstPaymentDate: '2026-01-31', calculationMethod: 'FLAT_INTEREST' });
  const count = reducedTermInstallments(700, 120, 'MONTHLY', original[0]!.totalAmount, 12, 'FLAT_INTEREST');
  assert.equal(count, 7);
  const next = generateSchedule({ principal: 700, annualRate: 120, installments: count,
    frequency: 'MONTHLY', firstPaymentDate: '2026-01-31', calculationMethod: 'FLAT_INTEREST' });
  assert.ok(next[0]!.totalAmount <= original[0]!.totalAmount + 0.01);
});

test('creates a zero-interest schedule whose principal closes at zero', () => {
  const schedule = generateSchedule({
    principal: 12_000,
    annualRate: 0,
    installments: 12,
    frequency: 'MONTHLY',
    firstPaymentDate: '2026-08-01'
  });

  assert.equal(schedule.length, 12);
  assert.equal(schedule[0]?.totalAmount, 1_000);
  assert.equal(schedule[11]?.balanceAfter, 0);
});

test('creates a French amortization schedule with interest', () => {
  const schedule = generateSchedule({
    principal: 100_000,
    annualRate: 24,
    installments: 12,
    frequency: 'MONTHLY',
    firstPaymentDate: '2026-08-15'
  });

  assert.equal(schedule.length, 12);
  assert.ok((schedule[0]?.interestAmount ?? 0) > (schedule[11]?.interestAmount ?? 0));
  assert.equal(schedule[11]?.balanceAfter, 0);
});

test('reduces the term after a principal prepayment while preserving the payment ceiling', () => {
  const originalPayment = scheduledPayment(100_000, 24, 12, 'MONTHLY');
  const newInstallments = reducedTermInstallments(
    70_000,
    24,
    'MONTHLY',
    originalPayment,
    12
  );
  const newPayment = scheduledPayment(70_000, 24, newInstallments, 'MONTHLY');

  assert.ok(newInstallments < 12);
  assert.ok(newPayment <= originalPayment + 0.01);
});

test('keeps the term and lowers the installment amount after a principal prepayment', () => {
  const originalPayment = scheduledPayment(100_000, 24, 12, 'MONTHLY');
  const newPayment = scheduledPayment(70_000, 24, 12, 'MONTHLY');

  assert.ok(newPayment < originalPayment);
});

test('exports the amortization view as a user-friendly PDF', () => {
  const pdf = amortizationPdf({
    loan: {
      loanNumber: 'PRE-PDF-001',
      clientName: 'Ana Prueba',
      currency: 'DOP',
      operationalDate: '2026-07-29'
    },
    view: 'EXECUTION',
    availableViews: [{
      code: 'EXECUTION',
      label: 'Ejecución real'
    }],
    items: [{
      installmentNumber: 1,
      dueDate: '2026-07-29',
      status: 'PAID',
      openingPrincipalBalance: 100,
      scheduledPrincipal: 90,
      scheduledInterest: 10,
      scheduledCharges: 0,
      lateFeeAccrued: 0,
      scheduledTotal: 100,
      paidAmount: 100,
      remainingAmount: 0,
      paidPrincipal: 90,
      paidInterest: 10,
      paidLateFee: 0,
      paidCharges: 0,
      principalBalanceAfter: 0,
      lastPaymentAt: '2026-07-29T12:00:00Z',
      daysOverdue: 0
    }],
    totals: {
      scheduledPrincipal: 90,
      scheduledInterest: 10,
      scheduledCharges: 0,
      lateFeeAccrued: 0,
      scheduledTotal: 100,
      paidAmount: 100,
      remainingAmount: 0
    },
    loanMovements: [{
      receiptNumber: 'REC-PAYOFF',
      paymentDate: '2026-07-29T12:00:00Z',
      amount: 100,
      classification: 'PAYOFF',
      principalStrategy: 'REDUCE_TERM',
      status: 'CONFIRMED'
    }]
  } as any);
  const source = extractPdfText(pdf);

  assert.match(pdf.toString('ascii'), /^%PDF-1\.4/);
  assert.match(source, /Pagada/);
  assert.match(source, /Liquidación/);
  assert.match(source, /REC-PAYOFF/);
  assert.match(source, /Ejecución real/);
});

// ---------------------------------------------------------------------------
// Invariantes del cuadro de amortización
//
// Se recorren muchas combinaciones de capital, tasa, plazo y frecuencia en
// lugar de comprobar un caso suelto: un desajuste de redondeo aparece con
// unos números y no con otros, así que un solo ejemplo no prueba nada.
// ---------------------------------------------------------------------------

const SCHEDULE_CASES: {
  principal: number;
  annualRate: number;
  installments: number;
  frequency: 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY';
}[] = [];

for (const principal of [100, 1000, 3333.33, 50000, 123456.78]) {
  for (const annualRate of [0, 7.5, 18, 24, 36.75]) {
    for (const installments of [1, 3, 7, 12, 24]) {
      for (const frequency of ['WEEKLY', 'BIWEEKLY', 'MONTHLY'] as const) {
        SCHEDULE_CASES.push({ principal, annualRate, installments, frequency });
      }
    }
  }
}

const METHODS = ['FRENCH_AMORTIZATION', 'FLAT_INTEREST'] as const;

/** Suma en centavos, para no arrastrar el error del punto flotante. */
function sumMinor(values: number[]): bigint {
  return values.reduce((total, value) => total + moneyToMinor(value), 0n);
}

test('invariante: el capital del cuadro suma exactamente el principal', () => {
  for (const method of METHODS) {
    for (const parameters of SCHEDULE_CASES) {
      const schedule = generateSchedule({
        ...parameters,
        firstPaymentDate: '2026-09-01',
        calculationMethod: method
      });
      assert.equal(
        sumMinor(schedule.map((item) => item.principalAmount)),
        moneyToMinor(parameters.principal),
        `${method} ${JSON.stringify(parameters)}: el capital no cuadra`
      );
    }
  }
});

test('invariante: cada cuota vale capital más interés', () => {
  for (const method of METHODS) {
    for (const parameters of SCHEDULE_CASES) {
      const schedule = generateSchedule({
        ...parameters,
        firstPaymentDate: '2026-09-01',
        calculationMethod: method
      });
      for (const item of schedule) {
        assert.equal(
          moneyToMinor(item.totalAmount),
          moneyToMinor(item.principalAmount) + moneyToMinor(item.interestAmount),
          `${method} cuota ${item.installmentNumber}: total distinto de capital más interés`
        );
      }
    }
  }
});

test('invariante: ningún importe del cuadro es negativo', () => {
  for (const method of METHODS) {
    for (const parameters of SCHEDULE_CASES) {
      const schedule = generateSchedule({
        ...parameters,
        firstPaymentDate: '2026-09-01',
        calculationMethod: method
      });
      for (const item of schedule) {
        assert.ok(
          item.principalAmount >= 0,
          `${method} capital negativo en la cuota ${item.installmentNumber}`
        );
        assert.ok(
          item.interestAmount >= 0,
          `${method} interés negativo en la cuota ${item.installmentNumber}`
        );
        assert.ok(
          item.balanceAfter >= 0,
          `${method} saldo negativo tras la cuota ${item.installmentNumber}`
        );
      }
    }
  }
});

test('invariante: el saldo llega a cero en la última cuota', () => {
  for (const method of METHODS) {
    for (const parameters of SCHEDULE_CASES) {
      const schedule = generateSchedule({
        ...parameters,
        firstPaymentDate: '2026-09-01',
        calculationMethod: method
      });
      assert.equal(
        moneyToMinor(schedule.at(-1)!.balanceAfter),
        0n,
        `${method} ${JSON.stringify(parameters)}: el préstamo no queda saldado`
      );
    }
  }
});

test('invariante: el saldo nunca crece de una cuota a la siguiente', () => {
  for (const method of METHODS) {
    for (const parameters of SCHEDULE_CASES) {
      const schedule = generateSchedule({
        ...parameters,
        firstPaymentDate: '2026-09-01',
        calculationMethod: method
      });
      let previous = moneyToMinor(parameters.principal);
      for (const item of schedule) {
        const current = moneyToMinor(item.balanceAfter);
        assert.ok(
          current <= previous,
          `${method} el saldo creció en la cuota ${item.installmentNumber}`
        );
        previous = current;
      }
    }
  }
});

/** Los cargos de apertura viajan íntegros en la primera cuota. */
test('invariante: los cargos se cobran una sola vez, en la primera cuota', () => {
  for (const method of METHODS) {
    const schedule = generateSchedule({
      principal: 10000,
      annualRate: 24,
      installments: 6,
      frequency: 'MONTHLY',
      firstPaymentDate: '2026-09-01',
      calculationMethod: method,
      chargesAmount: 500
    });
    const first = schedule[0];
    assert.equal(
      moneyToMinor(first.totalAmount)
        - moneyToMinor(first.principalAmount)
        - moneyToMinor(first.interestAmount),
      moneyToMinor(500),
      `${method}: los cargos no aparecen en la primera cuota`
    );
    for (const item of schedule.slice(1)) {
      assert.equal(
        moneyToMinor(item.totalAmount),
        moneyToMinor(item.principalAmount) + moneyToMinor(item.interestAmount),
        `${method}: los cargos se repitieron en la cuota ${item.installmentNumber}`
      );
    }
  }
});

test('sin interés, el capital se reparte y el total lo iguala', () => {
  for (const method of METHODS) {
    const schedule = generateSchedule({
      principal: 1000,
      annualRate: 0,
      installments: 3,
      frequency: 'MONTHLY',
      firstPaymentDate: '2026-09-01',
      calculationMethod: method
    });
    assert.equal(sumMinor(schedule.map((i) => i.interestAmount)), 0n);
    assert.equal(
      sumMinor(schedule.map((i) => i.totalAmount)),
      moneyToMinor(1000)
    );
  }
});

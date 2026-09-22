import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  allocateInstallmentPayment,
  allocatePrincipalPrepayment,
  type AllocatableInstallment
} from '../src/modules/payments/payment-allocation.js';
import { moneyToMinor } from '../src/shared/money.js';

const backendRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
);
const read = (file: string) =>
  readFileSync(path.join(backendRoot, file), 'utf8');

function installment(
  overrides: Partial<AllocatableInstallment> & { number?: number } = {}
): AllocatableInstallment {
  const number = overrides.number ?? 1;
  return {
    id: `cuota-${number}`,
    installmentNumber: number,
    dueDate: '2026-09-01',
    // 1.000 de capital + 240 de interés = 1.240 de cuota.
    totalAmount: '1240.00',
    paidAmount: '0.00',
    principalAmount: '1000.00',
    interestAmount: '240.00',
    ...overrides
  };
}

const minor = (value: string) => moneyToMinor(value);

test('dentro de una cuota se cubre interés, luego cargos y al final capital', () => {
  // 300 no alcanzan a cubrir los 240 de interés más nada de capital: 240 al
  // interés y los 60 restantes a capital.
  const result = allocateInstallmentPayment(minor('300.00'), [installment()]);

  assert.equal(result.totals.interestMinor, minor('240.00'));
  assert.equal(result.totals.capitalMinor, minor('60.00'));
  assert.equal(result.totals.chargesMinor, 0n);
  assert.equal(result.unappliedMinor, 0n);
  assert.equal(result.lines[0]!.newStatus, 'PARTIAL');
});

test('un pago menor que el interés no toca el capital', () => {
  const result = allocateInstallmentPayment(minor('100.00'), [installment()]);

  assert.equal(result.totals.interestMinor, minor('100.00'));
  assert.equal(result.totals.capitalMinor, 0n);
});

test('una cuota exacta la deja pagada y no deja sobrante', () => {
  const result = allocateInstallmentPayment(minor('1240.00'), [installment()]);

  assert.equal(result.totals.interestMinor, minor('240.00'));
  assert.equal(result.totals.capitalMinor, minor('1000.00'));
  assert.equal(result.lines[0]!.newStatus, 'PAID');
  assert.equal(result.unappliedMinor, 0n);
});

test('el pago avanza de la cuota más antigua a la más nueva', () => {
  const result = allocateInstallmentPayment(minor('1500.00'), [
    installment({ number: 1 }),
    installment({ number: 2 })
  ]);

  assert.equal(result.lines.length, 2);
  assert.equal(result.lines[0]!.newStatus, 'PAID');
  assert.equal(result.lines[1]!.newStatus, 'PARTIAL');
  // 240 + 240 de interés de las dos cuotas tocadas.
  assert.equal(result.totals.interestMinor, minor('480.00'));
  assert.equal(result.totals.capitalMinor, minor('1020.00'));
  assert.equal(
    result.totals.interestMinor + result.totals.capitalMinor,
    minor('1500.00')
  );
});

test('un pago parcial previo no vuelve a cobrar el interés ya cubierto', () => {
  // Ya se pagaron 300: 240 de interés y 60 de capital. Los siguientes 500
  // deben ir todos a capital, no a un interés que ya se cubrió.
  const result = allocateInstallmentPayment(minor('500.00'), [
    installment({ paidAmount: '300.00' })
  ]);

  assert.equal(result.totals.interestMinor, 0n);
  assert.equal(result.totals.capitalMinor, minor('500.00'));
});

test('los cargos se cobran después del interés y antes del capital', () => {
  // Cuota de 1.340: 1.000 capital, 240 interés y 100 de cargos implícitos.
  const conCargos = installment({ totalAmount: '1340.00' });
  const result = allocateInstallmentPayment(minor('400.00'), [conCargos]);

  assert.equal(result.totals.interestMinor, minor('240.00'));
  assert.equal(result.totals.chargesMinor, minor('100.00'));
  assert.equal(result.totals.capitalMinor, minor('60.00'));
});

test('lo que excede a todas las cuotas queda sin aplicar, no se inventa destino', () => {
  const result = allocateInstallmentPayment(minor('2000.00'), [installment()]);

  assert.equal(result.unappliedMinor, minor('760.00'));
  assert.equal(
    result.totals.capitalMinor + result.totals.interestMinor,
    minor('1240.00')
  );
});

test('nada se pierde ni se inventa: lo repartido más lo sobrante es el pago', () => {
  const cuotas = [
    installment({ number: 1, paidAmount: '55.55' }),
    installment({ number: 2, totalAmount: '1333.33', interestAmount: '111.11' }),
    installment({ number: 3 })
  ];
  for (const monto of ['0.01', '77.77', '1240.00', '1999.99', '3800.00']) {
    const result = allocateInstallmentPayment(minor(monto), cuotas);
    const repartido = result.totals.capitalMinor
      + result.totals.interestMinor
      + result.totals.chargesMinor
      + result.totals.lateFeeMinor
      + result.totals.otherMinor;

    assert.equal(
      repartido + result.unappliedMinor,
      minor(monto),
      `descuadre con ${monto}`
    );
    // Cada línea cuadra consigo misma.
    for (const line of result.lines) {
      assert.equal(
        line.principalMinor + line.interestMinor + line.chargesMinor,
        line.amountMinor
      );
    }
  }
});

test('un abono a capital va íntegro a capital', () => {
  const totals = allocatePrincipalPrepayment(minor('5000.00'));

  assert.equal(totals.capitalMinor, minor('5000.00'));
  assert.equal(totals.interestMinor, 0n);
  assert.equal(totals.chargesMinor, 0n);
});

test('el cobro y la previsualización comparten la misma función', () => {
  // Es la garantía de fondo: si el resumen previo se calculara aparte,
  // podría decir una cosa y el cobro hacer otra.
  const registration = read('src/modules/payments/payment-registration.service.ts');
  const preview = read('src/modules/payments/payment-preview.service.ts');

  assert.match(registration, /allocateInstallmentPayment\(/);
  assert.match(preview, /allocateInstallmentPayment\(/);
  // El registro ya no lleva su propia copia del reparto.
  assert.doesNotMatch(registration, /interestAllocationMinor/);
  assert.doesNotMatch(registration, /chargesOutstandingMinor/);
});

test('la previsualización no escribe absolutamente nada', () => {
  // Se miran las sentencias, no los comentarios que explican justo eso.
  const preview = read('src/modules/payments/payment-preview.service.ts')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  for (const forbidden of [
    'INSERT INTO', 'UPDATE ', 'DELETE FROM', 'FOR UPDATE', 'nextval'
  ]) {
    assert.ok(
      !preview.includes(forbidden),
      `previsualizar no puede ejecutar ${forbidden}`
    );
  }
});

test('el preview no presenta como final el saldo de un abono a capital', () => {
  const preview = read('src/modules/payments/payment-preview.service.ts');
  assert.match(
    preview,
    /balanceAfterFinal:\s*data\.paymentType === 'INSTALLMENT'/
  );
});

test('sin punto flotante en el reparto del dinero', () => {
  const allocation = read('src/modules/payments/payment-allocation.ts');

  // Todo el cálculo va en bigint sobre la unidad mínima de la moneda.
  assert.doesNotMatch(allocation, /parseFloat|Number\(|Math\.round|toFixed/);
  assert.match(allocation, /bigint/);
});

// ---------------------------------------------------------------------------
// Invariantes del reparto
//
// Se comprueban como propiedades, no como casos sueltos: cualquier reparto,
// con cualquier combinación de cuotas, debe cumplirlas siempre.
// ---------------------------------------------------------------------------

function scheduledInstallment(over: Partial<{
  id: string;
  installmentNumber: number;
  dueDate: string;
  totalAmount: string;
  paidAmount: string;
  principalAmount: string;
  interestAmount: string;
}> = {}) {
  return {
    id: over.id ?? 'i1',
    installmentNumber: over.installmentNumber ?? 1,
    dueDate: over.dueDate ?? '2026-09-15',
    totalAmount: over.totalAmount ?? '1000.00',
    paidAmount: over.paidAmount ?? '0.00',
    principalAmount: over.principalAmount ?? '800.00',
    interestAmount: over.interestAmount ?? '200.00'
  };
}

/** Invariante: pago = capital + interés + cargos + lo no aplicado. */
function assertConservesMoney(
  paymentMinor: bigint,
  allocation: ReturnType<typeof allocateInstallmentPayment>
): void {
  const applied = allocation.totals.capitalMinor
    + allocation.totals.interestMinor
    + allocation.totals.chargesMinor
    + allocation.totals.lateFeeMinor
    + allocation.totals.otherMinor;
  assert.equal(
    applied + allocation.unappliedMinor,
    paymentMinor,
    'el reparto debe conservar el importe recibido'
  );
}

test('invariante: cada línea vale capital más interés más cargos', () => {
  const allocation = allocateInstallmentPayment(150_000n, [
    scheduledInstallment({ id: 'i1', installmentNumber: 1 }),
    scheduledInstallment({ id: 'i2', installmentNumber: 2 })
  ]);
  for (const line of allocation.lines) {
    assert.equal(
      line.principalMinor + line.interestMinor + line.chargesMinor,
      line.amountMinor,
      `la línea ${line.installment.id} no cuadra`
    );
  }
});

test('invariante: el reparto conserva el importe recibido', () => {
  for (const amount of [1n, 12_345n, 100_000n, 199_999n, 500_000n]) {
    const allocation = allocateInstallmentPayment(amount, [
      scheduledInstallment({ id: 'i1', installmentNumber: 1 }),
      scheduledInstallment({ id: 'i2', installmentNumber: 2, paidAmount: '250.00' })
    ]);
    assertConservesMoney(amount, allocation);
  }
});

test('invariante: ninguna línea reparte importes negativos', () => {
  const allocation = allocateInstallmentPayment(300_000n, [
    scheduledInstallment({ id: 'i1', installmentNumber: 1, paidAmount: '999.99' }),
    scheduledInstallment({ id: 'i2', installmentNumber: 2 })
  ]);
  for (const line of allocation.lines) {
    assert.ok(line.amountMinor > 0n, 'importe de línea no positivo');
    assert.ok(line.principalMinor >= 0n, 'capital negativo');
    assert.ok(line.interestMinor >= 0n, 'interés negativo');
    assert.ok(line.chargesMinor >= 0n, 'cargos negativos');
  }
});

/**
 * El registro de pagos elige las cuotas por `status <> 'PAID'`, no por su
 * saldo. Una cuota parcial cuyo pagado alcance su total llegaba al reparto
 * con saldo cero o negativo y recibía un importe negativo: capital negativo
 * y, peor, dinero devuelto al remanente, repartiendo más de lo recibido.
 */
test('una cuota parcial sin saldo no recibe nada ni devuelve dinero', () => {
  const allocation = allocateInstallmentPayment(100_000n, [
    // Pagada de más y aún marcada como parcial.
    scheduledInstallment({ id: 'sobrepagada', installmentNumber: 1, paidAmount: '1200.00' }),
    scheduledInstallment({ id: 'pendiente', installmentNumber: 2 })
  ]);
  assert.deepEqual(
    allocation.lines.map((line) => line.installment.id),
    ['pendiente'],
    'la cuota sin saldo no debe aparecer en el reparto'
  );
  assertConservesMoney(100_000n, allocation);
  assert.ok(
    allocation.unappliedMinor >= 0n,
    'el remanente nunca puede crecer por encima del pago'
  );
});

test('una cuota exactamente cubierta tampoco entra al reparto', () => {
  const allocation = allocateInstallmentPayment(50_000n, [
    scheduledInstallment({ id: 'cubierta', installmentNumber: 1, paidAmount: '1000.00' }),
    scheduledInstallment({ id: 'pendiente', installmentNumber: 2 })
  ]);
  assert.deepEqual(
    allocation.lines.map((line) => line.installment.id),
    ['pendiente']
  );
});

test('invariante: lo pagado de una cuota nunca supera su total', () => {
  const allocation = allocateInstallmentPayment(10_000_000n, [
    scheduledInstallment({ id: 'i1', installmentNumber: 1 }),
    scheduledInstallment({ id: 'i2', installmentNumber: 2, paidAmount: '300.00' })
  ]);
  for (const line of allocation.lines) {
    assert.ok(
      line.newPaidMinor <= moneyToMinor(line.installment.totalAmount),
      'una cuota quedó pagada por encima de su total'
    );
    assert.equal(line.newStatus, 'PAID');
  }
  // Un pago que excede lo adeudado deja remanente, no lo reparte de más.
  assert.ok(allocation.unappliedMinor > 0n);
});

test('un pago de cero no aplica nada', () => {
  const allocation = allocateInstallmentPayment(0n, [scheduledInstallment()]);
  assert.equal(allocation.lines.length, 0);
  assert.equal(allocation.unappliedMinor, 0n);
});

test('el interés se cubre antes que el capital', () => {
  // Cuota de 1000 con 200 de interés: un pago de 150 va todo a interés.
  const allocation = allocateInstallmentPayment(15_000n, [scheduledInstallment()]);
  assert.equal(allocation.totals.interestMinor, 15_000n);
  assert.equal(allocation.totals.capitalMinor, 0n);
});

test('un pago parcial previo no vuelve a cobrar el interés ya cubierto', () => {
  // Ya se pagaron 200: el interés está cubierto, así que todo va a capital.
  const allocation = allocateInstallmentPayment(30_000n, [
    scheduledInstallment({ paidAmount: '200.00' })
  ]);
  assert.equal(allocation.totals.interestMinor, 0n);
  assert.equal(allocation.totals.capitalMinor, 30_000n);
});

/**
 * La mora no se reparte dentro de la cuota.
 *
 * El reparto cubre interés, cargos y capital; nunca asigna a mora. Esto no es
 * un descuido del reparto: la mora es un concepto propio, calculado aparte
 * sobre lo vencido.
 *
 * **Consecuencia documentada, no corregida aquí**: el registro de pagos
 * escribe `late_fee_amount = 0` en cada `payment_allocations`, de modo que
 * `paid_late_fee` siempre vale cero y la mora que calcula el análisis de
 * cartera no disminuye al cobrar. Cobrar mora cambiaría lo que el cliente
 * debe, que es una regla financiera y no un error de cálculo: queda como
 * hallazgo para que la empresa decida, no como cambio silencioso.
 */
test('el reparto nunca asigna importe a mora', () => {
  const allocation = allocateInstallmentPayment(500_000n, [
    scheduledInstallment({ id: 'i1', installmentNumber: 1 }),
    scheduledInstallment({ id: 'i2', installmentNumber: 2 })
  ]);
  assert.equal(allocation.totals.lateFeeMinor, 0n);
  for (const line of allocation.lines) {
    assert.equal(
      line.principalMinor + line.interestMinor + line.chargesMinor,
      line.amountMinor,
      'la línea incluiría mora sin declararla'
    );
  }
});

test('la mora cobrada se escribe de verdad y sale del mismo cálculo', () => {
  /*
   * Esta prueba sustituye a la que exigía que la mora se escribiera en cero.
   * Aquella era un cable trampa: avisaba de que empezar a cobrar mora obliga
   * a revisar el análisis de cartera, que resta lo cobrado de lo devengado.
   * Esa revisión ya se hizo —la cartera aplica ahora la misma fórmula, con
   * gracia, modo diario y condonaciones—, así que lo que hay que vigilar
   * cambia: que los dos caminos sigan saliendo del mismo sitio.
   */
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const registro = readFileSync(
    path.join(root, 'src/modules/payments/payment-registration.service.ts'), 'utf8'
  );
  const cartera = readFileSync(
    path.join(root, 'src/modules/portfolio-aging/portfolio-aging.repository.ts'), 'utf8'
  );

  // El cobro escribe la mora que decidió el reparto, no una constante.
  assert.match(registro, /minorToMoneyText\(line\.lateFeeMinor\)/);
  assert.doesNotMatch(
    registro,
    /interest_amount, late_fee_amount,[\s\S]{0,400}?\$7::numeric, 0,/,
    'la mora volvió a escribirse como cero'
  );

  // Las condiciones salen de la instantánea del préstamo, en un solo sitio.
  assert.match(registro, /lateFeeTermsFromLoan\(/);
  assert.match(registro, /annotateLateFees\(/);

  // La cartera descuenta lo cobrado y lo perdonado de lo devengado, cuota a
  // cuota y sobre el saldo de cada día, igual que el cobro.
  assert.match(cartera, /late_fee_outstanding/);
  assert.match(cartera, /late_fee_paid/);
  assert.match(cartera, /late_fee_waived/);
  assert.match(cartera, /chargeable_late_days/);
  assert.match(cartera, /paid_balance_days/);
  assert.doesNotMatch(
    cartera,
    /overdue_amount, 0\)\s*\*\s*COALESCE\(\(loan\.product_snapshot->>'lateFeePercent'/,
    'la cartera volvió a calcular la mora sobre el agregado, sin gracia'
  );
});

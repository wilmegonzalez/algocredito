import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { PoolClient } from 'pg';
import {
  chargeableLateDays,
  dailyLateFeeAccrualMinor,
  daysBetween,
  lateFeeBreakdown,
  outstandingLateFeeMinor
} from '../src/modules/loans/late-fee.js';
import { minorToMoneyText, moneyToMinor } from '../src/shared/money.js';
import {
  annotateLateFees,
  outstandingLateFeesByLoan,
  withPublicLateFee
} from '../src/modules/loans/late-fee.repository.js';

const SALDO = moneyToMinor('10000.00');

function mora(input: {
  percent?: number; mode?: 'FLAT' | 'DAILY'; grace?: number;
  days: number; fixed?: number; oldest?: boolean;
  paid?: string; waived?: string; dayCount?: 'ACTUAL_365' | 'ACTUAL_360';
  balance?: string;
}) {
  return lateFeeBreakdown({
    terms: {
      percent: input.percent ?? 12,
      fixedPenalty: input.fixed ?? 0,
      mode: input.mode ?? 'DAILY',
      graceDays: input.grace ?? 0,
      dayCount: input.dayCount ?? 'ACTUAL_365'
    },
    overdueBalanceMinor: input.balance ? moneyToMinor(input.balance) : SALDO,
    daysOverdue: input.days,
    isOldestOverdue: input.oldest ?? false,
    paidMinor: input.paid ? moneyToMinor(input.paid) : 0n,
    waivedMinor: input.waived ? moneyToMinor(input.waived) : 0n
  });
}

test('los días de gracia se descuentan, no actúan como interruptor', () => {
  /*
   * Pasada la gracia, la mora corre desde ese día y no desde el vencimiento.
   * Cobrar hacia atrás los días perdonados haría que la gracia no perdonara
   * nada: solo retrasaría el momento de cobrarlo todo.
   */
  assert.equal(chargeableLateDays(0, 5), 0);
  assert.equal(chargeableLateDays(5, 5), 0);
  assert.equal(chargeableLateDays(6, 5), 1);
  assert.equal(chargeableLateDays(30, 5), 25);
  // Sin gracia declarada, cuenta desde el primer día.
  assert.equal(chargeableLateDays(1, null), 1);
  assert.equal(chargeableLateDays(1, undefined), 1);
});

test('dentro de la gracia no se devenga nada', () => {
  const dentro = mora({ days: 5, grace: 10, percent: 36 });
  assert.equal(dentro.accruedMinor, 0n);
  assert.equal(dentro.outstandingMinor, 0n);
  assert.equal(dentro.chargeableDays, 0);
});

test('modo diario: tasa anual prorrateada por día', () => {
  // 10 000 al 12 % anual: 1 200 al año, 3,287671 al día.
  // A 30 días: 10 000 × 12 % × 30 / 365 = 98,63.
  assert.equal(minorToMoneyText(mora({ days: 30 }).accruedMinor), '98.63');
  // Un año entero de atraso da la tasa completa.
  assert.equal(minorToMoneyText(mora({ days: 365 }).accruedMinor), '1200.00');
  // Con base 360 el día vale un poco más.
  assert.equal(
    minorToMoneyText(mora({ days: 30, dayCount: 'ACTUAL_360' }).accruedMinor),
    '100.00'
  );
});

test('modo diario: la mora crece con los días', () => {
  const uno = mora({ days: 1 }).accruedMinor;
  const treinta = mora({ days: 30 }).accruedMinor;
  const noventa = mora({ days: 90 }).accruedMinor;
  assert.ok(uno < treinta && treinta < noventa, 'debe crecer con el atraso');
});

test('modo plano: el mismo importe da igual un día que trescientos', () => {
  // Es la conducta anterior a la 089, y la que conserva un producto que
  // nadie edite: `mode` ausente equivale a FLAT.
  const unDia = lateFeeBreakdown({
    terms: { percent: 5, fixedPenalty: 0 },
    overdueBalanceMinor: SALDO, daysOverdue: 1, isOldestOverdue: false
  });
  const trescientos = lateFeeBreakdown({
    terms: { percent: 5, fixedPenalty: 0 },
    overdueBalanceMinor: SALDO, daysOverdue: 300, isOldestOverdue: false
  });
  assert.equal(minorToMoneyText(unDia.accruedMinor), '500.00');
  assert.equal(unDia.accruedMinor, trescientos.accruedMinor);
});

test('la penalidad fija la carga solo la cuota vencida más antigua', () => {
  const primera = mora({ days: 30, fixed: 500, oldest: true });
  const siguiente = mora({ days: 30, fixed: 500, oldest: false });
  assert.equal(minorToMoneyText(primera.accruedMinor), '598.63');
  assert.equal(minorToMoneyText(siguiente.accruedMinor), '98.63');
});

test('una cuota sin saldo no devenga mora', () => {
  const saldada = mora({ days: 90, balance: '0.00' });
  assert.equal(saldada.accruedMinor, 0n);
});

test('lo cobrado y lo perdonado se restan de lo devengado', () => {
  const parcial = mora({ days: 365, paid: '300.00', waived: '200.00' });
  assert.equal(minorToMoneyText(parcial.accruedMinor), '1200.00');
  assert.equal(minorToMoneyText(parcial.outstandingMinor), '700.00');
});

test('lo pendiente nunca es negativo aunque se perdone de más', () => {
  /*
   * La mora deja de crecer cuando la cuota se salda, pero la condonación ya
   * registrada se queda. Sin este suelo, la cuota mostraría mora negativa y
   * el siguiente cobro la trataría como saldo a favor del cliente.
   */
  const perdonadoDeMas = mora({ days: 30, waived: '5000.00' });
  assert.equal(perdonadoDeMas.outstandingMinor, 0n);
  assert.ok(perdonadoDeMas.accruedMinor > 0n, 'lo devengado no se borra');
});

test('el redondeo ocurre una sola vez, al final', () => {
  /*
   * Redondear el importe anual antes de multiplicarlo por los días arrastra
   * medio centavo a cada paso. Sobre un año se sale un centavo, y el análisis
   * de cartera —que hace la cuenta entera en SQL sin redondeos intermedios—
   * dejaba de coincidir con lo que el cobro aplicaba.
   */
  const casos: Array<[string, number, number, string]> = [
    // Valores exactos: 3333,33 × 1 % × 90 / 365 = 8,219169…
    ['3333.33', 1, 90, '8.22'],
    // 12 500,75 × 1 % × 355 / 365 = 121,582636…
    ['12500.75', 1, 355, '121.58'],
    // 12 500,75 × 5 % × 80 / 365 = 136,994520…
    ['12500.75', 5, 80, '136.99']
  ];
  for (const [saldo, porcentaje, dias, esperado] of casos) {
    assert.equal(
      minorToMoneyText(
        mora({ balance: saldo, percent: porcentaje, days: dias }).accruedMinor
      ),
      esperado,
      `saldo ${saldo} al ${porcentaje}% durante ${dias} días`
    );
  }
});

test('los días se cuentan en UTC, sin saltos por horario de verano', () => {
  // Con hora local, un día de cambio de horario dura 23 o 25 horas y el
  // redondeo se lleva un día entero de mora.
  assert.equal(daysBetween('2026-03-01', '2026-03-31'), 30);
  assert.equal(daysBetween('2026-10-25', '2026-10-26'), 1);
  assert.equal(daysBetween('2026-01-01', '2027-01-01'), 365);
  assert.equal(daysBetween('2026-05-10', '2026-05-10'), 0);
});

test('outstandingLateFeeMinor devuelve lo mismo que el desglose', () => {
  const entrada = {
    terms: {
      percent: 24, fixedPenalty: 100, mode: 'DAILY' as const,
      graceDays: 5, dayCount: 'ACTUAL_365' as const
    },
    overdueBalanceMinor: SALDO,
    daysOverdue: 45,
    isOldestOverdue: true,
    paidMinor: moneyToMinor('50.00'),
    waivedMinor: 0n
  };
  assert.equal(
    outstandingLateFeeMinor(entrada),
    lateFeeBreakdown(entrada).outstandingMinor
  );
});

test('cobranza pagina préstamos usando el mismo saldo de mora que el cobro', async () => {
  const queryCalls: unknown[][] = [];
  const client = {
    async query(_sql: string, values: unknown[]) {
      queryCalls.push(values);
      return {
        rows: [
          {
            loanId: '11111111-1111-4111-8111-111111111111',
            loanStatus: 'ACTIVE',
            productSnapshot: {
              lateFeePercent: 2,
              fixedPenalty: 1000,
              lateFeeMode: 'FLAT',
              gracePeriodDays: 5
            },
            interestRateDayCount: 'ACTUAL_365',
            id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            installmentNumber: 1,
            dueDate: '2026-08-26',
            totalAmount: '10000.00',
            paidAmount: '0.00',
            paidLateFee: '100.00',
            waivedLateFee: '50.00'
          },
          {
            loanId: '22222222-2222-4222-8222-222222222222',
            loanStatus: 'ACTIVE',
            productSnapshot: {},
            interestRateDayCount: 'ACTUAL_365',
            id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            installmentNumber: 1,
            dueDate: '2026-08-25',
            totalAmount: '10000.00',
            paidAmount: '0.00',
            paidLateFee: '0.00',
            waivedLateFee: '0.00'
          }
        ]
      };
    }
  } as unknown as PoolClient;
  const loanIds = [
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222'
  ];

  const withinGrace = await outstandingLateFeesByLoan(
    client, 'tenant-a', loanIds, '2026-08-31'
  );
  assert.equal(withinGrace.get(loanIds[0]!), 0);
  assert.equal(withinGrace.get(loanIds[1]!), 0);

  const afterGrace = await outstandingLateFeesByLoan(
    client, 'tenant-a', loanIds, '2026-09-01'
  );
  assert.equal(afterGrace.get(loanIds[0]!), 1050);
  assert.equal(afterGrace.get(loanIds[1]!), 0);
  assert.equal(queryCalls.length, 2, 'una sola consulta por página');
});

/*
 * El devengo diario.
 *
 * Es la cifra que explica por qué una mora condonada por completo reaparece al
 * día siguiente. Se comprueba contra el propio motor —lo de mañana menos lo de
 * hoy— para que no pueda desviarse de lo que se cobra.
 */
test('en modo diario la mora crece un día cada día', () => {
  const entrada = {
    terms: {
      percent: 36, fixedPenalty: 0, mode: 'DAILY' as const,
      graceDays: 0, dayCount: 'ACTUAL_365' as const
    },
    // El caso real: cuota de RD$ 1,531.32 al 36 % anual.
    overdueBalanceMinor: 153_132n,
    daysOverdue: 4,
    isOldestOverdue: false
  };
  assert.equal(dailyLateFeeAccrualMinor(entrada), 151n);

  const hoy = lateFeeBreakdown(entrada).accruedMinor;
  const manana = lateFeeBreakdown({ ...entrada, daysOverdue: 5 }).accruedMinor;
  assert.equal(manana - hoy, 151n, 'no puede desviarse del motor que cobra');
});

test('la penalidad de porcentaje único no crece cada día', () => {
  // En FLAT se cobra una vez: anunciar un crecimiento diario sería falso.
  assert.equal(dailyLateFeeAccrualMinor({
    terms: { percent: 5, fixedPenalty: 0, mode: 'FLAT' },
    overdueBalanceMinor: 100_000n,
    daysOverdue: 10,
    isOldestOverdue: false
  }), 0n);
});

test('durante la gracia no crece, y el día que se agota empieza', () => {
  const base = {
    terms: {
      percent: 36, fixedPenalty: 0, mode: 'DAILY' as const,
      graceDays: 5, dayCount: 'ACTUAL_365' as const
    },
    overdueBalanceMinor: 153_132n,
    isOldestOverdue: false
  };
  // Tres días de atraso con cinco de gracia: mañana sigue sin devengar.
  assert.equal(dailyLateFeeAccrualMinor({ ...base, daysOverdue: 3 }), 0n);
  // El quinto día es el último perdonado: mañana ya corre el primero.
  assert.equal(dailyLateFeeAccrualMinor({ ...base, daysOverdue: 5 }), 151n);
});

test('una cuota saldada no devenga nada mañana', () => {
  assert.equal(dailyLateFeeAccrualMinor({
    terms: {
      percent: 36, fixedPenalty: 0, mode: 'DAILY',
      graceDays: 0, dayCount: 'ACTUAL_365'
    },
    overdueBalanceMinor: 0n,
    daysOverdue: 30,
    isOldestOverdue: false
  }), 0n);
});

/*
 * Condonar no detiene el reloj.
 *
 * Es la conducta que sorprendió en producción: se perdonó toda la mora de un
 * día y al siguiente había más. Queda fijada aquí para que cambiarla sea una
 * decisión y no un efecto colateral: si algún día se quiere que condonar
 * congele la mora, esta prueba lo dirá.
 */
test('perdonar toda la mora de hoy no impide la de mañana', () => {
  const terms = {
    percent: 36, fixedPenalty: 0, mode: 'DAILY' as const,
    graceDays: 0, dayCount: 'ACTUAL_365' as const
  };
  const alTercerDia = lateFeeBreakdown({
    terms, overdueBalanceMinor: 153_132n, daysOverdue: 3, isOldestOverdue: false
  });
  assert.equal(alTercerDia.accruedMinor, 453n);

  // Se condona esa cifra entera y pasa un día más.
  const alCuartoDia = lateFeeBreakdown({
    terms,
    overdueBalanceMinor: 153_132n,
    daysOverdue: 4,
    isOldestOverdue: false,
    waivedMinor: 453n
  });
  assert.equal(alCuartoDia.accruedMinor, 604n);
  assert.equal(
    alCuartoDia.outstandingMinor, 151n,
    'queda justo el día nuevo: ni se recobra lo perdonado ni se pierde el día'
  );
});

/*
 * Una cuota anotada no puede viajar tal cual en una respuesta.
 *
 * Los centavos de mora son `bigint` y `JSON.stringify` lanza al encontrarlos:
 * el préstamo entero devuelve 500 al abrirlo. Pasó de verdad al añadir el
 * devengo diario a la anotación, porque el punto que la serializaba quitaba a
 * mano el campo que ya conocía y no el nuevo.
 */
test('la cuota anotada se convierte a pesos antes de salir por la API', () => {
  const anotadas = annotateLateFees(
    [{
      id: 'cuota-1',
      installmentNumber: 1,
      dueDate: '2026-08-31',
      totalAmount: '1531.32',
      paidAmount: '0.00'
    }],
    {
      terms: {
        percent: 36, fixedPenalty: 0, mode: 'DAILY',
        graceDays: 0, dayCount: 'ACTUAL_365'
      },
      operationalDate: '2026-09-04',
      settled: new Map()
    }
  );

  // Tal cual sale de la anotación, serializar revienta.
  assert.throws(
    () => JSON.stringify(anotadas), /BigInt/,
    'si esto deja de lanzar, la anotación ya no lleva centavos exactos'
  );

  const publicas = anotadas.map(withPublicLateFee);
  const json = JSON.parse(JSON.stringify(publicas));
  assert.equal(json[0].lateFeeOutstanding, 6.04);
  assert.equal(json[0].lateFeeDaily, 1.51);
  // Ningún campo interno se escapa, ni los de hoy ni los que se añadan.
  for (const clave of Object.keys(json[0])) {
    assert.doesNotMatch(clave, /Minor$/, `${clave} no debe salir por la API`);
  }
});

/*
 * Y el detalle del préstamo tiene que usar esa conversión, no una copia.
 * Quitar los campos a mano es justo lo que falló.
 */
test('el detalle del préstamo no desestructura la mora a mano', () => {
  const detalle = readFileSync(
    new URL('../src/modules/loans/loans.service.ts', import.meta.url), 'utf8'
  );
  assert.match(detalle, /withPublicLateFee/);
  assert.doesNotMatch(
    detalle, /\{\s*lateFeeDueMinor,\s*\.\.\./,
    'usa withPublicLateFee en vez de quitar los campos uno a uno'
  );
});

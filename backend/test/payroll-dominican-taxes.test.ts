import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyProgressiveScale,
  calculatePayrollItem,
  type PayrollConcept
} from '../src/modules/payroll/payroll-calculation.js';
import { DOMINICAN_PAYROLL_PRESET } from '../src/modules/payroll/payroll-presets.js';
import { minorToMoneyText, moneyToMinor } from '../src/shared/money.js';

/**
 * La nómina dominicana, calculada a mano y comprobada aquí.
 *
 * Las cifras esperadas no salen del propio motor: están calculadas aparte con
 * la escala de la DGII y los porcentajes de la TSS, y escritas para que un
 * cambio en el motor que las mueva se note. Si la ley cambia, estas cifras
 * dejan de valer y hay que rehacerlas — que es exactamente lo que debe pasar.
 */

/** Los conceptos de la plantilla, con la forma que devuelve el repositorio. */
const CONCEPTOS: PayrollConcept[] = DOMINICAN_PAYROLL_PRESET.map((concepto, indice) => ({
  id: `concepto-${indice}`,
  code: concepto.code,
  label: concepto.name,
  kind: concepto.kind,
  calculation: concepto.calculation,
  value: String(concepto.value),
  capAmount: concepto.capAmount || null,
  baseCapAmount: concepto.baseCapAmount || null,
  baseExcludeCodes: concepto.baseExcludeCodes,
  brackets: concepto.brackets,
  bracketPeriod: concepto.bracketPeriod,
  sortOrder: concepto.sortOrder
}));

function liquidar(salario: string, periodsPerYear = 12) {
  const item = calculatePayrollItem({
    baseSalary: salario, concepts: CONCEPTOS, periodsPerYear
  });
  const importe = (codigo: string) => {
    const linea = item.lines.find((línea) => línea.code === codigo);
    return minorToMoneyText(linea ? linea.amountMinor : 0n);
  };
  return {
    afp: importe('AFP'),
    sfs: importe('SFS'),
    isr: importe('ISR'),
    neto: minorToMoneyText(item.netMinor),
    bruto: minorToMoneyText(item.grossMinor)
  };
}

test('salario exento de ISR: solo cotiza seguridad social', () => {
  // 30 000 − 861 (AFP 2,87 %) − 912 (SFS 3,04 %) = 28 227 al mes.
  // Anualizado: 338 724, por debajo del mínimo exento de 416 220.
  assert.deepEqual(liquidar('30000.00'), {
    bruto: '30000.00', afp: '861.00', sfs: '912.00',
    isr: '0.00', neto: '28227.00'
  });
});

test('primer tramo gravado: 15 % sobre el excedente', () => {
  /*
   * 50 000 − 1 435 − 1 520 = 47 045 al mes; 564 540 al año.
   * Cae en el tramo que empieza en 416 220: 15 % de (564 540 − 416 220)
   * = 15 % de 148 320 = 22 248 al año = 1 854 al mes.
   */
  assert.deepEqual(liquidar('50000.00'), {
    bruto: '50000.00', afp: '1435.00', sfs: '1520.00',
    isr: '1854.00', neto: '45191.00'
  });
});

test('tramo superior: importe fijo más 25 % del excedente', () => {
  /*
   * 100 000 − 2 870 − 3 040 = 94 090 al mes; 1 129 080 al año.
   * Tramo desde 867 123: 79 776 + 25 % de (1 129 080 − 867 123)
   * = 79 776 + 65 489,25 = 145 265,25 al año = 12 105,44 al mes.
   */
  assert.deepEqual(liquidar('100000.00'), {
    bruto: '100000.00', afp: '2870.00', sfs: '3040.00',
    isr: '12105.44', neto: '81984.56'
  });
});

test('el tope de salud corta antes que el de pensiones', () => {
  /*
   * Con 250 000: pensiones no topa (tope 434 400) y salud sí (tope 217 200).
   * AFP = 2,87 % de 250 000 = 7 175,00
   * SFS = 3,04 % de 217 200 = 6 602,88
   */
  const resultado = liquidar('250000.00');
  assert.equal(resultado.afp, '7175.00');
  assert.equal(resultado.sfs, '6602.88', 'salud debe topar en 217 200');
  assert.equal(resultado.isr, '47638.47');
});

test('por encima de los dos topes, ambas cotizaciones se congelan', () => {
  // AFP = 2,87 % de 434 400 = 12 467,28. SFS = 3,04 % de 217 200 = 6 602,88.
  const quinientos = liquidar('500000.00');
  const millon = liquidar('1000000.00');
  assert.equal(quinientos.afp, '12467.28');
  assert.equal(quinientos.sfs, '6602.88');
  assert.equal(millon.afp, quinientos.afp, 'el tope no depende del salario');
  assert.equal(millon.sfs, quinientos.sfs);
});

test('la nómina quincenal retiene lo mismo que la mensual', () => {
  /*
   * Es la garantía contra un fallo que sí existió: el tope de cotización se
   * comparaba contra el bruto del período sin llevarlo a ese período. En una
   * quincena, la mitad de un sueldo alto no llegaba al tope mensual y no
   * topaba nunca: quien gana por encima del techo cotizaba el doble.
   */
  const mensual = liquidar('500000.00', 12);
  const quincenal = liquidar('250000.00', 24);
  const alMes = (importe: string) => minorToMoneyText(moneyToMinor(importe) * 2n);
  assert.equal(alMes(quincenal.afp), mensual.afp);
  assert.equal(alMes(quincenal.sfs), mensual.sfs);
  assert.equal(alMes(quincenal.isr), mensual.isr);
});

test('la escala no depende del orden en que se guarden los tramos', () => {
  const enOrden = [
    { from: '0.00', rate: '0', fixed: '0.00' },
    { from: '416220.00', rate: '15', fixed: '0.00' },
    { from: '624329.00', rate: '20', fixed: '31216.00' },
    { from: '867123.00', rate: '25', fixed: '79776.00' }
  ];
  const desordenados = [enOrden[2]!, enOrden[0]!, enOrden[3]!, enOrden[1]!];
  for (const base of ['300000.00', '500000.00', '700000.00', '2000000.00']) {
    assert.equal(
      applyProgressiveScale(moneyToMinor(base), enOrden),
      applyProgressiveScale(moneyToMinor(base), desordenados),
      `la base ${base} da distinto según el orden de los tramos`
    );
  }
});

test('los límites de cada tramo se tratan igual por arriba y por abajo', () => {
  const escala = [
    { from: '0.00', rate: '0', fixed: '0.00' },
    { from: '416220.00', rate: '15', fixed: '0.00' }
  ];
  // Justo en el límite todavía está exento: la ley grava el excedente.
  assert.equal(applyProgressiveScale(moneyToMinor('416220.00'), escala), 0n);
  // Un centavo por encima paga el 15 % de ese centavo, redondeado.
  assert.equal(applyProgressiveScale(moneyToMinor('416220.01'), escala), 0n);
  // Cien pesos por encima: 15 % de 100 = 15,00.
  assert.equal(
    minorToMoneyText(applyProgressiveScale(moneyToMinor('416320.00'), escala)),
    '15.00'
  );
});

test('la plantilla dominicana calcula el ISR sobre el bruto menos la TSS', () => {
  const isr = DOMINICAN_PAYROLL_PRESET.find((concepto) => concepto.code === 'ISR');
  assert.ok(isr, 'la plantilla debe traer el ISR');
  assert.deepEqual(
    isr.baseExcludeCodes, ['AFP', 'SFS'],
    'gravar el bruto sin restar la seguridad social cobra de más a todos'
  );
  assert.equal(isr.calculation, 'PROGRESSIVE_SCALE');
  assert.equal(isr.bracketPeriod, 'ANNUAL');
});

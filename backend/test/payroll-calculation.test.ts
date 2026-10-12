import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculatePayrollItem,
  itemAmountsText,
  ordinarySalaryMinor,
  periodsPerYear,
  salaryForPeriodMinor,
  type PayrollConcept
} from '../src/modules/payroll/payroll-calculation.js';
import { minorToMoneyText } from '../src/shared/money.js';

/**
 * El cálculo de nómina, en centavos.
 *
 * Ninguna de estas pruebas fija una tasa dominicana: fijan los **mecanismos**
 * con los que una empresa expresa las suyas. Si mañana cambia la ley, estas
 * pruebas siguen valiendo.
 */

function concept(overrides: Partial<PayrollConcept> = {}): PayrollConcept {
  return {
    id: 'c1',
    code: 'BONO',
    label: 'Bono',
    kind: 'EARNING',
    calculation: 'FIXED',
    value: '1000.00',
    capAmount: null,
    sortOrder: 10,
    ...overrides
  };
}

test('sin conceptos, el neto es el salario ordinario', () => {
  const result = calculatePayrollItem({ baseSalary: '45000.00', concepts: [] });
  assert.equal(minorToMoneyText(result.grossMinor), '45000.00');
  assert.equal(minorToMoneyText(result.deductionsMinor), '0.00');
  assert.equal(minorToMoneyText(result.netMinor), '45000.00');
  assert.equal(result.lines.length, 1);
  assert.equal(result.lines[0]!.code, 'BASE_SALARY');
});

test('una quincena paga la mitad del salario mensual y calcula retenciones sobre esa mitad', () => {
  const periodSalary = salaryForPeriodMinor('100000.00', 'MONTHLY', 'BIWEEKLY');
  assert.equal(minorToMoneyText(periodSalary), '50000.00');
  const result = calculatePayrollItem({
    baseSalary: minorToMoneyText(periodSalary),
    periodsPerYear: periodsPerYear('BIWEEKLY'),
    concepts: [concept({
      kind: 'DEDUCTION', calculation: 'PERCENT_OF_BASE',
      code: 'RET', label: 'Retención', value: '3.04'
    })]
  });
  assert.equal(minorToMoneyText(result.grossMinor), '50000.00');
  assert.equal(minorToMoneyText(result.deductionsMinor), '1520.00');
  assert.equal(minorToMoneyText(result.netMinor), '48480.00');
});

test('convierte entre frecuencias sin perder centavos y después prorratea días', () => {
  assert.equal(minorToMoneyText(salaryForPeriodMinor('50000.00', 'BIWEEKLY', 'MONTHLY')), '100000.00');
  assert.equal(minorToMoneyText(salaryForPeriodMinor('100000.00', 'MONTHLY', 'FORTNIGHTLY')), '46153.85');
  assert.equal(minorToMoneyText(salaryForPeriodMinor('100000.00', 'MONTHLY', 'WEEKLY')), '23076.92');
  assert.equal(minorToMoneyText(salaryForPeriodMinor('100000.01', 'BIWEEKLY', 'BIWEEKLY')), '100000.01');
  const halfWorked = calculatePayrollItem({
    baseSalary: minorToMoneyText(salaryForPeriodMinor('100000.00', 'MONTHLY', 'BIWEEKLY')),
    workedDays: { worked: '7.5', total: '15' },
    concepts: []
  });
  assert.equal(minorToMoneyText(halfWorked.grossMinor), '25000.00');
});

test('un porcentaje que en punto flotante se iría de centavo sale exacto', () => {
  /*
   * 45 000,00 × 2,87 % = 1 291,50 exacto. En `double`, 45000 * 0.0287 da
   * 1291.4999999999998 y `Math.round` sobre eso puede bajar un centavo.
   * Repetido en ochenta empleados, la nómina no cuadra con la transferencia.
   */
  const result = calculatePayrollItem({
    baseSalary: '45000.00',
    concepts: [concept({
      kind: 'DEDUCTION', calculation: 'PERCENT_OF_BASE',
      code: 'RET', label: 'Retención', value: '2.87'
    })]
  });
  const line = result.lines.find((item) => item.code === 'RET');
  assert.equal(minorToMoneyText(line!.amountMinor), '1291.50');
  assert.equal(minorToMoneyText(result.netMinor), '43708.50');
});

test('el porcentaje sobre el bruto se calcula con el bruto ya cerrado', () => {
  /*
   * Si se calculara sobre la marcha, el resultado dependería del orden en que
   * la empresa creó sus conceptos: el mismo sueldo daría dos netos distintos
   * en dos empresas con las mismas reglas.
   */
  const result = calculatePayrollItem({
    baseSalary: '40000.00',
    concepts: [
      concept({ id: 'b', code: 'BONO', value: '10000.00', sortOrder: 5 }),
      concept({
        id: 'd', kind: 'DEDUCTION', calculation: 'PERCENT_OF_GROSS',
        code: 'FONDO', label: 'Fondo', value: '10', sortOrder: 1
      })
    ]
  });
  // Bruto 50 000; el 10 % son 5 000, no 4 000 (que sería sobre la base).
  assert.equal(minorToMoneyText(result.grossMinor), '50000.00');
  const line = result.lines.find((item) => item.code === 'FONDO');
  assert.equal(minorToMoneyText(line!.amountMinor), '5000.00');
});

test('cada deducción configurable usa solo los ingresos seleccionados y conserva su base', () => {
  const result = calculatePayrollItem({
    baseSalary: '40000.00',
    concepts: [
      concept({
        id: 'taxable-bonus', code: 'BONO_GRAVABLE', label: 'Bono gravable',
        value: '0.00'
      }),
      concept({
        id: 'income-tax', code: 'RETENCION', label: 'Retención',
        kind: 'DEDUCTION', calculation: 'PERCENT_OF_BASE', value: '10',
        baseIncludeEarningCodes: ['BASE_SALARY', 'BONO_GRAVABLE'], sortOrder: 20
      }),
      concept({
        id: 'salary-only', code: 'DESCUENTO_SALARIO', label: 'Descuento salarial',
        kind: 'DEDUCTION', calculation: 'PERCENT_OF_BASE', value: '5',
        baseIncludeEarningCodes: ['BASE_SALARY'], sortOrder: 30
      })
    ],
    manualLines: [
      { conceptId: 'taxable-bonus', code: 'BONO_GRAVABLE', label: 'Bono gravable', kind: 'EARNING', amount: '10000.00' },
      { code: 'BONO_EXENTO', label: 'Bono excluido', kind: 'EARNING', amount: '2000.00' }
    ]
  });

  const tax = result.lines.find((line) => line.code === 'RETENCION')!;
  const salaryOnly = result.lines.find((line) => line.code === 'DESCUENTO_SALARIO')!;
  assert.equal(minorToMoneyText(result.grossMinor), '52000.00');
  assert.equal(minorToMoneyText(tax.amountMinor), '5000.00');
  assert.equal(tax.basisSnapshot?.mode, 'CUSTOM_EARNING_CODES');
  assert.deepEqual(tax.basisSnapshot?.includedEarningCodes, ['BASE_SALARY', 'BONO_GRAVABLE']);
  assert.equal(tax.basisSnapshot?.baseAfterCap, '50000.00');
  assert.equal(minorToMoneyText(salaryOnly.amountMinor), '2000.00');
  assert.equal(salaryOnly.basisSnapshot?.baseAfterCap, '40000.00');
  assert.equal(result.netMinor, result.grossMinor - result.deductionsMinor);
});

test('una base null conserva la regla histórica y no incorpora bonos automáticamente', () => {
  const result = calculatePayrollItem({
    baseSalary: '40000.00',
    concepts: [concept({
      id: 'legacy-retention', code: 'RETENCION_LEGACY', label: 'Retención anterior',
      kind: 'DEDUCTION', calculation: 'PERCENT_OF_BASE', value: '10',
      baseIncludeEarningCodes: null
    })],
    manualLines: [
      { code: 'BONO', label: 'Bono manual', kind: 'EARNING', amount: '10000.00' }
    ]
  });
  const deduction = result.lines.find((line) => line.code === 'RETENCION_LEGACY')!;
  assert.equal(minorToMoneyText(deduction.amountMinor), '4000.00');
  assert.equal(deduction.basisSnapshot?.mode, 'LEGACY');
  assert.equal(deduction.basisSnapshot?.baseAfterCap, '40000.00');
});

test('el tope del concepto corta el importe', () => {
  // Muchas cotizaciones dejan de aplicarse pasado cierto salario.
  const result = calculatePayrollItem({
    baseSalary: '200000.00',
    concepts: [concept({
      kind: 'DEDUCTION', calculation: 'PERCENT_OF_BASE',
      code: 'TOPE', label: 'Con tope', value: '5', capAmount: '4000.00'
    })]
  });
  const line = result.lines.find((item) => item.code === 'TOPE');
  // 5 % de 200 000 son 10 000, pero el tope son 4 000.
  assert.equal(minorToMoneyText(line!.amountMinor), '4000.00');
});

test('los días trabajados prorratean el salario ordinario', () => {
  // Quien entra a mitad de mes cobra la parte exacta.
  const half = ordinarySalaryMinor({
    baseSalary: '30000.00',
    workedDays: { worked: '15', total: '30' },
    concepts: []
  });
  assert.equal(minorToMoneyText(half), '15000.00');
  // Un mes completo no se prorratea aunque se declaren más días.
  const full = ordinarySalaryMinor({
    baseSalary: '30000.00',
    workedDays: { worked: '31', total: '30' },
    concepts: []
  });
  assert.equal(minorToMoneyText(full), '30000.00');
});

test('las horas extras usan la tarifa del concepto por hora', () => {
  const result = calculatePayrollItem({
    baseSalary: '30000.00',
    overtimeHours: '7.5',
    concepts: [concept({
      calculation: 'PER_HOUR', code: 'EXTRA', label: 'Horas extras',
      value: '250.00'
    })]
  });
  const line = result.lines.find((item) => item.code === 'EXTRA');
  assert.equal(minorToMoneyText(line!.amountMinor), '1875.00');
  assert.equal(minorToMoneyText(result.grossMinor), '31875.00');
});

test('sin horas declaradas no aparece la línea de extras', () => {
  const result = calculatePayrollItem({
    baseSalary: '30000.00',
    concepts: [concept({ calculation: 'PER_HOUR', code: 'EXTRA', value: '250.00' })]
  });
  assert.equal(result.lines.some((line) => line.code === 'EXTRA'), false);
});

test('un adelanto nunca descuenta más que su saldo', () => {
  /*
   * Sin este tope, una cuota mal configurada dejaría el saldo del empleado en
   * negativo: le habríamos cobrado de más un dinero que ya devolvió.
   */
  const result = calculatePayrollItem({
    baseSalary: '30000.00',
    concepts: [],
    advances: [{
      advanceId: 'a1', label: 'Adelanto de enero',
      amount: '5000.00', outstanding: '1200.00'
    }]
  });
  const line = result.lines.find((item) => item.source === 'ADVANCE');
  assert.equal(minorToMoneyText(line!.amountMinor), '1200.00');
  assert.equal(minorToMoneyText(result.netMinor), '28800.00');
});

test('un adelanto ya saldado no genera línea', () => {
  const result = calculatePayrollItem({
    baseSalary: '30000.00',
    concepts: [],
    advances: [{
      advanceId: 'a1', label: 'Saldado', amount: '500.00', outstanding: '0.00'
    }]
  });
  assert.equal(result.lines.some((line) => line.source === 'ADVANCE'), false);
});

test('el neto nunca es negativo y las deducciones no superan el bruto', () => {
  /*
   * Un neto negativo en una transferencia no significa nada. El exceso queda
   * como deuda del empleado y se resuelve fuera de la nómina.
   */
  const result = calculatePayrollItem({
    baseSalary: '10000.00',
    concepts: [concept({
      kind: 'DEDUCTION', code: 'GRANDE', label: 'Deducción grande',
      value: '25000.00'
    })]
  });
  assert.equal(minorToMoneyText(result.netMinor), '0.00');
  assert.equal(minorToMoneyText(result.deductionsMinor), '10000.00');
});

test('el neto siempre es bruto menos deducciones', () => {
  // Es la misma igualdad que la base impone con un CHECK: si aquí dejara de
  // cumplirse, el guardado fallaría con un error de restricción.
  const result = calculatePayrollItem({
    baseSalary: '52350.75',
    overtimeHours: '3',
    concepts: [
      concept({ id: 'e1', code: 'TRANSPORTE', value: '2500.00' }),
      concept({
        id: 'e2', calculation: 'PER_HOUR', code: 'EXTRA', value: '312.55'
      }),
      concept({
        id: 'd1', kind: 'DEDUCTION', calculation: 'PERCENT_OF_GROSS',
        code: 'RET', label: 'Retención', value: '3.04'
      })
    ],
    manualLines: [
      { code: 'COMISION', label: 'Comisión', kind: 'EARNING', amount: '1234.56' },
      { code: 'PRESTAMO', label: 'Préstamo', kind: 'DEDUCTION', amount: '789.01' }
    ]
  });
  assert.equal(
    result.netMinor,
    result.grossMinor - result.deductionsMinor
  );
  const amounts = itemAmountsText(result);
  assert.match(amounts.gross, /^\d+\.\d{2}$/);
  assert.match(amounts.net, /^\d+\.\d{2}$/);
});

test('el mismo cálculo repetido da exactamente lo mismo', () => {
  // Recalcular una nómina en revisión no puede mover un centavo: si moviera,
  // aprobar y cerrar producirían cifras distintas de las revisadas.
  const input = {
    baseSalary: '37777.77',
    overtimeHours: '2.25',
    concepts: [
      concept({ id: 'x', calculation: 'PERCENT_OF_BASE', code: 'INC', value: '7.77' }),
      concept({
        id: 'y', kind: 'DEDUCTION' as const, calculation: 'PERCENT_OF_GROSS' as const,
        code: 'DED', label: 'Ded', value: '1.11'
      })
    ]
  };
  const first = calculatePayrollItem(input);
  const second = calculatePayrollItem(input);
  assert.equal(first.grossMinor, second.grossMinor);
  assert.equal(first.deductionsMinor, second.deductionsMinor);
  assert.equal(first.netMinor, second.netMinor);
});

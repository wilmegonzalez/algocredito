import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPayslipPdf,
  type PayslipData
} from '../src/modules/payroll/payroll-export.service.js';

/**
 * El volante de pago.
 *
 * Se arma desde la copia guardada en el renglón, no desde la ficha actual del
 * empleado: reimprimir el de febrero en noviembre tiene que dar exactamente
 * lo que se pagó en febrero.
 */

function buildPayslip(overrides: Partial<PayslipData> = {}): PayslipData {
  return {
    organization: {
      name: 'Préstamos del Cibao',
      currency: 'DOP',
      timezone: 'America/Santo_Domingo'
    },
    period: {
      code: 'NOM-2026-02', name: 'Nómina de febrero',
      startsOn: '2026-02-01', endsOn: '2026-02-28',
      payDate: '2026-02-28', status: 'CLOSED'
    },
    employee: {
      employeeCode: 'EMP-2026-AB12', fullName: 'Ana Pérez',
      position: 'Cajera', department: 'Operaciones',
      branchName: 'Santiago', documentNumber: '001-0000000-1'
    },
    baseSalary: 45000,
    workedDays: null,
    overtimeHours: 0,
    lines: [
      { kind: 'EARNING', label: 'Salario ordinario', amount: 45000 },
      { kind: 'DEDUCTION', label: 'Retención', amount: 1291.5 }
    ],
    grossAmount: 45000,
    deductionsAmount: 1291.5,
    netAmount: 43708.5,
    ...overrides
  };
}

/** El PDF es binario; se busca el texto en su flujo sin comprimir. */
function pdfText(buffer: Buffer): string {
  return buffer.toString('latin1');
}

test('el volante lleva empleado, período y neto', () => {
  const pdf = createPayslipPdf(buildPayslip());
  const text = pdfText(pdf);
  assert.ok(pdf.subarray(0, 5).toString() === '%PDF-', 'debe ser un PDF');
  assert.match(text, /Ana P/);
  assert.match(text, /EMP-2026-AB12/);
  assert.match(text, /NOM-2026-02/);
  assert.match(text, /NETO A PAGAR/);
});

test('los importes llevan siempre dos decimales', () => {
  // Un volante que dice «43,708.5» invita a pensar que faltan centavos.
  const text = pdfText(createPayslipPdf(buildPayslip()));
  assert.match(text, /43,708\.50/);
  assert.match(text, /1,291\.50/);
});

test('sin deducciones lo dice, no deja el bloque vacío', () => {
  const text = pdfText(createPayslipPdf(buildPayslip({
    lines: [{ kind: 'EARNING', label: 'Salario ordinario', amount: 30000 }],
    grossAmount: 30000, deductionsAmount: 0, netAmount: 30000
  })));
  assert.match(text, /Sin deducciones en este per/);
});

test('una nómina sin cerrar avisa de que puede cambiar', () => {
  /*
   * Sin el aviso, alguien firma como definitivo un volante que todavía puede
   * moverse y luego no cuadra con la transferencia.
   */
  const open = pdfText(createPayslipPdf(buildPayslip({
    period: { ...buildPayslip().period, status: 'CALCULATED' }
  })));
  assert.match(open, /todav.a no est. cerrada/i);
  const closed = pdfText(createPayslipPdf(buildPayslip()));
  assert.doesNotMatch(closed, /todav.a no est. cerrada/i);
});

test('los días trabajados solo aparecen cuando se prorrateó', () => {
  const full = pdfText(createPayslipPdf(buildPayslip()));
  assert.doesNotMatch(full, /D.as trabajados/);
  const partial = pdfText(createPayslipPdf(buildPayslip({ workedDays: 15 })));
  assert.match(partial, /D.as trabajados/);
});

test('las horas extras solo aparecen si las hubo', () => {
  const none = pdfText(createPayslipPdf(buildPayslip()));
  assert.doesNotMatch(none, /Horas extras/);
  const some = pdfText(createPayslipPdf(buildPayslip({ overtimeHours: 7.5 })));
  assert.match(some, /Horas extras/);
});

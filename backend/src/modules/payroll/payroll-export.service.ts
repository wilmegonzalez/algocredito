import { createModernPdf } from '../../shared/modern-pdf.js';

/**
 * Volante de pago y nómina exportada.
 *
 * El volante se arma **desde la copia guardada en el renglón**, no desde la
 * ficha actual del empleado. Es la diferencia entre reimprimir lo que se
 * pagó y reimprimir lo que se pagaría hoy: si en marzo subió el sueldo, el
 * volante de febrero tiene que seguir diciendo lo de febrero.
 */

export interface PayslipLine {
  kind: 'EARNING' | 'DEDUCTION';
  label: string;
  amount: number;
}

export interface PayslipData {
  organization: { name: string; currency: string; timezone: string };
  period: {
    code: string;
    name: string;
    startsOn: string;
    endsOn: string;
    payDate: string;
    status: string;
  };
  employee: {
    employeeCode: string;
    fullName: string;
    position: string;
    department: string | null;
    branchName: string | null;
    documentNumber: string | null;
  };
  baseSalary: number;
  workedDays: number | null;
  overtimeHours: number;
  lines: PayslipLine[];
  grossAmount: number;
  deductionsAmount: number;
  netAmount: number;
}

/** Importe con dos decimales y separador de miles, en es-DO. */
function money(amount: number, currency: string): string {
  return `${currency} ${amount.toLocaleString('es-DO', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

/** Alinea etiqueta e importe para que la columna de números cuadre. */
function row(label: string, amount: string, width = 46): string {
  const clipped = label.length > width ? `${label.slice(0, width - 1)}…` : label;
  return `${clipped.padEnd(width, ' ')}${amount.padStart(20, ' ')}`;
}

export function createPayslipPdf(data: PayslipData): Buffer {
  const currency = data.organization.currency;
  const earnings = data.lines.filter((line) => line.kind === 'EARNING');
  const deductions = data.lines.filter((line) => line.kind === 'DEDUCTION');
  const lines: string[] = [
    data.organization.name,
    `Volante de pago · ${data.period.name}`,
    `Período ${data.period.startsOn} al ${data.period.endsOn}`,
    `Fecha de pago: ${data.period.payDate}    Referencia: ${data.period.code}`,
    '',
    'EMPLEADO',
    `${data.employee.fullName}  (${data.employee.employeeCode})`,
    `Cargo: ${data.employee.position}`
  ];
  if (data.employee.department) lines.push(`Área: ${data.employee.department}`);
  if (data.employee.branchName) {
    lines.push(`Sucursal: ${data.employee.branchName}`);
  }
  if (data.employee.documentNumber) {
    lines.push(`Documento: ${data.employee.documentNumber}`);
  }
  lines.push('');
  lines.push(row('Salario base contratado', money(data.baseSalary, currency)));
  if (data.workedDays !== null) {
    lines.push(row('Días trabajados', String(data.workedDays)));
  }
  if (data.overtimeHours > 0) {
    lines.push(row('Horas extras', String(data.overtimeHours)));
  }
  lines.push('');
  lines.push('INGRESOS');
  for (const line of earnings) {
    lines.push(row(line.label, money(line.amount, currency)));
  }
  lines.push(row('Total ingresos', money(data.grossAmount, currency)));
  lines.push('');
  lines.push('DEDUCCIONES');
  if (deductions.length) {
    for (const line of deductions) {
      lines.push(row(line.label, money(line.amount, currency)));
    }
  } else {
    lines.push('Sin deducciones en este período.');
  }
  lines.push(row('Total deducciones', money(data.deductionsAmount, currency)));
  lines.push('');
  lines.push(row('NETO A PAGAR', money(data.netAmount, currency)));
  lines.push('');
  /*
   * Un volante de una nómina sin cerrar puede cambiar. Decirlo evita que
   * alguien lo firme como definitivo y luego no cuadre con la transferencia.
   */
  if (data.period.status !== 'CLOSED') {
    lines.push(
      'AVISO: esta nómina todavía no está cerrada. Las cifras pueden cambiar.'
    );
  }
  lines.push(`Zona horaria de la empresa: ${data.organization.timezone}`);
  return createModernPdf(
    `VOLANTE DE PAGO - ${data.employee.fullName.toUpperCase()}`,
    lines,
    data.organization.name
  );
}

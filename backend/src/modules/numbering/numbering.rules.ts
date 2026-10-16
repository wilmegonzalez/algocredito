import { z } from 'zod';
export const moduleSchema = z.enum(['LOANS', 'RECEIPTS', 'EMPLOYEES', 'PAYROLL']);
export type NumberingModule = z.infer<typeof moduleSchema>;
export const resetSchema = z.enum(['NONE', 'YEARLY', 'MONTHLY']);
export type Reset = z.infer<typeof resetSchema>;
export interface Format { template: string; reset: Reset }
export interface SequenceSettings {
  sequence_start?: string | null;
  sequence_period?: string | null;
  sequence_generation?: string | null;
}
export const modules = {
  LOANS: { label: 'Préstamos', table: 'loans', column: 'loan_number', template: 'PRE-{YYYY}-{SEQ:6}', reset: 'YEARLY', maxLength: 32, legacyWidth: 6 },
  RECEIPTS: { label: 'Recibos de pago', table: 'payments', column: 'receipt_number', template: 'REC-{YYYY}-{SEQ:6}', reset: 'YEARLY', maxLength: 32, legacyWidth: 6 },
  EMPLOYEES: { label: 'Empleados', table: 'employees', column: 'employee_code', template: 'EMP-{SEQ:5}', reset: 'NONE', maxLength: 32, legacyWidth: 5 },
  PAYROLL: { label: 'Períodos de nómina', table: 'payroll_periods', column: 'code', template: 'NOM-{YYYY}{MM}-{SEQ:2}', reset: 'MONTHLY', maxLength: 32, legacyWidth: 2 }
} as const;
export const excluded = [
  { label: 'Mora', reason: 'No tiene una numeración consecutiva independiente.' },
  { label: 'Caja y efectivo', reason: 'Secuencias por caja, cajero y tipo de movimiento. Conservan su gestión y controles actuales.' },
  { label: 'Asientos contables', reason: 'Numeración del libro contable; protegida, no es una referencia comercial configurable.' },
  { label: 'Comprobantes fiscales', reason: 'NCF y e-CF regulados. Se administran desde Configuración fiscal.' },
  { label: 'Clientes, contratos, reversos y documentos operativos', reason: 'Referencias aleatorias o identificadores internos; no usan estos consecutivos.' }
];
export function invalid(message: string, status = 422, code = 'NUMBERING_FORMAT_INVALID'): never {
  throw Object.assign(new Error(message), { status, code });
}
const token = /\{YYYY\}|\{YY\}|\{MM\}|\{DD\}|\{SEQ:([1-9]|1[0-8])\}/g;
export function validateFormat(format: Format, maxLength: number): Format {
  const tokens = [...format.template.matchAll(token)];
  if (tokens.filter(t => t[1]).length !== 1) invalid('Incluye exactamente un consecutivo {SEQ:N}, de 1 a 18 dígitos.');
  if (!/^[A-Za-z0-9 ._\/-]*$/.test(format.template.replace(token, ''))) invalid('Usa las variables disponibles y letras, números, espacios, puntos, guiones o barras.');
  if (format.reset !== 'NONE' && !/\{YYYY\}|\{YY\}/.test(format.template)) invalid('El reinicio requiere incluir el año en el formato.');
  if (format.reset === 'MONTHLY' && !format.template.includes('{MM}')) invalid('El reinicio mensual requiere incluir el mes.');
  if (render(format.template, '2026-12-31', 1n).length > maxLength) invalid(`El número no puede superar ${maxLength} caracteres.`);
  return format;
}
export function render(template: string, date: string, seq: bigint): string {
  const values: Record<string, string> = { YYYY: date.slice(0, 4), YY: date.slice(2, 4), MM: date.slice(5, 7), DD: date.slice(8, 10) };
  return template.replace(token, (match, width: string | undefined) => width ? seq.toString().padStart(Number(width), '0') : values[match.slice(1, -1)]!);
}
export function period(reset: Reset, date: string) { return reset === 'NONE' ? 'ALL' : reset === 'YEARLY' ? date.slice(0, 4) : date.slice(0, 7); }
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function sequencePattern(template: string, date: string, legacy = false): string {
  const marker = '\u0001';
  const resolved = template.replace(/\{SEQ:([1-9]|1[0-8])\}/, marker);
  const formatted = render(resolved, date, 1n);
  const width = Number(/\{SEQ:(\d+)\}/.exec(template)![1]);
  return '^' + formatted.split(marker).map(escape).join(`([0-9]{${width},${legacy ? 9 : 18}})`) + '$';
}
export const commandSchema = z.object({
  module: moduleSchema, template: z.string().min(1).max(120), reset: resetSchema,
  revision: z.number().int().min(0),
  nextSequence: z.string().regex(/^[1-9][0-9]{0,17}$/, 'Indica un entero de 1 a 18 dígitos, sin ceros iniciales.').optional(),
  sequenceDate: z.string().date().optional()
}).strict().refine(c => (c.nextSequence === undefined) === (c.sequenceDate === undefined),
  { message: 'La edición del consecutivo requiere la fecha de la consulta.', path: ['sequenceDate'] });

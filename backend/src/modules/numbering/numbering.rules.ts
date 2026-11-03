import { z } from 'zod';
export const moduleSchema = z.enum(['LOANS', 'CONTRACTS', 'RECEIPTS', 'EMPLOYEES', 'PAYROLL', 'CASH_INCOME', 'CASH_EGRESS',
  'ACCOUNT_SAVINGS', 'ACCOUNT_BALANCE', 'ACCOUNT_CURRENT', 'ACCOUNT_TERM', 'ACCOUNT_INTERNAL', 'ACCOUNT_VOUCHER', 'ACCOUNT_STMT', 'MEMBERS']);
export type NumberingModule = z.infer<typeof moduleSchema>;
export const resetSchema = z.enum(['NONE', 'YEARLY', 'MONTHLY']);
export type Reset = z.infer<typeof resetSchema>;
export interface Format { template: string; reset: Reset }
export interface SequenceSettings {
  sequence_start?: string | null;
  sequence_period?: string | null;
  sequence_generation?: string | null;
}
/**
 * Closed registry of configurable references.
 *
 * `table`/`column` name the document that stores the reference (its UNIQUE is
 * the last defense). Cash operations are spread over several financial tables
 * without a shared UNIQUE, so CASH_INCOME/CASH_EGRESS have no source table:
 * their authority is the append-only reservation table, plus the frozen codes
 * of the retired per-cashier counters (`legacyCodes`, schema158).
 */
export interface ModuleSpec {
  label: string;
  table: string | null;
  column: string | null;
  template: string;
  reset: Reset;
  maxLength: number;
  legacyWidth: number;
  legacyCodes?: 'cash_sequence_legacy_codes';
}
export const modules: Record<NumberingModule, ModuleSpec> = {
  MEMBERS: { label: 'Socios', table: 'party_affiliations', column: 'member_reference', template: 'SOC-{SEQ:6}', reset: 'NONE', maxLength: 60, legacyWidth: 6 },
  LOANS: { label: 'Préstamos', table: 'loans', column: 'loan_number', template: 'PRE-{YYYY}-{SEQ:6}', reset: 'YEARLY', maxLength: 32, legacyWidth: 6 },
  CONTRACTS: { label: 'Contratos de préstamo', table: 'loan_contracts', column: 'contract_number', template: 'CON-{YYYY}-{SEQ:6}', reset: 'YEARLY', maxLength: 50, legacyWidth: 6 },
  RECEIPTS: { label: 'Recibos de pago', table: 'payments', column: 'receipt_number', template: 'REC-{YYYY}-{SEQ:6}', reset: 'YEARLY', maxLength: 32, legacyWidth: 6 },
  EMPLOYEES: { label: 'Empleados', table: 'employees', column: 'employee_code', template: 'EMP-{SEQ:5}', reset: 'NONE', maxLength: 32, legacyWidth: 5 },
  PAYROLL: { label: 'Períodos de nómina', table: 'payroll_periods', column: 'code', template: 'NOM-{YYYY}{MM}-{SEQ:2}', reset: 'MONTHLY', maxLength: 32, legacyWidth: 2 },
  CASH_INCOME: { label: 'Ingresos de caja', table: null, column: null, template: 'CJ-{SEQ:6}', reset: 'NONE', maxLength: 32, legacyWidth: 6, legacyCodes: 'cash_sequence_legacy_codes' },
  CASH_EGRESS: { label: 'Egresos de caja', table: null, column: null, template: 'EG-{SEQ:6}', reset: 'NONE', maxLength: 32, legacyWidth: 6, legacyCodes: 'cash_sequence_legacy_codes' },
  // Cuentas de Clientes (160): una secuencia independiente por familia. Todas
  // las familias comparten customer_accounts y su UNIQUE (tenant, número).
  ACCOUNT_SAVINGS: { label: 'Cuentas de ahorro (AHO)', table: 'customer_accounts', column: 'account_number', template: 'AHO-{YYYY}-{SEQ:6}', reset: 'YEARLY', maxLength: 32, legacyWidth: 6 },
  ACCOUNT_BALANCE: { label: 'Cuentas de saldo a favor (SAF)', table: 'customer_accounts', column: 'account_number', template: 'SAF-{YYYY}-{SEQ:6}', reset: 'YEARLY', maxLength: 32, legacyWidth: 6 },
  ACCOUNT_CURRENT: { label: 'Cuentas corrientes (CTE)', table: 'customer_accounts', column: 'account_number', template: 'CTE-{SEQ:8}', reset: 'NONE', maxLength: 32, legacyWidth: 8 },
  ACCOUNT_TERM: { label: 'Depósitos a plazo (DPF)', table: 'customer_accounts', column: 'account_number', template: 'DPF-{YYYY}-{SEQ:6}', reset: 'YEARLY', maxLength: 32, legacyWidth: 6 },
  ACCOUNT_INTERNAL: { label: 'Cuentas internas (INT)', table: 'customer_accounts', column: 'account_number', template: 'INT-{SEQ:6}', reset: 'NONE', maxLength: 32, legacyWidth: 6 },
  // 163: comprobantes de operaciones de cuentas (depósitos), serie propia.
  ACCOUNT_VOUCHER: { label: 'Comprobantes de cuentas (MOV)', table: 'customer_account_vouchers', column: 'voucher_number', template: 'MOV-{YYYY}-{SEQ:6}', reset: 'YEARLY', maxLength: 32, legacyWidth: 6 },
  // 168: estados de cuenta emitidos, serie propia.
  ACCOUNT_STMT: { label: 'Estados de cuenta (EDC)', table: 'customer_account_statements', column: 'statement_number', template: 'EDC-{YYYY}-{SEQ:6}', reset: 'YEARLY', maxLength: 32, legacyWidth: 6 }
};
export const excluded = [
  { label: 'Mora', reason: 'No tiene una numeración consecutiva independiente.' },
  { label: 'Códigos de cajero y de caja física', reason: 'Identifican a la persona y a la ubicación; no son consecutivos. Se administran desde Caja.' },
  { label: 'Asientos contables', reason: 'Numeración del libro contable; protegida, no es una referencia comercial configurable.' },
  { label: 'Comprobantes fiscales', reason: 'NCF y e-CF regulados. Se administran desde Configuración fiscal.' },
  { label: 'Clientes, reversos y documentos operativos', reason: 'Referencias aleatorias o identificadores internos; conservan su funcionamiento actual.' }
];
export function invalid(message: string, status = 422, code = 'NUMBERING_FORMAT_INVALID'): never {
  throw Object.assign(new Error(message), { status, code });
}
const token = /\{YYYY\}|\{YY\}|\{MM\}|\{DD\}|\{SEQ:([1-9]|1[0-8])\}/g;
export function validateFormat(format: Format, maxLength: number, module?: NumberingModule): Format {
  const memberTemplate = module === 'MEMBERS' ? format.template.replaceAll('{BRANCH}', 'S'.repeat(40)) : format.template;
  const tokens = [...memberTemplate.matchAll(token)];
  if (tokens.filter(t => t[1]).length !== 1) invalid('Incluye exactamente un consecutivo {SEQ:N}, de 1 a 18 dígitos.');
  if (!/^[A-Za-z0-9 ._\/-]*$/.test(memberTemplate.replace(token, ''))) invalid('Usa las variables disponibles y letras, números, espacios, puntos, guiones o barras.');
  if (format.reset !== 'NONE' && !/\{YYYY\}|\{YY\}/.test(format.template)) invalid('El reinicio requiere incluir el año en el formato.');
  if (format.reset === 'MONTHLY' && !format.template.includes('{MM}')) invalid('El reinicio mensual requiere incluir el mes.');
  if (render(memberTemplate, '2026-12-31', 1n).length > maxLength) invalid(`El número no puede superar ${maxLength} caracteres.`);
  // CJ also identifies an opening cash session. Keep the existing PostgreSQL
  // session-code contract: do not save a format that will fail during funding.
  if (module === 'CASH_INCOME' && !/^[A-Z0-9][A-Z0-9-]{3,39}$/.test(render(format.template, '2026-12-31', 1n)))
    invalid('Para ingresos de caja, usa mayúsculas, números y guiones; el resultado debe tener al menos 4 caracteres.');
  return format;
}
export function render(template: string, date: string, seq: bigint, branchCode = 'SUC'): string {
  const values: Record<string, string> = { YYYY: date.slice(0, 4), YY: date.slice(2, 4), MM: date.slice(5, 7), DD: date.slice(8, 10) };
  return template.replaceAll('{BRANCH}', branchCode).replace(token, (match, width: string | undefined) => width ? seq.toString().padStart(Number(width), '0') : values[match.slice(1, -1)]!);
}
export function period(reset: Reset, date: string) { return reset === 'NONE' ? 'ALL' : reset === 'YEARLY' ? date.slice(0, 4) : date.slice(0, 7); }
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function sequencePattern(template: string, date: string, legacy = false): string {
  const marker = '\u0001';
  const resolved = template.replace(/\{SEQ:([1-9]|1[0-8])\}/, marker);
  const formatted = render(resolved.replaceAll('{BRANCH}', '\u0002'), date, 1n);
  const width = Number(/\{SEQ:(\d+)\}/.exec(template)![1]);
  return '^' + formatted.split(marker).map(escape).join(`([0-9]{${width},${legacy ? 9 : 18}})`).replaceAll('\u0002', '[A-Z0-9_-]{2,40}') + '$';
}
export const commandSchema = z.object({
  module: moduleSchema, template: z.string().min(1).max(120), reset: resetSchema,
  revision: z.number().refine(Number.isInteger, 'Expected integer, received float').min(0),
  nextSequence: z.string().regex(/^[1-9][0-9]{0,17}$/, 'Indica un entero de 1 a 18 dígitos, sin ceros iniciales.').optional(),
  sequenceDate: z.string().date().optional()
}).strict().refine(c => (c.nextSequence === undefined) === (c.sequenceDate === undefined),
  { message: 'La edición del consecutivo requiere la fecha de la consulta.', path: ['sequenceDate'] });

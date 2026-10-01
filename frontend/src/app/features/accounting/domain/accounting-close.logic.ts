import type { AdoptionLine, IntegrityCheck, Severity } from '../models/accounting-close.models';

/** Cierre y control contable (144): solo presentación; la base decide. */

export const SEVERITY_LABELS: Record<Severity, string> = { OK: 'Correcto', WARNING: 'Atención', ERROR: 'Error' };

export const STRATEGY_LABELS: Record<string, string> = {
  OPENING_BALANCE_DATE: 'Saldos de apertura a una fecha de corte',
  HISTORICAL_REPLAY: 'Reconstrucción desde la historia canónica'
};

export const ADOPTION_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Borrador', APPROVED: 'Aprobada', COMPLETED: 'Completada', CANCELED: 'Anulada'
};

export const ADOPTION_LINE_LABELS: Record<AdoptionLine['kind'], string> = {
  LOAN_POSITION: 'Cartera (subledger)', CASH_CUSTODY: 'Efectivo (subledger de caja)', BANK_STATEMENT: 'Banco (extracto)',
  MANUAL: 'Saldo declarado', EQUITY_OFFSET: 'Patrimonio de apertura'
};

export const SUPPORT_KIND_LABELS: Record<string, string> = {
  RECEIPT: 'Recibo', INVOICE: 'Factura', FISCAL_DOCUMENT: 'Comprobante fiscal', BANK_STATEMENT: 'Estado bancario',
  CONTRACT: 'Contrato', MINUTES: 'Acta', OTHER: 'Otro'
};

export const HEALTH_LABELS: Record<string, string> = {
  CONFIGURATION: 'Configuración', SCHEMA: 'Esquema', LAST_POSTING: 'Último asiento', UNMAPPED_EVENTS: 'Hechos sin cuenta',
  RECONCILIATION: 'Conciliación', CLOSED_PERIOD_VIOLATIONS: 'Períodos cerrados'
};

export function severityTone(status: Severity | string | null | undefined): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status === 'OK') return 'success';
  if (status === 'WARNING') return 'warning';
  if (status === 'ERROR') return 'danger';
  return 'neutral';
}

/** Hallazgos que detienen la estrategia elegida, primero; luego los informativos con casos. */
export function orderedChecks(checks: ReadonlyArray<IntegrityCheck>, strategy: string): Array<IntegrityCheck & { blocking: boolean }> {
  return checks
    .map((check) => ({ ...check, blocking: check.count > 0 && check.blocks.includes(strategy as never) }))
    .filter((check) => check.blocking || check.count > 0)
    .sort((a, b) => Number(b.blocking) - Number(a.blocking) || b.count - a.count);
}

/** Último ejercicio terminado según el mes de inicio (misma numeración que la base). */
export function lastEndedFiscalYear(today: string, startMonth: number): number {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const current = startMonth === 1 ? year : (month >= startMonth ? year + 1 : year);
  return current - 1;
}

/** Suma de un lado de la apertura en centavos exactos, solo para mostrar el cuadre. */
export function sideTotal(lines: ReadonlyArray<Pick<AdoptionLine, 'direction' | 'amount'>>, direction: 'DEBIT' | 'CREDIT'): string {
  const cents = lines.filter((line) => line.direction === direction).reduce((sum, line) => {
    const [whole, fraction = ''] = line.amount.split('.');
    return sum + BigInt(whole!) * 100n + BigInt((fraction + '00').slice(0, 2)) * (whole!.startsWith('-') ? -1n : 1n);
  }, 0n);
  const sign = cents < 0n ? '-' : '';
  const absolute = cents < 0n ? -cents : cents;
  return `${sign}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
}

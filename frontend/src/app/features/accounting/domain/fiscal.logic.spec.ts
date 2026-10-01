import { EXPENSE_TYPES, INCOME_TYPES, VOID_REASONS, fiscalPeriodOf, fiscalPeriodRange, validationSummary } from './fiscal.logic';

describe('Capa fiscal (142): presentación', () => {
  it('convierte fechas a períodos DGII y períodos a rangos', () => {
    expect(fiscalPeriodOf('2026-09-29')).toBe('202609');
    expect(fiscalPeriodOf('')).toBe('');
    expect(fiscalPeriodRange('202602')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(fiscalPeriodRange('202413')).toBeNull();
  });

  it('una validación con errores bloquea; advertencias no', () => {
    expect(validationSummary({ errorCount: 2, warningCount: 0, issues: [] }).tone).toBe('danger');
    expect(validationSummary({ errorCount: 0, warningCount: 1, issues: [] }).tone).toBe('warning');
    expect(validationSummary({ errorCount: 0, warningCount: 0, issues: [] }).tone).toBe('success');
    expect(validationSummary(null).tone).toBe('warning');
  });

  it('catálogos DGII completos', () => {
    expect(INCOME_TYPES.map(([code]) => code)).toEqual(['01', '02', '03', '04', '05', '06']);
    expect(EXPENSE_TYPES.length).toBe(11);
    expect(VOID_REASONS.map(([code]) => code)).toEqual(['01', '02', '03', '04', '05', '06', '07', '08', '09', '10']);
  });
});

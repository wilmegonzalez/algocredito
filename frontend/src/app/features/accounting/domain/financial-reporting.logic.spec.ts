import { DRILLABLE, FINANCIAL_STATEMENTS, drillLineId, isNegative, sourceRoute, validationTone } from './financial-reporting.logic';

describe('Estados financieros (143): presentación', () => {
  it('ofrece los ocho reportes y el drill-down solo donde hay líneas mapeadas', () => {
    expect(FINANCIAL_STATEMENTS.map((item) => item.code)).toEqual([
      'BALANCE_SHEET', 'INCOME_STATEMENT', 'EQUITY_CHANGES', 'CASH_FLOW', 'TRIAL_BALANCE', 'JOURNAL', 'GENERAL_LEDGER', 'PORTFOLIO_SUBLEDGER'
    ]);
    expect(DRILLABLE.has('BALANCE_SHEET')).toBeTrue();
    expect(DRILLABLE.has('JOURNAL')).toBeFalse();
  });

  it('una línea sin mapear se abre por su sección', () => {
    expect(drillLineId({ kind: 'LINE', lineId: 'abc', section: 'ASSET' })).toBe('abc');
    expect(drillLineId({ kind: 'UNMAPPED', lineId: null, section: 'EXPENSE' })).toBe('UNMAPPED-EXPENSE');
    expect(drillLineId({ kind: 'TOTAL', lineId: null, section: 'ASSET' })).toBeNull();
  });

  it('tono de validación, negativos y ruta de la operación original', () => {
    expect(validationTone([])).toBe('success');
    expect(validationTone([{ code: 'X', severity: 'WARNING', message: '' }])).toBe('warning');
    expect(validationTone([{ code: 'X', severity: 'ERROR', message: '' }])).toBe('danger');
    expect(isNegative('-500.00')).toBeTrue();
    expect(isNegative('500.00')).toBeFalse();
    expect(sourceRoute({ kind: 'PAYMENT', loanId: 'l1' })).toEqual(['/loans', 'l1']);
    expect(sourceRoute({ kind: 'MANUAL_ENTRY' })).toBeNull();
  });
});

import { lastEndedFiscalYear, orderedChecks, severityTone, sideTotal } from './accounting-close.logic';

describe('Cierre y control contable (144): lógica de presentación', () => {
  it('el último ejercicio terminado sigue la numeración de la base', () => {
    expect(lastEndedFiscalYear('2026-09-30', 1)).toBe(2025);
    // Julio–junio: el 30/09/2026 está en el ejercicio 2027; el último terminado es 2026.
    expect(lastEndedFiscalYear('2026-09-30', 7)).toBe(2026);
    expect(lastEndedFiscalYear('2026-03-15', 7)).toBe(2025);
  });

  it('los hallazgos que bloquean la estrategia van primero y los vacíos no se muestran', () => {
    const checks = [
      { code: 'UNPOSTED_EVENTS', count: 4, blocks: [], description: '' },
      { code: 'EVENT_COVERAGE', count: 2, blocks: ['HISTORICAL_REPLAY' as const], description: '' },
      { code: 'OVERPAID_PRINCIPAL', count: 0, blocks: ['OPENING_BALANCE_DATE' as const], description: '' }
    ];
    expect(orderedChecks(checks, 'HISTORICAL_REPLAY').map((check) => [check.code, check.blocking]))
      .toEqual([['EVENT_COVERAGE', true], ['UNPOSTED_EVENTS', false]]);
    // Lo que no bloquea la estrategia se sigue mostrando, como información.
    expect(orderedChecks(checks, 'OPENING_BALANCE_DATE').map((check) => [check.code, check.blocking]))
      .toEqual([['UNPOSTED_EVENTS', false], ['EVENT_COVERAGE', false]]);
  });

  it('el cuadre de la apertura se suma en centavos exactos', () => {
    const lines = [
      { direction: 'DEBIT' as const, amount: '0.10' }, { direction: 'DEBIT' as const, amount: '0.20' },
      { direction: 'CREDIT' as const, amount: '0.30' }
    ];
    expect(sideTotal(lines, 'DEBIT')).toBe('0.30');
    expect(sideTotal(lines, 'CREDIT')).toBe('0.30');
    expect(sideTotal([], 'DEBIT')).toBe('0.00');
  });

  it('cada severidad tiene su tono', () => {
    expect(['OK', 'WARNING', 'ERROR', null].map(severityTone)).toEqual(['success', 'warning', 'danger', 'neutral']);
  });
});

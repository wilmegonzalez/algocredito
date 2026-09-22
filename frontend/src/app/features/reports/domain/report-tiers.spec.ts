import {
  BASIC_REPORT_CODES,
  REPORT_TIER_FILTERS,
  filterByTier,
  readReportTierFilter,
  reportTier,
  reportTierHint,
  reportTierLabel,
  tierCounts
} from './report-tiers';

/*
 * La división entre básicos y avanzados decidirá más adelante qué entra en
 * cada plan. Un reporte mal clasificado se traduce en una empresa que paga
 * por algo que debía tener, o que no puede operar con lo que contrató.
 */

describe('niveles del catálogo de reportes', () => {
  it('lista de préstamos, clientes y cobros del día son básicos', () => {
    for (const code of [
      'LOANS', 'INSTALLMENTS', 'PORTFOLIO', 'OVERDUE_LOANS', 'CLIENTS',
      'COLLECTIONS_PERIOD', 'PAYMENTS_RECEIVED', 'DISBURSEMENTS'
    ]) {
      expect(reportTier(code)).toBe('BASIC');
    }
  });

  it('lo que agrega, proyecta o pertenece a caja y nómina es avanzado', () => {
    for (const code of [
      'AGING_BALANCE', 'COLLECTION_PROJECTION', 'PORTFOLIO_BY_COLLECTOR',
      'GENERAL_BALANCE', 'CASH_MOVEMENTS', 'PAYROLL_COST'
    ]) {
      expect(reportTier(code)).toBe('ADVANCED');
    }
  });

  /*
   * Un reporte nuevo no se clasifica solo. Cae en avanzado, que es el lado
   * conservador: nunca regala en el plan básico algo que no se decidió.
   */
  it('un código desconocido cae en avanzado, no en básico', () => {
    expect(reportTier('REPORTE_QUE_NO_EXISTE_TODAVIA')).toBe('ADVANCED');
    expect(BASIC_REPORT_CODES.has('REPORTE_QUE_NO_EXISTE_TODAVIA')).toBeFalse();
  });

  it('nombra el nivel en español y explica qué significa', () => {
    expect(reportTierLabel('LOANS')).toBe('Básico');
    expect(reportTierLabel('PAYROLL_COST')).toBe('Avanzado');
    expect(reportTierHint('LOANS')).toContain('ya registró');
    expect(reportTierHint('PAYROLL_COST')).toContain('caja y nómina');
  });

  it('filtra por nivel y cuenta cada lado', () => {
    const catalogo = [
      { code: 'LOANS' }, { code: 'CLIENTS' }, { code: 'AGING_BALANCE' }
    ];
    expect(filterByTier(catalogo, 'BASIC').map((r) => r.code))
      .toEqual(['LOANS', 'CLIENTS']);
    expect(filterByTier(catalogo, 'ADVANCED').map((r) => r.code))
      .toEqual(['AGING_BALANCE']);
    // Sin filtro no se esconde ninguno.
    expect(filterByTier(catalogo, '').length).toBe(3);
    expect(tierCounts(catalogo)).toEqual({ basic: 2, advanced: 1 });
  });

  it('un nivel guardado que no existe vuelve a «todos»', () => {
    expect(REPORT_TIER_FILTERS.map((item) => item.value))
      .toEqual(['', 'BASIC', 'ADVANCED']);
    expect(readReportTierFilter('BASIC')).toBe('BASIC');
    expect(readReportTierFilter('PREMIUM')).toBe('');
    expect(readReportTierFilter(null)).toBe('');
  });
});

import type { TeamMember } from '../../security/models/security.models';
import type {
  PortfolioAgingBucket,
  PortfolioAgingHistory,
  PortfolioAgingMetric
} from '../models/portfolio.models';
import {
  createEditablePortfolioBuckets,
  createPortfolioAgingFilters
} from './portfolio-aging.factories';
import {
  activePortfolioCollectors,
  latestPortfolioAgingMigrations,
  latestPortfolioAgingRecovery,
  latestPortfolioAgingSeries,
  portfolioAgingBucketMetrics,
  portfolioAgingCurrencies,
  portfolioAgingCurrencyTotals,
  portfolioAgingLoansQuery
} from './portfolio-aging.mappers';
import {
  normalizePortfolioAgingBuckets,
  normalizeSelectedPortfolioCurrency,
  portfolioCollectionStatusLabel
} from './portfolio-aging.normalizers';
import { isPortfolioSettingsReasonValid } from './portfolio-aging.predicates';

describe('portfolio aging domain', () => {
  it('crea los filtros exactos y sin estado compartido', () => {
    const filters = createPortfolioAgingFilters();
    const second = createPortfolioAgingFilters();

    expect(filters).toEqual({
      bucketCode: '',
      search: '',
      productId: '',
      collectorId: '',
      branchId: '',
      geography: '',
      guaranteeType: '',
      collectionStatus: '',
      dueFrom: '',
      dueTo: '',
      promiseStatus: '',
      minimumBalance: null,
      maximumBalance: null
    });
    expect(filters).not.toBe(second);
  });

  it('mapea la consulta sin omitir filtros ni alterar la paginación', () => {
    const filters = createPortfolioAgingFilters();
    filters.bucketCode = 'DAYS_1_30';
    filters.minimumBalance = 100;

    expect(portfolioAgingLoansQuery(filters, 'DOP', 3)).toEqual({
      ...filters,
      currency: 'DOP',
      page: 3,
      limit: 25
    });
    expect(portfolioAgingLoansQuery(filters, 'USD', 2, 50).limit).toBe(50);
    expect('currency' in filters).toBeFalse();
  });

  it('conserva el orden de monedas y la selección cuando sigue disponible', () => {
    const dop = buildMetric({ currency: 'DOP', bucketCode: 'CURRENT' });
    const usd = buildMetric({ currency: 'USD', bucketCode: 'CURRENT' });

    expect(portfolioAgingCurrencies({ currencies: [dop, usd, dop] }))
      .toEqual(['DOP', 'USD']);
    expect(normalizeSelectedPortfolioCurrency('USD', ['DOP', 'USD']))
      .toBe('USD');
    expect(normalizeSelectedPortfolioCurrency('EUR', ['DOP', 'USD']))
      .toBe('DOP');
    expect(normalizeSelectedPortfolioCurrency('', [])).toBe('');
  });

  it('expone únicamente cobradores activos sin mutar el equipo', () => {
    const active = { id: 'active', isActive: true } as TeamMember;
    const inactive = { id: 'inactive', isActive: false } as TeamMember;
    const team = [active, inactive];

    expect(activePortfolioCollectors(team)).toEqual([active]);
    expect(team).toEqual([active, inactive]);
  });

  it('alinea métricas del backend con rangos y completa ausentes en cero', () => {
    const currentBucket = buildBucket({ code: 'CURRENT', name: 'Al día' });
    const overdueBucket = buildBucket({
      code: 'DAYS_1_30',
      name: '1 a 30 días',
      minDays: 1,
      maxDays: 30,
      sortOrder: 2
    });
    const dopCurrent = buildMetric({
      currency: 'DOP',
      bucketCode: 'CURRENT',
      bucketName: 'Al día',
      principalBalance: 150,
      overdueAmount: 25
    });
    const usdCurrent = buildMetric({
      currency: 'USD',
      bucketCode: 'CURRENT',
      principalBalance: 999
    });

    const metrics = portfolioAgingBucketMetrics({
      buckets: [currentBucket, overdueBucket],
      currencies: [usdCurrent, dopCurrent]
    }, 'DOP');

    expect(metrics[0]).toBe(dopCurrent);
    expect(metrics[1]).toEqual({
      currency: 'DOP',
      bucketCode: 'DAYS_1_30',
      bucketName: '1 a 30 días',
      minDays: 1,
      maxDays: 30,
      sortOrder: 2,
      loanCount: 0,
      clientCount: 0,
      principalBalance: 0,
      overdueAmount: 0,
      overdueInterest: 0,
      lateFeeAmount: 0,
      totalOutstanding: 0,
      averageDaysOverdue: 0,
      activePromises: 0,
      brokenPromises: 0,
      portfolioPercentage: 0
    });
    expect(portfolioAgingBucketMetrics(null, 'DOP')).toEqual([]);
    expect(portfolioAgingBucketMetrics({
      buckets: [currentBucket],
      currencies: [dopCurrent]
    }, '')).toEqual([]);
  });

  it('agrega solo las métricas que ya pertenecen a la moneda seleccionada', () => {
    const totals = portfolioAgingCurrencyTotals([
      buildMetric({
        principalBalance: 100,
        overdueAmount: 20,
        overdueInterest: 3,
        lateFeeAmount: 2,
        activePromises: 1,
        brokenPromises: 4
      }),
      buildMetric({
        bucketCode: 'DAYS_1_30',
        principalBalance: 50,
        overdueAmount: 10,
        overdueInterest: 1,
        lateFeeAmount: 5,
        activePromises: 2,
        brokenPromises: 1
      })
    ]);

    expect(totals).toEqual({
      principalBalance: 150,
      overdueAmount: 30,
      overdueInterest: 4,
      lateFeeAmount: 7,
      activePromises: 3,
      brokenPromises: 5
    });
  });

  it('limita y revierte vistas recientes sin reordenar el historial recibido', () => {
    const history = buildHistory();
    const originalSeries = [...history.series];
    const originalMigrations = [...history.migrations];
    const originalRecovery = [...history.recovery];

    expect(latestPortfolioAgingSeries(history).map((item) => item.date))
      .toEqual(Array.from({ length: 12 }, (_value, index) =>
        `2026-${String(14 - index).padStart(2, '0')}-01`
      ));
    expect(latestPortfolioAgingMigrations(history).map((item) => item.date))
      .toEqual(Array.from({ length: 8 }, (_value, index) =>
        `2026-${String(10 - index).padStart(2, '0')}-15`
      ));
    expect(latestPortfolioAgingRecovery(history).map((item) => item.month))
      .toEqual(Array.from({ length: 8 }, (_value, index) =>
        `2026-${String(10 - index).padStart(2, '0')}`
      ));
    expect(history.series).toEqual(originalSeries);
    expect(history.migrations).toEqual(originalMigrations);
    expect(history.recovery).toEqual(originalRecovery);
  });

  it('clona y normaliza rangos numéricos preservando null y orden visual', () => {
    const buckets = [
      buildBucket({ minDays: 0, maxDays: 30, sortOrder: 8 }),
      buildBucket({
        code: 'OVER_30',
        name: 'Más de 30',
        minDays: '31' as unknown as number,
        maxDays: undefined as unknown as null,
        sortOrder: 9
      })
    ];
    const editable = createEditablePortfolioBuckets(buckets);
    editable[0].name = 'Editado';

    expect(buckets[0].name).toBe('Al día');
    expect(normalizePortfolioAgingBuckets(editable)).toEqual([
      { ...editable[0], minDays: 0, maxDays: 30, sortOrder: 1 },
      { ...editable[1], minDays: 31, maxDays: null, sortOrder: 2 }
    ]);
    expect(editable[1].minDays).toBe('31' as unknown as number);
  });

  it('valida el motivo y conserva las etiquetas de cobranza', () => {
    expect(isPortfolioSettingsReasonValid(' 12 ')).toBeFalse();
    expect(isPortfolioSettingsReasonValid(' Ajuste ')).toBeTrue();
    expect(portfolioCollectionStatusLabel('PROMISE_BROKEN'))
      .toBe('Promesa incumplida');
    expect(portfolioCollectionStatusLabel('CUSTOM')).toBe('CUSTOM');
  });
});

function buildBucket(
  overrides: Partial<PortfolioAgingBucket> = {}
): PortfolioAgingBucket {
  return {
    code: 'CURRENT',
    name: 'Al día',
    minDays: 0,
    maxDays: 0,
    sortOrder: 1,
    ...overrides
  };
}

function buildMetric(
  overrides: Partial<PortfolioAgingMetric> = {}
): PortfolioAgingMetric {
  return {
    currency: 'DOP',
    bucketCode: 'CURRENT',
    bucketName: 'Al día',
    minDays: 0,
    maxDays: 0,
    sortOrder: 1,
    loanCount: 1,
    clientCount: 1,
    principalBalance: 0,
    overdueAmount: 0,
    overdueInterest: 0,
    lateFeeAmount: 0,
    totalOutstanding: 0,
    averageDaysOverdue: 0,
    activePromises: 0,
    brokenPromises: 0,
    portfolioPercentage: 0,
    ...overrides
  };
}

function buildHistory(): PortfolioAgingHistory {
  return {
    operationalDate: '2026-08-01',
    currency: 'DOP',
    months: 14,
    series: Array.from({ length: 14 }, (_value, index) => ({
      date: `2026-${String(index + 1).padStart(2, '0')}-01`,
      currency: 'DOP',
      bucketCode: 'CURRENT',
      bucketName: 'Al día',
      loanCount: index,
      clientCount: index,
      principalBalance: index,
      overdueAmount: 0,
      totalOutstanding: index
    })),
    migrations: Array.from({ length: 10 }, (_value, index) => ({
      date: `2026-${String(index + 1).padStart(2, '0')}-15`,
      currency: 'DOP',
      fromBucketCode: 'CURRENT',
      fromBucketName: 'Al día',
      toBucketCode: 'DAYS_1_30',
      toBucketName: '1 a 30 días',
      loanCount: index,
      regularizedLoans: 0
    })),
    recovery: Array.from({ length: 10 }, (_value, index) => ({
      month: `2026-${String(index + 1).padStart(2, '0')}`,
      currency: 'DOP',
      recoveredPrincipal: index,
      recoveredInterest: 0,
      recoveredLateFee: 0,
      recoveredCharges: 0
    }))
  };
}

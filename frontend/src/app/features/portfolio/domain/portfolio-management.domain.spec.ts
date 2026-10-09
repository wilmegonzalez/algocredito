import type {
  PortfolioSegment,
  PortfolioTarget
} from '../models/portfolio.models';
import {
  clonePortfolioCriteria,
  createPortfolioCriteria,
  createPortfolioTargetDraft
} from './portfolio-management.factories';
import {
  appendPortfolioSegment,
  portfolioAssignmentPayload,
  portfolioSegmentCreatePayload,
  portfolioTargetCreatePayload,
  portfolioTargetsByType,
  togglePortfolioLoanSelection,
  togglePortfolioPageSelection
} from './portfolio-management.mappers';
import {
  portfolioAssignmentStatusLabel,
  portfolioGuaranteeLabel,
  portfolioGuaranteeSummary,
  portfolioJobStatusLabel,
  portfolioLoanStatusLabel,
  portfolioManagementErrorMessage,
  portfolioRiskLabel
} from './portfolio-management.normalizers';
import {
  isPortfolioAssignmentJobRunning,
  isPortfolioAssignmentReady,
  isPortfolioPageSelected
} from './portfolio-management.predicates';

describe('portfolio management domain', () => {
  it('crea todos los criterios con los filtros y defaults vigentes', () => {
    const criteria = createPortfolioCriteria();
    const second = createPortfolioCriteria();

    expect(criteria).toEqual({
      search: '',
      originalAmountMin: null,
      originalAmountMax: null,
      principalBalanceMin: null,
      principalBalanceMax: null,
      overdueAmountMin: null,
      overdueAmountMax: null,
      agingBucketCodes: [],
      productIds: [],
      guaranteeTypes: [],
      guaranteeMode: 'ANY',
      collateralValueMin: null,
      collateralValueMax: null,
      balanceToCollateralRatioMin: null,
      balanceToCollateralRatioMax: null,
      province: '',
      municipality: '',
      sector: '',
      collectorIds: [],
      loanStatuses: [],
      riskLevels: [],
      currencies: [],
      disbursedFrom: null,
      disbursedTo: null,
      nextDueFrom: null,
      nextDueTo: null,
      promiseStatus: 'ANY',
      contactStatus: 'ANY',
      noManagementDays: 30,
      branchId: null,
      routeId: null,
      campaignId: null
    });
    expect(criteria.agingBucketCodes).not.toBe(second.agingBucketCodes);
    expect(criteria.productIds).not.toBe(second.productIds);
    expect(criteria.collectorIds).not.toBe(second.collectorIds);
  });

  it('clona criterios y crea un destino nuevo sin referencias compartidas', () => {
    const criteria = createPortfolioCriteria();
    criteria.productIds = ['product-1'];
    const cloned = clonePortfolioCriteria(criteria);
    cloned.productIds.push('product-2');

    expect(criteria.productIds).toEqual(['product-1']);
    expect(cloned.productIds).toEqual(['product-1', 'product-2']);

    const firstTarget = createPortfolioTargetDraft();
    const secondTarget = createPortfolioTargetDraft();
    expect(firstTarget).toEqual({
      type: 'TEAM',
      name: '',
      code: '',
      memberIds: []
    });
    expect(firstTarget.memberIds).not.toBe(secondTarget.memberIds);
  });

  it('selecciona préstamos individuales o una página sin mutar el Set recibido', () => {
    const loans = [{ id: 'loan-1' }, { id: 'loan-2' }];
    const original = new Set(['loan-1', 'outside-page']);

    expect(isPortfolioPageSelected(loans, original)).toBeFalse();
    const wholePage = togglePortfolioPageSelection(original, loans);
    expect([...wholePage]).toEqual(['loan-1', 'outside-page', 'loan-2']);
    expect(isPortfolioPageSelected(loans, wholePage)).toBeTrue();
    expect([...original]).toEqual(['loan-1', 'outside-page']);

    const clearedPage = togglePortfolioPageSelection(wholePage, loans);
    expect([...clearedPage]).toEqual(['outside-page']);
    expect([...togglePortfolioLoanSelection(original, 'loan-1')])
      .toEqual(['outside-page']);
    expect([...togglePortfolioLoanSelection(original, 'loan-2')])
      .toEqual(['loan-1', 'outside-page', 'loan-2']);
    expect(isPortfolioPageSelected([], new Set())).toBeFalse();
  });

  it('valida la asignación con responsable, motivo, fecha y destino', () => {
    const base = {
      assignmentType: 'USER' as const,
      assignmentTargetId: '',
      responsibleUserId: 'collector-1',
      startsOn: '2026-08-01',
      assignmentReason: 'Cobertura norte'
    };

    expect(isPortfolioAssignmentReady(base)).toBeTrue();
    expect(isPortfolioAssignmentReady({
      ...base,
      responsibleUserId: ''
    })).toBeFalse();
    expect(isPortfolioAssignmentReady({
      ...base,
      assignmentReason: ' 12 '
    })).toBeFalse();
    expect(isPortfolioAssignmentReady({
      ...base,
      assignmentType: 'TEAM'
    })).toBeFalse();
    expect(isPortfolioAssignmentReady({
      ...base,
      assignmentType: 'TEAM',
      assignmentTargetId: 'team-1'
    })).toBeTrue();
  });

  it('mapea payloads sin alterar filtros ni campos del contrato HTTP', () => {
    const criteria = createPortfolioCriteria();
    const segmentPayload = portfolioSegmentCreatePayload(
      '  Mora temprana  ',
      criteria
    );
    expect(segmentPayload).toEqual({
      name: 'Mora temprana',
      description: '',
      criteria
    });

    const targetPayload = portfolioTargetCreatePayload({
      type: 'ROUTE',
      name: '  Ruta Norte  ',
      code: ' NORTH ',
      memberIds: ['collector-1']
    });
    expect(targetPayload).toEqual({
      targetType: 'ROUTE',
      code: ' NORTH ',
      name: 'Ruta Norte',
      description: '',
      memberIds: ['collector-1']
    });

    expect(portfolioAssignmentPayload({
      selectedSegmentId: '',
      selectedLoanIds: new Set(['loan-2', 'loan-1']),
      criteria,
      assignmentType: 'BRANCH',
      responsibleUserId: 'collector-1',
      assignmentTargetId: 'branch-1',
      startsOn: '2026-08-01',
      endsOn: '',
      assignmentReason: '  Cobertura temporal  '
    }, 'idem-1')).toEqual({
      segmentId: null,
      selectionMode: 'SELECTED',
      criteria,
      loanIds: ['loan-2', 'loan-1'],
      assignmentType: 'BRANCH',
      responsibleUserId: 'collector-1',
      targetId: null,
      branchId: 'branch-1',
      startsOn: '2026-08-01',
      endsOn: null,
      reason: 'Cobertura temporal',
      idempotencyKey: 'idem-1'
    });

    const filtered = portfolioAssignmentPayload({
      selectedSegmentId: 'segment-1',
      selectedLoanIds: new Set(),
      criteria,
      assignmentType: 'TEAM',
      responsibleUserId: 'collector-1',
      assignmentTargetId: 'team-1',
      startsOn: '2026-08-01',
      endsOn: '2026-08-31',
      assignmentReason: 'Asignación estable'
    }, 'idem-2');
    expect(filtered.selectionMode).toBe('FILTER');
    expect(filtered.segmentId).toBe('segment-1');
    expect(filtered.targetId).toBe('team-1');
    expect(filtered.branchId).toBeNull();
  });

  it('ordena segmentos y filtra destinos sin mutar las colecciones', () => {
    const zeta = buildSegment({ id: 'segment-z', name: 'Zeta' });
    const alpha = buildSegment({ id: 'segment-a', name: 'Alpha' });
    const original = [zeta];
    expect(appendPortfolioSegment(original, alpha)).toEqual([alpha, zeta]);
    expect(original).toEqual([zeta]);

    const route = buildTarget({ id: 'route-1', targetType: 'ROUTE' });
    const team = buildTarget({ id: 'team-1', targetType: 'TEAM' });
    expect(portfolioTargetsByType([route, team], 'ROUTE')).toEqual([route]);
  });

  it('distingue únicamente trabajos pendientes o en proceso', () => {
    expect(isPortfolioAssignmentJobRunning('PENDING')).toBeTrue();
    expect(isPortfolioAssignmentJobRunning('PROCESSING')).toBeTrue();
    expect(isPortfolioAssignmentJobRunning('COMPLETED')).toBeFalse();
    expect(isPortfolioAssignmentJobRunning('FAILED')).toBeFalse();
  });

  it('normaliza etiquetas, garantías y errores con los textos vigentes', () => {
    expect(portfolioLoanStatusLabel('DEFAULTED')).toBe('Incumplimiento formal');
    expect(portfolioLoanStatusLabel('CUSTOM')).toBe('CUSTOM');
    expect(portfolioRiskLabel('CRITICAL')).toBe('Riesgo crítico');
    expect(portfolioGuaranteeLabel('PERSONAL_GUARANTOR'))
      .toBe('Garante personal');
    expect(portfolioGuaranteeLabel('REAL_ESTATE')).toBe('REAL ESTATE');
    expect(portfolioGuaranteeSummary({
      guaranteeTypes: [],
      collateralValue: 0,
      currency: 'DOP'
    }, (value, currency) => `${currency} ${value}`)).toBe('Sin garantía');
    expect(portfolioGuaranteeSummary({
      guaranteeTypes: ['PERSONAL_GUARANTOR', 'REAL_ESTATE'],
      collateralValue: 500,
      currency: 'DOP'
    }, (value, currency) => `${currency} ${value}`))
      .toBe('Garante personal, REAL ESTATE · DOP 500');
    expect(portfolioJobStatusLabel('PARTIAL'))
      .toBe('Completada con incidencias');
    expect(portfolioAssignmentStatusLabel('SCHEDULED')).toBe('Programada');
    expect(portfolioManagementErrorMessage({
      error: { message: 'Consulta rechazada.' }
    })).toBe('Consulta rechazada.');
    expect(portfolioManagementErrorMessage({ error: { message: '' } }))
      .toBe('No pudimos consultar la cartera.');
  });
});

function buildSegment(overrides: Partial<PortfolioSegment> = {}): PortfolioSegment {
  return {
    id: 'segment-1',
    name: 'Segmento',
    criteria: createPortfolioCriteria(),
    isActive: true,
    createdAt: '2026-08-01T12:00:00.000Z',
    updatedAt: '2026-08-01T12:00:00.000Z',
    ...overrides
  };
}

function buildTarget(overrides: Partial<PortfolioTarget> = {}): PortfolioTarget {
  return {
    id: 'target-1',
    targetType: 'TEAM',
    name: 'Destino',
    isActive: true,
    members: [],
    ...overrides
  };
}

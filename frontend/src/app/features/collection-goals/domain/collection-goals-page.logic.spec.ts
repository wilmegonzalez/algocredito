import type { CollectionGoal } from '../models/collection-goals.models';
import type { CollectionGoalView } from './collection-goals-page.types';
import {
  apiErrorMessage,
  canActivateGoal,
  canCloseGoal,
  createEmptyDetailFilters,
  createEmptyGoalForm,
  createGoalForm,
  detailFiltersValidation,
  goalFormRequirementMessage,
  goalsFoundLabel,
  invalidGoalScope,
  loansLabel,
  metricLabel,
  progressAriaMaximum,
  progressWidth,
  scopeLabel
} from './collection-goals-page.logic';

describe('collection goals page domain', () => {
  it('crea formularios vacíos con el período mensual operativo', () => {
    const form = createEmptyGoalForm('2026-02-18', 'DOP');

    expect(form).toEqual(jasmine.objectContaining({
      month: '2026-02',
      currency: 'DOP',
      startsOn: '2026-02-01',
      endsOn: '2026-02-28',
      metricType: 'TOTAL_COLLECTED',
      scopeType: 'ORGANIZATION',
      status: 'DRAFT'
    }));
  });

  it('crea formularios editables sin compartir sus arreglos con la meta', () => {
    const goal = buildGoal({
      branchIds: ['branch-1'],
      metricConfig: { agingBucketCodes: ['DAYS_31_60'] }
    });
    const form = createGoalForm(goal);

    form.branchIds.push('branch-2');
    form.agingBucketCodes.push('DAYS_61_90');

    expect(form.month).toBe('2026-07');
    expect(form.status).toBe('DRAFT');
    expect(goal.branchIds).toEqual(['branch-1']);
    expect(goal.metricConfig.agingBucketCodes).toEqual(['DAYS_31_60']);
  });

  it('inicializa y valida filtros de detalle dentro del período de la meta', () => {
    const goal = { startsOn: '2026-07-01', endsOn: '2026-07-31' };
    const filters = createEmptyDetailFilters(goal);

    expect(filters.from).toBe(goal.startsOn);
    expect(filters.to).toBe(goal.endsOn);
    expect(detailFiltersValidation(filters, goal)).toBe('');

    filters.from = '2026-08-01';
    filters.to = '2026-07-01';
    expect(detailFiltersValidation(filters, goal)).toBe(
      'La fecha inicial no puede ser posterior a la fecha final.'
    );

    filters.from = '2026-06-30';
    filters.to = '2026-07-31';
    expect(detailFiltersValidation(filters, goal)).toContain(
      'El rango debe estar entre'
    );
  });

  it('conserva las validaciones de alcance y activación del formulario', () => {
    const form = createEmptyGoalForm('2026-07-15', 'DOP');
    form.name = 'Meta julio';
    form.targetValue = 1000;

    expect(invalidGoalScope(form)).toBeFalse();
    expect(goalFormRequirementMessage(form, '2026-07-15')).toBe('');

    form.scopeType = 'COLLECTOR';
    expect(invalidGoalScope(form)).toBeTrue();
    expect(goalFormRequirementMessage(form, '2026-07-15')).toBe(
      'Completa la información requerida para el alcance seleccionado.'
    );

    form.scopeUserId = 'user-1';
    form.status = 'ACTIVE';
    expect(goalFormRequirementMessage(form, '2026-06-30')).toBe(
      'Esta meta no puede activarse porque su período aún no ha comenzado.'
    );
  });

  it('presenta etiquetas, alcance y progreso sin estado de componente', () => {
    const goal = buildGoal({
      scopeType: 'GEOGRAPHY',
      geography: {
        province: 'Santo Domingo',
        municipality: 'Santo Domingo Este'
      }
    });

    expect(metricLabel('PRINCIPAL_RECOVERED')).toBe('Capital recuperado');
    expect(scopeLabel(goal)).toBe('Santo Domingo · Santo Domingo Este');
    expect(goalsFoundLabel(1)).toBe('1 meta encontrada');
    expect(goalsFoundLabel(2)).toBe('2 metas encontradas');
    expect(progressWidth(125)).toBe(100);
    expect(progressAriaMaximum(125)).toBe(125);
    expect(canActivateGoal(goal, '2026-07-15')).toBeTrue();
    expect(canCloseGoal(goal, '2026-08-01')).toBeTrue();
  });

  it('estrecha respuestas desconocidas y snapshots antes de presentarlos', () => {
    expect(apiErrorMessage(
      { error: { message: 'La meta ya existe.' } },
      'Error general.'
    )).toBe('La meta ya existe.');
    expect(apiErrorMessage(
      { error: { message: 409 } },
      'Error general.'
    )).toBe('Error general.');

    const view: CollectionGoalView = buildGoal({
      scopeSnapshot: { baselineLoanCount: 10 }
    });
    expect(loansLabel(view.scopeSnapshot['baselineLoanCount']))
      .toBe('10 préstamos');
  });
});

function buildGoal(overrides: Partial<CollectionGoal> = {}): CollectionGoal {
  return {
    id: 'goal-1',
    name: 'Capital julio',
    month: '2026-07-01',
    currency: 'DOP',
    metricType: 'PRINCIPAL_RECOVERED',
    targetValue: 100000,
    scopeType: 'ORGANIZATION',
    scopeUserId: null,
    scopeTargetId: null,
    branchIds: [],
    segmentId: null,
    productId: null,
    geography: {},
    metricConfig: {},
    scopeSnapshot: {},
    startsOn: '2026-07-01',
    endsOn: '2026-07-31',
    status: 'ACTIVE',
    observations: '',
    createdByName: 'Owner',
    progress: {
      goalId: 'goal-1',
      operationalDate: '2026-07-15',
      metricType: 'PRINCIPAL_RECOVERED',
      currency: 'DOP',
      targetValue: 100000,
      actualValue: 50000,
      percentage: 50,
      remainingValue: 50000,
      breakdown: [],
      adjustments: {}
    },
    ...overrides
  };
}

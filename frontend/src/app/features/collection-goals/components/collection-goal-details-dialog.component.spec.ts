import { TestBed } from '@angular/core/testing';
import type { DetailFilters } from '../domain/collection-goals-page.types';
import type {
  CollectionGoal,
  CollectionGoalDetailsResponse,
  CollectionGoalOptions
} from '../models/collection-goals.models';
import { CollectionGoalDetailsDialogComponent } from './collection-goal-details-dialog.component';

describe('CollectionGoalDetailsDialogComponent', () => {
  const goal: CollectionGoal = {
    id: '11111111-1111-4111-8111-111111111111',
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
    observations: null,
    createdByName: 'Owner',
    progress: {
      goalId: '11111111-1111-4111-8111-111111111111',
      operationalDate: '2026-07-30',
      metricType: 'PRINCIPAL_RECOVERED',
      currency: 'DOP',
      targetValue: 100000,
      actualValue: 75000,
      percentage: 75,
      remainingValue: 25000,
      breakdown: [],
      adjustments: {}
    }
  };
  const detail: CollectionGoalDetailsResponse = {
    goal: {
      id: goal.id,
      name: goal.name,
      metricType: goal.metricType,
      currency: goal.currency,
      startsOn: goal.startsOn,
      endsOn: goal.endsOn
    },
    items: [],
    summary: {
      includedAmount: '75000',
      metricValue: '75000',
      includedPaymentCount: 2,
      includedLoanCount: 1,
      responsibleCount: 1,
      unassignedPaymentCount: 0,
      reversedAmount: '0'
    },
    pagination: { page: 1, limit: 25, total: 0, totalPages: 1 }
  };
  const options: CollectionGoalOptions = {
    operationalDate: '2026-07-30',
    users: [],
    targets: [],
    branches: [],
    segments: [],
    products: [],
    agingBuckets: [],
    currencies: ['DOP']
  };
  let filters: DetailFilters;

  beforeEach(async () => {
    filters = {
      responsibleUserId: '', search: '', status: '', channel: '',
      paymentType: '', from: '2026-07-01', to: '2026-07-31',
      unassignedOnly: false
    };
    await TestBed.configureTestingModule({
      imports: [CollectionGoalDetailsDialogComponent]
    }).compileComponents();
  });

  it('presenta resumen y período sin cargar datos propios', () => {
    const fixture = createFixture();
    const text = fixture.nativeElement.textContent;

    expect(text).toContain('Capital julio');
    expect(text).toContain('1 de julio de 2026');
    expect(text).toContain('31 de julio de 2026');
    expect(text).toContain('PAGOS INCLUIDOS');
    expect(text).toContain('2');
  });

  it('solo solicita aplicar filtros al enviar el formulario', () => {
    const fixture = createFixture();
    const apply = spyOn(fixture.componentInstance.applyFilters, 'emit');
    const status = fixture.nativeElement.querySelector(
      'select[name="detailStatus"]'
    ) as HTMLSelectElement;

    status.value = 'CONFIRMED';
    status.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(apply).not.toHaveBeenCalled();

    const form = fixture.nativeElement.querySelector('form') as HTMLFormElement;
    form.dispatchEvent(new Event('submit'));
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('cierra con Escape mediante el diálogo accesible compartido', () => {
    const fixture = createFixture();
    const close = spyOn(fixture.componentInstance.closeDialog, 'emit');
    const modal = fixture.nativeElement.querySelector('.detail-modal') as HTMLElement;

    modal.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape', bubbles: true
    }));

    expect(close).toHaveBeenCalledTimes(1);
  });

  function createFixture() {
    const fixture = TestBed.createComponent(CollectionGoalDetailsDialogComponent);
    fixture.componentRef.setInput('goal', goal);
    fixture.componentRef.setInput('detail', detail);
    fixture.componentRef.setInput('options', options);
    fixture.componentRef.setInput('filters', filters);
    fixture.detectChanges();
    return fixture;
  }
});

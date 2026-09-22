import { TestBed } from '@angular/core/testing';
import type { CollectionGoalView } from '../domain/collection-goals-page.types';
import { CollectionGoalCardComponent } from './collection-goal-card.component';

describe('CollectionGoalCardComponent', () => {
  const goal: CollectionGoalView = {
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
    scopeSnapshot: { baselineLoanCount: 2 },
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
      actualValue: 125000,
      percentage: 125,
      remainingValue: 0,
      paymentCount: 2,
      loanCount: 2,
      breakdown: [],
      adjustments: {}
    }
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CollectionGoalCardComponent]
    }).compileComponents();
  });

  it('presenta el progreso real y limita solo el ancho visual', () => {
    const fixture = TestBed.createComponent(CollectionGoalCardComponent);
    fixture.componentRef.setInput('goal', goal);
    fixture.componentRef.setInput('operationalDate', '2026-07-30');
    fixture.detectChanges();

    const progress = fixture.nativeElement.querySelector(
      '[role="progressbar"]'
    ) as HTMLElement;
    const bar = progress.querySelector('i') as HTMLElement;

    expect(fixture.nativeElement.textContent).toContain('125 % alcanzado');
    expect(fixture.nativeElement.textContent).toContain('Meta superada en');
    expect(progress.getAttribute('aria-valuemax')).toBe('125');
    expect(bar.style.width).toBe('100%');
  });

  it('emite apertura accesible con Enter y Space', () => {
    const fixture = TestBed.createComponent(CollectionGoalCardComponent);
    fixture.componentRef.setInput('goal', goal);
    fixture.componentRef.setInput('operationalDate', '2026-07-30');
    fixture.detectChanges();
    const emit = spyOn(fixture.componentInstance.viewDetails, 'emit');
    const card = fixture.nativeElement.querySelector('.goal-card') as HTMLElement;

    expect(card.getAttribute('role')).toBe('button');
    expect(card.getAttribute('tabindex')).toBe('0');
    card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    card.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space' }));

    expect(emit).toHaveBeenCalledTimes(2);
  });

  it('emite acciones sin abrir el detalle por propagación', () => {
    const fixture = TestBed.createComponent(CollectionGoalCardComponent);
    fixture.componentRef.setInput('goal', goal);
    fixture.componentRef.setInput('operationalDate', '2026-07-30');
    fixture.componentRef.setInput('canManage', true);
    fixture.detectChanges();
    const details = spyOn(fixture.componentInstance.viewDetails, 'emit');
    const action = spyOn(fixture.componentInstance.requestAction, 'emit');
    const cancel = ([...fixture.nativeElement.querySelectorAll('button')]
      .find((button: HTMLButtonElement) => button.textContent?.includes('Cancelar meta'))) as
      HTMLButtonElement | undefined;

    cancel?.click();

    expect(action).toHaveBeenCalledOnceWith('CANCEL');
    expect(details).not.toHaveBeenCalled();
  });
});

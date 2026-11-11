import {ConfirmationService} from '../../../core/confirmation.service';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { of, Subject } from 'rxjs';
import { CollectionGoalsApiService } from '../data-access/collection-goals-api.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { loansLabel } from '../domain/collection-goals-page.logic';
import { CollectionGoalsPage } from './collection-goals.page';
import {CollectionGoalFormDialogComponent} from '../components/collection-goal-form-dialog.component';
import type {CollectionGoal,CollectionGoalsResponse} from '../models/collection-goals.models';

describe('CollectionGoalsPage', () => {
  const api = {
    createCollectionGoal: jasmine.createSpy(),
    updateCollectionGoal: jasmine.createSpy(),
    collectionGoalOptions: jasmine.createSpy().and.returnValue(of({
      operationalDate: '2026-07-30',
      users: [{
        id: '22222222-2222-4222-8222-222222222222',
        name: 'Wilme González',
        roleName: 'Propietario',
        roleCode: 'OWNER'
      }],
      targets: [],
      segments: [],
      products: [],
      agingBuckets: [{ code: 'DAYS_31_60', name: '31 a 60 días' }],
      currencies: ['DOP', 'USD']
    })),
    collectionGoals: jasmine.createSpy().and.returnValue(of({
      operationalDate: '2026-07-30',
      items: [{
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Capital julio',
        month: '2026-07-01',
        currency: 'DOP',
        metricType: 'PRINCIPAL_RECOVERED',
        targetValue: 100000,
        scopeType: 'ORGANIZATION',
        scopeUserId: null,
        scopeTargetId: null,
        segmentId: null,
        productId: null,
        geography: {},
        metricConfig: {},
        scopeSnapshot: { baselineLoanCount: 10 },
        startsOn: '2026-07-01',
        endsOn: '2026-07-31',
        status: 'ACTIVE',
        observations: '',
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
          daysRemaining: 1,
          dailyRequired: 25000,
          projectedValue: 77500,
          previousMonthValue: 70000,
          previousMonthChangePercent: 7.14,
          trend: 'UP',
          breakdown: [],
          adjustments: {},
          lastUpdatedAt: '2026-07-30T14:00:00Z'
        }
      }],
      pagination: { page: 1, limit: 25, total: 1, totalPages: 1 }
    })),
    collectionGoalDetails: jasmine.createSpy().and.returnValue(of({
      goal: {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Capital julio',
        metricType: 'PRINCIPAL_RECOVERED',
        currency: 'DOP',
        startsOn: '2026-07-01',
        endsOn: '2026-07-31'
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
    }))
  };

  const initialList=api.collectionGoals();

  beforeEach(async () => {
    api.collectionGoals.and.returnValue(initialList);
    Object.values(api).forEach((spy) => spy.calls.reset());
    await TestBed.configureTestingModule({
      imports: [CollectionGoalsPage],
      providers: [
        { provide: CollectionGoalsApiService, useValue: api },
        {
          provide: SessionService,
          useValue: { hasPermission: () => true }
        },
        {
          provide: ToastService,
          useValue: {
            success: jasmine.createSpy(),
            error: jasmine.createSpy()
          }
        }
      ]
    }).compileComponents();
  });

  it('muestra progreso calculado por backend sin mezclar monedas', () => {
    const fixture = TestBed.createComponent(CollectionGoalsPage);
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent;

    expect(api.collectionGoals).toHaveBeenCalledWith('2026-07', '', 1, 25);
    expect(text).toContain('Capital julio');
    expect(text).toContain('75');
    expect(text).toContain('Fecha operativa: 2026-07-30');
    expect(text).toContain('DOP');
  });

  it('explica corte inicial, cierres y ajustes históricos', () => {
    const fixture = TestBed.createComponent(CollectionGoalsPage);
    fixture.detectChanges();
    const newGoalButton = fixture.nativeElement.querySelector(
      '#new-goal-button'
    ) as HTMLButtonElement;
    newGoalButton.click();
    fixture.detectChanges();
    const modal = fixture.nativeElement.querySelector('.goal-modal') as HTMLElement;
    const text = modal?.textContent ?? '';

    expect(modal).not.toBeNull();
    expect(text).toContain('la cartera y el responsable del corte inicial');
    expect(fixture.nativeElement.textContent).toContain('Cerrar mes');
    expect(fixture.nativeElement.textContent).toContain('10 préstamos');
  });

  it('usa la fecha operativa para el mes inicial y calcula el mes calendario', () => {
    const fixture = TestBed.createComponent(CollectionGoalsPage);
    fixture.detectChanges();
    const newGoalButton = fixture.nativeElement.querySelector(
      '#new-goal-button'
    ) as HTMLButtonElement;
    newGoalButton.click();
    fixture.detectChanges();

    expect(fixture.componentInstance.form.month).toBe('2026-07');
    expect(fixture.componentInstance.form.startsOn).toBe('2026-07-01');
    expect(fixture.componentInstance.form.endsOn).toBe('2026-07-31');
    expect(fixture.nativeElement.textContent).toContain('Julio de 2026');
    expect(fixture.nativeElement.textContent).toContain('31 de julio de 2026');
  });

  it('ofrece el alcance por sucursal aprobado y pluraliza metas y préstamos', () => {
    const fixture = TestBed.createComponent(CollectionGoalsPage);
    fixture.detectChanges();
    const page = fixture.componentInstance;

    expect(page.scopes).toContain('BRANCH');
    expect(page.goalsFoundLabel()).toBe('1 meta encontrada');
    expect(loansLabel(1)).toBe('1 préstamo');
    expect(loansLabel(2)).toBe('2 préstamos');
  });

  it('permite abrir una tarjeta con teclado y conserva foco visible semántico', () => {
    const fixture = TestBed.createComponent(CollectionGoalsPage);
    fixture.detectChanges();
    const page = fixture.componentInstance;
    spyOn(page, 'openDetails');
    const card = fixture.debugElement.query(By.css('.goal-card.navigable'));

    expect(card.attributes['role']).toBe('button');
    expect(card.attributes['tabindex']).toBe('0');
    card.nativeElement.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true
    }));
    fixture.detectChanges();
    expect(page.openDetails).toHaveBeenCalled();
  });

  it('explica por qué el botón de creación está deshabilitado', () => {
    const fixture = TestBed.createComponent(CollectionGoalsPage);
    fixture.detectChanges();
    const newGoalButton = fixture.nativeElement.querySelector(
      '#new-goal-button'
    ) as HTMLButtonElement;
    newGoalButton.click();
    fixture.detectChanges();

    const modal = fixture.nativeElement.querySelector('.goal-modal') as HTMLElement;
    expect(modal).not.toBeNull();
    expect(modal.textContent).toContain(
      'Debes indicar un nombre para la meta.'
    );
  });

  it('abre el detalle con el período completo y solo aplica filtros al confirmar', () => {
    const fixture = TestBed.createComponent(CollectionGoalsPage);
    fixture.detectChanges();
    const page = fixture.componentInstance;
    const goal = page.goals[0];

    page.openDetails(goal);
    fixture.detectChanges();
    expect(page.detailFilters.from).toBe('2026-07-01');
    expect(page.detailFilters.to).toBe('2026-07-31');
    expect(api.collectionGoalDetails).toHaveBeenCalledTimes(1);

    page.detailFilters.status = 'CONFIRMED';
    page.detailFilters.channel = 'CASH';
    fixture.detectChanges();
    expect(api.collectionGoalDetails).toHaveBeenCalledTimes(1);

    page.applyDetailFilters();
    expect(api.collectionGoalDetails).toHaveBeenCalledTimes(2);
    expect(api.collectionGoalDetails.calls.mostRecent().args[1]).toEqual(
      jasmine.objectContaining({
        status: 'CONFIRMED',
        channel: 'CASH',
        from: '2026-07-01',
        to: '2026-07-31'
      })
    );
  });

  it('limpia filtros con una sola consulta y valida rangos invertidos', () => {
    const fixture = TestBed.createComponent(CollectionGoalsPage);
    fixture.detectChanges();
    const page = fixture.componentInstance;
    page.openDetails(page.goals[0]);
    page.detailFilters.from = '2026-07-31';
    page.detailFilters.to = '2026-07-01';
    page.applyDetailFilters();
    expect(page.detailFilterError).toContain('no puede ser posterior');
    expect(api.collectionGoalDetails).toHaveBeenCalledTimes(1);

    page.detailFilters.from = '2026-07-01';
    page.detailFilters.to = '2026-07-31';
    page.clearDetailFilters();
    expect(api.collectionGoalDetails).toHaveBeenCalledTimes(2);
  });

  it('muestra el porcentaje real sobre cien y limita solo la barra visual', () => {
    const seedFixture = TestBed.createComponent(CollectionGoalsPage);
    seedFixture.detectChanges();
    const exceededGoal = {
      ...seedFixture.componentInstance.goals[0],
      progress: {
        ...seedFixture.componentInstance.goals[0].progress,
        actualValue: 125000,
        percentage: 125,
        remainingValue: 0
      }
    };
    seedFixture.destroy();
    api.collectionGoals.calls.reset();
    api.collectionGoals.and.returnValue(of({
      operationalDate: '2026-07-30',
      items: [exceededGoal],
      pagination: { page: 1, limit: 25, total: 1, totalPages: 1 }
    }));

    const fixture = TestBed.createComponent(CollectionGoalsPage);
    fixture.detectChanges();
    const bar = fixture.nativeElement.querySelector('[role="progressbar"]') as HTMLElement;
    const fill = bar.querySelector('i') as HTMLElement;
    expect(fill.style.width).toBe('100%');
    expect(bar.getAttribute('aria-valuemax')).toBe('125');
    const progress = fixture.nativeElement.querySelector('.progress-copy') as HTMLElement;
    expect(progress.textContent).toContain('125 % alcanzado');
    expect(progress.textContent).toContain('Meta superada en');
  });

  it('oculta creación y cierre sin permiso administrativo', async () => {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [CollectionGoalsPage],
      providers: [
        { provide: CollectionGoalsApiService, useValue: api },
        {
          provide: SessionService,
          useValue: { hasPermission: () => false }
        },
        {
          provide: ToastService,
          useValue: {
            success: jasmine.createSpy(),
            error: jasmine.createSpy()
          }
        }
      ]
    }).compileComponents();
    const fixture = TestBed.createComponent(CollectionGoalsPage);
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent;

    expect(text).not.toContain('Nueva meta');
    expect(text).not.toContain('Cerrar mes');
  });
  describe('respuesta de guardado del formulario', () => {
    function setup(editing=false) {
      const fixture=TestBed.createComponent(CollectionGoalsPage);fixture.detectChanges();
      const page=fixture.componentInstance;
      const saved={...page.goals[0],id:'33333333-3333-4333-8333-333333333333',name:'Nueva meta confirmada',status:'DRAFT' as const};
      (fixture.nativeElement.querySelector('#new-goal-button') as HTMLButtonElement).click();
      if(editing)page.openEdit(page.goals[0]);
      fixture.changeDetectorRef.markForCheck();fixture.detectChanges();
      const dialog=fixture.debugElement.query(By.css('app-collection-goal-form-dialog')).componentInstance as CollectionGoalFormDialogComponent;
      dialog.model.name=saved.name;dialog.model.targetValue=500;dialog.model.status='DRAFT';
      const pending=new Subject<CollectionGoal>();
      (editing?api.updateCollectionGoal:api.createCollectionGoal).and.returnValue(pending);
      return {fixture,page,dialog,pending,saved};
    }
    for(const editing of [false,true])it(`cierra solo al confirmar ${editing?'edición':'creación'} y refresca datos del servidor`,()=>{
      const {fixture,page,dialog,pending,saved}=setup(editing);
      const before=api.collectionGoals.calls.count();
      dialog.submit();fixture.detectChanges();
      expect(page.saving).toBeTrue();expect(fixture.nativeElement.querySelector('.goal-modal')).not.toBeNull();expect(api.collectionGoals.calls.count()).toBe(before);
      api.collectionGoals.and.returnValue(of({operationalDate:'2026-07-30',items:[saved],pagination:{page:1,limit:25,total:1,totalPages:1}}));
      pending.next(saved);pending.complete();fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.goal-modal')).toBeNull();expect(page.saving).toBeFalse();
      expect(page.goals[0].id).toBe(saved.id);expect(api.collectionGoals.calls.count()).toBe(before+1);
      expect(TestBed.inject(ToastService).success).toHaveBeenCalled();
      if(!editing)expect(page.createdGoal?.id).toBe(saved.id);
    });
    it('conserva campos y modal ante rechazo, muestra error y permite reintentar',async()=>{
      const {fixture,page,dialog,pending}=setup();dialog.submit();
      pending.error({error:{message:'No se pudo crear la meta de prueba.'}});fixture.detectChanges();
      expect(page.showForm).toBeTrue();expect(page.saving).toBeFalse();expect(dialog.model.name).toBe('Nueva meta confirmada');expect(dialog.model.targetValue).toBe(500);
      expect(fixture.nativeElement.querySelector('[role=alert]').textContent).toContain('No se pudo crear');
      const confirmation=spyOn(TestBed.inject(ConfirmationService),'ask').and.resolveTo(false);
      await dialog.requestClose();expect(confirmation).toHaveBeenCalled();expect(page.showForm).toBeTrue();
      api.createCollectionGoal.and.returnValue(new Subject<CollectionGoal>());dialog.submit();expect(api.createCollectionGoal).toHaveBeenCalledTimes(2);
    });
    it('bloquea envío doble y cancelación durante la petición pendiente',()=>{
      const {fixture,page,dialog,pending,saved}=setup();dialog.submit();dialog.submit();page.save(dialog.model);page.closeForm();fixture.detectChanges();
      expect(api.createCollectionGoal).toHaveBeenCalledTimes(1);expect(page.showForm).toBeTrue();expect(page.saving).toBeTrue();
      expect((fixture.nativeElement.querySelector('button[type=submit]') as HTMLButtonElement).disabled).toBeTrue();
      pending.next(saved);pending.complete();
    });
    it('muestra la meta creada aunque antes se consultara otro mes, estado o página',()=>{
      const {fixture,page,dialog,pending,saved}=setup();
      page.filters={month:'2026-06',status:'CLOSED'};page.page=3;
      dialog.submit();pending.next(saved);pending.complete();fixture.detectChanges();
      expect(api.collectionGoals).toHaveBeenCalledWith('2026-07','',1,25);
      const access=[...fixture.nativeElement.querySelectorAll('button')] .find((el:unknown)=>(el as HTMLElement).textContent?.includes('Ver meta creada')) as HTMLButtonElement;
      expect(access).toBeDefined();access.click();fixture.detectChanges();
      expect(api.collectionGoalDetails.calls.mostRecent().args[0]).toBe(saved.id);
    });
    it('agrupa miles visualmente y conserva el número enviado, también para conteos',async()=>{
      const {fixture,dialog}=setup();await fixture.whenStable();
      const input=fixture.nativeElement.querySelector('input[name=targetValue]') as HTMLInputElement;
      input.value='100000.25';input.dispatchEvent(new Event('input',{bubbles:true}));await fixture.whenStable();
      expect(input.value).toBe('100,000.25');expect(dialog.model.targetValue).toBe(100000.25);
      input.dispatchEvent(new Event('blur'));expect(input.value).toBe('100,000.25');
      dialog.model.metricType='PAYMENT_COUNT';input.value='100000';input.dispatchEvent(new Event('input',{bubbles:true}));await fixture.whenStable();
      expect(input.value).toBe('100,000');dialog.submit();
      expect(api.createCollectionGoal.calls.mostRecent().args[0].targetValue).toBe(100000);
    });
    it('no pierde la actualización si otra consulta del listado sigue pendiente',()=>{
      const {fixture,page,dialog,pending,saved}=setup();const stale=new Subject<CollectionGoalsResponse>();
      api.collectionGoals.and.returnValue(stale);page.load();dialog.submit();pending.next(saved);pending.complete();
      api.collectionGoals.and.returnValue(of({operationalDate:'2026-07-30',items:[saved],pagination:{page:1,limit:25,total:1,totalPages:1}}));
      stale.next({operationalDate:'2026-07-30',items:[],pagination:{page:1,limit:25,total:0,totalPages:1}});stale.complete();fixture.detectChanges();
      expect(page.goals[0]?.id).toBe(saved.id);expect(page.total).toBe(1);
    });
  });

});

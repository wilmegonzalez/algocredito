import { of } from 'rxjs';
import { SecurityApiService } from '../../security/data-access/security-api.service';
import { TestBed } from '@angular/core/testing';
import type { CashDeclarationLineForm } from '../domain/cash-page.types';
import type {
  CashDailySummary,
  CashRegister,
  CashSession,
  CashSessionDetail
} from '../models/cash.models';
import { CashActionDialogComponent } from './cash-action-dialog.component';
import { CashDifferencesComponent } from './cash-differences.component';
import { CashAuditsComponent } from './cash-audits.component';
import { CashOpeningDialogComponent } from './cash-opening-dialog.component';
import { CashOverviewComponent } from './cash-overview.component';
import { CashSessionDetailDialogComponent } from './cash-session-detail-dialog.component';
import { CashCashiersComponent } from './cash-cashiers.component';
import { CashCashierDialogComponent } from './cash-cashier-dialog.component';

describe('componentes presentacionales de caja', () => {
  it('presenta el resumen y emite selección de jornada sin acceder a servicios', async () => {
    await TestBed.configureTestingModule({ imports: [CashOverviewComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(CashOverviewComponent);
    const selected = jasmine.createSpy('selected');
    fixture.componentRef.setInput('view', 'operation');
    fixture.componentRef.setInput('isOwner', true);
    fixture.componentRef.setInput('canManage', true);
    fixture.componentRef.setInput('canCreatePayments', true);
    fixture.componentRef.setInput('currentUserId', 'owner-1');
    fixture.componentRef.setInput('canOpen', true);
    fixture.componentRef.setInput('loading', false);
    fixture.componentRef.setInput('loadingSessions', false);
    fixture.componentRef.setInput('error', '');
    fixture.componentRef.setInput('summary', dailySummary());
    fixture.componentRef.setInput('summaryDate', '2026-08-01');
    fixture.componentRef.setInput('sessions', [cashSession()]);
    fixture.componentRef.setInput('activeSessionDetail', cashDetail());
    fixture.componentRef.setInput('registers', [cashRegister()]);
    fixture.componentRef.setInput('statusFilter', '');
    fixture.componentRef.setInput('canCreateMovements', true);
    fixture.componentRef.setInput('canOperateSessions', true);
    fixture.componentRef.setInput('canRequestTransfers', true);
    fixture.componentRef.setInput('canRequestAudits', true);
    fixture.componentInstance.sessionSelected.subscribe(selected);

    fixture.detectChanges();
    // El formato de importe es el mismo que el del recibo y el móvil:
    // símbolo, espacio, miles con coma y siempre dos decimales.
    const operationText = fixture.nativeElement.textContent as string;
    expect(operationText).toContain('RD$ 1,250.00');
    expect(operationText).toContain('Operación directa habilitada');
    // Con jornada viva la gaveta se lee como cuenta: inicial + entradas − salidas = esperado.
    expect(operationText).toContain('SALDO INICIAL');
    expect(operationText).toContain('ENTRADAS');
    expect(operationText).toContain('SALIDAS');
    expect(operationText).toContain('SALDO ESPERADO');
    expect(operationText).toContain('Recibir');
    expect(operationText).toContain('Pagar / salida');
    expect(operationText).toContain('Transferir');
    expect(operationText).toContain('Arqueo');
    expect(operationText).toContain('Cerrar caja');
    expect(operationText).not.toContain('Cajas de las sucursales');
    expect(operationText).not.toContain('Jornadas e historial');
    fixture.componentRef.setInput('view', 'sessions');
    // El historial llega aparte, paginado por el servidor.
    fixture.componentRef.setInput('history', [cashSession()]);
    fixture.componentRef.setInput('historyTotal', 1);
    fixture.detectChanges();
    const sessionText = fixture.nativeElement.textContent as string;
    expect(sessionText).toContain('CAJ-2026-000001');
    expect(sessionText).not.toContain('session-1');
    const row = fixture.nativeElement.querySelector('tbody tr') as HTMLElement;
    row.click();
    expect(selected).toHaveBeenCalledOnceWith('session-1');
  });

  it('separa configuración de cajas de la operación diaria', async () => {
    await TestBed.configureTestingModule({ imports: [CashOverviewComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(CashOverviewComponent);
    fixture.componentRef.setInput('view', 'administration');
    fixture.componentRef.setInput('isOwner', false);
    fixture.componentRef.setInput('canManage', false);
    fixture.componentRef.setInput('canCreatePayments', true);
    fixture.componentRef.setInput('currentUserId', 'cashier-1');
    fixture.componentRef.setInput('canOpen', true);
    fixture.componentRef.setInput('loading', false);
    fixture.componentRef.setInput('loadingSessions', false);
    fixture.componentRef.setInput('error', '');
    fixture.componentRef.setInput('summary', dailySummary());
    fixture.componentRef.setInput('summaryDate', '2026-08-01');
    fixture.componentRef.setInput('sessions', [cashSession()]);
    fixture.componentRef.setInput('activeSessionDetail', null);
    fixture.componentRef.setInput('registers', [cashRegister()]);
    fixture.componentRef.setInput('statusFilter', '');
    fixture.componentRef.setInput('canCreateMovements', false);
    fixture.componentRef.setInput('canOperateSessions', false);
    fixture.componentRef.setInput('canRequestTransfers', false);
    fixture.componentRef.setInput('canRequestAudits', false);

    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Cajas de las sucursales');
    expect(fixture.nativeElement.textContent).not.toContain('Registrar pago');
    expect(fixture.nativeElement.textContent).not.toContain('Nueva caja');
  });

  it('muestra el expediente de una diferencia y solo ofrece explicar a su responsable', async () => {
    await TestBed.configureTestingModule({ imports: [CashDifferencesComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(CashDifferencesComponent);
    const explained = jasmine.createSpy('explained');
    fixture.componentRef.setInput('differences', [cashDifference()]);
    fixture.componentRef.setInput('loading', false);
    fixture.componentRef.setInput('saving', false);
    fixture.componentRef.setInput('canReview', false);
    fixture.componentRef.setInput('canApprove', false);
    fixture.componentRef.setInput('canClose', false);
    fixture.componentRef.setInput('isOwner', false);
    fixture.componentRef.setInput('currentUserId', 'user-1');
    fixture.componentRef.setInput('filters', {});
    fixture.componentInstance.explanationRequested.subscribe(explained);

    fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Sobrantes y faltantes');
    expect(text).toContain('Cuadre del cajero');
    // El responsable explica; nunca aparece una acción de editar o borrar.
    expect(text).not.toContain('Eliminar');

    const buttons = Array.from(
      fixture.nativeElement.querySelectorAll('button')
    ) as HTMLButtonElement[];
    buttons.find((button) => button.textContent?.includes('Explicar'))?.click();
    expect(explained).toHaveBeenCalledTimes(1);
  });

  it('permite al owner responsable resolver y cerrar sin quedar esperando revisor', async () => {
    await TestBed.configureTestingModule({ imports: [CashDifferencesComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(CashDifferencesComponent);
    const closure = jasmine.createSpy('closure');
    fixture.componentRef.setInput('differences', [{
      ...cashDifference(), status: 'UNDER_REVIEW',
      responsibleUserId: 'owner-1', requiresAdditionalApproval: true
    }]);
    fixture.componentRef.setInput('loading', false);
    fixture.componentRef.setInput('saving', false);
    fixture.componentRef.setInput('canReview', true);
    fixture.componentRef.setInput('canApprove', true);
    fixture.componentRef.setInput('canClose', true);
    fixture.componentRef.setInput('isOwner', true);
    fixture.componentRef.setInput('currentUserId', 'owner-1');
    fixture.componentRef.setInput('filters', {});
    fixture.componentInstance.closureRequested.subscribe(closure);

    fixture.detectChanges();
    const button = Array.from(
      fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>
    ).find((item) => item.textContent?.includes('Resolver y cerrar'));
    expect(button).toBeTruthy();
    button?.click();
    expect(closure).toHaveBeenCalledTimes(1);
  });

  it('mantiene filtros como intenciones explícitas del componente', async () => {
    await TestBed.configureTestingModule({ imports: [CashOverviewComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(CashOverviewComponent);
    const statusChanged = jasmine.createSpy('statusChanged');
    fixture.componentRef.setInput('view', 'sessions');
    fixture.componentRef.setInput('isOwner', false);
    fixture.componentRef.setInput('canManage', false);
    fixture.componentRef.setInput('canCreatePayments', false);
    fixture.componentRef.setInput('currentUserId', 'user-1');
    fixture.componentRef.setInput('canOpen', false);
    fixture.componentRef.setInput('loading', false);
    fixture.componentRef.setInput('loadingSessions', false);
    fixture.componentRef.setInput('error', '');
    fixture.componentRef.setInput('summary', dailySummary());
    fixture.componentRef.setInput('summaryDate', '2026-08-01');
    fixture.componentRef.setInput('sessions', []);
    fixture.componentRef.setInput('activeSessionDetail', null);
    fixture.componentRef.setInput('registers', []);
    fixture.componentRef.setInput('statusFilter', '');
    fixture.componentRef.setInput('canCreateMovements', false);
    fixture.componentRef.setInput('canOperateSessions', false);
    fixture.componentRef.setInput('canRequestTransfers', false);
    fixture.componentRef.setInput('canRequestAudits', false);
    fixture.componentInstance.historyFiltersChanged.subscribe(statusChanged);
    fixture.detectChanges();
    await fixture.whenStable();

    const select = fixture.nativeElement.querySelector('.surface select') as HTMLSelectElement;
    select.value = select.options[Array.from(select.options).findIndex((option) => option.textContent?.trim() === 'Cerrada')].value;
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(statusChanged).toHaveBeenCalledOnceWith({ status: 'CLOSED' });
  });

  it('muestra detalle y emite acciones sin ejecutar lógica financiera', async () => {
    await TestBed.configureTestingModule({
      imports: [CashSessionDetailDialogComponent]
    }).compileComponents();
    const fixture = TestBed.createComponent(CashSessionDetailDialogComponent);
    const action = jasmine.createSpy('action');
    configureDetailInputs(fixture, cashDetail());
    fixture.componentRef.setInput('canClose', true);
    fixture.componentRef.setInput('ownerResponsible', true);
    fixture.componentInstance.actionRequested.subscribe(action);
    fixture.detectChanges();

    const closeAction = Array.from(
      fixture.nativeElement.querySelectorAll('footer button') as NodeListOf<HTMLButtonElement>
    ).find((button) => button.textContent?.includes('Cerrar jornada directamente'));
    closeAction?.click();

    expect(fixture.nativeElement.textContent).toContain('Resumen esperado por método');
    // El formato de importe es el mismo que el del recibo y el móvil:
    // símbolo, espacio, miles con coma y siempre dos decimales.
    expect(fixture.nativeElement.textContent).toContain('RD$ 1,250.00');
    expect(action).toHaveBeenCalledOnceWith('CLOSE');
  });

  it('cierra el detalle con Escape mediante la directiva accesible compartida', async () => {
    await TestBed.configureTestingModule({
      imports: [CashSessionDetailDialogComponent]
    }).compileComponents();
    const fixture = TestBed.createComponent(CashSessionDetailDialogComponent);
    const closed = jasmine.createSpy('closed');
    configureDetailInputs(fixture, cashDetail());
    fixture.componentInstance.closed.subscribe(closed);
    fixture.detectChanges();

    const dialog = fixture.nativeElement.querySelector('[role="dialog"]') as HTMLElement;
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(dialog.getAttribute('aria-labelledby')).toBe('detail-title');
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('conserva formulario de apertura y excepción explícita de aprobación', async () => {
    await TestBed.configureTestingModule({
      imports: [CashOpeningDialogComponent, CashActionDialogComponent]
    }).compileComponents();
    const openingFixture = TestBed.createComponent(CashOpeningDialogComponent);
    // La jornada se abre en una sucursal: la caja la resuelve el backend.
    openingFixture.componentRef.setInput('opening', {
      branchId: 'branch-1', openingAmount: 500, responsibleUserId: ''
    });
    openingFixture.componentRef.setInput('branches', [
      { id: 'branch-1', name: 'Sucursal principal', currency: 'DOP' }
    ]);
    openingFixture.componentRef.setInput('cashiers', []);
    openingFixture.componentRef.setInput('registers', [cashRegister()]);
    openingFixture.componentRef.setInput('canFund', false);
    openingFixture.componentRef.setInput('saving', false);
    openingFixture.componentRef.setInput('error', '');
    openingFixture.detectChanges();
    expect(openingFixture.nativeElement.textContent).toContain('El fondo inicial no se contabiliza como ingreso');
    expect(openingFixture.nativeElement.textContent).toContain('Sucursal principal');
    expect(openingFixture.nativeElement.textContent)
      .toContain('La caja la administra el sistema');

    const actionFixture = TestBed.createComponent(CashActionDialogComponent);
    actionFixture.componentRef.setInput('kind', 'APPROVE');
    actionFixture.componentRef.setInput('title', 'Aprobar cierre');
    actionFixture.componentRef.setInput('reason', 'Revisión completa');
    actionFixture.componentRef.setInput('allowDifferenceException', false);
    actionFixture.componentRef.setInput('latestDifference', 25);
    actionFixture.componentRef.setInput('saving', false);
    actionFixture.componentRef.setInput('error', '');
    actionFixture.detectChanges();
    expect(actionFixture.nativeElement.textContent)
      .toContain('Aprobar la diferencia como excepción autorizada');
  });

  it('redirige la apertura de una caja asignada hacia la entrega por denominaciones', async () => {
    await TestBed.configureTestingModule({ imports: [CashOpeningDialogComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(CashOpeningDialogComponent);
    const fundingRequested = jasmine.createSpy('fundingRequested');
    const assignment = {
      id: 'assignment-1', branchId: 'branch-1', branchName: 'Sucursal principal',
      vaultId: 'vault-1', cashRegisterId: 'register-1',
      cashRegisterName: 'Caja principal', cashRegisterCode: 'CAJA-01',
      cashRegisterStatus: 'ACTIVE', currency: 'DOP',
      cashierUserId: 'cashier-1', cashierName: 'Carlos Cajero',
      status: 'ACTIVE' as const, reason: 'Asignación operativa',
      effectiveFrom: '2026-08-01', effectiveUntil: null,
      assignedByUserId: 'owner-1', assignedBy: 'Ana Propietaria',
      assignedAt: '2026-08-01T08:00:00.000Z', latestSession: null
    };
    fixture.componentRef.setInput('opening', {
      branchId: 'branch-1', openingAmount: 100000, responsibleUserId: ''
    });
    fixture.componentRef.setInput('branches', [
      { id: 'branch-1', name: 'Sucursal principal', currency: 'DOP' }
    ]);
    fixture.componentRef.setInput('cashiers', [assignment]);
    fixture.componentRef.setInput('registers', [cashRegister()]);
    fixture.componentRef.setInput('canFund', true);
    fixture.componentRef.setInput('saving', false);
    fixture.componentRef.setInput('error', '');
    fixture.componentInstance.fundingRequested.subscribe(fundingRequested);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Carlos Cajero');
    expect(fixture.nativeElement.textContent).toContain('Preparar entrega');
    expect(fixture.nativeElement.textContent).not.toContain('Fondo inicial *');
    (fixture.nativeElement.querySelector('form') as HTMLFormElement)
      .dispatchEvent(new Event('submit'));

    expect(fundingRequested).toHaveBeenCalledOnceWith(assignment);
  });

  it('separa asignaciones vigentes del historial sin acciones históricas', async () => {
    await TestBed.configureTestingModule({ imports: [CashCashiersComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(CashCashiersComponent);
    fixture.componentRef.setInput('cashiers', [cashierAssignment()]);
    fixture.componentRef.setInput('history', [cashierAssignment({
      id: 'history-1', status: 'INACTIVE', disabledBy: 'Ana Propietaria',
      disabledAt: '2026-08-02T17:00:00.000Z', disabledReason: 'Rotación de ventanilla'
    })]);
    fixture.componentRef.setInput('loading', false);
    fixture.componentRef.setInput('saving', false);
    fixture.componentRef.setInput('canFund', false);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('Historial de asignaciones');
    expect(fixture.nativeElement.textContent).toContain('Rotación de ventanilla');
    expect(fixture.nativeElement.querySelectorAll('app-row-actions-menu').length).toBe(1);
    expect(fixture.componentInstance.cashierActions(cashierAssignment()).map((item) => item.id))
      .toEqual(['transfer', 'code', 'disable']);
  });

  it('no ofrece ni asigna una caja ocupada', async () => {
    await TestBed.configureTestingModule({
      imports: [CashCashierDialogComponent],
      providers: [{ provide: SecurityApiService, useValue: {
        teamPage: () => of({ items: [], total: 0, page: 1, pageSize: 25,
          counts: { ALL: 0, ACTIVE: 0, INACTIVE: 0, PENDING_PASSWORD: 0 } }),
        memberByUserId: () => of([])
      } }]
    })
      .compileComponents();
    const fixture = TestBed.createComponent(CashCashierDialogComponent);
    fixture.componentRef.setInput('draft', {
      branchId: 'branch-1', cashRegisterId: '', cashierUserId: '', reason: '',
      effectiveFrom: '', effectiveUntil: ''
    });
    fixture.componentRef.setInput('branches', [
      { id: 'branch-1', name: 'Principal', currency: 'DOP' }
    ]);
    fixture.componentRef.setInput('registers', [{
      ...cashRegister(), hasActiveCashierAssignment: true
    }]);
    fixture.componentRef.setInput('saving', false);
    fixture.componentRef.setInput('error', '');
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent)
      .toContain('No hay cajas disponibles en esta sucursal');
    const assignButton = Array.from(
      fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>
    ).find((button) => button.textContent?.includes('Asignar caja'));
    expect(assignButton?.disabled).toBeTrue();
  });

  it('preselecciona claramente la única caja disponible', async () => {
    await TestBed.configureTestingModule({
      imports: [CashCashierDialogComponent],
      providers: [{ provide: SecurityApiService, useValue: {
        teamPage: () => of({ items: [], total: 0, page: 1, pageSize: 25,
          counts: { ALL: 0, ACTIVE: 0, INACTIVE: 0, PENDING_PASSWORD: 0 } }),
        memberByUserId: () => of([])
      } }]
    })
      .compileComponents();
    const fixture = TestBed.createComponent(CashCashierDialogComponent);
    const draft = {
      branchId: 'branch-1', cashRegisterId: '', cashierUserId: '', reason: '',
      effectiveFrom: '', effectiveUntil: ''
    };
    fixture.componentRef.setInput('draft', draft);
    fixture.componentRef.setInput('branches', [
      { id: 'branch-1', name: 'Principal', currency: 'DOP' }
    ]);
    fixture.componentRef.setInput('registers', [cashRegister()]);
    fixture.componentRef.setInput('saving', false);
    fixture.componentRef.setInput('error', '');
    fixture.detectChanges();

    expect(draft.cashRegisterId).toBe('register-1');
    expect(fixture.nativeElement.textContent).toContain('Única disponible: Caja principal · DOP');
  });
});

function cashierAssignment(overrides: Record<string, unknown> = {}) {
  return {
    id: 'assignment-1', branchId: 'branch-1', branchName: 'Principal',
    vaultId: 'vault-1', cashRegisterId: 'register-1',
    cashRegisterName: 'Caja principal', cashRegisterCode: 'CAJA-01',
    cashRegisterStatus: 'ACTIVE', currency: 'DOP', cashierUserId: 'cashier-1',
    cashierName: 'Carlos Cajero', status: 'ACTIVE' as const,
    reason: 'Asignación operativa', effectiveFrom: '2026-08-01',
    effectiveUntil: null, assignedByUserId: 'owner-1',
    assignedBy: 'Ana Propietaria', assignedAt: '2026-08-01T08:00:00.000Z',
    latestSession: null, ...overrides
  } as any;
}

function configureDetailInputs(
  fixture: ReturnType<typeof TestBed.createComponent<CashSessionDetailDialogComponent>>,
  detail: CashSessionDetail
): void {
  fixture.componentRef.setInput('detail', detail);
  fixture.componentRef.setInput('declarationLines', declarationLines());
  fixture.componentRef.setInput('declarationObservations', '');
  fixture.componentRef.setInput('saving', false);
  fixture.componentRef.setInput('declarationUploading', false);
  fixture.componentRef.setInput('modalError', '');
  fixture.componentRef.setInput('canSubmit', false);
  fixture.componentRef.setInput('canReview', false);
  fixture.componentRef.setInput('canApprove', false);
  fixture.componentRef.setInput('canClose', false);
  fixture.componentRef.setInput('canReopen', false);
  fixture.componentRef.setInput('canAddMovement', false);
  fixture.componentRef.setInput('canReverseMovement', false);
  fixture.componentRef.setInput('ownerResponsible', false);
}

function dailySummary(): CashDailySummary {
  return {
    operationalDate: '2026-08-01',
    currentOperationalDate: '2026-08-01',
    branchId: 'branch-1',
    currencies: [{
      currency: 'DOP', total: 1250, paymentCount: 1,
      paymentsWithoutSession: 0, latePayments: 0, openSessions: 1,
      pendingSessions: 0, pendingDifferences: 0, shortages: '0',
      overages: '0', pendingDeposits: 0, reversals: 0
    }],
    breakdown: {
      branches: [], users: [], methods: [], registers: [], channels: []
    }
  };
}

function cashRegister(): CashRegister {
  return {
    id: 'register-1', branchId: 'branch-1', branchName: 'Principal',
    code: 'CAJA-01', name: 'Caja principal', registerType: 'PHYSICAL',
    currency: 'DOP', status: 'ACTIVE', isDefault: true,
    hasActiveSession: false, hasActiveCashierAssignment: false
  };
}

function cashSession(): CashSession {
  return {
    id: 'session-1', sessionCode: 'CAJ-2026-000001', branchId: 'branch-1', branchName: 'Principal',
    cashRegisterId: 'register-1', cashRegisterName: 'Caja principal',
    responsibleUserId: 'owner-1', responsibleUser: 'Ana Propietaria',
    currency: 'DOP', operationalDate: '2026-08-01', openingAmount: 500,
    openedAt: '2026-08-01T12:00:00.000Z', status: 'OPEN'
  };
}

function declarationLines(): CashDeclarationLineForm[] {
  return [{
    method: 'CASH', declaredAmount: 1250, reference: '', evidenceUrls: [],
    requiresReference: false, requiresEvidence: false, uploading: false,
    denominationLines: []
  }];
}

function cashDetail(): CashSessionDetail {
  return {
    session: { ...cashSession(), lastActivityAt: '2026-08-01T13:00:00.000Z' },
    summary: [{
      code: 'CASH', name: 'Efectivo', paymentCount: 1,
      expectedAmount: 1250, paymentAmount: 1250, openingAmount: 500,
      movementAmount: 0, custodyAmount: 0,
      requiresReference: false, requiresEvidence: false,
      requiresBankReconciliation: false
    }],
    payments: [], movements: [],
    denominationInventory: [{
      denominationId: 'denom-1000', faceValue: 1000, kind: 'BILL',
      currency: 'DOP', expectedQuantity: 100
    }],
    closures: [], evidence: []
  };
}

function cashDifference() {
  return {
    id: 'difference-1',
    origin: 'CASHIER_CLOSURE' as const,
    status: 'PENDING_EXPLANATION' as const,
    differenceType: 'SHORTAGE' as const,
    classification: null,
    branchId: 'branch-1',
    branchName: 'Principal',
    vaultId: null,
    cashRegisterId: null,
    cashSessionId: null,
    closureId: 'closure-1',
    auditId: null,
    transferId: null,
    currency: 'DOP',
    method: 'CASH',
    expectedAmount: '20000.00',
    declaredAmount: '14000.00',
    amount: '6000.00',
    operationalDate: '2026-08-01',
    explanation: null,
    resolution: null,
    evidenceUrls: [],
    responsibleUserId: 'user-1',
    responsibleName: 'Cajero Uno',
    reviewerUserId: null,
    reviewerName: null,
    reviewStartedAt: null,
    decision: null,
    decidedAt: null,
    decisionNotes: null,
    escalatedAt: null,
    closedAt: null,
    withinTolerance: false,
    requiresAdditionalApproval: false,
    additionalApprovedByUserId: null,
    additionalApprovedAt: null,
    tolerancePolicyId: null,
    compensationMovementId: null,
    compensationVaultMovementId: null,
    accountingAccountCode: null,
    createdAt: '2026-08-01T10:00:00.000Z'
  };
}

describe('Historial de arqueos', () => {
  const audit = {
    id: 'a-1', auditCode: 'ARQ-1', auditType: 'VAULT', status: 'RESOLVED', result: 'OBSERVED',
    branchId: 'b-1', branchName: 'Principal', vaultId: 'v-1', cashRegisterId: null, cashRegisterName: null,
    cashSessionId: null, custodianUserId: 'o-1', custodianName: 'Oficial', currency: 'DOP',
    operationalDate: '2026-11-19', startedAt: '2026-11-19T12:00:00Z', declaredAt: '2026-11-19T12:10:00Z',
    resolvedAt: '2026-11-19T12:20:00Z', operationsLocked: false, expectedAmount: '20000.00',
    declaredAmount: '18000.00', differenceAmount: '-2000.00', observations: null, evidenceUrls: [],
    resolutionNotes: 'Faltan dos mil', requestedByUserId: 's-1', requestedBy: 'Supervisora',
    declaredByUserId: 's-1', resolvedByUserId: 's-1', differenceId: 'd-1'
  } as const;

  async function render() {
    await TestBed.configureTestingModule({ imports: [CashAuditsComponent] }).compileComponents();
    const fixture = TestBed.createComponent(CashAuditsComponent);
    for (const [key, value] of Object.entries({
      audits: [audit], loading: false, saving: false, canRequest: true, canResolve: true,
      currentUserId: 's-1', filters: {}, total: 30, page: 1, pageSize: 25
    })) fixture.componentRef.setInput(key, value);
    fixture.detectChanges();
    return fixture;
  }

  it('marca el faltante y no consulta con un rango invertido', async () => {
    const fixture = await render();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.textContent).toContain('Faltante');
    expect(element.querySelector('app-pagination-bar')).not.toBeNull();

    const emitted: unknown[] = [];
    fixture.componentInstance.filtersChanged.subscribe((value) => emitted.push(value));
    fixture.componentInstance.draft = { from: '2026-11-19', to: '2026-11-01' };
    fixture.componentInstance.applyFilters();
    fixture.detectChanges();
    expect(emitted).toEqual([]);
    expect(element.querySelector('.range-error')?.textContent).toContain('anterior a la inicial');
  });

  it('muestra el conteo por denominación y las aceptaciones', async () => {
    const fixture = await render();
    fixture.componentRef.setInput('detail', {
      audit,
      lines: [{ denominationId: 'n-1', faceValue: '2000.00', currency: 'DOP', expectedQuantity: 10, declaredQuantity: 9, differenceQuantity: -1 }],
      participants: [{ userId: 'o-1', name: 'Oficial', participantRole: 'CUSTODIAN', acceptedAt: null, acceptanceNote: null }]
    });
    fixture.detectChanges();
    const text = (fixture.nativeElement as HTMLElement).querySelector('.audit-detail')?.textContent ?? '';
    expect(text).toContain('Conteo por denominación');
    expect(text).toContain('Custodio');
    expect(text).toContain('Sin aceptación registrada');
    expect(text).toContain('no modifica saldos');
  });
});

import { TestBed } from '@angular/core/testing';
import { of, Subject } from 'rxjs';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { OrganizationApiService } from '../../organization/data-access/organization-api.service';
import { CashApiService } from '../data-access/cash-api.service';
import type {
  CashDailySummary,
  CashRegister,
  CashSessionDetail
} from '../models/cash.models';
import { CashOverviewFacade } from './cash-overview.facade';
import { CashSessionWorkflowFacade } from './cash-session-workflow.facade';

describe('facades de caja', () => {
  let cashDailySummary: jasmine.Spy;
  let cashRegisters: jasmine.Spy;
  let cashSessions: jasmine.Spy;
  let cashSessionDetail: jasmine.Spy;
  let cashiers: jasmine.Spy;
  let officers: jasmine.Spy;
  let cashTransfers: jasmine.Spy;
  let cashAudits: jasmine.Spy;
  let cashDifferences: jasmine.Spy;
  let cashDenominations: jasmine.Spy;
  let branchContext: jasmine.Spy;

  beforeEach(() => {
    cashDailySummary = jasmine.createSpy('cashDailySummary')
      .and.returnValue(of(dailySummary()));
    cashRegisters = jasmine.createSpy('cashRegisters')
      .and.returnValue(of([cashRegister()]));
    cashSessions = jasmine.createSpy('cashSessions').and.returnValue(of({
      items: [], pagination: { page: 1, limit: 50, total: 0, totalPages: 1 }
    }));
    cashSessionDetail = jasmine.createSpy('cashSessionDetail')
      .and.returnValue(of(cashDetail()));
    cashiers = jasmine.createSpy('cashiers').and.returnValue(of([]));
    officers = jasmine.createSpy('officers').and.returnValue(of([]));
    cashDenominations = jasmine.createSpy('cashDenominations').and.returnValue(of([]));
    cashTransfers = jasmine.createSpy('cashTransfers').and.returnValue(of([]));
    cashAudits = jasmine.createSpy('cashAuditsPage').and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 25 }));
    cashDifferences = jasmine.createSpy('cashDifferencesPage').and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 25 }));
    branchContext = jasmine.createSpy('branchContext').and.returnValue(of({
      deploymentMode: 'CLOUD',
      tenancyMode: 'MULTI_TENANT',
      branchId: 'branch-1',
      canViewAll: true,
      branches: [{
        id: 'branch-1', code: 'PRINCIPAL', name: 'Principal',
        isMain: true, status: 'ACTIVE', timezone: 'America/Santo_Domingo',
        isPrimary: true
      }]
    }));

    TestBed.configureTestingModule({
      providers: [
        CashOverviewFacade,
        CashSessionWorkflowFacade,
        {
          provide: CashApiService,
          useValue: {
            cashDailySummary,
            cashRegisters,
            cashSessions,
            cashTransfers,
            cashAuditsPage: cashAudits,
            cashDifferencesPage: cashDifferences,
            cashDifferences: () => of([]),
            cashSessionDetail,
            cashiers,
            officers,
            cashDenominations
          }
        },
        { provide: OrganizationApiService, useValue: { branchContext } },
        {
          provide: SessionService,
          useValue: {
            session: () => ({
              role: 'OWNER', isTenantOwner: true, user: { id: 'owner-1' },
              organization: { currency: 'DOP' }
            }),
            hasPermission: () => true,
            canWriteModule: () => true
          }
        },
        { provide: ToastService, useValue: { success: jasmine.createSpy('success') } },
        {
          provide: BrowserFileService,
          useValue: { download: jasmine.createSpy('download'), open: jasmine.createSpy('open') }
        }
      ]
    });
  });

  it('carga primero solo el estado operativo necesario para trabajar', () => {
    const facade = TestBed.inject(CashOverviewFacade);

    facade.load();

    expect(cashDailySummary).toHaveBeenCalledOnceWith(undefined);
    expect(cashRegisters).toHaveBeenCalledTimes(1);
    expect(branchContext).toHaveBeenCalledTimes(1);
    expect(cashSessions).toHaveBeenCalledOnceWith({
      page: 1, limit: 50, status: undefined
    });
    expect(officers).not.toHaveBeenCalled();
    expect(cashTransfers).not.toHaveBeenCalled();
    expect(cashAudits).not.toHaveBeenCalled();
    expect(cashDifferences).not.toHaveBeenCalled();
    expect(facade.summaryDate).toBe('2026-08-01');
    expect(facade.activeRegisters.map((register) => register.id))
      .toEqual(['register-1']);
    expect(facade.loading).toBeFalse();
  });

  it('muestra resumen y jornadas sin esperar los datos auxiliares', () => {
    const registersSubject = new Subject<CashRegister[]>();
    const contextSubject = new Subject<ReturnType<typeof branchContextResponse>>();
    cashRegisters.and.returnValue(registersSubject);
    branchContext.and.returnValue(contextSubject);
    const facade = TestBed.inject(CashOverviewFacade);
    const viewChanged = jasmine.createSpy('viewChanged');
    facade.viewChanges.subscribe(viewChanged);

    facade.load();

    expect(facade.summary).toEqual(dailySummary());
    expect(facade.loading).toBeFalse();
    expect(facade.loadingSessions).toBeFalse();
    expect(facade.loadingReferenceData).toBeTrue();
    expect(cashSessions).toHaveBeenCalledTimes(1);
    // Las asignaciones se cargan en Operación para decidir con seguridad si
    // corresponde apertura directa o entrega formal por denominaciones.
    expect(cashiers).toHaveBeenCalledTimes(1);
    expect(officers).not.toHaveBeenCalled();
    expect(cashTransfers).not.toHaveBeenCalled();
    expect(cashAudits).not.toHaveBeenCalled();
    expect(cashDifferences).not.toHaveBeenCalled();
    expect(viewChanged).toHaveBeenCalledTimes(3);

    registersSubject.next([cashRegister()]);
    registersSubject.complete();
    contextSubject.next(branchContextResponse());
    contextSubject.complete();

    expect(facade.loadingReferenceData).toBeFalse();
    expect(facade.activeRegisters.length).toBe(1);
    expect(viewChanged).toHaveBeenCalledTimes(5);
  });

  it('carga conciliación únicamente cuando se abre su espacio', () => {
    const facade = TestBed.inject(CashOverviewFacade);

    facade.loadReconciliation();

    expect(cashAudits).toHaveBeenCalledTimes(1);
    expect(cashDifferences).toHaveBeenCalledTimes(1);
    expect(cashDailySummary).not.toHaveBeenCalled();
    expect(cashTransfers).not.toHaveBeenCalled();
  });

  it('el historial de arqueos pide páginas con filtros y la respuesta tardía no pisa la nueva', () => {
    const facade = TestBed.inject(CashOverviewFacade);
    const first = new Subject<unknown>();
    const second = new Subject<unknown>();
    cashAudits.and.returnValues(first, second);

    facade.loadAudits();
    facade.applyAuditFilters({ status: 'RESOLVED', type: 'VAULT', from: '2026-11-01', to: '2026-11-19' });

    expect(cashAudits.calls.mostRecent().args[0]).toEqual(jasmine.objectContaining({
      page: 1, pageSize: 25, status: 'RESOLVED', auditType: 'VAULT', from: '2026-11-01', to: '2026-11-19'
    }));
    first.next({ items: [{ id: 'tarde' }], total: 9, page: 1, pageSize: 25 });
    expect(facade.audits).toEqual([]);
    second.next({ items: [{ id: 'nuevo' }], total: 1, page: 1, pageSize: 25 });
    expect(facade.audits.map((audit) => audit.id)).toEqual(['nuevo']);
    expect(facade.auditTotal).toBe(1);
  });

  it('el historial de jornadas no descarta un cambio de filtro mientras carga', () => {
    const facade = TestBed.inject(CashOverviewFacade);
    const pending = new Subject<unknown>();
    cashSessions.and.returnValues(pending, of({
      items: [], pagination: { page: 1, limit: 25, total: 0, totalPages: 1 }
    }));

    facade.loadSessionHistory();
    facade.applySessionHistoryFilters({ status: 'CLOSED', from: '2026-11-01' });

    expect(cashSessions).toHaveBeenCalledTimes(2);
    expect(cashSessions.calls.mostRecent().args[0]).toEqual(jasmine.objectContaining({
      page: 1, limit: 25, status: 'CLOSED', from: '2026-11-01'
    }));
  });

  it('carga por separado asignaciones vigentes e historial', () => {
    cashiers.and.callFake((filters: { status?: string }) => of(
      filters.status === 'ACTIVE'
        ? [{ id: 'active-1', branchId: 'branch-1', status: 'ACTIVE' }]
        : [{ id: 'history-1', branchId: 'branch-1', status: 'INACTIVE' }]
    ));
    const facade = TestBed.inject(CashOverviewFacade);

    facade.loadCashiers(true);

    expect(cashiers.calls.allArgs()).toEqual([
      [{ status: 'ACTIVE' }], [{ status: 'INACTIVE' }]
    ]);
    expect(facade.cashiers.map((item) => item.id)).toEqual(['active-1']);
    expect(facade.cashierHistory.map((item) => item.id)).toEqual(['history-1']);
  });

  it('actualiza solo resumen y jornadas', () => {
    const facade = TestBed.inject(CashOverviewFacade);

    facade.refresh();

    expect(cashDailySummary).toHaveBeenCalledTimes(1);
    expect(cashSessions).toHaveBeenCalledTimes(1);
    expect(cashRegisters).not.toHaveBeenCalled();
    expect(branchContext).not.toHaveBeenCalled();
  });

  it('carga detalle y construye declaración sin mezclar estado del overview', () => {
    cashDenominations.and.returnValue(of([{
      id: 'denom-1000', currency: 'DOP', faceValue: 1000,
      kind: 'BILL', isActive: true
    }]));
    const overview = TestBed.inject(CashOverviewFacade);
    const workflow = TestBed.inject(CashSessionWorkflowFacade);
    overview.summaryDate = '2026-08-01';

    workflow.openDetail('session-1');

    expect(cashSessionDetail).toHaveBeenCalledOnceWith('session-1');
    expect(workflow.detail?.session.id).toBe('session-1');
    expect(workflow.declarationLines).toEqual([jasmine.objectContaining({
      method: 'CASH', declaredAmount: 1250, uploading: false
    })]);
    expect(workflow.cashDeclarationLine?.denominationLines).toEqual([{
      denominationId: 'denom-1000', faceValue: 1000,
      kind: 'BILL', quantity: 100
    }]);
    expect(workflow.loadingDetail).toBeFalse();
    expect(overview.error).toBe('');
  });
});

function dailySummary(): CashDailySummary {
  return {
    operationalDate: '2026-08-01', currentOperationalDate: '2026-08-01',
    branchId: 'branch-1', currencies: [],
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

function branchContextResponse() {
  return {
    deploymentMode: 'CLOUD',
    tenancyMode: 'MULTI_TENANT',
    branchId: 'branch-1',
    canViewAll: true,
    branches: [{
      id: 'branch-1', code: 'PRINCIPAL', name: 'Principal',
      isMain: true, status: 'ACTIVE', timezone: 'America/Santo_Domingo',
      isPrimary: true
    }]
  } as const;
}

function cashDetail(): CashSessionDetail {
  return {
    session: {
      id: 'session-1', branchId: 'branch-1', branchName: 'Principal',
      cashRegisterId: 'register-1', cashRegisterName: 'Caja principal',
      responsibleUserId: 'owner-1', responsibleUser: 'Ana Propietaria',
      currency: 'DOP', operationalDate: '2026-08-01', openingAmount: 500,
      openedAt: '2026-08-01T12:00:00.000Z', status: 'OPEN'
    },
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

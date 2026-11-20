import { provideRouter, Router } from '@angular/router';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { DashboardApiService } from '../data-access/dashboard-api.service';
import { OperationsApiService } from '../../operations/data-access/operations-api.service';
import { SessionService } from '../../../core/session.service';
import { DashboardPage } from './dashboard.page';
import type { HomeData } from '../models/dashboard.models';
import { homeLayoutStorageKey } from '../domain/home-widgets';

/**
 * El Inicio se arma con lo que el servidor dice de la función operativa y
 * de las acciones. Estas pruebas cubren que cada función ve lo suyo y solo lo
 * suyo, que un permiso extra no convierte a nadie en cajero, que una acción
 * bloqueada explica por qué, y que la personalización no toca los fijos.
 */
describe('DashboardPage', () => {
  const dashboard = {
    operationalDate: '2026-08-21',
    metrics: {
      portfolioByCurrency: [{ currency: 'DOP', amount: 120000 }],
      collectedThisMonthByCurrency: [{ currency: 'DOP', amount: 25000 }],
      overdueByCurrency: [{ currency: 'DOP', amount: 0 }],
      portfolioBalance: 120000, overdueAmount: 0, collectedThisMonth: 25000,
      activeLoans: 1,
      activeClients: 1
    },
    monthlyCollectionsCurrency: 'DOP',
    monthlyCollections: [
      { label: 'Jan', amount: 1000 },
      { label: 'Feb', amount: 2000 }
    ],
    dueToday: [],
    recentLoans: [{
      id: '4b3f1d6b-41bd-4e22-9ae0-df9694695d80',
      loanNumber: 'PRE-2026-2DA7C645DD',
      principal: 100000,
      clientName: 'Ana Martínez',
      totalPayable: 120000,
      amountPaid: 32000,
      capitalRepayment: { originalPrincipal: '100000.00', amortizedPrincipal: '25000.00', percentage: 25, state: 'AVAILABLE' as const },
      currency: 'DOP',
      status: 'ACTIVE',
      createdAt: '2026-07-28T12:00:00.000Z'
    }]
  };

  const base = {
    operationalDate: '2026-09-18',
    identity: { cashierCode: null, branchName: 'Sucursal Principal' },
    pending: [],
    actions: []
  };

  const cashierHome: HomeData = {
    ...base,
    functionCode: 'CASHIER',
    identity: { cashierCode: 'CJ-000027', branchName: 'Sucursal Principal' },
    pending: [
      { code: 'DELIVERY_TO_CONFIRM', label: 'Entrega de efectivo de Luis Gómez', count: 1, severity: 'WARNING', route: '/caja', query: { entrega: 'd1' }, actionLabel: 'Recibir', reference: 'ENT-000031', amount: '5000.00', currency: 'DOP' },
      { code: 'DIFFERENCE_TO_EXPLAIN', label: 'Diferencia de caja por explicar · Caja 02', count: 1, severity: 'CRITICAL', route: '/caja', query: { vista: 'reconciliation', diferencia: 'x1' }, actionLabel: 'Explicar', amount: '150.00', currency: 'DOP' }
    ],
    actions: [
      { code: 'REGISTER_PAYMENT', label: 'Registrar pago', route: '/pagos', query: { accion: 'nuevo' }, enabled: true, tone: 'primary' },
      { code: 'FIND_CLIENT', label: 'Buscar cliente', route: '/clientes', enabled: true, tone: 'secondary' },
      { code: 'VIEW_RECEIPTS', label: 'Ver recibos', route: '/pagos', enabled: true, tone: 'secondary' },
      { code: 'CASH_HANDOVER', label: 'Entregar/recibir efectivo', route: '/caja', enabled: true, tone: 'secondary' },
      { code: 'VIEW_PENDING', label: 'Ver pendientes', route: '/mis-tareas', enabled: true, tone: 'secondary' },
      { code: 'CLOSE_SESSION', label: 'Cerrar caja', route: '/caja', query: { sesion: 's1' }, enabled: true, tone: 'secondary' }
    ],
    cashier: {
      assignment: { registerId: 'r1', registerCode: 'CAJA-02', registerName: 'Caja 02', branchId: 'b1', branchName: 'Sucursal Principal', currency: 'DOP' },
      session: {
        id: 's1', sessionCode: 'CAJ-1', status: 'OPEN', operationalDate: '2026-09-18',
        openedAt: '2026-09-18T12:03:00.000Z', openingAmount: '20000.00', currency: 'DOP',
        registerName: 'Caja 02', branchName: 'Sucursal Principal', expectedCash: '125430.50',
        cashFlows: {
          opening: '20000.00', cashPayments: '110430.50', cashPaymentCount: 12,
          otherPayments: '3000.00', otherPaymentCount: 1, inflows: '0.00', outflows: '5000.00', expected: '125430.50'
        }
      },
      state: 'OPEN',
      openingDelivery: null,
      recentActivity: [{
        id: 'p1', kind: 'PAYMENT', at: '2026-09-18T14:34:00.000Z', reference: 'REC-000425',
        subject: 'Juan Pérez', detail: 'PRE-1', amount: '4000.00', currency: 'DOP', direction: 'IN', status: 'CONFIRMED'
      }],
      closurePending: false,
      differences: 1,
      differencesInReview: 0
    }
  };

  const officerHome: HomeData = {
    ...base,
    functionCode: 'CASH_OFFICER',
    pending: [
      { code: 'SESSIONS_TO_REVIEW', label: '1 cierre por revisar', count: 1, severity: 'WARNING', route: '/caja', query: { vista: 'sessions' } },
      { code: 'DIFFERENCES_TO_DECIDE', label: '1 diferencia de caja sin resolver', count: 1, severity: 'CRITICAL', route: '/caja', query: { vista: 'reconciliation' } }
    ],
    actions: [
      { code: 'OPEN_CUSTODY', label: 'Abrir custodia', route: '/caja', enabled: false, reason: 'Ya tienes la custodia CUS-1 abierta.', tone: 'primary' },
      { code: 'FUND_CASHIER', label: 'Entregar fondo a cajero', route: '/caja', enabled: true, tone: 'primary' }
    ],
    cashOfficer: {
      branchName: 'Sucursal Principal',
      custody: { id: 'c1', custodyCode: 'CUS-1', status: 'OPEN', operationalDate: '2026-09-18', allocatedAmount: '600000.00', currency: 'DOP' },
      registers: [
        { registerId: 'r1', registerCode: 'CAJA-01', registerName: 'Caja 01', branchName: 'Sucursal Principal', currency: 'DOP', cashierName: 'María Pérez', sessionId: 's1', sessionStatus: 'OPEN', sessionDate: '2026-09-18', state: 'OPEN' },
        { registerId: 'r2', registerCode: 'CAJA-02', registerName: 'Caja 02', branchName: 'Sucursal Principal', currency: 'DOP', cashierName: 'Luis Gómez', sessionId: 's2', sessionStatus: 'SUBMITTED', sessionDate: '2026-09-18', state: 'CLOSURE_PENDING' },
        { registerId: 'r3', registerCode: 'CAJA-03', registerName: 'Caja 03', branchName: 'Sucursal Principal', currency: 'DOP', cashierName: null, sessionId: null, sessionStatus: null, sessionDate: null, state: 'NOT_OPENED' }
      ],
      counts: {
        sessionsToReview: 1, sessionsToClose: 0, differencesToDecide: 1, transfersToApprove: 2,
        transfersToDispatch: 0, transfersToReceive: 0, limitExceptionsPending: 0, auditsOpen: 0,
        deliveriesAwaitingCashier: 0, returnsToConfirm: 0
      }
    }
  };

  const businessHome: HomeData = {
    ...base,
    functionCode: 'BUSINESS_OFFICER',
    pending: [
      { code: 'OVERDUE_LOANS', label: '3 préstamos en mora en tu cartera', count: 3, severity: 'CRITICAL', route: '/cobranza', query: { filtro: 'vencidas' } }
    ],
    actions: [
      { code: 'NEW_CLIENT', label: 'Nuevo cliente', route: '/clientes', query: { accion: 'nuevo' }, enabled: true, tone: 'primary' }
    ],
    businessOfficer: {
      portfolio: {
        clients: 42, activeLoans: 57,
        balanceByCurrency: [{ currency: 'DOP', amount: '1250325.75' }],
        overdueByCurrency: [{ currency: 'DOP', amount: '48200.00' }],
        overdueLoans: 3, dueToday: 4, pendingApproval: 2, pendingDocuments: 1, readyForDisbursement: 0,
        promisesToday: 1, brokenPromises: 0
      },
      tasks: {
        items: [{ id: 't1', title: 'Visitar a Ana', taskType: 'VISIT', priority: 'HIGH', scheduledFor: '2026-09-18T14:00:00.000Z', clientName: 'Ana Martínez', loanNumber: 'PRE-1', overdue: false }],
        overdueCount: 0, todayCount: 1
      },
      promises: [{ id: 'pr1', clientName: 'Ana Martínez', loanNumber: 'PRE-1', loanId: 'l1', promisedAmount: '2500.00', promisedDate: '2026-09-18', currency: 'DOP' }]
    }
  };

  const generalHome: HomeData = {
    ...base,
    functionCode: 'GENERAL',
    actions: [
      { code: 'NEW_LOAN', label: 'Nuevo préstamo', route: '/prestamos', query: { accion: 'nuevo' }, enabled: true, tone: 'primary' },
      { code: 'REGISTER_PAYMENT', label: 'Registrar pago', route: '/pagos', query: { accion: 'nuevo' }, enabled: true, tone: 'secondary' }
    ]
  };

  let permissions: string[] = [];

  async function mount(home: HomeData, granted: string[] = []): Promise<ComponentFixture<DashboardPage>> {
    permissions = granted;
    await TestBed.configureTestingModule({
      imports: [DashboardPage],
      providers: [
        provideRouter([]),
        {
          provide: DashboardApiService,
          useValue: { dashboard: () => of(dashboard), home: () => of(home) }
        },
        {
          provide: OperationsApiService,
          useValue: { pendingWork: () => of({ operationalDate: '2026-09-18', items: [], total: 0, critical: 0 }) }
        },
        {
          provide: SessionService,
          useValue: {
            session: () => ({
              user: { name: 'María Pérez' },
              organization: { currency: 'DOP', timezone: 'America/Santo_Domingo' }
            }),
            hasPermission: (permission: string) => permissions.includes(permission)
          }
        }
      ]
    }).compileComponents();
    const fixture = TestBed.createComponent(DashboardPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  const text = (fixture: ComponentFixture<DashboardPage>) => fixture.nativeElement.textContent as string;

  beforeEach(() => {
    for (const code of ['CASHIER', 'CASH_OFFICER', 'BUSINESS_OFFICER', 'GENERAL'] as const) {
      localStorage.removeItem(homeLayoutStorageKey(code));
    }
  });

  it('D14-03: un error del resumen no queda como skeleton eterno ni como cero', async () => {
    const fixture = await mount(generalHome, ['loans.view']);
    const api = TestBed.inject(DashboardApiService);
    spyOn(api, 'dashboard').and.returnValue(throwError(() => ({ status: 500 })));
    fixture.componentInstance.load();
    fixture.detectChanges();
    expect(text(fixture)).toContain('No pudimos cargar los indicadores');
    expect(fixture.nativeElement.querySelector('.metric-card.skeleton')).toBeNull();
    expect(text(fixture)).not.toContain('120,000.00');
  });

  it('separa los indicadores por permiso y enlaza al filtro canónico de atrasos', async () => {
    const fixture = await mount(generalHome, ['collections.view']);
    const host = fixture.nativeElement as HTMLElement;
    expect(text(fixture)).toContain('CUOTAS VENCIDAS');
    expect(text(fixture)).not.toContain('CARTERA PENDIENTE');
    expect(text(fixture)).not.toContain('COBRADO ESTE MES');
    expect(text(fixture)).not.toContain('CLIENTES ACTIVOS');
    expect(host.querySelector('.executive-metrics a')?.getAttribute('href')).toBe('/cobranza?filtro=vencidas');
    expect(host.querySelector('.due-card')).toBeNull();
  });

  it('reintenta los indicadores sin recargar los pendientes ni el contexto', async () => {
    const fixture = await mount(generalHome, ['payments.view']);
    const api = TestBed.inject(DashboardApiService);
    const metrics = spyOn(api, 'dashboard').and.returnValues(
      throwError(() => ({ status: 503 })), of(dashboard)
    );
    const home = spyOn(api, 'home').and.callThrough();
    const pending = spyOn(TestBed.inject(OperationsApiService), 'pendingWork').and.callThrough();
    fixture.componentInstance.load();
    fixture.detectChanges();
    expect(text(fixture)).toContain('No pudimos cargar los indicadores');
    (fixture.nativeElement.querySelector('app-empty-state button') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(metrics).toHaveBeenCalledTimes(2);
    expect(home).toHaveBeenCalledTimes(1);
    expect(pending).toHaveBeenCalledTimes(1);
    expect(text(fixture)).toContain('COBRADO ESTE MES');
  });

  it('D14-03: un reload fallido no mantiene el inicio anterior como actual', async () => {
    const fixture = await mount(generalHome, ['loans.view']);
    spyOn(TestBed.inject(DashboardApiService), 'home').and.returnValue(throwError(() => ({ status: 403 })));
    fixture.componentInstance.load();
    fixture.detectChanges();
    expect(text(fixture)).toContain('No pudimos cargar tu inicio');
    expect(text(fixture)).not.toContain('120,000.00');
  });

  it('D14-03: reload cancela lecturas anteriores y no permite que regresen datos obsoletos', async () => {
    const fixture = await mount(generalHome, ['loans.view']);
    const old = new Subject<typeof dashboard>();
    const latest = new Subject<typeof dashboard>();
    spyOn(TestBed.inject(DashboardApiService), 'dashboard').and.returnValues(old, latest);
    fixture.componentInstance.load();
    expect(old.observers.length).toBe(1);
    fixture.componentInstance.load();
    expect(old.observers.length).toBe(0);
    latest.next({ ...dashboard, operationalDate: '2026-10-09' });
    old.next(dashboard);
    expect(fixture.componentInstance.data?.operationalDate).toBe('2026-10-09');
    fixture.destroy();
    expect(latest.observers.length).toBe(0);
  });

  it('un cajero entra a su puesto: quién es, su gaveta, qué hacer, qué le espera y qué hizo', async () => {
    const fixture = await mount(cashierHome, ['payments.create', 'cash.view']);
    const content = text(fixture);
    const host = fixture.nativeElement as HTMLElement;

    // Contexto: nombre y código, sucursal y caja, fecha operativa, jornada.
    expect(content).toContain('María Pérez · CJ-000027');
    expect(content).toContain('Sucursal Principal · Caja 02');
    expect(content).toContain('Fecha operativa:');
    expect(content).toContain('Abierta a las');
    expect(content).not.toContain('CAJ-1');
    expect(content).not.toContain('s1');
    // Gaveta: solo los importes que sirven para operar.
    expect(content).toContain('Saldo inicial');
    expect(content).toContain('20,000.00');
    expect(content).toContain('Cobros en efectivo');
    expect(content).toContain('110,430.50');
    expect(content).toContain('Salidas');
    expect(content).toContain('5,000.00');
    expect(content).toContain('Saldo esperado en gaveta');
    expect(content).toContain('125,430.50');
    expect(content).toContain('12 cobros en efectivo · 1 cobro por otro medio');
    // Acción principal: Registrar pago; secundarias al lado.
    const main = host.querySelector('.main-action') as HTMLAnchorElement;
    expect(main.textContent?.trim()).toBe('Registrar pago');
    expect(main.getAttribute('href')).toBe('/pagos?accion=nuevo');
    const secondary = Array.from(host.querySelectorAll('.secondary-actions a')).map((a) => a.textContent?.trim());
    expect(secondary).toEqual(['Buscar cliente', 'Ver recibos', 'Entregar/recibir efectivo', 'Ver pendientes', 'Cerrar caja']);
    // Pendientes con verbo y enlace directo al hecho.
    const pendingButtons = Array.from(host.querySelectorAll<HTMLAnchorElement>('.pending-item a'));
    expect(pendingButtons.map((a) => a.textContent?.trim())).toEqual(['Recibir', 'Explicar']);
    expect(content).toContain('ENT-000031 · RD$ 5,000.00');
    expect(content).toContain('Urgente');
    expect(pendingButtons[0].getAttribute('href')).toBe('/caja?entrega=d1');
    expect(pendingButtons[1].getAttribute('href')).toBe('/caja?vista=reconciliation&diferencia=x1');
    expect(content).toContain('ENT-000031');
    expect(content).toContain('Un asunto requiere atención.');
    // Actividad reciente con recibo y enlace.
    expect(content).toContain('Pago');
    expect(content).toContain('Juan Pérez');
    expect(content).toContain('REC-000425');
    const receipt = host.querySelector('.activity-link') as HTMLAnchorElement;
    expect(receipt.getAttribute('href')).toBe('/pagos?search=REC-000425');
    // Sin ruido de otras funciones ni personalización.
    expect(content).not.toContain('Estado de cajas');
    expect(content).not.toContain('Mi cartera');
    expect(content).not.toContain('CARTERA PENDIENTE');
    expect(content).not.toContain('Personalizar');
    expect(content).not.toContain('Acciones rápidas');
  });

  it('un cajero sin jornada ve cómo se abre la caja y no se le ofrece cobrar', async () => {
    const waiting: HomeData = {
      ...cashierHome,
      pending: [
        { code: 'DELIVERY_TO_CONFIRM', label: 'Entrega de efectivo de Luis Gómez', count: 1, severity: 'WARNING', route: '/caja', query: { entrega: 'd1' }, actionLabel: 'Recibir', reference: 'ENT-000031', amount: '20000.00', currency: 'DOP' }
      ],
      actions: [
        { code: 'CONFIRM_OPENING', label: 'Abrir caja: confirmar fondo', route: '/caja', query: { entrega: 'd1' }, enabled: true, tone: 'primary' },
        { code: 'VIEW_RECEIPTS', label: 'Ver recibos', route: '/pagos', enabled: true, tone: 'secondary' }
      ],
      cashier: {
        ...cashierHome.cashier!, session: null, state: 'NO_SESSION', recentActivity: [], differences: 0,
        openingDelivery: { id: 'd1', reference: 'ENT-000031', amount: '20000.00', currency: 'DOP', officerName: 'Luis Gómez' }
      }
    };
    const fixture = await mount(waiting, ['payments.create', 'cash.view']);
    const content = text(fixture);
    const host = fixture.nativeElement as HTMLElement;
    expect(content).toContain('Sin jornada');
    expect(content).toContain('Cuenta el efectivo y confírmalo para abrir la caja.');
    expect(content).toContain('Fondo inicial por confirmar: RD$ 20,000.00');
    expect(content).toContain('entregado por Luis Gómez');
    const main = host.querySelector('.main-action') as HTMLAnchorElement;
    expect(main.textContent?.trim()).toBe('Abrir caja: confirmar fondo');
    expect(main.getAttribute('href')).toBe('/caja?entrega=d1');
    expect(content).not.toContain('Registrar pago');
    expect(content).not.toContain('Saldo esperado en gaveta');
  });

  it('un cajero sin caja asignada lee a quién pedirla y no ve importes', async () => {
    const unassigned: HomeData = {
      ...cashierHome, pending: [], actions: [],
      cashier: { ...cashierHome.cashier!, assignment: null, session: null, state: 'NO_ASSIGNMENT', recentActivity: [], differences: 0, openingDelivery: null }
    };
    const fixture = await mount(unassigned, ['payments.create']);
    const content = text(fixture);
    expect(content).toContain('Sin caja asignada');
    expect(content).toContain('Pídele a tu oficial de caja que te asigne una caja.');
    expect(content).toContain('Sin caja asignada no puedes cobrar.');
    expect(fixture.nativeElement.querySelector('.main-action')).toBeNull();
    expect(content).not.toContain('Saldo inicial');
    expect(content).toContain('Todo al día');
  });

  it('listo para cierre: cerrar pasa al frente y el pendiente lo lleva a la jornada', async () => {
    const overdue: HomeData = {
      ...cashierHome,
      pending: [{ code: 'CLOSURE_OVERDUE', label: 'Jornada del 2026-09-17 sin cerrar', count: 1, severity: 'CRITICAL', route: '/caja', query: { sesion: 's1' }, actionLabel: 'Cerrar', reference: 'CAJ-1' }],
      actions: [
        { code: 'CLOSE_SESSION', label: 'Cerrar caja', route: '/caja', query: { sesion: 's1' }, enabled: true, tone: 'primary' },
        { code: 'VIEW_RECEIPTS', label: 'Ver recibos', route: '/pagos', enabled: true, tone: 'secondary' }
      ],
      cashier: { ...cashierHome.cashier!, state: 'CLOSURE_OVERDUE', closurePending: true, session: { ...cashierHome.cashier!.session!, operationalDate: '2026-09-17' } }
    };
    const fixture = await mount(overdue, ['payments.create', 'cash.view']);
    const host = fixture.nativeElement as HTMLElement;
    expect(text(fixture)).toContain('Jornada anterior sin cerrar');
    const main = host.querySelector('.main-action') as HTMLAnchorElement;
    expect(main.textContent?.trim()).toBe('Cerrar caja');
    expect(main.getAttribute('href')).toBe('/caja?sesion=s1');
    expect(text(fixture)).not.toContain('Registrar pago');
    expect((host.querySelector('.pending-item a') as HTMLAnchorElement).textContent?.trim()).toBe('Cerrar');
  });

  it('sin permisos, el servidor no manda acciones y el puesto no inventa ninguna', async () => {
    const readOnly: HomeData = { ...cashierHome, pending: [], actions: [] };
    const fixture = await mount(readOnly, []);
    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('.main-action')).toBeNull();
    expect(host.querySelector('.secondary-actions')).toBeNull();
    expect(host.querySelectorAll('.pending-item').length).toBe(0);
    // La gaveta sí se lee: es su propia jornada.
    expect(text(fixture)).toContain('Saldo esperado en gaveta');
  });

  it('el puesto de caja se acomoda a tableta: gaveta y pendientes se apilan y la acción va ancha', async () => {
    const fixture = await mount(cashierHome, ['payments.create', 'cash.view']);
    const host = fixture.nativeElement as HTMLElement;
    const grid = host.querySelector('.cashier-grid') as HTMLElement;
    const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
    expect(columns).toBe(window.innerWidth > 1100 ? 2 : 1);
    const actions = host.querySelector('.secondary-actions') as HTMLElement;
    expect(getComputedStyle(actions).flexWrap).toBe('wrap');
    const context = host.querySelector('.cashier-context') as HTMLElement;
    expect(getComputedStyle(context).display).toBe('grid');
  });

  it('un oficial de caja ve el estado de cada caja y sus pendientes de aprobación', async () => {
    const fixture = await mount(officerHome, ['cash.view']);
    const content = text(fixture);
    expect(content).toContain('OFICIAL DE CAJA');
    expect(content).toContain('Estado de cajas');
    expect(content).toContain('Caja 01');
    expect(content).toContain('Abierta');
    expect(content).toContain('Cierre por revisar');
    expect(content).toContain('Sin abrir');
    expect(content).toContain('María Pérez');
    expect(content).toContain('1 diferencia de caja sin resolver');
    expect(content).toContain('Mi custodia');
    expect(content).toContain('CUS-1');
    // La acción que no procede explica el motivo real.
    expect(content).toContain('Ya tienes la custodia CUS-1 abierta.');
    expect(content).not.toContain('Mi caja');
    expect(content).not.toContain('Mi cartera');
  });

  it('un oficial de negocios ve su cartera, su mora, promesas y tareas', async () => {
    const fixture = await mount(businessHome, ['clients.create']);
    const content = text(fixture);
    expect(content).toContain('OFICIAL DE NEGOCIOS');
    expect(content).toContain('MI CARTERA');
    expect(content).toContain('1,250,325.75');
    expect(content).toContain('48,200.00');
    expect(content).toContain('3 préstamos con atraso');
    expect(content).toContain('Promesas de hoy');
    expect(content).toContain('Tareas del día');
    expect(content).toContain('Visitar a Ana');
    expect(content).toContain('3 préstamos en mora en tu cartera');
    expect(content).not.toContain('Mi caja');
    expect(content).not.toContain('Estado de cajas');
  });

  it('General no recibe bloques especializados y los indicadores dependen de permisos', async () => {
    const withoutLoans = await mount(generalHome, ['payments.create']);
    let content = text(withoutLoans);
    expect(content).toContain('PANORAMA GENERAL');
    expect(content).not.toContain('Mi caja');
    expect(content).not.toContain('Estado de cajas');
    expect(content).not.toContain('Mi cartera');
    // Sin loans.view no se enseña la cartera de la empresa.
    expect(content).not.toContain('CARTERA PENDIENTE');
    expect(content).not.toContain('Préstamos recientes');
    // Las acciones vienen del servidor, en su propio bloque; el encabezado no las duplica.
    expect(content).toContain('Registrar pago');
    expect(withoutLoans.nativeElement.querySelector('.page-heading .heading-actions a')).toBeNull();

    TestBed.resetTestingModule();
    const withLoans = await mount(generalHome, ['loans.view']);
    content = text(withLoans);
    expect(content).toContain('CARTERA PENDIENTE');
    expect(content).toContain('Préstamos recientes');
  });

  it('un permiso de Caja en un usuario General no le enseña información operativa de Caja', async () => {
    const fixture = await mount(generalHome, ['cash.view', 'cash.sessions.operate', 'loans.view']);
    const content = text(fixture);
    expect(content).not.toContain('Mi caja');
    expect(content).not.toContain('Estado de cajas');
    expect(content).not.toContain('Saldo esperado');
  });

  it('la personalización solo alcanza a los bloques secundarios y se recuerda', async () => {
    const fixture = await mount(officerHome, ['cash.view']);
    const host = fixture.nativeElement as HTMLElement;
    expect(text(fixture)).toContain('Mi custodia');

    (host.querySelector('.page-heading button') as HTMLButtonElement).click();
    fixture.detectChanges();
    const rows = Array.from(host.querySelectorAll('.customize-list li'));
    expect(rows.length).toBe(5);
    // Los fijos no tienen controles.
    expect(rows[0].textContent).toContain('Pendientes');
    expect(rows[0].querySelector('button')).toBeNull();
    expect(rows[1].querySelector('button')).toBeNull();

    (rows[3].querySelector('button[aria-pressed]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(host.querySelector('#custody-title')).toBeNull();
    expect(JSON.parse(localStorage.getItem(homeLayoutStorageKey('CASH_OFFICER'))!)).toEqual({
      order: ['custody', 'counters'], hidden: ['custody']
    });
    // Los fijos siguen ahí.
    expect(text(fixture)).toContain('Estado de cajas');
    expect(text(fixture)).toContain('Acciones rápidas');
  });

  it('en pantalla estrecha los bloques van en una columna y las acciones se envuelven', async () => {
    const fixture = await mount(officerHome, ['cash.view']);
    const host = fixture.nativeElement as HTMLElement;
    expect(getComputedStyle(host).display).toBe('grid');
    expect(getComputedStyle(host).gridTemplateColumns.split(' ').length).toBe(1);
    const row = host.querySelector('.home-actions-row') as HTMLElement;
    expect(getComputedStyle(row).flexWrap).toBe('wrap');
    const table = host.querySelector('.register-list');
    expect(table).toBeTruthy();
  });

  it('si el inicio no carga, se explica y se puede reintentar', async () => {
    permissions = [];
    await TestBed.configureTestingModule({
      imports: [DashboardPage],
      providers: [
        provideRouter([]),
        { provide: DashboardApiService, useValue: { dashboard: () => of(dashboard), home: () => throwError(() => ({ status: 500 })) } },
        { provide: OperationsApiService, useValue: { pendingWork: () => of(null) } },
        { provide: SessionService, useValue: { session: () => ({ user: { name: 'Ana' }, organization: { currency: 'DOP' } }), hasPermission: () => false } }
      ]
    }).compileComponents();
    const fixture = TestBed.createComponent(DashboardPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(text(fixture)).toContain('No pudimos cargar tu inicio');
    expect(text(fixture)).toContain('Intentar de nuevo');
  });

  it('14.1: el progreso consume el porcentaje de capital del backend, no el cobro bruto', async () => {
    const fixture = await mount(generalHome, ['loans.view']);
    expect(fixture.componentInstance.progress(dashboard.recentLoans[0]!)).toBe(25);
    expect(text(fixture)).toContain('Capital amortizado');
    expect(text(fixture)).toContain('25 %');
  });

  it('14.1: conserva 99.6 y 99.9999 sin afirmar amortización completa', async () => {
    const fixture = await mount(generalHome, ['loans.view']);
    const response = spyOn(TestBed.inject(DashboardApiService), 'dashboard');
    for (const value of [99.6, 99.9999]) {
      const loan = { ...dashboard.recentLoans[0]!, capitalRepayment: { ...dashboard.recentLoans[0]!.capitalRepayment, percentage: value } };
      response.and.returnValue(of({ ...dashboard, recentLoans: [loan] }));
      fixture.componentInstance.load();
      fixture.changeDetectorRef.markForCheck();
      fixture.detectChanges();
      expect(fixture.componentInstance.progress(loan)).toBe(value);
      expect(text(fixture)).toContain(`${value} %`);
      expect(text(fixture)).not.toContain('100 %');
      const bar = fixture.nativeElement.querySelector('[role="progressbar"]') as HTMLElement;
      expect(bar.getAttribute('aria-valuenow')).toBe(String(value));
      expect(bar.getAttribute('aria-label')).toBe('Capital amortizado');
    }
  });

  it('14.1: sin base/desembolso muestra No disponible, sin barra ni 0% ficticio', async () => {
    const fixture = await mount(generalHome, ['loans.view']);
    const response = spyOn(TestBed.inject(DashboardApiService), 'dashboard');
    for (const state of ['UNDISBURSED', 'INVALID_BASE'] as const) {
      const loan = { ...dashboard.recentLoans[0]!, capitalRepayment: { ...dashboard.recentLoans[0]!.capitalRepayment, percentage: null, state } };
      response.and.returnValue(of({ ...dashboard, recentLoans: [loan] }));
      fixture.componentInstance.load();
      fixture.changeDetectorRef.markForCheck();
      fixture.detectChanges();
      expect(text(fixture)).toContain('No disponible');
      expect(text(fixture)).not.toContain('0 %');
      expect(fixture.nativeElement.querySelector('[role="progressbar"]')).toBeNull();
    }
  });

  it('14.1: anomalía no se convierte en 100% mediante un límite visual', async () => {
    const fixture = await mount(generalHome, ['loans.view']);
    const response = spyOn(TestBed.inject(DashboardApiService), 'dashboard');
    const loan = { ...dashboard.recentLoans[0]!, capitalRepayment: { ...dashboard.recentLoans[0]!.capitalRepayment, percentage: 125, state: 'INCONSISTENT' as const } };
    response.and.returnValue(of({ ...dashboard, recentLoans: [loan] }));
    fixture.componentInstance.load();
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    expect(text(fixture)).toContain('Datos inconsistentes');
    expect(fixture.nativeElement.querySelector('[role="progressbar"]')).toBeNull();
    expect(fixture.componentInstance.progress(loan)).toBeNull();
  });

  it('14.1: un préstamo cerrado conserva el porcentaje autorizado, sin inferir 100%', async () => {
    const fixture = await mount(generalHome, ['loans.view']);
    const loan = { ...dashboard.recentLoans[0]!, status: 'CANCELED' };
    expect(fixture.componentInstance.progress(loan)).toBe(25);
  });

  it('abre el detalle del préstamo reciente con clic y teclado', async () => {
    const fixture = await mount(generalHome, ['loans.view']);
    const router = TestBed.inject(Router);
    const navigate = spyOn(router, 'navigate').and.resolveTo(true);

    const row = fixture.nativeElement.querySelector('.loan-row') as HTMLTableRowElement;
    expect(row.getAttribute('role')).toBe('link');
    row.click();
    expect(navigate).toHaveBeenCalledWith(['/prestamos', '4b3f1d6b-41bd-4e22-9ae0-df9694695d80']);

    navigate.calls.reset();
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(navigate).toHaveBeenCalled();

    navigate.calls.reset();
    const action = document.createElement('button');
    row.firstElementChild?.appendChild(action);
    action.click();
    expect(navigate).not.toHaveBeenCalled();
  });
});

import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { CashOverviewComponent } from './cash-overview.component';
import { CashSessionDetailDialogComponent } from './cash-session-detail-dialog.component';
import { CashSessionWorkflowFacade } from '../application/cash-session-workflow.facade';
import { CashOverviewFacade } from '../application/cash-overview.facade';
import { CashApiService } from '../data-access/cash-api.service';
import { OrganizationApiService } from '../../organization/data-access/organization-api.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { ConfirmationService, type ConfirmationOptions } from '../../../core/confirmation.service';
import type { CashDeclarationLineForm } from '../domain/cash-page.types';
import type { CashDifference, CashFundDelivery, CashSession, CashSessionDetail } from '../models/cash.models';

/**
 * La jornada del cajero en pantalla: apertura con la caja, la sucursal y el
 * fondo entregado; cuenta de la gaveta durante el día; lista previa al
 * cierre que bloquea de verdad; conteo en vivo; maker-checker en la
 * diferencia; resultado con siguiente paso; y un solo envío por doble clic.
 */
describe('jornada del cajero · pantallas', () => {
  const session = (patch: Partial<CashSession> = {}): CashSession => ({
    id: 'session-1', sessionCode: 'CAJ-000017', branchId: 'b1', branchName: 'Sucursal Principal',
    cashRegisterId: 'r1', cashRegisterName: 'Caja 02', responsibleUserId: 'cashier-1', responsibleUser: 'María Pérez',
    currency: 'DOP', operationalDate: '2026-09-18', openingAmount: 20000, openedAt: '2026-09-18T12:03:00.000Z', status: 'OPEN', ...patch
  });
  const detail = (): CashSessionDetail => ({
    session: { ...session(), lastActivityAt: '2026-09-18T15:00:00.000Z' },
    summary: [{
      code: 'CASH', name: 'Efectivo', paymentCount: 1, expectedAmount: 23500, paymentAmount: 4000,
      openingAmount: 20000, movementAmount: -500, custodyAmount: 0,
      requiresReference: false, requiresEvidence: false, requiresBankReconciliation: false
    }],
    payments: [],
    movements: [{
      id: 'm1', movementType: 'AUTHORIZED_EXPENSE', direction: 'OUTFLOW', category: 'Mensajería', amount: 500, currency: 'DOP',
      status: 'POSTED', reason: 'Envío', createdBy: 'María Pérez', createdAt: '2026-09-18T14:00:00.000Z'
    } as CashSessionDetail['movements'][number]],
    denominationInventory: [], closures: [], evidence: [], limitExceptions: []
  } as unknown as CashSessionDetail);
  const delivery = (patch: Partial<CashFundDelivery> = {}): CashFundDelivery => ({
    id: 'd1', branchId: 'b1', branchName: 'Sucursal Principal', custodyId: 'c1', cashSessionId: 'session-1', cashRegisterId: 'r1',
    cashRegisterName: 'Caja 02', officerUserId: 'o1', officerName: 'Luis Gómez', cashierUserId: 'cashier-1', cashierName: 'María Pérez',
    currency: 'DOP', deliveryType: 'OPENING', direction: 'OFFICER_TO_CASHIER', amount: 20000, deliveryCode: 'ENT-000031',
    status: 'PENDING_CONFIRMATION', reason: 'Fondo inicial', registeredAt: '2026-09-18T11:50:00.000Z', ...patch
  });
  const cashLine = (quantities: number[] = [0, 0, 0]): CashDeclarationLineForm => ({
    method: 'CASH', declaredAmount: 0, reference: '', evidenceUrls: [], requiresReference: false, requiresEvidence: false, uploading: false,
    denominationLines: [
      { denominationId: 'a', faceValue: 2000, kind: 'BILL', quantity: quantities[0] },
      { denominationId: 'b', faceValue: 1000, kind: 'BILL', quantity: quantities[1] },
      { denominationId: 'c', faceValue: 500, kind: 'BILL', quantity: quantities[2] }
    ]
  });

  async function overview(inputs: Record<string, unknown>) {
    await TestBed.configureTestingModule({ imports: [CashOverviewComponent] }).compileComponents();
    const fixture = TestBed.createComponent(CashOverviewComponent);
    const base: Record<string, unknown> = {
      view: 'operation', isOwner: false, canManage: false, canCreatePayments: true, currentUserId: 'cashier-1', canOpen: false,
      loading: false, loadingSessions: false, error: '', summary: null, summaryDate: '2026-09-18', sessions: [], activeSessionDetail: null,
      registers: [], statusFilter: '', canCreateMovements: true, canOperateSessions: true, canRequestTransfers: false, canRequestAudits: false,
      operationalDate: '2026-09-18', ...inputs
    };
    for (const [key, value] of Object.entries(base)) fixture.componentRef.setInput(key, value);
    fixture.detectChanges();
    return fixture;
  }

  it('apertura normal: caja, sucursal, fecha y fondo entregado, con «Abrir caja» como paso concreto', async () => {
    const fixture = await overview({
      assignedRegister: { name: 'Caja 02', code: 'CAJA-02', branchName: 'Sucursal Principal' },
      sessions: [session({ status: 'PENDING_FUNDING' })],
      pendingDeliveries: [delivery()]
    });
    const confirm = jasmine.createSpy('confirm');
    fixture.componentInstance.deliveryConfirmRequested.subscribe(confirm);
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Caja asignada');
    expect(text).toContain('Caja 02');
    expect(text).toContain('Sucursal Principal');
    expect(text).toContain('Fecha operativa');
    expect(text).toContain('Fondo entregado');
    expect(text).toContain('RD$ 20,000.00');
    expect(text).toContain('Paso 1 de 1');
    expect(text).toContain('ENT-000031');
    const button = fixture.nativeElement.querySelector('.opening-action') as HTMLButtonElement;
    expect(button.textContent?.trim()).toBe('Abrir caja: confirmar fondo');
    button.click();
    expect(confirm).toHaveBeenCalledOnceWith('d1');
    // Sin apertura directa: la caja abre confirmando la entrega, no con un botón de abrir jornada.
    expect(text).not.toContain('Abrir jornada');
    expect(text).not.toContain('Cerrar caja');
  });

  it('con caja asignada y sin entrega todavía, dice qué se espera y de quién', async () => {
    const fixture = await overview({ assignedRegister: { name: 'Caja 02', code: 'CAJA-02', branchName: 'Sucursal Principal' }, pendingDeliveries: [] });
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Pendiente de entrega');
    expect(text).toContain('Tu oficial de caja registra la entrega del fondo inicial.');
    expect(fixture.nativeElement.querySelector('.opening-action')).toBeNull();
  });

  it('sin caja asignada lo dice y no ofrece abrir', async () => {
    const fixture = await overview({ assignedRegister: null, pendingDeliveries: [] });
    expect(fixture.nativeElement.querySelector('.cash-opening')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Sin jornada abierta');
  });

  it('durante la jornada: saldo inicial + entradas − salidas = saldo esperado, sin contabilidad', async () => {
    const fixture = await overview({ sessions: [session()], activeSessionDetail: detail() });
    const equation = fixture.nativeElement.querySelector('.cash-equation') as HTMLElement;
    expect(equation).toBeTruthy();
    const text = equation.textContent as string;
    expect(text).toContain('SALDO INICIAL');
    expect(text).toContain('RD$ 20,000.00');
    expect(text).toContain('ENTRADAS');
    expect(text).toContain('RD$ 4,000.00');
    expect(text).toContain('SALIDAS');
    expect(text).toContain('RD$ 500.00');
    expect(text).toContain('SALDO ESPERADO');
    expect(text).toContain('RD$ 23,500.00');
    expect(fixture.nativeElement.textContent).not.toMatch(/GL|asiento|cuenta contable/i);
    expect(fixture.nativeElement.querySelector('.cash-opening')).toBeNull();
  });

  async function dialog(inputs: Record<string, unknown>) {
    await TestBed.configureTestingModule({ imports: [CashSessionDetailDialogComponent] }).compileComponents();
    const fixture = TestBed.createComponent(CashSessionDetailDialogComponent);
    const base: Record<string, unknown> = {
      detail: detail(), declarationLines: [cashLine()], declarationObservations: '', saving: false, declarationUploading: false,
      modalError: '', canSubmit: true, canReview: false, canApprove: false, canClose: false, canReopen: false, canAddMovement: false,
      canReverseMovement: false, ownerResponsible: false, currentUserId: 'cashier-1', pendingDeliveries: [], pendingDifferences: [], ...inputs
    };
    for (const [key, value] of Object.entries(base)) fixture.componentRef.setInput(key, value);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }
  const submitButton = (fixture: { nativeElement: HTMLElement }) =>
    fixture.nativeElement.querySelector('.declaration form .action-row button') as HTMLButtonElement;

  it('un cierre aprobado con efectivo pendiente no permite cierre definitivo y ofrece devolución', async () => {
    const d = detail();
    d.session.status = 'APPROVED';
    const fixture = await dialog({ detail: {...d, handoff: {
      amountDue: 4000, officerName: 'Luis Gómez', custodyStatus: 'OPEN', pendingDelivery: null
    }}, canSubmit: false, canClose: true, canReturn: true });
    const buttons = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('button'));
    const close = buttons.find(b => b.textContent?.trim() === 'Cierre definitivo');
    const handoff = buttons.find(b => b.textContent?.trim() === 'Devolver efectivo al oficial');
    expect(close?.disabled).toBeTrue();
    expect(handoff).toBeDefined();
    const requested = jasmine.createSpy('return');
    fixture.componentInstance.returnRequested.subscribe(requested);
    handoff?.click();
    expect(requested).toHaveBeenCalled();
    fixture.componentRef.setInput('detail', {...d, handoff: {amountDue: 0, officerName: 'Luis Gómez', custodyStatus: 'OPEN', pendingDelivery: null}});
    fixture.detectChanges();
    expect(close?.disabled).toBeFalse();
  });

  it('el cajero puede pedir cancelar su devolución pendiente sin permiso general de traspaso', async () => {
    const d = detail();
    d.session.status = 'APPROVED';
    const fixture = await dialog({ detail: {...d, handoff: {
      amountDue: 4000, officerName: 'Oficial', custodyStatus: 'OPEN',
      pendingDelivery: {id: 'return-1', direction: 'CASHIER_TO_OFFICER',
        officerUserId: 'officer-1', cashierUserId: 'cashier-1', registeredByUserId: 'cashier-1'}
    }}, canSubmit: false, canCancelReturn: true, canClose: true, canReopen: true });
    const buttons = () => Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('button'));
    const cancelled = jasmine.createSpy('cancelled');
    fixture.componentInstance.cancelPendingReturnRequested.subscribe(cancelled);
    expect(buttons().find(b => b.textContent?.trim() === 'Cierre definitivo')?.disabled).toBeTrue();
    expect(buttons().some(b => b.textContent?.trim() === 'Reabrir jornada')).toBeFalse();
    buttons().find(b => b.textContent?.trim() === 'Cancelar devolución pendiente')?.click();
    expect(cancelled).toHaveBeenCalledWith('return-1');
    fixture.componentRef.setInput('currentUserId', 'other');
    fixture.detectChanges();
    expect(buttons().some(b => b.textContent?.trim() === 'Cancelar devolución pendiente')).toBeFalse();
  });

  it('la custodia original de una devolución se abre solo para revisión autorizada', async () => {
    const d = detail();
    d.session.status = 'APPROVED';
    const fixture = await dialog({ detail: {...d, handoff: {
      amountDue: 4000, officerName: 'Oficial', custodyId: 'custody-1', custodyStatus: 'SUBMITTED',
      pendingDelivery: null
    }}, canSubmit: false, canReviewHandoffCustody: true, canClose: true });
    const review = jasmine.createSpy('review');
    fixture.componentInstance.handoffCustodyRequested.subscribe(review);
    const buttons = () => Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('button'));
    buttons().find(b => b.textContent?.trim() === 'Revisar custodia original')?.click();
    expect(review).toHaveBeenCalledWith('custody-1');
    fixture.componentRef.setInput('canReviewHandoffCustody', false);
    fixture.detectChanges();
    expect(buttons().some(b => b.textContent?.trim() === 'Revisar custodia original')).toBeFalse();
  });

  it('cierre limpio: lista en orden, conteo que cuadra y envío a revisión sin aviso de diferencia', async () => {
    const fixture = await dialog({ declarationLines: [cashLine([10, 3, 1])] });
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('No hay entregas pendientes');
    expect(text).toContain('No hay devoluciones sin confirmar');
    expect(text).toContain('No hay diferencias por explicar');
    expect(fixture.nativeElement.querySelectorAll('.closure-checklist li.ok').length).toBe(3);
    expect(fixture.nativeElement.querySelector('.closure-blocked')).toBeNull();
    // Ecuación también dentro del detalle.
    expect(text).toContain('Saldo esperado');
    expect(text).toContain('RD$ 23,500.00');
    const total = fixture.nativeElement.querySelector('.declaration-total') as HTMLElement;
    expect(total.getAttribute('data-kind')).toBe('BALANCED');
    expect(total.textContent).toContain('Sin diferencia');
    expect(fixture.nativeElement.querySelector('.maker-checker')).toBeNull();
    expect(submitButton(fixture).disabled).toBeFalse();
    expect(submitButton(fixture).textContent?.trim()).toBe('Enviar cierre a revisión');
  });

  it('entrega pendiente: la lista la marca, explica qué falta y bloquea el envío con su acción', async () => {
    const fixture = await dialog({ pendingDeliveries: [delivery({ deliveryType: 'ADDITIONAL', amount: 5000 })] });
    const confirm = jasmine.createSpy('confirm');
    fixture.componentInstance.deliveryConfirmRequested.subscribe(confirm);
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Hay una entrega de efectivo sin confirmar');
    expect(text).toContain('ENT-000031 · RD$ 5,000.00 de Luis Gómez');
    expect(text).toContain('No se puede cerrar hasta resolver:');
    expect(submitButton(fixture).disabled).toBeTrue();
    const action = fixture.nativeElement.querySelector('.closure-checklist li.warn .button') as HTMLButtonElement;
    expect(action.textContent?.trim()).toBe('Confirmar entrega');
    action.click();
    expect(confirm).toHaveBeenCalledOnceWith('d1');
  });

  it('conteo: 2000 × …, 1000 × …, 500 × … actualizan contado, declarado y diferencia en tiempo real', async () => {
    const line = cashLine([10, 3, 0]);
    const fixture = await dialog({ declarationLines: [line] });
    const grid = fixture.nativeElement.querySelector('app-cash-denomination-grid') as HTMLElement;
    expect(grid.textContent).toContain('2,000');
    expect(grid.textContent).toContain('1,000');
    expect(grid.textContent).toContain('500');
    expect(grid.textContent).toContain('Total contado');
    expect(grid.textContent).toContain('RD$ 23,000.00');
    const figures = grid.querySelector('app-cash-count-summary')!;
    expect(figures.querySelector('dt')?.textContent).toBe('Esperado');
    expect(figures.querySelector('dd')?.textContent).toBe('RD$ 23,500.00');
    expect(figures.querySelector('[data-kind="SHORTAGE"] dt')?.textContent).toBe('Faltante');
    expect(figures.querySelector('[data-kind="SHORTAGE"] dd')?.textContent).toBe('RD$ 500.00');
    const total = fixture.nativeElement.querySelector('.declaration-total') as HTMLElement;
    expect(total.getAttribute('data-kind')).toBe('SHORTAGE');

    // Se teclea un billete más de 500 y todo cuadra sin pulsar nada más.
    const inputs = grid.querySelectorAll<HTMLInputElement>('input[type="number"]');
    inputs[2].value = '1';
    inputs[2].dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(line.declaredAmount).toBe(23500);
    expect(grid.textContent).toContain('Cuadra');
    expect((fixture.nativeElement.querySelector('.declaration-total') as HTMLElement).getAttribute('data-kind')).toBe('BALANCED');
  });

  it('cierre con diferencia: esperado, contado y diferencia claros; requiere revisión del Oficial (maker-checker)', async () => {
    const fixture = await dialog({ declarationLines: [cashLine([10, 3, 0])] });
    const total = fixture.nativeElement.querySelector('.declaration-total') as HTMLElement;
    expect(total.textContent).toContain('Esperado');
    expect(total.textContent).toContain('RD$ 23,500.00');
    expect(total.textContent).toContain('Contado');
    expect(total.textContent).toContain('RD$ 23,000.00');
    expect(total.textContent).toContain('Diferencia');
    expect(total.textContent).toContain('RD$ -500.00');
    expect(total.querySelector('.maker-checker')?.textContent).toContain('Esta diferencia requiere revisión del Oficial de caja.');
    expect(submitButton(fixture).textContent?.trim()).toBe('Enviar a revisión');
    // El cajero no aprueba: no hay botón de aprobar en su pie aunque falte.
    expect(fixture.nativeElement.textContent).not.toContain('Aprobar cierre');
  });

  it('una diferencia propia por explicar se enseña con acción y no impide declarar', async () => {
    const fixture = await dialog({
      declarationLines: [cashLine([10, 3, 1])],
      pendingDifferences: [{ id: 'x1', status: 'PENDING_EXPLANATION', amount: '500.00', currency: 'DOP', responsibleUserId: 'cashier-1' } as CashDifference]
    });
    const review = jasmine.createSpy('review');
    fixture.componentInstance.differenceRequested.subscribe(review);
    expect(fixture.nativeElement.textContent).toContain('Existe una diferencia de RD$ 500.00 por explicar');
    expect(fixture.nativeElement.querySelector('.closure-blocked')).toBeNull();
    expect(submitButton(fixture).disabled).toBeFalse();
    (fixture.nativeElement.querySelector('.closure-checklist li.warn .button') as HTMLButtonElement).click();
    expect(review).toHaveBeenCalledOnceWith('x1');
  });

  it('cierre exitoso: hora, saldo final, diferencia final y referencia, con «Ver resumen de jornada»', async () => {
    const fixture = await dialog({
      closureResult: { closedDirectly: false, at: '2026-09-18T21:05:00.000Z', declaredTotal: 23000, differenceTotal: -500, reference: 'CAJ-000017 · declaración 1', currency: 'DOP' }
    });
    const result = fixture.nativeElement.querySelector('.closure-result') as HTMLElement;
    expect(result.textContent).toContain('CIERRE ENVIADO A REVISIÓN');
    expect(result.textContent).toContain('Hora');
    expect(result.textContent).toContain('Saldo final declarado');
    expect(result.textContent).toContain('RD$ 23,000.00');
    expect(result.textContent).toContain('Diferencia final');
    expect(result.textContent).toContain('RD$ -500.00');
    expect(result.textContent).toContain('CAJ-000017 · declaración 1');
    expect(result.textContent).toContain('decidirá sobre la diferencia');
    expect(Array.from(result.querySelectorAll('button')).map((b) => b.textContent?.trim())).toEqual(['Ver resumen de jornada', 'Cerrar']);
    // Ya enviado: no se vuelve a declarar.
    expect(fixture.nativeElement.querySelector('.declaration')).toBeNull();
  });

  it('responsive: conteo, lista y totales se acomodan en pantalla estrecha', async () => {
    const fixture = await dialog({ declarationLines: [cashLine([10, 3, 0])] });
    const grid = fixture.nativeElement.querySelector('.denomination-grid') as HTMLElement;
    expect(getComputedStyle(grid).overflowX).toBe('auto');
    const total = fixture.nativeElement.querySelector('.declaration-total') as HTMLElement;
    expect(getComputedStyle(total).display).toBe('grid');
    const checklist = fixture.nativeElement.querySelector('.closure-checklist li') as HTMLElement;
    expect(getComputedStyle(checklist).display).toBe('grid');
  });

  it('doble envío: un segundo intento mientras se confirma o se procesa no manda otro cierre', async () => {
    let resolveAsk: (value: boolean) => void = () => undefined;
    const ask = jasmine.createSpy('ask').and.callFake((_options: ConfirmationOptions) => new Promise<boolean>((resolve) => { resolveAsk = resolve; }));
    const submitCashSession = jasmine.createSpy('submit').and.returnValue(of({ revision: 1, declaredTotal: '23500.00', differenceTotal: '0.00', submittedAt: '2026-09-18T21:05:00Z' }));
    TestBed.configureTestingModule({
      providers: [
        CashOverviewFacade, CashSessionWorkflowFacade,
        {
          provide: CashApiService,
          useValue: {
            submitCashSession, cashSessionDetail: () => of(detail()), cashDifferences: () => of([]),
            cashSessions: () => of({ items: [], pagination: { page: 1, limit: 50, total: 0, totalPages: 1 } }),
            cashDailySummary: () => of(null), cashRegisters: () => of([]), cashDenominations: () => of([])
          }
        },
        { provide: OrganizationApiService, useValue: { branchContext: () => of({ branchId: 'b1', canViewAll: false, branches: [] }) } },
        { provide: SessionService, useValue: { session: () => ({ role: 'CUSTOM', user: { id: 'cashier-1' }, organization: { currency: 'DOP' } }), hasPermission: () => true, canWriteModule: () => true } },
        { provide: ToastService, useValue: { success: jasmine.createSpy('success') } },
        { provide: BrowserFileService, useValue: {} },
        { provide: ConfirmationService, useValue: { ask } }
      ]
    });
    const workflow = TestBed.inject(CashSessionWorkflowFacade);
    workflow.detail = detail();
    workflow.declarationLines = [{ ...cashLine([10, 3, 1]), declaredAmount: 23500 }];

    const first = workflow.submitDetail();
    const second = workflow.submitDetail();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(workflow.confirming).toBeTrue();
    resolveAsk(true);
    await Promise.all([first, second]);
    expect(submitCashSession).toHaveBeenCalledTimes(1);
    const body = submitCashSession.calls.mostRecent().args[1] as { idempotencyKey: string; declarations: { declaredAmount: number }[] };
    expect(typeof body.idempotencyKey).toBe('string');
    expect(body.declarations[0].declaredAmount).toBe(23500);
    expect(workflow.closureResult?.reference).toBe('CAJ-000017 · declaración 1');
    expect(workflow.closureResult?.differenceTotal).toBe(0);
    // Confirmación con nombre y apellido: envío a revisión, no un «¿estás seguro?».
    const options = ask.calls.mostRecent().args[0] as ConfirmationOptions;
    expect(options.title).toBe('Enviar el cierre a revisión');
    expect(options.confirmLabel).toBe('Enviar a revisión');
    expect(options.summary?.find((row) => row.label === 'Diferencia total')?.value).toBe('Sin diferencia');
  });
});

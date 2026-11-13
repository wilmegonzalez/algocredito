import { ChangeDetectorRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { BranchSelectionService } from '../../core/branch-selection.service';
import { ConfirmationService } from '../../core/confirmation.service';
import { SessionService } from '../../core/session.service';
import { ToastService } from '../../core/toast.service';
import { AccountsApi } from './accounts-api.service';
import type { AutoDebitException, AutoDebitExceptionDetail, AutoDebitExceptionPage } from './accounts.models';
import { AutoDebitExceptionsComponent } from './components/autodebit-exceptions.component';

/**
 * Bandeja de excepciones de débitos automáticos: consulta, filtra, explica el
 * motivo y registra observaciones. Nunca reintenta, cobra ni cambia el estado
 * de una ejecución; la recuperación es el enlace al cobro canónico de Pagos.
 */
function item(overrides: Partial<AutoDebitException> = {}): AutoDebitException {
  return { id: 'x-1', mandateId: 'm-1', loanId: 'loan-1', loanNumber: 'PRE-2026-000010', accountId: 'acc-1',
    accountNumber: 'AHO-2026-000001', clientId: 'c-1', holderName: 'Ana Díaz', branchId: 'b-1', branchName: 'Principal',
    obligationDueDate: '2026-10-22', scheduledFor: '2026-10-22', status: 'FAILED', attempts: 3, maxAttempts: 3,
    nextAttemptAt: null, lastOutcome: 'TECHNICAL_ERROR', lastDetail: null, receiptNumber: null, voucherNumber: null, amount: null,
    currency: 'DOP', updatedAt: '2026-10-22T13:00:00Z', completedAt: null, obligationState: 'PENDING', openAlertId: 'al-1',
    openAlertStatus: 'OPEN', situation: 'FAILED', requiresAttention: true,
    failure: { failureClass: 'TECHNICAL', title: 'Conflicto entre procesos simultáneos', transient: true,
      explanation: 'Dos procesos intentaron usar el mismo préstamo o cuenta a la vez. No se movió dinero.' },
    nextStep: { kind: 'COLLECT_MANUALLY', message: 'No habrá más intentos automáticos. Cobra la cuota desde Pagos.' }, ...overrides };
}
const summary = { attention: 1, failed: 1, rescheduled: 2, pending: 0, completed: 5 };
const page = (items: AutoDebitException[]): AutoDebitExceptionPage => ({ items, total: items.length, page: 1, pageSize: 20, summary });
function detail(overrides: Partial<AutoDebitExceptionDetail> = {}): AutoDebitExceptionDetail {
  return { ...item(), attemptHistory: [{ attemptNo: 1, outcome: 'TECHNICAL_ERROR', amountDue: null, available: null, detail: null,
    attemptedAt: '2026-10-22T13:00:00Z', failure: item().failure }],
    alerts: [{ id: 'al-1', kind: 'RETRIES_EXHAUSTED', status: 'OPEN', resolution: null, version: 1,
      lastRaisedAt: '2026-10-22T13:30:00Z', resolvedAt: null, resolutionNote: null }],
    notes: [], capabilities: { canNote: true, canCollect: true }, ...overrides };
}

describe('Cuentas de Clientes — excepciones de débitos automáticos', () => {
  let api: jasmine.SpyObj<AccountsApi>;
  let paymentsAllowed = true;
  const confirmation={askReason:jasmine.createSpy('askReason')};
  const toast = { success: jasmine.createSpy('success'), error: jasmine.createSpy('error'), info: jasmine.createSpy('info') };
  const branches = { context: signal<any>({ branches: [{ id: 'b-1', code: 'P', name: 'Principal', isMain: true },
    { id: 'b-2', code: 'N', name: 'Norte', isMain: false }] }) };

  beforeEach(() => {
    paymentsAllowed = true;confirmation.askReason.calls.reset();confirmation.askReason.and.resolveTo('Fondos verificados');
    api = jasmine.createSpyObj<AccountsApi>('AccountsApi', ['autoDebitExceptions', 'autoDebitException', 'addAutoDebitExceptionNote','retryAutoDebit']);
    api.autoDebitExceptions.and.returnValue(of(page([item(), item({ id: 'x-2', status: 'RETRY_PENDING', situation: 'RESCHEDULED',
      attempts: 1, nextAttemptAt: '2026-10-22T14:00:00Z', requiresAttention: false, openAlertId: null, openAlertStatus: null,
      failure: { failureClass: 'BUSINESS', title: 'Fondos insuficientes', transient: true, explanation: 'Sin saldo.' },
      nextStep: { kind: 'WAIT', message: 'Se reintentará automáticamente.' } })])));
    api.autoDebitException.and.returnValue(of(detail()));
    toast.success.calls.reset();
    TestBed.configureTestingModule({ imports: [AutoDebitExceptionsComponent], providers: [provideRouter([]),
      { provide: ConfirmationService, useValue:confirmation },
      { provide: SessionService, useValue: { hasPermission: () => paymentsAllowed } },
      { provide: AccountsApi, useValue: api }, { provide: ToastService, useValue: toast },
      { provide: BranchSelectionService, useValue: branches }] });
  });
  function mount() { const f = TestBed.createComponent(AutoDebitExceptionsComponent); f.detectChanges(); return f; }
  const refresh = (f: { componentRef: { injector: { get(token: unknown): unknown } }; detectChanges(): void }) => {
    (f.componentRef.injector.get(ChangeDetectorRef) as ChangeDetectorRef).markForCheck(); f.detectChanges();
  };
  const testid = (f: { nativeElement: HTMLElement }, id: string) => f.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

  it('lista lo que requiere atención con motivo, clase, intentos y estado de la cuota, sin códigos SQL', () => {
    const f = mount();
    expect(api.autoDebitExceptions).toHaveBeenCalledWith(jasmine.objectContaining({ view: 'ATTENTION', page: 1, pageSize: 20 }));
    const text = f.nativeElement.textContent as string;
    expect(text).toContain('Conflicto entre procesos simultáneos');
    expect(text).toContain('Falla técnica');
    expect(text).toContain('Motivo del cliente');
    expect(text).toContain('3 de 3');
    expect(text).toContain('Cuota pendiente');
    expect(text).toContain('Requiere atención');
    expect(text).not.toMatch(/40P01|55P03|SQLSTATE|deadlock/i);
    expect(text).not.toMatch(/Reintentar|Cobrar ahora|Marcar como cobrad/);
    expect(testid(f, 'exceptions-view-RESCHEDULED')!.textContent).toContain('2');
  });

  it('filtra por vista, sucursal, búsqueda y período desde la primera página', () => {
    const f = mount(); const c = f.componentInstance;
    testid(f, 'exceptions-view-FAILED')!.click();
    expect(api.autoDebitExceptions).toHaveBeenCalledWith(jasmine.objectContaining({ view: 'FAILED', page: 1 }));
    c.branchId = 'b-2'; c.search = ' PRE-2026 '; c.from = '2026-10-01'; c.to = '2026-10-31'; c.page = 3;
    c.applyFilters();
    expect(api.autoDebitExceptions).toHaveBeenCalledWith({ view: 'FAILED', page: 1, pageSize: 20, branchId: 'b-2', search: 'PRE-2026',
      from: '2026-10-01', to: '2026-10-31' });
    refresh(f);
    expect(f.nativeElement.querySelector('select[name="branchId"]')).not.toBeNull();
  });

  it('un período invertido no consulta y lo explica', () => {
    const f = mount(); const c = f.componentInstance;
    api.autoDebitExceptions.calls.reset();
    c.from = '2026-11-01'; c.to = '2026-10-01'; c.applyFilters(); refresh(f);
    expect(api.autoDebitExceptions).not.toHaveBeenCalled();
    expect(f.nativeElement.textContent).toContain('La fecha inicial es posterior a la final.');
  });

  it('distingue carga, vacío y error HTTP', () => {
    const pending = new Subject<AutoDebitExceptionPage>();
    api.autoDebitExceptions.and.returnValue(pending);
    const f = mount();
    expect(testid(f, 'exceptions-loading')).not.toBeNull();
    expect(testid(f, 'exceptions-empty')).toBeNull();
    pending.next(page([])); pending.complete(); refresh(f);
    expect(testid(f, 'exceptions-empty')!.textContent).toContain('Ningún débito automático requiere atención.');
    api.autoDebitExceptions.and.returnValue(throwError(() => ({ status: 500, error: { message: 'Falla' } })));
    f.componentInstance.load(); refresh(f);
    expect(testid(f, 'exceptions-error')).not.toBeNull();
    expect(testid(f, 'exceptions-empty')).toBeNull();
    expect(testid(f, 'exceptions-table')).toBeNull();
  });

  it('el detalle explica intentos, alertas y la acción, y enlaza al cobro canónico de Pagos', () => {
    const f = mount();
    testid(f, 'exception-open')!.click(); refresh(f);
    expect(api.autoDebitException).toHaveBeenCalledWith('x-1');
    expect(testid(f, 'exception-next-step')!.textContent).toContain('Cobra la cuota desde Pagos');
    expect(testid(f, 'exception-failure')!.textContent).toContain('No se movió dinero');
    expect(testid(f, 'exception-attempts')!.textContent).toContain('Conflicto entre procesos simultáneos');
    const collect = testid(f, 'exception-collect') as HTMLAnchorElement;
    expect(collect.getAttribute('href')).toBe('/pagos?loanId=loan-1&accion=nuevo');
    expect(f.nativeElement.querySelector('[data-testid="exception-detail"] button.primary')).toBeNull();
  });

  it('sin capacidades no ofrece cobrar ni anotar', () => {
    api.autoDebitException.and.returnValue(of(detail({ capabilities: { canNote: false, canCollect: false } })));
    const f = mount();
    f.componentInstance.openById('x-1'); refresh(f);
    expect(testid(f, 'exception-collect')).toBeNull();
    expect(testid(f, 'exception-note-form')).toBeNull();
  });

  it('registra una observación con clave idempotente estable en el reintento y nueva tras el éxito', () => {
    api.addAutoDebitExceptionNote.and.returnValues(
      throwError(() => ({ status: 0 })),
      of({ notes: [{ id: 'n-1', note: 'Llamé al titular', actorName: 'Gestor', recordedAt: '2026-10-22T15:00:00Z' }], replayed: true }));
    const f = mount(); const c = f.componentInstance;
    c.openById('x-1'); refresh(f);
    c.noteText = 'Llamé al titular';
    c.addNote(); refresh(f);
    const firstKey = api.addAutoDebitExceptionNote.calls.mostRecent().args[2];
    expect(c.noteText).toBe('Llamé al titular');
    c.addNote(); refresh(f);
    expect(api.addAutoDebitExceptionNote.calls.mostRecent().args).toEqual(['x-1', 'Llamé al titular', firstKey]);
    expect(testid(f, 'exception-notes')!.textContent).toContain('Llamé al titular');
    expect(c.noteText).toBe('');
    expect(toast.success).toHaveBeenCalled();
    // Cambiar el texto usa otra clave (otra observación).
    c.noteText = 'Otra'; c.noteChanged();
    api.addAutoDebitExceptionNote.and.returnValue(of({ notes: [], replayed: false }));
    c.addNote();
    expect(api.addAutoDebitExceptionNote.calls.mostRecent().args[2]).not.toBe(firstKey);
  });

  it('no envía observaciones demasiado cortas ni dos a la vez', () => {
    const inFlight = new Subject<any>();
    api.addAutoDebitExceptionNote.and.returnValue(inFlight);
    const f = mount(); const c = f.componentInstance;
    c.openById('x-1'); refresh(f);
    c.noteText = 'ok'; c.addNote();
    expect(api.addAutoDebitExceptionNote).not.toHaveBeenCalled();
    c.noteText = 'Seguimiento'; c.addNote(); c.addNote();
    expect(api.addAutoDebitExceptionNote).toHaveBeenCalledTimes(1);
  });

  it('abre el detalle pedido desde una alerta', () => {
    const f = TestBed.createComponent(AutoDebitExceptionsComponent);
    f.componentRef.setInput('openId', 'x-9');
    f.detectChanges();
    expect(api.autoDebitException).toHaveBeenCalledWith('x-9');
  });
  it('un error invalida los contadores anteriores', () => {
    const f = mount(); api.autoDebitExceptions.and.returnValue(throwError(() => ({status:503})));
    f.componentInstance.load(); refresh(f); expect(f.componentInstance.summary).toBeNull();
  });
  it('cerrar invalida el detalle pendiente y no permite reabrirlo con una respuesta tardía', () => {
    const pending = new Subject<AutoDebitExceptionDetail>(); api.autoDebitException.and.returnValue(pending);
    const f = mount(); f.componentInstance.openById('x-1'); f.componentInstance.close();
    pending.next(detail()); refresh(f); expect(testid(f,'exception-detail')).toBeNull();
  });
  it('no cierra ni cambia de ejecución mientras guarda una observación', () => {
    const f = mount(); const c = f.componentInstance; c.openById('x-1');
    api.addAutoDebitExceptionNote.and.returnValue(new Subject()); c.noteText='Seguimiento';c.addNote();
    c.close(); expect(c.detail?.id).toBe('x-1'); api.autoDebitException.calls.reset();
    c.openById('x-2'); expect(api.autoDebitException).not.toHaveBeenCalled();
  });

  it('sin acceso a Pagos dirige la recuperación a la cuenta, sin ofrecer un cobro indebido', () => {
    paymentsAllowed=false; const f=mount(); f.componentInstance.openById('x-1');refresh(f);
    expect(testid(f,'exception-collect')).toBeNull();
    expect(testid(f,'exception-account-recovery')?.getAttribute('href')).toBe('/cuentas/acc-1');
  });

  it('191: reintento solo con capacidad y conserva clave tras perder respuesta, sin doble envío', async()=>{
    api.autoDebitException.and.returnValue(of(detail({version:2,capabilities:{canNote:true,canCollect:true,canRetry:true}})));
    const f=mount(),c=f.componentInstance;c.openById('x-1');refresh(f);
    expect(testid(f,'exception-retry')).not.toBeNull();
    const pending=new Subject<{executionId:string;attemptNo:number;outcome:string;replayed:boolean}>();
    api.retryAutoDebit.and.returnValue(pending);await c.retry();await c.retry();
    expect(api.retryAutoDebit).toHaveBeenCalledTimes(1);const sent=api.retryAutoDebit.calls.mostRecent().args;
    pending.error({status:0});api.retryAutoDebit.and.returnValue(throwError(()=>({status:0})));await c.retry();
    expect(api.retryAutoDebit.calls.mostRecent().args).toEqual(sent);expect(confirmation.askReason).toHaveBeenCalledTimes(1);
    expect(c.detailError).toBeTruthy();expect(c.detail?.id).toBe('x-1');
  });
  it('191: cancelación y falta de capacidad nunca envían un cobro', async()=>{
    const f=mount(),c=f.componentInstance;c.openById('x-1');await c.retry();expect(api.retryAutoDebit).not.toHaveBeenCalled();
    api.autoDebitException.and.returnValue(of(detail({version:2,capabilities:{canNote:false,canCollect:false,canRetry:true}})));
    c.openById('x-1');confirmation.askReason.and.resolveTo(null);await c.retry();expect(api.retryAutoDebit).not.toHaveBeenCalled();expect(c.retryBusy).toBeFalse();
  });
  it('191: éxito refresca historial y lista; el resultado no queda como cobro pendiente', async()=>{
    api.autoDebitException.and.returnValues(of(detail({version:2,capabilities:{canNote:false,canCollect:true,canRetry:true}})),of(detail({version:4,status:'SUCCEEDED',situation:'COMPLETED',capabilities:{canNote:false,canCollect:false,canRetry:false}})));
    api.retryAutoDebit.and.returnValue(of({executionId:'x-1',attemptNo:4,outcome:'SUCCEEDED',replayed:false}));
    const f=mount(),c=f.componentInstance;c.openById('x-1');await c.retry();refresh(f);
    expect(c.detail?.status).toBe('SUCCEEDED');expect(testid(f,'exception-retry')).toBeNull();
    expect(api.autoDebitExceptions).toHaveBeenCalledTimes(2);expect(toast.success).toHaveBeenCalled();
  });

  it('191: muestra errores de reintento aunque el actor no pueda registrar observaciones', async()=>{
    api.autoDebitException.and.returnValue(of(detail({version:2,capabilities:{canNote:false,canCollect:false,canRetry:true}})));
    api.retryAutoDebit.and.returnValue(throwError(()=>({status:0})));
    const f=mount(),c=f.componentInstance;c.openById('x-1');await c.retry();refresh(f);
    expect(testid(f,'exception-note-form')).toBeNull();
    expect(testid(f,'exception-detail')!.querySelector('[role=alert]')?.textContent).toContain(c.detailError);
    expect(c.detailError).toBeTruthy();
  });

});

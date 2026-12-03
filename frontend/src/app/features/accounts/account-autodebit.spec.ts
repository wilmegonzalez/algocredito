import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { ConfirmationService } from '../../core/confirmation.service';
import { SessionService } from '../../core/session.service';
import { ToastService } from '../../core/toast.service';
import { AccountsApi } from './accounts-api.service';
import type { AutoDebitContext, AutoDebitMandate, AutoDebitMandateDetail } from './accounts.models';
import { AutoDebitAdminComponent } from './components/autodebit-admin.component';
import { AutoDebitMandatesComponent } from './components/autodebit-mandates.component';

/** Fase 2G (171): la pantalla registra la autorización presencial; el servidor decide si y cuánto cobrar. */
function context(overrides: Partial<AutoDebitContext> = {}): AutoDebitContext {
  return { loanId: 'loan-1', loanNumber: 'PRE-2026-000001', currency: 'DOP', loanPayable: true, holderIdentified: true,
    commercialAvailable: true, today: '2026-10-21',
    settings: { enabled: true, configured: true, mandateApprovalRequired: true, windowStart: '08:00', windowEnd: '17:00', maxAttempts: 3,
      retryIntervalMinutes: 60, weekendPolicy: 'NEXT_BUSINESS_DAY', includeOverdue: true },
    accounts: [
      { accountId: 'acc-1', accountNumber: 'AHO-2026-000001', productName: 'Ahorro', currency: 'DOP', branchName: 'Principal',
        status: 'ACTIVE', restriction: 'NONE', availableBalance: '9000.00', eligible: true, reasons: [] },
      { accountId: 'acc-2', accountNumber: 'AHO-2026-000002', productName: 'Ahorro', currency: 'USD', branchName: 'Principal',
        status: 'ACTIVE', restriction: 'NONE', availableBalance: '10.00', eligible: false, reasons: ['CURRENCY'] }],
    documents: [{ id: 'doc-1', title: 'Formulario de débito firmado', documentType: 'OTHER', version: 1, createdAt: '2026-10-21T10:00:00Z' }],
    liveMandateId: null, canRegister: true, ...overrides };
}
const caps = { canApprove: false, canReject: false, canSuspend: true, canReactivate: false, canRevoke: true, selfApprovalBlocked: false };
function mandate(overrides: Partial<AutoDebitMandate> = {}): AutoDebitMandate {
  return { id: 'm-1', accountId: 'acc-1', accountNumber: 'AHO-2026-000001', loanId: 'loan-1', loanNumber: 'PRE-2026-000001',
    clientId: 'c-1', holderFirstName: 'Ana', holderLastName: 'Díaz', branchName: 'Principal', currency: 'DOP', scope: 'DUE_INSTALLMENTS',
    maxAmount: '5000.00', startDate: '2026-10-21', endDate: null, consentMethod: 'SIGNED_FORM_DIGITIZED', consentReference: 'FORM-001',
    evidenceDocumentId: 'doc-1', evidenceTitle: 'Formulario', archiveLocation: null, consentNotes: null, identityDocumentType: 'CEDULA',
    identityDocumentLast4: '1234', requiresApproval: true, status: 'ACTIVE', registeredByName: 'Caja', registeredAt: '2026-10-21T10:00:00Z',
    decidedByName: 'Gerencia', decidedAt: '2026-10-21T11:00:00Z', decisionReason: null, suspendedByName: null, suspendedAt: null,
    suspensionReason: null, reactivatedAt: null, revokedByName: null, revokedAt: null, revocationReason: null, expiredAt: null,
    replacesMandateId: null, version: 2, nextDueDate: '2026-10-28', lastExecutionStatus: 'SUCCEEDED', capabilities: caps, ...overrides };
}

describe('Cuentas de Clientes — débitos automáticos', () => {
  let api: jasmine.SpyObj<AccountsApi>;
  let permissions: string[];
  const toast = { success: jasmine.createSpy('success'), error: jasmine.createSpy('error'), info: jasmine.createSpy('info') };
  const confirmation = { askReason: jasmine.createSpy('askReason') };
  function configure(component: unknown) {
    TestBed.configureTestingModule({ imports: [component as never], providers: [provideRouter([]),
      { provide: AccountsApi, useValue: api }, { provide: ToastService, useValue: toast },
      { provide: ConfirmationService, useValue: confirmation },
      { provide: SessionService, useValue: { hasPermission: (key: string) => permissions.includes('*') || permissions.includes(key) } }] });
  }
  function mount(inputs: { loanId?: string; accountId?: string }) {
    const f = TestBed.createComponent(AutoDebitMandatesComponent);
    if (inputs.loanId) f.componentRef.setInput('loanId', inputs.loanId);
    if (inputs.accountId) f.componentRef.setInput('accountId', inputs.accountId);
    f.componentInstance.ngOnChanges();
    f.detectChanges();
    return f;
  }
  const refresh = (f: { componentRef: { injector: { get(token: unknown): unknown } }; detectChanges(): void }) => {
    (f.componentRef.injector.get(ChangeDetectorRef) as ChangeDetectorRef).markForCheck(); f.detectChanges();
  };

  beforeEach(() => {
    permissions = ['accounts.view', 'accounts.autodebit.manage'];
    api = jasmine.createSpyObj<AccountsApi>('AccountsApi', ['autoDebitMandates', 'autoDebitContext', 'autoDebitMandate',
      'createAutoDebitMandate', 'transitionAutoDebitMandate', 'autoDebitSettings', 'saveAutoDebitSettings', 'autoDebitExecutions',
      'businessAuthorities']);
    api.businessAuthorities.and.returnValue(of({ company: false, operationsEnabled: false, signers: [], mandates: [], documents: [] }));
    api.autoDebitMandates.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 20 }));
    api.autoDebitContext.and.returnValue(of(context()));
    api.autoDebitExecutions.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 20 }));
    toast.success.calls.reset();
  });
  afterEach(() => TestBed.resetTestingModule());

  it('en el préstamo es opcional: sin mandatos y con la empresa sin habilitarlo no aparece', () => {
    configure(AutoDebitMandatesComponent);
    api.autoDebitContext.and.returnValue(of(context({ settings: { ...context().settings, enabled: false }, canRegister: false })));
    const f = mount({ loanId: 'loan-1' });
    expect(f.nativeElement.querySelector('[data-testid="autodebit-mandates"]')).toBeNull();
  });

  it('explica por qué no se puede registrar y no ofrece cuentas no aptas', () => {
    configure(AutoDebitMandatesComponent);
    api.autoDebitContext.and.returnValue(of(context({ liveMandateId: 'm-1', canRegister: false })));
    api.autoDebitMandates.and.returnValue(of({ items: [mandate()], total: 1, page: 1, pageSize: 20 }));
    const f = mount({ loanId: 'loan-1' });
    const button = f.nativeElement.querySelector('[data-testid="autodebit-register"]') as HTMLButtonElement;
    expect(button.disabled).toBeTrue();
    expect(f.nativeElement.querySelector('[data-testid="autodebit-blockers"]').textContent).toContain('ya tiene una autorización vigente');
    expect(f.nativeElement.querySelector('[data-testid="autodebit-table"]').textContent).toContain('Activo');
  });

  it('el registro exige identidad verificada, alcance informado y evidencia; envía solo la autorización', () => {
    configure(AutoDebitMandatesComponent);
    const created = mandate({ status: 'PENDING_APPROVAL' });
    api.createAutoDebitMandate.and.returnValue(of(created));
    const f = mount({ loanId: 'loan-1' });
    const c = f.componentInstance;
    c.openForm();
    refresh(f);
    expect(c.form!.accountId).withContext('la única cuenta apta se propone').toBe('acc-1');
    const options = [...f.nativeElement.querySelectorAll('select[name="accountId"] option')] as HTMLOptionElement[];
    expect(options.find(option => option.value === 'acc-2')!.disabled).toBeTrue();
    c.form!.reference = 'FORM-001';
    expect(c.formReady).toBeFalse();
    c.form!.evidenceDocumentId = 'doc-1';
    c.form!.identityVerified = true;
    expect(c.formReady).withContext('falta confirmar que el titular conoce el alcance').toBeFalse();
    c.form!.informed = true;
    c.form!.maxAmount = '5000.001';
    expect(c.formReady).withContext('el límite tiene a lo sumo dos decimales').toBeFalse();
    c.form!.maxAmount = '5000.00';
    expect(c.formReady).toBeTrue();
    const key = c.form!.key;
    c.submit();
    const input = api.createAutoDebitMandate.calls.mostRecent().args[0];
    expect(input).toEqual({ loanId: 'loan-1', accountId: 'acc-1', maxAmount: '5000.00', startDate: '2026-10-21', endDate: null,
      replacesMandateId: null, idempotencyKey: key,
      consent: { identityVerified: true, informed: true, method: 'SIGNED_FORM_DIGITIZED', reference: 'FORM-001',
        evidenceDocumentId: 'doc-1', archiveLocation: null, notes: null } });
    expect(toast.success).toHaveBeenCalledWith(jasmine.stringContaining('por aprobar por otra persona'));
  });

  it('formulario archivado en físico pide dónde se guarda y no envía documento', () => {
    configure(AutoDebitMandatesComponent);
    api.createAutoDebitMandate.and.returnValue(of(mandate()));
    const f = mount({ loanId: 'loan-1' });
    const c = f.componentInstance;
    c.openForm();
    Object.assign(c.form!, { method: 'SIGNED_FORM_ARCHIVED', reference: 'FORM-002', evidenceDocumentId: 'doc-1',
      identityVerified: true, informed: true });
    expect(c.formReady).toBeFalse();
    c.form!.archiveLocation = 'Archivo principal, carpeta 4';
    c.submit();
    const consent = api.createAutoDebitMandate.calls.mostRecent().args[0].consent;
    expect(consent.evidenceDocumentId).toBeNull();
    expect(consent.archiveLocation).toBe('Archivo principal, carpeta 4');
  });

  it('revocar exige motivo y envía la versión vista; aprobar no exige motivo', () => {
    configure(AutoDebitMandatesComponent);
    api.autoDebitMandates.and.returnValue(of({ items: [mandate()], total: 1, page: 1, pageSize: 20 }));
    api.transitionAutoDebitMandate.and.returnValue(of(mandate({ status: 'REVOKED' })));
    const f = mount({ accountId: 'acc-1' });
    const c = f.componentInstance;
    c.ask(c.mandates[0]!, 'revoke');
    expect(c.reasonRequired).toBeTrue();
    c.confirm();
    expect(api.transitionAutoDebitMandate).not.toHaveBeenCalled();
    c.pending!.reason = 'El titular revoca en persona';
    c.confirm();
    expect(api.transitionAutoDebitMandate).toHaveBeenCalledWith('m-1', 'revoke', 2, 'El titular revoca en persona');
    c.ask(mandate({ status: 'PENDING_APPROVAL' }), 'approve');
    expect(c.reasonRequired).toBeFalse();
  });

  it('el detalle nombra cada cuota: pagada automáticamente, sin fondos, ya pagada', () => {
    configure(AutoDebitMandatesComponent);
    api.autoDebitMandates.and.returnValue(of({ items: [mandate()], total: 1, page: 1, pageSize: 20 }));
    const execution = (status: string, lastOutcome: string | null, extra = {}) => ({ id: status, mandateId: 'm-1',
      consentReference: 'FORM-001', loanId: 'loan-1', loanNumber: 'PRE-2026-000001', accountId: 'acc-1', accountNumber: 'AHO-2026-000001',
      holderFirstName: 'Ana', holderLastName: 'Díaz', obligationDueDate: '2026-10-21', scheduledFor: '2026-10-21', status, attempts: 1,
      maxAttempts: 3, nextAttemptAt: null, lastOutcome, lastDetail: null, loanPaymentId: null, paymentId: null, receiptNumber: null,
      voucherNumber: null, amount: null, currency: 'DOP', createdAt: '', completedAt: null, attemptHistory: [], ...extra });
    api.autoDebitMandate.and.returnValue(of({ ...mandate(), events: [], executions: [
      execution('SUCCEEDED', 'SUCCEEDED', { receiptNumber: 'REC-2026-000009', voucherNumber: 'MOV-2026-000010', amount: '1500.00' }),
      execution('RETRY_PENDING', 'INSUFFICIENT_FUNDS'), execution('NOTHING_DUE', 'NOTHING_DUE')] } as unknown as AutoDebitMandateDetail));
    const f = mount({ loanId: 'loan-1' });
    f.componentInstance.open(f.componentInstance.mandates[0]!);
    refresh(f);
    const text = f.nativeElement.querySelector('[data-testid="autodebit-executions"]').textContent;
    expect(text).toContain('Pagada automáticamente');
    expect(text).toContain('REC-2026-000009');
    expect(text).toContain('Reintento programado');
    expect(text).toContain('Fondos insuficientes');
    expect(text).toContain('Ya estaba pagada (sin débito)');
  });

  it('configuración: sin permiso es solo lectura; con permiso exige motivo y ventana válida', async () => {
    permissions = ['accounts.view'];
    configure(AutoDebitAdminComponent);
    const settings = { enabled: true, windowStart: '08:00', windowEnd: '17:00', retryIntervalMinutes: 60, maxAttempts: 3,
      weekendPolicy: 'SAME_DAY' as const, includeOverdue: true, maxCatchUpDays: 3, mandateApprovalRequired: true, overdueAlertMinutes: 60, version: 1 };
    api.autoDebitSettings.and.returnValue(of(settings));
    api.saveAutoDebitSettings.and.returnValue(of({ ...settings, version: 2 }));
    const f = TestBed.createComponent(AutoDebitAdminComponent);
    f.componentRef.setInput('mode', 'settings');
    f.detectChanges();
    expect(f.nativeElement.querySelector('button[type="submit"]')).toBeNull();
    await f.whenStable(); f.detectChanges();
    expect(f.nativeElement.querySelectorAll('input:not(:disabled), select:not(:disabled)').length).toBe(0);
    expect(f.nativeElement.textContent).toContain('Desactivarlo detiene los nuevos intentos');
    expect(f.nativeElement.textContent).toContain('no ordena un cargo adicional');
    f.componentInstance.draft!.reason = 'Intento sin permiso';
    f.componentInstance.save();
    expect(api.saveAutoDebitSettings).not.toHaveBeenCalled();
    permissions = ['accounts.view', 'accounts.autodebit.configure'];
    const c = f.componentInstance;
    c.draft!.windowEnd = '07:00';
    c.draft!.reason = 'Ajuste de horario';
    expect(c.windowValid).toBeFalse();
    c.save();
    expect(api.saveAutoDebitSettings).not.toHaveBeenCalled();
    c.draft!.windowEnd = '18:00';
    c.save();
    expect(api.saveAutoDebitSettings).toHaveBeenCalledWith(jasmine.objectContaining({ windowEnd: '18:00', version: 1, reason: 'Ajuste de horario' }));
  });

  it('bandeja: aprueba otra persona con confirmación; las cuotas no debitadas se listan', async () => {
    permissions = ['accounts.view', 'accounts.autodebit.approve'];
    configure(AutoDebitAdminComponent);
    api.autoDebitMandates.and.returnValue(of({ items: [mandate({ status: 'PENDING_APPROVAL',
      capabilities: { ...caps, canApprove: true, canReject: true } })], total: 1, page: 1, pageSize: 20 }));
    api.transitionAutoDebitMandate.and.returnValue(of(mandate()));
    confirmation.askReason.and.returnValue(Promise.resolve(''));
    const f = TestBed.createComponent(AutoDebitAdminComponent);
    f.componentRef.setInput('mode', 'inbox');
    f.detectChanges();
    expect(api.autoDebitMandates).toHaveBeenCalledWith({ status: 'PENDING_APPROVAL' });
    expect(api.autoDebitExecutions).toHaveBeenCalledWith({ view: 'FAILED' });
    await f.componentInstance.decide(f.componentInstance.pending[0]!, 'approve');
    expect(api.transitionAutoDebitMandate).toHaveBeenCalledWith('m-1', 'approve', 2, null);
  });
});

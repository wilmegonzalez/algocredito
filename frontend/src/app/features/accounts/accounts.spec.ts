import {enablementFixture} from './account-enablement.testing';
import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter, Router } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { ConfirmationService } from '../../core/confirmation.service';
import { SessionService } from '../../core/session.service';
import { ToastService } from '../../core/toast.service';
import { AccountsApi } from './accounts-api.service';
import type { AccountsAvailability, CustomerAccount, CustomerAccountDetail, ComplianceProfile } from './accounts.models';
import { AccountsPage } from './pages/accounts.page';
import { AccountDetailPage } from './pages/account-detail.page';
import { ClientAccountsPanelComponent } from './components/client-accounts-panel.component';
import { BrowserFileService } from '../../shared/services/browser-file.service';

/** Cuentas de Clientes, fase 1: la UI refleja capacidades del backend y nunca ofrece dinero. */
const MONEY_WORDS = /depositar|retirar|transferir|pagar desde|abonar|ajustar saldo|editar saldo/i;

function availability(commercial = true, authorized = true): AccountsAvailability {
  return {
    commercial: commercial ? { available: true, reason: null } : { available: false, reason: 'SUBSCRIPTION_INACTIVE' },
    classes: [{ code: 'DEPOSIT_TAKING', label: 'Captación', requiresAuthorization: true, authorized, lastAction: authorized ? 'GRANTED' : null,
      authority: authorized ? 'Superintendencia' : null, licenseReference: authorized ? 'LIC-1' : null,
      validFrom: authorized ? '2026-01-01' : null, validUntil: null, recordedAt: null }],
    types: [
      { code: 'SAVINGS_DEMAND', label: 'Ahorro a la vista', regulatoryClass: 'DEPOSIT_TAKING', family: 'AHO', numberingModule: 'ACCOUNT_SAVINGS',
        isAvailable: true, authorized, canConfigure: commercial && authorized },
      { code: 'TERM_DEPOSIT', label: 'Depósito a plazo', regulatoryClass: 'DEPOSIT_TAKING', family: 'DPF', numberingModule: 'ACCOUNT_TERM',
        isAvailable: false, authorized, canConfigure: false }
    ],
    monetaryOperations: 'NOT_IMPLEMENTED'
  };
}

function account(overrides: Partial<CustomerAccount> = {}): CustomerAccount {
  return { id: 'acc-1', accountNumber: null, status: 'PENDING_APPROVAL', restriction: 'NONE', currency: 'DOP', productId: 'p-1',
    productType: 'SAVINGS_DEMAND', productCode: 'AHO-01', productName: 'Ahorro', productVersion: 1, requiresOpeningApproval: true,
    family: 'AHO', branchName: 'Principal', requestedBy: 'me', requestedAt: '2026-10-18T10:00:00Z', requestReason: null,
    decidedAt: null, decisionReason: null, activatedAt: null, closedAt: null, closeReason: null, version: 1,
    holderClientId: 'c-1', holderFirstName: 'Ana', holderLastName: 'Díaz', ledgerBalance: '0.00', heldBalance: '0.00',
    minimumBalance: '0.00', availableBalance: '0.00', balanceSource: 'SUBLEDGER', monetaryOperations: 'NOT_IMPLEMENTED',
    capabilities: { canApprove: true, canReject: true, canSuspend: false, canReactivate: false, canRestrict: false, canClose: false, selfApprovalBlocked: false },
    ...overrides };
}

describe('Cuentas de Clientes', () => {
  let api: jasmine.SpyObj<AccountsApi>;
  let permissions: string[];
  const confirmation = { askReason: jasmine.createSpy('askReason'), ask: jasmine.createSpy('ask') };
  const toast = { success: jasmine.createSpy('success'), error: jasmine.createSpy('error'), info: jasmine.createSpy('info') };

  beforeEach(() => {
    permissions = ['clients.view', 'accounts.view', 'accounts.open', 'accounts.approve', 'accounts.manage', 'accounts.products.manage', 'organization.manage'];
    api = jasmine.createSpyObj<AccountsApi>('AccountsApi', ['enablementOverview', 'openingContext', 'accountInterest', 'accountFees', 'pendingFeeTerms', 'pendingFeeRefunds', 'accountBankDeposits', 'pendingBankDeposits', 'pendingBankDepositReversals', 'pendingInterestTerms', 'pendingInterestReversals', 'productInterestTerms', 'autoDebitMandates', 'autoDebitSettings', 'autoDebitExecutions', 'autoDebitAlerts', 'operations', 'statement', 'issuedStatements', 'movements', 'holds', 'placeHold', 'releaseHold', 'deposits', 'withdrawals', 'closings', 'pendingWithdrawals', 'transfers', 'pendingTransfers', 'pendingTransferReversals', 'accountLoanPayments', 'pendingLoanPayments', 'availability', 'terminology', 'saveTerminology', 'products', 'accounts', 'accountsSummary', 'exportAccounts', 'accountMovementsSummary', 'exportAccountMovements',
      'account', 'requestOpening', 'decide', 'restrict', 'createProduct', 'product', 'publishVersion', 'changeProductStatus', 'clientAccounts', 'affiliations',
      'createAffiliation', 'endAffiliation', 'approvedClients', 'compliance', 'prepareCompliance', 'reviewCompliance']);
    api.openingContext.and.returnValue(of({clientId:'c-1',branchName:'Principal',items:[{productId:'p-1',eligible:true,code:null,message:null}],capacity:{used:0,limit:500,remaining:500,canRequest:true}}));
    api.productInterestTerms.and.returnValue(of({product:{id:'p-1',name:'Ahorro',accruesInterest:false},today:'2026-10-23',current:null,scheduled:[],pending:[],history:[],capabilities:{canRequest:false,canApprove:false}}));
    // 171: débitos automáticos sin mandatos ni configuración en estas pruebas.
    // 173: producto sin intereses y sin pendientes de intereses en estas pruebas.
    api.accountFees.and.returnValue(of({ terms: null, total: 0, page: 1, pageSize: 12, items: [] }));
    api.pendingFeeTerms.and.returnValue(of({ items: [] }));
    api.pendingFeeRefunds.and.returnValue(of({ items: [] }));
    // 189: sin depósitos bancarios en estas pruebas.
    api.accountBankDeposits.and.returnValue(of({ total: 0, page: 1, pageSize: 10, inTransit: { count: 0, amount: '0.00' }, items: [] }));
    api.pendingBankDeposits.and.returnValue(of({ items: [] }));
    api.pendingBankDepositReversals.and.returnValue(of({ items: [] }));
    api.accountInterest.and.returnValue(of({ accountId: 'acc-1', currency: 'DOP', today: '2026-10-23', remunerated: false,
      firstAccrualDay: null, currentTerms: null, nextTerms: null, creditedTotal: '0.00', lastCreditedOn: null, accruedPending: '0.00',
      estimatedSinceLastAccrual: '0.00', estimatedFrom: null, nextCreditDate: null, blocked: null, history: [], total: 0, page: 1,
      pageSize: 12, capabilities: { canSettle: false } }));
    api.pendingInterestTerms.and.returnValue(of({ items: [] }));
    api.pendingInterestReversals.and.returnValue(of({ items: [] }));
    api.autoDebitMandates.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 20 }));
    api.autoDebitExecutions.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 20 }));
    // 172: sin alertas de débitos automáticos en estas pruebas.
    api.autoDebitAlerts.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 20,
      summary: { pending: 0, critical: 0, failed: 0, exhausted: 0, technical: 0, overdue: 0, attended: 0 } }));
    api.enablementOverview.and.returnValue(of(enablementFixture()));
    api.autoDebitSettings.and.returnValue(of({ enabled: false, windowStart: '08:00', windowEnd: '17:00', retryIntervalMinutes: 60,
      maxAttempts: 3, weekendPolicy: 'SAME_DAY', includeOverdue: true, maxCatchUpDays: 3, mandateApprovalRequired: true, overdueAlertMinutes: 60, version: 0 }));
    api.operations.and.returnValue(of({items:[]}));
    api.availability.and.returnValue(of(availability()));
    api.terminology.and.returnValue(of({ labels: { 'account.plural': 'Cuentas', 'client.plural': 'Clientes', 'holder.singular': 'Titular' },
      defaults: { 'account.plural': 'Cuentas', 'client.plural': 'Clientes', 'holder.singular': 'Titular' } }));
    api.products.and.returnValue(of({ items: [{ id: 'p-1', code: 'AHO-01', productType: 'SAVINGS_DEMAND', productTypeLabel: 'Ahorro a la vista',
      status: 'ACTIVE', currentVersion: 1, regulatoryClass: 'DEPOSIT_TAKING', family: 'AHO', name: 'Ahorro', description: null, currency: 'DOP',
      requiresAffiliation: false, affiliationType: null, minDueDiligenceLevel: null, requiresIdentityDocument: true,
      requiresOpeningApproval: true, maxAccountsPerClient: null, minOpeningAmount: null, minBalance: null,
      maxWithdrawalPerOperation: null, maxWithdrawalPerDay: null, dualControlThreshold: null, dormancyDays: null }] }));
    api.accountsSummary.and.returnValue(of({ totals: [] }));
    api.accounts.and.callFake((filters?: { status?: string }) => of({ items: filters?.status === 'PENDING_APPROVAL' ? [account()] : [account()],
      total: 1, page: 1, pageSize: 25, monetaryOperations: 'NOT_IMPLEMENTED' as const }));
    api.movements.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 20, balanceSource: 'SUBLEDGER' as const,
      monetaryOperations: 'NOT_IMPLEMENTED' as const, period: { from: null, to: null, openingBalance: null, credits: '0.00', debits: '0.00' } }));
    api.holds.and.returnValue(of({ items: [] }));
    api.statement.and.returnValue(throwError(() => ({ status: 409 })));
    api.issuedStatements.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 10 }));
    api.deposits.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 10 }));
    api.withdrawals.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 10 }));
    api.closings.and.returnValue(of({ items: [] }));
    api.transfers.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 10 }));
    api.pendingTransfers.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 20 }));
    api.accountLoanPayments.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 10 }));
    api.pendingLoanPayments.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 20 }));
    api.pendingTransferReversals.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 20 }));
    api.pendingWithdrawals.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 20 }));
    confirmation.askReason.calls.reset(); confirmation.ask.calls.reset(); toast.success.calls.reset(); toast.error.calls.reset();
    TestBed.configureTestingModule({
      imports: [AccountsPage, AccountDetailPage, ClientAccountsPanelComponent],
      providers: [provideRouter([]),
        { provide: AccountsApi, useValue: api },
        { provide: SessionService, useValue: { session: () => null, hasPermission: (p: string) => permissions.includes(p) } },
        { provide: ConfirmationService, useValue: confirmation },
        { provide: ToastService, useValue: toast },
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ id: 'acc-1' }) }, queryParamMap: of(convertToParamMap({})) } }]
    });
  });
  afterEach(() => TestBed.resetTestingModule());

  it('reporte de saldos: totales por moneda del resultado filtrado, sin repetirlos al paginar', () => {
    api.accountsSummary.and.returnValue(of({ totals: [{ currency: 'DOP', accounts: 4, activeAccounts: 2, ledgerBalance: '1700.50', heldBalance: '100.00' }] }));
    const f = TestBed.createComponent(AccountsPage); f.detectChanges(); const page = f.componentInstance;
    const totals = f.nativeElement.querySelector('[data-testid="accounts-totals"]');
    expect(totals.textContent).toContain('1,700.50 DOP');
    expect(totals.textContent).toContain('4 cuentas');
    expect(totals.textContent).toContain('2 activas');
    expect(totals.textContent).toContain('retenido 100.00');
    page.filters.status = 'ACTIVE'; page.filters.search = '  Ana  '; page.applyFilters();
    expect(api.accountsSummary).toHaveBeenCalledWith({ status: 'ACTIVE', activity: '', search: 'Ana' });
    const calls = api.accountsSummary.calls.count();
    page.page(1);
    expect(api.accountsSummary.calls.count()).toBe(calls);
  });

  it('reporte de saldos: exporta el mismo filtro, solo con reports.export, y explica un conjunto demasiado grande', async () => {
    let f = TestBed.createComponent(AccountsPage); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="accounts-export"]')).toBeNull();
    TestBed.resetTestingModule();
    permissions = [...permissions, 'reports.export'];
    TestBed.configureTestingModule({ imports: [AccountsPage], providers: [provideRouter([]), { provide: AccountsApi, useValue: api },
      { provide: SessionService, useValue: { hasPermission: (p: string) => permissions.includes(p) } },
      { provide: ConfirmationService, useValue: confirmation }, { provide: ToastService, useValue: toast },
      { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({}) }, queryParamMap: of(convertToParamMap({})) } }] });
    const files = TestBed.inject(BrowserFileService); spyOn(files, 'download');
    f = TestBed.createComponent(AccountsPage); f.detectChanges(); const page = f.componentInstance;
    const blob = new Blob(['csv'], { type: 'text/csv' });
    api.exportAccounts.and.returnValue(of(blob));
    page.filters.status = 'ACTIVE'; f.nativeElement.querySelector('[data-testid="accounts-export"]').click();
    expect(api.exportAccounts).toHaveBeenCalledWith({ status: 'ACTIVE', activity: '', search: '' });
    expect(files.download).toHaveBeenCalledWith(blob, jasmine.stringMatching(/^saldos-cuentas-\d{4}-\d{2}-\d{2}\.csv$/));
    const tooLarge = new Blob([JSON.stringify({ code: 'ACCOUNTS_EXPORT_TOO_LARGE', message: 'x' })], { type: 'application/json' });
    api.exportAccounts.and.returnValue(throwError(() => ({ status: 422, error: tooLarge })));
    page.exportAccounts();
    for (let tick = 0; tick < 50 && !page.exportError; tick++) await new Promise(resolve => setTimeout(resolve, 5));
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges();
    expect(f.nativeElement.querySelector('.accounts-export-error').textContent).toContain('demasiadas cuentas');
    expect(page.exporting).toBeFalse();
  });

  it('3B: no ofrece productos sin autorización regulatoria', () => {
    api.availability.and.returnValue(of(availability(true, false)));
    const f = TestBed.createComponent(AccountsPage); f.detectChanges();
    expect(f.componentInstance.openableProducts).toEqual([]);
  });

  it('3B: identifica al cliente antes de elegir el producto y explica la aprobación', () => {
    const f = TestBed.createComponent(AccountsPage); f.detectChanges();
    f.componentInstance.startOpening(); f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges();
    const dialog = f.nativeElement.querySelector('[aria-labelledby="opening-title"]');
    expect(dialog.textContent).toContain('Titular');
    expect(dialog.textContent).toContain('Quien solicita no puede aprobar');
    expect(dialog.querySelector('[data-testid="opening-submit"]').disabled).toBeTrue();
    expect(dialog.querySelector('[data-testid="opening-submit-hint"]').textContent).toContain('Elige al titular');
    expect(dialog.querySelector('[data-testid="opening-new-client"]')).toBeNull();
  });

  it('la apertura permite completar socio sin perder cliente, motivo o idempotencia',()=>{
    api.affiliations.and.returnValue(of({items:[]}));
    api.openingContext.and.returnValue(of({clientId:'c-1',branchName:'Principal',items:[{productId:'p-1',eligible:false,code:'ACCOUNT_AFFILIATION_REQUIRED',message:'Socio vigente requerido'}],capacity:{used:0,limit:5,remaining:5,canRequest:true}}));
    const f=TestBed.createComponent(AccountsPage);f.detectChanges();const page=f.componentInstance;
    page.startOpening();page.selectOpeningClient('c-1');page.opening.reason='Observación conservada';const key=page.opening.key;
    page.completeOpeningRequirement('ACCOUNT_AFFILIATION_REQUIRED');f.detectChanges();
    expect(page.openingCompletion).toBe('affiliations');expect(page.opening.clientId).toBe('c-1');expect(page.opening.key).toBe(key);expect(page.opening.reason).toBe('Observación conservada');
    expect(f.nativeElement.querySelector('[data-testid="opening-completion"]')).not.toBeNull();
    expect(api.requestOpening).not.toHaveBeenCalled();expect(api.createAffiliation).not.toHaveBeenCalled();
  });

  it('3B: valida el titular y presenta sucursal, condiciones y cupo sin solicitar apertura', () => {
    const f = TestBed.createComponent(AccountsPage); f.detectChanges(); const page=f.componentInstance;
    page.startOpening(); page.selectOpeningClient('c-1'); f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges();
    expect(api.openingContext).toHaveBeenCalledWith('c-1');
    expect(page.eligibleOpeningProducts.length).toBe(1);
    const summary=f.nativeElement.querySelector('[data-testid="opening-conditions"]').textContent;
    expect(summary).toContain('Principal'); expect(summary).toContain('Requisitos comprobados');
    expect(api.requestOpening).not.toHaveBeenCalled();
  });

  it('apertura: búsqueda sin resultados lo dice junto al buscador y cambiar de titular conserva los resultados', () => {
    const f = TestBed.createComponent(AccountsPage); f.detectChanges(); const page = f.componentInstance; const cdr = f.componentRef.injector.get(ChangeDetectorRef);
    api.approvedClients.and.returnValue(of({ items: [] }));
    page.startOpening(); page.opening.clientSearch = 'Zzz'; page.searchClients(); cdr.markForCheck(); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="opening-no-results"]').textContent).toContain('«Zzz»');
    expect(page.opening.error).toBe('');
    api.approvedClients.and.returnValue(of({ items: [{ id: "c-1", firstName: "Lucía", lastName: "Ahorro", documentNumber: "402" }] }));
    page.opening.clientSearch = 'Lu'; page.searchClients(); cdr.markForCheck(); f.detectChanges();
    expect(f.nativeElement.querySelector('[role="radiogroup"]').textContent).toContain('Lucía Ahorro');
    page.selectOpeningClient('c-1'); cdr.markForCheck(); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="opening-client-selected"]').textContent).toContain('Lucía Ahorro');
    expect(f.nativeElement.querySelector('[data-testid="opening-client-search"]')).toBeNull();
    page.changeOpeningClient(); cdr.markForCheck(); f.detectChanges();
    expect(page.opening.clientId).toBe(''); expect(page.opening.clients.length).toBe(1);
    expect(f.nativeElement.querySelector('[role="radiogroup"]')).not.toBeNull();
    expect(page.openingSubmitHint).toContain('Elige al titular');
  });

  it('3B: un requisito faltante no ofrece el producto para el titular', () => {
    api.openingContext.and.returnValue(of({clientId:'c-1',branchName:'Principal',items:[{productId:'p-1',eligible:false,code:'ACCOUNT_IDENTITY_DOCUMENT_REQUIRED',message:'Documento vigente requerido'}],capacity:{used:0,limit:500,remaining:500,canRequest:true}}));
    const f = TestBed.createComponent(AccountsPage); f.detectChanges(); const page=f.componentInstance;
    page.startOpening(); page.selectOpeningClient('c-1'); f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges();
    expect(page.opening.productId).toBe(''); expect(page.eligibleOpeningProducts).toEqual([]);
    expect(f.nativeElement.querySelector('[data-testid="opening-submit"]').disabled).toBeTrue();
    expect(f.nativeElement.textContent).toContain('Documento vigente requerido');
  });

  it('3B: filtra pendientes por sucursal o solicitante sin alterar sus capacidades', () => {
    const f = TestBed.createComponent(AccountsPage);f.detectChanges(); const page=f.componentInstance;
    page.requests=[account({requestedByName:'Laura',branchName:'Norte'})];page.requestSearch='norte';
    expect(page.filteredRequests.length).toBe(1);page.requestSearch='laura';expect(page.filteredRequests.length).toBe(1);
    page.requestSearch='sur';expect(page.filteredRequests).toEqual([]);
  });

  it('3B: registrar un cliente pendiente elimina la selección anterior y nunca solicita ni aprueba una cuenta', () => {
    const f=TestBed.createComponent(AccountsPage);f.detectChanges();const page=f.componentInstance;
    page.startOpening();page.selectOpeningClient('c-1');
    page.openingClientCreated({id:'new',firstName:'María',lastName:'Pérez',approvalStatus:'PENDING_APPROVAL'});
    expect(page.opening.clientId).toBe('');expect(page.openingContext).toBeNull();
    page.submitOpening();expect(api.requestOpening).not.toHaveBeenCalled();expect(api.decide).not.toHaveBeenCalled();
    expect(page.pendingOpeningClient?.id).toBe('new');
  });

  it('muestra el cupo del tenant y no ofrece apertura cuando está agotado', () => {
    api.availability.and.returnValue(of({ ...availability(), capacity:{used:500,limit:500,remaining:0,canRequest:false} }));
    const f=TestBed.createComponent(AccountsPage);f.detectChanges();
    const text=f.nativeElement.querySelector('[data-testid="accounts-capacity"]').textContent;
    expect(text).toContain('500 de 500');
    expect(text).toContain('Has alcanzado el límite de cuentas de tu plan.');
    expect(f.nativeElement.querySelector('[data-testid="accounts-open"]')).toBeNull();
    expect(f.nativeElement.querySelector('[data-testid="accounts-commercial-unavailable"]')).toBeNull();
  });

  it('declara saldo cero, no ofrece acciones monetarias ni muestra avisos extensos ni de licencia con el módulo habilitado', () => {
    const f = TestBed.createComponent(AccountsPage); f.detectChanges();
    const text: string = f.nativeElement.textContent;
    expect(f.nativeElement.querySelector('[data-testid="accounts-no-money"]')).toBeNull();
    expect(f.nativeElement.querySelector('[data-testid="accounts-commercial-unavailable"]')).toBeNull();
    expect(text).not.toContain('intereses todavía no');
    expect(text).toContain('0.00 DOP');
    const buttons = [...f.nativeElement.querySelectorAll('button')].map((b: HTMLButtonElement) => b.textContent ?? '');
    expect(buttons.some(label => MONEY_WORDS.test(label))).toBeFalse();
  });

  it('suscripción inactiva informa solo consulta y oculta apertura y productos', () => {
    api.availability.and.returnValue(of(availability(false)));
    const f = TestBed.createComponent(AccountsPage); f.detectChanges();
    const notice = f.nativeElement.querySelector('[data-testid="accounts-commercial-unavailable"]').textContent as string;
    // Habilitación comercial pendiente: no se afirma que el plan contratado excluya el módulo.
    expect(notice).toContain('solo consulta');
    expect(notice).not.toContain('habilitación comercial');
    expect(notice).not.toMatch(/plan contratado|no incluye/);
    expect(f.nativeElement.querySelector('[data-testid="accounts-open"]')).toBeNull();
    f.componentInstance.tab = 'products'; f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="product-new"]')).toBeNull();
  });

  it('estado de suscripción no confirmado: lo dice tal cual, sin inventar un plan', () => {
    api.availability.and.returnValue(of({ ...availability(false), commercial: { available: false, reason: 'ENTITLEMENT_UNAVAILABLE' } }));
    const f = TestBed.createComponent(AccountsPage); f.detectChanges();
    const notice = f.nativeElement.querySelector('[data-testid="accounts-commercial-unavailable"]').textContent as string;
    expect(notice).toContain('No pudimos confirmar el estado de la suscripción');
    expect(notice).not.toMatch(/plan contratado|no incluye/);
    expect(f.nativeElement.querySelector('[data-testid="accounts-open"]')).toBeNull();
  });

  it('la restricción regulatoria se informa aparte de la comercial y solo cuando existe', () => {
    const authorized = TestBed.createComponent(AccountsPage); authorized.detectChanges();
    expect(authorized.nativeElement.querySelector('[data-testid="accounts-regulatory-unavailable"]')).toBeNull();
    api.availability.and.returnValue(of(availability(true, false)));
    const f = TestBed.createComponent(AccountsPage); f.detectChanges();
    const notice = f.nativeElement.querySelector('[data-testid="accounts-regulatory-unavailable"]').textContent as string;
    expect(notice).toContain('Nuevas operaciones bloqueadas para Ahorro a la vista.');
    expect(notice).not.toContain('Depósito a plazo');
    expect(f.nativeElement.querySelector('[data-testid="accounts-commercial-unavailable"]')).toBeNull();
  });

  it('164: quien aprueba retiros ve la bandeja de retiros por decidir; sin permiso no se consulta', () => {
    const f0 = TestBed.createComponent(AccountsPage); f0.detectChanges();
    expect(api.pendingWithdrawals).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    permissions = ['accounts.view', 'accounts.withdrawals.approve'];
    api.pendingWithdrawals.and.returnValue(of({ items: [{ id: 'w-1', accountId: 'acc-1', accountNumber: 'AHO-2026-000001',
      holderFirstName: 'Ana', holderLastName: 'Díaz', amount: '6000.00', currency: 'DOP', requestedByName: 'Cajero',
      requestedAt: '2026-10-19T10:00:00Z', effectiveStatus: 'PENDING_APPROVAL', expiresAt: '2026-10-19T18:00:00Z',
      capabilities: { selfApprovalBlocked: false } } as never], total: 1, page: 1, pageSize: 20 }));
    TestBed.configureTestingModule({ imports: [AccountsPage], providers: [provideRouter([]), { provide: AccountsApi, useValue: api },
      { provide: SessionService, useValue: { hasPermission: (p: string) => permissions.includes(p) } },
      { provide: ConfirmationService, useValue: confirmation }, { provide: ToastService, useValue: toast },
      { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({}) }, queryParamMap: of(convertToParamMap({ pestana: 'requests' })) } }] });
    const f = TestBed.createComponent(AccountsPage); f.detectChanges();
    expect(api.pendingWithdrawals).toHaveBeenCalled();
    expect(f.nativeElement.querySelector('[data-testid="pending-withdrawals-table"]').textContent).toContain('6,000.00');
  });

  it('sin permiso accounts.open no muestra solicitar apertura', () => {
    permissions = ['accounts.view'];
    const f = TestBed.createComponent(AccountsPage); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="accounts-open"]')).toBeNull();
  });

  it('la solicitud propia no muestra aprobar ni rechazar, aunque el usuario tenga permiso', () => {
    api.accounts.and.returnValue(of({ items: [account({ capabilities: { canApprove: false, canReject: false, canSuspend: false,
      canReactivate: false, canRestrict: false, canClose: false, selfApprovalBlocked: true } })], total: 1, page: 1, pageSize: 25,
      monetaryOperations: 'NOT_IMPLEMENTED' }));
    const f = TestBed.createComponent(AccountsPage); f.detectChanges(); f.componentInstance.tab = 'requests'; f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges();
    const table = f.nativeElement.querySelector('[data-testid="requests-table"]');
    expect(table.textContent).toContain('debe aprobarla otra persona');
    expect([...table.querySelectorAll('button')].length).toBe(0);
  });

  it('aprueba con motivo y versión optimista; cancelar no envía nada', async () => {
    const f = TestBed.createComponent(AccountsPage); f.detectChanges();
    confirmation.askReason.and.resolveTo(null);
    await f.componentInstance.decide(account(), true);
    expect(api.decide).not.toHaveBeenCalled();
    confirmation.askReason.and.resolveTo('Verificado');
    api.decide.and.returnValue(of({ ...account({ status: 'ACTIVE', accountNumber: 'AHO-2026-000001' }), parties: [], events: [] }));
    await f.componentInstance.decide(account(), true);
    expect(api.decide).toHaveBeenCalledWith('acc-1', 'approve', 1, 'Verificado');
    expect(toast.success).toHaveBeenCalledWith('Cuenta AHO-2026-000001 activada.');
  });

  it('la apertura conserva la clave idempotente al fallar y la reutiliza al reintentar', () => {
    const f = TestBed.createComponent(AccountsPage); f.detectChanges();
    const page = f.componentInstance;
    page.startOpening();
    page.selectOpeningClient('c-1');
    const key = page.opening.key;
    api.requestOpening.and.returnValue(throwError(() => ({ error: { message: 'ACCOUNT_IDENTITY_DOCUMENT_REQUIRED' } })));
    page.submitOpening();
    expect(page.opening.error).toContain('ACCOUNT_IDENTITY_DOCUMENT_REQUIRED');
    page.submitOpening();
    expect(api.requestOpening.calls.allArgs().map(args => args[2])).toEqual([key, key]);
    expect(api.requestOpening.calls.argsFor(0)).toEqual(['p-1', 'c-1', key, null]);
  });

  it('los tipos no disponibles explican su bloqueo y no se ofrecen para configurar', () => {
    const f = TestBed.createComponent(AccountsPage); f.detectChanges(); f.componentInstance.settingsMode = true; f.componentInstance.tab = 'configuration'; f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges();
    const types = f.nativeElement.querySelector('[data-testid="account-types"]').textContent;
    expect(types).toContain('Todavía no disponible');
    expect(types).toContain('No puede activarse cambiando su nombre');
    expect(types).not.toMatch(/DEPOSIT_TAKING|CUSTOMER_BALANCE|INTERNAL_ONLY|Reservado/);
    expect(f.componentInstance.configurableTypes.map(t => t.code)).toEqual(['SAVINGS_DEMAND']);
  });

  it('configuración explica la declaración responsable sin presentarla como licencia gubernamental', () => {
    api.availability.and.returnValue(of(availability(true, false)));
    const f = TestBed.createComponent(AccountsPage); f.detectChanges();
    f.componentInstance.settingsMode = true; f.componentInstance.tab = 'configuration'; f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges();
    const text = f.nativeElement.textContent as string;
    expect(text).toContain('Habilitación de tipos de cuenta');
    expect(text).toContain('licencia gubernamental');
    expect(text).toContain('respaldo documental');
    expect(text).not.toMatch(/Plan sin el módulo|tres llaves|clave /);
    expect(f.nativeElement.querySelector('[data-testid="enablement-edit"]')).toBeNull();
  });

  it('personalización conserva ocho campos y no aparece ni guarda sin permiso', async () => {
    const defaults = { 'client.singular': 'Cliente', 'client.plural': 'Clientes', 'account.singular': 'Cuenta', 'account.plural': 'Cuentas',
      'holder.singular': 'Titular', 'holder.plural': 'Titulares', 'authorized.singular': 'Autorizado', 'authorized.plural': 'Autorizados' };
    api.terminology.and.returnValue(of({ labels: defaults, defaults }));
    permissions = ['accounts.view'];
    const f = TestBed.createComponent(AccountsPage); f.detectChanges(); f.componentInstance.settingsMode = true; f.componentInstance.tab = 'configuration';
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges();
    await f.whenStable(); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="terminology-form"]')).toBeNull();
    f.componentInstance.termDraft['account.singular'] = 'Libreta';
    f.componentInstance.saveTerms();
    expect(api.saveTerminology).not.toHaveBeenCalled();
    permissions.push('organization.manage');
    f.componentInstance.tab = 'names'; f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges();
    const form = f.nativeElement.querySelector('[data-testid="terminology-form"]') as HTMLFormElement;
    expect(form.querySelectorAll('fieldset').length).toBe(4); expect(form.querySelectorAll('input').length).toBe(8);
    expect(form.textContent).toContain('Singular'); expect(form.textContent).toContain('Plural');
    api.saveTerminology.and.returnValue(of({ labels: defaults, defaults }));
    f.componentInstance.saveTerms();
    expect(Object.keys(api.saveTerminology.calls.mostRecent().args[0]).sort()).toEqual(Object.keys(defaults).sort());
  });

  it('si la operación está bloqueada, el producto no se configura', () => {
    api.availability.and.returnValue(of(availability(true, false)));
    const f = TestBed.createComponent(AccountsPage); f.detectChanges(); f.componentInstance.settingsMode = true; f.componentInstance.tab = 'configuration'; f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges();
    expect(f.componentInstance.productAvailabilityLabel(availability(true, false).types[0]!)).toBe('Operación bloqueada');
    expect(f.componentInstance.configurableTypes.length).toBe(0);
  });

  it('el producto nuevo siempre exige aprobación independiente', () => {
    const f = TestBed.createComponent(AccountsPage); f.detectChanges();
    const page = f.componentInstance;
    page.newProduct();
    page.productForm!.code = 'AHO-02'; page.productForm!.name = 'Ahorro plus';
    api.createProduct.and.returnValue(of({ ...(page.products[0]!), code: 'AHO-02' }));
    page.saveProduct();
    expect(api.createProduct.calls.argsFor(0)[2].requiresOpeningApproval).toBeTrue();
  });

  it('listado y totales: una respuesta tardía de un filtro anterior no pisa la del filtro nuevo', () => {
    const f = TestBed.createComponent(AccountsPage); f.detectChanges(); const page = f.componentInstance;
    const oldList = new Subject<any>(), oldTotals = new Subject<any>();
    api.accounts.and.returnValues(oldList, of({ items: [], total: 0, page: 1, pageSize: 25, monetaryOperations: 'NOT_IMPLEMENTED' as const }));
    api.accountsSummary.and.returnValues(oldTotals, of({ totals: [] }));
    page.loadAccounts();
    page.filters.activity = 'DORMANT'; page.loadAccounts();
    oldList.next({ items: [account()], total: 1, page: 1, pageSize: 25, monetaryOperations: 'NOT_IMPLEMENTED' });
    oldTotals.next({ totals: [{ currency: 'DOP', accounts: 1, activeAccounts: 1, ledgerBalance: '10.00', heldBalance: '0.00' }] });
    expect(page.accounts!.items.length).toBe(0);
    expect(page.totals).toEqual([]);
  });

  // --- Nueva versión de producto -------------------------------------------------------
  const vigente = () => ({ id: 'p-1', code: 'AHO-01', productType: 'SAVINGS_DEMAND' as const, productTypeLabel: 'Ahorro a la vista',
    status: 'ACTIVE' as const, currentVersion: 3, regulatoryClass: 'DEPOSIT_TAKING', family: 'AHO', name: 'Ahorro', description: 'Cuenta base',
    currency: 'DOP', requiresAffiliation: false, affiliationType: null, minDueDiligenceLevel: 'STANDARD' as const, requiresIdentityDocument: true,
    requiresOpeningApproval: true, maxAccountsPerClient: 2, minOpeningAmount: '100.00', minBalance: '500.00',
    maxWithdrawalPerOperation: '10000.00', maxWithdrawalPerDay: '50000.00', dualControlThreshold: '20000.00', dormancyDays: 365,
    transfersEnabled: true, maxTransferPerOperation: null, maxTransferPerDay: '1000.00', transferApprovalThreshold: null,
    loanPaymentsEnabled: true, loanPaymentApprovalThreshold: '3000.00', loanAutodebitEnabled: true });
  const versionPage = () => {
    api.products.and.returnValue(of({ items: [vigente()] }));
    api.product.and.returnValue(of({ ...vigente(), versions: [
      { version: 3, name: 'Ahorro', changeReason: 'Límites de retiro', createdAt: '2026-11-01T10:00:00Z', createdByName: 'Ana Admin' },
      { version: 1, name: 'Ahorro', changeReason: 'Configuración inicial del producto', createdAt: '2026-10-01T10:00:00Z', createdByName: null }] }));
    const f = TestBed.createComponent(AccountsPage); f.detectChanges();
    f.componentInstance.settingsMode = true; f.componentInstance.tab = 'products';
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges();
    return f;
  };

  it('versiones: muestra comparación con valores anteriores y propuestos sin publicar', () => {
    const f = versionPage(); const page = f.componentInstance;
    page.newVersion(page.products[0]!); page.productForm!.dormancyDays = 180;
    page.productForm!.minBalance = '800.00'; f.detectChanges();
    const comparison = f.nativeElement.querySelector('[data-testid="product-comparison"]');
    expect(comparison).not.toBeNull();
    expect(comparison?.textContent).toContain('365'); expect(comparison?.textContent).toContain('180');
    expect(comparison?.textContent).toContain('500.00'); expect(comparison?.textContent).toContain('800.00');
    expect(api.publishVersion).not.toHaveBeenCalled();
  });

  it('versiones: permite consultar historia sin iniciar edición ni publicar', () => {
    const f = versionPage(); const page = f.componentInstance;
    const history = f.nativeElement.querySelector('[data-testid="product-history"]') as HTMLButtonElement;
    expect(history).not.toBeNull(); history?.click(); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="product-history-panel"]')?.textContent).toContain('Ana Admin');
    expect(page.productForm).toBeNull(); expect(api.publishVersion).not.toHaveBeenCalled();
  });

  it('historial: un fallo no se convierte en lista vacía y se puede reintentar', () => {
    const f = versionPage(); const page = f.componentInstance;
    api.product.and.returnValue(throwError(() => ({ status: 503 })));
    page.showProductHistory(page.products[0]!); f.detectChanges();
    expect(page.historyError).toBeTruthy(); expect(page.productHistory).toBeNull();
    expect(f.nativeElement.querySelector('[data-testid="product-history-panel"]')?.textContent).not.toContain('No hay versiones registradas');
    api.product.and.returnValue(of({ ...vigente(), versions: [{ version: 3, name: 'Ahorro', changeReason: 'Cambio', createdAt: '2026-11-01T10:00:00Z' }] }));
    page.showProductHistory(page.products[0]!); expect(page.historyError).toBe('');
    expect(page.productHistory?.length).toBe(1);
  });

  it('historial: cerrar invalida respuestas tardías sin volver a abrirlo', () => {
    const f = versionPage(); const page = f.componentInstance;
    const late = new Subject<ReturnType<typeof vigente>>(); api.product.and.returnValue(late);
    page.showProductHistory(page.products[0]!); page.closeProductHistory(); late.next(vigente());
    expect(page.historyProductId).toBeNull(); expect(page.productHistory).toBeNull();
    expect(api.publishVersion).not.toHaveBeenCalled();
  });

  it('nueva versión: parte de la vigente, no publica sin cambios y conserva todo lo que no se toca', () => {
    const f = versionPage(); const page = f.componentInstance;
    const button = f.nativeElement.querySelector('[data-testid="product-version"]') as HTMLButtonElement;
    expect(button.textContent).toContain('Nueva versión');
    button.click(); f.detectChanges();
    const form = page.productForm!;
    expect(form.mode).toBe('version');
    expect(form.expectedVersion).toBe(3);
    expect(form.minBalance).toBe('500.00');
    expect(form.changeReason).toBe('');
    expect(page.productUnchanged).toBeTrue();
    const dialog = f.nativeElement.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.textContent).toContain('Nueva versión');
    expect(dialog.textContent).toContain('solicitudes pendientes conservan la versión con la que se pidieron');
    expect(dialog.querySelector('[data-testid="product-code"]')).toBeNull();
    expect(dialog.querySelector('[data-testid="product-unchanged"]')).not.toBeNull();
    expect((dialog.querySelector('[data-testid="product-save"]') as HTMLButtonElement).textContent).toContain('Publicar versión 4');
    expect(dialog.querySelector('[data-testid="product-version-history"]')!.textContent).toContain('Ana Admin');
    page.saveProduct();
    expect(api.publishVersion).not.toHaveBeenCalled();

    form.dormancyDays = 180; form.changeReason = 'Plazo de inactividad más corto';
    expect(page.productUnchanged).toBeFalse();
    api.publishVersion.and.returnValue(of({ ...vigente(), currentVersion: 4, dormancyDays: 180 }));
    page.saveProduct();
    const [id, input, expected] = api.publishVersion.calls.mostRecent().args;
    expect(id).toBe('p-1'); expect(expected).toBe(3);
    expect(input).toEqual(jasmine.objectContaining({ dormancyDays: 180, changeReason: 'Plazo de inactividad más corto',
      minOpeningAmount: '100.00', minBalance: '500.00', maxWithdrawalPerOperation: '10000.00', maxWithdrawalPerDay: '50000.00',
      dualControlThreshold: '20000.00', minDueDiligenceLevel: 'STANDARD', maxAccountsPerClient: 2, description: 'Cuenta base',
      transfersEnabled: true, maxTransferPerDay: '1000.00', loanPaymentsEnabled: true, loanPaymentApprovalThreshold: '3000.00',
      loanAutodebitEnabled: true, requiresOpeningApproval: true }));
    expect(toast.success.calls.mostRecent().args[0]).toContain('Versión 4 de AHO-01 publicada');
    expect(page.productForm).toBeNull();
  });

  it('nueva versión: si otra persona publicó antes, bloquea publicar y permite partir de la vigente', () => {
    const f = versionPage(); const page = f.componentInstance;
    page.newVersion(page.products[0]!);
    page.productForm!.minBalance = '0.00'; page.productForm!.changeReason = 'Sin saldo mínimo';
    api.publishVersion.and.returnValue(throwError(() => ({ status: 409, error: { code: 'ACCOUNT_PRODUCT_VERSION_STALE',
      message: 'Otra persona publicó la versión 4 de este producto mientras lo editabas.' } })));
    page.saveProduct(); f.detectChanges();
    expect(page.productStale).toBeTrue();
    expect(page.productError).toContain('Otra persona publicó');
    const dialog = f.nativeElement.querySelector('[role="dialog"]') as HTMLElement;
    expect((dialog.querySelector('[data-testid="product-save"]') as HTMLButtonElement).disabled).toBeTrue();
    page.saveProduct();
    expect(api.publishVersion).toHaveBeenCalledTimes(1);
    api.product.and.returnValue(of({ ...vigente(), currentVersion: 4, minBalance: '800.00', versions: [] }));
    (dialog.querySelector('[data-testid="product-version-reload"]') as HTMLButtonElement).click(); f.detectChanges();
    expect(page.productStale).toBeFalse();
    expect(page.productForm!.expectedVersion).toBe(4);
    expect(page.productForm!.minBalance).toBe('800.00');
    expect(page.productForm!.changeReason).toBe('');
  });

  it('nueva versión: cerrar con cambios pide confirmación; sin cambios cierra directamente', async () => {
    const f = versionPage(); const page = f.componentInstance;
    page.newVersion(page.products[0]!);
    await page.closeProduct();
    expect(confirmation.ask).not.toHaveBeenCalled();
    expect(page.productForm).toBeNull();
    page.newVersion(page.products[0]!); page.productForm!.maxAccountsPerClient = 5;
    confirmation.ask.and.resolveTo(false);
    await page.closeProduct();
    expect(confirmation.ask).toHaveBeenCalledTimes(1);
    expect(page.productForm).not.toBeNull();
    confirmation.ask.and.resolveTo(true);
    await page.closeProduct();
    expect(page.productForm).toBeNull();
  });

  it('nueva versión: sin permiso de productos o sin habilitación comercial no se ofrece', () => {
    api.availability.and.returnValue(of(availability(false)));
    const f = versionPage();
    expect(f.componentInstance.canVersion(f.componentInstance.products[0]!)).toBeFalse();
    expect(f.nativeElement.querySelector('[data-testid="product-version"]')).toBeNull();
    f.componentInstance.newVersion(f.componentInstance.products[0]!);
    expect(f.componentInstance.productForm).toBeNull();
  });

  it('producto nuevo: los límites de saldo y retiros se envían como texto exacto, vacíos sin límite', () => {
    const f = TestBed.createComponent(AccountsPage); f.detectChanges(); const page = f.componentInstance;
    api.createProduct.and.returnValue(of({ ...(page.products[0]!), code: 'AHO-05' }));
    page.newProduct(); Object.assign(page.productForm!, { code: 'AHO-05', name: 'Ahorro con límites', minBalance: ' 250.50 ',
      dualControlThreshold: '15000', maxWithdrawalPerDay: '' });
    page.saveProduct();
    const input = api.createProduct.calls.mostRecent().args[2];
    expect(input.minBalance).toBe('250.50');
    expect(input.dualControlThreshold).toBe('15000');
    expect(input.maxWithdrawalPerDay).toBeNull();
    expect(input.minOpeningAmount).toBeNull();
  });

  it('inactividad: el producto nuevo envía los días y sin ellos queda sin seguimiento', () => {
    const f = TestBed.createComponent(AccountsPage); f.detectChanges(); const page = f.componentInstance;
    api.createProduct.and.returnValue(of({ ...(page.products[0]!), code: 'AHO-03' }));
    page.newProduct(); page.productForm!.code = 'AHO-03'; page.productForm!.name = 'Ahorro con seguimiento';
    page.productForm!.dormancyDays = 365; page.saveProduct();
    expect(api.createProduct.calls.mostRecent().args[2].dormancyDays).toBe(365);
    page.newProduct(); page.productForm!.code = 'AHO-04'; page.productForm!.name = 'Ahorro sin seguimiento'; page.saveProduct();
    expect(api.createProduct.calls.mostRecent().args[2].dormancyDays).toBeNull();
  });

  it('inactividad: marca la fila, filtra en el servidor y la cuenta en los totales', () => {
    api.accounts.and.returnValue(of({ items: [account({ id: 'acc-d', status: 'ACTIVE', activityState: 'DORMANT', lastCustomerActivityOn: '2026-05-01',
      dormantOn: '2026-07-30' }), account({ id: 'acc-s', status: 'ACTIVE', activityState: 'APPROACHING', lastCustomerActivityOn: '2026-08-15' }),
      account({ id: 'acc-a', status: 'ACTIVE', activityState: 'ACTIVE' })], total: 3, page: 1, pageSize: 25, monetaryOperations: 'NOT_IMPLEMENTED' as const }));
    api.accountsSummary.and.returnValue(of({ totals: [{ currency: 'DOP', accounts: 3, activeAccounts: 3, dormantAccounts: 1, ledgerBalance: '0.00', heldBalance: '0.00' }] }));
    const f = TestBed.createComponent(AccountsPage); f.detectChanges(); const page = f.componentInstance;
    const flags = [...f.nativeElement.querySelectorAll('[data-testid="account-activity"]')] as HTMLElement[];
    expect(flags.map(flag => flag.textContent?.trim())).toEqual(['Inactiva', 'Próxima a inactividad']);
    expect(flags[0]!.title).toContain('01/05/2026');
    expect(f.nativeElement.querySelector('[data-testid="accounts-totals"]').textContent).toContain('1 inactiva');
    page.filters.activity = 'DORMANT'; page.applyFilters();
    expect(api.accounts).toHaveBeenCalledWith(jasmine.objectContaining({ activity: 'DORMANT', page: 1 }));
    expect(api.accountsSummary).toHaveBeenCalledWith({ status: '', activity: 'DORMANT', search: '' });
  });

  it('inactividad: la ficha lo explica sin bloquear y sin mostrar nada cuando no aplica', () => {
    const caps = { canApprove: false, canReject: false, canSuspend: true, canReactivate: false, canRestrict: true, canClose: false, selfApprovalBlocked: false };
    api.account.and.returnValue(of({ ...account({ status: 'ACTIVE', ledgerBalance: '10.00', activityState: 'DORMANT', lastCustomerActivityOn: '2026-05-01',
      dormantOn: '2026-07-30', capabilities: caps }), parties: [], events: [] }));
    let f = TestBed.createComponent(AccountDetailPage); f.detectChanges();
    const notice = f.nativeElement.querySelector('[data-testid="account-dormancy"]').textContent;
    expect(notice).toContain('Cuenta inactiva desde el 30/07/2026');
    expect(notice).toContain('desde el 01/05/2026');
    expect(notice).toContain('la cuenta sigue operando');
    expect([...f.nativeElement.querySelectorAll('button')].some((b: HTMLElement) => b.textContent?.includes('Suspender'))).toBeTrue();
    api.account.and.returnValue(of({ ...account({ status: 'ACTIVE', activityState: 'APPROACHING', lastCustomerActivityOn: '2026-08-15',
      dormantOn: '2026-11-13', capabilities: caps }), parties: [], events: [] }));
    f = TestBed.createComponent(AccountDetailPage); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="account-dormancy"]').textContent).toContain('se considerará inactiva el 13/11/2026');
    api.account.and.returnValue(of({ ...account({ status: 'ACTIVE', activityState: 'NOT_APPLICABLE', capabilities: caps }), parties: [], events: [] }));
    f = TestBed.createComponent(AccountDetailPage); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="account-dormancy"]')).toBeNull();
  });

  it('el detalle muestra solo las acciones que el backend permite; sin permiso de depósito no hay botón de dinero', () => {
    const detail: CustomerAccountDetail = { ...account({ status: 'ACTIVE', accountNumber: 'AHO-2026-000001', capabilities: {
      canApprove: false, canReject: false, canSuspend: true, canReactivate: false, canRestrict: true, canClose: true, selfApprovalBlocked: false } }),
    parties: [{ id: 'pt', clientId: 'c-1', role: 'PRIMARY_HOLDER', validFrom: '2026-10-18', validUntil: null, firstName: 'Ana', lastName: 'Díaz' }],
    events: [{ id: 'e1', eventType: 'APPROVED', previousStatus: 'PENDING_APPROVAL', newStatus: 'ACTIVE', previousRestriction: 'NONE',
      newRestriction: 'NONE', reason: 'ok', createdAt: '2026-10-18T10:00:00Z', actorName: 'Revisor' }] };
    api.account.and.returnValue(of(detail));
    const f = TestBed.createComponent(AccountDetailPage); f.detectChanges();
    const el: HTMLElement = f.nativeElement;
    expect(el.querySelector('[data-testid="account-number"]')!.textContent).toContain('AHO-2026-000001');
    expect(el.querySelector('[data-testid="account-balance"]')!.textContent).toContain('0.00 DOP');
    expect(el.querySelector('[data-testid="account-approve"]')).toBeNull();
    const labels = [...el.querySelectorAll('button')].map(b => b.textContent ?? '');
    expect(labels.some(l => l.includes('Suspender'))).toBeTrue();
    expect(labels.some(l => MONEY_WORDS.test(l))).toBeFalse();
    expect(el.querySelector('[data-testid="account-events"]')!.textContent).toContain('Apertura aprobada');
  });

  it('una cuenta con saldo no ofrece el cierre ordinario: explica el cierre con saldo o lo ofrece; sin saldo no hace falta el aviso', () => {
    const caps = { canApprove: false, canReject: false, canSuspend: true, canReactivate: false, canRestrict: true, canClose: false, selfApprovalBlocked: false };
    api.account.and.returnValue(of({ ...account({ status: 'ACTIVE', ledgerBalance: '250.00', capabilities: caps }), parties: [], events: [] }));
    let f = TestBed.createComponent(AccountDetailPage); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="account-close-guidance"]').textContent).toContain('Cerrar la cuenta con saldo');
    expect([...f.nativeElement.querySelectorAll('button')].some((b: HTMLElement) => b.textContent?.includes('Cerrar cuenta'))).toBeFalse();
    // 187: quien puede cerrar con saldo no necesita el aviso: tiene el formulario.
    api.account.and.returnValue(of({ ...account({ status: 'ACTIVE', ledgerBalance: '250.00', capabilities: { ...caps, canCloseWithBalance: true } }), parties: [], events: [] }));
    f = TestBed.createComponent(AccountDetailPage); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="account-close-guidance"]')).toBeNull();
    expect(f.nativeElement.querySelector('[data-testid="closing-start"]')).not.toBeNull();
    api.account.and.returnValue(of({ ...account({ status: 'ACTIVE', ledgerBalance: '0.00', capabilities: { ...caps, canClose: true } }), parties: [], events: [] }));
    f = TestBed.createComponent(AccountDetailPage); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="account-close-guidance"]')).toBeNull();
    // Sin facultad para gestionar la cuenta (canRestrict falso) tampoco se muestra.
    api.account.and.returnValue(of({ ...account({ status: 'ACTIVE', ledgerBalance: '250.00', capabilities: { ...caps, canRestrict: false } }), parties: [], events: [] }));
    f = TestBed.createComponent(AccountDetailPage); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="account-close-guidance"]')).toBeNull();
  });

  it('el detalle de una solicitud propia avisa que decide otra persona', () => {
    api.account.and.returnValue(of({ ...account({ capabilities: { canApprove: false, canReject: false, canSuspend: false, canReactivate: false,
      canRestrict: false, canClose: false, selfApprovalBlocked: true } }), parties: [], events: [] }));
    const f = TestBed.createComponent(AccountDetailPage); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="self-approval-blocked"]')).not.toBeNull();
    expect(f.nativeElement.querySelector('[data-testid="account-approve"]')).toBeNull();
  });

  describe('ficha del cliente', () => {
    const profile = (overrides: Partial<ComplianceProfile> = {}): ComplianceProfile => ({ clientId: 'c-1', state: 'PENDING_REVIEW', canReviewLatest: false,
      history: [], current: { id: 'prof-1', version: 1, nationality: 'DO', residenceCountry: 'DO', pepStatus: 'NOT_PEP', economicActivity: 'Comercio',
        sourceOfFunds: 'SALARY', sourceOfFundsDetail: null, expectedMonthlyBand: 'UP_TO_25K', riskRating: 'LOW', dueDiligenceLevel: 'STANDARD',
        nextReviewOn: '2030-01-01', preparedByName: 'Yo', preparedAt: '2026-10-18', decision: null, reviewReason: null, reviewedByName: null, reviewedAt: null },
      ...overrides });
    function mount(inQueue = false) {
      api.clientAccounts.and.returnValue(of({ items: [account({ status: 'ACTIVE', accountNumber: 'AHO-2026-000001' })] }));
      api.affiliations.and.returnValue(of({ items: [] }));
      const f = TestBed.createComponent(ClientAccountsPanelComponent);
      f.componentRef.setInput('clientId', 'c-1'); f.componentRef.setInput('clientApproved', true);
      f.componentRef.setInput('inQueue', inQueue);
      f.detectChanges();
      return f;
    }

    it('sin permisos de cuentas ni cumplimiento solo consulta afiliaciones', () => {
      permissions = ['clients.view'];
      const f = mount();
      expect(api.clientAccounts).not.toHaveBeenCalled();
      expect(api.compliance).not.toHaveBeenCalled();
      expect(f.nativeElement.querySelector('[data-testid="client-accounts"]')).toBeNull();
      expect(f.nativeElement.querySelector('[data-testid="client-affiliations"]')).not.toBeNull();
    });

    it('explica socio vigente y lleva del rechazo al registro sin afiliar automáticamente', () => {
      const f=mount();const panel=f.componentInstance;
      panel.opening.productId='p-1';
      api.requestOpening.and.returnValue(throwError(()=>({error:{code:'ACCOUNT_AFFILIATION_REQUIRED',message:'La apertura en esta cooperativa requiere que el cliente sea socio vigente.'}})));
      panel.requestOpening();f.detectChanges();
      const warning=f.nativeElement.querySelector('[data-testid="opening-affiliation-required"]');
      expect(warning.textContent).toContain('Registra al cliente como socio');
      expect(f.nativeElement.querySelector('[data-testid="client-affiliations"]').textContent).not.toContain('Opcional.');
      expect(f.nativeElement.querySelector('[data-testid="client-affiliations"]').textContent).toContain('Registrar como socio');
      const date=f.nativeElement.querySelector('#affiliation-start') as HTMLInputElement;
      spyOn(date,'scrollIntoView');warning.querySelector('button').click();
      expect(document.activeElement).toBe(date);
      expect(api.createAffiliation).not.toHaveBeenCalled();
    });

    it('sin permiso de gestionar explica quién puede registrar al socio y no ofrece hacerlo', () => {
      permissions=['clients.view','accounts.view','accounts.open'];const f=mount();f.componentInstance.opening.productId='p-1';
      api.requestOpening.and.returnValue(throwError(()=>({error:{code:'ACCOUNT_AFFILIATION_REQUIRED',message:'Hace falta afiliación vigente.'}})));
      f.componentInstance.requestOpening();f.detectChanges();
      const warning=f.nativeElement.querySelector('[data-testid="opening-affiliation-required"]');
      expect(warning.textContent).toContain('Una persona con permiso para gestionar cuentas');
      expect(warning.querySelector('button')).toBeNull();
      expect(f.nativeElement.querySelector('.member-registration')).toBeNull();
    });

    it('registra al socio usando la API existente sin solicitar ni activar cuentas', () => {
      const f=mount();const panel=f.componentInstance;
      api.createAffiliation.and.returnValue(of({id:'member-1',clientId:'c-1',affiliationType:'MEMBER',memberReference:null,status:'ACTIVE',startedOn:'2026-11-01',endedOn:null,endedReason:null}));
      panel.affiliation={startedOn:'2026-11-01',memberReference:''};panel.openingAffiliationError='Falta socio';panel.addAffiliation();
      expect(api.createAffiliation).toHaveBeenCalledWith('c-1','2026-11-01',null,jasmine.stringMatching(/^[0-9a-f-]{36}$/));
      expect(panel.openingAffiliationError).toBe('');
      expect(api.requestOpening).not.toHaveBeenCalled();
    });

    it('anticipa socio requerido y bloquea el POST antes de enviar la apertura', () => {
      api.openingContext.and.returnValue(of({clientId:'c-1',branchName:'Principal',items:[{productId:'p-1',eligible:false,code:'ACCOUNT_AFFILIATION_REQUIRED',message:'Se requiere socio vigente.'}],capacity:{used:0,limit:5,remaining:5,canRequest:true}}));
      const f=mount();const panel=f.componentInstance;panel.opening.productId='p-1';f.componentRef.injector.get(ChangeDetectorRef).markForCheck();f.detectChanges();
      expect(api.openingContext).toHaveBeenCalledWith('c-1');
      expect(f.nativeElement.querySelector('[data-testid="client-opening-requirement"]').textContent).toContain('Se requiere socio vigente');
      expect(f.nativeElement.querySelector('[data-testid="client-opening-submit"]').disabled).toBeTrue();
      panel.requestOpening();expect(api.requestOpening).not.toHaveBeenCalled();expect(api.createAffiliation).not.toHaveBeenCalled();
    });

    it('una consulta anterior no sustituye la comprobación más reciente del cliente',()=>{
      const f=mount(),older=new Subject<any>(),newer=new Subject<any>();
      api.openingContext.and.returnValues(older,newer);const panel=f.componentInstance;
      panel.checkOpeningRequirements();panel.checkOpeningRequirements();
      const context={clientId:'c-1',branchName:'Principal',items:[{productId:'p-1',eligible:true,code:null,message:null}],capacity:{used:0,limit:5,remaining:5,canRequest:true}};
      newer.next(context);older.next({...context,items:[{productId:'p-1',eligible:false,code:'ACCOUNT_AFFILIATION_REQUIRED',message:'Respuesta antigua'}]});
      panel.opening.productId='p-1';expect(panel.openingAllowed).toBeTrue();
    });

    it('un fallo técnico de comprobación no se presenta como falta de socio ni permite enviar',()=>{
      api.openingContext.and.returnValue(throwError(()=>({status:503,error:{message:'Comprobación no disponible'}})));
      const f=mount();f.componentInstance.opening.productId='p-1';f.detectChanges();
      expect(f.nativeElement.textContent).toContain('Comprobación no disponible');expect(f.componentInstance.openingAllowed).toBeFalse();
      f.componentInstance.requestOpening();expect(api.requestOpening).not.toHaveBeenCalled();
    });

    it('la vista de subsanación reutiliza afiliaciones sin cargar cuentas ni ofrecer otra apertura',()=>{
      api.affiliations.and.returnValue(of({items:[]}));const f=TestBed.createComponent(ClientAccountsPanelComponent);
      f.componentRef.setInput('clientId','c-1');f.componentRef.setInput('clientApproved',true);f.componentRef.setInput('section','affiliations');f.detectChanges();
      expect(f.nativeElement.querySelector('[data-testid="client-accounts"]')).toBeNull();expect(f.nativeElement.querySelector('.member-registration')).not.toBeNull();
      expect(api.clientAccounts).not.toHaveBeenCalled();expect(api.openingContext).not.toHaveBeenCalled();
    });

    it('en Cuentas muestra el resumen y enlaza al expediente sin acciones de revisión',()=>{
      permissions=['clients.compliance.view','clients.compliance.edit','clients.compliance.review'];
      api.compliance.and.returnValue(of(profile({canReviewLatest:true})));
      const f=mount();
      expect(f.nativeElement.querySelector('a[href="/cumplimiento/expedientes/c-1"]')).not.toBeNull();
      expect(f.nativeElement.querySelector('[data-testid="compliance-approve"]')).toBeNull();
      expect(f.nativeElement.querySelector('[data-testid="compliance-prepare"]')).toBeNull();
    });

    it('quien preparó el perfil no ve aprobar; ve el aviso de revisión independiente', () => {
      permissions = ['accounts.view', 'clients.compliance.view', 'clients.compliance.edit', 'clients.compliance.review'];
      api.compliance.and.returnValue(of(profile()));
      const f = mount(true);
      expect(f.nativeElement.querySelector('[data-testid="compliance-approve"]')).toBeNull();
      expect(f.nativeElement.querySelector('[data-testid="compliance-self-review"]')).not.toBeNull();
      expect(f.nativeElement.textContent).toContain('AHO-2026-000001');
    });

    it('no muestra el cumplimiento del cliente anterior si su respuesta llega tarde',()=>{
      permissions=['clients.compliance.view'];const previous=new Subject<ComplianceProfile>();api.compliance.and.returnValues(previous,of(profile({clientId:'c-2',current:null,state:'MISSING'})));
      const f=mount(true);f.componentRef.setInput('clientId','c-2');f.detectChanges();previous.next(profile());previous.complete();
      expect(f.componentInstance.compliance?.clientId).toBe('c-2');expect(f.componentInstance.compliance?.current).toBeNull();
    });
    it('exige evaluación explícita sin riesgo, fondos, volumen ni PEP preseleccionados',async()=>{
      permissions=['clients.compliance.view','clients.compliance.edit'];api.compliance.and.returnValue(of(profile({current:null,history:[],state:'MISSING',defaults:{economicActivity:'Ocupación verificada'}})));
      const f=mount(true);f.componentInstance.startProfile();f.componentRef.injector.get(ChangeDetectorRef).markForCheck();f.detectChanges();await f.whenStable();f.detectChanges();
      expect(f.componentInstance.profileForm?.riskRating).toBe('');expect(f.componentInstance.profileForm?.pepStatus).toBe('');expect(f.componentInstance.profileForm?.sourceOfFunds).toBe('');expect(f.componentInstance.profileForm?.expectedMonthlyBand).toBe('');
      expect(f.componentInstance.profileForm?.economicActivity).toBe('Ocupación verificada');expect(f.nativeElement.textContent).toContain('República Dominicana');expect(f.nativeElement.querySelector('[data-testid="compliance-save"]').disabled).toBeTrue();
      f.componentInstance.saveProfile();expect(api.prepareCompliance).not.toHaveBeenCalled();
      f.componentInstance.profileForm!.riskRating='HIGH';f.componentInstance.profileForm!.dueDiligenceLevel='STANDARD';expect(f.componentInstance.profileRequiresEnhanced).toBeTrue();f.componentInstance.saveProfile();expect(api.prepareCompliance).not.toHaveBeenCalled();
    });
    it('explica la ausencia de un revisor sin ofrecer aprobación propia',()=>{
      permissions=['clients.compliance.view','clients.compliance.review'];api.compliance.and.returnValue(of(profile({
        reviewers:[], reviewBlockReason:'PREPARER',
        selfReviewPolicy:{policyVersion:1,status:'NO_APPROVED_PROCEDURE',available:false}
      })));const f=mount(true);
      expect(f.nativeElement.textContent).toContain('La autorrevisión no está habilitada para este procedimiento.');
      expect(f.nativeElement.textContent).toContain('No hay otra persona habilitada');expect(f.nativeElement.querySelector('[data-testid="compliance-approve"]')).toBeNull();
      // Un usuario operativo no recibe instrucciones ni acceso para administrar usuarios.
      expect(f.nativeElement.querySelector('a[href="/usuarios"]')).toBeNull();expect(f.nativeElement.textContent).not.toContain('permiso de revisión');
    });
    it('cumplimiento nunca envía a administrar usuarios, ni siquiera a quien tiene team.manage',()=>{
      permissions=['clients.compliance.view','clients.compliance.review','team.manage'];api.compliance.and.returnValue(of(profile({reviewers:[],reviewBlockReason:'PREPARER'})));const f=mount(true);
      expect(f.nativeElement.querySelector('a[href="/usuarios"]')).toBeNull();expect(f.nativeElement.textContent).not.toContain('Gestionar usuarios');
      expect(f.nativeElement.querySelector('[data-testid="compliance-next-step"]').textContent).toContain('queda en espera');
    });
    it('organiza el expediente en secciones y emite el nombre del cliente',()=>{
      permissions=['clients.compliance.view'];api.compliance.and.returnValue(of(profile({clientName:'Ana Díaz'})));const f=mount(true);
      const names:string[]=[];f.componentInstance.clientLoaded.subscribe(n=>names.push(n));f.componentInstance.load();f.detectChanges();
      const text=f.nativeElement.textContent;
      for(const section of ['Evaluación de riesgo y debida diligencia','Información del cliente','Revisión y decisión','Documentos y evidencias'])expect(text).toContain(section);
      expect(names).toEqual(['Ana Díaz']);
    });
    it('muestra una sola acción principal según el estado del expediente',()=>{
      permissions=['clients.compliance.view','clients.compliance.edit'];api.compliance.and.returnValue(of(profile({current:null,history:[],state:'MISSING'})));let f=mount(true);
      expect(f.nativeElement.querySelector('[data-testid="compliance-prepare"]').classList).toContain('primary');expect(f.nativeElement.querySelector('[data-testid="compliance-approve"]')).toBeNull();
      api.compliance.and.returnValue(of(profile({state:'CURRENT'})));f=mount(true);
      expect(f.nativeElement.querySelector('[data-testid="compliance-prepare"]').classList).not.toContain('primary');expect(f.nativeElement.querySelector('[data-testid="compliance-next-step"]').textContent).toContain('Perfil vigente');
    });
    it('otro revisor ve aprobar y envía la decisión con motivo', async () => {
      permissions = ['clients.compliance.view', 'clients.compliance.review'];
      api.compliance.and.returnValue(of(profile({ canReviewLatest: true })));
      const f = mount(true);
      expect(f.nativeElement.querySelector('[data-testid="compliance-approve"]')).not.toBeNull();
      confirmation.askReason.and.resolveTo('Revisado');
      api.reviewCompliance.and.returnValue(of(profile({ state: 'CURRENT' })));
      await f.componentInstance.review('APPROVED');
      expect(api.reviewCompliance).toHaveBeenCalledWith('c-1', 'prof-1', 'APPROVED', 'Revisado');
    });
  });
  it('separa operación y configuración sin cargar bandejas al administrar', () => {
    const route=TestBed.inject(ActivatedRoute) as unknown as {snapshot:{data?:Record<string,boolean>}};
    route.snapshot.data={accountsSettings:true};
    const f=TestBed.createComponent(AccountsPage);f.detectChanges();
    expect(f.componentInstance.settingsMode).toBeTrue();expect(f.componentInstance.settingsSections.map(s=>s.label)).toContain('Productos de cuentas');
    expect(api.accounts).not.toHaveBeenCalled();expect(api.pendingWithdrawals).not.toHaveBeenCalled();
    expect(f.nativeElement.querySelector('#accounts-tab-accounts')).toBeNull();
  });
  it('la vista operativa no contiene pestañas administrativas',()=>{
    const f=TestBed.createComponent(AccountsPage);f.detectChanges();
    expect(f.nativeElement.querySelector('#accounts-tab-products')).toBeNull();
    expect(f.nativeElement.querySelector('#accounts-tab-configuration')).toBeNull();
    expect(f.nativeElement.querySelector('a[href="/configuracion/cuentas"]')).not.toBeNull();
  });
  it('los marcadores antiguos apuntan a la sección nueva sin perder la intención',()=>{
    const route=TestBed.inject(ActivatedRoute) as unknown as {queryParamMap: unknown};
    route.queryParamMap=of(convertToParamMap({pestana:'configuration'}));
    const router=TestBed.inject(Router); const navigate=spyOn(router,'navigate').and.resolveTo(true);
    const f=TestBed.createComponent(AccountsPage);f.detectChanges();
    expect(navigate).toHaveBeenCalledWith(['/configuracion/cuentas'],jasmine.objectContaining({replaceUrl:true,queryParams:jasmine.objectContaining({seccion:'habilitacion',pestana:null})}));
  });

});

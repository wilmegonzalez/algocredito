import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { ConfirmationService } from '../../core/confirmation.service';
import { SessionService } from '../../core/session.service';
import { ToastService } from '../../core/toast.service';
import { AccountsApi } from './accounts-api.service';
import type { AccountsAvailability, CustomerAccount, CustomerAccountDetail, ComplianceProfile } from './accounts.models';
import { AccountsPage } from './pages/accounts.page';
import { AccountDetailPage } from './pages/account-detail.page';
import { ClientAccountsPanelComponent } from './components/client-accounts-panel.component';

/** Cuentas de Clientes, fase 1: la UI refleja capacidades del backend y nunca ofrece dinero. */
const MONEY_WORDS = /depositar|retirar|transferir|pagar desde|abonar|ajustar saldo|editar saldo/i;

function availability(commercial = true, authorized = true): AccountsAvailability {
  return {
    commercial: commercial ? { available: true, reason: null } : { available: false, reason: 'PROVIDER_CONTRACT_PENDING' },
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
  const confirmation = { askReason: jasmine.createSpy('askReason') };
  const toast = { success: jasmine.createSpy('success'), error: jasmine.createSpy('error'), info: jasmine.createSpy('info') };

  beforeEach(() => {
    permissions = ['accounts.view', 'accounts.open', 'accounts.approve', 'accounts.manage', 'accounts.products.manage', 'organization.manage'];
    api = jasmine.createSpyObj<AccountsApi>('AccountsApi', ['operations', 'statement', 'issuedStatements', 'movements', 'holds', 'placeHold', 'releaseHold', 'deposits', 'withdrawals', 'pendingWithdrawals', 'availability', 'terminology', 'saveTerminology', 'products', 'accounts',
      'account', 'requestOpening', 'decide', 'restrict', 'createProduct', 'changeProductStatus', 'clientAccounts', 'affiliations',
      'createAffiliation', 'endAffiliation', 'approvedClients', 'compliance', 'prepareCompliance', 'reviewCompliance']);
    api.operations.and.returnValue(of({items:[]}));
    api.availability.and.returnValue(of(availability()));
    api.terminology.and.returnValue(of({ labels: { 'account.plural': 'Cuentas', 'client.plural': 'Clientes', 'holder.singular': 'Titular' },
      defaults: { 'account.plural': 'Cuentas', 'client.plural': 'Clientes', 'holder.singular': 'Titular' } }));
    api.products.and.returnValue(of({ items: [{ id: 'p-1', code: 'AHO-01', productType: 'SAVINGS_DEMAND', productTypeLabel: 'Ahorro a la vista',
      status: 'ACTIVE', currentVersion: 1, regulatoryClass: 'DEPOSIT_TAKING', family: 'AHO', name: 'Ahorro', description: null, currency: 'DOP',
      requiresAffiliation: false, affiliationType: null, minDueDiligenceLevel: null, requiresIdentityDocument: true,
      requiresOpeningApproval: true, maxAccountsPerClient: null, minOpeningAmount: null, minBalance: null,
      maxWithdrawalPerOperation: null, maxWithdrawalPerDay: null, dualControlThreshold: null, dormancyDays: null }] }));
    api.accounts.and.callFake((filters?: { status?: string }) => of({ items: filters?.status === 'PENDING_APPROVAL' ? [account()] : [account()],
      total: 1, page: 1, pageSize: 25, monetaryOperations: 'NOT_IMPLEMENTED' as const }));
    api.movements.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 20, balanceSource: 'SUBLEDGER' as const,
      monetaryOperations: 'NOT_IMPLEMENTED' as const, period: { from: null, to: null, openingBalance: null, credits: '0.00', debits: '0.00' } }));
    api.holds.and.returnValue(of({ items: [] }));
    api.statement.and.returnValue(throwError(() => ({ status: 409 })));
    api.issuedStatements.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 10 }));
    api.deposits.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 10 }));
    api.withdrawals.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 10 }));
    api.pendingWithdrawals.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 20 }));
    confirmation.askReason.calls.reset(); toast.success.calls.reset(); toast.error.calls.reset();
    TestBed.configureTestingModule({
      imports: [AccountsPage, AccountDetailPage, ClientAccountsPanelComponent],
      providers: [provideRouter([]),
        { provide: AccountsApi, useValue: api },
        { provide: SessionService, useValue: { hasPermission: (p: string) => permissions.includes(p) } },
        { provide: ConfirmationService, useValue: confirmation },
        { provide: ToastService, useValue: toast },
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ id: 'acc-1' }) }, queryParamMap: of(convertToParamMap({})) } }]
    });
  });
  afterEach(() => TestBed.resetTestingModule());

  it('declara saldo cero y no ofrece ninguna acción monetaria', () => {
    const f = TestBed.createComponent(AccountsPage); f.detectChanges();
    const text: string = f.nativeElement.textContent;
    expect(f.nativeElement.querySelector('[data-testid="accounts-no-money"]')).not.toBeNull();
    expect(text).toContain('0.00 DOP');
    const buttons = [...f.nativeElement.querySelectorAll('button')].map((b: HTMLButtonElement) => b.textContent ?? '');
    expect(buttons.some(label => MONEY_WORDS.test(label))).toBeFalse();
  });

  it('sin módulo comercial informa la dependencia y oculta apertura y productos', () => {
    api.availability.and.returnValue(of(availability(false)));
    const f = TestBed.createComponent(AccountsPage); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="accounts-commercial-unavailable"]').textContent).toContain('proveedor');
    expect(f.nativeElement.querySelector('[data-testid="accounts-open"]')).toBeNull();
    f.componentInstance.tab = 'products'; f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="product-new"]')).toBeNull();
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
    page.opening.clientId = 'c-1';
    const key = page.opening.key;
    api.requestOpening.and.returnValue(throwError(() => ({ error: { message: 'ACCOUNT_IDENTITY_DOCUMENT_REQUIRED' } })));
    page.submitOpening();
    expect(page.opening.error).toContain('ACCOUNT_IDENTITY_DOCUMENT_REQUIRED');
    page.submitOpening();
    expect(api.requestOpening.calls.allArgs().map(args => args[2])).toEqual([key, key]);
    expect(api.requestOpening.calls.argsFor(0)).toEqual(['p-1', 'c-1', key, null]);
  });

  it('los tipos reservados se marcan y no se ofrecen para configurar', () => {
    const f = TestBed.createComponent(AccountsPage); f.detectChanges(); f.componentInstance.tab = 'configuration'; f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges();
    const types = f.nativeElement.querySelector('[data-testid="account-types"]').textContent;
    expect(types).toContain('Reservado');
    expect(f.componentInstance.configurableTypes.map(t => t.code)).toEqual(['SAVINGS_DEMAND']);
  });

  it('sin autorización legal el tipo aparece sin autorización y no se configura', () => {
    api.availability.and.returnValue(of(availability(true, false)));
    const f = TestBed.createComponent(AccountsPage); f.detectChanges(); f.componentInstance.tab = 'configuration'; f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges();
    expect(f.nativeElement.textContent).toContain('Sin autorización legal');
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
    function mount() {
      api.clientAccounts.and.returnValue(of({ items: [account({ status: 'ACTIVE', accountNumber: 'AHO-2026-000001' })] }));
      api.affiliations.and.returnValue(of({ items: [] }));
      const f = TestBed.createComponent(ClientAccountsPanelComponent);
      f.componentRef.setInput('clientId', 'c-1'); f.componentRef.setInput('clientApproved', true);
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

    it('quien preparó el perfil no ve aprobar; ve el aviso de revisión independiente', () => {
      permissions = ['accounts.view', 'clients.compliance.view', 'clients.compliance.edit', 'clients.compliance.review'];
      api.compliance.and.returnValue(of(profile()));
      const f = mount();
      expect(f.nativeElement.querySelector('[data-testid="compliance-approve"]')).toBeNull();
      expect(f.nativeElement.querySelector('[data-testid="compliance-self-review"]')).not.toBeNull();
      expect(f.nativeElement.textContent).toContain('AHO-2026-000001');
    });

    it('otro revisor ve aprobar y envía la decisión con motivo', async () => {
      permissions = ['clients.compliance.view', 'clients.compliance.review'];
      api.compliance.and.returnValue(of(profile({ canReviewLatest: true })));
      const f = mount();
      expect(f.nativeElement.querySelector('[data-testid="compliance-approve"]')).not.toBeNull();
      confirmation.askReason.and.resolveTo('Revisado');
      api.reviewCompliance.and.returnValue(of(profile({ state: 'CURRENT' })));
      await f.componentInstance.review('APPROVED');
      expect(api.reviewCompliance).toHaveBeenCalledWith('c-1', 'prof-1', 'APPROVED', 'Revisado');
    });
  });
});

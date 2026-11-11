import {enablementFixture} from './account-enablement.testing';
import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { ConfirmationService } from '../../core/confirmation.service';
import { SessionService } from '../../core/session.service';
import { ToastService } from '../../core/toast.service';
import { AccountsApi } from './accounts-api.service';
import type { CustomerAccount, IdentityLink, MyDeclaration } from './accounts.models';
import { AccountsPage } from './pages/accounts.page';
import { AccountDetailPage } from './pages/account-detail.page';
import { MyIntegrityComponent } from './components/my-integrity.component';
import { IdentityConflictsComponent } from './components/identity-conflicts.component';

/** Fase 1.5 (161): conflictos de interés, declaración y cuentas propias. La UI refleja al backend. */
const NO_CAPS = { canApprove: false, canReject: false, canSuspend: false, canReactivate: false, canRestrict: false, canClose: false,
  selfApprovalBlocked: false };

function account(overrides: Partial<CustomerAccount> = {}): CustomerAccount {
  return { id: 'acc-1', accountNumber: null, status: 'PENDING_APPROVAL', restriction: 'NONE', currency: 'DOP', productId: 'p-1',
    productType: 'SAVINGS_DEMAND', productCode: 'AHO-01', productName: 'Ahorro', productVersion: 1, requiresOpeningApproval: true,
    family: 'AHO', branchName: 'Principal', requestedBy: 'other', requestedAt: '2026-10-18T10:00:00Z', requestReason: null,
    decidedAt: null, decisionReason: null, activatedAt: null, closedAt: null, closeReason: null, version: 1,
    holderClientId: 'c-1', holderFirstName: 'Ana', holderLastName: 'Díaz', ledgerBalance: '0.00', heldBalance: '0.00',
    minimumBalance: '0.00', availableBalance: '0.00', balanceSource: 'SUBLEDGER', monetaryOperations: 'NOT_IMPLEMENTED', capabilities: { ...NO_CAPS }, ...overrides };
}

function declaration(overrides: Partial<MyDeclaration> = {}): MyDeclaration {
  return { current: null, history: [], isCurrent: false, required: true, maxMonths: 13, ...overrides };
}

function link(overrides: Partial<IdentityLink> = {}): IdentityLink {
  return { id: 'l-1', userId: 'u-2', userName: 'Empleado', clientId: 'c-1', clientFirstName: 'Ana', clientLastName: 'Díaz',
    documentType: 'CEDULA', documentNumber: '•••4567', basis: 'DOCUMENT_MATCH', status: 'PENDING', detectedAt: '2026-10-18T10:00:00Z',
    resolutionReason: null, resolvedByName: null, resolvedAt: null, version: 1, accountsAsParty: 1, canResolve: true, ...overrides };
}

describe('Cuentas de Clientes — seguridad e identidad', () => {
  let api: jasmine.SpyObj<AccountsApi>;
  let permissions: string[];
  const confirmation = { askReason: jasmine.createSpy('askReason') };
  const toast = { success: jasmine.createSpy('success'), error: jasmine.createSpy('error'), info: jasmine.createSpy('info') };
  const refresh = (f: { componentRef: { injector: { get: (t: typeof ChangeDetectorRef) => ChangeDetectorRef } }; detectChanges: () => void }) => {
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges();
  };

  beforeEach(() => {
    permissions = ['accounts.view', 'accounts.approve', 'accounts.manage'];
    api = jasmine.createSpyObj<AccountsApi>('AccountsApi', ['enablementOverview', 'accountInterest', 'pendingInterestTerms', 'pendingInterestReversals', 'productInterestTerms', 'autoDebitMandates', 'autoDebitSettings', 'autoDebitExecutions', 'autoDebitAlerts', 'operations', 'movements', 'holds', 'placeHold', 'releaseHold', 'availability', 'terminology', 'products', 'accounts', 'accountsSummary', 'exportAccounts', 'account', 'decide',
      'myAccounts', 'myDeclaration', 'submitDeclaration', 'conflicts', 'resolveConflict', 'declarations', 'reviewDeclaration', 'approvedClients']);
    // 171: débitos automáticos sin mandatos ni configuración en estas pruebas.
    // 173: producto sin intereses y sin pendientes de intereses en estas pruebas.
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
    api.availability.and.returnValue(of({ commercial: { available: true, reason: null }, types: [], monetaryOperations: 'NOT_IMPLEMENTED',
      classes: [{ code: 'DEPOSIT_TAKING', label: 'Captación', requiresAuthorization: true, authorized: false, lastAction: 'GRANTED',
        authority: 'Superintendencia', licenseReference: 'LIC-1', validFrom: '2026-01-01', validUntil: '2026-12-31',
        recordedAt: null, signatureVerified: false, legacyUnsignedRecords: 2, keyId: 'k-1' }] }));
    api.terminology.and.returnValue(of({ labels: {}, defaults: {} }));
    api.products.and.returnValue(of({ items: [] }));
    api.accountsSummary.and.returnValue(of({ totals: [] }));
    api.accounts.and.returnValue(of({ items: [account()], total: 1, page: 1, pageSize: 25, monetaryOperations: 'NOT_IMPLEMENTED' }));
    api.myDeclaration.and.returnValue(of(declaration()));
    api.myAccounts.and.returnValue(of({ items: [], monetaryOperations: 'NOT_IMPLEMENTED' }));
    api.conflicts.and.returnValue(of({ items: [link()] }));
    api.declarations.and.returnValue(of({ items: [] }));
    api.movements.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 20, balanceSource: 'SUBLEDGER' as const,
      monetaryOperations: 'NOT_IMPLEMENTED' as const, period: { from: null, to: null, openingBalance: null, credits: '0.00', debits: '0.00' } }));
    api.holds.and.returnValue(of({ items: [] }));
    confirmation.askReason.calls.reset(); toast.success.calls.reset(); toast.error.calls.reset();
    TestBed.configureTestingModule({
      imports: [AccountsPage, AccountDetailPage, MyIntegrityComponent, IdentityConflictsComponent],
      providers: [provideRouter([]),
        { provide: AccountsApi, useValue: api },
        { provide: SessionService, useValue: { hasPermission: (p: string) => permissions.includes(p) } },
        { provide: ConfirmationService, useValue: confirmation },
        { provide: ToastService, useValue: toast },
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ id: 'acc-1' }) }, queryParamMap: of(convertToParamMap({})) } }]
    });
  });
  afterEach(() => TestBed.resetTestingModule());

  it('una solicitud con conflicto no muestra decidir, aunque el usuario tenga permiso', () => {
    api.accounts.and.returnValue(of({ items: [account({ capabilities: { ...NO_CAPS, conflictBlocked: true } })], total: 1, page: 1,
      pageSize: 25, monetaryOperations: 'NOT_IMPLEMENTED' }));
    const f = TestBed.createComponent(AccountsPage); f.detectChanges(); f.componentInstance.tab = 'requests'; refresh(f);
    const table = f.nativeElement.querySelector('[data-testid="requests-table"]');
    expect(table.querySelector('[data-testid="request-conflict-blocked"]')).not.toBeNull();
    expect(table.querySelectorAll('button').length).toBe(0);
  });

  it('sin declaración vigente avisa y enlaza a Mi perfil', () => {
    api.accounts.and.returnValue(of({ items: [account({ capabilities: { ...NO_CAPS, declarationRequired: true } })], total: 1, page: 1,
      pageSize: 25, monetaryOperations: 'NOT_IMPLEMENTED' }));
    const f = TestBed.createComponent(AccountsPage); f.detectChanges(); f.componentInstance.tab = 'requests'; refresh(f);
    expect(f.nativeElement.querySelector('[data-testid="requests-declaration-required"] a').getAttribute('href')).toBe('/perfil');
  });

  it('la autorización sin firma verificada se presenta como no vigente con el histórico sin firma', () => {
    permissions.push('audit.view'); const f = TestBed.createComponent(AccountsPage); f.detectChanges(); f.componentInstance.settingsMode = true; f.componentInstance.tab = 'configuration'; refresh(f);
    const text: string = f.nativeElement.textContent;
    expect(f.nativeElement.querySelector('[data-testid="class-signature"]').textContent).toContain('Documento no verificado');
    expect(text).toContain('2 registro(s) histórico(s) sin validación');
    expect(text).toContain('No vigente');
  });

  it('la pestaña de conflictos solo aparece con identity.conflicts.manage', () => {
    let f = TestBed.createComponent(AccountsPage); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="accounts-tab-conflicts"]')).toBeNull();
    f.destroy();
    permissions.push('identity.conflicts.manage');
    f = TestBed.createComponent(AccountsPage); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="accounts-tab-conflicts"]')).not.toBeNull();
  });

  it('el detalle con conflicto avisa y no ofrece aprobar', () => {
    api.account.and.returnValue(of({ ...account({ capabilities: { ...NO_CAPS, conflictBlocked: true } }), parties: [], events: [] }));
    const f = TestBed.createComponent(AccountDetailPage); f.detectChanges();
    expect(f.nativeElement.querySelector('[data-testid="conflict-blocked"]')).not.toBeNull();
    expect(f.nativeElement.querySelector('[data-testid="account-approve"]')).toBeNull();
  });

  describe('Mi perfil: integridad', () => {
    it('exige declaración y muestra cuentas propias de solo lectura', () => {
      api.myAccounts.and.returnValue(of({ monetaryOperations: 'NOT_IMPLEMENTED', items: [{ id: 'a', accountNumber: 'AHO-2026-000001',
        status: 'ACTIVE', restriction: 'NONE', currency: 'DOP', activatedAt: null, requestedAt: '2026-10-18', productName: 'Ahorro',
        family: 'AHO', branchName: 'Principal', ledgerBalance: '0.00', heldBalance: '0.00', availableBalance: '0.00',
        balanceSource: 'SUBLEDGER', monetaryOperations: 'NOT_IMPLEMENTED' }] }));
      const f = TestBed.createComponent(MyIntegrityComponent); f.detectChanges();
      const el: HTMLElement = f.nativeElement;
      expect(el.querySelector('[data-testid="declaration-required"]')).not.toBeNull();
      const accounts = el.querySelector('[data-testid="my-accounts"]')!;
      expect(accounts.textContent).toContain('AHO-2026-000001');
      expect(accounts.querySelectorAll('button, a').length).toBe(0);
    });

    it('declarar sin relaciones envía la lista vacía; con relaciones exige cliente o descripción', () => {
      api.submitDeclaration.and.returnValue(of(declaration({ isCurrent: true })));
      const f = TestBed.createComponent(MyIntegrityComponent); f.detectChanges();
      const c = f.componentInstance;
      c.startEdit();
      c.submit();
      expect(api.submitDeclaration).toHaveBeenCalledWith({ statement: 'NO_RELEVANT_RELATIONSHIPS', relations: [], notes: null });
      c.startEdit(); c.addRelation();
      expect(c.draftValid).toBeFalse();
      c.draft.relations[0]!.description = 'Cónyuge sin cuenta';
      expect(c.draftValid).toBeTrue();
      c.submit();
      expect(api.submitDeclaration.calls.mostRecent().args[0].relations)
        .toEqual([{ relationship: 'SPOUSE_PARTNER', clientId: null, description: 'Cónyuge sin cuenta' }]);
    });

    it('un fallo del backend se muestra y conserva el formulario', () => {
      api.submitDeclaration.and.returnValue(throwError(() => ({ error: { message: 'CONFLICT_DECLARATION_VALIDITY_INVALID' } })));
      const f = TestBed.createComponent(MyIntegrityComponent); f.detectChanges();
      f.componentInstance.startEdit(); f.componentInstance.submit();
      expect(f.componentInstance.error).toContain('CONFLICT_DECLARATION_VALIDITY_INVALID');
      expect(f.componentInstance.editing).toBeTrue();
    });
  });

  describe('administración de conflictos', () => {
    it('el documento llega enmascarado y la coincidencia se descarta con motivo y versión', async () => {
      const f = TestBed.createComponent(IdentityConflictsComponent); f.detectChanges();
      const row = f.nativeElement.querySelector('[data-testid="identity-link-row"]');
      expect(row.textContent).toContain('•••4567');
      expect(row.querySelector('[data-testid="link-dismiss"]')).not.toBeNull();
      confirmation.askReason.and.resolveTo(null);
      await f.componentInstance.resolve(link(), 'DISMISSED');
      expect(api.resolveConflict).not.toHaveBeenCalled();
      confirmation.askReason.and.resolveTo('Personas distintas');
      api.resolveConflict.and.returnValue(of({ items: [] }));
      await f.componentInstance.resolve(link(), 'DISMISSED');
      expect(api.resolveConflict).toHaveBeenCalledWith('l-1', 'DISMISSED', 1, 'Personas distintas');
    });

    it('la persona implicada no ve acciones y una relación declarada no se descarta', () => {
      api.conflicts.and.returnValue(of({ items: [link({ canResolve: false }), link({ id: 'l-2', basis: 'DECLARED' })] }));
      const f = TestBed.createComponent(IdentityConflictsComponent); f.detectChanges();
      const rows = f.nativeElement.querySelectorAll('[data-testid="identity-link-row"]');
      expect(rows[0].querySelectorAll('button').length).toBe(0);
      expect(rows[0].textContent).toContain('Debe resolverlo otra persona');
      expect(rows[1].querySelector('[data-testid="link-confirm"]')).not.toBeNull();
      expect(rows[1].querySelector('[data-testid="link-dismiss"]')).toBeNull();
    });
  });
});

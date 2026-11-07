import { fakeAsync, flushMicrotasks, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { Subject, of, throwError } from 'rxjs';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { DpopService } from '../../../core/dpop.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import type { Session } from '../../../shared/models/auth-session.models';
import { AuthApiService } from '../data-access/auth-api.service';
import type { MfaChallenge, OrganizationOption } from '../models/auth.models';
import { AccountMenuComponent } from './account-menu.component';

const currentSession: Session = {
  accessToken: 'access-token',
  accessTokenExpiresAt: '2026-08-01T22:00:00.000Z',
  dpopNonce: 'nonce',
  user: {
    id: 'user-1',
    name: 'Usuario Demo',
    username: 'usuario.demo',
    email: 'demo@example.com'
  },
  organization: {
    id: 'tenant-1',
    name: 'Finanzas Demo',
    slug: 'finanzas-demo',
    currency: 'DOP',
    timezone: 'America/Santo_Domingo',
    policies: {
      requireClientDocument: false,
      requireClientEmail: false,
      requireClientAddress: false,
      requireClientApproval: true,
      ownerAutoApproveClients: true,
      minimumLoanAmount: 1,
      maximumLoanAmount: 1_000_000,
      defaultInterestRate: 20,
      defaultPaymentFrequency: 'MONTHLY',
      allowPrincipalPrepayments: true,
      requireLoanApproval: true,
      ownerAutoApproveLoans: true,
      minimumLoanApprovals: 1,
      doubleApprovalAbove: null,
      requireOwnerApprovalAbove: null,
      maxSessionDurationMinutes: 240,
      accessScheduleEnabled: false,
      accessStartTime: '08:00',
      accessEndTime: '17:00',
      accessDays: [1, 2, 3, 4, 5],
      requireMfaForAllUsers: false
    }
  },
  membershipId: 'membership-1',
  role: 'OWNER',
  roleId: 'role-1',
  roleCode: 'OWNER',
  roleName: 'Propietario',
  permissions: ['*'],
  authVersion: 1,
  requiresPasswordChange: false,
  currentSessionId: 'session-1',
  sessionDurationMinutes: 240,
  sessionExpiresAt: '2026-08-01T22:00:00.000Z',
  deployment: {
    deploymentMode: 'CLOUD',
    tenancyMode: 'MULTI_TENANT',
    publicRegistrationEnabled: true,
    organizationSelectionEnabled: true,
    subscriptionsEnabled: true
  }
};

describe('AccountMenuComponent', () => {
  const organizations: OrganizationOption[] = [
    {
      id: 'tenant-1',
      membershipId: 'membership-1',
      name: 'Finanzas Demo',
      slug: 'finanzas-demo',
      currency: 'DOP',
      role: 'OWNER'
    },
    {
      id: 'tenant-2',
      membershipId: 'membership-2',
      name: 'Crédito Norte',
      slug: 'credito-norte',
      currency: 'DOP',
      role: 'ADMIN'
    }
  ];
  let sessionValue: Session;
  let organizationsRequest: jasmine.Spy;
  let switchOrganization: jasmine.Spy;
  let storeNonce: jasmine.Spy;
  let logoutRequest: jasmine.Spy;
  let clearSession: jasmine.Spy;
  let saveSession: jasmine.Spy;
  let setPendingMfaChallenge: jasmine.Spy;
  let clearBranchSelection: jasmine.Spy;
  let confirmationAsk: jasmine.Spy;
  let removeKey: jasmine.Spy;
  let toastSuccess: jasmine.Spy;
  let toastError: jasmine.Spy;

  beforeEach(async () => {
    sessionValue = currentSession;
    organizationsRequest = jasmine.createSpy('organizations').and.returnValue(of(organizations));
    switchOrganization = jasmine.createSpy('switchOrganization');
    storeNonce = jasmine.createSpy('setNonce').and.resolveTo();
    logoutRequest = jasmine.createSpy('logout').and.returnValue(of(void 0));
    clearSession = jasmine.createSpy('clear');
    saveSession = jasmine.createSpy('save');
    setPendingMfaChallenge = jasmine.createSpy('setPendingMfaChallenge');
    clearBranchSelection = jasmine.createSpy('clearSelection');
    confirmationAsk = jasmine.createSpy('ask').and.resolveTo(true);
    removeKey = jasmine.createSpy('removeKey').and.resolveTo();
    toastSuccess = jasmine.createSpy('success');
    toastError = jasmine.createSpy('error');

    await TestBed.configureTestingModule({
      imports: [AccountMenuComponent],
      providers: [
        provideRouter([]),
        {
          provide: SessionService,
          useValue: {
            session: () => sessionValue,
            clear: clearSession,
            clearSensitiveData: jasmine.createSpy('clearSensitiveData'),
            save: saveSession,
            setPendingMfaChallenge
          }
        },
        {
          provide: AuthApiService,
          useValue: {
            organizations: organizationsRequest,
            switchOrganization,
            logout: logoutRequest
          }
        },
        { provide: BranchSelectionService, useValue: { clearSelection: clearBranchSelection } },
        { provide: ConfirmationService, useValue: { ask: confirmationAsk } },
        { provide: DpopService, useValue: { removeKey, setNonce: storeNonce } },
        { provide: ToastService, useValue: { success: toastSuccess, error: toastError } }
      ]
    }).compileComponents();
  });

  it('carga empresas habilitadas y muestra identidad actual', () => {
    const fixture = TestBed.createComponent(AccountMenuComponent);
    fixture.detectChanges();
    const trigger = fixture.nativeElement.querySelector('.account-switch') as HTMLButtonElement;
    trigger.click();
    fixture.detectChanges();

    expect(organizationsRequest).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.userInitials).toBe('UD');
    expect(fixture.componentInstance.organizationInitial).toBe('F');
    expect(fixture.nativeElement.textContent).toContain('Usuario Demo');
    expect(fixture.nativeElement.textContent).toContain('Crédito Norte');
  });

  it('cierra el menú con Escape y al hacer clic fuera', () => {
    const fixture = TestBed.createComponent(AccountMenuComponent);
    fixture.detectChanges();
    fixture.componentInstance.open = true;

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(fixture.componentInstance.open).toBeFalse();

    fixture.componentInstance.open = true;
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(fixture.componentInstance.open).toBeFalse();
  });

  it('redirige al flujo MFA al cambiar hacia una empresa protegida', () => {
    const challenge: MfaChallenge = {
      requiresMfa: true,
      requiresMfaEnrollment: false,
      preAuthToken: 'pre-auth',
      expiresAt: '2026-08-01T18:05:00.000Z',
      organization: { id: 'tenant-2', name: 'Crédito Norte' }
    };
    switchOrganization.and.returnValue(of(challenge));
    const fixture = TestBed.createComponent(AccountMenuComponent);
    const router = TestBed.inject(Router);
    const navigate = spyOn(router, 'navigate').and.resolveTo(true);
    fixture.detectChanges();

    fixture.componentInstance.switchTenant(organizations[1]);

    expect(clearBranchSelection).toHaveBeenCalledTimes(1);
    expect(clearSession).toHaveBeenCalledTimes(1);
    expect(setPendingMfaChallenge).toHaveBeenCalledOnceWith(challenge);
    expect(navigate).toHaveBeenCalledOnceWith(['/acceso']);
    expect(fixture.componentInstance.switchingTenant).toBeFalse();
  });

  it('al cambiar de empresa guarda el nonce nuevo antes de cargar el documento siguiente', async () => {
    const switched = { ...currentSession, dpopNonce: 'new-tenant-nonce' } as Session;
    switchOrganization.and.returnValue(of(switched));
    let stored: () => void = () => undefined;
    storeNonce.and.returnValue(new Promise<void>((resolve) => { stored = resolve; }));
    const fixture = TestBed.createComponent(AccountMenuComponent);
    fixture.detectChanges();
    const enter = spyOn(fixture.componentInstance as unknown as { enterOrganizationHome(): void }, 'enterOrganizationHome');

    fixture.componentInstance.switchTenant(organizations[1]);
    await Promise.resolve();

    expect(saveSession).toHaveBeenCalledOnceWith(switched);
    expect(storeNonce).toHaveBeenCalledWith('new-tenant-nonce');
    expect(enter).not.toHaveBeenCalled();
    stored();
    await new Promise(resolve => setTimeout(resolve));
    expect(enter).toHaveBeenCalledTimes(1);
  });

  it('si el navegador no puede guardar el nonce, cambia de empresa igual: la renovación lo recupera', async () => {
    switchOrganization.and.returnValue(of({ ...currentSession, dpopNonce: 'new-tenant-nonce' } as Session));
    storeNonce.and.rejectWith(new Error('storage denied'));
    const fixture = TestBed.createComponent(AccountMenuComponent);
    fixture.detectChanges();
    const enter = spyOn(fixture.componentInstance as unknown as { enterOrganizationHome(): void }, 'enterOrganizationHome');

    fixture.componentInstance.switchTenant(organizations[1]);
    await new Promise(resolve => setTimeout(resolve));

    expect(enter).toHaveBeenCalledTimes(1);
  });

  it('confirma cierre, revoca sesión local y elimina clave DPoP', fakeAsync(() => {
    const fixture = TestBed.createComponent(AccountMenuComponent);
    const router = TestBed.inject(Router);
    const navigate = spyOn(router, 'navigate').and.resolveTo(true);
    fixture.detectChanges();

    void fixture.componentInstance.logout();
    flushMicrotasks();

    expect(confirmationAsk).toHaveBeenCalled();
    expect(TestBed.inject(SessionService).clearSensitiveData).toHaveBeenCalledBefore(logoutRequest);
    expect(logoutRequest).toHaveBeenCalledTimes(1);
    expect(clearSession).toHaveBeenCalledTimes(1);
    expect(removeKey).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledOnceWith(['/acceso']);
    expect(fixture.componentInstance.loggingOut).toBeFalse();
  }));

  it('cancelar el cierre no limpia datos sensibles ni revoca la sesión', fakeAsync(() => {
    confirmationAsk.and.resolveTo(false);
    const fixture = TestBed.createComponent(AccountMenuComponent);
    fixture.detectChanges();
    void fixture.componentInstance.logout();
    flushMicrotasks();
    expect(TestBed.inject(SessionService).clearSensitiveData).not.toHaveBeenCalled();
    expect(logoutRequest).not.toHaveBeenCalled();
    expect(clearSession).not.toHaveBeenCalled();
  }));

  // 2H-09: la lista de empresas tenía la suscripción sin manejador de error; un aborto del navegador quedaba
  // como HttpErrorResponse sin manejar en la consola.
  it('2H-09: si la lista de empresas no llega, lo dice en el menú sin error sin manejar y la vuelve a pedir al abrir', fakeAsync(() => {
    organizationsRequest.and.returnValue(throwError(() => new HttpErrorResponse({ status: 0, url: '/api/auth/organizations' })));
    const fixture = TestBed.createComponent(AccountMenuComponent);
    fixture.detectChanges();
    flushMicrotasks();
    expect(fixture.componentInstance.organizationsUnavailable).toBeTrue();
    organizationsRequest.and.returnValue(of(organizations));
    fixture.componentInstance.toggle();
    fixture.detectChanges();
    expect(organizationsRequest).toHaveBeenCalledTimes(2);
    expect(fixture.componentInstance.organizationsUnavailable).toBeFalse();
    expect(fixture.componentInstance.organizations.length).toBe(2);
  }));

  it('2H-09: un fallo de la lista se muestra dentro del menú abierto', () => {
    organizationsRequest.and.returnValue(throwError(() => new HttpErrorResponse({ status: 503 })));
    const fixture = TestBed.createComponent(AccountMenuComponent);
    fixture.detectChanges();
    organizationsRequest.and.returnValue(throwError(() => new HttpErrorResponse({ status: 503 })));
    (fixture.nativeElement.querySelector('.account-switch') as HTMLButtonElement).click();
    fixture.detectChanges();
    const notice = (fixture.nativeElement as HTMLElement).querySelector('[data-testid="organizations-unavailable"]');
    expect(notice?.textContent).toContain('No pudimos cargar tus empresas');
  });

  it('2H-09: al destruir el menú la consulta de empresas en vuelo se cancela', () => {
    const pending = new Subject<OrganizationOption[]>();
    organizationsRequest.and.returnValue(pending);
    const fixture = TestBed.createComponent(AccountMenuComponent);
    fixture.detectChanges();
    expect(pending.observed).toBeTrue();
    fixture.destroy();
    expect(pending.observed).toBeFalse();
  });
});

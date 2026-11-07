import { TestBed } from '@angular/core/testing';
import { DpopService } from './dpop.service';
import { SensitiveBrowserStateService } from './sensitive-browser-state.service';
import { SessionService } from './session.service';
import type { Session } from '../shared/models/auth-session.models';

function session(overrides: Partial<Session['subscription']> = {}, subscriptionsEnabled = true): Session {
  return {
    accessToken: 'token', accessTokenExpiresAt: '2099-01-01T00:00:00.000Z', dpopNonce: '',
    user: { id: 'user-1', name: 'Owner', username: 'owner', email: 'owner@example.test' },
    organization: { id: 'tenant-1', name: 'Tenant', slug: 'tenant', currency: 'DOP', policies: {} as never },
    membershipId: 'membership-1', role: 'OWNER', roleId: 'role-1', roleCode: 'OWNER',
    roleName: 'Owner', permissions: ['*'], authVersion: 1, requiresPasswordChange: false,
    currentSessionId: 'session-1', sessionDurationMinutes: 30,
    sessionExpiresAt: '2099-01-01T00:00:00.000Z',
    deployment: {
      deploymentMode: 'CLOUD', tenancyMode: 'MULTI_TENANT', publicRegistrationEnabled: true,
      organizationSelectionEnabled: true, subscriptionsEnabled
    },
    subscription: {
      status: 'ACTIVE', trialStartsAt: '2026-01-01', trialEndsAt: null,
      currentPeriodEndsAt: '2099-01-01T00:00:00.000Z', planCode: 'PROFESSIONAL',
      planName: 'Profesional', priceMonthly: 24, canWrite: true, readOnlyReason: null,
      daysRemaining: 30, trialLoanUsage: { used: 0, limit: 5, remaining: 5 },
      moduleUpgrades: { employees: { code: 'ADVANCED', name: 'Avanzado' } },
      planRestrictions: {
        active: true, blockedModules: [],
        limits: { loans: 5000, clients: 5000, branches: 5, users: 8, loanProducts: 15 }
      },
      ...overrides
    }
  };
}

describe('SessionService module write policy', () => {
  let service: SessionService;

  it('una pestaña invalidada no vuelve sola con la identidad de otra; recargar es lo que la devuelve', () => {
    service = TestBed.inject(SessionService);
    const sensitive = TestBed.inject(SensitiveBrowserStateService);
    service.save(session());
    sensitive.end(false);
    service.save({ ...session(), currentSessionId: 'session-2', user: { ...session().user, id: 'user-2' } });
    expect(service.session()?.currentSessionId).toBe('session-1');
    expect(sensitive.blocked()).toBeTrue();
  });

  it('entrar de nuevo tras cerrar sesión en este documento sí activa la identidad nueva', () => {
    service = TestBed.inject(SessionService);
    const sensitive = TestBed.inject(SensitiveBrowserStateService);
    service.save(session());
    service.clear();
    service.save({ ...session(), currentSessionId: 'session-2', user: { ...session().user, id: 'user-2' } });
    expect(service.session()?.currentSessionId).toBe('session-2');
    expect(sensitive.blocked()).toBeFalse();
  });

  beforeEach(() => {
    const dpop = jasmine.createSpyObj<DpopService>('DpopService', ['setNonce']);
    dpop.setNonce.and.resolveTo();
    TestBed.configureTestingModule({ providers: [{ provide: DpopService, useValue: dpop }] });
    service = TestBed.inject(SessionService);
  });

  it('falla cerrado durante LOADING y ENTITLEMENT_UNAVAILABLE', () => {
    expect(service.moduleWriteState('employees')).toBe('LOADING');
    expect(service.canWriteModule('employees')).toBeFalse();
    service.save(session({ canWrite: false, readOnlyReason: 'ENTITLEMENT_UNAVAILABLE' }));
    expect(service.moduleWriteState('employees')).toBe('ENTITLEMENT_UNAVAILABLE');
    expect(service.hasPermission('employees.create')).toBeFalse();
  });

  it('mantiene lectura y bloquea escritura en READ_ONLY con plan requerido correcto', () => {
    service.save(session({
      planRestrictions: {
        active: true, blockedModules: ['employees'],
        limits: { loans: 5000, clients: 5000, branches: 5, users: 8, loanProducts: 15 }
      }
    }));
    expect(service.hasPermission('employees.salary.view')).toBeTrue();
    expect(service.hasRolePermission('employees.create')).toBeTrue();
    expect(service.hasPermission('employees.create')).toBeFalse();
    expect(service.moduleWriteMessage('employees')).toBe('Disponible a partir del plan Avanzado');
  });

  it('habilita escritura en ALLOWED y conserva LOCAL sin suscripciones', () => {
    service.save(session());
    expect(service.canWriteModule('accounting')).toBeTrue();
    expect(service.hasPermission('accounting.accounts.manage')).toBeTrue();
    service.save(session({ canWrite: false, readOnlyReason: 'SUBSCRIPTION_INACTIVE' }, false));
    expect(service.canWriteModule('accounting')).toBeTrue();
  });

  it('aplica fail-closed a los seis módulos premium', () => {
    service.save(session({ canWrite: false, readOnlyReason: 'SUBSCRIPTION_INACTIVE' }));
    for (const module of ['employees', 'payroll', 'accounting', 'collections', 'portfolio', 'cash'] as const) {
      expect(service.canWriteModule(module)).withContext(module).toBeFalse();
    }
  });
});

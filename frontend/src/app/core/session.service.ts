import { Injectable, computed, signal } from '@angular/core';
import type { MfaChallenge, Session } from '../shared/models/auth-session.models';
import { DpopService } from './dpop.service';
import type { ModuleCode, ModuleWriteState } from './plan-modules';

const STORAGE_KEY = 'app_session';
const WRITE_PERMISSIONS = new Set([
  'clients.create',
  'clients.edit',
  'clients.approve',
  'clients.assign',
  'loans.create',
  'loans.edit',
  'loans.approve',
  'loans.disburse',
  'loans.contracts.manage',
  'loans.contracts.archive',
  'payments.create',
  'payments.void',
  'loan-products.manage',
  'guarantees.create',
  'guarantees.validate',
  'guarantees.archive',
  'collections.create',
  'portfolio.segments.manage',
  'portfolio.targets.manage',
  'portfolio.assign',
  'portfolio.export',
  'collection-goals.manage',
  'workouts.create',
  'workouts.approve',
  'workouts.apply',
  'financial.disbursements.reverse',
  'team.manage',
  'team.password.reset',
  'roles.manage',
  'organization.manage',
  'branches.manage',
  'branches.users.assign',
  'branches.clients.transfer',
  'branches.loans.transfer'
]);

const MODULE_WRITE_PERMISSIONS: Readonly<Record<ModuleCode, ReadonlySet<string>>> = {
  accounting: new Set([
    'accounting.settings.manage', 'accounting.accounts.manage', 'accounting.export',
    'accounting.mappings.manage',
    'accounting.period.manage', 'accounting.period.reopen', 'accounting.year_close',
    'accounting.adoption.prepare', 'accounting.adoption.approve', 'accounting.retention.manage',
    'accounting.unmapped.resolve',
    'accounting.journal.create', 'accounting.journal.post', 'accounting.accrual.run',
    'accounting.provision.manage', 'accounting.charge_off.request', 'accounting.charge_off.approve',
    'fiscal.manage', 'fiscal.documents.issue', 'fiscal.documents.void', 'fiscal.reports.export'
  ]),
  payroll: new Set(['payroll.manage', 'payroll.concepts.manage']),
  employees: new Set([
    'employees.create', 'employees.edit', 'employees.salary.manage',
    'employees.terminate', 'employees.documents.upload', 'employees.advances.manage'
  ]),
  collections: new Set([
    'collections.create', 'collections.late-fee.waive', 'collection-goals.manage',
    'workouts.create', 'workouts.approve', 'workouts.apply'
  ]),
  portfolio: new Set([
    'portfolio.segments.manage', 'portfolio.targets.manage', 'portfolio.assign',
    'portfolio.export'
  ]),
  cash: new Set([
    'cash.audits.request', 'cash.audits.resolve', 'cash.cashiers.manage',
    'cash.custody.open', 'cash.custody.review', 'cash.custody.approve',
    'cash.custody.reopen', 'cash.differences.approve', 'cash.differences.close',
    'cash.differences.review', 'cash.differences.tolerance.manage',
    'cash.dualprofile.override', 'cash.limits.approve-exception', 'cash.limits.manage',
    'cash.movements.create', 'cash.movements.reverse', 'cash.officers.manage',
    'cash.registers.manage', 'cash.sessions.approve', 'cash.sessions.fund',
    'cash.sessions.open', 'cash.sessions.operate', 'cash.sessions.reopen',
    'cash.sessions.review', 'cash.transfers.approve', 'cash.transfers.extraordinary',
    'cash.transfers.request'
  ])
};

@Injectable({ providedIn: 'root' })
export class SessionService {
  private readonly state = signal<Session | null>(null);
  private pendingMfa: MfaChallenge | null = null;
  readonly session = this.state.asReadonly();
  readonly isAuthenticated = computed(() => Boolean(this.state()?.membershipId));

  constructor(private readonly dpop: DpopService) {
    // Limpia cualquier JWT o dato persistido por versiones anteriores.
    localStorage.removeItem(STORAGE_KEY);
  }

  save(session: Session): void {
    this.state.set(session);
    void this.dpop.setNonce(session.dpopNonce);
  }

  clear(): void {
    localStorage.removeItem(STORAGE_KEY);
    this.state.set(null);
  }

  setPendingMfaChallenge(challenge: MfaChallenge): void {
    this.pendingMfa = challenge;
  }

  takePendingMfaChallenge(): MfaChallenge | null {
    const challenge = this.pendingMfa;
    this.pendingMfa = null;
    return challenge;
  }

  accessToken(): string | null {
    return this.state()?.accessToken ?? null;
  }

  accessTokenNeedsRefresh(leewaySeconds = 20): boolean {
    const expiration = this.state()?.accessTokenExpiresAt;
    if (!expiration) return true;
    const expiresAt = Date.parse(expiration);
    return !Number.isFinite(expiresAt)
      || expiresAt <= Date.now() + leewaySeconds * 1000;
  }

  hasPermission(permission: string): boolean {
    if (!this.hasRolePermission(permission)) return false;
    if (WRITE_PERMISSIONS.has(permission) && !this.canWrite()) return false;
    const module = (Object.entries(MODULE_WRITE_PERMISSIONS) as
      [ModuleCode, ReadonlySet<string>][]).find(([, permissions]) =>
      permissions.has(permission))?.[0];
    return !module || this.canWriteModule(module);
  }

  /** RBAC puro; útil para mostrar una acción bloqueada sin concederla. */
  hasRolePermission(permission: string): boolean {
    const permissions = this.state()?.permissions ?? [];
    return permissions.includes('*') || permissions.includes(permission);
  }

  /** Caja es capacidad de empresa, además de permiso individual. */
  cashModuleEnabled(): boolean {
    // Falla cerrado: permiso RBAC sin capacidad de empresa no habilita Caja.
    return this.state()?.organization.cashModuleEnabled === true;
  }

  /**
   * Si el módulo está fuera del plan contratado (hoy, del de prueba).
   *
   * Es distinto de no tener permiso: el permiso lo decide el rol, esto lo
   * decide lo que la empresa contrató. Por eso se pregunta aparte y no se
   * mezcla con `hasPermission`.
   */
  moduleExcludedByPlan(modulo: string): boolean {
    const restricciones = this.state()?.subscription?.planRestrictions;
    return restricciones?.blockedModules?.includes(modulo) === true;
  }

  moduleWriteState(module: ModuleCode): ModuleWriteState {
    const current = this.state();
    if (!current) return 'LOADING';
    if (current.deployment?.subscriptionsEnabled === false) return 'ALLOWED';
    const subscription = current.subscription;
    if (!subscription || subscription.readOnlyReason === 'ENTITLEMENT_UNAVAILABLE') {
      return 'ENTITLEMENT_UNAVAILABLE';
    }
    if (!this.canWrite() || this.moduleExcludedByPlan(module)) return 'READ_ONLY';
    return 'ALLOWED';
  }

  canWriteModule(module: ModuleCode): boolean {
    return this.moduleWriteState(module) === 'ALLOWED';
  }

  moduleWriteMessage(module: ModuleCode): string {
    const state = this.moduleWriteState(module);
    if (state === 'LOADING') return 'Verificando acceso del plan…';
    if (state === 'ENTITLEMENT_UNAVAILABLE') {
      return 'La información del plan no está disponible. Las acciones están bloqueadas temporalmente.';
    }
    const upgrade = this.state()?.subscription?.moduleUpgrades?.[module];
    if (this.moduleExcludedByPlan(module)) {
      return upgrade?.name
        ? `Disponible a partir del plan ${upgrade.name}`
        : 'Disponible con un plan superior';
    }
    if (!this.canWrite()) return 'La cuenta está en modo de solo consulta.';
    return '';
  }

  canWrite(): boolean {
    if (this.state()?.deployment?.subscriptionsEnabled === false) return true;
    const subscription = this.state()?.subscription;
    if (!subscription) return false;
    if (!subscription.canWrite) return false;
    if (subscription.status === 'TRIALING') {
      return Boolean(
        subscription.trialEndsAt
        && new Date(subscription.trialEndsAt).getTime() > Date.now()
      );
    }
    if (subscription.status === 'ACTIVE') {
      return subscription.priceMonthly > 0 && (!subscription.currentPeriodEndsAt
        || new Date(subscription.currentPeriodEndsAt).getTime() > Date.now());
    }
    return false;
  }

  markSubscriptionReadOnly(subscription?: Session['subscription']): void {
    const current = this.state();
    if (!current) return;
    this.state.set({
      ...current,
      subscription: subscription
        ? { ...subscription, canWrite: false }
        : current.subscription
          ? { ...current.subscription, canWrite: false, status: 'PAST_DUE' }
          : current.subscription
    });
  }

  markPasswordChangeRequired(): void {
    const current = this.state();
    if (current) this.state.set({ ...current, requiresPasswordChange: true });
  }
}

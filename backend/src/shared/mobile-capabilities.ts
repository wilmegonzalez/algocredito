import { grantsPermission } from '../core/security/permissions.js';
import type { SubscriptionAccess } from '../modules/subscriptions/subscription-policy.service.js';

export type MobileModuleCode =
  | 'dashboard'
  | 'loans'
  | 'payments'
  | 'clients'
  | 'collections'
  | 'agenda'
  | 'approvals'
  | 'documents'
  | 'reports'
  | 'employees'
  | 'payroll'
  | 'users'
  | 'notifications'
  | 'subscription'
  | 'settings';

const MODULE_PERMISSIONS: ReadonlyArray<{
  code: MobileModuleCode;
  anyPermission?: readonly string[];
}> = [
  { code: 'dashboard', anyPermission: ['dashboard.view'] },
  { code: 'loans', anyPermission: ['loans.view'] },
  { code: 'payments', anyPermission: ['payments.view', 'payments.create'] },
  { code: 'clients', anyPermission: ['clients.view'] },
  { code: 'collections', anyPermission: ['collections.view'] },
  { code: 'agenda', anyPermission: ['agenda.view'] },
  {
    code: 'approvals',
    anyPermission: [
      'clients.approve', 'loans.approve', 'workouts.approve',
      'cash.limits.approve-exception', 'payroll.approve'
    ]
  },
  {
    code: 'documents',
    anyPermission: [
      'clients.documents.view', 'loans.contracts.view', 'guarantees.view',
      'payments.view', 'employees.documents.view', 'payroll.view'
    ]
  },
  { code: 'reports', anyPermission: ['reports.view'] },
  // Recursos humanos se mantienen separados: consultar empleados no abre
  // nómina, cuyo acceso implica otra capa de datos sensibles.
  { code: 'employees', anyPermission: ['employees.view'] },
  { code: 'payroll', anyPermission: ['payroll.view'] },
  {
    code: 'users',
    anyPermission: ['team.view', 'team.manage', 'roles.view', 'roles.manage']
  },
  { code: 'notifications', anyPermission: ['notifications.view'] },
  {
    code: 'subscription',
    anyPermission: ['subscription.view', 'subscription.manage']
  },
  { code: 'settings' }
];

export function mobileCapabilitiesFor(
  permissions: string[],
  subscription: SubscriptionAccess | null | undefined,
  subscriptionsEnabled: boolean
) {
  const canWrite = !subscriptionsEnabled || subscription?.canWrite === true;
  return {
    platform: 'MOBILE' as const,
    canWrite,
    modules: MODULE_PERMISSIONS
      .filter(({ anyPermission }) => (
        !anyPermission
        || anyPermission.some((permission) => grantsPermission(permissions, permission))
      ))
      .map(({ code }) => code)
  };
}

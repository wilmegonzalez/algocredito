/**
 * Roles y permisos de la plataforma. Ninguno concede operaciones financieras:
 * no existe permiso para saldos, préstamos, pagos, asientos ni acreedores.
 * La segregación (quien solicita no aprueba ni ejecuta) la exigen además la
 * base de datos y el servicio de solicitudes.
 */
export const ADMIN_ROLES = ['SUPERADMIN', 'SECURITY_ADMIN', 'SUPPORT_OPERATOR', 'COMMERCIAL_ADMIN', 'AUDITOR'] as const;
export type AdminRole = typeof ADMIN_ROLES[number];

export const REQUEST_TYPES = ['USER_MFA_RESET', 'USER_ACCESS_UNLOCK', 'TENANT_SUSPEND', 'TENANT_REACTIVATE',
  'TRIAL_EXTEND', 'TRIAL_GRANT_14_DAYS', 'SAVINGS_ELIGIBILITY_GRANT', 'SAVINGS_ELIGIBILITY_SUSPEND', 'SAVINGS_ELIGIBILITY_REVOKE'] as const;
export type AdminRequestType = typeof REQUEST_TYPES[number];

const ALL: readonly AdminRole[] = ADMIN_ROLES;
const SEC: readonly AdminRole[] = ['SUPERADMIN', 'SECURITY_ADMIN'];

/** Permiso → roles. Fuente única para el API y para la navegación del frontend. */
export const PERMISSIONS = {
  'dashboard.view': ALL,
  'platform.status.view': ALL,
  'tenants.view': ['SUPERADMIN', 'SECURITY_ADMIN', 'SUPPORT_OPERATOR', 'COMMERCIAL_ADMIN', 'AUDITOR'],
  'users.view': ['SUPERADMIN', 'SECURITY_ADMIN', 'SUPPORT_OPERATOR', 'AUDITOR'],
  'users.sessions.revoke': SEC,
  'users.recovery.initiate': ['SUPERADMIN', 'SECURITY_ADMIN', 'SUPPORT_OPERATOR'],
  'trials.view': ['SUPERADMIN', 'SUPPORT_OPERATOR', 'COMMERCIAL_ADMIN', 'AUDITOR'],
  'subscriptions.view': ['SUPERADMIN', 'SUPPORT_OPERATOR', 'COMMERCIAL_ADMIN', 'AUDITOR'],
  'institutions.view': ['SUPERADMIN', 'SECURITY_ADMIN', 'COMMERCIAL_ADMIN', 'AUDITOR'],
  'institutions.decide': SEC,
  'savings.view': ['SUPERADMIN', 'SECURITY_ADMIN', 'COMMERCIAL_ADMIN', 'AUDITOR'],
  'requests.view': ALL,
  'requests.identity.verify': SEC,
  'audit.view': ['SUPERADMIN', 'SECURITY_ADMIN', 'AUDITOR'],
  'security.view': SEC,
  'security.admins.manage': ['SUPERADMIN'],
  'settings.view': SEC
} as const satisfies Record<string, readonly AdminRole[]>;
export type AdminPermission = keyof typeof PERMISSIONS;

/** Quién puede solicitar, aprobar y ejecutar cada tipo de solicitud. */
export const REQUEST_POLICY: Record<AdminRequestType, {
  request: readonly AdminRole[]; approve: readonly AdminRole[]; execute: readonly AdminRole[];
}> = {
  USER_MFA_RESET: { request: ['SUPPORT_OPERATOR', 'SECURITY_ADMIN'], approve: SEC, execute: ['SECURITY_ADMIN', 'SUPERADMIN', 'SUPPORT_OPERATOR'] },
  USER_ACCESS_UNLOCK: { request: ['SUPPORT_OPERATOR', 'SECURITY_ADMIN'], approve: SEC, execute: ['SECURITY_ADMIN', 'SUPERADMIN', 'SUPPORT_OPERATOR'] },
  TENANT_SUSPEND: { request: ['COMMERCIAL_ADMIN', 'SECURITY_ADMIN'], approve: ['SUPERADMIN'], execute: ['SUPERADMIN', 'SECURITY_ADMIN', 'COMMERCIAL_ADMIN'] },
  TENANT_REACTIVATE: { request: ['COMMERCIAL_ADMIN', 'SECURITY_ADMIN'], approve: ['SUPERADMIN'], execute: ['SUPERADMIN', 'SECURITY_ADMIN', 'COMMERCIAL_ADMIN'] },
  TRIAL_EXTEND: { request: ['COMMERCIAL_ADMIN', 'SUPPORT_OPERATOR'], approve: ['COMMERCIAL_ADMIN', 'SUPERADMIN'], execute: ['COMMERCIAL_ADMIN', 'SUPERADMIN'] },
  TRIAL_GRANT_14_DAYS: { request: ['COMMERCIAL_ADMIN', 'SUPPORT_OPERATOR'], approve: ['COMMERCIAL_ADMIN', 'SUPERADMIN'], execute: ['COMMERCIAL_ADMIN', 'SUPERADMIN'] },
  // Elegibilidad de ahorro (180): conceder la aprueba solo SUPERADMIN; la base exige además
  // un ejecutor con rol de seguridad distinto del solicitante.
  SAVINGS_ELIGIBILITY_GRANT: { request: ['SECURITY_ADMIN', 'COMMERCIAL_ADMIN'], approve: ['SUPERADMIN'], execute: SEC },
  SAVINGS_ELIGIBILITY_SUSPEND: { request: ['SUPERADMIN', 'SECURITY_ADMIN', 'COMMERCIAL_ADMIN'], approve: SEC, execute: SEC },
  SAVINGS_ELIGIBILITY_REVOKE: { request: ['SUPERADMIN', 'SECURITY_ADMIN', 'COMMERCIAL_ADMIN'], approve: SEC, execute: SEC }
};

/** Tipos cuya ejecución exige reautenticación reciente. */
export const CRITICAL_REQUEST_TYPES: ReadonlySet<AdminRequestType> = new Set(['USER_MFA_RESET', 'USER_ACCESS_UNLOCK',
  'TENANT_SUSPEND', 'TENANT_REACTIVATE', 'SAVINGS_ELIGIBILITY_GRANT', 'SAVINGS_ELIGIBILITY_SUSPEND', 'SAVINGS_ELIGIBILITY_REVOKE']);

export function hasPermission(roles: readonly string[], permission: AdminPermission): boolean {
  return (PERMISSIONS[permission] as readonly string[]).some((role) => roles.includes(role));
}

export function permissionsFor(roles: readonly string[]): AdminPermission[] {
  return (Object.keys(PERMISSIONS) as AdminPermission[]).filter((permission) => hasPermission(roles, permission));
}

export function requestCapability(roles: readonly string[], type: AdminRequestType, stage: 'request' | 'approve' | 'execute') {
  return REQUEST_POLICY[type][stage].some((role) => roles.includes(role));
}

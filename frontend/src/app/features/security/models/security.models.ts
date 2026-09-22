import type { AuditActor, AuditLog, AuditResponse, AuditSection } from '../../../shared/models/audit.models';

export type { AuditActor, AuditLog, AuditResponse, AuditSection };

import type { Session } from '../../auth/models/auth.models';

export interface TeamMember {
  id: string;
  userId: string;
  name: string;
  firstName: string;
  lastName: string;
  username: string;
  email: string;
  role: Session['role'];
  roleId: string;
  roleCode: string;
  roleName: string;
  permissions: string[];
  createdAt: string;
  isActive: boolean;
  mustChangePassword: boolean;
  mfaEnabled: boolean;
  mfaEnabledAt?: string;
  accessScheduleId?: string;
  accessScheduleName?: string;
  defaultAccessScheduleName?: string;
  bypassScheduleRestrictions: boolean;
  existingAccount?: boolean;
  /**
   * Función operativa efectiva. Es independiente de RBAC: nunca se deriva
   * del rol ni de los permisos.
   */
  operationalType: 'GENERAL' | 'CASHIER' | 'CASH_OFFICER' | 'BUSINESS_OFFICER';
  cashierCode?: string | null;
  /**
   * Roles asignados (muchos-a-muchos). El principal va marcado; los demás
   * suman permisos sin sustituirlo. Los permisos efectivos son la unión de
   * todos, calculada en PostgreSQL.
   */
  roles?: TeamMemberRole[];
  effectivePermissions?: string[];
  /** Estado operativo en Caja, resuelto por asignación, nunca por rol. */
  cashBranchId?: string | null;
  cashBranchName?: string | null;
  cashVaultId?: string | null;
  cashRegisterId?: string | null;
  cashierStatus?: 'ACTIVE' | 'INACTIVE' | null;
  officerBranchId?: string | null;
  officerBranchName?: string | null;
  officerVaultId?: string | null;
  officerStatus?: 'ACTIVE' | 'INACTIVE' | null;
  /**
   * Función operativa de negocio. Determina si el usuario puede recibir
   * clientes y préstamos; nunca sale de un rol ni de un permiso.
   */
  businessOfficerStatus?: 'ACTIVE' | 'INACTIVE' | null;
  businessOfficerFrom?: string | null;
  businessOfficerUntil?: string | null;
  /** Estado de cartera: lo que hoy tiene asignado. */
  assignedClients?: number | null;
  assignedActiveLoans?: number | null;
  /** Sucursales autorizadas: la principal y las adicionales, separadas. */
  primaryBranchId?: string | null;
  primaryBranchName?: string | null;
  branches?: TeamMemberBranch[];
  /** Secuencias del cajero y jornada de caja abierta, si las hay. */
  incomeSequencePrefix?: string | null;
  incomeSequenceNext?: number | null;
  incomeSequenceStatus?: 'ACTIVE' | 'SUSPENDED' | null;
  egressSequencePrefix?: string | null;
  egressSequenceNext?: number | null;
  egressSequenceStatus?: 'ACTIVE' | 'SUSPENDED' | null;
  cashSessionId?: string | null;
  cashSessionStatus?: string | null;
}

export interface TeamMemberBranch {
  branchId: string;
  branchName: string;
  isPrimary: boolean;
}

/**
 * Perfil de Oficial de negocios: `GET /business-officers/:userId`.
 *
 * Reúne en una sola respuesta lo que hace falta para decidir: si tiene la
 * función activa, dónde puede recibir cartera, cuánta lleva hoy y qué
 * impide retirarlo.
 */
export interface BusinessOfficerProfile {
  userId: string;
  membershipId: string;
  name: string;
  isAccountActive: boolean;
  operationalType: 'GENERAL' | 'CASHIER' | 'CASH_OFFICER' | 'BUSINESS_OFFICER';
  isBusinessOfficer: boolean;
  assignment: {
    id: string;
    status: 'ACTIVE' | 'INACTIVE';
    reason: string;
    effectiveFrom: string;
    effectiveUntil: string | null;
    assignedAt: string;
  } | null;
  branches: TeamMemberBranch[];
  portfolioBranches: {
    branchId: string;
    branchName: string;
    clients: number;
    activeLoans: number;
  }[];
  workload: {
    clients: number;
    activeLoans: number;
    openPromises: number;
    pendingFollowUps: number;
  };
  history: BusinessOfficerAssignmentRecord[];
}

export interface BusinessOfficerAssignmentRecord {
  id: string;
  status: 'ACTIVE' | 'INACTIVE';
  reason: string;
  effectiveFrom: string;
  effectiveUntil: string | null;
  assignedAt: string;
  assignedBy: string;
  disabledAt?: string | null;
  disabledBy?: string | null;
  disabledReason?: string | null;
}

export interface BusinessOfficerCandidate {
  id: string;
  name: string;
  email: string;
  username: string;
  effectiveFrom: string;
  effectiveUntil: string | null;
  branches: TeamMemberBranch[];
}

export interface PortfolioTransferPreview {
  sourceUserId: string;
  sourceName: string;
  scope: 'ALL' | 'BRANCH' | 'SELECTION';
  clients: number;
  loans: number;
  openPromises: number;
  pendingFollowUps: number;
  branchIds: string[];
  branches: {
    branchId: string;
    branchName: string;
    clients: number;
    activeLoans: number;
  }[];
  target: {
    targetUserId: string;
    isEligible: boolean;
    missingBranchIds: string[];
  } | null;
}

export interface PortfolioTransferResult {
  id: string;
  scope: 'ALL' | 'BRANCH' | 'SELECTION';
  branchIds: string[];
  reason: string;
  operationalDate: string;
  clientsTransferred: number;
  loansTransferred: number;
  promisesTransferred: number;
  actionsTransferred: number;
  status: 'COMPLETED' | 'FAILED';
  createdAt: string;
  alreadyApplied?: boolean;
}

/** Un tramo del historial de responsables de un cliente o préstamo. */
export interface PortfolioOfficerHistoryEntry {
  id: string;
  entityKind: 'CLIENT' | 'LOAN';
  clientId: string | null;
  loanId: string | null;
  branchId: string;
  branchName: string;
  previousOfficerUserId: string | null;
  previousOfficerName: string | null;
  officerUserId: string | null;
  officerName: string | null;
  transferId: string | null;
  startsOn: string;
  endsOn: string | null;
  status: 'ACTIVE' | 'ENDED';
  reason: string;
  changedBy: string;
  changedAt: string;
}

export interface TeamMemberRole {
  roleId: string;
  roleCode: string;
  roleName: string;
  isPrimary: boolean;
}

/**
 * Respuesta de `GET /users/:membershipId/profile`: reúne, ya separados, el
 * perfil operativo (con su historial y secuencias) y los roles asignados.
 */
export interface TeamMemberOperationalProfile {
  membershipId: string;
  userId: string;
  name: string;
  operationalType: 'GENERAL' | 'CASHIER' | 'CASH_OFFICER' | 'BUSINESS_OFFICER';
  cashierCode: string | null;
  primaryRoleId: string;
  roles: TeamMemberRole[];
  effectivePermissions: string[];
  cashierAssignments: TeamMemberCashierAssignment[];
  officerAssignments: TeamMemberOfficerAssignment[];
  sequence: {
    prefixIncome: string;
    nextIncomeValue: number;
    prefixEgress: string;
    nextEgressValue: number;
  } | null;
}

/**
 * Copias mínimas y locales de las formas que expone Caja para el perfil
 * operativo de un cajero/oficial. Se definen aquí (en vez de importar los
 * modelos del feature `cash`) para no crear una dependencia cíclica entre
 * los features `security` y `cash` (Caja ya depende de Seguridad).
 */
export interface TeamMemberCashierAssignment {
  id: string;
  branchId: string;
  branchName: string;
  vaultId: string;
  cashRegisterId: string;
  cashRegisterName: string;
  currency: string;
  status: 'ACTIVE' | 'INACTIVE';
  effectiveFrom: string;
  effectiveUntil: string | null;
}

export interface TeamMemberCashierProfile {
  isCashier: boolean;
  assignments: TeamMemberCashierAssignment[];
  sequence: {
    prefixIncome: string;
    nextIncomeValue: number;
    prefixEgress: string;
    nextEgressValue: number;
  };
}

export interface TeamMemberOfficerAssignment {
  id: string;
  branchId: string;
  branchName: string;
  vaultId: string;
  currency: string;
  status: 'ACTIVE' | 'INACTIVE';
  effectiveFrom: string;
  effectiveUntil: string | null;
}

export interface TeamMemberOfficerProfile {
  isOfficer: boolean;
  assignments: TeamMemberOfficerAssignment[];
}

export interface AccessSchedule {
  id: string;
  name: string;
  description?: string;
  restrictionsEnabled: boolean;
  accessStartTime: string;
  accessEndTime: string;
  accessDays: number[];
  allowHolidays: boolean;
  isActive: boolean;
  isDefault: boolean;
  memberCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AccessScheduleException {
  id: string;
  membershipId: string;
  name: string;
  reason?: string;
  validFrom: string;
  validUntil: string;
  accessStartTime: string;
  accessEndTime: string;
  accessDays: number[];
  allowHolidays: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PermissionItem {
  key: string;
  label: string;
}

export interface PermissionGroup {
  group: string;
  permissions: PermissionItem[];
}

export interface RoleDefinition {
  id: string;
  code: string;
  name: string;
  description?: string;
  permissions: string[];
  isSystem: boolean;
  isOwner: boolean;
  userCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface RolesResponse {
  roles: RoleDefinition[];
  permissionCatalog: PermissionGroup[];
}

/**
 * Caja seleccionable al habilitar a un cajero desde la edición del usuario.
 * Copia mínima y local del modelo de Caja, por la misma razón que las demás:
 * evitar una dependencia cíclica entre los features `security` y `cash`.
 */
export interface CashRegisterOption {
  id: string;
  branchId: string;
  branchName: string;
  name: string;
  code: string;
  currency: string;
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
}

/**
 * Familia de eventos de auditoría. Coincide con las tarjetas del resumen: la
 * cifra que muestran y el filtro que aplican salen de la misma lista en el
 * backend.
 */
export type AuditGroup = '' | 'LAST_24H' | 'ACCESS' | 'SECURITY';

/** Las cuatro revisiones del módulo de auditoría. */

export type TeamMemberForm = {
  firstName: string;
  lastName: string;
  username: string;
  email: string;
  password: string;
  roleId: string;
  additionalRoleIds: string[];
  primaryBranchId: string;
  operationalType: TeamOperationalType;
  businessOfficer: boolean;
  accessScheduleId: string | null;
  requirePasswordChange: boolean;
};

export type TeamMemberEditForm = {
  firstName: string;
  lastName: string;
  username: string;
  email: string;
  roleId: string;
  /**
   * Roles adicionales al principal. Un usuario puede tener varios a la vez
   * (Cajero + Servicio al cliente, Administrador + Auditor). Cambiar roles
   * nunca altera el perfil operativo: son secciones y decisiones separadas.
   */
  additionalRoleIds: string[];
  isActive: boolean;
  accessScheduleId: string | null;
};

/**
 * Perfil operativo del usuario. Determina cómo participa en Caja; nunca
 * concede permisos ni se deduce de los roles. Se administra en una sección
 * distinta de la de roles y permisos.
 */
export type TeamOperationalType = 'GENERAL' | 'CASHIER' | 'CASH_OFFICER' | 'BUSINESS_OFFICER';

export type TeamCashierAssignmentForm = {
  /**
   * Un cajero se asigna a una sucursal. La caja es una entidad técnica que
   * el backend resuelve solo: aquí nunca se elige "Caja-1".
   */
  branchId: string;
  reason: string;
  effectiveFrom: string;
  effectiveUntil: string;
};

export type TeamOfficerAssignmentForm = {
  branchId: string;
  currency: string;
  reason: string;
  effectiveFrom: string;
  effectiveUntil: string;
};

export type TeamOperationalWithdrawalForm = {
  reason: string;
};

export type TeamMfaResetForm = {
  reason: string;
  currentPassword: string;
  code: string;
};

export type TeamMfaResetPayload = {
  reason: string;
  currentPassword: string;
  code?: string;
};

export type TeamPasswordResetForm = {
  temporaryPassword: string;
  requirePasswordChange: boolean;
};

export type TeamBranchAssignment = {
  branchId: string;
  isPrimary: boolean;
  revokedAt?: string;
};

export type TeamBranchSelection = {
  branchIds: string[];
  primaryBranchId: string;
};

export type TeamBranchUpdatePayload = {
  branchIds: string[];
  primaryBranchId: string;
  reason: string;
};

export type TeamPermissionCheck = (permission: string) => boolean;

export type TeamBranchSaveState = {
  hasMember: boolean;
  canAssignBranches: boolean;
  branchIds: readonly string[];
  primaryBranchId: string;
  reason: string;
  saving: boolean;
};

/**
 * Editor de una de las dos secuencias del cajero.
 *
 * Guarda el valor mostrado y el último confirmado por el backend, para
 * distinguir "sin cambios" de "cambiado" sin volver a pedir el perfil.
 */
export type TeamSequenceEditor = {
  kind: 'INCOME' | 'EGRESS';
  title: string;
  prefix: string;
  nextValue: number;
  status: 'ACTIVE' | 'SUSPENDED';
  savedPrefix: string;
  savedNextValue: number;
  savedStatus: 'ACTIVE' | 'SUSPENDED';
  /** El próximo número nunca puede bajar del ya emitido. */
  minimumValue: number;
};

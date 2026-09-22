import type { RoleDefinition, TeamMember } from '../models/security.models';
import type {
  TeamSequenceEditor,
  TeamMemberEditForm,
  TeamMemberForm,
  TeamMfaResetForm,
  TeamPasswordResetForm,
  TeamCashierAssignmentForm,
  TeamOfficerAssignmentForm,
  TeamOperationalWithdrawalForm
} from './users-page.types';

export {
  createPassword as createTemporaryPassword,
  DEFAULT_PASSWORD_POLICY as DEFAULT_TEAM_PASSWORD_POLICY,
  passwordPolicyLabel,
  passwordPattern as passwordPolicyPattern,
  type PasswordPolicy as TeamPasswordPolicy
} from '../../../shared/security/password-policy';

export function createTeamMemberForm(
  assignableRoles: readonly RoleDefinition[]
): TeamMemberForm {
  const defaultRole = assignableRoles.find((role) => role.code === 'COLLECTOR')
    ?? assignableRoles[0];
  return {
    firstName: '',
    lastName: '',
    username: '',
    email: '',
    password: '',
    roleId: defaultRole?.id ?? '',
    additionalRoleIds: [],
    primaryBranchId: '',
    operationalType: 'GENERAL',
    businessOfficer: false,
    accessScheduleId: null,
    requirePasswordChange: true
  };
}

export function createEmptyTeamMemberEditForm(): TeamMemberEditForm {
  return {
    firstName: '',
    lastName: '',
    username: '',
    email: '',
    roleId: '',
    additionalRoleIds: [],
    isActive: true,
    accessScheduleId: null
  };
}

export function createTeamMemberEditForm(
  member: TeamMember
): TeamMemberEditForm {
  return {
    firstName: member.firstName || member.name,
    lastName: member.lastName || '',
    username: member.username,
    email: member.email,
    roleId: member.roleId,
    additionalRoleIds: (member.roles ?? [])
      .filter((role) => !role.isPrimary)
      .map((role) => role.roleId),
    isActive: member.isActive,
    accessScheduleId: member.accessScheduleId ?? null
  };
}

export function createTeamMfaResetForm(): TeamMfaResetForm {
  return { reason: '', currentPassword: '', code: '' };
}

export function createTeamPasswordResetForm(): TeamPasswordResetForm {
  return { temporaryPassword: '', requirePasswordChange: true };
}


export function createTeamCashierAssignmentForm(): TeamCashierAssignmentForm {
  return { branchId: '', reason: '', effectiveFrom: '', effectiveUntil: '' };
}

export function createTeamOfficerAssignmentForm(): TeamOfficerAssignmentForm {
  return {
    branchId: '', currency: '', reason: '', effectiveFrom: '', effectiveUntil: ''
  };
}

export function createTeamOperationalWithdrawalForm(): TeamOperationalWithdrawalForm {
  return { reason: '' };
}

/**
 * Construye los dos editores a partir del perfil que devolvió el backend.
 * Un cajero sin movimientos todavía arranca en 1, igual que el backend.
 */
export function sequenceEditorsFrom(sequence: {
  prefixIncome: string;
  nextIncomeValue: number;
  incomeStatus?: string;
  prefixEgress: string;
  nextEgressValue: number;
  egressStatus?: string;
} | null | undefined): TeamSequenceEditor[] {
  const income = sequence?.prefixIncome ?? 'CJ';
  const egress = sequence?.prefixEgress ?? 'EG';
  const nextIncome = Number(sequence?.nextIncomeValue ?? 1);
  const nextEgress = Number(sequence?.nextEgressValue ?? 1);
  const incomeStatus = (sequence?.incomeStatus === 'SUSPENDED'
    ? 'SUSPENDED' : 'ACTIVE') as 'ACTIVE' | 'SUSPENDED';
  const egressStatus = (sequence?.egressStatus === 'SUSPENDED'
    ? 'SUSPENDED' : 'ACTIVE') as 'ACTIVE' | 'SUSPENDED';
  return [
    {
      kind: 'INCOME',
      title: 'Ingresos',
      prefix: income,
      nextValue: nextIncome,
      status: incomeStatus,
      savedPrefix: income,
      savedNextValue: nextIncome,
      savedStatus: incomeStatus,
      minimumValue: nextIncome
    },
    {
      kind: 'EGRESS',
      title: 'Egresos',
      prefix: egress,
      nextValue: nextEgress,
      status: egressStatus,
      savedPrefix: egress,
      savedNextValue: nextEgress,
      savedStatus: egressStatus,
      minimumValue: nextEgress
    }
  ];
}

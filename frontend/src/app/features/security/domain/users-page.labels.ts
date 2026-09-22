import { statusLabel } from '../../../shared/utils/ui-language';
import type { TeamMember } from '../models/security.models';
import type {
  TeamMemberEditForm,
  TeamMemberForm
} from './users-page.types';

const UNSELECTED_ROLE_LABEL = 'Sin seleccionar';

const OPERATIONAL_TYPE_LABELS: Readonly<Record<TeamMember['operationalType'], string>> = {
  GENERAL: 'General',
  CASHIER: 'Cajero',
  CASH_OFFICER: 'Oficial de caja',
  BUSINESS_OFFICER: 'Oficial de negocios'
};

export function teamMemberInitials(name: string): string {
  return name.split(' ').slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase();
}

export function operationalTypeLabel(type: TeamMember['operationalType']): string {
  return OPERATIONAL_TYPE_LABELS[type] ?? 'General';
}

export function teamSessionStatusLabel(value?: string): string {
  return statusLabel(value);
}

export function newTeamMemberAccessDetail(
  form: Pick<TeamMemberForm, 'username' | 'email'>,
  roleName?: string
): string {
  return `@${form.username} · ${form.email} · Rol: ${roleName ?? UNSELECTED_ROLE_LABEL}`;
}

export function teamMemberAccessDetail(
  form: Pick<TeamMemberEditForm, 'username' | 'email' | 'isActive'>,
  roleName?: string
): string {
  return `@${form.username} · ${form.email} · Rol: ${roleName ?? UNSELECTED_ROLE_LABEL} · Estado: ${form.isActive ? 'Activo' : 'Inactivo'}`;
}

export function teamPasswordResetDetail(
  requirePasswordChange: boolean
): string {
  return requirePasswordChange
    ? 'Sus sesiones se cerrarán y deberá crear otra contraseña al iniciar sesión.'
    : 'Sus sesiones se cerrarán y podrá usar inmediatamente la contraseña temporal.';
}

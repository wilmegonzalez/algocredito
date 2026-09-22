import {
  PERMISSION_CATALOG,
  grantsPermission
} from '../../core/security/permissions.js';

/**
 * Matriz de acceso efectivo: qué puede hacer realmente un usuario y por qué.
 *
 * Solo **explica**. No permite actuar en nombre de nadie ni devuelve ningún
 * secreto: es una lectura del estado, no una puerta de entrada.
 *
 * Las funciones son puras para poder probarlas sin base de datos y para que
 * la pantalla y el backend no puedan discrepar sobre quién puede qué.
 */

export type AccessRole = {
  roleId: string;
  roleCode: string;
  roleName: string;
  isPrimary: boolean;
  permissions: string[];
};

export type AccessState = {
  isActive: boolean;
  operationalType: 'GENERAL' | 'CASHIER' | 'CASH_OFFICER' | 'BUSINESS_OFFICER';
  roles: AccessRole[];
  effectivePermissions: string[];
  primaryBranchId: string | null;
  branches: { id: string; name: string; isPrimary: boolean }[];
  mfaEnabled: boolean;
  mfaEnrollmentPending: boolean;
  requiresPasswordChange: boolean;
  accessScheduleName: string | null;
  bypassScheduleRestrictions: boolean;
  scheduleAllowsNow: boolean;
};

export type PermissionCheck = {
  permission: string;
  label: string;
  allowed: boolean;
  /** Roles que lo conceden. Vacío cuando nadie lo concede. */
  grantedBy: { roleId: string; roleName: string }[];
  /** Lo que lo impide aunque algún rol lo conceda. */
  blockedBy: { code: string; message: string }[];
  branches: { id: string; name: string }[];
};

const PERMISSION_LABELS = new Map<string, string>(
  PERMISSION_CATALOG.flatMap((group) =>
    group.permissions.map((item) => [item.key as string, item.label] as const)
  )
);

/**
 * Restricciones que anulan el permiso aunque un rol lo conceda.
 *
 * Se evalúan siempre, no solo cuando el permiso falta: un usuario puede tener
 * el permiso y aun así no poder ejecutar nada porque su cuenta está inactiva.
 */
export function accessRestrictions(
  state: AccessState
): { code: string; message: string }[] {
  const restrictions: { code: string; message: string }[] = [];
  if (!state.isActive) {
    restrictions.push({
      code: 'ACCOUNT_INACTIVE',
      message: 'La cuenta está deshabilitada: no puede iniciar sesión.'
    });
  }
  if (!state.branches.length) {
    restrictions.push({
      code: 'NO_BRANCH',
      message: 'No tiene ninguna sucursal asignada y no puede operar.'
    });
  }
  if (!state.primaryBranchId && state.branches.length) {
    restrictions.push({
      code: 'NO_PRIMARY_BRANCH',
      message: 'Tiene sucursales asignadas pero ninguna marcada como principal.'
    });
  }
  if (state.mfaEnrollmentPending) {
    restrictions.push({
      code: 'MFA_ENROLLMENT_PENDING',
      message: 'Debe completar la configuración de su segundo factor.'
    });
  }
  if (state.requiresPasswordChange) {
    restrictions.push({
      code: 'PASSWORD_CHANGE_REQUIRED',
      message: 'Debe cambiar su contraseña antes de operar.'
    });
  }
  if (!state.scheduleAllowsNow && !state.bypassScheduleRestrictions) {
    restrictions.push({
      code: 'OUTSIDE_ACCESS_SCHEDULE',
      message: state.accessScheduleName
        ? `Fuera del horario "${state.accessScheduleName}" que tiene asignado.`
        : 'Fuera del horario de acceso de la empresa.'
    });
  }
  return restrictions;
}

/**
 * Comprueba un permiso concreto y explica el resultado.
 *
 * Distingue las dos preguntas que se confunden a menudo: *quién se lo
 * concede* y *qué se lo impide*. Un usuario puede tener el permiso por dos
 * roles distintos y aun así estar bloqueado por su horario.
 */
export function checkPermission(
  state: AccessState,
  permission: string
): PermissionCheck {
  const grantedBy = state.roles
    .filter((role) => grantsPermission([...role.permissions], permission))
    .map((role) => ({ roleId: role.roleId, roleName: role.roleName }));
  const restrictions = accessRestrictions(state);
  const hasPermission = grantsPermission(
    [...state.effectivePermissions], permission
  );
  return {
    permission,
    label: PERMISSION_LABELS.get(permission) ?? permission,
    allowed: hasPermission && restrictions.length === 0,
    grantedBy,
    blockedBy: hasPermission
      ? restrictions
      : [
        {
          code: 'PERMISSION_NOT_GRANTED',
          message: 'Ningún rol asignado concede este permiso.'
        },
        ...restrictions
      ],
    // Un permiso concedido solo sirve donde el usuario está autorizado.
    branches: hasPermission && restrictions.length === 0
      ? state.branches.map((branch) => ({ id: branch.id, name: branch.name }))
      : []
  };
}

/**
 * Todos los permisos del catálogo, agrupados como en la pantalla de roles.
 *
 * Sirve para responder "¿qué puede hacer esta persona?" sin ir permiso a
 * permiso.
 */
export function accessMatrix(state: AccessState) {
  return PERMISSION_CATALOG.map((group) => ({
    group: group.group,
    permissions: group.permissions.map(
      (item) => checkPermission(state, item.key as string)
    )
  }));
}

/**
 * Resumen para la cabecera de la pantalla.
 *
 * `effectiveAccess` responde a la única pregunta que importa de un vistazo:
 * ¿puede operar ahora mismo?
 */
export function accessSummary(state: AccessState) {
  const restrictions = accessRestrictions(state);
  const granted = state.effectivePermissions.includes('*')
    ? PERMISSION_LABELS.size
    : state.effectivePermissions.length;
  return {
    operationalType: state.operationalType,
    roleCount: state.roles.length,
    grantedPermissions: granted,
    totalPermissions: PERMISSION_LABELS.size,
    branchCount: state.branches.length,
    mfaEnabled: state.mfaEnabled,
    restrictions,
    effectiveAccess: state.isActive && restrictions.length === 0
      ? 'PUEDE_OPERAR'
      : 'BLOQUEADO'
  };
}

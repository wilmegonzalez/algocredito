import type { AuthSession } from '../../auth/models/auth.models';
import type { Branch } from '../../organization/models/organization.models';
import type {
  AccessSchedule,
  RoleDefinition,
  TeamMember
} from '../models/security.models';
import {
  createEmptyTeamMemberEditForm,
  createTeamMemberEditForm,
  createTeamMemberForm,
  createTeamMfaResetForm,
  createTeamCashierAssignmentForm,
  createTeamPasswordResetForm,
  createTemporaryPassword,
  sequenceEditorsFrom
} from './users-page.factories';
import {
  newTeamMemberAccessDetail,
  teamMemberAccessDetail,
  teamMemberInitials,
  teamPasswordResetDetail,
  teamSessionStatusLabel
} from './users-page.labels';
import {
  activeTeamBranches,
  changeTeamPrimaryBranch,
  disableTeamMemberMfa,
  replaceTeamMember,
  revokeTeamSession,
  teamBranchSelection,
  teamBranchUpdatePayload,
  teamMfaResetPayload,
  toggleTeamBranchSelection,
  updateTeamMemberPasswordRequirement
} from './users-page.mappers';
import {
  activeTeamSchedules,
  assignableTeamRoles,
  canEditTeamMember,
  canResetTeamMemberMfa,
  canResetTeamMemberPassword,
  canSaveTeamMemberBranches,
  isTeamOwner,
  teamTransferCandidates,
  sequenceEditorError
} from './users-page.validators';

describe('team page factories', () => {
  it('crea el alta con el rol cobrador como predeterminado y sin compartir estado', () => {
    const roles = [role('admin', 'ADMIN'), role('collector', 'COLLECTOR')];

    const first = createTeamMemberForm(roles);
    const second = createTeamMemberForm(roles);
    first.firstName = 'Ana';

    expect(first.roleId).toBe('collector');
    expect(second).toEqual({
      firstName: '',
      lastName: '',
      username: '',
      email: '',
      password: '',
      roleId: 'collector',
      additionalRoleIds: [],
      primaryBranchId: '',
      operationalType: 'GENERAL',
      businessOfficer: false,
      accessScheduleId: null,
      requirePasswordChange: true
    });
  });

  it('usa el primer rol disponible cuando no existe el rol cobrador', () => {
    expect(createTeamMemberForm([role('admin', 'ADMIN')]).roleId).toBe('admin');
    expect(createTeamMemberForm([]).roleId).toBe('');
  });

  it('mapea un miembro al formulario editable con los mismos fallbacks', () => {
    const mapped = createTeamMemberEditForm(member({
      name: 'Nombre mostrado',
      firstName: '',
      lastName: '',
      accessScheduleId: undefined
    }));

    expect(mapped).toEqual({
      firstName: 'Nombre mostrado',
      lastName: '',
      username: 'ana.perez',
      email: 'ana@example.com',
      roleId: 'role-1',
      additionalRoleIds: [],
      isActive: true,
      accessScheduleId: null
    });
    expect(createEmptyTeamMemberEditForm().isActive).toBeTrue();
  });

  it('crea modelos sensibles nuevos y una contraseña determinista desde la entropía', () => {
    const firstMfa = createTeamMfaResetForm();
    const secondMfa = createTeamMfaResetForm();
    firstMfa.reason = 'Cambio de teléfono';

    expect(secondMfa).toEqual({ reason: '', currentPassword: '', code: '' });
    expect(createTeamPasswordResetForm()).toEqual({
      temporaryPassword: '',
      requirePasswordChange: true
    });
    const generated = createTemporaryPassword(new Uint32Array(12));
    expect(generated.length).toBe(12);
    expect(generated).toMatch(/[a-z]/);
    expect(generated).toMatch(/[A-Z]/);
    expect(generated).toMatch(/[0-9]/);
    expect(generated).toMatch(/[^A-Za-z0-9]/);
    expect(generated.startsWith('Pf9!')).toBeFalse();
  });
});

describe('team page mappers', () => {
  it('filtra sucursales activas y deriva la asignación vigente y principal', () => {
    const branches = [branch('active', 'ACTIVE'), branch('inactive', 'INACTIVE')];
    const selection = teamBranchSelection([
      { branchId: 'revoked', isPrimary: true, revokedAt: '2026-07-01' },
      { branchId: 'secondary', isPrimary: false },
      { branchId: 'primary', isPrimary: true }
    ]);

    expect(activeTeamBranches(branches).map((item) => item.id)).toEqual(['active']);
    expect(selection).toEqual({
      branchIds: ['secondary', 'primary'],
      primaryBranchId: 'primary'
    });
  });

  it('usa la primera sucursal vigente cuando no hay principal', () => {
    expect(teamBranchSelection([
      { branchId: 'first', isPrimary: false },
      { branchId: 'second', isPrimary: false }
    ])).toEqual({ branchIds: ['first', 'second'], primaryBranchId: 'first' });
    expect(teamBranchSelection([])).toEqual({ branchIds: [], primaryBranchId: '' });
  });

  it('agrega sin duplicar y corrige la principal al desmarcar', () => {
    expect(toggleTeamBranchSelection(
      ['branch-1'],
      'branch-1',
      'branch-1',
      true
    )).toEqual({ branchIds: ['branch-1'], primaryBranchId: 'branch-1' });

    expect(toggleTeamBranchSelection(
      ['branch-1', 'branch-2'],
      'branch-1',
      'branch-1',
      false
    )).toEqual({ branchIds: ['branch-2'], primaryBranchId: 'branch-2' });
  });

  it('mueve la sucursal principal sin tocar el acceso adicional', () => {
    // Cambia de "branch-1" a "branch-3": sale la anterior, entra la nueva,
    // y "branch-2" (acceso adicional) queda intacto.
    expect(changeTeamPrimaryBranch(
      ['branch-1', 'branch-2'],
      'branch-1',
      'branch-3'
    )).toEqual({ branchIds: ['branch-3', 'branch-2'], primaryBranchId: 'branch-3' });

    // Elegir una sucursal que ya tenía como acceso adicional la promueve a
    // principal sin duplicarla.
    expect(changeTeamPrimaryBranch(
      ['branch-1', 'branch-2'],
      'branch-1',
      'branch-2'
    )).toEqual({ branchIds: ['branch-2'], primaryBranchId: 'branch-2' });

    // Usuario sin sucursales previas: la nueva queda como única y principal.
    expect(changeTeamPrimaryBranch([], '', 'branch-1'))
      .toEqual({ branchIds: ['branch-1'], primaryBranchId: 'branch-1' });
  });

  it('construye payloads sin alterar campos ni enviar un código MFA vacío', () => {
    const branchIds = ['branch-1'];
    const branchPayload = teamBranchUpdatePayload(
      branchIds,
      'branch-1',
      '  Cambio operativo  '
    );

    branchIds.push('branch-2');
    expect(branchPayload).toEqual({
      branchIds: ['branch-1'],
      primaryBranchId: 'branch-1',
      reason: 'Cambio operativo'
    });
    expect(teamMfaResetPayload({
      reason: 'Usuarios perdido',
      currentPassword: 'Owner-password',
      code: ''
    })).toEqual({
      reason: 'Usuarios perdido',
      currentPassword: 'Owner-password'
    });
    expect(teamMfaResetPayload({
      reason: 'Usuarios perdido',
      currentPassword: 'Owner-password',
      code: '123456'
    }).code).toBe('123456');
  });

  it('actualiza miembros y sesiones de forma inmutable', () => {
    const original = member();
    const other = member({ id: 'member-2', userId: 'user-2' });
    const disabled = disableTeamMemberMfa([original, other], original.id);
    const passwordUpdated = updateTeamMemberPasswordRequirement(
      disabled,
      original.id,
      true
    );
    const replacement = member({ id: 'member-2', name: 'Actualizada' });
    const replaced = replaceTeamMember(passwordUpdated, replacement);
    const activeSession = session('session-1', 'ACTIVE');
    const revoked = revokeTeamSession([activeSession], activeSession.id);

    expect(original.mfaEnabled).toBeTrue();
    expect(disabled[0].mfaEnabled).toBeFalse();
    expect(passwordUpdated[0].mustChangePassword).toBeTrue();
    // La sustitución fusiona campo a campo para no vaciar lo que la
    // respuesta no traiga, así que devuelve un objeto nuevo con el mismo
    // contenido. Lo que importa es que no muta la lista original.
    expect(replaced[1]).toEqual(replacement);
    expect(replaced[1]).not.toBe(passwordUpdated[1]);
    expect(passwordUpdated[1].name).toBe(other.name);
    expect(activeSession.status).toBe('ACTIVE');
    expect(revoked[0].status).toBe('REVOKED');
  });
});

describe('team page labels', () => {
  it('conserva iniciales, estados y resúmenes visibles', () => {
    expect(teamMemberInitials('Ana María Pérez')).toBe('AM');
    expect(teamSessionStatusLabel('ACTIVE')).toBe('Activo');
    expect(teamSessionStatusLabel()).toBe('Sin estado');
    expect(newTeamMemberAccessDetail({
      username: 'ana.perez',
      email: 'ana@example.com'
    }, 'Cobrador')).toBe(
      '@ana.perez · ana@example.com · Rol: Cobrador'
    );
    expect(teamMemberAccessDetail({
      username: 'ana.perez',
      email: 'ana@example.com',
      isActive: false
    })).toBe(
      '@ana.perez · ana@example.com · Rol: Sin seleccionar · Estado: Inactivo'
    );
  });

  it('describe exactamente la obligación posterior al reinicio de clave', () => {
    expect(teamPasswordResetDetail(true)).toBe(
      'Sus sesiones se cerrarán y deberá crear otra contraseña al iniciar sesión.'
    );
    expect(teamPasswordResetDetail(false)).toBe(
      'Sus sesiones se cerrarán y podrá usar inmediatamente la contraseña temporal.'
    );
  });
});

describe('team page validators', () => {
  it('filtra roles asignables usando permisos efectivos y protege al owner', () => {
    const roles = [
      role('owner', 'OWNER', ['*'], true),
      role('collector', 'COLLECTOR', ['payments.create']),
      role('admin', 'ADMIN', ['team.manage'])
    ];
    const allowed = new Set(['payments.create']);

    expect(assignableTeamRoles(roles, (permission) => allowed.has(permission))
      .map((item) => item.id)).toEqual(['collector']);
    expect(assignableTeamRoles(roles, () => false, true)
      .map((item) => item.id)).toEqual(['collector', 'admin']);
    expect(isTeamOwner('OWNER')).toBeTrue();
    expect(isTeamOwner('ADMIN')).toBeFalse();
  });

  it('filtra candidatos activos y horarios habilitados', () => {
    const members = [
      member({ id: 'owner', roleCode: 'OWNER' }),
      member({ id: 'inactive', isActive: false }),
      member({ id: 'candidate' })
    ];
    const schedules = [schedule('active', true), schedule('inactive', false)];

    expect(teamTransferCandidates(members).map((item) => item.id))
      .toEqual(['candidate']);
    expect(activeTeamSchedules(schedules).map((item) => item.id))
      .toEqual(['active']);
  });

  it('impide editar al owner, al propio miembro o sin gestión', () => {
    expect(canEditTeamMember(member(), true, 'current-member')).toBeTrue();
    expect(canEditTeamMember(
      member({ roleCode: 'OWNER' }),
      true,
      'current-member'
    )).toBeFalse();
    expect(canEditTeamMember(member(), false, 'current-member')).toBeFalse();
    expect(canEditTeamMember(member(), true, 'member-1')).toBeFalse();
  });

  it('valida reinicios de contraseña con jerarquía, actividad y permisos', () => {
    const target = member({ permissions: ['payments.create'] });
    const allowed = new Set(['team.password.reset', 'payments.create']);
    const hasPermission = (permission: string) => allowed.has(permission);

    expect(canResetTeamMemberPassword(
      target,
      'current-member',
      hasPermission
    )).toBeTrue();
    expect(canResetTeamMemberPassword(
      { ...target, isActive: false },
      'current-member',
      hasPermission
    )).toBeFalse();
    expect(canResetTeamMemberPassword(
      target,
      target.id,
      hasPermission
    )).toBeFalse();
    expect(canResetTeamMemberPassword(
      { ...target, permissions: ['roles.manage'] },
      'current-member',
      hasPermission
    )).toBeFalse();
  });

  it('valida reinicios MFA incluyendo la excepción exclusiva del owner', () => {
    const allowed = (permission: string) => permission === 'users.mfa.reset';
    const owner = member({ id: 'owner', roleCode: 'OWNER' });

    expect(canResetTeamMemberMfa(
      member(),
      'current-member',
      false,
      allowed
    )).toBeTrue();
    expect(canResetTeamMemberMfa(
      owner,
      'current-member',
      false,
      allowed
    )).toBeFalse();
    expect(canResetTeamMemberMfa(
      owner,
      'current-member',
      true,
      allowed
    )).toBeTrue();
    expect(canResetTeamMemberMfa(
      member({ mfaEnabled: false }),
      'current-member',
      true,
      allowed
    )).toBeFalse();
  });

  it('exige el contexto completo antes de guardar sucursales', () => {
    const validState = {
      hasMember: true,
      canAssignBranches: true,
      branchIds: ['branch-1'],
      primaryBranchId: 'branch-1',
      reason: '  Cambio operativo  ',
      saving: false
    };

    expect(canSaveTeamMemberBranches(validState)).toBeTrue();
    expect(canSaveTeamMemberBranches({ ...validState, reason: '12' }))
      .toBeFalse();
    expect(canSaveTeamMemberBranches({ ...validState, branchIds: [] }))
      .toBeFalse();
    expect(canSaveTeamMemberBranches({ ...validState, saving: true }))
      .toBeFalse();
  });
});

function role(
  id: string,
  code: string,
  permissions: string[] = [],
  isOwner = false
): RoleDefinition {
  return {
    id,
    code,
    name: code,
    permissions,
    isSystem: true,
    isOwner,
    userCount: 0,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z'
  };
}

function member(overrides: Partial<TeamMember> = {}): TeamMember {
  return {
    id: 'member-1',
    userId: 'user-1',
    name: 'Ana Pérez',
    firstName: 'Ana',
    lastName: 'Pérez',
    username: 'ana.perez',
    email: 'ana@example.com',
    role: 'COLLECTOR',
    roleId: 'role-1',
    roleCode: 'COLLECTOR',
    roleName: 'Cobrador',
    permissions: [],
    createdAt: '2026-07-01T00:00:00.000Z',
    isActive: true,
    mustChangePassword: false,
    mfaEnabled: true,
    bypassScheduleRestrictions: false,
    operationalType: 'GENERAL',
    ...overrides
  };
}

function branch(id: string, status: Branch['status']): Branch {
  return {
    id,
    code: id,
    name: id,
    isMain: false, currency: 'DOP',
    isPrimary: false,
    status,
    timezone: 'America/Santo_Domingo',
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z'
  };
}

function schedule(id: string, isActive: boolean): AccessSchedule {
  return {
    id,
    name: id,
    restrictionsEnabled: true,
    accessStartTime: '08:00',
    accessEndTime: '17:00',
    accessDays: [1, 2, 3, 4, 5],
    allowHolidays: false,
    isActive,
    isDefault: false,
    memberCount: 0,
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z'
  };
}

function session(
  id: string,
  status: AuthSession['status']
): AuthSession {
  return {
    id,
    issuedAt: '2026-07-01T00:00:00.000Z',
    expiresAt: '2026-07-02T00:00:00.000Z',
    lastSeenAt: '2026-07-01T12:00:00.000Z',
    status,
    isCurrent: false
  };
}

describe('perfil operativo y roles múltiples', () => {
  it('mapea los roles adicionales sin incluir el principal', () => {
    const mapped = createTeamMemberEditForm(member({
      roleId: 'role-1',
      roles: [
        { roleId: 'role-1', roleCode: 'CASHIER', roleName: 'Cajero', isPrimary: true },
        { roleId: 'role-2', roleCode: 'SERVICE', roleName: 'Servicio al cliente', isPrimary: false },
        { roleId: 'role-3', roleCode: 'COLLECTOR', roleName: 'Cobrador', isPrimary: false }
      ]
    }));

    expect(mapped.roleId).toBe('role-1');
    expect(mapped.additionalRoleIds).toEqual(['role-2', 'role-3']);
  });

  it('un usuario sin roles adicionales solo conserva el principal', () => {
    const mapped = createTeamMemberEditForm(member({
      roleId: 'role-1',
      roles: [
        { roleId: 'role-1', roleCode: 'COLLECTOR', roleName: 'Cobrador', isPrimary: true }
      ]
    }));

    expect(mapped.additionalRoleIds).toEqual([]);
  });

  it('el perfil operativo no se deduce de los roles asignados', () => {
    // Tiene el rol llamado "Cajero" y permisos de Caja, pero sin asignación
    // operativa sigue siendo General: el rol nunca sustituye la asignación.
    const withCashierRole = member({
      roleCode: 'CASHIER',
      roleName: 'Cajero',
      permissions: ['cash.view', 'cash.reports.view'],
      operationalType: 'GENERAL'
    });

    expect(withCashierRole.operationalType).toBe('GENERAL');
    expect(createTeamMemberEditForm(withCashierRole).roleId).toBe('role-1');
  });

  it('cambiar de rol no altera el tipo operativo del formulario', () => {
    const cashier = member({ operationalType: 'CASHIER', roleId: 'role-1' });
    const mapped = createTeamMemberEditForm(cashier);
    mapped.roleId = 'role-9';

    // El formulario de roles no lleva el tipo operativo: son secciones
    // separadas y el cambio de rol no puede arrastrarlo.
    expect('operationalType' in mapped).toBeFalse();
    expect(cashier.operationalType).toBe('CASHIER');
  });
});

describe('secuencias del cajero desde Seguridad → Usuarios', () => {
  const profile = {
    prefixIncome: 'ING',
    nextIncomeValue: 42,
    incomeStatus: 'ACTIVE',
    prefixEgress: 'EGR',
    nextEgressValue: 7,
    egressStatus: 'SUSPENDED'
  };

  it('construye dos editores independientes a partir del perfil', () => {
    const [income, egress] = sequenceEditorsFrom(profile);

    expect(income.kind).toBe('INCOME');
    expect(income.prefix).toBe('ING');
    expect(income.nextValue).toBe(42);
    expect(income.status).toBe('ACTIVE');
    expect(egress.kind).toBe('EGRESS');
    expect(egress.prefix).toBe('EGR');
    expect(egress.nextValue).toBe(7);
    expect(egress.status).toBe('SUSPENDED');
  });

  it('un cajero sin movimientos arranca en 1 con los prefijos por defecto', () => {
    const [income, egress] = sequenceEditorsFrom(null);

    expect(income.prefix).toBe('CJ');
    expect(income.nextValue).toBe(1);
    expect(egress.prefix).toBe('EG');
    expect(egress.nextValue).toBe(1);
    expect(income.status).toBe('ACTIVE');
  });

  it('detecta cambios sin volver a consultar el backend', () => {
    const [income] = sequenceEditorsFrom(profile);

    expect(sequenceEditorError(income, 'Motivo suficiente')).toBe('');
    income.prefix = 'ing';
    // El prefijo se normaliza a mayúsculas antes de compararse.
    expect(sequenceEditorError(income, 'Motivo suficiente')).toBe('');
  });

  it('el próximo número nunca puede retroceder', () => {
    const [income] = sequenceEditorsFrom(profile);
    income.nextValue = 41;

    expect(sequenceEditorError(income, 'Motivo suficiente'))
      .toContain('no puede bajar de 42');
  });

  it('rechaza prefijos inválidos y motivos cortos', () => {
    const [income] = sequenceEditorsFrom(profile);
    income.prefix = 'con espacio';
    expect(sequenceEditorError(income, 'Motivo suficiente'))
      .toContain('entre 1 y 12 letras');

    const [egress] = sequenceEditorsFrom(profile).slice(1);
    expect(sequenceEditorError(egress, 'no')).toContain('al menos 3 caracteres');
  });

  it('adelantar una secuencia no arrastra la otra', () => {
    const editors = sequenceEditorsFrom(profile);
    editors[0].nextValue = 100;

    expect(editors[1].nextValue).toBe(7);
    expect(editors[1].savedNextValue).toBe(7);
  });
});

describe('asignación de cajero por sucursal', () => {
  it('el formulario pide sucursal, nunca una caja', () => {
    const form = createTeamCashierAssignmentForm();

    // La caja es una entidad técnica que resuelve el backend: esta pantalla
    // no debe conocerla ni obligar a crear "Caja-1".
    expect('branchId' in form).toBeTrue();
    expect('cashRegisterId' in form).toBeFalse();
    expect(form.branchId).toBe('');
  });
});

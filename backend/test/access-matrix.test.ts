import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  accessMatrix,
  accessRestrictions,
  accessSummary,
  checkPermission,
  type AccessState
} from '../src/modules/users/access-matrix.rules.js';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file: string) =>
  readFileSync(path.join(backendRoot, file), 'utf8');

function state(overrides: Partial<AccessState> = {}): AccessState {
  return {
    isActive: true,
    operationalType: 'GENERAL',
    roles: [
      {
        roleId: 'role-cobrador',
        roleCode: 'COLLECTOR',
        roleName: 'Cobrador',
        isPrimary: true,
        permissions: ['clients.view', 'collections.view']
      }
    ],
    effectivePermissions: ['clients.view', 'collections.view'],
    primaryBranchId: 'branch-1',
    branches: [{ id: 'branch-1', name: 'Sucursal principal', isPrimary: true }],
    mfaEnabled: true,
    mfaEnrollmentPending: false,
    requiresPasswordChange: false,
    accessScheduleName: null,
    bypassScheduleRestrictions: false,
    scheduleAllowsNow: true,
    ...overrides
  };
}

test('un permiso concedido dice qué rol lo concede y dónde vale', () => {
  const check = checkPermission(state(), 'clients.view');

  assert.equal(check.allowed, true);
  assert.deepEqual(check.grantedBy, [
    { roleId: 'role-cobrador', roleName: 'Cobrador' }
  ]);
  assert.deepEqual(check.blockedBy, []);
  assert.deepEqual(check.branches, [
    { id: 'branch-1', name: 'Sucursal principal' }
  ]);
});

test('un permiso que ningún rol concede lo dice explícitamente', () => {
  const check = checkPermission(state(), 'loans.disburse');

  assert.equal(check.allowed, false);
  assert.deepEqual(check.grantedBy, []);
  assert.equal(check.blockedBy[0]?.code, 'PERMISSION_NOT_GRANTED');
  assert.deepEqual(
    check.branches, [],
    'Un permiso que no tiene no vale en ninguna sucursal.'
  );
});

test('varios roles que conceden el mismo permiso aparecen todos', () => {
  const check = checkPermission(
    state({
      roles: [
        {
          roleId: 'role-a', roleCode: 'CASHIER', roleName: 'Cajero',
          isPrimary: true, permissions: ['clients.view']
        },
        {
          roleId: 'role-b', roleCode: 'SUPPORT', roleName: 'Servicio al cliente',
          isPrimary: false, permissions: ['clients.view', 'clients.edit']
        }
      ],
      effectivePermissions: ['clients.view', 'clients.edit']
    }),
    'clients.view'
  );

  assert.deepEqual(
    check.grantedBy.map((role) => role.roleName),
    ['Cajero', 'Servicio al cliente']
  );
});

test('el comodín del propietario concede todo el catálogo', () => {
  const owner = state({
    roles: [
      {
        roleId: 'role-owner', roleCode: 'OWNER', roleName: 'Propietario',
        isPrimary: true, permissions: ['*']
      }
    ],
    effectivePermissions: ['*']
  });

  assert.equal(checkPermission(owner, 'loans.disburse').allowed, true);
  assert.equal(checkPermission(owner, 'clients.purge').allowed, true);
  assert.equal(
    accessSummary(owner).grantedPermissions,
    accessSummary(owner).totalPermissions
  );
});

test('una cuenta inactiva bloquea incluso lo que sus roles conceden', () => {
  const blocked = state({ isActive: false });
  const check = checkPermission(blocked, 'clients.view');

  assert.equal(check.allowed, false);
  assert.deepEqual(
    check.grantedBy, [{ roleId: 'role-cobrador', roleName: 'Cobrador' }],
    'El rol sigue concediéndolo: lo que falla es la cuenta.'
  );
  assert.ok(check.blockedBy.some((item) => item.code === 'ACCOUNT_INACTIVE'));
  assert.equal(accessSummary(blocked).effectiveAccess, 'BLOQUEADO');
});

test('sin sucursal asignada no se puede operar', () => {
  const restrictions = accessRestrictions(
    state({ branches: [], primaryBranchId: null })
  );

  assert.ok(restrictions.some((item) => item.code === 'NO_BRANCH'));
});

test('con sucursales pero sin principal se avisa por separado', () => {
  const restrictions = accessRestrictions(
    state({
      primaryBranchId: null,
      branches: [{ id: 'branch-1', name: 'Norte', isPrimary: false }]
    })
  );

  assert.ok(restrictions.some((item) => item.code === 'NO_PRIMARY_BRANCH'));
  assert.ok(
    !restrictions.some((item) => item.code === 'NO_BRANCH'),
    'Tener sucursal y no tener principal son problemas distintos.'
  );
});

test('el horario bloquea, y la excepción del usuario lo levanta', () => {
  const outside = state({
    scheduleAllowsNow: false,
    accessScheduleName: 'Horario de oficina'
  });
  assert.ok(
    accessRestrictions(outside).some(
      (item) => item.code === 'OUTSIDE_ACCESS_SCHEDULE'
    )
  );
  assert.match(
    accessRestrictions(outside).find(
      (item) => item.code === 'OUTSIDE_ACCESS_SCHEDULE'
    )!.message,
    /Horario de oficina/
  );

  const exempt = state({
    scheduleAllowsNow: false,
    bypassScheduleRestrictions: true
  });
  assert.equal(
    accessRestrictions(exempt).length, 0,
    'Quien está exento del horario no queda bloqueado por él.'
  );
});

test('MFA pendiente y cambio de contraseña bloquean por separado', () => {
  const codes = accessRestrictions(
    state({ mfaEnrollmentPending: true, requiresPasswordChange: true })
  ).map((item) => item.code);

  assert.ok(codes.includes('MFA_ENROLLMENT_PENDING'));
  assert.ok(codes.includes('PASSWORD_CHANGE_REQUIRED'));
});

test('la matriz cubre el catálogo completo agrupado', () => {
  const matrix = accessMatrix(state());

  assert.ok(matrix.length > 5, 'Se devuelven todos los grupos del catálogo.');
  const flat = matrix.flatMap((group) => group.permissions);
  assert.ok(flat.length > 50);
  assert.ok(
    flat.every((item) => typeof item.label === 'string' && item.label.length),
    'Cada permiso llega con su etiqueta legible.'
  );
  assert.equal(
    flat.filter((item) => item.allowed).length, 2,
    'Solo los dos permisos del rol quedan permitidos.'
  );
});

test('la consulta de acceso no ejecuta nada en nombre del usuario', () => {
  const service = source('src/modules/users/users.service.ts');
  const routes = source('src/modules/users/users.routes.ts');

  // La ruta es de lectura y exige permiso de consulta, no de gestión.
  assert.match(routes, /usersRouter\.get\(\s*'\/users\/:membershipId\/access-matrix'/);
  assert.match(routes, /allowAnyPermission\('team\.view', 'team\.manage', 'roles\.view'\)/);

  // No hay ningún camino que emita una sesión o un token desde aquí: la
  // pantalla explica el acceso, no lo suplanta.
  const handler = service.slice(
    service.indexOf('getTeamMemberAccessMatrix')
  );
  assert.doesNotMatch(handler, /signToken|createSession|impersonat/i);
  assert.doesNotMatch(handler, /password_hash|mfa_secret/);
});

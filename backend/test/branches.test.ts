import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Request } from 'express';
import {
  operationalBranchId
} from '../src/modules/branches/branch-access.service.js';
import {
  branchAssignmentsSchema,
  createBranchSchema
} from '../src/modules/branches/branches.schemas.js';
import type { AuthenticatedRequest } from '../src/shared/types.js';

function requestWithContext(
  branchId: string | null,
  branches: AuthenticatedRequest['branchContext']['branches']
): Request {
  return {
    branchContext: {
      mode: branchId ? 'BRANCH' : 'ALL',
      branchId,
      canViewAll: branchId === null,
      allowedBranchIds: branches.map((branch) => branch.id),
      branches
    }
  } as unknown as Request;
}

test('una operación usa la sucursal seleccionada', () => {
  const request = requestWithContext('branch-selected', [{
    id: 'branch-selected',
    code: 'NORTE',
    name: 'Norte',
    isMain: false,
    isPrimary: false
  }]);
  assert.equal(operationalBranchId(request), 'branch-selected');
});

test('la vista consolidada usa primero la sucursal principal del usuario', () => {
  const request = requestWithContext(null, [
    {
      id: 'tenant-main',
      code: 'PRINCIPAL',
      name: 'Principal',
      isMain: true,
      isPrimary: false
    },
    {
      id: 'user-primary',
      code: 'SUR',
      name: 'Sur',
      isMain: false,
      isPrimary: true
    }
  ]);
  assert.equal(operationalBranchId(request), 'user-primary');
});

test('la vista consolidada usa la principal del tenant como respaldo', () => {
  const request = requestWithContext(null, [{
    id: 'tenant-main',
    code: 'PRINCIPAL',
    name: 'Principal',
    isMain: true,
    isPrimary: false
  }]);
  assert.equal(operationalBranchId(request), 'tenant-main');
});

test('la asignación exige que la primaria esté incluida', () => {
  const result = branchAssignmentsSchema.safeParse({
    branchIds: ['5948a1c9-ded7-45a8-8183-273c6dd48e12'],
    primaryBranchId: '2feff49c-62ce-4e70-b579-ea8c00441c09',
    reason: 'Cambio operativo'
  });
  assert.equal(result.success, false);
});

test('normaliza el código de sucursal y valida coordenadas parejas', () => {
  const valid = createBranchSchema.parse({
    code: ' norte_01 ',
    name: 'Sucursal Norte',
    description: '',
    phone: '',
    email: '',
    address: '',
    province: '',
    municipality: '',
    sector: '',
    latitude: '',
    longitude: '',
    timezone: 'America/Santo_Domingo'
  });
  assert.equal(valid.code, 'NORTE_01');
  assert.equal(valid.latitude, null);
  assert.equal(valid.longitude, null);

  assert.equal(createBranchSchema.safeParse({
    ...valid,
    latitude: 18.48,
    longitude: null
  }).success, false);
});

test('la auditoría y las asignaciones programadas conservan sucursal', () => {
  const auditRepository = readFileSync(
    new URL('../src/modules/audit/audit.repository.ts', import.meta.url),
    'utf8'
  );
  const auditWriter = readFileSync(
    new URL('../src/shared/utils.ts', import.meta.url),
    'utf8'
  );
  const portfolioRepository = readFileSync(
    new URL(
      '../src/modules/portfolio-management/portfolio-management.repository.ts',
      import.meta.url
    ),
    'utf8'
  );

  assert.match(auditRepository, /branch_id = \$\$\{parameter\}::uuid/);
  assert.match(auditRepository, /entity_type NOT IN/);
  assert.match(auditWriter, /branch_id/);
  assert.match(portfolioRepository, /item\.assignmentType === 'BRANCH'/);
  assert.match(portfolioRepository, /INSERT INTO loan_branch_transfers/);
});

test('el alta de sucursal no exige coordenadas: el formulario no las captura', () => {
  // Reproduce exactamente el cuerpo que envía "Nueva sucursal": sin latitud ni
  // longitud, porque la ubicación se administra en geolocalización. Antes esto
  // devolvía 400 con "Invalid input" en ambos campos.
  const created = createBranchSchema.parse({
    code: 'STGO',
    name: 'Santiago',
    description: '',
    phone: '',
    email: '',
    address: '',
    province: '',
    municipality: '',
    sector: '',
    timezone: 'America/Santo_Domingo'
  });
  assert.equal(created.latitude, null);
  assert.equal(created.longitude, null);
  assert.equal(created.email, null);

  // Enviar una sola coordenada sigue siendo un error: van en pareja.
  assert.equal(createBranchSchema.safeParse({
    code: 'STGO',
    name: 'Santiago',
    description: '',
    phone: '',
    email: '',
    address: '',
    province: '',
    municipality: '',
    sector: '',
    latitude: 19.45,
    timezone: 'America/Santo_Domingo'
  }).success, false);
});

test('la moneda es de la sucursal: opcional al crear, nunca elegida por usuario', () => {
  // Omitirla es válido: PostgreSQL la hereda de la empresa.
  const inherited = createBranchSchema.parse({
    code: 'STGO', name: 'Santiago', description: '', phone: '', email: '',
    address: '', province: '', municipality: '', sector: '',
    timezone: 'America/Santo_Domingo'
  });
  assert.equal(inherited.currency, undefined);

  // Indicarla explícitamente la normaliza a mayúsculas.
  const explicit = createBranchSchema.parse({
    code: 'STGO', name: 'Santiago', description: '', phone: '', email: '',
    address: '', province: '', municipality: '', sector: '',
    currency: 'usd',
    timezone: 'America/Santo_Domingo'
  });
  assert.equal(explicit.currency, 'USD');

  // Un código inválido se rechaza.
  assert.equal(createBranchSchema.safeParse({
    code: 'STGO', name: 'Santiago', description: '', phone: '', email: '',
    address: '', province: '', municipality: '', sector: '',
    currency: 'PESOS',
    timezone: 'America/Santo_Domingo'
  }).success, false);
});

test('el traslado de sucursal mueve los perfiles operativos en la misma transacción', () => {
  const service = readFileSync(
    new URL('../src/modules/branches/branches.service.ts', import.meta.url),
    'utf8'
  );
  const cashier = readFileSync(
    new URL('../src/modules/cash/cash-cashiers.service.ts', import.meta.url),
    'utf8'
  );
  const officer = readFileSync(
    new URL('../src/modules/cash/cash-officers.service.ts', import.meta.url),
    'utf8'
  );
  const replaceAt = service.indexOf('replaceUserAssignments(client');
  const cashierAt = service.indexOf('relocateCashierToPrimaryBranch(client');
  const officerAt = service.indexOf('relocateOfficerToPrimaryBranch(client');
  assert.ok(replaceAt >= 0 && cashierAt > replaceAt && officerAt > replaceAt);
  assert.match(cashier, /assertNoPendingOperationalState[\s\S]*CASH_CASHIER_TRANSFERRED/);
  assert.match(officer, /assertNoPendingOperationalState[\s\S]*CASH_OFFICER_TRANSFERRED/);
  assert.match(service, /primaryBranchId: data\.primaryBranchId/);
});

test('Usuarios tiene un solo selector y un solo guardado para sucursal y funciones', () => {
  const template = readFileSync(
    new URL(
      '../../algocredito-frontend/src/app/features/security/pages/users.page.html',
      import.meta.url
    ),
    'utf8'
  );
  assert.equal((template.match(/name="primaryMemberBranch"/g) ?? []).length, 1);
  assert.equal((template.match(/Guardar sucursales/g) ?? []).length, 0);
  assert.equal((template.match(/name="cashierBranchId"/g) ?? []).length, 0);
  assert.equal((template.match(/name="officerBranchId"/g) ?? []).length, 0);
  assert.match(template, /Lugar de trabajo y funciones/);
});

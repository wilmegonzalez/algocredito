import assert from 'node:assert/strict';
import { test } from 'node:test';
import { operationalFunctions } from '../src/modules/business-officers/business-officers.rules.js';
import { assignCashierSchema, assignOfficerSchema } from '../src/modules/cash/cash.schemas.js';
import { operationalFunctionChangeSchema } from '../src/modules/users/users.schemas.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

test('la función operativa efectiva es única y General no se mezcla con RBAC', () => {
  assert.deepEqual(operationalFunctions({ operationalType: 'GENERAL', isBusinessOfficer: true }), ['GENERAL']);
  assert.deepEqual(operationalFunctions({ operationalType: 'CASHIER', isBusinessOfficer: true }), ['CASHIER']);
  assert.deepEqual(operationalFunctions({ operationalType: 'CASH_OFFICER', isBusinessOfficer: false }), ['CASH_OFFICER']);
  assert.deepEqual(operationalFunctions({ operationalType: 'BUSINESS_OFFICER', isBusinessOfficer: false }), ['BUSINESS_OFFICER']);
  assert.deepEqual(operationalFunctions({ operationalType: null, isBusinessOfficer: true }), ['BUSINESS_OFFICER']);
});

test('schema 132 contiene guarda de solapamiento e identidad permanente de cajero', () => {
  const sql = readFileSync(resolve(process.cwd(), '../algocredito-database/algocredito_upgrade_132_operational_function.sql'), 'utf8');
  assert.match(sql, /operational_function_assignment_guard_132/);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /ensure_cashier_identity_132/);
  assert.match(sql, /UNIQUE \(tenant_id, cashier_code\)/);
  assert.match(sql, /cashier_code ~ '\^CJ-\[0-9\]\{6\}\$'/);
  assert.match(sql, /BUSINESS_OFFICER/);
});

test('nombrar Cajero no exige caja física, pero exige sucursal, vigencia y motivo', () => {
  const base = {
    branchId: '11111111-1111-4111-8111-111111111111',
    cashierUserId: '22222222-2222-4222-8222-222222222222',
    effectiveFrom: '2026-09-20', reason: 'Nombramiento operativo de cajero'
  };
  assert.equal(assignCashierSchema.safeParse(base).success, true);
  assert.equal(assignCashierSchema.safeParse({ ...base, effectiveFrom: undefined }).success, false);
  assert.equal(assignCashierSchema.safeParse({ ...base, branchId: undefined }).success, false);
  assert.equal(assignCashierSchema.safeParse({ ...base, dualProfileException: true }).success, false);
  assert.equal(operationalFunctionChangeSchema.safeParse({
    functionCode: 'CASHIER', branchId: base.branchId, effectiveFrom: base.effectiveFrom, reason: base.reason
  }).success, true);
  assert.equal(operationalFunctionChangeSchema.safeParse({
    functionCode: 'CASH_OFFICER', effectiveFrom: base.effectiveFrom, reason: base.reason
  }).success, false);
});

test('ningún permiso ni contrato HTTP ofrece excepción de Cajero y Oficial de caja', () => {
  assert.equal(assignOfficerSchema.safeParse({
    branchId: '11111111-1111-4111-8111-111111111111',
    officerUserId: '22222222-2222-4222-8222-222222222222',
    reason: 'Nombramiento de Oficial de caja',
    dualProfileException: true
  }).success, false);
  const cashierService = readFileSync(
    resolve(process.cwd(), 'src/modules/cash/cash-cashiers.service.ts'), 'utf8'
  );
  const officerService = readFileSync(
    resolve(process.cwd(), 'src/modules/cash/cash-officers.service.ts'), 'utf8'
  );
  assert.doesNotMatch(cashierService, /data\.dualProfileException/);
  assert.doesNotMatch(officerService, /data\.dualProfileException/);
});

test('cambio canónico de Oficial de negocios mantiene cartera en la misma transacción', () => {
  const usersService = readFileSync(
    resolve(process.cwd(), 'src/modules/users/users.service.ts'), 'utf8'
  );
  const officersService = readFileSync(
    resolve(process.cwd(), 'src/modules/business-officers/business-officers.service.ts'), 'utf8'
  );
  assert.match(usersService, /synchronizeForOperationalFunctionChange/);
  assert.match(usersService, /await operationalFunctions\.transition/);
  assert.match(officersService, /BUSINESS_OFFICER_WITHOUT_BRANCH/);
  assert.match(officersService, /BUSINESS_OFFICER_HAS_ACTIVE_PORTFOLIO/);
  assert.match(officersService, /await operationalFunctions\.transition/);
  assert.doesNotMatch(
    officersService.slice(
      officersService.indexOf('export async function assignOfficer'),
      officersService.indexOf('export async function withdrawOfficer')
    ),
    /await operationalFunctions\.assign/
  );
});

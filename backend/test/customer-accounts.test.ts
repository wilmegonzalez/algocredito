import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import express from 'express';
import { accountsRouter } from '../src/modules/accounts/accounts.routes.js';
import { commercialAccess } from '../src/modules/accounts/account-gates.js';
import {
  NO_MONETARY_OPERATIONS, PRODUCT_TYPE_NUMBERING, complianceProfileSchema, diligenceSatisfies,
  productCreateSchema, productVersionSchema, requestFingerprint, terminologySchema
} from '../src/modules/accounts/accounts.rules.js';
import { DEFAULT_TENANT_ROLES, OWNER_ONLY_GRANT_PERMISSIONS, PERMISSION_KEYS } from '../src/core/security/permissions.js';
import { modules } from '../src/modules/numbering/numbering.rules.js';
import type { EffectiveEntitlements } from '../src/shared/entitlements.contract.js';

/** Cuentas de Clientes, fase 1 (160): contrato, llaves y ausencia de dinero. */

const ACCOUNT_PERMISSIONS = ['accounts.view', 'accounts.open', 'accounts.approve', 'accounts.manage',
  'accounts.products.manage', 'clients.compliance.view', 'clients.compliance.edit', 'clients.compliance.review'];

test('cuentas: permisos nuevos existen y ningún rol del sistema los recibe por defecto', () => {
  for (const permission of ACCOUNT_PERMISSIONS) {
    assert.ok((PERMISSION_KEYS as readonly string[]).includes(permission), permission);
    assert.ok((OWNER_ONLY_GRANT_PERMISSIONS as readonly string[]).includes(permission), permission);
  }
  for (const role of DEFAULT_TENANT_ROLES) {
    if (role.isOwner) continue;
    for (const permission of ACCOUNT_PERMISSIONS) {
      assert.equal((role.permissions as readonly string[]).includes(permission), false, `${role.code} ${permission}`);
    }
  }
});

test('cuentas: llave comercial sin contrato del proveedor falla cerrada', () => {
  const of = (source: EffectiveEntitlements['source']) => commercialAccess({ source } as EffectiveEntitlements);
  assert.deepEqual(of('ON_PREMISES'), { available: true, reason: null });
  assert.deepEqual(of('DEVELOPMENT_SIMULATION'), { available: true, reason: null });
  for (const source of ['ALGOBACK_SUBSCRIPTION', 'REGISTRATION_TRIAL', 'LOCAL_LEGACY', 'LEGACY_BACKEND_PROJECTION'] as const) {
    assert.deepEqual(of(source), { available: false, reason: 'PROVIDER_CONTRACT_PENDING' }, source);
  }
  assert.deepEqual(of('UNAVAILABLE'), { available: false, reason: 'ENTITLEMENT_UNAVAILABLE' });
});

test('cuentas: cada familia tiene su numeración independiente sin tocar CJ/EG/PRE/REC', () => {
  assert.deepEqual(PRODUCT_TYPE_NUMBERING, { SAVINGS_DEMAND: 'ACCOUNT_SAVINGS', CUSTOMER_BALANCE: 'ACCOUNT_BALANCE',
    CURRENT_ACCOUNT: 'ACCOUNT_CURRENT', TERM_DEPOSIT: 'ACCOUNT_TERM', INTERNAL_ACCOUNT: 'ACCOUNT_INTERNAL' });
  const templates = Object.fromEntries(Object.entries(modules).map(([key, spec]) => [key, spec.template]));
  assert.equal(templates.ACCOUNT_SAVINGS, 'AHO-{YYYY}-{SEQ:6}');
  assert.equal(templates.ACCOUNT_BALANCE, 'SAF-{YYYY}-{SEQ:6}');
  assert.equal(templates.ACCOUNT_CURRENT, 'CTE-{SEQ:8}');
  assert.equal(templates.ACCOUNT_TERM, 'DPF-{YYYY}-{SEQ:6}');
  assert.equal(templates.ACCOUNT_INTERNAL, 'INT-{SEQ:6}');
  assert.equal(templates.LOANS, 'PRE-{YYYY}-{SEQ:6}');
  assert.equal(templates.RECEIPTS, 'REC-{YYYY}-{SEQ:6}');
  for (const key of Object.keys(modules)) assert.ok(key.length <= 16, `${key} cabe en varchar(16)`);
  for (const key of Object.values(PRODUCT_TYPE_NUMBERING)) {
    assert.equal(modules[key].table, 'customer_accounts');
    assert.equal(modules[key].column, 'account_number');
  }
});

test('cuentas: productos restringen el tipo y no admiten parámetros monetarios activos', () => {
  const base = { name: 'Ahorro', changeReason: 'Configuración inicial' };
  assert.equal(productVersionSchema.parse(base).requiresOpeningApproval, true);
  assert.equal(productVersionSchema.parse(base).currency, 'DOP');
  assert.throws(() => productVersionSchema.parse({ ...base, currency: 'USD' }));
  assert.throws(() => productVersionSchema.parse({ ...base, interestRate: '5' }), /Unrecognized/);
  assert.throws(() => productVersionSchema.parse({ ...base, overdraftLimit: '100' }), /Unrecognized/);
  assert.throws(() => productVersionSchema.parse({ ...base, requiresAffiliation: true }), /afiliación/);
  assert.throws(() => productVersionSchema.parse({ ...base, affiliationType: 'MEMBER' }), /afiliación/);
  assert.throws(() => productCreateSchema.parse({ code: 'AHO', productType: 'LOAN', version: base }));
  assert.equal(productCreateSchema.parse({ code: 'aho-01', productType: 'SAVINGS_DEMAND', version: base }).code, 'AHO-01');
});

test('cuentas: cumplimiento exige diligencia reforzada para PEP o riesgo alto', () => {
  const profile = { nationality: 'do', residenceCountry: 'DO', pepStatus: 'NOT_PEP', economicActivity: 'Comercio',
    sourceOfFunds: 'SALARY', expectedMonthlyBand: 'UP_TO_25K', riskRating: 'LOW', dueDiligenceLevel: 'SIMPLIFIED',
    nextReviewOn: '2030-01-01' };
  assert.equal(complianceProfileSchema.parse(profile).nationality, 'DO');
  assert.throws(() => complianceProfileSchema.parse({ ...profile, pepStatus: 'PEP' }), /reforzada/);
  assert.throws(() => complianceProfileSchema.parse({ ...profile, riskRating: 'HIGH', dueDiligenceLevel: 'STANDARD' }), /reforzada/);
  assert.throws(() => complianceProfileSchema.parse({ ...profile, sourceOfFunds: 'OTHER' }), /origen/);
  assert.ok(complianceProfileSchema.parse({ ...profile, pepStatus: 'PEP_RELATED', dueDiligenceLevel: 'ENHANCED' }));
  assert.equal(diligenceSatisfies('ENHANCED', 'STANDARD'), true);
  assert.equal(diligenceSatisfies('SIMPLIFIED', 'STANDARD'), false);
  assert.equal(diligenceSatisfies('SIMPLIFIED', null), true);
});

test('cuentas: huella idempotente estable y nomenclatura sin marcado', () => {
  const input = { productId: randomUUID(), clientId: randomUUID(), reason: null, actorId: randomUUID() };
  assert.equal(requestFingerprint(input), requestFingerprint({ ...input }));
  assert.notEqual(requestFingerprint(input), requestFingerprint({ ...input, actorId: randomUUID() }));
  assert.notEqual(requestFingerprint(input), requestFingerprint({ ...input, reason: 'otra' }));
  assert.ok(terminologySchema.parse({ labels: { 'client.singular': 'Socio' } }));
  assert.throws(() => terminologySchema.parse({ labels: { 'client.singular': '<i>x</i>' } }), /marcado/);
  assert.throws(() => terminologySchema.parse({ labels: { 'loan.singular': 'Crédito' } }));
});

test('cuentas: no existe ninguna operación monetaria en rutas, servicio ni migración', () => {
  assert.deepEqual(NO_MONETARY_OPERATIONS, { ledgerBalance: '0.00', availableBalance: '0.00',
    balanceSource: 'NO_MOVEMENTS', monetaryOperations: 'NOT_IMPLEMENTED' });
  const routeSource = readFileSync(new URL('../src/modules/accounts/accounts.routes.ts', import.meta.url), 'utf8');
  const routes = [...routeSource.matchAll(/accountsRouter\.(?:get|post|put|patch|delete)\('([^']+)'/g)].map(match => match[1]!);
  assert.equal(routes.length, 25);
  for (const path of routes) {
    assert.doesNotMatch(path, /deposit|withdraw|transfer|payment|credit|debit|movement|transaction|balance|interest/i, path);
  }
  const directory = new URL('../src/modules/accounts/', import.meta.url);
  const source = readdirSync(directory).filter(name => name.endsWith('.ts'))
    .map(name => readFileSync(new URL(name, directory), 'utf8')).join('\n')
    + readFileSync(new URL('../src/modules/customers/client-compliance.service.ts', import.meta.url), 'utf8');
  // Ningún INSERT/UPDATE toca pagos, caja, préstamos ni contabilidad.
  const writes = [...source.matchAll(/(?:INSERT\s+INTO|UPDATE)\s+(?!SET\b|OF\b)([a-z_]+)/gi)].map(match => match[1]!.toLowerCase());
  const allowed = new Set(['account_products', 'account_product_versions', 'customer_accounts', 'customer_account_parties',
    'customer_account_status_events', 'tenant_terminology', 'party_affiliations', 'client_compliance_profiles',
    'client_compliance_reviews']);
  for (const table of writes) assert.ok(allowed.has(table), `escritura fuera del módulo: ${table}`);
  const migration = readFileSync(new URL('../../database/algocredito_upgrade_160_customer_accounts_foundation.sql', import.meta.url), 'utf8');
  assert.doesNotMatch(migration, /\b(INSERT\s+INTO|UPDATE)\s+(payments|payment_allocations|loans|loan_installments|cash_[a-z_]+|accounting_[a-z_]+)\b/i);
  assert.doesNotMatch(migration, /ALTER\s+TABLE\s+(payments|loans|cash_[a-z_]+|accounting_[a-z_]+)\b/i);
});

test('cuentas HTTP: sin permisos cada ruta responde 403 PERMISSION_DENIED', async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, { auth: { tenantId: randomUUID(), userId: randomUUID(), roleCode: 'CUSTOM', permissions: [] } });
    next();
  });
  app.use('/api', accountsRouter);
  const id = randomUUID();
  const routes: Array<[string, string]> = [
    ['GET', '/accounts/availability'], ['GET', '/accounts/terminology'], ['PUT', '/accounts/terminology'],
    ['GET', '/accounts/products'], ['GET', `/accounts/products/${id}`], ['POST', '/accounts/products'],
    ['POST', `/accounts/products/${id}/versions`], ['POST', `/accounts/products/${id}/status`],
    ['GET', '/accounts'], ['POST', '/accounts'], ['GET', `/accounts/${id}`],
    ...['approve', 'reject', 'suspend', 'reactivate', 'restriction', 'close'].map(action => ['POST', `/accounts/${id}/${action}`] as [string, string]),
    ['GET', `/clients/${id}/accounts`], ['GET', `/clients/${id}/affiliations`], ['POST', `/clients/${id}/affiliations`],
    ['POST', `/clients/${id}/affiliations/${id}/end`], ['GET', `/clients/${id}/compliance-profile`],
    ['POST', `/clients/${id}/compliance-profile`], ['POST', `/clients/${id}/compliance-profile/${id}/review`]
  ];
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    for (const [method, route] of routes) {
      const res = await fetch(`http://127.0.0.1:${address.port}/api${route}`, {
        method, headers: { 'Content-Type': 'application/json' }, ...(method === 'GET' ? {} : { body: '{}' })
      });
      assert.equal(res.status, 403, `${method} ${route}`);
      assert.equal((await res.json() as { code: string }).code, 'PERMISSION_DENIED');
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

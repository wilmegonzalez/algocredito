import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import type { Request, RequestHandler, Response } from 'express';
import { runWithClientActor } from '../src/core/security/client-access.js';
import type { AuthenticatedRequest } from '../src/shared/types.js';
import { purgeAsOwner } from './helpers/owner-cleanup.js';

/**
 * K4-A: fundamentos del financiamiento a personas jurídicas. Elegibilidad de productos, análisis financiero
 * con indicadores exactos, límites estructurados de poderes, modelo de firmas bloqueado y validaciones
 * previas. El préstamo a empresas sigue bloqueado en la base. Datos sintéticos.
 *
 * Reutiliza la preparación de la prueba de K3:
 *
 * Identidad entre sucursales sin revelar datos ajenos; participación sin identificar que bloquea la
 * determinación; perfil de debida diligencia de la empresa sin la licencia de cuentas; screening C3 de la
 * empresa y de sus contrapartes anclado al expediente; PEP de una persona relacionada que exige diligencia
 * reforzada en la matriz KYB; cambio de estructura que marca la determinación; permisos y aislamiento.
 * Nada habilita operaciones financieras. Datos sintéticos.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const RNC_A = '101000104';
const RNC_B = '101000112';

test('PostgreSQL: fundamentos del financiamiento empresarial (K4-A)', { skip: !enabled }, async (t) => {
  const { pool } = await import('../src/core/database/database.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
  const customers = await import('../src/modules/customers/customers.service.js');
  const company = await import('../src/modules/customers/client-company.service.js');
  const s = await import('../src/modules/customers/client-company-structure.service.js');
  const kyb = await import('../src/modules/compliance/kyb.service.js');
  const screening = await import('../src/modules/compliance/screening.service.js');
  const risk = await import('../src/modules/compliance/compliance-risk.service.js');
  const policies = await import('../src/modules/compliance/compliance-policies.service.js');
  const { submitDeclaration } = await import('../src/modules/identity/identity.service.js');
  const lending = await import('../src/modules/business-lending/business-lending.service.js');

  const tenantId = randomUUID();
  const otherTenant = randomUUID();
  const owner = randomUUID();
  const officer = randomUUID();
  const viewer = randomUUID();
  const users = [owner, officer, viewer];
  let mainBranch = '';
  let northBranch = '';
  const officerPermissions = ['clients.view', 'clients.scope.legacy', 'clients.create', 'clients.edit', 'clients.company.manage', 'clients.company.review',
    'clients.related.view', 'clients.compliance.view', 'clients.compliance.edit', 'clients.compliance.review', 'clients.documents.view',
    'compliance.view', 'compliance.screening.view', 'compliance.screening.run', 'compliance.screening.review',
    'compliance.pep.manage', 'compliance.policies.approve', 'loan-products.view', 'loan-products.manage', 'loans.view', 'loans.edit'];
  const setup = await pool.connect();
  try {
    for (const [id, slug] of [[tenantId, 'k4a'], [otherTenant, 'k4a-otra']]) {
      await setup.query(`INSERT INTO organizations (id, name, slug, currency, timezone) VALUES ($1, $2, $3, 'DOP', 'America/Santo_Domingo')`,
        [id, `Prueba ${slug}`, `${slug}-${id.slice(0, 8)}`]);
    }
    for (const [id, name] of [[owner, 'Dueña K4A'], [officer, 'Oficial K4A'], [viewer, 'Consulta K4A']]) {
      await setup.query(`INSERT INTO users (id, name, username, email, password_hash) VALUES ($1, $2, $3, $4, 'x')`,
        [id, name, `k4a-${id.slice(0, 8)}`, `k4a-${id.slice(0, 8)}@example.test`]);
    }
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
    const roles = { owner: randomUUID(), officer: randomUUID(), viewer: randomUUID() };
    await setup.query(`INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES ($1, $2, 'OWNER', 'Propietaria', ARRAY['*'], true, true)`, [roles.owner, tenantId]);
    await setup.query(`INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES ($1, $2, 'K4A_OFFICER', 'Oficial', $3, false, false)`, [roles.officer, tenantId, officerPermissions]);
    await setup.query(`INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES ($1, $2, 'K4A_VIEWER', 'Consulta', ARRAY['clients.view'], false, false)`, [roles.viewer, tenantId]);
    await setup.query(`INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1, $2, 'OWNER', $3)`, [tenantId, owner, roles.owner]);
    await setup.query(`INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1, $2, 'ADMIN', $3)`, [tenantId, officer, roles.officer]);
    await setup.query(`INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1, $2, 'ADMIN', $3)`, [tenantId, viewer, roles.viewer]);
    await setup.query(`INSERT INTO subscriptions (tenant_id, plan_id, status, billing_authority) SELECT $1, id, 'ACTIVE', 'LOCAL_LEGACY' FROM plans WHERE code = 'ADVANCED'`, [tenantId]);
    mainBranch = (await setup.query(`SELECT id FROM branches WHERE tenant_id = $1 AND is_main`, [tenantId])).rows[0].id;
    northBranch = (await setup.query(`INSERT INTO branches (tenant_id, code, name, status, is_main, timezone, created_by, currency)
      VALUES ($1,'NORTE','Norte','ACTIVE',false,'America/Santo_Domingo',$2,'DOP') RETURNING id`, [tenantId, owner])).rows[0].id;
  } finally {
    setup.release();
  }
  t.after(() => purgeAsOwner(pool, [tenantId, otherTenant], users));

  const ownerAuth = { tenantId, userId: owner, role: 'OWNER', roleCode: 'OWNER', isTenantOwner: true, permissions: ['*'] };
  const officerAuth = { tenantId, userId: officer, role: 'ADMIN', roleCode: 'K4A_OFFICER', permissions: officerPermissions };
  type Auth = Omit<typeof ownerAuth, 'isTenantOwner'> & { isTenantOwner?: boolean };
  const request = (auth: Auth, body: unknown = {}, params: Record<string, string> = {},
    query: Record<string, string> = {}, headers: Record<string, string> = {}) => ({
    auth, body, params, query, headers,
    branchContext: { mode: 'BRANCH', branchId: mainBranch, allowedBranchIds: [mainBranch], branches: [{ id: mainBranch, isMain: true, isPrimary: true }] },
    get: (name: string) => headers[name.toLowerCase()]
  }) as unknown as Request;
  const call = (handler: RequestHandler, req: Request) => new Promise<{ status: number; body: any }>((resolve, reject) => {
    let status = 200;
    const res = {
      status(code: number) { status = code; return res; },
      json(body: unknown) { resolve({ status, body }); return res; },
      set() { return res; },
      send(body: unknown) { resolve({ status, body }); return res; }
    } as unknown as Response;
    const { auth, branchContext } = req as AuthenticatedRequest;
    void runWithClientActor(auth, () => runWithBranchContext(branchContext!, () => handler(req, res,
      (error?: unknown) => (error ? reject(error) : resolve({ status, body: null })))));
  });
  const rejects = async (work: Promise<unknown>, code: string) => {
    let caught: any;
    try { await work; } catch (error) { caught = error; }
    assert.ok(caught, `se esperaba ${code}`);
    const text = `${caught.code ?? ''} ${caught.message ?? ''}`;
    assert.ok(caught.code === code || text.includes(code), `se esperaba ${code}, llegó ${text}`);
  };
  const asTenant = async <T>(tenant: string, work: (db: pg.PoolClient) => Promise<T>) => {
    const db = await pool.connect();
    try {
      await db.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenant]);
      return await work(db);
    } finally {
      db.release();
    }
  };
  // Usuario que solo ve la sucursal principal.
  const mainOnly = { mode: 'BRANCH' as const, branchId: mainBranch, canViewAll: false, allowedBranchIds: [mainBranch],
    branches: [{ id: mainBranch, code: 'MAIN', name: 'Principal', isMain: true, isPrimary: true }] };
  const inMain = <T>(work: () => Promise<T>) => runWithBranchContext(mainOnly as never, work);

  const createCompany = async (rnc: string, name: string) => (await call(customers.postClients, request(ownerAuth, {
    partyType: 'COMPANY', documentNumber: rnc, legalName: name, phone: '8095550111',
    email: `k4a-${randomUUID().slice(0, 6)}@example.test`, address: 'Av. Sintética 1'
  }))).body.id as string;
  const companyId = await createCompany(RNC_A, 'Constructora Sintética, S.A.');
  const holdingId = await createCompany(RNC_B, 'Servicios Sintéticos, S.R.L.');
  // Persona cliente atendida en otra sucursal: quien solo ve la principal no la encuentra.
  const northClientId = randomUUID();
  await asTenant(tenantId, async (db) => {
    const policy = (await db.query(`SELECT policy_version_id FROM clients WHERE tenant_id=$1 AND id=$2`, [tenantId, companyId])).rows[0].policy_version_id;
    await db.query(`INSERT INTO clients (id, tenant_id, first_name, last_name, document_type, document_number,
        phone, created_by, approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
      VALUES ($1,$2,'Nora','Norte','CEDULA','40212345680','8095550122',$3,'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
    [northClientId, tenantId, owner, policy, northBranch]);
  });
  const pdf = Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% K4A ${randomUUID()}\n%%EOF`);
  const documentId = (await call(company.postCompanyDocument, request(officerAuth, pdf, { id: companyId }, {}, {
    'x-document-title': 'Acta de asamblea sintética', 'x-document-category': 'MINUTES',
    'x-original-file-name': 'acta.pdf', 'content-type': 'application/pdf', 'idempotency-key': randomUUID()
  }))).body.id as string;
  const relate = (auth: Auth, body: Record<string, unknown>, id = companyId) =>
    call(s.postCompanyRelationship, request(auth, { idempotencyKey: randomUUID(), ...body }, { id }));
  const newPerson = (name: string, cedula: string) => ({ kind: 'PERSON', person: {
    fullName: name, documentType: 'CEDULA', documentNumber: cedula, documentCountry: 'DO', nationality: 'DO' } });

  const productId = randomUUID();
  await asTenant(tenantId, (db) => db.query(`INSERT INTO loan_products (id,tenant_id,name,minimum_amount,maximum_amount,annual_interest_rate,
      calculation_method,minimum_installments,maximum_installments,allowed_frequencies,created_by,updated_by)
    VALUES ($1,$2,'Capital de trabajo',10000,5000000,24,'FLAT_INTEREST',1,60,ARRAY['MONTHLY']::text[],$3,$3)`, [productId, tenantId, owner]));
  const ids: Record<string, any> = {};

  await t.test('productos: solo personas por omisión; admitir empresas no levanta el bloqueo de 201', async () => {
    const initial = await lending.getProductEligibility(request(officerAuth, {}, { id: productId }));
    assert.deepEqual(initial.current.partyTypes, ['PERSON']);
    assert.equal(initial.current.revision, 0);
    await rejects(lending.postProductEligibility(request(officerAuth, { partyTypes: ['PERSON'], expectedRevision: 0,
      reason: 'Sin cambio de tipos de cliente.' }, { id: productId })), 'PRODUCT_ELIGIBILITY_UNCHANGED');
    const changed = await lending.postProductEligibility(request(officerAuth, { partyTypes: ['COMPANY', 'PERSON'], expectedRevision: 0,
      reason: 'Preparar capital de trabajo para empresas.' }, { id: productId }));
    assert.deepEqual(changed.partyTypes, ['COMPANY', 'PERSON']);
    await rejects(lending.postProductEligibility(request(officerAuth, { partyTypes: ['PERSON'], expectedRevision: 0,
      reason: 'Versión anterior desactualizada.' }, { id: productId })), 'PRODUCT_ELIGIBILITY_STALE');
    await rejects(asTenant(tenantId, (db) => db.query(`UPDATE loan_product_party_eligibility SET party_types = ARRAY['PERSON'] WHERE product_id = $1`,
      [productId])), 'BUSINESS_LENDING_RECORD_IMMUTABLE');
    await rejects(asTenant(tenantId, (db) => db.query(`INSERT INTO loan_product_party_eligibility (tenant_id, product_id, revision, party_types, reason, changed_by)
      VALUES ($1,$2,0,ARRAY['PERSON','PERSON'],'Tipos repetidos en la lista.',$3)`, [tenantId, productId, owner])), 'loan_product_party_eligibility_types_check');
    // El producto ni sus instantáneas cambian, y la base sigue rechazando el préstamo a la empresa.
    assert.equal((await asTenant(tenantId, (db) => db.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'loan_products'
      AND column_name LIKE '%party%'`))).rowCount, 0);
    // Desde K4-B (209) el bloqueo de 201 en loans se sustituye por la habilitación por política, apagada por omisión.
    await rejects(asTenant(tenantId, (db) => db.query('INSERT INTO loans (tenant_id, client_id, product_id) VALUES ($1, $2, $3)', [tenantId, companyId, productId])),
      'BUSINESS_LENDING_NOT_ENABLED');
  });

  const period = (extra: Record<string, unknown> = {}) => ({ label: 'Ejercicio 2025', endDate: '2025-12-31', months: 12, audited: true,
    revenue: '1200000.00', costOfSales: '700000.00', operatingExpenses: '200000.00', depreciation: '50000.00', interestExpense: '30000.00',
    taxes: '20000.00', currentAssets: '400000.00', currentLiabilities: '250000.00', totalAssets: '1500000.00', totalLiabilities: '900000.00',
    equity: '600000.00', ...extra });

  await t.test('análisis financiero: indicadores exactos, versiones, idempotencia y solo de empresas', async () => {
    const body = { expectedVersion: 0, idempotencyKey: randomUUID(), currency: 'DOP', periods: [period()],
      debts: [{ creditor: 'Banco Sintético', balance: '500000.00', monthlyPayment: '15000.00' }],
      proposal: { amount: '300000.00', termMonths: 24, estimatedMonthlyPayment: '15000.00' }, documentIds: [documentId], reason: 'Estados auditados sintéticos.' };
    await rejects(lending.prepareAnalysis(request(officerAuth, body, { id: northClientId })), 'CLIENT_NOT_COMPANY');
    const runs = await Promise.all([1, 2].map(() => lending.prepareAnalysis(request(officerAuth, body, { id: companyId }))));
    assert.equal(runs[0].id, runs[1].id);
    assert.equal(runs.filter((r) => r.replayed).length, 1);
    const view = await lending.listAnalyses(request(officerAuth, {}, { id: companyId }));
    const v1 = view.versions[0] as any;
    assert.equal(v1.version, 1);
    assert.equal(v1.indicators.dscr, '1.9444');
    assert.equal(v1.indicators.dscrWithProposal, '0.9722');
    assert.match(v1.contentSha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(v1.policyComparison, { dscr: 'NOT_DEFINED', debtToEquity: 'NOT_DEFINED', currentRatio: 'NOT_DEFINED' });
    await rejects(lending.prepareAnalysis(request(officerAuth, { ...body, reason: 'Otro contenido con la misma clave.' }, { id: companyId })), 'IDEMPOTENCY_CONFLICT');
    await rejects(lending.prepareAnalysis(request(officerAuth, { ...body, idempotencyKey: randomUUID() }, { id: companyId })), 'BUSINESS_ANALYSIS_STALE');
    const v2 = await lending.prepareAnalysis(request(officerAuth, { ...body, expectedVersion: 1, idempotencyKey: randomUUID(),
      periods: [period(), period({ label: 'Semestre 2026', endDate: '2026-06-30', months: 6 })] }, { id: companyId }));
    assert.equal(v2.version, 2);
    const foreignDoc = randomUUID();
    await rejects(lending.prepareAnalysis(request(officerAuth, { ...body, expectedVersion: 2, idempotencyKey: randomUUID(), documentIds: [foreignDoc] },
      { id: companyId })), 'CLIENT_COMPANY_EVIDENCE_NOT_IN_FILE');
    await rejects(asTenant(tenantId, (db) => db.query('DELETE FROM client_business_financial_analyses WHERE client_id = $1', [companyId])),
      'BUSINESS_LENDING_RECORD_IMMUTABLE');
    await rejects(asTenant(tenantId, (db) => db.query('UPDATE client_business_financial_analyses SET reason = $2 WHERE client_id = $1',
      [companyId, 'Cambio retroactivo del motivo.'])), 'BUSINESS_LENDING_RECORD_IMMUTABLE');
  });

  await t.test('límites estructurados: los aprueba otra persona y la versión nueva sustituye a la anterior', async () => {
    const rep = await relate(officerAuth, { type: 'LEGAL_REPRESENTATIVE', counterpart: newPerson('Lucía Representante', '00116789012') });
    const power = await call(s.postRepresentationPower, request(officerAuth, { relationshipId: rep.body.id, acts: ['LOAN_REQUEST', 'CONTRACT_SIGN'],
      limits: 'Hasta lo que autorice la asamblea', signatureMode: 'INDIVIDUAL', requiredSignatures: 1, validFrom: '2026-01-01',
      validUntil: '2099-12-31', documentId, idempotencyKey: randomUUID() }, { id: companyId }));
    ids.power = power.body.id;
    await call(s.postRepresentationPowerReview, request(ownerAuth, { action: 'APPROVE' }, { id: companyId, powerId: ids.power }));
    await rejects(lending.preparePowerLimit(request(officerAuth, { acts: ['ACCOUNT_OPEN'], currency: 'DOP', maxAmount: '1000000', idempotencyKey: randomUUID() },
      { id: companyId, powerId: ids.power })), 'BUSINESS_POWER_LIMIT_POWER_INVALID');
    await rejects(lending.preparePowerLimit(request(officerAuth, { acts: ['LOAN_REQUEST'], currency: 'DOP', idempotencyKey: randomUUID() },
      { id: companyId, powerId: ids.power })), 'monto máximo');
    const first = await lending.preparePowerLimit(request(officerAuth, { acts: ['LOAN_REQUEST', 'CONTRACT_SIGN'], currency: 'DOP',
      maxAmount: '1000000.00', maxTermMonths: 36, idempotencyKey: randomUUID() }, { id: companyId, powerId: ids.power }));
    await rejects(lending.preparePowerLimit(request(officerAuth, { acts: ['LOAN_REQUEST'], currency: 'DOP', maxAmount: '5', idempotencyKey: randomUUID() },
      { id: companyId, powerId: ids.power })), 'BUSINESS_POWER_LIMIT_PENDING');
    await rejects(lending.reviewPowerLimit(request(officerAuth, { action: 'APPROVE' }, { id: companyId, limitId: first.id })), 'BUSINESS_POWER_LIMIT_SELF_REVIEW');
    await rejects(asTenant(tenantId, (db) => db.query(`UPDATE client_representation_power_limits SET status = 'APPROVED', reviewed_by = prepared_by,
      reviewed_at = now() WHERE id = $1`, [first.id])), 'client_representation_power_limits_review_check');
    await lending.reviewPowerLimit(request(ownerAuth, { action: 'APPROVE' }, { id: companyId, limitId: first.id }));
    const second = await lending.preparePowerLimit(request(officerAuth, { acts: ['LOAN_REQUEST', 'CONTRACT_SIGN'], currency: 'DOP',
      maxAmount: '2000000.00', maxTermMonths: 48, idempotencyKey: randomUUID() }, { id: companyId, powerId: ids.power }));
    await lending.reviewPowerLimit(request(ownerAuth, { action: 'APPROVE' }, { id: companyId, limitId: second.id }));
    const limits = await lending.listPowerLimits(request(officerAuth, {}, { id: companyId }));
    assert.deepEqual(limits.items.map((l: any) => [l.version, l.status]), [[2, 'APPROVED'], [1, 'REVOKED']]);
    await rejects(asTenant(tenantId, (db) => db.query(`UPDATE client_representation_power_limits SET max_amount = 1 WHERE id = $1`, [second.id])),
      'BUSINESS_POWER_LIMIT_IMMUTABLE');
  });

  await t.test('firmas: ligadas a la versión de un contrato vigente; sin contrato se rechazan', async () => {
    await rejects(asTenant(tenantId, (db) => db.query(`INSERT INTO loan_contract_signatures (tenant_id, contract_id, contract_version, company_client_id,
        power_id, relationship_id, signer_name, signer_document, method, signed_at, evidence_file_id, evidence_sha256, recorded_by, idempotency_key)
      VALUES ($1, gen_random_uuid(), 1, $2, $3, gen_random_uuid(), 'Lucía Representante', '00116789012', 'HANDWRITTEN', now(), gen_random_uuid(),
        repeat('a', 64), $4, gen_random_uuid())`, [tenantId, companyId, ids.power, officer])), 'BUSINESS_SIGNATURE_INVALID');
  });

  await t.test('validaciones previas: informan lo que falta y nunca habilitan la operación', async () => {
    const before = await lending.readiness(request(officerAuth, {}, { id: companyId }, { productId, amount: '1500000.00', currency: 'DOP', termMonths: '24' }));
    const byCode = (r: any) => Object.fromEntries(r.checks.map((c: any) => [c.code, c.status]));
    assert.equal(before.financialOperationsEnabled, false);
    assert.equal(before.preparedForK4B, false);
    const first = byCode(before);
    assert.equal(first.POLICY, 'FAIL');
    assert.equal(first.PRODUCT_ELIGIBLE, 'PASS');
    assert.equal(first.PRODUCT_AMOUNT, 'PASS');
    assert.equal(first.POWER_LOAN_REQUEST, 'PASS');
    assert.equal(first.LIMITS_LOAN_REQUEST, 'PASS', '1.5 M dentro del límite de 2 M a 48 meses');
    assert.equal(first.KYB_PROFILE, 'FAIL');
    assert.equal(first.FINANCIAL_LOCK, 'FAIL');
    assert.equal(first.DOCUMENTS, 'NOT_APPLICABLE');
    const over = byCode(await lending.readiness(request(officerAuth, {}, { id: companyId }, { amount: '2500000.00', currency: 'DOP', termMonths: '24' })));
    assert.equal(over.LIMITS_LOAN_REQUEST, 'FAIL');
    const otherCurrency = byCode(await lending.readiness(request(officerAuth, {}, { id: companyId }, { amount: '1000.00', currency: 'USD' })));
    assert.equal(otherCurrency.LIMITS_LOAN_REQUEST, 'FAIL');
    assert.equal(otherCurrency.FINANCIALS, 'FAIL', 'el análisis está en DOP');

    // Con la política aprobada por otra persona, se comparan solo los valores que define.
    const policyContent = { schema: 'business-lending-v1', requiredActs: ['LOAN_REQUEST', 'CONTRACT_SIGN'],
      requiredDocumentCategories: ['COMMERCIAL_REGISTRY', 'MINUTES'], requireStructuredLimits: true, allowPartialScreeningCoverage: false,
      financialStatements: { minimumPeriods: 2, maximumAgeMonths: 60, auditedRequired: true },
      indicators: { minimumDscr: '1.2', maximumDebtToEquity: null, minimumCurrentRatio: null } };
    await rejects(policies.createPolicy(request(ownerAuth, { code: 'K4-BUSINESS-LENDING', category: 'RISK', title: 'Financiamiento empresarial',
      summary: 'Prueba local', content: JSON.stringify(policyContent), effectiveFrom: '2020-01-01', idempotencyKey: randomUUID() })), 'BUSINESS_LENDING_POLICY_INVALID');
    const draft = await policies.createPolicy(request(ownerAuth, { code: 'K4-BUSINESS-LENDING', category: 'GOVERNANCE', title: 'Financiamiento empresarial',
      summary: 'Prueba local', content: JSON.stringify(policyContent), effectiveFrom: '2020-01-01', idempotencyKey: randomUUID() }));
    await submitDeclaration(request(officerAuth, { statement: 'NO_RELEVANT_RELATIONSHIPS' }) as never);
    await policies.transitionPolicyVersion(request(officerAuth, { reason: 'Revisión de la política' }, { versionId: draft.versionId }), 'APPROVE');
    const after = await lending.readiness(request(officerAuth, {}, { id: companyId }, { productId, amount: '1500000.00', currency: 'DOP', termMonths: '24' }));
    const second = byCode(after);
    assert.equal(second.POLICY, 'PASS');
    assert.equal(second.DOCUMENTS, 'FAIL', 'falta el registro mercantil');
    assert.equal(second.FINANCIALS, 'PASS', 'dos períodos auditados; cobertura con propuesta 1.94 ≥ 1.2');
    assert.equal(after.preparedForK4B, false);
    const view = await lending.listAnalyses(request(officerAuth, {}, { id: companyId }));
    assert.equal((view.versions[0] as any).policyComparison.dscr, 'MEETS');
    assert.equal((view.versions[1] as any).policyComparison.dscr, 'DOES_NOT_MEET', 'la versión 1 (0.97 con la propuesta) no alcanza el mínimo');
  });

  await t.test('aislamiento entre empresas usuarias y bloqueos de 201 intactos', async () => {
    const other = { ...ownerAuth, tenantId: otherTenant };
    await rejects(lending.listAnalyses(request(other, {}, { id: companyId })), 'CLIENT_NOT_FOUND');
    await rejects(lending.readiness(request(other, {}, { id: companyId })), 'CLIENT_NOT_FOUND');
    assert.equal((await asTenant(otherTenant, (db) => db.query('SELECT 1 FROM client_business_financial_analyses'))).rowCount, 0);
    assert.equal((await asTenant(tenantId, (db) => db.query(`SELECT 1 FROM pg_trigger WHERE tgname IN ('loans_company_guard_201',
      'account_parties_company_guard_201','party_affiliations_company_guard_201')`))).rowCount, 3);
  });
});

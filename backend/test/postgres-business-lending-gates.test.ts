import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import type { Request, RequestHandler, Response } from 'express';
import { runWithClientActor } from '../src/core/security/client-access.js';
import type { AuthenticatedRequest } from '../src/shared/types.js';
import { purgeAsOwner } from './helpers/owner-cleanup.js';

/**
 * K4-B: puertas del financiamiento a empresas (FC-1 a FC-5) del financiamiento a personas jurídicas. Elegibilidad de productos, análisis financiero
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
const RNC_A = '101000147';
const RNC_B = '101000155';

test('PostgreSQL: puertas del financiamiento empresarial (K4-B)', { skip: !enabled }, async (t) => {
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
  const signatures = await import('../src/modules/business-lending/business-signatures.service.js');
  const loans = await import('../src/modules/loans/loans.service.js');
  const contracts = await import('../src/modules/contracts/contracts.service.js');
  const guarantees = await import('../src/modules/guarantees/guarantees.service.js');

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
    'compliance.pep.manage', 'compliance.policies.approve', 'loan-products.view', 'loan-products.manage', 'loans.view', 'loans.edit', 'loans.create', 'loans.contracts.view',
    'loans.contracts.manage', 'loans.disburse', 'guarantees.view', 'guarantees.create', 'guarantees.validate', 'compliance.policies.manage'];
  const setup = await pool.connect();
  try {
    for (const [id, slug] of [[tenantId, 'k4b'], [otherTenant, 'k4b-otra']]) {
      await setup.query(`INSERT INTO organizations (id, name, slug, currency, timezone) VALUES ($1, $2, $3, 'DOP', 'America/Santo_Domingo')`,
        [id, `Prueba ${slug}`, `${slug}-${id.slice(0, 8)}`]);
    }
    for (const [id, name] of [[owner, 'Dueña K4A'], [officer, 'Oficial K4A'], [viewer, 'Consulta K4A']]) {
      await setup.query(`INSERT INTO users (id, name, username, email, password_hash) VALUES ($1, $2, $3, $4, 'x')`,
        [id, name, `k4b-${id.slice(0, 8)}`, `k4b-${id.slice(0, 8)}@example.test`]);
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
  const everyBranch = { mode: 'ALL' as const, branchId: mainBranch, canViewAll: true, allowedBranchIds: [mainBranch, northBranch],
    branches: [{ id: mainBranch, code: 'MAIN', name: 'Principal', isMain: true, isPrimary: true }] };
  const all = <T>(work: () => Promise<T>) => runWithBranchContext(everyBranch as never, work);
  const handle = (handler: RequestHandler, req: Request) => all(() => call(handler, req));

  const createCompany = async (rnc: string, name: string) => (await call(customers.postClients, request(ownerAuth, {
    partyType: 'COMPANY', documentNumber: rnc, legalName: name, phone: '8095550111',
    email: `k4b-${randomUUID().slice(0, 6)}@example.test`, address: 'Av. Sintética 1'
  }))).body.id as string;
  const companyId = await createCompany(RNC_A, 'Constructora Sintética, S.A.');
  const holdingId = await createCompany(RNC_B, 'Servicios Sintéticos, S.R.L.');
  // Persona cliente atendida en otra sucursal: quien solo ve la principal no la encuentra.
  const northClientId = randomUUID();
  await asTenant(tenantId, async (db) => {
    const policy = (await db.query(`SELECT policy_version_id FROM clients WHERE tenant_id=$1 AND id=$2`, [tenantId, companyId])).rows[0].policy_version_id;
    await db.query(`INSERT INTO clients (id, tenant_id, first_name, last_name, document_type, document_number,
        phone, created_by, approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
      VALUES ($1,$2,'Nora','Norte','CEDULA','40212345698','8095550122',$3,'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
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


  const minutesId = documentId;
  const productId = randomUUID();
  await asTenant(tenantId, (db) => db.query(`INSERT INTO loan_products (id,tenant_id,name,minimum_amount,maximum_amount,annual_interest_rate,
      calculation_method,minimum_installments,maximum_installments,allowed_frequencies,created_by,updated_by)
    VALUES ($1,$2,'Capital de trabajo',10000,5000000,24,'FLAT_INTEREST',1,60,ARRAY['MONTHLY']::text[],$3,$3)`, [productId, tenantId, owner]));
  const ids: Record<string, any> = {};
  const byCode = (checks: any[]) => Object.fromEntries(checks.map((c: any) => [c.code, c.status]));
  const firstPaymentDate = (await asTenant(tenantId, (db) => db.query(`SELECT ((CURRENT_TIMESTAMP AT TIME ZONE timezone)::date
      + interval '1 month')::date::text AS d FROM organizations WHERE id = $1`, [tenantId]))).rows[0].d as string;
  const loanBody = (extra: Record<string, unknown> = {}) => ({ clientId: companyId, productId, principal: 500000, annualInterestRate: 24,
    installmentCount: 12, frequency: 'MONTHLY', firstPaymentDate, purpose: 'Capital de trabajo sintético', ...extra });
  const policyContent = (enabledFlag: boolean) => JSON.stringify({ schema: 'business-lending-v1', requiredActs: ['LOAN_REQUEST', 'CONTRACT_SIGN'],
    requiredDocumentCategories: ['MINUTES'], requireStructuredLimits: false, allowPartialScreeningCoverage: true,
    companyLendingEnabled: enabledFlag, financialStatements: { minimumPeriods: 1, maximumAgeMonths: 60, auditedRequired: false },
    indicators: { minimumDscr: null, maximumDebtToEquity: null, minimumCurrentRatio: null } });

  await t.test('preparación: estructura, KYB, riesgo, screening, poderes mancomunados y análisis', async () => {
    await submitDeclaration(request(ownerAuth, { statement: 'NO_RELEVANT_RELATIONSHIPS' }) as never);
    await submitDeclaration(request(officerAuth, { statement: 'NO_RELEVANT_RELATIONSHIPS' }) as never);
    const repA = await relate(officerAuth, { type: 'LEGAL_REPRESENTATIVE', counterpart: newPerson('Ana Firmante', '00113456789') });
    const repB = await relate(officerAuth, { type: 'LEGAL_REPRESENTATIVE', counterpart: newPerson('Bruno Firmante', '00114567890') });
    await relate(officerAuth, { type: 'SHAREHOLDER', ownershipPercent: '100', counterpart: newPerson('Carla Socia', '00116789012') });
    const owners = await call(s.getBeneficialOwners, request(officerAuth, {}, { id: companyId }));
    assert.equal(owners.body.preview.blocking, false, JSON.stringify(owners.body.preview.issues));
    const determination = await call(s.postBeneficialOwnerDetermination, request(officerAuth, { idempotencyKey: randomUUID(),
      expectedVersion: owners.body.latestVersion, expectedFingerprint: owners.body.preview.fingerprint, justification: 'Socia única declarada.' },
    { id: companyId }));
    await call(s.postBeneficialOwnerReview, request(ownerAuth, { action: 'APPROVE' }, { id: companyId, determinationId: determination.body.id }));
    const profile = await kyb.prepareProfile(request(officerAuth, { nationality: 'DO', residenceCountry: 'DO', pepStatus: 'NOT_PEP',
      economicActivity: 'Construcción', sourceOfFunds: 'BUSINESS', expectedMonthlyBand: 'UP_TO_500K', riskRating: 'MEDIUM',
      dueDiligenceLevel: 'STANDARD', nextReviewOn: '2030-01-01', relationshipPurpose: 'Capital de trabajo',
      expectedActivity: 'Pagos mensuales' }, { clientId: companyId }));
    ids.profile = profile.current.id;
    await kyb.reviewProfile(request(ownerAuth, { decision: 'APPROVED', reason: 'Revisión independiente KYB.' }, { clientId: companyId, profileId: ids.profile }));
    const dossier = await kyb.dossier(request(officerAuth, {}, { clientId: companyId }));
    const subjects = [{ kind: 'COMPANY', id: companyId }, ...dossier.counterparts.filter((c: any) => c.visible).map((c: any) => ({ kind: c.kind, id: c.id }))];
    await kyb.screen(request(ownerAuth, { requestId: randomUUID(), subjects }, { clientId: companyId }));
    const matrix = { schema: 'compliance-kyb-risk-v1', labels: { sector: 'Sector' },
      factors: { sector: [{ key: 'construction', label: 'Construcción', points: 1 }] },
      bands: [{ maxScore: 3, rating: 'MEDIUM', procedure: 'STANDARD', reviewDays: 365, requirements: 'Criterio sintético', minimumEvidence: 0 }] };
    const matrixDraft = await policies.createPolicy(request(ownerAuth, { code: 'K3-KYB-RISK-MATRIX', category: 'RISK', title: 'Matriz KYB',
      summary: 'Prueba local', content: JSON.stringify(matrix), effectiveFrom: '2020-01-01', idempotencyKey: randomUUID() }));
    await policies.transitionPolicyVersion(request(officerAuth, { reason: 'Revisión de matriz' }, { versionId: matrixDraft.versionId }), 'APPROVE');
    const assessment = await risk.prepareRisk(request(ownerAuth, { profileId: ids.profile, policyVersionId: matrixDraft.versionId,
      idempotencyKey: randomUUID(), reason: 'Evaluación KYB sintética', selections: { sector: 'construction' }, documentIds: [] }, { clientId: companyId }));
    await risk.reviewRisk(request(officerAuth, { decision: 'APPROVED', reason: 'Revisión independiente del riesgo.' },
      { clientId: companyId, assessmentId: assessment.id }));
    for (const rep of [repA, repB]) {
      const power = await call(s.postRepresentationPower, request(officerAuth, { relationshipId: rep.body.id,
        acts: ['LOAN_REQUEST', 'CONTRACT_SIGN', 'GUARANTEE_GRANT'], limits: 'Según acta', signatureMode: 'JOINT', requiredSignatures: 2,
        validFrom: '2020-01-01', validUntil: '2099-12-31', documentId: minutesId, idempotencyKey: randomUUID() }, { id: companyId }));
      assert.equal(power.status, 201, JSON.stringify(power.body));
      await call(s.postRepresentationPowerReview, request(ownerAuth, { action: 'APPROVE' }, { id: companyId, powerId: power.body.id }));
      (ids.powers ??= []).push(power.body.id);
    }
    await lending.prepareAnalysis(request(officerAuth, { expectedVersion: 0, idempotencyKey: randomUUID(), currency: 'DOP',
      periods: [{ label: 'Ejercicio 2025', endDate: '2025-12-31', months: 12, audited: true, revenue: '1200000.00', costOfSales: '700000.00',
        operatingExpenses: '200000.00', depreciation: '50000.00', interestExpense: '30000.00', taxes: '20000.00', currentAssets: '400000.00',
        currentLiabilities: '250000.00', totalAssets: '1500000.00', totalLiabilities: '900000.00', equity: '600000.00' }],
      debts: [], proposal: null, documentIds: [], reason: 'Estados sintéticos.' }, { id: companyId }));
    await lending.postProductEligibility(request(officerAuth, { partyTypes: ['PERSON', 'COMPANY'], expectedRevision: 0,
      reason: 'Capital de trabajo para empresas.' }, { id: productId }));
  });

  await t.test('FC-1: apagado por omisión; la base y la API rechazan el préstamo a empresas', async () => {
    const draft = await policies.createPolicy(request(ownerAuth, { code: 'K4-BUSINESS-LENDING', category: 'GOVERNANCE',
      title: 'Financiamiento empresarial', summary: 'Apagado', content: policyContent(false), effectiveFrom: '2020-01-01', idempotencyKey: randomUUID() }));
    ids.policy = draft.id;
    await policies.transitionPolicyVersion(request(officerAuth, { reason: 'Revisión de política' }, { versionId: draft.versionId }), 'APPROVE');
    const r = await lending.readiness(request(officerAuth, {}, { id: companyId }, { productId, amount: '500000.00', currency: 'DOP', termMonths: '12' }));
    const checks = byCode(r.checks);
    assert.equal(r.financialOperationsEnabled, false);
    assert.equal(checks.FINANCIAL_LOCK, 'FAIL');
    assert.equal(r.preparedForK4B, true, JSON.stringify(r.checks.filter((c: any) => c.status === 'FAIL')));
    await rejects(handle(loans.postLoans, request(officerAuth, loanBody())), 'BUSINESS_LOAN_CLIENT_UNSUPPORTED');
    await rejects(handle(loans.postLoans, request(officerAuth, loanBody({ businessLending: { checksSha256: r.checksSha256 } }))), 'BUSINESS_GATES_FAILED');
    await rejects(asTenant(tenantId, (db) => db.query(`INSERT INTO loans (tenant_id, client_id, product_id) VALUES ($1,$2,$3)`,
      [tenantId, companyId, productId])), 'BUSINESS_LENDING_NOT_ENABLED');
    await rejects(asTenant(tenantId, (db) => db.query(`INSERT INTO party_affiliations (tenant_id, client_id) VALUES ($1,$2)`,
      [tenantId, companyId])), 'CLIENT_COMPANY_FINANCIAL_NOT_ENABLED');
  });

  await t.test('FC-1: con la política habilitada, la originación exige la huella de requisitos y deja la constancia', async () => {
    const version = await policies.draftPolicyVersion(request(ownerAuth, { title: 'Financiamiento empresarial', summary: 'Habilitado',
      content: policyContent(true), effectiveFrom: '2020-01-02', idempotencyKey: randomUUID(), expectedVersion: 1 }, { policyId: ids.policy }));
    await policies.transitionPolicyVersion(request(officerAuth, { reason: 'Habilitar financiamiento' }, { versionId: version.id }), 'APPROVE');
    const r = await lending.readiness(request(officerAuth, {}, { id: companyId }, { productId, amount: '500000.00', currency: 'DOP', termMonths: '12' }));
    assert.equal(r.financialOperationsEnabled, true);
    assert.equal(r.ready, true, JSON.stringify(r.checks));
    await rejects(handle(loans.postLoans, request(officerAuth, loanBody())), 'BUSINESS_LOAN_CLIENT_UNSUPPORTED');
    await rejects(handle(loans.postLoans, request(officerAuth, loanBody({ businessLending: { checksSha256: 'a'.repeat(64) } }))), 'BUSINESS_GATES_STALE');
    const created = await handle(loans.postLoans, request(officerAuth, loanBody({ businessLending: { checksSha256: r.checksSha256 } })));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    ids.loan = created.body.id;
    const gates = (await asTenant(tenantId, (db) => db.query(`SELECT stage FROM loan_business_gates WHERE loan_id = $1`, [ids.loan]))).rows;
    assert.deepEqual(gates.map((g) => g.stage), ['ORIGINATION']);
    // SQL directo sin constancia: la base lo detiene al confirmar.
    await rejects(asTenant(tenantId, (db) => db.query(`INSERT INTO loans SELECT (jsonb_populate_record(NULL::loans, to_jsonb(l)
        || jsonb_build_object('id', gen_random_uuid(), 'loan_number', 'K4B-DIRECTO'))).* FROM loans l WHERE l.id = $1`, [ids.loan])),
      'BUSINESS_GATES_REQUIRED');
    await rejects(asTenant(tenantId, (db) => db.query(`UPDATE loan_business_gates SET stage = 'DISBURSEMENT' WHERE loan_id = $1`, [ids.loan])),
      'BUSINESS_GATES_IMMUTABLE');
    await rejects(asTenant(tenantId, (db) => db.query(`UPDATE loans SET client_id = $2 WHERE id = $1`, [ids.loan, holdingId])),
      'BUSINESS_LOAN_CLIENT_CHANGE_FORBIDDEN');
  });

  await t.test('FC-3: firmas mancomunadas sobre la versión vigente, con separación de funciones', async () => {
    const review = await handle(loans.postLoanReview, request(ownerAuth, { action: 'APPROVE', reason: 'Aprobación independiente.' }, { id: ids.loan }));
    assert.ok([200, 201].includes(review.status), JSON.stringify(review.body));
    const template = await handle(contracts.postContractTemplate, request(ownerAuth, { name: 'Contrato empresarial',
      templateBody: 'Contrato del préstamo {{loanNumber}} con {{clientName}}.', reason: 'Plantilla de prueba K4-B.' }));
    assert.equal(template.status, 201, JSON.stringify(template.body));
    const contract = await handle(contracts.postLoanContract, request(officerAuth, {}, { loanId: ids.loan }));
    assert.equal(contract.status, 201, JSON.stringify(contract.body));
    ids.contract = contract.body.id;
    const legacy = await handle(contracts.postLoanContractSignature, request(officerAuth, { signedByName: 'Ana Firmante', method: 'PHYSICAL',
      reason: 'Firma sin representantes.' }, { contractId: ids.contract }));
    assert.equal(legacy.status, 409);
    assert.equal(legacy.body.code, 'BUSINESS_SIGNATURES_REQUIRED');
    const evidence = () => Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% firma ${randomUUID()}\n%%EOF`);
    const sign = (auth: Auth, powerId: string) => all(() => signatures.recordContractSignature(request(auth, evidence(), { contractId: ids.contract },
      { powerId, method: 'HANDWRITTEN', signedAt: new Date(Date.now() - 60_000).toISOString() },
      { 'idempotency-key': randomUUID(), 'x-original-file-name': 'firma.pdf', 'content-type': 'application/pdf' })));
    await rejects(sign(ownerAuth, ids.powers[0]), 'BUSINESS_SIGNATURE_SOD');
    const first = await sign(officerAuth, ids.powers[0]);
    assert.deepEqual([first.contractSigned, first.signers, first.required], [false, 1, 2]);
    await rejects(sign(officerAuth, ids.powers[0]), 'BUSINESS_SIGNATURE_DUPLICATE');
    await rejects(asTenant(tenantId, (db) => db.query(`UPDATE loan_contracts SET status = 'SIGNED', signed_by_name = 'x', signed_method = 'OTHER',
      signed_at = now(), signed_recorded_by = $2 WHERE id = $1`, [ids.contract, officer])), 'BUSINESS_SIGNATURES_INCOMPLETE');
    await rejects(asTenant(tenantId, (db) => db.query(`DELETE FROM loan_contract_signatures WHERE contract_id = $1`, [ids.contract])),
      'BUSINESS_LENDING_RECORD_IMMUTABLE');
    const second = await sign(officerAuth, ids.powers[1]);
    assert.deepEqual([second.contractSigned, second.signers, second.required], [true, 2, 2]);
    const listed = await all(() => signatures.listContractSignatures(request(officerAuth, {}, { contractId: ids.contract })));
    assert.equal(listed.status, 'SIGNED');
    assert.match(listed.legalValidityNotice, /validez jurídica/);
  });

  await t.test('FC-2 y FC-4: el desembolso revalida puertas y firmas en la misma transacción', async () => {
    const state = (await asTenant(tenantId, (db) => db.query(`SELECT status::text FROM loans WHERE id = $1`, [ids.loan]))).rows[0].status;
    if (state !== 'READY_FOR_DISBURSEMENT') {
      const pdf = Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% copia ${randomUUID()}\n%%EOF`);
      const copy = await handle(contracts.putSignedContractCopy, request(officerAuth, pdf, { contractId: ids.contract }, {},
        { 'x-original-file-name': 'copia.pdf', 'content-type': 'application/pdf' }));
      assert.equal(copy.status, 201, JSON.stringify(copy.body));
    }
    assert.equal((await asTenant(tenantId, (db) => db.query(`SELECT status::text FROM loans WHERE id = $1`, [ids.loan]))).rows[0].status,
      'READY_FOR_DISBURSEMENT');
    await rejects(asTenant(tenantId, (db) => db.query(`UPDATE loans SET status = 'DISBURSED' WHERE id = $1`, [ids.loan])), 'BUSINESS_GATES_REQUIRED');
    const disbursed = await handle(loans.postLoanDisbursement, request(officerAuth, { method: 'TRANSFER', reason: 'Desembolso K4-B.' },
      { id: ids.loan }, {}, { 'idempotency-key': randomUUID() }));
    assert.equal(disbursed.status, 201, JSON.stringify(disbursed.body));
    const stages = (await asTenant(tenantId, (db) => db.query(`SELECT stage FROM loan_business_gates WHERE loan_id = $1 ORDER BY created_at`,
      [ids.loan]))).rows.map((r) => r.stage);
    assert.deepEqual(stages, ['ORIGINATION', 'DISBURSEMENT']);
  });

  await t.test('FC-5: aval corporativo exige KYB del garante y poder vigente para garantizar', async () => {
    const guarantor = await handle(guarantees.postCompanyGuarantor, request(officerAuth, { companyClientId: holdingId }, { clientId: companyId }));
    assert.equal(guarantor.status, 201, JSON.stringify(guarantor.body));
    await rejects(asTenant(tenantId, (db) => db.query(`UPDATE guarantors SET validation_status = 'VALIDATED', validated_by = $2, validated_at = now()
      WHERE id = $1`, [guarantor.body.id, owner])), 'BUSINESS_GUARANTEE_NOT_AUTHORIZED');
    await rejects(handle(guarantees.postCompanyGuarantor, request(officerAuth, { companyClientId: companyId }, { clientId: companyId })),
      'BUSINESS_GUARANTOR_INVALID');
    await rejects(asTenant(tenantId, (db) => db.query(`INSERT INTO guarantors (tenant_id, client_id, first_name, last_name, document_type,
      document_number, phone, created_by) VALUES ($1,$2,'X','','RNC','101000155','',$3)`, [tenantId, companyId, owner])), 'guarantors_rnc_company_209');
  });

  await t.test('aislamiento entre empresas usuarias', async () => {
    assert.equal((await asTenant(otherTenant, (db) => db.query('SELECT 1 FROM loan_business_gates'))).rowCount, 0);
  });
});

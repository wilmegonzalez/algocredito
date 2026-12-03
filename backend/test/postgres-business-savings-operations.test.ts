import { grantPlatformEligibility } from './helpers/platform-eligibility.js';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test from 'node:test';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import jwt from 'jsonwebtoken';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request, RequestHandler, Response } from 'express';
import { authorizationDocument, signEnvelope, testSigner, trustFor } from './helpers/regulatory-signing.js';

/**
 * K5-B (211): cuentas de ahorro de empresas sobre PostgreSQL desechable, con los servicios canónicos de
 * Ahorros, Caja y Contabilidad. Apertura con contrato y KYB, firmantes individuales y mancomunados, límites,
 * revocaciones concurrentes, retiros simultáneos, transferencias, mandatos, cierre con aprobación
 * independiente, SQL directo, aislamiento y conciliación. Datos sintéticos; ninguna firma acredita validez jurídica.
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const trustDir = mkdtempSync(join(tmpdir(), 'accounts211-trust-'));
const trustFile = join(trustDir, 'trust.json');
const signer = testSigner('regauth-business-savings');
writeFileSync(trustFile, JSON.stringify(trustFor([{ signer }])));
process.env.REGULATORY_TRUST_FILE = trustFile;
const TEST_RNC = '130862346';
const COMPANY_RNC = '101000163';

test('PostgreSQL 211: operaciones de ahorro de empresas (K5-B)', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { fakeRequest, seedCashTenant, withBranch, note } = await import('./helpers/cash-fixture.js');
  const { purgeTenant } = await import('./helpers/purge-tenant.js');
  const accounts = await import('../src/modules/accounts/accounts.service.js');
  const deposits = await import('../src/modules/accounts/account-deposit.service.js');
  const withdrawals = await import('../src/modules/accounts/account-withdrawal.service.js');
  const transfers = await import('../src/modules/accounts/account-transfer.service.js');
  const closings = await import('../src/modules/accounts/account-closing.service.js');
  const autodebit = await import('../src/modules/accounts/account-autodebit.service.js');
  const { outcomeForError } = await import('../src/modules/accounts/account-autodebit.rules.js');
  const identity = await import('../src/modules/identity/identity.service.js');
  const cashRepository = await import('../src/modules/cash/cash.repository.js');
  const denominations = await import('../src/modules/cash/cash-denomination.repository.js');
  const customers = await import('../src/modules/customers/customers.service.js');
  const companyDocs = await import('../src/modules/customers/client-company.service.js');
  const structure = await import('../src/modules/customers/client-company-structure.service.js');
  const kyb = await import('../src/modules/compliance/kyb.service.js');
  const risk = await import('../src/modules/compliance/compliance-risk.service.js');
  const policies = await import('../src/modules/compliance/compliance-policies.service.js');
  const lending = await import('../src/modules/business-lending/business-lending.service.js');
  const savings = await import('../src/modules/business-savings/business-savings.service.js');
  const { verifyEnvelope } = await import('../src/modules/accounts/regulatory-authorization.js');
  const { importVerifiedAuthorization, closeRegulatoryPool } = await import('../src/modules/accounts/regulatory-import.repository.js');
  const { selectSimulation } = await import('../src/modules/subscriptions/dev-subscription.service.js');
  type Fixture = Awaited<ReturnType<typeof seedCashTenant>>;

  const fixtures: Fixture[] = [];
  const users: string[] = [];
  t.after(async () => {
    const client = await pool.connect();
    try {
      for (const f of fixtures) await purgeTenant(client, f.tenantId);
      await client.query('DELETE FROM users WHERE id=ANY($1::uuid[])',
        [[...fixtures.flatMap(f => [f.ownerId, f.officerId, f.cashierId]), ...users]]);
    } finally { client.release(); await closeRegulatoryPool(); await pool.end(); }
  });

  const sql = (f: Fixture, text: string, values: unknown[] = []) =>
    withBranch(f, () => withTenant(f.tenantId, c => c.query(text, values)));
  const req = (f: Fixture, actor: string, body: unknown = {}, params: Record<string, string> = {},
    query: Record<string, string> = {}, headers: Record<string, string> = {}) =>
    Object.assign(fakeRequest(f, actor, { role: 'OWNER', permissions: ['*'], body, params }) as object,
      { query, headers, get: (name: string) => headers[name.toLowerCase()] }) as unknown as Request;
  const call = <T>(f: Fixture, work: () => Promise<T>) => withBranch(f, work);
  const handle = (f: Fixture, handler: RequestHandler, request: Request) => call(f, () =>
    new Promise<{ status: number; body: any }>((resolve, reject) => {
      let status = 200;
      const res = {
        status(code: number) { status = code; return res; },
        json(body: unknown) { resolve({ status, body }); return res; },
        set() { return res; },
        send(body: unknown) { resolve({ status, body }); return res; }
      } as unknown as Response;
      void handler(request, res, (error?: unknown) => (error ? reject(error) : resolve({ status, body: null })));
    }));
  async function rejects(work: Promise<unknown>, code: string) {
    let caught: any;
    try { await work; } catch (error) { caught = error; }
    assert.ok(caught, `se esperaba ${code}`);
    const text = `${caught.code ?? ''} ${caught.message ?? ''}`;
    assert.ok(caught.code === code || text.includes(code), `se esperaba ${code}, llegó ${text} ${JSON.stringify(caught.details ?? '')}`);
  }

  async function fixture(label: string) {
    const client = await pool.connect();
    try {
      const f = await seedCashTenant(client, { label: `K5B ${label}` });
      fixtures.push(f);
      await client.query(`UPDATE organizations SET tax_id_type='RNC', tax_id=$2 WHERE id=$1`, [f.tenantId, TEST_RNC]);
      await client.query(`INSERT INTO subscriptions (tenant_id,plan_id,status,trial_ends_at)
        SELECT $1,id,'TRIALING',now()+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [f.tenantId]);
    } finally { client.release(); }
    const f = fixtures.at(-1)!;
    await withTenant(f.tenantId, c => selectSimulation(c, f.tenantId, { plan: 'ENTERPRISE', cycle: 'MONTHLY',
      status: 'ACTIVE', usage: { users: 0, clients: 0, loans: 0, branches: 0, loanProducts: 0 } }));
    const installationId = (await pool.query<{ id: string }>('SELECT platform_installation_id_161() AS id')).rows[0]!.id;
    const document = authorizationDocument({ tenantId: f.tenantId, installationId, signer, legalId: { type: 'RNC', number: TEST_RNC },
      sequence: 1, previousAuthorizationId: null, action: 'GRANTED' });
    await importVerifiedAuthorization({ tenantId: f.tenantId, verified: verifyEnvelope(signEnvelope(document, signer)),
      via: 'ON_PREMISES_IMPORT', importedBy: 'operator:test', url: process.env.DATABASE_URL });
    await grantPlatformEligibility(f.tenantId);
    return f;
  }
  async function member(f: Fixture, label: string) {
    const id = randomUUID();
    users.push(id);
    await pool.query(`INSERT INTO users(id,name,username,email,password_hash) VALUES($1,$2,$3,$4,'x')`,
      [id, label, `${label}-${id.slice(0, 8)}`, `${id}@example.test`]);
    await sql(f, `INSERT INTO memberships(tenant_id,user_id,role,role_id)
      SELECT $1,$2,'ADMIN',id FROM roles WHERE tenant_id=$1 ORDER BY is_owner DESC LIMIT 1`, [f.tenantId, id]);
    return id;
  }
  const today = async (f: Fixture) =>
    (await sql(f, `SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`, [f.tenantId])).rows[0].d as string;
  const FUND: Array<[string, number]> = [['2000.00', 30], ['1000.00', 20], ['500.00', 20], ['100.00', 40]];
  async function openSession(f: Fixture, responsible: string) {
    const date = await today(f);
    return withBranch(f, () => withTenant(f.tenantId, async client => {
      const total = FUND.reduce((sum, [face, quantity]) => sum + Number(face) * quantity, 0);
      const session = await cashRepository.openSession(client, {
        tenantId: f.tenantId, branchId: f.branchId, registerId: f.registerId, actorId: f.ownerId, responsibleUserId: responsible,
        currency: f.currency, operationalDate: date, openingAmount: total, idempotencyKey: randomUUID(),
        sessionCode: `CAJ-${randomUUID().slice(0, 8).toUpperCase()}`
      });
      await denominations.recordDenominationMovements(client, {
        tenantId: f.tenantId, branchId: f.branchId, cashRegisterId: f.registerId, cashSessionId: session.id,
        cashierUserId: responsible, currency: f.currency, direction: 'IN', sourceType: 'FUND_DELIVERY', sourceId: randomUUID(),
        operationalDate: date, actorId: f.ownerId, lines: FUND.map(([face, quantity]) => note(f, face, quantity))
      });
      return session.id as string;
    }));
  }

  const f = await fixture('principal');
  const other = await fixture('otra');
  await sql(f, `WITH parent AS (SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='29'),
      created AS (INSERT INTO accounting_chart_of_accounts(tenant_id,parent_id,code,name,account_type,normal_balance,allows_posting,created_by)
        SELECT $1,parent.id,'2920','Depósitos de clientes a la vista','LIABILITY','CREDIT',true,$2 FROM parent RETURNING id)
    INSERT INTO accounting_account_roles(tenant_id,branch_id,role_code,currency,account_id,change_reason,created_by)
      SELECT $1,NULL,'CUSTOMER_DEPOSITS_LIABILITY','DOP',id,'Pasivo de depósitos de prueba',$2 FROM created`, [f.tenantId, f.ownerId]);
  const approver = await member(f, 'aprobador'), manager = await member(f, 'gestor'), teller = await member(f, 'cajero');
  for (const actor of [f.ownerId, approver, manager, teller]) {
    await call(f, () => identity.submitDeclaration(req(f, actor, { statement: 'NO_RELEVANT_RELATIONSHIPS' })));
  }
  const session = await openSession(f, teller);
  const lines = (items: Array<[string, number]>) => items.map(([face, quantity]) => note(f, face, quantity));

  // Producto de ahorro con transferencias y débitos automáticos; sin revisión de elegibilidad es solo para personas.
  const product = await call(f, () => accounts.createProduct(req(f, f.ownerId, { code: 'AHO-K5B', productType: 'SAVINGS_DEMAND',
    version: { name: 'Ahorro empresarial', changeReason: 'Producto de prueba', requiresIdentityDocument: false,
      transfersEnabled: true, loanPaymentsEnabled: true, loanAutodebitEnabled: true } }))) as any;
  const productVersion = (await sql(f, `SELECT id FROM account_product_versions WHERE tenant_id=$1 AND product_id=$2`,
    [f.tenantId, product.id])).rows[0].id as string;

  // Expediente de la empresa por los servicios de K1–K4 (los mismos que K4-B).
  const companyId = (await handle(f, customers.postClients, req(f, f.ownerId, { partyType: 'COMPANY', documentNumber: COMPANY_RNC,
    legalName: 'Comercial Sintética, S.R.L.', phone: '8095550211', email: `k5b-${randomUUID().slice(0, 6)}@example.test`,
    address: 'Av. Sintética 211' }))).body.id as string;
  const pdf = Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% K5B ${randomUUID()}\n%%EOF`);
  const evidence = (await handle(f, companyDocs.postCompanyDocument, req(f, manager, pdf, { id: companyId }, {}, {
    'x-document-title': 'Acta de designación de firmantes', 'x-document-category': 'MINUTES',
    'x-original-file-name': 'acta.pdf', 'content-type': 'application/pdf', 'idempotency-key': randomUUID()
  }))).body.id as string;
  const relate = (body: Record<string, unknown>) => handle(f, structure.postCompanyRelationship,
    req(f, manager, { idempotencyKey: randomUUID(), ...body }, { id: companyId }));
  const person = (name: string, cedula: string) => ({ kind: 'PERSON', person: {
    fullName: name, documentType: 'CEDULA', documentNumber: cedula, documentCountry: 'DO', nationality: 'DO' } });
  const ACTS = ['LOAN_REQUEST', 'ACCOUNT_OPEN', 'CONTRACT_SIGN', 'ACCOUNT_WITHDRAW', 'ACCOUNT_TRANSFER', 'AUTODEBIT_AUTHORIZE', 'ACCOUNT_CLOSE'];
  const powers: Record<'A' | 'B' | 'C', string> = { A: '', B: '', C: '' };
  const policyContent = (operationsEnabled: boolean) => JSON.stringify({ schema: 'business-savings-v1', preparationEnabled: true,
    operationsEnabled, requiredDocumentCategories: ['MINUTES'], allowPartialScreeningCoverage: true });
  const ids: Record<string, any> = {};

  await t.test('preparación: estructura, KYB, riesgo, poderes y límites; política K5 sin operaciones', async () => {
    const companyProfile = await handle(f, companyDocs.postCompanyProfile, req(f, manager, { legalForm: 'Sociedad de Responsabilidad Limitada (declarada)',
      incorporationDate: '2015-03-02', incorporationCountry: 'DO', commercialRegistryNumber: '21100SD', economicActivity: 'Comercio al por mayor',
      fiscalAddress: 'Av. Sintética 211, Santo Domingo', relationshipPurpose: 'Cuenta operativa de la empresa', expectedVersion: 0,
      idempotencyKey: randomUUID() }, { id: companyId }));
    await handle(f, companyDocs.postCompanyProfileReview, req(f, approver, { action: 'APPROVE' }, { id: companyId, versionId: companyProfile.body.id }));
    const reps: Record<string, any> = {};
    reps.A = await relate({ type: 'LEGAL_REPRESENTATIVE', counterpart: person('Ana Individual', '00113456789') });
    reps.B = await relate({ type: 'LEGAL_REPRESENTATIVE', counterpart: person('Bruno Mancomunado', '00114567890') });
    reps.C = await relate({ type: 'LEGAL_REPRESENTATIVE', counterpart: person('Carla Mancomunada', '00115678901') });
    await relate({ type: 'SHAREHOLDER', ownershipPercent: '100', counterpart: person('Dora Socia', '00116789012') });
    const owners = await handle(f, structure.getBeneficialOwners, req(f, manager, {}, { id: companyId }));
    const determination = await handle(f, structure.postBeneficialOwnerDetermination, req(f, manager, { idempotencyKey: randomUUID(),
      expectedVersion: owners.body.latestVersion, expectedFingerprint: owners.body.preview.fingerprint, justification: 'Socia única declarada.' },
    { id: companyId }));
    await handle(f, structure.postBeneficialOwnerReview, req(f, approver, { action: 'APPROVE' }, { id: companyId, determinationId: determination.body.id }));
    const profile = await call(f, () => kyb.prepareProfile(req(f, manager, { nationality: 'DO', residenceCountry: 'DO', pepStatus: 'NOT_PEP',
      economicActivity: 'Comercio', sourceOfFunds: 'BUSINESS', expectedMonthlyBand: 'UP_TO_500K', riskRating: 'MEDIUM',
      dueDiligenceLevel: 'STANDARD', nextReviewOn: '2030-01-01', relationshipPurpose: 'Cuenta operativa',
      expectedActivity: 'Depósitos y pagos' }, { clientId: companyId })));
    await call(f, () => kyb.reviewProfile(req(f, approver, { decision: 'APPROVED', reason: 'Revisión independiente KYB.' },
      { clientId: companyId, profileId: profile.current.id })));
    const dossier = await call(f, () => kyb.dossier(req(f, manager, {}, { clientId: companyId })));
    const subjects = [{ kind: 'COMPANY', id: companyId }, ...dossier.counterparts.filter((c: any) => c.visible).map((c: any) => ({ kind: c.kind, id: c.id }))];
    await call(f, () => kyb.screen(req(f, approver, { requestId: randomUUID(), subjects }, { clientId: companyId })));
    const matrix = { schema: 'compliance-kyb-risk-v1', labels: { sector: 'Sector' },
      factors: { sector: [{ key: 'trade', label: 'Comercio', points: 1 }] },
      bands: [{ maxScore: 3, rating: 'MEDIUM', procedure: 'STANDARD', reviewDays: 365, requirements: 'Criterio sintético', minimumEvidence: 0 }] };
    const matrixDraft = await call(f, () => policies.createPolicy(req(f, f.ownerId, { code: 'K3-KYB-RISK-MATRIX', category: 'RISK',
      title: 'Matriz KYB', summary: 'Prueba local', content: JSON.stringify(matrix), effectiveFrom: '2020-01-01', idempotencyKey: randomUUID() })));
    await call(f, () => policies.transitionPolicyVersion(req(f, approver, { reason: 'Revisión de matriz' }, { versionId: matrixDraft.versionId! }), 'APPROVE'));
    const assessment = await call(f, () => risk.prepareRisk(req(f, f.ownerId, { profileId: profile.current.id, policyVersionId: matrixDraft.versionId,
      idempotencyKey: randomUUID(), reason: 'Evaluación KYB sintética', selections: { sector: 'trade' }, documentIds: [] }, { clientId: companyId })));
    await call(f, () => risk.reviewRisk(req(f, approver, { decision: 'APPROVED', reason: 'Revisión independiente del riesgo.' },
      { clientId: companyId, assessmentId: assessment.id })));
    for (const key of ['A', 'B', 'C'] as const) {
      const power = await handle(f, structure.postRepresentationPower, req(f, manager, { relationshipId: reps[key].body.id, acts: ACTS,
        limits: 'Según acta', signatureMode: key === 'A' ? 'INDIVIDUAL' : 'JOINT', requiredSignatures: key === 'A' ? 1 : 2,
        validFrom: '2020-01-01', validUntil: '2099-12-31', documentId: evidence, idempotencyKey: randomUUID() }, { id: companyId }));
      assert.equal(power.status, 201, JSON.stringify(power.body));
      await handle(f, structure.postRepresentationPowerReview, req(f, approver, { action: 'APPROVE' }, { id: companyId, powerId: power.body.id }));
      powers[key] = power.body.id;
    }
    // Límite estructurado del firmante individual: 1,000 DOP por operación.
    const limit = await call(f, () => lending.preparePowerLimit(req(f, manager, { acts: ['ACCOUNT_WITHDRAW', 'ACCOUNT_TRANSFER',
      'ACCOUNT_CLOSE', 'AUTODEBIT_AUTHORIZE'], currency: 'DOP', maxAmount: '1000.00', idempotencyKey: randomUUID() },
    { id: companyId, powerId: powers.A })));
    await call(f, () => lending.reviewPowerLimit(req(f, approver, { action: 'APPROVE' }, { id: companyId, limitId: limit.id })));
    for (const key of ['B', 'C'] as const) {
      const coSignerLimit = await call(f, () => lending.preparePowerLimit(req(f, manager, { acts: ['AUTODEBIT_AUTHORIZE'],
        currency: 'DOP', maxAmount: '500.00', idempotencyKey: randomUUID() }, { id: companyId, powerId: powers[key] })));
      await call(f, () => lending.reviewPowerLimit(req(f, approver, { action: 'APPROVE' },
        { id: companyId, limitId: coSignerLimit.id })));
    }
    const draft = await call(f, () => policies.createPolicy(req(f, f.ownerId, { code: 'K5-BUSINESS-SAVINGS', category: 'GOVERNANCE',
      title: 'Ahorro empresarial', summary: 'Preparación', content: policyContent(false), effectiveFrom: '2020-01-01', idempotencyKey: randomUUID() })));
    ids.policy = draft.id;
    await call(f, () => policies.transitionPolicyVersion(req(f, approver, { reason: 'Revisión de política' }, { versionId: draft.versionId! }), 'APPROVE'));
  });

  // Instrumentos K5-A por sus servicios: el que prepara no aprueba.
  const instrument = async (kind: 'CONTRACT' | 'SIGNER' | 'MANDATE', extra: Record<string, unknown> = {}) => {
    const id = randomUUID();
    await call(f, () => savings.createInstrument(req(f, manager, { id, seriesId: id, expectedRevision: 0, productVersionId: productVersion,
      kind, title: `Instrumento ${kind}`, evidenceId: evidence, validFrom: '2020-01-01', validUntil: kind === 'MANDATE' ? '2099-12-31' : null,
      powerId: null, loanId: null, acts: [], maxAmount: null, ...extra }, { id: companyId })));
    return id;
  };
  const signWith = (id: string, power: string) => call(f, () => savings.captureSignature(req(f, manager, { powerId: power, evidenceId: evidence },
    { id: companyId, instrumentId: id })));
  const review = (id: string, action: 'APPROVED' | 'REVOKED', actor = approver) => call(f, () => savings.reviewInstrument(req(f, actor,
    { action, reason: action === 'APPROVED' ? 'Revisión independiente.' : 'Revocación por cambio de firmantes.' }, { id: companyId, instrumentId: id })));
  const signerActs = ['ACCOUNT_WITHDRAW', 'ACCOUNT_TRANSFER', 'ACCOUNT_CLOSE'];
  const instructionOf = (...signers: string[]) => ({ signerInstrumentIds: signers, evidenceId: evidence });

  await t.test('instrumentos: contrato firmado, firmantes individual y mancomunados', async () => {
    ids.contract = await instrument('CONTRACT');
    await signWith(ids.contract, powers.A);
    await review(ids.contract, 'APPROVED');
    ids.secondContract = await instrument('CONTRACT');
    await signWith(ids.secondContract, powers.A);
    await review(ids.secondContract, 'APPROVED');
    ids.sigA = await instrument('SIGNER', { powerId: powers.A, acts: signerActs, maxAmount: '1000.00' });
    ids.sigB = await instrument('SIGNER', { powerId: powers.B, acts: signerActs });
    ids.sigC = await instrument('SIGNER', { powerId: powers.C, acts: signerActs });
    for (const id of [ids.sigA, ids.sigB, ids.sigC]) await review(id, 'APPROVED');
    await rejects(review(ids.sigB, 'APPROVED', manager), 'BUSINESS_SAVINGS');
  });

  const requestAccount = (actor: string, extra: Record<string, unknown> = {}) => call(f, () => accounts.requestAccount(req(f, actor,
    { productId: product.id, clientId: companyId, idempotencyKey: randomUUID(), ...extra }))) as Promise<any>;
  const approveAccount = (account: { id: string; version: number }, actor = approver) => call(f, () => accounts.approveAccount(
    req(f, actor, { version: account.version, reason: 'Aprobada por otra persona' }, { accountId: account.id }))) as Promise<any>;

  await t.test('FC-K5-1: apagado por omisión; producto solo para personas; la base rechaza el atajo', async () => {
    await rejects(requestAccount(manager, { businessContractId: ids.contract }), 'BUSINESS_SAVINGS_ADMISSION');
    await rejects(sql(f, `INSERT INTO customer_account_parties(tenant_id,account_id,client_id,role,created_by)
      VALUES($1,gen_random_uuid(),$2,'PRIMARY_HOLDER',$3)`, [f.tenantId, companyId, f.ownerId]), 'CLIENT_COMPANY_FINANCIAL_NOT_ENABLED');
    await rejects(sql(f, `INSERT INTO party_affiliations(tenant_id,client_id,affiliation_type,created_by)
      VALUES($1,$2,'MEMBER',$3)`, [f.tenantId, companyId, f.ownerId]), 'CLIENT_COMPANY_FINANCIAL_NOT_ENABLED');
    const version = await call(f, () => policies.draftPolicyVersion(req(f, f.ownerId, { title: 'Ahorro empresarial', summary: 'Habilitado',
      content: policyContent(true), effectiveFrom: '2020-01-02', idempotencyKey: randomUUID(), expectedVersion: 1 }, { policyId: ids.policy })));
    await call(f, () => policies.transitionPolicyVersion(req(f, approver, { reason: 'Habilitar operaciones' }, { versionId: version.id }), 'APPROVE'));
    // Sin elegibilidad empresarial del producto, la admisión sigue cerrada.
    await rejects(requestAccount(manager, { businessContractId: ids.contract }), 'BUSINESS_SAVINGS_ADMISSION');
    await call(f, () => savings.updateProduct(req(f, f.ownerId, { partyTypes: ['PERSON', 'COMPANY'], expectedRevision: 0,
      reason: 'Ahorro para empresas.' }, { id: productVersion })));
  });

  await t.test('FC-K5-1: contrato obligatorio y único, aprobación por otra persona', async () => {
    await rejects(requestAccount(manager), 'BUSINESS_SAVINGS_CONTRACT_REQUIRED');
    const requested = (await requestAccount(manager, { businessContractId: ids.contract })).body;
    assert.equal(requested.status, 'PENDING_APPROVAL');
    await rejects(requestAccount(f.ownerId, { businessContractId: ids.contract }), '23505');
    await rejects(approveAccount(requested, manager), 'ACCOUNT_SELF_APPROVAL_FORBIDDEN');
    // La base exige otra persona aunque el servicio se omita.
    await rejects(sql(f, `UPDATE customer_accounts SET status='ACTIVE', account_number='AHO-DIRECTO', decided_by=requested_by,
      decided_at=now(), activated_at=now() WHERE id=$1`, [requested.id]), 'BUSINESS_SAVINGS_SOD');
    const active = await approveAccount(requested);
    assert.equal(active.status, 'ACTIVE');
    ids.account = active.id;
    // Una persona en el mismo producto no necesita contrato y no cambia.
    const personId = randomUUID();
    await sql(f, `INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
        approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,document_type,document_number)
      VALUES ($1,$2,'Pedro','Persona','8095550212',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5,'CEDULA','00117890123')`,
    [personId, f.tenantId, f.ownerId, f.policyVersionId, f.branchId]);
    await rejects(call(f, () => accounts.requestAccount(req(f, manager, { productId: product.id, clientId: personId,
      idempotencyKey: randomUUID(), businessContractId: ids.secondContract }))), 'BUSINESS_SAVINGS_CONTRACT_UNEXPECTED');
    const personAccount = (await call(f, () => accounts.requestAccount(req(f, manager, { productId: product.id, clientId: personId,
      idempotencyKey: randomUUID() }))) as any).body;
    ids.personAccount = (await approveAccount(personAccount)).id;
    ids.person = personId;
  });

  const deposit = (amount: string, received: Array<[string, number]>) => call(f, () => deposits.createDeposit(req(f, teller,
    { depositorClientId: companyId, amount, idempotencyKey: randomUUID(), receivedLines: lines(received) }, { accountId: ids.account }))) as Promise<any>;
  const withdraw = (amount: string, delivered: Array<[string, number]>, instruction: unknown, key = randomUUID()) =>
    call(f, () => withdrawals.createWithdrawal(req(f, teller, { holderClientId: companyId, amount, idempotencyKey: key,
      deliveredLines: lines(delivered), businessInstruction: instruction }, { accountId: ids.account }))) as Promise<any>;
  const balance = async (account = ids.account) => (await sql(f, `SELECT customer_account_ledger_balance_162($1,$2)::text AS b`,
    [f.tenantId, account])).rows[0].b as string;
  const consumed = async () => (await sql(f, `SELECT count(*)::int AS n FROM business_savings_authorizations
    WHERE account_id=$1 AND consumed_movement_id IS NOT NULL`, [ids.account])).rows[0].n as number;

  await t.test('FC-K5-2: depósitos y retiros con firmantes, límites y mancomunadas', async () => {
    await deposit('20000.00', [['2000.00', 10]]);
    assert.equal(await balance(), '20000.00');
    await rejects(withdraw('500.00', [['500.00', 1]], null), 'BUSINESS_SAVINGS_INSTRUCTION_REQUIRED');
    // Firma mancomunada incompleta: un solo firmante JOINT.
    await rejects(withdraw('2000.00', [['2000.00', 1]], instructionOf(ids.sigB)), 'BUSINESS_SAVINGS_SIGNERS_INSUFFICIENT');
    // Límite excedido del firmante individual.
    await rejects(withdraw('1500.00', [['1000.00', 1], ['500.00', 1]], instructionOf(ids.sigA)), 'BUSINESS_SAVINGS_SIGNERS_INSUFFICIENT');
    // Evidencia ajena a la empresa.
    await rejects(withdraw('500.00', [['500.00', 1]], { signerInstrumentIds: [ids.sigA], evidenceId: randomUUID() }), 'BUSINESS_SAVINGS');
    const small = await withdraw('1000.00', [['1000.00', 1]], instructionOf(ids.sigA));
    assert.equal(small.status, 'EXECUTED');
    const joint = await withdraw('3000.00', [['2000.00', 1], ['1000.00', 1]], instructionOf(ids.sigB, ids.sigC));
    assert.equal(joint.status, 'EXECUTED');
    assert.equal(await balance(), '16000.00');
    assert.equal(await consumed(), 2);
  });

  await t.test('operaciones duplicadas: la misma clave no autoriza ni debita dos veces', async () => {
    const key = randomUUID();
    const results = await Promise.allSettled([1, 2, 3].map(() => withdraw('500.00', [['500.00', 1]], instructionOf(ids.sigA), key)));
    assert.equal(results.filter(r => r.status === 'fulfilled').length >= 1, true);
    assert.equal(await balance(), '15500.00');
    assert.equal(await consumed(), 3);
    const rows = (await sql(f, `SELECT count(*)::int AS n FROM business_savings_authorizations WHERE account_id=$1 AND stage='EXECUTION'`,
      [ids.account])).rows[0].n as number;
    assert.equal(rows, 3);
  });

  await t.test('retiros simultáneos: uno pasa, el otro no sobregira', async () => {
    const before = minor(await balance());
    const results = await Promise.allSettled([
      withdraw('9000.00', [['2000.00', 4], ['1000.00', 1]], instructionOf(ids.sigB, ids.sigC)),
      withdraw('9000.00', [['2000.00', 4], ['1000.00', 1]], instructionOf(ids.sigB, ids.sigC))
    ]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(minor(await balance()), before - 900000n);
    assert.ok(minor(await balance()) >= 0n);
  });

  await t.test('SQL directo: autorizaciones inmutables, sin consumo ajeno y débito sin autorización', async () => {
    await rejects(sql(f, `UPDATE business_savings_authorizations SET amount=amount+1 WHERE account_id=$1`, [ids.account]), 'BUSINESS_SAVINGS_IMMUTABLE');
    await rejects(sql(f, `DELETE FROM business_savings_authorizations WHERE account_id=$1`, [ids.account]), '');
    await rejects(sql(f, `INSERT INTO business_savings_authorizations(tenant_id,account_id,client_id,act,stage,operation_ref,amount,currency,
        signer_instrument_ids,evidence_id,instruction_sha256,created_by)
      VALUES($1,$2,$3,'ACCOUNT_WITHDRAW','EXECUTION','withdrawal:'||gen_random_uuid(),100,'DOP',ARRAY[$4]::uuid[],$5,repeat('c',64),$6)`,
    [f.tenantId, ids.personAccount, companyId, ids.sigA, evidence, f.ownerId]), 'BUSINESS_SAVINGS_AUTHORIZATION_INVALID');
    await rejects(sql(f, `INSERT INTO business_savings_account_links(tenant_id,account_id,client_id,instrument_id,created_by)
      VALUES($1,$2,$3,$4,$5)`, [f.tenantId, ids.personAccount, companyId, ids.secondContract, f.ownerId]), 'BUSINESS_SAVINGS_ADMISSION');
    await rejects(sql(f, `UPDATE customer_accounts SET status='CLOSED', closed_by=$2, closed_at=now(), close_reason='Directo'
      WHERE id=$1`, [ids.account, f.ownerId]), 'BUSINESS_SAVINGS_AUTHORIZATION_REQUIRED');
    const current = (await sql(f, `SELECT version FROM customer_accounts WHERE id=$1`, [ids.account])).rows[0].version as number;
    await rejects(call(f, () => accounts.closeAccount(req(f, approver, { version: current, reason: 'Cierre directo' }, { accountId: ids.account }))),
      'BUSINESS_SAVINGS_CLOSING_REQUIRED');
  });

  await t.test('K6.1: un movimiento ajeno no puede consumir la autorización', async () => {
    const original = (await sql(f, `SELECT m.id,m.currency FROM customer_account_movements m
      WHERE m.account_id=$1 AND m.movement_type='CASH_DEPOSIT' ORDER BY m.sequence DESC LIMIT 1`, [ids.account])).rows[0];
    const before = await balance();
    await rejects(call(f, () => withTenant(f.tenantId, async client => {
      const { authorize } = await import('../src/modules/business-savings/business-savings-operations.js');
      const ref = `withdrawal:${randomUUID()}`;
      await authorize(client, { tenantId: f.tenantId, actorId: f.ownerId, accountId: ids.account, clientId: companyId,
        act: 'ACCOUNT_WITHDRAW', stage: 'EXECUTION', operationRef: ref, operationFingerprint: 'a'.repeat(64),
        amount: '100.00', currency: original.currency, instruction: instructionOf(ids.sigB, ids.sigC) });
      await client.query('UPDATE business_savings_authorizations SET consumed_movement_id=$1 WHERE operation_ref=$2',
        [original.id, ref]);
    })), 'BUSINESS_SAVINGS_INSTRUCTION_CHANGED');
    assert.equal(await balance(), before);
  });

  await t.test('transferencias: firmantes obligatorios; destino de otra persona', async () => {
    const transfer = (amount: string, instruction: unknown) => call(f, () => transfers.createTransfer(req(f, teller, { holderClientId: companyId,
      destinationAccountId: ids.personAccount, amount, concept: 'Pago a proveedor sintético', idempotencyKey: randomUUID(),
      businessInstruction: instruction }, { accountId: ids.account }))) as Promise<any>;
    await rejects(transfer('100.00', null), 'BUSINESS_SAVINGS_INSTRUCTION_REQUIRED');
    const done = await transfer('600.00', instructionOf(ids.sigA));
    assert.equal(done.status, 'EXECUTED');
    assert.equal(await balance(ids.personAccount), '600.00');
  });

  await t.test('K6.1: sesión Mobile ligada a DPoP consulta, pero no puede ordenar transferencias empresariales', async () => {
    const { createApp } = await import('../src/app.js');
    const { issueToken } = await import('../src/modules/auth/auth-flow.service.js');
    const { jwkThumbprint, validateDpopPublicJwk } = await import('../src/modules/auth/dpop.service.js');
    const { createAuthSessionRecord } = await import('../src/modules/auth/auth-session.service.js');
    const membership = (await sql(f, `SELECT m.id,m.role_id,u.auth_version FROM memberships m JOIN users u ON u.id=m.user_id
      WHERE m.tenant_id=$1 AND m.user_id=$2`, [f.tenantId, f.ownerId])).rows[0];
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = validateDpopPublicJwk(keys.publicKey.export({ format: 'jwk' }));
    const session = await withTenant(f.tenantId, client => createAuthSessionRecord(client, {
      tenantId: f.tenantId, userId: f.ownerId, membershipId: membership.id, authVersion: membership.auth_version,
      expiresAt: new Date(Date.now() + 300000), publicJwk: jwk, clientType: 'mobile'
    }));
    const token = issueToken({ tenantId: f.tenantId, userId: f.ownerId, membershipId: membership.id, sessionId: session.id,
      role: 'OWNER', roleCode: 'OWNER', roleName: 'Propietario', roleId: membership.role_id, permissions: ['*'],
      authVersion: membership.auth_version, requiresPasswordChange: false, username: 'fixture', email: 'k61@example.test',
      sessionDurationMinutes: 60, clientType: 'web', cnf: { jkt: jwkThumbprint(jwk) } },300);
    const server = createApp().listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const send = (method: string, path: string, body?: object) => {
      const url = `http://127.0.0.1:${address.port}/api${path}`;
      const proof = jwt.sign({ htm: method, htu: url, iat: Math.floor(Date.now()/1000), jti: randomUUID(),
        nonce: session.dpopNonce, ath: createHash('sha256').update(token).digest('base64url') },
      keys.privateKey, { algorithm: 'ES256', header: { typ: 'dpop+jwt', alg: 'ES256', jwk } });
      return fetch(url, { method, headers: { Origin: 'http://localhost:4200', Authorization: `DPoP ${token}`, DPoP: proof,
        'Content-Type': 'application/json', 'X-Branch-Id': f.branchId, 'X-Client-Type': 'web', 'User-Agent': 'Synthetic desktop' },
      body: body ? JSON.stringify(body) : undefined });
    };
    try {
      const account = await send('GET', `/accounts/${ids.account}`);
      assert.equal(account.status, 200, JSON.stringify(await account.json()));
      const before = await balance();
      const denied = await send('POST', `/accounts/${ids.account}/transfers`, { holderClientId: companyId, destinationAccountId: ids.personAccount,
        amount: '100.00', concept: 'Instrucción empresarial sintética', idempotencyKey: randomUUID(),
        businessInstruction: instructionOf(ids.sigB,ids.sigC) });
      const result = await denied.json();
      assert.equal(denied.status, 403, JSON.stringify(result));
      assert.equal(result.code, 'BUSINESS_MOBILE_READ_ONLY');
      const transfer = (await sql(f, 'SELECT id FROM customer_account_transfers WHERE origin_account_id=$1 AND status=$2',
        [ids.account,'EXECUTED'])).rows[0];
      const reversal = await send('POST', `/accounts/transfers/${transfer.id}/reversals`, {
        reason: 'Reverso sintético por revisión', evidence: 'Evidencia sintética suficiente', idempotencyKey: randomUUID()
      });
      const reversalResult = await reversal.json();
      assert.equal(reversal.status, 403, JSON.stringify(reversalResult));
      assert.equal(reversalResult.code, 'BUSINESS_MOBILE_READ_ONLY');
      const preparation = await send('POST', `/clients/${companyId}/business-financials`, {});
      assert.equal(preparation.status, 403);
      assert.equal((await preparation.json()).code, 'BUSINESS_MOBILE_READ_ONLY');
      assert.equal(await balance(), before);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });

  await t.test('revocación concurrente: ninguna operación usa un firmante revocado después de la revocación', async () => {
    const results = await Promise.allSettled([
      withdraw('500.00', [['500.00', 1]], instructionOf(ids.sigA)),
      review(ids.sigA, 'REVOKED')
    ]);
    assert.equal(results[1].status, 'fulfilled');
    if (results[0].status === 'rejected') assert.match(String((results[0].reason as Error).message), /BUSINESS_SAVINGS_SIGNERS_INSUFFICIENT/);
    await rejects(withdraw('500.00', [['500.00', 1]], instructionOf(ids.sigA)), 'BUSINESS_SAVINGS_SIGNERS_INSUFFICIENT');
    // Cada débito de la empresa consumió exactamente una autorización.
    const audit = (await sql(f, `SELECT
        (SELECT count(*)::int FROM customer_account_movements WHERE account_id=$1 AND direction='DEBIT' AND reversal_of IS NULL) AS debits,
        (SELECT count(*)::int FROM business_savings_authorizations WHERE account_id=$1 AND consumed_movement_id IS NOT NULL) AS used`,
    [ids.account])).rows[0];
    assert.equal(audit.debits, audit.used);
  });

  await t.test('FC-K5-3: mandatos ligados al instrumento; revocar suspende y bloquea cobros', async () => {
    const loan = randomUUID();
    const { default: pgModule } = await import('pg');
    const host = new pgModule.Client({ connectionString: process.env.COMPLIANCE_TEST_SUPER_URL });
    await host.connect();
    try {
      await host.query('BEGIN');
      await host.query(`SELECT set_config('app.tenant_id',$1,true)`, [f.tenantId]);
      await host.query(`SET LOCAL session_replication_role=replica`);
      await host.query(`INSERT INTO loans(id,tenant_id,client_id,loan_number,principal,currency,annual_interest_rate,
        installment_count,frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,
        approved_by,approved_at,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
        VALUES($1,$2,$3,'K5B-SYNTHETIC',1000,'DOP',0,1,'MONTHLY',current_date+30,0,1000,'DISBURSED',
          $4,$5,now(),$6,'{}',$7,$7)`, [loan, f.tenantId, companyId, f.ownerId, approver, f.policyVersionId, f.branchId]);
      await host.query('COMMIT');
    } catch (error) { await host.query('ROLLBACK'); throw error; } finally { await host.end(); }
    ids.mandateInstrument = await instrument('MANDATE', { loanId: loan, acts: ['AUTODEBIT_AUTHORIZE'], maxAmount: '500.00' });
    await signWith(ids.mandateInstrument, powers.A);
    await review(ids.mandateInstrument, 'APPROVED');
    const settings = await call(f, () => autodebit.getAutoDebitSettings(req(f, f.ownerId))) as any;
    await call(f, () => autodebit.saveAutoDebitSettings(req(f, f.ownerId, { enabled: true, windowStart: '06:00', windowEnd: '20:00',
      retryIntervalMinutes: 60, maxAttempts: 3, weekendPolicy: 'SAME_DAY', includeOverdue: true, maxCatchUpDays: 3,
      mandateApprovalRequired: true, overdueAlertMinutes: 60, version: settings.version ?? 0, reason: 'Habilitar prueba' })));
    const mandateStart = await today(f);
    const mandate = (body: Record<string, unknown>) => call(f, () => autodebit.createAutoDebitMandate(req(f, manager, { loanId: loan,
      accountId: ids.account, maxAmount: '500.00', startDate: mandateStart, endDate: null, replacesMandateId: null,
      idempotencyKey: randomUUID(), consent: { identityVerified: true, informed: true, method: 'SIGNED_FORM_ARCHIVED',
        reference: `MANDATO-${randomUUID().slice(0, 8)}`, evidenceDocumentId: null, archiveLocation: 'Archivo sintético', notes: null }, ...body }))) as Promise<any>;
    await rejects(mandate({}), 'BUSINESS_SAVINGS_MANDATE_INSTRUMENT_REQUIRED');
    await rejects(mandate({ businessInstrumentId: ids.mandateInstrument, maxAmount: '600.00' }), 'BUSINESS_SAVINGS_MANDATE_NOT_AUTHORIZED');
    const created = await mandate({ businessInstrumentId: ids.mandateInstrument });
    const approved = await call(f, () => autodebit.transitionAutoDebitMandate(req(f, approver, { version: created.version, reason: null },
      { mandateId: created.id }), 'approve')) as any;
    assert.equal(approved.status, 'ACTIVE');
    // Con el mandato vigente, la base admite la autorización de ejecución (se revierte: sin cobro real).
    const probe = (async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.tenant_id',$1,true)`, [f.tenantId]);
        await client.query(`INSERT INTO business_savings_authorizations(tenant_id,account_id,client_id,act,stage,operation_ref,amount,currency,
            loan_id,mandate_instrument_id,instruction_sha256,created_by)
          VALUES($1,$2,$3,'AUTODEBIT_EXECUTE','EXECUTION','autodebit:'||gen_random_uuid(),400,'DOP',$4,$5,repeat('d',64),$6)`,
        [f.tenantId, ids.account, companyId, loan, ids.mandateInstrument, f.ownerId]);
      } finally { await client.query('ROLLBACK'); client.release(); }
    });
    await probe();
    await review(ids.mandateInstrument, 'REVOKED');
    const suspended = (await sql(f, `SELECT status FROM customer_account_autodebit_mandates WHERE id=$1`, [created.id])).rows[0];
    assert.equal(suspended.status, 'SUSPENDED');
    await rejects(probe(), 'BUSINESS_SAVINGS_MANDATE_NOT_AUTHORIZED');
    const current = (await sql(f, `SELECT version FROM customer_account_autodebit_mandates WHERE id=$1`, [created.id])).rows[0];
    await rejects(call(f, () => autodebit.transitionAutoDebitMandate(req(f, f.ownerId, { version: current.version, reason: 'Reactivar' },
      { mandateId: created.id }), 'reactivate')), 'BUSINESS_SAVINGS_MANDATE_NOT_AUTHORIZED');
    // Ningún reintento evita la autorización: el motor cancela la ejecución.
    assert.equal(outcomeForError('BUSINESS_SAVINGS_MANDATE_NOT_AUTHORIZED'), 'MANDATE_INACTIVE');
    // Pago manual desde la cuenta de la empresa: solo por mandato.
    await rejects(call(f, () => (import('../src/modules/accounts/account-loan-payment.service.js')).then(m => m.createLoanPayment(req(f, teller,
      { loanId: loan, amount: '100.00', paymentType: 'INSTALLMENT', principalStrategy: null, notes: null, idempotencyKey: randomUUID(),
        expectedIntent: 'a'.repeat(64), authorization: { identityVerified: true, method: 'SIGNED_FORM', reference: 'MANUAL-1', notes: null } },
      { accountId: ids.account })))), 'BUSINESS_SAVINGS_LOAN_PAYMENT_MANDATE_ONLY');
  });

  await t.test('K6: el motor cobra cuotas empresariales, aplica el pago y reintenta sin duplicar', async () => {
    const loans = await import('../src/modules/loans/loans.service.js');
    const contracts = await import('../src/modules/contracts/contracts.service.js');
    const signatures = await import('../src/modules/business-lending/business-signatures.service.js');
    const execute = promisify(execFile);
    const day = await today(f);
    const scheduledAt = new Date(day + 'T14:00:00Z');
    const retryAt = new Date(day + 'T15:01:00Z');
    // The worker is a separate process: a development simulation in the test process is not shared.
    await sql(f, `UPDATE subscriptions SET billing_authority='LOCAL_LEGACY', status='ACTIVE',
      plan_id=(SELECT id FROM plans WHERE code='ENTERPRISE'),current_period_ends_at=now()+interval '30 days'
      WHERE tenant_id=$1`, [f.tenantId]);
    const loanProductId = randomUUID();
    await sql(f, `INSERT INTO loan_products(id,tenant_id,name,minimum_amount,maximum_amount,annual_interest_rate,
      calculation_method,minimum_installments,maximum_installments,allowed_frequencies,grace_period_days,created_by,updated_by)
      VALUES($1,$2,'Capital de trabajo K6',100,500000,0,'FLAT_INTEREST',1,60,ARRAY['MONTHLY']::text[],0,$3,$3)`,
    [loanProductId,f.tenantId,f.ownerId]);
    await call(f, () => lending.postProductEligibility(req(f, manager, { partyTypes: ['PERSON', 'COMPANY'],
      expectedRevision: 0, reason: 'Producto sintético.' }, { id: loanProductId })));
    const creditPolicy = await call(f, () => policies.createPolicy(req(f, f.ownerId, { code: 'K4-BUSINESS-LENDING',
      category: 'GOVERNANCE', title: 'Financiamiento sintético', summary: 'Ensayo de integración K6',
      content: JSON.stringify({ schema: 'business-lending-v1', requiredActs: ['LOAN_REQUEST','CONTRACT_SIGN'],
        requiredDocumentCategories: ['MINUTES'], requireStructuredLimits: false, allowPartialScreeningCoverage: true,
        companyLendingEnabled: true, financialStatements: { minimumPeriods: 1, maximumAgeMonths: 60, auditedRequired: false },
        indicators: { minimumDscr: null, maximumDebtToEquity: null, minimumCurrentRatio: null } }),
      effectiveFrom: '2020-01-01', idempotencyKey: randomUUID() })));
    await call(f, () => policies.transitionPolicyVersion(req(f, approver, { reason: 'Revisión de política' },
      { versionId: creditPolicy.versionId! }), 'APPROVE'));
    await call(f, () => lending.prepareAnalysis(req(f, manager, { expectedVersion: 0, idempotencyKey: randomUUID(), currency: 'DOP',
      periods: [{ label: 'Ejercicio sintético', endDate: day, months: 12, audited: false, revenue: '1200000.00', costOfSales: '700000.00',
        operatingExpenses: '200000.00', depreciation: '50000.00', interestExpense: '30000.00', taxes: '20000.00', currentAssets: '400000.00',
        currentLiabilities: '250000.00', totalAssets: '1500000.00', totalLiabilities: '900000.00', equity: '600000.00' }],
      debts: [], proposal: null, documentIds: [], reason: 'Estados sintéticos.' }, { id: companyId })));
    const template = await handle(f, contracts.postContractTemplate, req(f, approver, { name: 'Contrato empresarial K6',
      templateBody: 'Contrato del préstamo {{loanNumber}} con {{clientName}}.', reason: 'Plantilla sintética K6.' }));
    assert.equal(template.status, 201, JSON.stringify(template.body));
    const requested = (await requestAccount(manager, { businessContractId: ids.secondContract })).body;
    const account = (await approveAccount(requested)).id as string;
    assert.equal(await balance(account), '0.00');

    const creditRequest = (actor: string, body: unknown, params?: Record<string, string>,
      query?: Record<string, string>, headers?: Record<string, string>) => {
      const request = req(f, actor, body, params, query, headers);
      Object.assign((request as Request & { auth: object }).auth,
        actor === approver ? { role: 'OWNER', roleCode: 'OWNER' } : { role: 'ADMIN', roleCode: 'ADMIN' });
      return request;
    };

    async function disburseLoan() {
      const readiness = await call(f, () => lending.readiness(creditRequest(manager, {}, { id: companyId },
        { productId: loanProductId, amount: '500.00', currency: 'DOP', termMonths: '1' })));
      assert.equal(readiness.ready, true, JSON.stringify(readiness.checks));
      const credit = await handle(f, loans.postLoans, creditRequest(manager, { clientId: companyId, productId: loanProductId,
        principal: 500, annualInterestRate: 0, installmentCount: 1, frequency: 'MONTHLY', firstPaymentDate: day,
        purpose: 'Capital de trabajo sintético', businessLending: { checksSha256: readiness.checksSha256 } }));
      assert.equal(credit.status, 201, JSON.stringify(credit.body));
      const loanId = credit.body.id as string;
      const approved = await handle(f, loans.postLoanReview, creditRequest(approver, { action: 'APPROVE', reason: 'Aprobación independiente.' }, { id: loanId }));
      assert.equal(approved.status, 200, JSON.stringify(approved.body));
      const contract = await handle(f, contracts.postLoanContract, creditRequest(manager, {}, { loanId }));
      assert.equal(contract.status, 201, JSON.stringify(contract.body));
      for (const powerId of [powers.B, powers.C]) {
        await call(f, () => signatures.recordContractSignature(creditRequest(manager, pdf, { contractId: contract.body.id },
          { powerId, method: 'HANDWRITTEN', signedAt: new Date(Date.now() - 60_000).toISOString() },
          { 'idempotency-key': randomUUID(), 'x-original-file-name': 'firma.pdf', 'content-type': 'application/pdf' })));
      }
      const copy = await handle(f, contracts.putSignedContractCopy, creditRequest(manager, pdf, { contractId: contract.body.id }, {},
        { 'x-original-file-name': 'copia.pdf', 'content-type': 'application/pdf' }));
      assert.ok([200,201].includes(copy.status), JSON.stringify(copy.body));
      const disbursed = await handle(f, loans.postLoanDisbursement, creditRequest(manager, { method: 'TRANSFER', reason: 'Desembolso sintético' },
        { id: loanId }, {}, { 'idempotency-key': randomUUID() }));
      assert.equal(disbursed.status, 201, JSON.stringify(disbursed.body));
      const installment = (await sql(f, `SELECT id,due_date::text,total_amount::text,status FROM installments WHERE loan_id=$1 AND is_active`, [loanId])).rows[0];
      assert.deepEqual([installment.due_date, installment.total_amount, installment.status], [day,'500.00','PENDING']);
      return { loanId, installmentId: installment.id as string };
    }

    async function startMandate(loanId: string, maxAmount = '500.00', endDate?: string) {
      const mandateInstrument = await instrument('MANDATE', { loanId, acts: ['AUTODEBIT_AUTHORIZE'], maxAmount });
      await signWith(mandateInstrument, powers.B);
      await rejects(review(mandateInstrument, 'APPROVED'), 'BUSINESS_SAVINGS_POWER');
      await signWith(mandateInstrument, powers.C);
      await review(mandateInstrument, 'APPROVED');
      const draft = await call(f, () => autodebit.createAutoDebitMandate(req(f, manager, { loanId, accountId: account,
        businessInstrumentId: mandateInstrument, maxAmount, startDate: day, endDate, idempotencyKey: randomUUID(),
        consent: { identityVerified: true, informed: true, method: 'SIGNED_FORM_ARCHIVED',
          reference: 'K6-' + randomUUID().slice(0,8), archiveLocation: 'Archivo sintético' } }))) as any;
      const active = await call(f, () => autodebit.transitionAutoDebitMandate(req(f, approver, { version: draft.version, reason: null },
        { mandateId: draft.id }), 'approve')) as any;
      assert.equal(active.status, 'ACTIVE');
      return { instrumentId: mandateInstrument, id: active.id as string, version: active.version as number };
    }
    async function run(asOf: Date) {
      const databaseUrl = process.env.ACCOUNTS_RUNTIME_DATABASE_URL;
      assert.ok(databaseUrl, 'El motor debe usar el rol runtime del clúster desechable');
      // Launch the actual worker entrypoint with its own runtime pool. Fixture DDL remains on the test owner's pool.
      const script = `
        const { runAutoDebits } = await import('./src/modules/accounts/account-autodebit-runner.service.ts');
        const { closeDatabase } = await import('./src/core/database/connection.ts');
        try {
          const summary = await runAutoDebits({ tenantId: process.argv[1], asOf: new Date(process.argv[2]) });
          console.log('K6_RESULT ' + JSON.stringify(summary));
        } finally { await closeDatabase(); }
      `;
      const { stdout } = await execute(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, f.tenantId, asOf.toISOString()], {
        cwd: new URL('../', import.meta.url),
        timeout: 20_000,
        env: { ...process.env, DATABASE_URL: databaseUrl }
      });
      const summary = stdout.split('\n').find(line => line.startsWith('K6_RESULT '));
      assert.ok(summary, stdout);
      return JSON.parse(summary.slice('K6_RESULT '.length)) as { attempted: number; succeeded: number };
    }
    const execution = async (mandateId: string) => (await sql(f, `SELECT id, status, attempts, last_outcome, last_detail, payment_id, loan_payment_id
      FROM customer_account_autodebit_executions WHERE mandate_id=$1`, [mandateId])).rows[0];
    const posted = async (loanId: string) => (await sql(f, `SELECT
      (SELECT count(*)::int FROM payments WHERE loan_id=$1) AS payments,
      (SELECT count(*)::int FROM customer_account_loan_payments WHERE loan_id=$1) AS savings_payments,
      (SELECT count(*)::int FROM business_savings_authorizations WHERE loan_id=$1 AND act='AUTODEBIT_EXECUTE') AS authorizations`, [loanId])).rows[0];
    const noEffects = async (loanId: string) =>
      assert.deepEqual(await posted(loanId), { payments: 0, savings_payments: 0, authorizations: 0 });

    const primary = await disburseLoan();
    const mandate = await startMandate(primary.loanId);
    await run(scheduledAt);
    assert.equal((await execution(mandate.id))?.last_outcome, 'INSUFFICIENT_FUNDS');
    assert.equal((await execution(mandate.id)).status, 'RETRY_PENDING');
    await noEffects(primary.loanId);
    assert.equal(await balance(account), '0.00');
    await call(f, () => deposits.createDeposit(req(f, teller, { depositorClientId: companyId, amount: '1000.00',
      idempotencyKey: randomUUID(), receivedLines: lines([['1000.00', 1]]) }, { accountId: account })));
    assert.equal((await run(new Date(day + 'T14:30:00Z'))).attempted, 0);
    const runs = await Promise.all([run(retryAt), run(retryAt)]);
    assert.equal(runs.reduce((sum, r) => sum + r.succeeded, 0), 1, JSON.stringify(await execution(mandate.id)));
    const successful = await execution(mandate.id);
    assert.equal(successful.attempts, 2);
    assert.equal(await balance(account), '500.00');
    assert.deepEqual(await posted(primary.loanId), { payments: 1, savings_payments: 1, authorizations: 1 });
    const proof = (await sql(f, `SELECT i.status::text AS installment_status, i.paid_amount::text,
       pa.amount::text AS allocation, pa.principal_amount::text AS capital, m.amount::text AS debit_amount,
       a.consumed_movement_id=m.id AS consumed, sum(jl.debit)::text AS journal_debit, sum(jl.credit)::text AS journal_credit
       FROM payment_allocations pa JOIN installments i ON i.id=pa.installment_id
       JOIN customer_account_loan_payments p ON p.id=$2 AND p.payment_id=pa.payment_id
       JOIN customer_account_movements m ON m.id=p.account_movement_id
       JOIN business_savings_authorizations a ON a.consumed_movement_id=m.id AND a.loan_id=p.loan_id AND a.act='AUTODEBIT_EXECUTE'
       JOIN accounting_journal_entries je ON je.event_id=p.accounting_event_id
       JOIN accounting_journal_lines jl ON jl.entry_id=je.id
       WHERE pa.installment_id=$1 GROUP BY i.status,i.paid_amount,pa.amount,pa.principal_amount,m.id,a.consumed_movement_id`,
    [primary.installmentId,successful.loan_payment_id])).rows[0];
    assert.deepEqual(proof, { installment_status: 'PAID', paid_amount: '500.00', allocation: '500.00', capital: '500.00',
      debit_amount: '500.00', consumed: true, journal_debit: '500.00', journal_credit: '500.00' });
    assert.equal((await run(retryAt)).attempted, 0);

    const { default: pg } = await import('pg');
    const connection = new pg.Client({ connectionString: process.env.ACCOUNTS_RUNTIME_DATABASE_URL });
    await connection.connect();
    try {
      await connection.query('BEGIN');
      await connection.query("SELECT set_config('app.tenant_id',$1,true)", [f.tenantId]);
      const restored = async () => {
        const result = (await connection.query(`SELECT NOT business_savings_guard_read_211() AS ordinary,
          (SELECT count(*)::int FROM business_savings_instruments) AS visible`)).rows[0];
        assert.deepEqual(result, { ordinary: true, visible: 0 });
      };
      await restored();
      await connection.query(`SELECT set_config('app.business_savings_guard_211','on',true)`);
      await restored();
      await connection.query('SAVEPOINT k61_private_readers');
      await assert.rejects(connection.query('SELECT business_savings_contract_current_211($1,$2)',
        [f.tenantId, mandate.instrumentId]), {code: '42501'});
      await connection.query('ROLLBACK TO SAVEPOINT k61_private_readers');
      await restored();
      await connection.query('SAVEPOINT k6_nested_read');
      const evaluate = (tenant: string) => connection.query(
        'SELECT business_savings_mandate_ok_211($1,$2,$3,$4,500::numeric,$5) AS ok',
        [tenant,companyId,mandate.instrumentId,primary.loanId,'DOP']);
      assert.equal((await evaluate(f.tenantId)).rows[0].ok, true);
      assert.equal((await evaluate(other.tenantId)).rows[0].ok, false);
      await restored();
      await connection.query('ROLLBACK TO SAVEPOINT k6_nested_read');
      await connection.query('RELEASE SAVEPOINT k6_nested_read');
      await restored();
      await connection.query('SAVEPOINT k6_immutable');
      await assert.rejects(connection.query(`UPDATE business_savings_authorizations
        SET amount=amount+1 WHERE tenant_id=$1 AND loan_id=$2`, [f.tenantId,primary.loanId]), /BUSINESS_SAVINGS_IMMUTABLE/);
      await connection.query('ROLLBACK TO SAVEPOINT k6_immutable');
      await restored();
      await connection.query('ROLLBACK');
      await connection.query('BEGIN');
      await connection.query("SELECT set_config('app.tenant_id',$1,true)", [other.tenantId]);
      await restored();
      await connection.query('ROLLBACK');
    } finally { await connection.end(); }

    const limited = await disburseLoan();
    const limitedMandate = await startMandate(limited.loanId, '499.99');
    await run(retryAt);
    assert.equal((await execution(limitedMandate.id))?.last_outcome, 'LIMIT_EXCEEDED');
    await noEffects(limited.loanId);

    const suspended = await disburseLoan();
    const suspendedMandate = await startMandate(suspended.loanId);
    await call(f, () => autodebit.transitionAutoDebitMandate(req(f, manager,
      { version: suspendedMandate.version, reason: 'Suspensión solicitada.' }, { mandateId: suspendedMandate.id }), 'suspend'));
    await run(retryAt);
    assert.equal(await execution(suspendedMandate.id), undefined);
    await noEffects(suspended.loanId);

    const expired = await disburseLoan();
    const expiredMandate = await startMandate(expired.loanId, '500.00', day);
    const clockFixture = new pg.Client({ connectionString: process.env.COMPLIANCE_TEST_SUPER_URL });
    await clockFixture.connect();
    try {
      await clockFixture.query('BEGIN');
      // Historical dates are set only in the synthetic fixture. The worker and transitions run normally.
      await clockFixture.query('SET LOCAL session_replication_role=replica');
      await clockFixture.query(`UPDATE customer_account_autodebit_mandates SET start_date=start_date-2,end_date=end_date-1
        WHERE tenant_id=$1 AND id=$2`, [f.tenantId,expiredMandate.id]);
      await clockFixture.query('COMMIT');
    } finally { await clockFixture.end(); }
    await run(retryAt);
    assert.equal((await sql(f, 'SELECT status FROM customer_account_autodebit_mandates WHERE id=$1', [expiredMandate.id])).rows[0].status, 'EXPIRED');
    await noEffects(expired.loanId);

    const interrupted = await disburseLoan();
    const interruptedMandate = await startMandate(interrupted.loanId);
    // Induce a late failure at allocation, after payment funding. Only this disposable DB sees the test trigger.
    await pool.query(`CREATE FUNCTION k6_test_fail_allocation() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'K6_SYNTHETIC_ALLOCATION_FAILURE'; END $$;
      CREATE TRIGGER k6_test_fail_allocation BEFORE INSERT ON payment_allocations
        FOR EACH ROW EXECUTE FUNCTION k6_test_fail_allocation();`);
    const countBefore = (await sql(f, `SELECT (SELECT count(*) FROM customer_account_movements) AS movements,
      (SELECT count(*) FROM accounting_events) AS events,(SELECT count(*) FROM payment_allocations) AS allocations`)).rows[0];
    try {
      await run(retryAt);
      assert.equal((await execution(interruptedMandate.id))?.last_outcome, 'TECHNICAL_ERROR');
      await noEffects(interrupted.loanId);
      assert.deepEqual((await sql(f, `SELECT (SELECT count(*) FROM customer_account_movements) AS movements,
        (SELECT count(*) FROM accounting_events) AS events,(SELECT count(*) FROM payment_allocations) AS allocations`)).rows[0], countBefore);
      assert.equal(await balance(account), '500.00');
      assert.equal((await sql(f, 'SELECT paid_amount::text FROM installments WHERE id=$1', [interrupted.installmentId])).rows[0].paid_amount, '0.00');
    } finally {
      await pool.query('DROP TRIGGER k6_test_fail_allocation ON payment_allocations; DROP FUNCTION k6_test_fail_allocation();');
    }
    await review(interruptedMandate.instrumentId, 'REVOKED');

    const revoked = await disburseLoan();
    const revokedMandate = await startMandate(revoked.loanId);
    const [race] = await Promise.all([run(retryAt), review(revokedMandate.instrumentId, 'REVOKED')]);
    assert.equal((await sql(f, 'SELECT status FROM customer_account_autodebit_mandates WHERE id=$1', [revokedMandate.id])).rows[0].status, 'SUSPENDED');
    const effects = await posted(revoked.loanId);
    // Either the exact payment committed before revocation, or revocation won and no payment posted.
    assert.deepEqual(effects, { payments: race.succeeded, savings_payments: race.succeeded, authorizations: race.succeeded });
    assert.ok(race.succeeded === 0 || race.succeeded === 1);
    await run(new Date(day + 'T16:05:00Z'));
    assert.deepEqual(await posted(revoked.loanId), effects);
    assert.equal(await balance(account), race.succeeded ? '0.00' : '500.00');
  });

  await t.test('política apagada: transferencias y depósitos bloqueados; el retiro sigue disponible', async () => {
    const version = await call(f, () => policies.draftPolicyVersion(req(f, f.ownerId, { title: 'Ahorro empresarial', summary: 'Apagado',
      content: policyContent(false), effectiveFrom: '2020-01-03', idempotencyKey: randomUUID(), expectedVersion: 2 }, { policyId: ids.policy })));
    await call(f, () => policies.transitionPolicyVersion(req(f, approver, { reason: 'Apagar operaciones' }, { versionId: version.id }), 'APPROVE'));
    await rejects(deposit('100.00', [['100.00', 1]]), 'BUSINESS_SAVINGS_NOT_ENABLED');
    await rejects(call(f, () => transfers.createTransfer(req(f, teller, { holderClientId: companyId, destinationAccountId: ids.personAccount,
      amount: '100.00', concept: 'Pago bloqueado', idempotencyKey: randomUUID(), businessInstruction: instructionOf(ids.sigB, ids.sigC) },
    { accountId: ids.account }))), 'BUSINESS_SAVINGS_NOT_ENABLED');
    const out = await withdraw('100.00', [['100.00', 1]], instructionOf(ids.sigB, ids.sigC));
    assert.equal(out.status, 'EXECUTED');
  });

  await t.test('cierre: acto expreso, aprobación independiente de la devolución y cuenta cerrada', async () => {
    const detail = await call(f, () => accounts.accountDetail(req(f, teller, {}, { accountId: ids.account }))) as any;
    const amount = await balance();
    const body = (instruction: unknown) => ({ version: detail.version, method: 'CASH', holderClientId: companyId, expectedAmount: amount,
      destinationAccountId: null, cashSessionId: session, deliveredLines: [], reason: 'Cierre por decisión de la empresa', idempotencyKey: randomUUID(),
      businessInstruction: instruction });
    await rejects(call(f, () => closings.createClosing(req(f, teller, body(null), { accountId: ids.account }))), 'BUSINESS_SAVINGS_INSTRUCTION_REQUIRED');
    // ACCOUNT_CLOSE expreso: un firmante sin el acto no cierra (el revocado tampoco).
    await rejects(call(f, () => closings.createClosing(req(f, teller, body(instructionOf(ids.sigA)), { accountId: ids.account }))),
      'BUSINESS_SAVINGS_SIGNERS_INSUFFICIENT');
    const pending = await call(f, () => closings.createClosing(req(f, teller, body(instructionOf(ids.sigB, ids.sigC)), { accountId: ids.account }))) as any;
    assert.equal(pending.status, 'PENDING');
    const withdrawal = (await sql(f, `SELECT id, version FROM customer_account_withdrawals WHERE account_id=$1 AND status='PENDING_APPROVAL'`,
      [ids.account])).rows[0];
    await rejects(call(f, () => withdrawals.approveWithdrawal(req(f, teller, { version: withdrawal.version }, { withdrawalId: withdrawal.id }))), '');
    await call(f, () => withdrawals.approveWithdrawal(req(f, approver, { version: withdrawal.version }, { withdrawalId: withdrawal.id })));
    const cents = minor(amount);
    const twos = cents / 200000n, rest = (cents % 200000n) / 10000n;
    const delivered: Array<[string, number]> = [['2000.00', Number(twos)], ...(rest ? [['100.00', Number(rest)] as [string, number]] : [])];
    const closing = (await sql(f, `SELECT id, version FROM customer_account_closings WHERE account_id=$1 AND status='PENDING'`, [ids.account])).rows[0];
    const done = await call(f, () => closings.completeClosing(req(f, teller, { version: closing.version, cashSessionId: session,
      deliveredLines: lines(delivered), idempotencyKey: randomUUID() }, { closingId: closing.id }))) as any;
    assert.equal(done.status, 'COMPLETED');
    const account = (await sql(f, `SELECT status FROM customer_accounts WHERE id=$1`, [ids.account])).rows[0];
    assert.equal(account.status, 'CLOSED');
    const acts = (await sql(f, `SELECT act, stage FROM business_savings_authorizations WHERE account_id=$1 AND act='ACCOUNT_CLOSE' ORDER BY stage, created_at`,
      [ids.account])).rows.map((r: any) => `${r.act}:${r.stage}`);
    assert.ok(acts.includes('ACCOUNT_CLOSE:EXECUTION') && acts.includes('ACCOUNT_CLOSE:REQUEST'), acts.join());
  });

  await t.test('aislamiento multiempresa e integridad contable', async () => {
    assert.equal((await sql(other, `SELECT count(*)::int AS n FROM business_savings_authorizations`)).rows[0].n, 0);
    assert.equal((await sql(other, `SELECT count(*)::int AS n FROM business_savings_account_links`)).rows[0].n, 0);
    const reconciled = (await sql(f, `SELECT
        (SELECT coalesce(sum(CASE WHEN direction='CREDIT' THEN amount ELSE -amount END),0)::text FROM customer_account_movements
          WHERE tenant_id=$1 AND account_id=ANY($2::uuid[])) AS ledger,
        (SELECT coalesce(sum(customer_account_ledger_balance_162($1,id)),0)::text FROM unnest($2::uuid[]) AS id) AS balances,
        (SELECT count(*)::int FROM (SELECT entry_id FROM accounting_journal_lines WHERE tenant_id=$1 GROUP BY entry_id HAVING sum(debit) <> sum(credit)) x) AS unbalanced`,
    [f.tenantId, [ids.account, ids.personAccount]])).rows[0];
    assert.equal(reconciled.ledger, reconciled.balances);
    assert.equal(reconciled.unbalanced, 0);
  });
});

function minor(text: string) {
  const [whole, fraction = ''] = text.split('.');
  return BigInt(whole || '0') * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
}

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import type { Request, RequestHandler, Response } from 'express';
import { runWithClientActor } from '../src/core/security/client-access.js';
import type { AuthenticatedRequest } from '../src/shared/types.js';
import { purgeAsOwner } from './helpers/owner-cleanup.js';

/**
 * K3: KYB del cliente empresa integrado con Cumplimiento.
 *
 * Identidad entre sucursales sin revelar datos ajenos; participación sin identificar que bloquea la
 * determinación; perfil de debida diligencia de la empresa sin la licencia de cuentas; screening C3 de la
 * empresa y de sus contrapartes anclado al expediente; PEP de una persona relacionada que exige diligencia
 * reforzada en la matriz KYB; cambio de estructura que marca la determinación; permisos y aislamiento.
 * Nada habilita operaciones financieras. Datos sintéticos.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const RNC_A = '101000015';
const RNC_B = '101000023';

test('PostgreSQL: KYB del cliente empresa y Cumplimiento (K3)', { skip: !enabled }, async (t) => {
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
    'compliance.pep.manage', 'compliance.policies.approve'];
  const setup = await pool.connect();
  try {
    for (const [id, slug] of [[tenantId, 'k3'], [otherTenant, 'k3-otra']]) {
      await setup.query(`INSERT INTO organizations (id, name, slug, currency, timezone) VALUES ($1, $2, $3, 'DOP', 'America/Santo_Domingo')`,
        [id, `Prueba ${slug}`, `${slug}-${id.slice(0, 8)}`]);
    }
    for (const [id, name] of [[owner, 'Dueña K3'], [officer, 'Oficial K3'], [viewer, 'Consulta K3']]) {
      await setup.query(`INSERT INTO users (id, name, username, email, password_hash) VALUES ($1, $2, $3, $4, 'x')`,
        [id, name, `k3-${id.slice(0, 8)}`, `k3-${id.slice(0, 8)}@example.test`]);
    }
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
    const roles = { owner: randomUUID(), officer: randomUUID(), viewer: randomUUID() };
    await setup.query(`INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES ($1, $2, 'OWNER', 'Propietaria', ARRAY['*'], true, true)`, [roles.owner, tenantId]);
    await setup.query(`INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES ($1, $2, 'K3_OFFICER', 'Oficial', $3, false, false)`, [roles.officer, tenantId, officerPermissions]);
    await setup.query(`INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES ($1, $2, 'K3_VIEWER', 'Consulta', ARRAY['clients.view'], false, false)`, [roles.viewer, tenantId]);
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
  const officerAuth = { tenantId, userId: officer, role: 'ADMIN', roleCode: 'K3_OFFICER',
    isTenantOwner: false, permissions: officerPermissions };
  type Auth = typeof ownerAuth;
  const request = (auth: Auth, body: unknown = {}, params: Record<string, string> = {},
    query: Record<string, string> = {}, headers: Record<string, string> = {}) => ({
    auth, body, params, query, headers,
    branchContext: { mode: 'BRANCH', branchId: mainBranch, allowedBranchIds: [mainBranch],
      branches: [{ id: mainBranch, isMain: true, isPrimary: true }] },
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
    email: `k3-${randomUUID().slice(0, 6)}@example.test`, address: 'Av. Sintética 1'
  }))).body.id as string;
  const companyId = await createCompany(RNC_A, 'Grupo Sintético KYB, S.A.');
  const holdingId = await createCompany(RNC_B, 'Inversiones Sintéticas, S.R.L.');
  // Persona cliente atendida en otra sucursal: quien solo ve la principal no la encuentra.
  const northClientId = randomUUID();
  await asTenant(tenantId, async (db) => {
    const policy = (await db.query(`SELECT policy_version_id FROM clients WHERE tenant_id=$1 AND id=$2`, [tenantId, companyId])).rows[0].policy_version_id;
    await db.query(`INSERT INTO clients (id, tenant_id, first_name, last_name, document_type, document_number,
        phone, created_by, approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
      VALUES ($1,$2,'Nora','Norte','CEDULA','40212345679','8095550122',$3,'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
    [northClientId, tenantId, owner, policy, northBranch]);
  });
  const pdf = Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% K3 ${randomUUID()}\n%%EOF`);
  const documentId = (await call(company.postCompanyDocument, request(officerAuth, pdf, { id: companyId }, {}, {
    'x-document-title': 'Acta de asamblea sintética', 'x-document-category': 'MINUTES',
    'x-original-file-name': 'acta.pdf', 'content-type': 'application/pdf', 'idempotency-key': randomUUID()
  }))).body.id as string;
  const relate = (auth: Auth, body: Record<string, unknown>, id = companyId) =>
    call(s.postCompanyRelationship, request(auth, { idempotencyKey: randomUUID(), ...body }, { id }));
  const newPerson = (name: string, cedula: string) => ({ kind: 'PERSON', person: {
    fullName: name, documentType: 'CEDULA', documentNumber: cedula, documentCountry: 'DO', nationality: 'DO' } });
  const ids: Record<string, any> = {};

  await t.test('identidad entre sucursales: se detecta sin revelar el expediente ajeno', async () => {
    const lookup = await inMain(() => call(s.getCompanyPartyLookup, request(officerAuth, {}, { id: companyId },
      { kind: 'PERSON', documentType: 'CEDULA', country: 'DO', number: '402-1234567-9' })));
    assert.equal(lookup.body.client, null, 'el cliente de otra sucursal no se muestra');
    assert.equal(lookup.body.clientElsewhere, true);
    assert.doesNotMatch(JSON.stringify(lookup.body), /Nora|Norte/);
    await rejects(inMain(() => relate(officerAuth, { type: 'SHAREHOLDER', counterpart: newPerson('Nora duplicada', '40212345679'),
      ownershipPercent: '30' })), 'CLIENT_RELATED_PARTY_IS_CLIENT_ELSEWHERE');
    const linked = ids.nora = await inMain(() => relate(officerAuth, { type: 'SHAREHOLDER', ownershipPercent: '30',
      counterpart: { kind: 'CLIENT_BY_DOCUMENT', documentType: 'CEDULA', country: 'DO', number: '40212345679' } }));
    assert.equal(linked.status, 201);
    const structure = await inMain(() => call(s.getCompanyStructure, request(officerAuth, {}, { id: companyId })));
    assert.doesNotMatch(JSON.stringify(structure.body), /Nora|40212345679/, 'el expediente ajeno sigue sin verse');
    assert.equal(await asTenant(tenantId, async (db) => (await db.query(`SELECT count(*)::int AS n FROM client_related_persons`)).rows[0].n), 0);
  });

  await t.test('participación sin identificar bloquea; cadena indirecta completa la calcula exacta', async () => {
    const pending = await call(s.getBeneficialOwners, request(officerAuth, {}, { id: companyId }));
    assert.ok(pending.body.preview.issues.some((i: any) => i.code === 'UNIDENTIFIED_SHARE'), '70 % sin declarar');
    assert.equal(pending.body.preview.blocking, true);
    const rep = await relate(officerAuth, { type: 'LEGAL_REPRESENTATIVE', counterpart: newPerson('Rita Representante', '00113456789') });
    ids.rep = rep.body.id;
    const entity = await relate(officerAuth, { type: 'SHAREHOLDER', ownershipPercent: '70', counterpart: { kind: 'ENTITY',
      entity: { legalName: 'Vehículo Intermedio Ltd.', taxId: 'BVI-778899', taxCountry: 'VG' } } });
    ids.entity = (await asTenant(tenantId, async (db) => (await db.query(
      `SELECT counterpart_entity_id AS id FROM client_company_relationships WHERE id=$1`, [entity.body.id])).rows[0].id));
    await relate(officerAuth, { type: 'SHAREHOLDER', ownershipPercent: '100', holderEntityId: ids.entity,
      counterpart: newPerson('Pedro Final', '00114567890') });
    const done = await call(s.getBeneficialOwners, request(officerAuth, {}, { id: companyId }));
    assert.equal(done.body.preview.blocking, false);
    const pedro = done.body.preview.ownership.find((o: any) => o.party.name === 'Pedro Final');
    assert.equal(pedro.effectivePercent, '70');
    const prepared = await call(s.postBeneficialOwnerDetermination, request(officerAuth,
      { idempotencyKey: randomUUID(), expectedVersion: done.body.latestVersion, expectedFingerprint: done.body.preview.fingerprint,
        justification: 'Cadena completa declarada.' },
      { id: companyId }));
    await call(s.postBeneficialOwnerReview, request(ownerAuth, { action: 'APPROVE' }, { id: companyId, determinationId: prepared.body.id }));
  });

  await t.test('perfil KYB de la empresa sin licencia de cuentas; una persona no tiene expediente KYB', async () => {
    const body = { nationality: 'DO', residenceCountry: 'DO', pepStatus: 'NOT_PEP', economicActivity: 'Comercio mayorista',
      sourceOfFunds: 'BUSINESS', expectedMonthlyBand: 'UP_TO_500K', riskRating: 'MEDIUM', dueDiligenceLevel: 'STANDARD',
      nextReviewOn: '2030-01-01', relationshipPurpose: 'Financiamiento de capital de trabajo',
      expectedActivity: 'Pagos mensuales por transferencia' };
    const saved = await kyb.prepareProfile(request(officerAuth, body, { clientId: companyId }));
    ids.profile = saved.current.id;
    await submitDeclaration(request(ownerAuth, { statement: 'NO_RELEVANT_RELATIONSHIPS' }) as never);
    const reviewed = await kyb.reviewProfile(request(ownerAuth, { decision: 'APPROVED', reason: 'Revisión independiente KYB.' },
      { clientId: companyId, profileId: ids.profile }));
    assert.equal(reviewed.state, 'CURRENT');
    await rejects(kyb.profile(request(officerAuth, {}, { clientId: northClientId })), 'CLIENT_NOT_COMPANY');
  });

  await t.test('screening de la empresa y sus contrapartes con el motor C3, idempotente y validado', async () => {
    const dossier = await kyb.dossier(request(officerAuth, {}, { clientId: companyId }));
    const people = dossier.counterparts.filter((c: any) => c.kind !== 'CLIENT');
    assert.ok(people.some((c: any) => c.kind === 'RELATED_ENTITY'));
    assert.ok(dossier.flags.includes('SCREENING_MISSING'));
    const clients = dossier.counterparts.filter((c: any) => c.kind === 'CLIENT' && c.visible);
    assert.equal(clients.length, 1, 'la persona cliente de otra sucursal se verifica en su propio expediente');
    const subjects = [{ kind: 'COMPANY', id: companyId }, ...[...people, ...clients].map((c: any) => ({ kind: c.kind, id: c.id }))];
    const requestId = randomUUID();
    // Quien no tiene asignada la sucursal del cliente contraparte no lo verifica (161): lo hace quien sí la ve.
    await rejects(kyb.screen(request(officerAuth, { requestId: randomUUID(), subjects }, { clientId: companyId })), 'COMPLIANCE_RISK_ACTOR_FORBIDDEN');
    const runs = await Promise.all([1, 2].map(() => kyb.screen(request(ownerAuth, { requestId, subjects }, { clientId: companyId }))));
    assert.deepEqual(runs[0].ids.sort(), runs[1].ids.sort());
    assert.equal(runs.filter((r) => r.replayed).length, 1);
    assert.equal(runs[0].ids.length, subjects.length);
    const rows = await asTenant(tenantId, async (db) => (await db.query(`SELECT client_id, related_person_id, related_entity_id, incomplete
      FROM compliance_screening_checks WHERE request_id=$1`, [requestId])).rows);
    assert.ok(rows.every((r) => r.client_id === companyId || r.client_id === northClientId), 'ancladas a la empresa o a su propio expediente');
    assert.ok(rows.some((r) => r.client_id === northClientId && !r.related_person_id));
    assert.ok(rows.some((r) => r.related_entity_id === ids.entity));
    assert.ok(rows.every((r) => r.incomplete), 'sin fuentes disponibles la cobertura queda incompleta, nunca completa');
    await rejects(kyb.screen(request(officerAuth, { requestId: randomUUID(), subjects: [{ kind: 'RELATED_PERSON', id: randomUUID() }] },
      { clientId: companyId })), 'COMPLIANCE_SCREENING_SUBJECT_INVALID');
    // La base rechaza anclar una persona a un cliente con el que no tiene relación.
    const person = people.find((c: any) => c.kind === 'RELATED_PERSON')!.id;
    await rejects(asTenant(tenantId, async (db) => {
      await db.query(`SELECT set_config('app.compliance_actor', $1, false)`, [officer]);
      await db.query(`INSERT INTO compliance_screening_checks (tenant_id, client_id, actor_id, request_id, request_hash, coverage,
        candidates, incomplete, related_person_id) VALUES ($1,$2,$3,$4,repeat('a',64),'[]','[]',true,$5)`,
      [tenantId, holdingId, officer, randomUUID(), person]);
    }), 'COMPLIANCE_SCREENING_SUBJECT_INVALID');
    const after = await kyb.dossier(request(officerAuth, {}, { clientId: companyId }));
    assert.ok(!after.flags.includes('SCREENING_MISSING'));
    const listed = await screening.dashboard(Object.assign(request(officerAuth), { query: { clientId: companyId } }) as Request);
    assert.ok(listed.items.some((i: any) => i.subjectKind === 'RELATED_ENTITY' && i.anchorName));
  });

  await t.test('PEP de un representante: marca la empresa y la matriz KYB exige diligencia reforzada', async () => {
    const rita = (await asTenant(tenantId, async (db) => (await db.query(
      `SELECT counterpart_person_id AS id FROM client_company_relationships WHERE id=$1`, [ids.rep])).rows[0].id));
    await screening.addPep(request(officerAuth, { clientId: companyId, relatedPersonId: rita, requestId: randomUUID(),
      observation: 'PEP', source: 'Declaración jurada sintética', reason: 'Representante declara cargo público.' }));
    await rejects(screening.addPep(request(officerAuth, { clientId: holdingId, relatedPersonId: rita, requestId: randomUUID(),
      observation: 'PEP', source: 'Fuente', reason: 'Persona sin relación con esta empresa.' })), 'COMPLIANCE_SCREENING_SUBJECT_INVALID');
    const dossier = await kyb.dossier(request(officerAuth, {}, { clientId: companyId }));
    assert.equal(dossier.companyPep, true);
    assert.ok(dossier.flags.includes('PEP_IN_STRUCTURE'));
    const matrix = { schema: 'compliance-kyb-risk-v1', labels: { structure: 'Complejidad de la estructura', sector: 'Sector' },
      factors: { structure: [{ key: 'simple', label: 'Simple', points: 1 }, { key: 'layered', label: 'Con capas', points: 5 }],
        sector: [{ key: 'commerce', label: 'Comercio', points: 1 }] },
      bands: [{ maxScore: 3, rating: 'MEDIUM', procedure: 'STANDARD', reviewDays: 365, requirements: 'Criterio sintético', minimumEvidence: 0 },
        { maxScore: 6, rating: 'HIGH', procedure: 'ENHANCED', reviewDays: 180, requirements: 'Criterio sintético', minimumEvidence: 1 }] };
    const draft = await policies.createPolicy(request(ownerAuth, { code: 'K3-KYB-RISK-MATRIX', category: 'RISK',
      title: 'Matriz KYB sintética', summary: 'Prueba local', content: JSON.stringify(matrix), effectiveFrom: '2020-01-01',
      idempotencyKey: randomUUID() }));
    await rejects(policies.transitionPolicyVersion(request(ownerAuth, { reason: 'Revisión de matriz' }, { versionId: draft.versionId }), 'APPROVE'),
      'COMPLIANCE_SELF_DECISION_FORBIDDEN');
    await submitDeclaration(request(officerAuth, { statement: 'NO_RELEVANT_RELATIONSHIPS' }) as never);
    await policies.transitionPolicyVersion(request(officerAuth, { reason: 'Revisión de matriz' }, { versionId: draft.versionId }), 'APPROVE');
    const loaded = await risk.riskDossier(request(ownerAuth, {}, { clientId: companyId }));
    assert.equal(loaded.matrixCode, 'K3-KYB-RISK-MATRIX');
    assert.equal(loaded.companyPep, true);
    assert.ok(loaded.documents.some((d: any) => d.id === documentId));
    const prepare = (selections: Record<string, string>, documentIds: string[] = []) => risk.prepareRisk(request(ownerAuth, {
      profileId: ids.profile, policyVersionId: draft.versionId, idempotencyKey: randomUUID(), reason: 'Evaluación KYB sintética',
      selections, documentIds }, { clientId: companyId }));
    await rejects(prepare({ structure: 'simple', sector: 'commerce' }), 'COMPLIANCE_RISK_PEP_ENHANCED');
    await rejects(prepare({ structure: 'simple' }), 'COMPLIANCE_MATRIX_SELECTION_INVALID');
    await rejects(prepare({ structure: 'layered', sector: 'commerce' }), 'COMPLIANCE_RISK_EVIDENCE_INVALID');
    const ok = await prepare({ structure: 'layered', sector: 'commerce' }, [documentId]);
    const history = (await risk.riskDossier(request(ownerAuth, {}, { clientId: companyId }))).history;
    const saved = history.find((h: any) => h.id === ok.id);
    assert.equal(saved.result.band.procedure, 'ENHANCED');
    assert.equal(saved.evidence[0].id, documentId);
  });

  await t.test('un cambio en la propiedad marca la determinación y reabre la participación sin identificar', async () => {
    assert.ok(!(await kyb.dossier(request(officerAuth, {}, { clientId: companyId }))).flags.includes('BENEFICIAL_OWNER_STALE'));
    await call(s.postCompanyRelationshipEnd, request(officerAuth, { reason: 'Venta de acciones sintética.' },
      { id: companyId, relationshipId: ids.nora.body.id }));
    const after = await kyb.dossier(request(officerAuth, {}, { clientId: companyId }));
    assert.ok(after.flags.includes('BENEFICIAL_OWNER_STALE'));
    assert.ok(after.beneficialOwners.issues.includes('UNIDENTIFIED_SHARE'));
    assert.ok(after.flags.includes('STRUCTURE_INCONSISTENT'));
  });

  await t.test('permisos, aislamiento y bloqueo financiero intacto', async () => {
    const dossier = await kyb.dossier(request(officerAuth, {}, { clientId: companyId }));
    assert.equal(dossier.financialOperationsEnabled, false);
    const other = { ...ownerAuth, tenantId: otherTenant };
    await rejects(kyb.dossier(request(other, {}, { clientId: companyId })), 'CLIENT_NOT_FOUND');
    assert.equal(await asTenant(otherTenant, async (db) => (await db.query(
      `SELECT count(*)::int AS n FROM compliance_screening_checks WHERE client_id=$1`, [companyId])).rows[0].n), 0);
    const list = await kyb.list(request(officerAuth));
    assert.ok(list.items.some((i: any) => i.clientId === companyId && i.pepInStructure));
    assert.ok(!list.items.some((i: any) => i.clientId === northClientId), 'una persona no aparece en la bandeja KYB');
    const locks = await asTenant(tenantId, async (db) => (await db.query(`SELECT count(*)::int AS n FROM pg_trigger
      WHERE tgname LIKE '%business_client%' OR tgname LIKE '%company%financial%' OR tgname LIKE '%_201'`)).rows[0].n);
    assert.ok(locks > 0, 'los bloqueos financieros de 201 siguen presentes');
  });
});

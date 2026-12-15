import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import type { Request, RequestHandler, Response } from 'express';
import { runWithBranchContext } from '../src/core/database/branch-request-context.js';
import { runWithClientActor } from '../src/core/security/client-access.js';
import type { AuthenticatedRequest } from '../src/shared/types.js';
import { purgeAsOwner } from './helpers/owner-cleanup.js';

/**
 * K2: estructura societaria, representación y beneficiarios finales de un cliente empresa.
 *
 * Un cliente existente se relaciona sin duplicarse; una persona relacionada se reutiliza entre
 * expedientes; la participación indirecta se calcula exacta; ciclos y cadenas incompletas bloquean;
 * poderes y determinaciones los decide otra persona (también el propietario); un poder vencido no
 * representa; y nada habilita operaciones financieras. Datos sintéticos.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const RNC_A = '101000015';
const RNC_B = '101000023';

test('PostgreSQL: estructura societaria y beneficiarios finales (K2)', { skip: !enabled }, async (t) => {
  const { pool } = await import('../src/core/database/database.js');
  const customers = await import('../src/modules/customers/customers.service.js');
  const company = await import('../src/modules/customers/client-company.service.js');
  const s = await import('../src/modules/customers/client-company-structure.service.js');

  const tenantId = randomUUID();
  const otherTenant = randomUUID();
  const owner = randomUUID();
  const officer = randomUUID();
  const viewer = randomUUID();
  const users = [owner, officer, viewer];
  let branchId = '';
  const setup = await pool.connect();
  try {
    for (const [id, slug] of [[tenantId, 'k2'], [otherTenant, 'k2-otra']]) {
      await setup.query(`INSERT INTO organizations (id, name, slug, currency, timezone) VALUES ($1, $2, $3, 'DOP', 'America/Santo_Domingo')`,
        [id, `Prueba ${slug}`, `${slug}-${id.slice(0, 8)}`]);
    }
    for (const [id, name] of [[owner, 'Dueña K2'], [officer, 'Oficial K2'], [viewer, 'Consulta K2']]) {
      await setup.query(`INSERT INTO users (id, name, username, email, password_hash) VALUES ($1, $2, $3, $4, 'x')`,
        [id, name, `k2-${id.slice(0, 8)}`, `k2-${id.slice(0, 8)}@example.test`]);
    }
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
    const roles = { owner: randomUUID(), officer: randomUUID(), viewer: randomUUID() };
    await setup.query(`INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES ($1, $2, 'OWNER', 'Propietaria', ARRAY['*'], true, true)`, [roles.owner, tenantId]);
    await setup.query(`INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES ($1, $2, 'K2_OFFICER', 'Oficial', ARRAY['clients.view','clients.create','clients.edit','clients.company.manage','clients.company.review','clients.related.view'], false, false)`, [roles.officer, tenantId]);
    await setup.query(`INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES ($1, $2, 'K2_VIEWER', 'Consulta', ARRAY['clients.view'], false, false)`, [roles.viewer, tenantId]);
    await setup.query(`INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1, $2, 'OWNER', $3)`, [tenantId, owner, roles.owner]);
    await setup.query(`INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1, $2, 'ADMIN', $3)`, [tenantId, officer, roles.officer]);
    await setup.query(`INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1, $2, 'ADMIN', $3)`, [tenantId, viewer, roles.viewer]);
    await setup.query(`INSERT INTO subscriptions (tenant_id, plan_id, status, billing_authority) SELECT $1, id, 'ACTIVE', 'LOCAL_LEGACY' FROM plans WHERE code = 'ADVANCED'`, [tenantId]);
    branchId = (await setup.query(`SELECT id FROM branches WHERE tenant_id = $1 AND is_main`, [tenantId])).rows[0].id;
  } finally {
    setup.release();
  }
  t.after(() => purgeAsOwner(pool, [tenantId, otherTenant], users));

  const ownerAuth = { tenantId, userId: owner, role: 'OWNER', roleCode: 'OWNER', isTenantOwner: true, permissions: ['*'] };
  const officerAuth = { tenantId, userId: officer, role: 'ADMIN', roleCode: 'K2_OFFICER',
    isTenantOwner: false, permissions: ['clients.view', 'clients.scope.legacy', 'clients.create', 'clients.edit',
      'clients.company.manage', 'clients.company.review', 'clients.related.view'] };
  const viewerAuth = { tenantId, userId: viewer, role: 'ADMIN', roleCode: 'K2_VIEWER',
    isTenantOwner: false, permissions: ['clients.view', 'clients.scope.legacy'] };
  type Auth = typeof ownerAuth;
  const request = (auth: Auth, body: unknown = {}, params: Record<string, string> = {},
    query: Record<string, string> = {}, headers: Record<string, string> = {}) => ({
    auth, body, params, query, headers,
    branchContext: { mode: 'BRANCH', branchId, allowedBranchIds: [branchId],
      branches: [{ id: branchId, isMain: true, isPrimary: true }] },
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
  const rejects = async (work: Promise<unknown>, code: string, status?: number) => {
    let caught: any;
    try { await work; } catch (error) { caught = error; }
    assert.ok(caught, `se esperaba ${code}`);
    const text = `${caught.code ?? ''} ${caught.message ?? ''} ${JSON.stringify(caught.issues ?? '')}`;
    assert.ok(caught.code === code || text.includes(code), `se esperaba ${code}, llegó ${text}`);
    if (status) assert.equal(caught.status, status);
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

  // Empresas, una persona cliente y un documento de respaldo.
  const createCompany = async (rnc: string, name: string) => (await call(customers.postClients, request(ownerAuth, {
    partyType: 'COMPANY', documentNumber: rnc, legalName: name, phone: '8095550111',
    email: `k2-${randomUUID().slice(0, 6)}@example.test`, address: 'Av. Sintética 1'
  }))).body.id as string;
  const companyId = await createCompany(RNC_A, 'Holding Sintético, S.A.');
  const secondCompanyId = await createCompany(RNC_B, 'Comercial Sintética, S.R.L.');
  const personClientId = (await call(customers.postClients, request(ownerAuth, {
    documentType: 'CEDULA', documentNumber: '00112345678', firstName: 'Ana', lastName: 'Cliente', phone: '8095550100',
    email: 'ana-k2@example.test'
  }))).body.id as string;
  const pdf = Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% K2 ${randomUUID()}\n%%EOF`);
  const documentId = (await call(company.postCompanyDocument, request(officerAuth, pdf, { id: companyId }, {}, {
    'x-document-title': 'Poder notarial sintético', 'x-document-category': 'POWER_OF_ATTORNEY',
    'x-original-file-name': 'poder.pdf', 'content-type': 'application/pdf', 'idempotency-key': randomUUID()
  }))).body.id as string;

  const relate = (auth: Auth, body: Record<string, unknown>, id = companyId) =>
    call(s.postCompanyRelationship, request(auth, { idempotencyKey: randomUUID(), ...body }, { id }));
  const newPerson = (name: string, cedula: string) => ({ kind: 'PERSON', person: {
    fullName: name, documentType: 'CEDULA', documentNumber: cedula, documentCountry: 'DO', nationality: 'DO',
    address: 'Calle Sintética 5' } });
  const ids: Record<string, string> = {};

  await t.test('relacionar un cliente existente no lo duplica; registrar su documento como persona se rechaza', async () => {
    const lookup = await call(s.getCompanyPartyLookup, request(officerAuth, {}, { id: companyId },
      { kind: 'PERSON', documentType: 'CEDULA', country: 'DO', number: '001-1234567-8' }));
    assert.equal(lookup.body.client.id, personClientId, 'la búsqueda ofrece primero el cliente existente');
    const linked = await relate(officerAuth, { type: 'SHAREHOLDER', counterpart: { kind: 'CLIENT', clientId: personClientId }, ownershipPercent: '30' });
    assert.equal(linked.status, 201);
    ids.anaShare = linked.body.id;
    await rejects(relate(officerAuth, { type: 'DIRECTOR', counterpart: newPerson('Ana duplicada', '00112345678') }), 'CLIENT_RELATED_PARTY_IS_CLIENT');
    const persons = await asTenant(tenantId, async (db) => (await db.query(`SELECT count(*)::int AS n FROM client_related_persons`)).rows[0].n);
    assert.equal(persons, 0);
  });

  await t.test('persona relacionada nueva y reutilización entre expedientes', async () => {
    const first = await relate(officerAuth, { type: 'SHAREHOLDER', counterpart: newPerson('Bruno Relacionado', '40212345671'), ownershipPercent: '20' });
    ids.brunoShare = first.body.id;
    const again = await relate(officerAuth, { type: 'SENIOR_MANAGER', counterpart: newPerson('Bruno Relacionado', '402-1234567-1'),
      positionTitle: 'Gerente general', managementRank: 1 }, secondCompanyId);
    assert.equal(again.status, 201);
    const rows = await asTenant(tenantId, async (db) => (await db.query(
      `SELECT count(DISTINCT counterpart_person_id)::int AS persons, count(*)::int AS relationships
         FROM client_company_relationships WHERE counterpart_person_id IS NOT NULL`)).rows[0]);
    assert.deepEqual(rows, { persons: 1, relationships: 2 }, 'la misma persona en dos expedientes, un solo registro');
  });

  await t.test('cadena con entidad intermedia: socios de la entidad y validaciones de la base', async () => {
    const entity = await relate(officerAuth, { type: 'SHAREHOLDER', ownershipPercent: '50',
      counterpart: { kind: 'ENTITY', entity: { legalName: 'Inversiones Offshore Ltd.', taxId: 'PA-998877', taxCountry: 'PA' } } });
    const entityId = await asTenant(tenantId, async (db) => (await db.query(
      `SELECT counterpart_entity_id AS id FROM client_company_relationships WHERE id = $1`, [entity.body.id])).rows[0].id);
    ids.entity = entityId;
    ids.entityShare = entity.body.id;
    // Carla tiene 40 % de la entidad: 50 % × 40 % = 20 % indirecto. Dario: 60 % → 30 %.
    ids.carla = (await relate(officerAuth, { type: 'SHAREHOLDER', holderEntityId: entityId, ownershipPercent: '40',
      counterpart: newPerson('Carla Indirecta', '40298765432') })).body.id;
    await relate(officerAuth, { type: 'SHAREHOLDER', holderEntityId: entityId, ownershipPercent: '60',
      counterpart: newPerson('Dario Indirecto', '40211122233') });
    // Base: la entidad del titular debe estar en la estructura; la representación es de personas naturales.
    await rejects(relate(officerAuth, { type: 'SHAREHOLDER', holderEntityId: randomUUID(), ownershipPercent: '10',
      counterpart: newPerson('Fuera', '40255566677') }), 'CLIENT_COMPANY_RELATIONSHIP_HOLDER_NOT_IN_STRUCTURE');
    await rejects(relate(officerAuth, { type: 'LEGAL_REPRESENTATIVE', counterpart: { kind: 'CLIENT', clientId: secondCompanyId } }),
      'CLIENT_COMPANY_RELATIONSHIP_REQUIRES_PERSON');
    await rejects(relate(officerAuth, { type: 'SHAREHOLDER', counterpart: { kind: 'CLIENT', clientId: companyId }, ownershipPercent: '5' }), '23514');
    await asTenant(tenantId, async (db) => {
      await rejects(db.query(`UPDATE client_company_relationships SET ownership_percent = 99 WHERE id = $1`, [ids.anaShare]),
        'CLIENT_COMPANY_RELATIONSHIP_IMMUTABLE');
      await rejects(db.query(`DELETE FROM client_company_relationships WHERE id = $1`, [ids.anaShare]), 'CLIENT_COMPANY_RELATIONSHIP_IMMUTABLE');
      await rejects(db.query(`UPDATE client_related_persons SET document_number = '40200000000', version = version + 1,
        updated_by = $1, updated_at = now()`, [officer]), 'CLIENT_RELATED_PARTY_IMMUTABLE');
    });
  });

  await t.test('beneficiarios finales: 20 % exacto directo e indirecto califican', async () => {
    const view = await call(s.getBeneficialOwners, request(officerAuth, {}, { id: companyId }));
    const preview = view.body.preview;
    assert.equal(preview.method, 'OWNERSHIP');
    const byName = Object.fromEntries(preview.ownership.map((o: any) => [o.party.name, o.effectivePercent]));
    assert.deepEqual(byName, { 'Ana Cliente': '30', 'Bruno Relacionado': '20', 'Carla Indirecta': '20', 'Dario Indirecto': '30' });
    assert.equal(preview.owners.length, 4);
    assert.equal(preview.blocking, false);
    ids.fingerprint = preview.fingerprint;
  });

  await t.test('determinación: la prepara uno y la aprueba otro, también la propietaria; sin carreras', async () => {
    const body = { justification: 'Estructura declarada por la empresa con su acta de accionistas.', expectedVersion: 0,
      expectedFingerprint: ids.fingerprint, idempotencyKey: randomUUID() };
    const [a, b] = await Promise.all([
      call(s.postBeneficialOwnerDetermination, request(ownerAuth, body, { id: companyId })),
      call(s.postBeneficialOwnerDetermination, request(ownerAuth, body, { id: companyId }))
    ]);
    assert.equal(a.body.id, b.body.id, 'la misma clave no prepara dos determinaciones');
    await rejects(call(s.postBeneficialOwnerReview, request(ownerAuth, { action: 'APPROVE' }, { id: companyId, determinationId: a.body.id })),
      'BENEFICIAL_OWNERS_SELF_REVIEW', 403);
    const approved = await call(s.postBeneficialOwnerReview, request(officerAuth, { action: 'APPROVE' }, { id: companyId, determinationId: a.body.id }));
    assert.equal(approved.body.status, 'APPROVED');
    await asTenant(tenantId, async (db) => {
      await rejects(db.query(`UPDATE client_beneficial_owner_determinations SET owners = '[]' WHERE id = $1`, [a.body.id]),
        'CLIENT_BENEFICIAL_OWNERS_IMMUTABLE');
      await rejects(db.query(`UPDATE client_beneficial_owner_determinations SET reviewed_by = prepared_by WHERE id = $1`, [a.body.id]), '');
    });
  });

  await t.test('una estructura cambiada deja la determinación desactualizada y no se aprueba', async () => {
    const view = await call(s.getBeneficialOwners, request(officerAuth, {}, { id: companyId }));
    const pending = await call(s.postBeneficialOwnerDetermination, request(officerAuth, {
      justification: 'Nueva revisión periódica de la estructura.', expectedVersion: 1,
      expectedFingerprint: view.body.preview.fingerprint, idempotencyKey: randomUUID() }, { id: companyId }));
    await relate(officerAuth, { type: 'DIRECTOR', counterpart: newPerson('Elena Directora', '40233344455') });
    const after = await call(s.getBeneficialOwners, request(ownerAuth, {}, { id: companyId }));
    assert.equal(after.body.current.stale, true);
    assert.equal(after.body.pending.stale, true);
    await rejects(call(s.postBeneficialOwnerReview, request(ownerAuth, { action: 'APPROVE' }, { id: companyId, determinationId: pending.body.id })),
      'BENEFICIAL_OWNERS_STALE');
    await call(s.postBeneficialOwnerReview, request(ownerAuth, { action: 'REJECT', notes: 'Estructura cambió.' }, { id: companyId, determinationId: pending.body.id }));
    await rejects(call(s.postBeneficialOwnerDetermination, request(officerAuth, {
      justification: 'Con huella antigua.', expectedVersion: 2, expectedFingerprint: view.body.preview.fingerprint,
      idempotencyKey: randomUUID() }, { id: companyId })), 'BENEFICIAL_OWNERS_STRUCTURE_CHANGED');
  });

  await t.test('ciclo entre expedientes bloquea la aprobación, también en la base', async () => {
    // La segunda empresa tiene como socia a la primera, y la primera a la segunda.
    await relate(officerAuth, { type: 'SHAREHOLDER', counterpart: { kind: 'CLIENT', clientId: companyId }, ownershipPercent: '100' }, secondCompanyId);
    await relate(officerAuth, { type: 'SHAREHOLDER', counterpart: { kind: 'CLIENT', clientId: secondCompanyId }, ownershipPercent: '1' });
    const view = await call(s.getBeneficialOwners, request(officerAuth, {}, { id: companyId }));
    const codes = view.body.preview.issues.map((i: any) => i.code);
    assert.ok(codes.includes('CYCLE'), `ciclo detectado: ${codes}`);
    assert.ok(codes.includes('OVER_100'), '30 + 20 + 50 + 1 supera el 100 %');
    assert.equal(view.body.preview.blocking, true);
    const blocked = await call(s.postBeneficialOwnerDetermination, request(officerAuth, {
      justification: 'Se documenta el ciclo para su corrección.', expectedVersion: view.body.latestVersion,
      expectedFingerprint: view.body.preview.fingerprint, idempotencyKey: randomUUID() }, { id: companyId }));
    await rejects(call(s.postBeneficialOwnerReview, request(ownerAuth, { action: 'APPROVE' }, { id: companyId, determinationId: blocked.body.id })),
      'BENEFICIAL_OWNERS_BLOCKED');
    await asTenant(tenantId, async (db) => {
      await rejects(db.query(`UPDATE client_beneficial_owner_determinations SET status = 'APPROVED', reviewed_by = $2, reviewed_at = now()
        WHERE id = $1`, [blocked.body.id, owner]), 'client_bo_determinations_blocking_check');
    });
    await call(s.postBeneficialOwnerReview, request(ownerAuth, { action: 'REJECT', notes: 'Corregir el ciclo.' }, { id: companyId, determinationId: blocked.body.id }));
  });

  await t.test('poderes: revisión independiente, verificación del acto y bloqueo financiero intacto', async () => {
    const rep = await relate(officerAuth, { type: 'LEGAL_REPRESENTATIVE', counterpart: { kind: 'CLIENT', clientId: personClientId },
      positionTitle: 'Presidenta' });
    ids.rep = rep.body.id;
    await rejects(call(s.postRepresentationPower, request(officerAuth, { relationshipId: ids.anaShare, acts: ['LOAN_REQUEST'],
      signatureMode: 'INDIVIDUAL', requiredSignatures: 1, validFrom: '2026-01-01', documentId, idempotencyKey: randomUUID() }, { id: companyId })),
      'CLIENT_REPRESENTATION_POWER_REQUIRES_REPRESENTATIVE');
    await rejects(call(s.postRepresentationPower, request(officerAuth, { relationshipId: rep.body.id, acts: ['LOAN_REQUEST'],
      signatureMode: 'JOINT', requiredSignatures: 1, validFrom: '2026-01-01', documentId, idempotencyKey: randomUUID() }, { id: companyId })), 'firma conjunta');
    const power = await call(s.postRepresentationPower, request(officerAuth, { relationshipId: rep.body.id,
      acts: ['LOAN_REQUEST', 'CONTRACT_SIGN'], limits: 'Hasta el monto aprobado por la asamblea', signatureMode: 'INDIVIDUAL',
      requiredSignatures: 1, validFrom: '2026-01-01', validUntil: '2099-12-31', documentId, idempotencyKey: randomUUID() }, { id: companyId }));
    assert.equal(power.status, 201);
    await rejects(call(s.postRepresentationPowerReview, request(officerAuth, { action: 'APPROVE' }, { id: companyId, powerId: power.body.id })),
      'CLIENT_REPRESENTATION_POWER_SELF_REVIEW', 403);
    const pendingCheck = await call(s.getRepresentationCheck, request(viewerAuth, {}, { id: companyId }, { act: 'LOAN_REQUEST' }));
    assert.equal(pendingCheck.body.representationAvailable, false);
    await call(s.postRepresentationPowerReview, request(ownerAuth, { action: 'APPROVE' }, { id: companyId, powerId: power.body.id }));
    const check = await call(s.getRepresentationCheck, request(viewerAuth, {}, { id: companyId }, { act: 'LOAN_REQUEST' }));
    assert.equal(check.body.representationAvailable, true);
    assert.equal(check.body.representatives[0].name, 'Ana Cliente');
    assert.equal(check.body.financialOperationsEnabled, false);
    const notCovered = await call(s.getRepresentationCheck, request(viewerAuth, {}, { id: companyId }, { act: 'ACCOUNT_WITHDRAW' }));
    assert.equal(notCovered.body.representationAvailable, false);
    // El bloqueo de 201 sigue: una empresa no recibe préstamos aunque tenga representante.
    const loanGuard = await asTenant(tenantId, async (db) => (await db.query(
      `SELECT count(*)::int AS n FROM pg_trigger WHERE tgname IN ('loans_company_guard_201','account_parties_company_guard_201','party_affiliations_company_guard_201')`)).rows[0].n);
    assert.equal(loanGuard, 3);
    ids.power = power.body.id;
  });

  await t.test('un poder vencido no representa y lo explica', async () => {
    const rep = await relate(officerAuth, { type: 'ATTORNEY_IN_FACT', counterpart: newPerson('Fabio Apoderado', '40244455566') });
    const expired = await call(s.postRepresentationPower, request(officerAuth, { relationshipId: rep.body.id, acts: ['ACCOUNT_OPEN'],
      signatureMode: 'INDIVIDUAL', requiredSignatures: 1, validFrom: '2024-01-01', validUntil: '2025-03-03', documentId,
      idempotencyKey: randomUUID() }, { id: companyId }));
    await call(s.postRepresentationPowerReview, request(ownerAuth, { action: 'APPROVE' }, { id: companyId, powerId: expired.body.id }));
    const check = await call(s.getRepresentationCheck, request(viewerAuth, {}, { id: companyId }, { act: 'ACCOUNT_OPEN' }));
    assert.equal(check.body.representationAvailable, false);
    assert.ok(check.body.blockedReasons.some((r: string) => r.includes('venció el 2025-03-03')), JSON.stringify(check.body.blockedReasons));
    const list = await call(s.getRepresentationPowers, request(viewerAuth, {}, { id: companyId }));
    assert.equal(list.body.items.find((p: any) => p.id === expired.body.id).effect, 'EXPIRED');
  });

  await t.test('terminar la relación revoca sus poderes y termina la cadena que dependía de ella', async () => {
    const ended = await call(s.postCompanyRelationshipEnd, request(officerAuth, { reason: 'Renuncia presentada' }, { id: companyId, relationshipId: ids.rep }));
    assert.equal(ended.body.revokedPowers, 1);
    const check = await call(s.getRepresentationCheck, request(viewerAuth, {}, { id: companyId }, { act: 'LOAN_REQUEST' }));
    assert.equal(check.body.representationAvailable, false);
    const chain = await call(s.postCompanyRelationshipEnd, request(officerAuth, { reason: 'Venta de la participación' }, { id: companyId, relationshipId: ids.entityShare }));
    assert.equal(chain.body.endedRelationships, 3, 'la entidad y sus dos socios');
    await rejects(call(s.postCompanyRelationshipEnd, request(officerAuth, { reason: 'Otra vez' }, { id: companyId, relationshipId: ids.entityShare })),
      'CLIENT_COMPANY_RELATIONSHIP_ENDED');
    const view = await call(s.getCompanyStructure, request(viewerAuth, {}, { id: companyId }));
    assert.equal(view.body.relationships.filter((r: any) => r.status === 'ENDED').length, 4);
  });

  await t.test('privacidad: sin clients.related.view el documento sale enmascarado; con él, completo', async () => {
    const masked = await call(s.getCompanyStructure, request(viewerAuth, {}, { id: companyId }));
    const bruno = (rows: any[]) => rows.find((r) => r.counterpart.name === 'Bruno Relacionado').counterpart;
    assert.equal(bruno(masked.body.relationships).document.number, '•••5671');
    assert.equal(bruno(masked.body.relationships).address, null);
    assert.equal(masked.body.canManage, false);
    const full = await call(s.getCompanyStructure, request(officerAuth, {}, { id: companyId }));
    assert.equal(bruno(full.body.relationships).document.number, '40212345671');
  });

  await t.test('aislamiento entre empresas usuarias y rol runtime sin DELETE ni TRUNCATE', async () => {
    await asTenant(otherTenant, async (db) => {
      for (const table of ['client_related_persons', 'client_related_entities', 'client_company_relationships',
        'client_representation_powers', 'client_beneficial_owner_determinations']) {
        assert.equal((await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0, `${table} aislado`);
      }
    });
    assert.ok(process.env.ACCOUNTS_RUNTIME_DATABASE_URL, 'falta la conexión del rol runtime');
    const runtime = new pg.Pool({ connectionString: process.env.ACCOUNTS_RUNTIME_DATABASE_URL });
    try {
      const rdb = await runtime.connect();
      try {
        await rdb.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
        assert.ok((await rdb.query(`SELECT count(*)::int AS n FROM client_company_counterparties_206`)).rows[0].n > 0);
        await rejects(rdb.query(`DELETE FROM client_company_relationships WHERE company_client_id = $1`, [companyId]), '42501');
        await rejects(rdb.query(`TRUNCATE client_related_persons`), '42501');
        await rejects(rdb.query(`DELETE FROM client_company_counterparties_206`), '42501');
      } finally {
        rdb.release();
      }
    } finally {
      await runtime.end();
    }
  });
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import type { Request, RequestHandler, Response } from 'express';
import { purgeAsOwner } from './helpers/owner-cleanup.js';
import { runWithClientActor } from '../src/core/security/client-access.js';
import { runWithBranchContext } from '../src/core/database/branch-request-context.js';
import type { AuthenticatedRequest } from '../src/shared/types.js';

/**
 * K1: clientes empresa en el modelo único de clientes.
 *
 * Alta con RNC válido y sin duplicar, personas existentes intactas, naturaleza
 * inmutable, nombre visible y búsqueda por razón social o nombre comercial,
 * perfil societario versionado con revisión de otra persona (también para el
 * propietario), documentos conservados y, sobre todo, ninguna operación
 * financiera para una empresa: la base rechaza préstamos, cuentas y
 * afiliaciones también ante SQL directo. Datos sintéticos.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
// RNC sintéticos con dígito verificador válido (algoritmo de la DGII).
const RNC_A = '101000015';
const RNC_B = '101000023';

test('PostgreSQL: clientes empresa (K1)', { skip: !enabled }, async (t) => {
  const { pool } = await import('../src/core/database/database.js');
  const customers = await import('../src/modules/customers/customers.service.js');
  const company = await import('../src/modules/customers/client-company.service.js');
  const { clientNameSql } = await import('../src/shared/client-display-name.js');
  const { isValidDominicanRnc } = await import('../src/shared/dominican.js');
  assert.ok(isValidDominicanRnc(RNC_A) && isValidDominicanRnc(RNC_B), 'los RNC sintéticos deben ser válidos');

  const tenantId = randomUUID();
  const otherTenant = randomUUID();
  const owner = randomUUID();
  const officer = randomUUID();
  const officerPermissions = ['clients.view', 'clients.scope.legacy', 'clients.create',
    'clients.edit', 'clients.company.manage', 'clients.company.review'];
  const users = [owner, officer];
  let branchId = '';
  let personId = '';
  const setup = await pool.connect();
  try {
    for (const [id, slug] of [[tenantId, 'k1'], [otherTenant, 'k1-otra']]) {
      await setup.query(`INSERT INTO organizations (id, name, slug, currency, timezone) VALUES ($1, $2, $3, 'DOP', 'America/Santo_Domingo')`,
        [id, `Prueba ${slug}`, `${slug}-${id.slice(0, 8)}`]);
    }
    for (const [id, name] of [[owner, 'Dueña K1'], [officer, 'Oficial K1']]) {
      await setup.query(`INSERT INTO users (id, name, username, email, password_hash) VALUES ($1, $2, $3, $4, 'x')`,
        [id, name, `k1-${id.slice(0, 8)}`, `k1-${id.slice(0, 8)}@example.test`]);
    }
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
    const ownerRole = randomUUID();
    const officerRole = randomUUID();
    await setup.query(`INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES ($1, $2, 'OWNER', 'Propietaria', ARRAY['*'], true, true)`, [ownerRole, tenantId]);
    await setup.query(`INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES ($1, $2, 'K1_OFFICER', 'Oficial', $3, false, false)`, [officerRole, tenantId, officerPermissions]);
    await setup.query(`INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1, $2, 'OWNER', $3)`, [tenantId, owner, ownerRole]);
    await setup.query(`INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1, $2, 'ADMIN', $3)`, [tenantId, officer, officerRole]);
    await setup.query(`INSERT INTO subscriptions (tenant_id, plan_id, status, billing_authority) SELECT $1, id, 'ACTIVE', 'LOCAL_LEGACY' FROM plans WHERE code = 'ADVANCED'`, [tenantId]);
    branchId = (await setup.query(`SELECT id FROM branches WHERE tenant_id = $1 AND is_main`, [tenantId])).rows[0].id;
  } finally {
    setup.release();
  }
  t.after(() => purgeAsOwner(pool, [tenantId, otherTenant], users));

  const ownerAuth = { tenantId, userId: owner, role: 'OWNER', roleCode: 'OWNER', isTenantOwner: true, permissions: ['*'] };
  const officerAuth = { tenantId, userId: officer, role: 'ADMIN', roleCode: 'K1_OFFICER',
    isTenantOwner: false, permissions: officerPermissions };
  type Auth = typeof ownerAuth;
  const request = (auth: Auth, body: unknown = {}, params: Record<string, string> = {},
    query: Record<string, string> = {}, headers: Record<string, string> = {}) => ({
    auth, body, params, query, headers,
    branchContext: { mode: 'BRANCH', branchId, allowedBranchIds: [branchId],
      branches: [{ id: branchId, isMain: true, isPrimary: true }] },
    get: (name: string) => headers[name.toLowerCase()]
  }) as unknown as Request;
  /** Llama al manejador como Express: devuelve el estado y el cuerpo, o el error que pasó a next. */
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
  const companyBody = (overrides: Record<string, unknown> = {}) => ({
    partyType: 'COMPANY', documentNumber: RNC_A, legalName: 'Distribuidora Caribe, S.R.L.',
    tradeName: 'Caribe Express', phone: '8095550111', email: `empresa-${randomUUID().slice(0, 6)}@example.test`,
    address: 'Av. Winston Churchill 10, Santo Domingo', ...overrides
  });

  let companyId = '';

  await t.test('una persona se registra igual que antes y queda PERSON', async () => {
    const created = await call(customers.postClients, request(ownerAuth, {
      documentType: 'CEDULA', documentNumber: '00112345678', firstName: 'Ana', lastName: 'Pérez',
      phone: '8095550100', email: 'ana-k1@example.test'
    }));
    assert.equal(created.status, 201);
    assert.equal(created.body.partyType, 'PERSON');
    assert.equal(created.body.firstName, 'Ana');
    assert.equal(created.body.legalName, null);
    personId = created.body.id;
  });

  await t.test('alta de empresa: RNC válido, razón social y nombre comercial', async () => {
    const created = await call(customers.postClients, request(ownerAuth, companyBody()));
    assert.equal(created.status, 201);
    companyId = created.body.id;
    assert.equal(created.body.partyType, 'COMPANY');
    assert.equal(created.body.documentType, 'RNC');
    assert.equal(created.body.legalName, 'Distribuidora Caribe, S.R.L.');
    assert.equal(created.body.tradeName, 'Caribe Express');
    // Red de compatibilidad: la razón social en first_name y apellido vacío (app móvil instalada).
    assert.equal(created.body.firstName, 'Distribuidora Caribe, S.R.L.');
    assert.equal(created.body.lastName, '');
  });

  await t.test('RNC inválido, duplicado, cédula o nombre de persona en una empresa: rechazados', async () => {
    await rejects(call(customers.postClients, request(ownerAuth, companyBody({ documentNumber: '101000016' }))), 'El RNC no es válido');
    const duplicated = await call(customers.postClients, request(ownerAuth, companyBody({ legalName: 'Otra razón' })))
      .catch((error) => error);
    assert.equal(duplicated.code, '23505', 'el RNC no se repite en la empresa');
    await rejects(call(customers.postClients, request(ownerAuth, companyBody({ documentType: 'CEDULA', documentNumber: RNC_B }))), 'invalid_value');
    await rejects(call(customers.postClients, request(ownerAuth, companyBody({ documentNumber: RNC_B, firstName: 'Ana' }))), 'unrecognized_keys');
    // Una persona no puede declararse con RNC ni con razón social.
    await rejects(call(customers.postClients, request(ownerAuth, {
      documentType: 'RNC', documentNumber: RNC_B, firstName: 'Luis', lastName: 'Gómez', phone: '8095550101'
    })), 'invalid_value');
    await rejects(call(customers.postClients, request(ownerAuth, {
      documentNumber: '00187654321', firstName: 'Luis', lastName: 'Gómez', phone: '8095550101', legalName: 'X S.A.'
    })), 'unrecognized_keys');
  });

  await t.test('editar: la empresa cambia su razón social; la naturaleza no cambia', async () => {
    const updated = await call(customers.patchClientsById, request(ownerAuth,
      { legalName: 'Distribuidora Caribe Dominicana, S.R.L.', tradeName: '' }, { id: companyId }));
    assert.equal(updated.body.legalName, 'Distribuidora Caribe Dominicana, S.R.L.');
    assert.equal(updated.body.tradeName, null);
    assert.equal(updated.body.firstName, 'Distribuidora Caribe Dominicana, S.R.L.');
    await rejects(call(customers.patchClientsById, request(ownerAuth, { firstName: 'Ana' }, { id: companyId })), 'unrecognized_keys');
    await rejects(call(customers.patchClientsById, request(ownerAuth, { legalName: 'Ana S.A.' }, { id: personId })), 'unrecognized_keys');
    await rejects(call(customers.patchClientsById, request(ownerAuth, { partyType: 'COMPANY' }, { id: personId })), 'invalid_value');
    const db = await pool.connect();
    try {
      await db.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
      await rejects(db.query(`UPDATE clients SET party_type = 'PERSON' WHERE id = $1`, [companyId]), 'CLIENT_PARTY_TYPE_IMMUTABLE');
      await rejects(db.query(`UPDATE clients SET legal_name = 'X' WHERE id = $1`, [personId]), 'clients_party_identity_201');
    } finally {
      db.release();
    }
  });

  await t.test('listado, búsqueda y orden: razón social, nombre comercial y filtro por naturaleza', async () => {
    await call(customers.patchClientsById, request(ownerAuth, { tradeName: 'Caribe Express' }, { id: companyId }));
    const byTrade = await call(customers.getClients, request(ownerAuth, {}, {}, { q: 'Caribe Express' }));
    assert.deepEqual(byTrade.body.items.map((item: any) => item.id), [companyId]);
    const companies = await call(customers.getClients, request(ownerAuth, {}, {}, { partyType: 'COMPANY' }));
    assert.deepEqual(companies.body.items.map((item: any) => item.partyType), ['COMPANY']);
    assert.equal(companies.body.pagination.total, 1);
    const all = await call(customers.getClients, request(ownerAuth, {}, {}, {}));
    assert.equal(all.body.pagination.total, 2, 'sin filtro se listan personas y empresas');
    const detail = await call(customers.getClientById, request(ownerAuth, {}, { id: companyId }));
    assert.equal(detail.body.partyType, 'COMPANY');
    const db = await pool.connect();
    try {
      await db.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
      const names = (await db.query(`SELECT ${clientNameSql('c')} AS name FROM clients c WHERE c.tenant_id = $1 ORDER BY 1`, [tenantId])).rows;
      assert.deepEqual(names.map((row) => row.name), ['Ana Pérez', 'Distribuidora Caribe Dominicana, S.R.L.']);
      const availability = await call(customers.getClientDocumentAvailability,
        request(ownerAuth, {}, {}, { documentType: 'RNC', documentNumber: '1-01-00001-5' }));
      assert.equal(availability.body.available, false);
    } finally {
      db.release();
    }
  });

  await t.test('sin operaciones financieras: préstamos, cuentas y afiliaciones rechazados en la base', async () => {
    const db = await pool.connect();
    try {
      await db.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
      for (const [table, sql] of [
        ['loans', `INSERT INTO loans (tenant_id, client_id) VALUES ($1, $2)`],
        ['customer_account_parties', `INSERT INTO customer_account_parties (tenant_id, account_id, client_id, role, created_by) VALUES ($1, gen_random_uuid(), $2, 'PRIMARY_HOLDER', $3)`],
        ['party_affiliations', `INSERT INTO party_affiliations (tenant_id, client_id, affiliation_type, started_on) VALUES ($1, $2, 'MEMBER', CURRENT_DATE)`]
      ]) {
        const params = table === 'customer_account_parties' ? [tenantId, companyId, owner] : [tenantId, companyId];
        // K4-B (209): en loans el bloqueo es la habilitación por política K4, apagada por omisión.
        await rejects(db.query(sql!, params), table === 'loans' ? 'BUSINESS_LENDING_NOT_ENABLED' : 'CLIENT_COMPANY_FINANCIAL_NOT_ENABLED');
      }
      // El solicitante de un préstamo nunca es una empresa.
      const { getLoanClientOptions } = await import('../src/modules/loans/loans.service.js');
      const options = await call(getLoanClientOptions, request(ownerAuth, {}, {}, { q: '' }));
      const ids = options.body.items.map((item: any) => item.id);
      assert.ok(ids.includes(personId) && !ids.includes(companyId), 'solo personas como solicitantes');
    } finally {
      db.release();
    }
  });

  await t.test('perfil societario: versión preparada por una persona y decidida por otra', async () => {
    const profile = (overrides: Record<string, unknown> = {}) => ({
      legalForm: 'Sociedad de Responsabilidad Limitada (declarada)', incorporationDate: '2015-03-02',
      incorporationCountry: 'DO', commercialRegistryNumber: '12345SD', economicActivity: 'Distribución de alimentos',
      fiscalAddress: 'Av. Winston Churchill 10, Santo Domingo', relationshipPurpose: 'Gestión de cobros y crédito comercial',
      expectedVersion: 0, idempotencyKey: randomUUID(), ...overrides
    });
    await rejects(call(company.postCompanyProfile, request(ownerAuth, profile(), { id: personId })), 'CLIENT_NOT_COMPANY', 409);
    const key = randomUUID();
    const first = await call(company.postCompanyProfile, request(officerAuth, profile({ idempotencyKey: key }), { id: companyId }));
    assert.equal(first.status, 201);
    const replay = await call(company.postCompanyProfile, request(officerAuth, profile({ idempotencyKey: key }), { id: companyId }));
    assert.equal(replay.body.id, first.body.id);
    await rejects(call(company.postCompanyProfile, request(officerAuth, profile({ expectedVersion: 1 }), { id: companyId })), 'COMPANY_PROFILE_PENDING');
    // Quien preparó no decide su versión, tampoco si fuera el propietario.
    await rejects(call(company.postCompanyProfileReview, request(officerAuth, { action: 'APPROVE' },
      { id: companyId, versionId: first.body.id })), 'COMPANY_PROFILE_SELF_REVIEW', 403);
    const approved = await call(company.postCompanyProfileReview, request(ownerAuth, { action: 'APPROVE' },
      { id: companyId, versionId: first.body.id }));
    assert.equal(approved.body.status, 'APPROVED');
    // Segunda versión preparada por la propietaria; la aprueba otra persona y la primera queda sustituida.
    await rejects(call(company.postCompanyProfile, request(ownerAuth, profile(), { id: companyId })), 'COMPANY_PROFILE_STALE');
    const second = await call(company.postCompanyProfile, request(ownerAuth, profile({ expectedVersion: 1, economicActivity: 'Distribución y logística' }), { id: companyId }));
    await rejects(call(company.postCompanyProfileReview, request(ownerAuth, { action: 'APPROVE' },
      { id: companyId, versionId: second.body.id })), 'COMPANY_PROFILE_SELF_REVIEW', 403);
    await call(company.postCompanyProfileReview, request(officerAuth, { action: 'APPROVE' }, { id: companyId, versionId: second.body.id }));
    const view = await call(company.getCompanyProfile, request(ownerAuth, {}, { id: companyId }));
    assert.equal(view.body.current.version, 2);
    assert.equal(view.body.current.economicActivity, 'Distribución y logística');
    assert.deepEqual(view.body.versions.map((v: any) => v.status), ['APPROVED', 'SUPERSEDED']);
    const db = await pool.connect();
    try {
      await db.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
      await rejects(db.query(`UPDATE client_company_profiles SET economic_activity = 'Otra' WHERE client_id = $1`, [companyId]), 'CLIENT_COMPANY_PROFILE_IMMUTABLE');
      await rejects(db.query(`DELETE FROM client_company_profiles WHERE client_id = $1`, [companyId]), 'CLIENT_COMPANY_PROFILE_IMMUTABLE');
      await rejects(db.query(`UPDATE client_company_profiles SET status = 'PENDING_REVIEW' WHERE client_id = $1 AND version = 1`, [companyId]), 'CLIENT_COMPANY_PROFILE_IMMUTABLE');
    } finally {
      db.release();
    }
  });

  await t.test('documentos constitutivos: antivirus, huella, idempotencia y conservación', async () => {
    const pdf = Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% K1 ${randomUUID()}\n%%EOF`);
    const headers = (key: string) => ({ 'x-document-title': 'Acta constitutiva sintética', 'x-document-category': 'INCORPORATION',
      'x-original-file-name': 'acta.pdf', 'content-type': 'application/pdf', 'idempotency-key': key });
    const key = randomUUID();
    const uploaded = await call(company.postCompanyDocument, request(officerAuth, pdf, { id: companyId }, {}, headers(key)));
    assert.equal(uploaded.status, 201);
    const replay = await call(company.postCompanyDocument, request(officerAuth, pdf, { id: companyId }, {}, headers(key)));
    assert.equal(replay.body.id, uploaded.body.id);
    await rejects(call(company.postCompanyDocument, request(officerAuth, pdf, { id: personId }, {}, headers(randomUUID()))), 'CLIENT_NOT_COMPANY');
    const list = await call(company.getCompanyDocuments, request(ownerAuth, {}, { id: companyId }));
    assert.equal(list.body.items.length, 1);
    assert.match(list.body.items[0].sha256, /^[0-9a-f]{64}$/);
    const content = await call(company.getCompanyDocumentContent, request(ownerAuth, {}, { id: companyId, documentId: uploaded.body.id }));
    assert.ok(Buffer.isBuffer(content.body) && content.body.equals(pdf));
    const db = await pool.connect();
    try {
      await db.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
      await rejects(db.query(`DELETE FROM client_company_documents WHERE client_id = $1`, [companyId]), 'CLIENT_COMPANY_DOCUMENT_IMMUTABLE');
      await rejects(db.query(`UPDATE client_company_documents SET title = 'Otro' WHERE client_id = $1`, [companyId]), 'CLIENT_COMPANY_DOCUMENT_IMMUTABLE');
    } finally {
      db.release();
    }
  });

  await t.test('aislamiento: otra empresa no ve el expediente ni el cliente', async () => {
    const db = await pool.connect();
    try {
      await db.query(`SELECT set_config('app.tenant_id', $1, false)`, [otherTenant]);
      for (const [table, column] of [['clients', 'id'], ['client_company_profiles', 'client_id'], ['client_company_documents', 'client_id']]) {
        const rows = (await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${column} = $1`, [companyId])).rows;
        assert.equal(rows[0].n, 0, `${table} aislado`);
      }
    } finally {
      db.release();
    }
    // El runtime real no borra ni vacía el expediente.
    assert.ok(process.env.ACCOUNTS_RUNTIME_DATABASE_URL, 'falta la conexión del rol runtime');
    {
      const runtime = new pg.Pool({ connectionString: process.env.ACCOUNTS_RUNTIME_DATABASE_URL });
      try {
        const rdb = await runtime.connect();
        try {
          await rdb.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
          await rejects(rdb.query(`DELETE FROM client_company_documents WHERE client_id = $1`, [companyId]), '42501');
          await rejects(rdb.query(`TRUNCATE client_company_profiles`), '42501');
        } finally {
          rdb.release();
        }
      } finally {
        await runtime.end();
      }
    }
  });

  await t.test('anonimizar una empresa borra su razón social y conserva el expediente', async () => {
    const db = await pool.connect();
    try {
      await db.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
      await db.query(`UPDATE clients SET document_number = NULL, first_name = 'Cliente', last_name = 'anonimizado-' || left(id::text, 8),
          phone = '[ANONIMIZADO]', email = NULL, address = NULL, notes = NULL, status = 'INACTIVE', approval_status = 'REJECTED',
          is_archived = true, archived_at = now(), archived_by = $2, archive_reason = 'Prueba K1',
          is_anonymized = true, anonymized_at = now(), anonymized_by = $2 WHERE id = $1`, [companyId, owner]);
      const row = (await db.query(`SELECT legal_name, trade_name, ${clientNameSql('c')} AS name FROM clients c WHERE id = $1`, [companyId])).rows[0];
      assert.equal(row.legal_name, null);
      assert.equal(row.trade_name, null);
      assert.match(row.name, /^Cliente anonimizado-/);
      const profiles = (await db.query(`SELECT count(*)::int AS n FROM client_company_profiles WHERE client_id = $1`, [companyId])).rows[0];
      assert.equal(profiles.n, 2);
    } finally {
      db.release();
    }
  });
});

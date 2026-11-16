import { grantPlatformEligibility } from './helpers/platform-eligibility.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request } from 'express';
import { authorizationDocument, signEnvelope, testSigner, trustFor, type TestSigner } from './helpers/regulatory-signing.js';

/**
 * Cuentas de Clientes fase 1.5 (161) sobre PostgreSQL desechable:
 * identidad usuario-cliente, conflictos de interés, declaraciones, cuentas
 * propias y autorizaciones regulatorias firmadas con Ed25519. Sin dinero.
 *
 * El runner conecta como dueño de los objetos (puede ejecutar la importación);
 * la prueba de privilegios del runtime y del rol regulatorio vive en
 * deployment/tests/upgrade-160-161-customer-accounts-security.test.sh.
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const trustDir = mkdtempSync(join(tmpdir(), 'accounts161-trust-'));
const trustFile = join(trustDir, 'trust.json');
const keyA = testSigner('regauth-test-a'), keyB = testSigner('regauth-test-b');
const writeTrust = (store: ReturnType<typeof trustFor>) => writeFileSync(trustFile, JSON.stringify(store));
writeTrust(trustFor([{ signer: keyA }]));
process.env.REGULATORY_TRUST_FILE = trustFile;
const TEST_RNC = '130862346', TEST_CEDULA = '00112345673';

test('PostgreSQL 161: identidad, conflictos de interés y autorizaciones firmadas', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { fakeRequest, seedCashTenant, withBranch } = await import('./helpers/cash-fixture.js');
  const { purgeTenant } = await import('./helpers/purge-tenant.js');
  const accounts = await import('../src/modules/accounts/accounts.service.js');
  const gates = await import('../src/modules/accounts/account-gates.js');
  const compliance = await import('../src/modules/customers/client-compliance.service.js');
  const identity = await import('../src/modules/identity/identity.service.js');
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
  const req = (f: Fixture, actor: string, body: unknown = {}, params: Record<string, string> = {}, query: Record<string, string> = {}) => {
    const value = fakeRequest(f, actor, { role: 'OWNER', permissions: ['*'], body, params }) as Request;
    value.query = query as Request['query'];
    return value;
  };
  const call = <T>(f: Fixture, work: () => Promise<T>) => withBranch(f, work);
  async function rejects(work: Promise<unknown>, code: string, status?: number) {
    await assert.rejects(work, (error: { code?: string; status?: number; message?: string }) => {
      assert.equal(error.code === code || error.message === code, true, `${error.code} ${error.message} ≠ ${code}`);
      if (status) assert.equal(error.status, status);
      return true;
    });
  }
  async function fixture(label: string) {
    const client = await pool.connect();
    try {
      const f = await seedCashTenant(client, { label: `SEC ${label}` });
      fixtures.push(f);
      await client.query(`UPDATE organizations SET tax_id_type='RNC', tax_id=$2 WHERE id=$1`, [f.tenantId, TEST_RNC]);
      await client.query(`INSERT INTO subscriptions (tenant_id,plan_id,status,trial_ends_at)
        SELECT $1,id,'TRIALING',now()+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [f.tenantId]);
      await withTenant(f.tenantId, c => selectSimulation(c, f.tenantId, { plan: 'ENTERPRISE', cycle: 'MONTHLY',
        status: 'ACTIVE', usage: { users: 0, clients: 0, loans: 0, branches: 0, loanProducts: 0 } }));
      return f;
    } finally { client.release(); }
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
  async function customer(f: Fixture, document: string | null = null) {
    const id = randomUUID();
    await sql(f, `INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
        approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,document_type,document_number)
      VALUES ($1,$2,'Ana','Titular','8095550161',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5,'CEDULA',$6)`,
    [id, f.tenantId, f.ownerId, f.policyVersionId, f.branchId, document]);
    return id;
  }
  async function employee(f: Fixture, userId: string, document: string) {
    await sql(f, `INSERT INTO employees(tenant_id,employee_code,user_id,first_name,last_name,document_type,document_number,
        position,hired_on,created_by) VALUES($1,$2,$3,'Empleado','Sintético','CEDULA',$4,'Oficial',CURRENT_DATE,$5)`,
    [f.tenantId, `EMP-${randomUUID().slice(0, 6)}`, userId, document, f.ownerId]);
  }
  const declare = (f: Fixture, actor: string, body: Record<string, unknown> = { statement: 'NO_RELEVANT_RELATIONSHIPS' }) =>
    call(f, () => identity.submitDeclaration(req(f, actor, body))) as Promise<any>;

  const installationId = (await pool.query<{ id: string }>('SELECT platform_installation_id_161() AS id')).rows[0]!.id;
  const chain = new Map<string, { sequence: number; last: string | null }>();
  function signed(f: Fixture, overrides: Record<string, unknown> = {}, signer: TestSigner = keyA) {
    const key = `${f.tenantId}:${overrides.regulatoryClass ?? 'DEPOSIT_TAKING'}`, state = chain.get(key) ?? { sequence: 0, last: null };
    const document = authorizationDocument({ tenantId: f.tenantId, installationId, signer, legalId: { type: 'RNC', number: TEST_RNC },
      sequence: state.sequence + 1, previousAuthorizationId: state.last, ...overrides });
    return { envelope: signEnvelope(document, signer), document, advance: () => chain.set(key, { sequence: Number(document.sequence), last: String(document.authorizationId) }) };
  }
  async function importSigned(f: Fixture, item: ReturnType<typeof signed>, options: { platformGrant?: boolean } = {}) {
    const id = await importVerifiedAuthorization({ tenantId: f.tenantId, verified: verifyEnvelope(item.envelope),
      via: 'ON_PREMISES_IMPORT', importedBy: 'operator:test', url: process.env.DATABASE_URL });
    item.advance();
    // 180: la firma es la base jurídica; la elegibilidad la decide AlgoCrédito Admin.
    if (options.platformGrant !== false) await grantPlatformEligibility(f.tenantId);
    return id;
  }
  const authorized = (f: Fixture) => withTenant(f.tenantId, c => gates.classAuthorized(c, f.tenantId, 'DEPOSIT_TAKING'));
  const dbAuthorized = async (f: Fixture) => (await sql(f, `SELECT account_class_authorized_161($1,'DEPOSIT_TAKING') AS ok`, [f.tenantId])).rows[0].ok;

  await t.test('autorización antigua sin firma: se conserva como evidencia y no habilita', async () => {
    const f = await fixture('legado');
    await sql(f, `INSERT INTO account_regulatory_authorizations(tenant_id,regulatory_class,sequence,action,authority,license_reference,
        valid_from,evidence_sha256,platform_client_id,platform_actor_id,reason)
      VALUES($1,'DEPOSIT_TAKING',1,'GRANTED','Autoridad','LIC-160','2026-01-01',$2,'c','a','Registro anterior sin firma')`,
    [f.tenantId, 'a'.repeat(64)]);
    assert.equal(await authorized(f), false);
    const availability = await call(f, () => accounts.availability(req(f, f.ownerId))) as any;
    const deposit = availability.classes.find((item: any) => item.code === 'DEPOSIT_TAKING');
    assert.equal(deposit.authorized, false);
    assert.equal(deposit.legacyUnsignedRecords, 1);
    await rejects(call(f, () => accounts.createProduct(req(f, f.ownerId, { code: 'AHO-LEG', productType: 'SAVINGS_DEMAND',
      version: { name: 'Ahorro', changeReason: 'Prueba legado' } }))), 'ACCOUNT_AUTHORIZATION_REQUIRED', 409);
  });

  await t.test('firma válida habilita; una fila escrita sin pasar por la verificación no', async () => {
    const f = await fixture('firma');
    const item = signed(f);
    const first = await importSigned(f, item, { platformGrant: false });
    assert.equal(await authorized(f), false, '180: sin la decisión de AlgoCrédito Admin la firma no habilita');
    assert.equal(await dbAuthorized(f), false);
    await grantPlatformEligibility(f.tenantId);
    assert.equal(await authorized(f), true);
    // Reintento del mismo documento: idempotente, mismo identificador.
    const again = await importVerifiedAuthorization({ tenantId: f.tenantId, verified: verifyEnvelope(item.envelope),
      via: 'ON_PREMISES_IMPORT', importedBy: 'operator:test', url: process.env.DATABASE_URL });
    assert.equal(again, first);
    // El dueño de la base escribe una fila con firma falsa: la base la ve vigente,
    // el backend la rechaza al verificar la firma.
    const forged = signed(f, { sequence: 2, previousAuthorizationId: item.document.authorizationId });
    await sql(f, `INSERT INTO account_signed_authorizations(tenant_id,authorization_id,regulatory_class,action,sequence,
        previous_authorization_id,installation_id,legal_id_type,legal_id_number,authority,license_reference,valid_from,
        valid_until,issued_at,evidence_sha256,key_id,issuer_actor_id,canonical_document,document_sha256,signature,imported_via,imported_by)
      VALUES($1,$2,'DEPOSIT_TAKING','GRANTED',2,$3,$4,'RNC',$5,'Falsa','LIC-FALSA',CURRENT_DATE,CURRENT_DATE + 30,now(),$6,$7,$8,
        '{"forged":true}',$6,$9,'ON_PREMISES_IMPORT','operator:forger')`,
    [f.tenantId, forged.document.authorizationId, item.document.authorizationId, installationId, TEST_RNC, 'f'.repeat(64),
      keyA.keyId, randomUUID(), 'A'.repeat(86)]);
    assert.equal(await dbAuthorized(f), true, 'la base sola confiaría en la última fila');
    assert.equal(await authorized(f), false, 'el backend no confía en una fila sin firma válida');
    await rejects(call(f, () => accounts.createProduct(req(f, f.ownerId, { code: 'AHO-FALSA', productType: 'SAVINGS_DEMAND',
      version: { name: 'Ahorro', changeReason: 'Prueba firma falsa' } }))), 'ACCOUNT_AUTHORIZATION_REQUIRED', 409);
  });

  await t.test('documentos rechazados: tenant, instalación, identidad legal, vigencia, revisión y reutilización', async () => {
    const f = await fixture('rechazos'), other = await fixture('ajena');
    // Documento de otra empresa importado en la sesión de esta.
    const foreign = signed(other);
    await assert.rejects(importVerifiedAuthorization({ tenantId: f.tenantId, verified: verifyEnvelope(foreign.envelope),
      via: 'ON_PREMISES_IMPORT', importedBy: 'operator:test', url: process.env.DATABASE_URL }), /TENANT_MISMATCH/);
    await rejects(importSigned(f, signed(f, { installationId: randomUUID() })), 'ACCOUNT_AUTHORIZATION_INSTALLATION_MISMATCH');
    await rejects(importSigned(f, signed(f, { tenantLegalId: { type: 'RNC', number: '130862354' } })), 'ACCOUNT_AUTHORIZATION_LEGAL_ID_MISMATCH');
    const past = new Date(Date.now() - 40 * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    await rejects(importSigned(f, signed(f, { issuedAt: past, validFrom: past.slice(0, 10),
      validUntil: new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10) })), 'ACCOUNT_AUTHORIZATION_EXPIRED');
    // La fecha legal vence antes que la revalidación: prevalece. Dos días atrás:
    // un solo día UTC todavía puede ser el día local de la empresa (UTC-4).
    await rejects(importSigned(f, signed(f, { legalValidUntil: new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10),
      validFrom: new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10) })), 'ACCOUNT_AUTHORIZATION_EXPIRED');
    // Clase que no admite autorización: el documento ni siquiera es válido.
    assert.throws(() => verifyEnvelope(signEnvelope({ ...signed(f).document, regulatoryClass: 'INTERNAL_ONLY' }, keyA)),
      /AUTHORIZATION_DOCUMENT_INVALID/);
    const granted = signed(f);
    await importSigned(f, granted);
    // Revisión que se salta una secuencia, o que vuelve a la anterior.
    await rejects(importSigned(f, signed(f, { sequence: 3 })), 'ACCOUNT_AUTHORIZATION_SEQUENCE_INVALID');
    await rejects(importSigned(f, signed(f, { sequence: 1, previousAuthorizationId: null })), 'ACCOUNT_AUTHORIZATION_SEQUENCE_INVALID');
    await rejects(importSigned(f, signed(f, { previousAuthorizationId: randomUUID() })), 'ACCOUNT_AUTHORIZATION_SEQUENCE_INVALID');
    // El mismo identificador con otro contenido: reutilización no autorizada.
    const replay = signed(f, { authorizationId: granted.document.authorizationId, licenseReference: 'LIC-OTRA' });
    await rejects(importSigned(f, replay), 'ACCOUNT_AUTHORIZATION_REPLAYED', 409);
    assert.equal(await authorized(f), true);
  });

  await t.test('revocación, suspensión, rotación de claves y clave revocada', async () => {
    const f = await fixture('revocacion');
    await importSigned(f, signed(f));
    assert.equal(await authorized(f), true);
    await importSigned(f, signed(f, { action: 'SUSPENDED' }));
    assert.equal(await authorized(f), false);
    await importSigned(f, signed(f, { action: 'REINSTATED' }));
    assert.equal(await authorized(f), true);
    // Rotación: la clave A pasa a RETIRED y la B firma la siguiente revisión.
    writeTrust(trustFor([{ signer: keyA, status: 'RETIRED' }, { signer: keyB }]));
    assert.equal(await authorized(f), true, 'lo firmado por A sigue verificando en su ventana');
    await importSigned(f, signed(f, {}, keyB));
    assert.equal(await authorized(f), true);
    // Revocación de la clave B: todo lo que firmó deja de habilitar al instante.
    writeTrust(trustFor([{ signer: keyA, status: 'RETIRED' }, { signer: keyB, status: 'REVOKED' }]));
    assert.equal(await authorized(f), false);
    writeTrust(trustFor([{ signer: keyA }, { signer: keyB }]));
    await importSigned(f, signed(f, { action: 'REVOKED' }, keyB));
    assert.equal(await authorized(f), false);
    await rejects(importSigned(f, signed(f, { action: 'REVOKED' }, keyB)), 'ACCOUNT_AUTHORIZATION_TRANSITION_INVALID');
    writeTrust(trustFor([{ signer: keyA }]));
  });

  // Empresa con autorización firmada y un producto para las pruebas de conflictos.
  const f = await fixture('conflictos');
  await importSigned(f, signed(f));
  const approver = await member(f, 'aprobador'), manager = await member(f, 'gestor'), outsider = await member(f, 'ajeno');
  for (const actor of [f.ownerId, approver, manager]) await declare(f, actor);
  const product = await call(f, () => accounts.createProduct(req(f, f.ownerId, { code: 'AHO-SEC', productType: 'SAVINGS_DEMAND',
    version: { name: 'Ahorro seguro', changeReason: 'Producto de prueba', requiresIdentityDocument: false } }))) as any;
  const open = async (clientId: string, actor = manager) =>
    (await call(f, () => accounts.requestAccount(req(f, actor, { productId: product.id, clientId, idempotencyKey: randomUUID() }))) as any).body;
  const decide = (action: 'approveAccount' | 'rejectAccount' | 'suspendAccount' | 'closeAccount', accountId: string, actor: string, version: number) =>
    call(f, () => accounts[action](req(f, actor, { version, reason: 'Decisión sintética' }, { accountId }))) as Promise<any>;

  await t.test('declaración obligatoria para decidir, también en la base', async () => {
    const holder = await customer(f);
    const account = await open(holder);
    await rejects(decide('approveAccount', account.id, outsider, account.version), 'CONFLICT_DECLARATION_REQUIRED', 409);
    await assert.rejects(sql(f, `INSERT INTO customer_account_status_events(tenant_id,account_id,event_type,new_status,new_restriction,actor_id)
      VALUES($1,$2,'APPROVED','ACTIVE','NONE',$3)`, [f.tenantId, account.id, outsider]), /CONFLICT_DECLARATION_REQUIRED/);
    const detail = await call(f, () => accounts.accountDetail(req(f, outsider, {}, { accountId: account.id }))) as any;
    assert.equal(detail.capabilities.declarationRequired, true);
    assert.equal(detail.capabilities.canApprove, false);
    await declare(f, outsider);
    const ok = await decide('approveAccount', account.id, outsider, account.version);
    assert.equal(ok.status, 'ACTIVE');
  });

  await t.test('coincidencia documental empleado-cliente: bloquea antes de resolverse y otra persona la resuelve', async () => {
    const holder = await customer(f, TEST_CEDULA);
    await employee(f, approver, TEST_CEDULA);
    const account = await open(holder);
    // Sin vínculo registrado todavía: la coincidencia objetiva ya bloquea.
    await rejects(decide('approveAccount', account.id, approver, account.version), 'ACCOUNT_CONFLICT_OF_INTEREST', 403);
    const blocked = await sql(f, `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND action='ACCOUNT_CONFLICT_BLOCKED'
      AND entity_id=$2`, [f.tenantId, account.id]);
    assert.equal(blocked.rows[0].n, 1);
    await assert.rejects(sql(f, `INSERT INTO customer_account_status_events(tenant_id,account_id,event_type,new_status,new_restriction,actor_id)
      VALUES($1,$2,'APPROVED','ACTIVE','NONE',$3)`, [f.tenantId, account.id, approver]), /ACCOUNT_CONFLICT_OF_INTEREST/);
    // Una declaración negativa no anula el conflicto objetivo.
    await declare(f, approver, { statement: 'NO_RELEVANT_RELATIONSHIPS' });
    await rejects(decide('approveAccount', account.id, approver, account.version), 'ACCOUNT_CONFLICT_OF_INTEREST', 403);
    const detail = await call(f, () => accounts.accountDetail(req(f, approver, {}, { accountId: account.id }))) as any;
    assert.equal(detail.capabilities.conflictBlocked, true);
    // La investigación registra la coincidencia (documento enmascarado).
    const conflicts = await call(f, () => identity.listConflicts(req(f, manager))) as any;
    const link = conflicts.items.find((item: any) => item.userId === approver && item.clientId === holder);
    assert.equal(link.status, 'PENDING');
    assert.equal(link.basis, 'DOCUMENT_MATCH');
    assert.equal(link.documentNumber, '•••5673');
    assert.doesNotMatch(JSON.stringify(conflicts), new RegExp(TEST_CEDULA));
    // Nadie resuelve su propia coincidencia.
    await rejects(call(f, () => identity.resolveConflict(req(f, approver, { decision: 'DISMISSED', version: link.version, reason: 'No soy yo' },
      { linkId: link.id }))), 'IDENTITY_LINK_SELF_RESOLUTION', 403);
    await assert.rejects(sql(f, `UPDATE user_client_links SET status='DISMISSED', resolved_by=user_id, resolved_at=now(),
      resolution_reason='Directo', version=version+1 WHERE id=$1`, [link.id]), /user_client_links_check|IDENTITY_LINK_SELF_RESOLUTION/);
    // Otro gestor confirma que es la misma persona: el bloqueo continúa.
    await call(f, () => identity.resolveConflict(req(f, manager, { decision: 'CONFIRMED', version: link.version,
      reason: 'Documento verificado' }, { linkId: link.id })));
    await rejects(decide('approveAccount', account.id, approver, account.version), 'ACCOUNT_CONFLICT_OF_INTEREST', 403);
    // Otra persona sin conflicto sí decide.
    assert.equal((await decide('approveAccount', account.id, f.ownerId, account.version)).status, 'ACTIVE');
    const events = await sql(f, `SELECT event_type FROM user_client_link_events WHERE tenant_id=$1 AND link_id=$2 ORDER BY created_at`,
      [f.tenantId, link.id]);
    assert.deepEqual(events.rows.map(row => row.event_type), ['PROPOSED', 'CONFIRMED']);
  });

  await t.test('descartar una coincidencia revisada levanta el bloqueo documental; una declarada no se descarta', async () => {
    const g = await fixture('descarte');
    await importSigned(g, signed(g));
    const [reviewer, worker] = [await member(g, 'revisor'), await member(g, 'empleado')];
    for (const actor of [g.ownerId, reviewer, worker]) await declare(g, actor);
    const gp = await call(g, () => accounts.createProduct(req(g, g.ownerId, { code: 'AHO-DESC', productType: 'SAVINGS_DEMAND',
      version: { name: 'Ahorro', changeReason: 'Producto', requiresIdentityDocument: false } }))) as any;
    const holder = await customer(g, TEST_CEDULA);
    await employee(g, worker, TEST_CEDULA);
    const account = (await call(g, () => accounts.requestAccount(req(g, reviewer, { productId: gp.id, clientId: holder,
      idempotencyKey: randomUUID() }))) as any).body;
    const link = (await call(g, () => identity.listConflicts(req(g, reviewer))) as any).items.find((item: any) => item.userId === worker);
    await call(g, () => identity.resolveConflict(req(g, reviewer, { decision: 'DISMISSED', version: link.version,
      reason: 'Homónimo documental verificado' }, { linkId: link.id })));
    const approved = await call(g, () => accounts.approveAccount(req(g, worker, { version: account.version, reason: 'Sin relación' },
      { accountId: account.id }))) as any;
    assert.equal(approved.status, 'ACTIVE');
    // Relación declarada «soy este cliente»: se propone un vínculo DECLARED y bloquea; no se puede descartar.
    const other = await customer(g);
    await declare(g, worker, { statement: 'HAS_RELATIONSHIPS', relations: [{ clientId: other, relationship: 'SELF' }] });
    const declared = (await call(g, () => identity.listConflicts(req(g, reviewer))) as any).items
      .find((item: any) => item.userId === worker && item.clientId === other);
    assert.equal(declared.basis, 'DECLARED');
    await rejects(call(g, () => identity.resolveConflict(req(g, reviewer, { decision: 'DISMISSED', version: declared.version,
      reason: 'Intento de descarte' }, { linkId: declared.id }))), 'IDENTITY_LINK_TRANSITION_INVALID');
  });

  await t.test('relación declarada: bloquea la cuenta relacionada y deja libres las demás', async () => {
    const relative = await customer(f), stranger = await customer(f);
    await declare(f, approver, { statement: 'HAS_RELATIONSHIPS', relations: [{ clientId: relative, relationship: 'SPOUSE_PARTNER' }] });
    const relatedAccount = await open(relative), freeAccount = await open(stranger);
    await rejects(decide('approveAccount', relatedAccount.id, approver, relatedAccount.version), 'ACCOUNT_CONFLICT_OF_INTEREST', 403);
    assert.equal((await decide('approveAccount', freeAccount.id, approver, freeAccount.version)).status, 'ACTIVE');
    // Rechazar la cuenta relacionada también es una decisión sensible.
    await rejects(decide('rejectAccount', relatedAccount.id, approver, relatedAccount.version), 'ACCOUNT_CONFLICT_OF_INTEREST', 403);
  });

  await t.test('OWNER sin excepción: no suspende ni cierra una cuenta con la que tiene vínculo', async () => {
    const holder = await customer(f);
    const account = await open(holder);
    const active = await decide('approveAccount', account.id, approver, account.version);
    await call(f, () => identity.createLink(req(f, manager, { userId: f.ownerId, clientId: holder, reason: 'El propietario es el titular' })));
    await rejects(decide('suspendAccount', active.id, f.ownerId, active.version), 'ACCOUNT_CONFLICT_OF_INTEREST', 403);
    await rejects(decide('closeAccount', active.id, f.ownerId, active.version), 'ACCOUNT_CONFLICT_OF_INTEREST', 403);
    await assert.rejects(sql(f, `UPDATE customer_accounts SET status='CLOSED', closed_by=$2, closed_at=now(), close_reason='Directo',
      version=version+1 WHERE id=$1`, [active.id, f.ownerId]), /ACCOUNT_CONFLICT_OF_INTEREST/);
    assert.equal((await decide('suspendAccount', active.id, manager, active.version)).status, 'SUSPENDED');
  });

  await t.test('consulta propia: solo cuentas con vínculo confirmado, sin enumerar ajenas ni capacidades', async () => {
    const mine = await customer(f), foreign = await customer(f);
    await open(mine); await open(foreign);
    await call(f, () => identity.createLink(req(f, manager, { userId: outsider, clientId: mine, reason: 'Titular verificado' })));
    const own = await call(f, () => accounts.myAccounts(req(f, outsider))) as any;
    assert.ok(own.items.length >= 1);
    const holders = await sql(f, `SELECT DISTINCT client_id FROM customer_account_parties WHERE tenant_id=$1 AND account_id = ANY($2::uuid[])`,
      [f.tenantId, own.items.map((item: any) => item.id)]);
    assert.deepEqual(holders.rows.map(row => row.client_id), [mine]);
    assert.equal(own.items[0].ledgerBalance, '0.00');
    assert.equal(own.items[0].capabilities, undefined);
    // Un vínculo solo propuesto no concede la vista propia.
    await declare(f, manager, { statement: 'HAS_RELATIONSHIPS', relations: [{ clientId: foreign, relationship: 'SELF' }] });
    const pending = await call(f, () => accounts.myAccounts(req(f, manager))) as any;
    assert.equal(pending.items.length, 0);
    // Otra empresa no ve nada.
    const other = await fixture('propia-ajena');
    assert.equal(((await call(other, () => accounts.myAccounts(req(other, other.ownerId)))) as any).items.length, 0);
  });

  await t.test('cumplimiento: nadie prepara ni revisa el perfil de un cliente relacionado', async () => {
    const holder = await customer(f);
    await call(f, () => identity.createLink(req(f, manager, { userId: approver, clientId: holder, reason: 'Familiar directo' })));
    const body = { nationality: 'DO', residenceCountry: 'DO', pepStatus: 'NOT_PEP', economicActivity: 'Comercio',
      sourceOfFunds: 'SALARY', expectedMonthlyBand: 'UP_TO_25K', riskRating: 'LOW', dueDiligenceLevel: 'STANDARD', nextReviewOn: '2030-01-01' };
    await rejects(call(f, () => compliance.prepareComplianceProfile(req(f, approver, body, { clientId: holder }))),
      'CLIENT_COMPLIANCE_CONFLICT_OF_INTEREST', 403);
    const prepared = await call(f, () => compliance.prepareComplianceProfile(req(f, manager, body, { clientId: holder }))) as any;
    await rejects(call(f, () => compliance.reviewComplianceProfile(req(f, approver, { decision: 'APPROVED', reason: 'Revisado' },
      { clientId: holder, profileId: prepared.current.id }))), 'CLIENT_COMPLIANCE_CONFLICT_OF_INTEREST', 403);
    await assert.rejects(sql(f, `INSERT INTO client_compliance_reviews(tenant_id,profile_id,decision,reason,reviewed_by)
      VALUES($1,$2,'APPROVED','Directo',$3)`, [f.tenantId, prepared.current.id, approver]), /CLIENT_COMPLIANCE_CONFLICT_OF_INTEREST/);
  });

  await t.test('declaraciones: historia inmutable, revisión por otra persona y devolución que exige una nueva', async () => {
    const mine = await call(f, () => identity.myDeclaration(req(f, outsider))) as any;
    assert.equal(mine.isCurrent, true);
    await rejects(call(f, () => identity.reviewDeclaration(req(f, outsider, { decision: 'ACCEPTED', reason: 'Propia' },
      { declarationId: mine.current.id }))), 'CONFLICT_DECLARATION_SELF_REVIEW', 403);
    await call(f, () => identity.reviewDeclaration(req(f, manager, { decision: 'RETURNED', reason: 'Falta una relación' },
      { declarationId: mine.current.id })));
    assert.equal(((await call(f, () => identity.myDeclaration(req(f, outsider)))) as any).isCurrent, false);
    await assert.rejects(sql(f, 'UPDATE conflict_declarations SET statement=$2 WHERE id=$1', [mine.current.id, 'HAS_RELATIONSHIPS']),
      /ACCOUNT_HISTORY_IMMUTABLE/);
    await assert.rejects(sql(f, 'DELETE FROM conflict_declaration_reviews WHERE declaration_id=$1', [mine.current.id]), /ACCOUNT_HISTORY_IMMUTABLE/);
    await declare(f, outsider);
    assert.equal(((await call(f, () => identity.myDeclaration(req(f, outsider)))) as any).isCurrent, true);
    // Revalidación máxima 13 meses.
    const tooLong = new Date(Date.now() + 420 * 86_400_000).toISOString().slice(0, 10);
    await rejects(declare(f, outsider, { statement: 'NO_RELEVANT_RELATIONSHIPS', validUntil: tooLong }), 'CONFLICT_DECLARATION_VALIDITY_INVALID', 422);
  });

  await t.test('aislamiento entre empresas: vínculos y coincidencias de otra empresa no existen aquí', async () => {
    const other = await fixture('aislamiento');
    const otherUser = await member(other, 'otro');
    await customer(other, TEST_CEDULA);
    await employee(other, otherUser, TEST_CEDULA);
    const here = await call(f, () => identity.listConflicts(req(f, manager))) as any;
    assert.equal(here.items.some((item: any) => item.userId === otherUser), false);
    const there = await call(other, () => identity.listConflicts(req(other, other.ownerId))) as any;
    assert.equal(there.items.length, 1);
    assert.equal((await sql(f, 'SELECT count(*)::int AS n FROM user_client_links WHERE user_id=$1', [otherUser])).rows[0].n, 0);
  });
});

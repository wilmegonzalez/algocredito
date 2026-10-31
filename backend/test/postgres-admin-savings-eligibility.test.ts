import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

/**
 * 180/Admin3: la elegibilidad de ahorro la deciden administradores de plataforma
 * autenticados, con solicitud, aprobación independiente, reautenticación y efecto
 * en la base principal solo por el contrato definer del puente. Bases desechables
 * preparadas por deployment/tests/admin-panel-local.test.sh.
 */
const enabled = process.env.RUN_ADMIN_POSTGRES_TESTS === '1';

function syntheticRnc(seed: number): string {
  const weights = [7, 9, 8, 6, 5, 4, 3, 2];
  for (let n = seed; ; n++) {
    const base = String(40000000 + (n % 9000000)).padStart(8, '0');
    const r = [...base].reduce((sum, d, i) => sum + Number(d) * weights[i]!, 0) % 11;
    const check = r === 0 ? 2 : r === 1 ? 1 : 11 - r;
    if (check < 10) return base + check;
  }
}

test('Admin: elegibilidad de ahorro con segregación, reautenticación y efecto auditado', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  await import('../src/admin/bootstrap-env.js');
  const { default: pg } = await import('pg');
  const OTPAuth = await import('otpauth');
  const { default: bcrypt } = await import('bcryptjs');
  const owner = new pg.Client({ connectionString: process.env.ADMIN_TEST_OWNER_URL });
  const adminOwner = new pg.Client({ connectionString: process.env.ADMIN_TEST_ADMIN_OWNER_URL });
  const bridge = new pg.Client({ connectionString: process.env.ADMIN_INTEGRATION_DATABASE_URL });
  await owner.connect(); await adminOwner.connect(); await bridge.connect();
  const { loadAdminConfig } = await import('../src/admin/config.js');
  const { createAdminApp } = await import('../src/admin/app.js');
  const { sealSecret } = await import('../src/admin/crypto.js');
  const { closeDatabase } = await import('../src/core/database/connection.js');
  const { closeAdminDatabase } = await import('../src/admin/db.js');
  const { createDefaultTenantRoles } = await import('../src/core/security/permissions.js');
  const config = loadAdminConfig({ ...process.env, ADMIN_AUTH_RATE_LIMIT_MAX: '200' });
  const server = createAdminApp(config).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const origin = config.ADMIN_PUBLIC_ORIGIN;
  t.after(async () => { server.close(); await closeDatabase(); await closeAdminDatabase(); await owner.end(); await adminOwner.end(); await bridge.end(); });

  const asTenant = async (tenantId: string, sql: string, values: unknown[] = []) => {
    await owner.query("SELECT set_config('app.tenant_id',$1,false)", [tenantId]);
    return owner.query(sql, values);
  };
  /** Empresa con una declaración OWNER vigente (solicitud), sin elegibilidad de plataforma. */
  async function seedDeclaredTenant(label: string) {
    const tenantId = randomUUID(); const ownerId = randomUUID(); const slug = `sav-${tenantId.slice(0, 8)}`;
    await owner.query("SELECT set_config('app.tenant_id',$1,false)", [tenantId]);
    await owner.query(`INSERT INTO organizations(id,name,slug,legal_name,tax_id_type,tax_id,entity_type,contact_email)
      VALUES($1,$2,$3,$2,'RNC',$5,'COMPANY',$4)`, [tenantId, label, slug, `${slug}@example.test`, syntheticRnc(Math.floor(Math.random() * 8_000_000))]);
    await createDefaultTenantRoles(owner as never, tenantId);
    const email = `${slug}-owner@example.test`;
    await owner.query('INSERT INTO users(id,name,username,email,password_hash) VALUES($1,$2,$3,$4,$5)',
      [ownerId, `Dueña ${label}`, `${slug}-owner`, email, await bcrypt.hash('Old-Password-123!', 4)]);
    await owner.query(`INSERT INTO memberships(tenant_id,user_id,role,role_id) SELECT $1,$2,'OWNER',id FROM roles WHERE tenant_id=$1 AND code='OWNER'`, [tenantId, ownerId]);
    const sha = createHash('sha256').update(`legal-${label}`).digest('hex');
    const file = (await asTenant(tenantId, `INSERT INTO stored_files(tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,malware_scan_status,created_by)
      VALUES($1,$2,'legal.pdf','application/pdf','pdf',20,$3,'CLEAN',$4) RETURNING id`, [tenantId, `tests/${randomUUID()}`, sha, ownerId])).rows[0].id;
    const doc = (await asTenant(tenantId, `INSERT INTO account_enablement_documents(tenant_id,file_id,kind,reference,sha256,created_by,upload_key)
      VALUES($1,$2,'LEGAL_BASIS','Resolución sintética',$3,$4,gen_random_uuid()) RETURNING id`, [tenantId, file, sha, ownerId])).rows[0].id;
    const org = (await owner.query('SELECT legal_name,tax_id,(now() AT TIME ZONE timezone)::date::text AS today FROM organizations WHERE id=$1', [tenantId])).rows[0];
    const declaration = (await asTenant(tenantId, `INSERT INTO account_type_declarations(tenant_id,product_type,version,action,institution_kind,country,legal_name,tax_id,
        legal_reference,authority,fiscal_mode,valid_from,valid_until,document_ids,terms_version,accepted,identity_confirmed,reason,actor_id,idempotency_key,fingerprint)
      VALUES($1,'SAVINGS_DEMAND',1,'ENABLED','SUPERVISED_DEPOSIT','DO',$2,$3,'Resolución sintética 180','Autoridad sintética','NON_REMUNERATED',$4::date,NULL,
        ARRAY[$5]::uuid[],'OWNER-3D-1',true,true,'Solicitud sintética de ahorro',$6,gen_random_uuid(),$7) RETURNING id`,
    [tenantId, org.legal_name, org.tax_id, org.today, doc, ownerId, sha])).rows[0].id as string;
    return { tenantId, ownerId, email, declaration };
  }
  const alpha = await seedDeclaredTenant('Ahorro Alpha');
  const beta = await seedDeclaredTenant('Ahorro Beta');

  const secrets = new Map<string, string>();
  const ADMIN_PASSWORD = 'Admin-Clave-Segura-180!';
  async function seedAdmin(label: string, roles: string[], email = `${label}.${randomUUID().slice(0, 6)}@platform.test`) {
    const secret = new OTPAuth.Secret({ size: 20 }).base32;
    const sealed = sealSecret(config.mfaKey, secret);
    const id = (await adminOwner.query(`INSERT INTO platform_admin_users(email,display_name,status,password_hash,password_changed_at,
        mfa_secret_ciphertext,mfa_secret_iv,mfa_secret_auth_tag,mfa_key_version,mfa_enabled_at,created_via)
      VALUES($1,$2,'ACTIVE',$3,now(),$4,$5,$6,1,now(),'LOCAL_CLI') RETURNING id`,
    [email, `Admin ${label}`, await bcrypt.hash(ADMIN_PASSWORD, 4), sealed.ciphertext, sealed.iv, sealed.authTag])).rows[0].id as string;
    for (const role of roles) await adminOwner.query(`INSERT INTO platform_admin_role_grants(admin_user_id,role,granted_via,grant_reason) VALUES($1,$2,'LOCAL_CLI','Fixture sintética 180')`, [id, role]);
    secrets.set(id, secret);
    return { id, email };
  }
  const used = new Map<string, number>();
  async function code(adminId: string) {
    let step = Math.floor(Date.now() / 30_000);
    while ((used.get(adminId) ?? step - 1) + 1 > step + 1) { await new Promise((r) => setTimeout(r, 1000)); step = Math.floor(Date.now() / 30_000); }
    const next = Math.max(step, (used.get(adminId) ?? step - 1) + 1); used.set(adminId, next);
    return new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secrets.get(adminId)!) }).generate({ timestamp: next * 30_000 + 1000 });
  }
  class Session {
    cookie = ''; csrf = '';
    constructor(readonly admin: { id: string; email: string }) {}
    async call(method: string, path: string, body?: unknown) {
      const response = await fetch(`${base}/admin-api${path}`, { method, redirect: 'manual', headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(this.csrf && method !== 'GET' ? { 'x-csrf-token': this.csrf } : {}), origin }, body: body === undefined ? undefined : JSON.stringify(body) });
      const setCookie = response.headers.get('set-cookie'); if (setCookie) this.cookie = setCookie.split(';')[0]!;
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : null };
    }
    async login() {
      assert.equal((await this.call('POST', '/auth/login', { email: this.admin.email, password: ADMIN_PASSWORD })).status, 200);
      const mfa = await this.call('POST', '/auth/mfa', { code: await code(this.admin.id) }); assert.equal(mfa.status, 200, JSON.stringify(mfa.body));
      this.csrf = mfa.body.csrfToken; return this;
    }
    async reauth() { const r = await this.call('POST', '/auth/reauth', { password: ADMIN_PASSWORD, code: await code(this.admin.id) }); assert.equal(r.status, 200, JSON.stringify(r.body)); }
  }
  const superA = await seedAdmin('super-a', ['SUPERADMIN']);
  const superB = await seedAdmin('super-b', ['SUPERADMIN']);
  const security = await seedAdmin('security', ['SECURITY_ADMIN']);
  const security2 = await seedAdmin('security2', ['SECURITY_ADMIN']);
  const commercial = await seedAdmin('commercial', ['COMMERCIAL_ADMIN']);
  const support = await seedAdmin('support', ['SUPPORT_OPERATOR']);
  const auditor = await seedAdmin('auditor', ['AUDITOR']);
  // Persona del panel que además es la dueña de la empresa Beta (mismo correo).
  const insider = await seedAdmin('insider', ['SECURITY_ADMIN'], beta.email);
  const [sa, sb, sec, sec2, com, sup, aud, ins] = await Promise.all([superA, superB, security, security2, commercial, support, auditor, insider]
    .map((admin) => new Session(admin).login()));
  const eligible = async (tenantId: string) => (await asTenant(tenantId, "SELECT account_class_authorized_161($1,'DEPOSIT_TAKING') AS ok", [tenantId])).rows[0].ok as boolean;
  const decisions = async (tenantId: string) => (await asTenant(tenantId,
    'SELECT sequence,action,requested_by,approved_by,executed_by,admin_request_id FROM account_platform_eligibility_decisions WHERE tenant_id=$1 ORDER BY sequence', [tenantId])).rows;
  const grantBody = (tenant: { tenantId: string; declaration: string }, extra: Record<string, unknown> = {}) => ({ type: 'SAVINGS_ELIGIBILITY_GRANT', tenantId: tenant.tenantId,
    payload: { regulatoryClass: 'DEPOSIT_TAKING', expectedSequence: 0, declarationId: tenant.declaration, ...extra },
    reason: 'Expediente jurídico revisado por la plataforma', idempotencyKey: `sav-${randomUUID()}` });
  const transition = (s: Session, id: string, version: number, action: string) =>
    s.call('POST', `/requests/${id}/transition`, { action, expectedVersion: version, note: 'Revisión del expediente de ahorro' });
  const version = async (id: string) => (await adminOwner.query('SELECT version FROM platform_admin_requests WHERE id=$1', [id])).rows[0].version as number;

  await t.test('cola y expediente: solo roles con lectura; estados y conteos sin importes', async () => {
    const queue = await aud.call('GET', '/savings?limit=50');
    assert.equal(queue.status, 200, JSON.stringify(queue.body));
    const item = queue.body.items.find((x: { tenantId: string }) => x.tenantId === alpha.tenantId);
    assert.equal(item.state, 'PENDING_REVIEW'); assert.equal(item.declarationId, alpha.declaration);
    assert.equal((await sup.call('GET', '/savings')).status, 403);
    const detail = await aud.call('GET', `/savings/${alpha.tenantId}`);
    assert.equal(detail.status, 200); assert.equal(detail.body.summary.state, 'PENDING_REVIEW'); assert.equal(detail.body.summary.legalBasisValid, true);
    // Solo estados, identificadores de la base jurídica y conteos enteros: ningún importe ni dato de clientes.
    assert.deepEqual(Object.keys(detail.body.summary).sort(), ['accountsByStatus', 'accountsWithBalance', 'activeHolds', 'activeMandates', 'authorized',
      'declaration', 'eligible', 'interestAccruedNotCredited', 'interestPostings', 'lastDecision', 'legalBasisValid', 'movements', 'pendingOperations',
      'platformProhibited', 'signedAuthorizationId', 'state']);
    for (const key of ['accountsWithBalance', 'activeHolds', 'activeMandates', 'interestAccruedNotCredited', 'interestPostings', 'movements', 'pendingOperations']) {
      assert.ok(Number.isInteger(detail.body.summary[key]), key);
    }
    assert.doesNotMatch(JSON.stringify(detail.body.summary), /amount|monto|document_number|phone/i);
  });

  let requestId = '';
  await t.test('solicitar: rol sin facultad, base ajena o conflicto con la empresa se rechazan', async () => {
    assert.equal((await sup.call('POST', '/requests', grantBody(alpha))).status, 403);
    const foreign = await com.call('POST', '/requests', grantBody({ tenantId: alpha.tenantId, declaration: beta.declaration }));
    assert.equal(foreign.status, 409); assert.equal(foreign.body.code, 'ACCOUNT_ELIGIBILITY_BASIS_STALE');
    const stale = await com.call('POST', '/requests', grantBody(alpha, { expectedSequence: 4 }));
    assert.equal(stale.body.code, 'ACCOUNT_ELIGIBILITY_STALE');
    const both = await com.call('POST', '/requests', grantBody(alpha, { signedAuthorizationId: randomUUID() }));
    assert.equal(both.status, 400);
    const conflicted = await ins.call('POST', '/requests', grantBody(beta));
    assert.equal(conflicted.status, 409); assert.equal(conflicted.body.code, 'ADMIN_TENANT_CONFLICT');
    const created = await com.call('POST', '/requests', grantBody(alpha));
    assert.equal(created.status, 200, JSON.stringify(created.body)); requestId = created.body.id;
    assert.equal(await eligible(alpha.tenantId), false, 'crear la solicitud no concede nada');
  });

  await t.test('aprobar: ni el solicitante ni un rol que no puede aprobar conceder', async () => {
    assert.equal((await transition(com, requestId, await version(requestId), 'APPROVE')).status, 403);
    assert.equal((await transition(sec, requestId, await version(requestId), 'APPROVE')).status, 403, 'conceder lo aprueba solo SUPERADMIN');
    const approved = await transition(sa, requestId, await version(requestId), 'APPROVE');
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(await eligible(alpha.tenantId), false, 'aprobar no produce el efecto');
  });

  await t.test('ejecutar: exige reautenticación reciente y un ejecutor distinto del solicitante', async () => {
    assert.equal((await com.call('POST', `/requests/${requestId}/execute`, { expectedVersion: await version(requestId) })).status, 403);
    await adminOwner.query("UPDATE platform_admin_sessions SET reauthenticated_at=now()-interval '1 hour' WHERE admin_user_id=$1", [security.id]);
    const noReauth = await sec.call('POST', `/requests/${requestId}/execute`, { expectedVersion: await version(requestId) });
    assert.notEqual(noReauth.status, 200); assert.equal(await eligible(alpha.tenantId), false);
    assert.equal((await decisions(alpha.tenantId)).length, 0);
    await sec.reauth();
    const executed = await sec.call('POST', `/requests/${requestId}/execute`, { expectedVersion: await version(requestId) });
    assert.equal(executed.status, 200, JSON.stringify(executed.body));
    assert.equal(executed.body.result.state, 'GRANTED'); assert.equal(await eligible(alpha.tenantId), true);
    const [row, ...rest] = await decisions(alpha.tenantId);
    assert.equal(rest.length, 0);
    assert.deepEqual([row.action, row.requested_by, row.approved_by, row.executed_by, row.admin_request_id],
      ['GRANTED', commercial.id, superA.id, security.id, requestId]);
    const audit = (await asTenant(alpha.tenantId, "SELECT count(*)::int AS n FROM internal_platform_audit_log WHERE tenant_id=$1 AND action='PLATFORM_SAVINGS_ELIGIBILITY_GRANT'", [alpha.tenantId])).rows[0].n;
    assert.equal(audit, 1);
    const replay = await sec.call('POST', `/requests/${requestId}/execute`, { expectedVersion: await version(requestId) });
    assert.notEqual(replay.status, 500); assert.equal((await decisions(alpha.tenantId)).length, 1, 'repetir no duplica el efecto');
    assert.equal(await eligible(beta.tenantId), false, 'la decisión de Alpha no habilita a Beta');
  });

  async function approvedSuspension(requester: Session, approver: Session) {
    const created = await requester.call('POST', '/requests', { type: 'SAVINGS_ELIGIBILITY_SUSPEND', tenantId: alpha.tenantId,
      payload: { regulatoryClass: 'DEPOSIT_TAKING', expectedSequence: 1 }, reason: 'Suspensión preventiva de la captación', idempotencyKey: `sav-${randomUUID()}` });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal((await transition(approver, created.body.id, await version(created.body.id), 'APPROVE')).status, 200);
    return created.body.id as string;
  }

  await t.test('aprobador desactivado entre aprobación y ejecución: sin efecto', async () => {
    const id = await approvedSuspension(com, sb);
    await adminOwner.query("UPDATE platform_admin_users SET status='DISABLED' WHERE id=$1", [superB.id]);
    try {
      await sec2.reauth();
      const result = await sec2.call('POST', `/requests/${id}/execute`, { expectedVersion: await version(id) });
      assert.equal(result.status, 409); assert.equal(result.body.code, 'REQUEST_APPROVER_INACTIVE');
      assert.equal((await decisions(alpha.tenantId)).length, 1); assert.equal(await eligible(alpha.tenantId), true);
    } finally { await adminOwner.query("UPDATE platform_admin_users SET status='ACTIVE' WHERE id=$1", [superB.id]); }
    assert.equal((await transition(sb, id, await version(id), 'CANCEL')).status, 200);
  });

  await t.test('auditoría obligatoria fallida: la decisión no queda registrada; al recuperarse se aplica una vez', async () => {
    const id = await approvedSuspension(com, sa);
    await owner.query(`CREATE FUNCTION test_fail_savings_audit_180() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.action LIKE 'PLATFORM_SAVINGS_%' THEN RAISE EXCEPTION 'SYNTHETIC_AUDIT_FAILURE'; END IF; RETURN NEW; END $$`);
    await owner.query('CREATE TRIGGER test_fail_savings_audit_180 BEFORE INSERT ON internal_platform_audit_log FOR EACH ROW EXECUTE FUNCTION test_fail_savings_audit_180()');
    try {
      await sec.reauth();
      const failed = await sec.call('POST', `/requests/${id}/execute`, { expectedVersion: await version(id) });
      assert.notEqual(failed.status, 200);
      assert.equal((await decisions(alpha.tenantId)).length, 1, 'sin auditoría no hay decisión');
      assert.equal(await eligible(alpha.tenantId), true);
    } finally {
      await owner.query('DROP TRIGGER test_fail_savings_audit_180 ON internal_platform_audit_log');
      await owner.query('DROP FUNCTION test_fail_savings_audit_180()');
    }
    const retried = await sec.call('POST', `/requests/${id}/execute`, { expectedVersion: await version(id) });
    assert.equal(retried.status, 200, JSON.stringify(retried.body)); assert.equal(retried.body.result.state, 'SUSPENDED');
    assert.equal(await eligible(alpha.tenantId), false);
    assert.deepEqual((await decisions(alpha.tenantId)).map((r) => r.action), ['GRANTED', 'SUSPENDED']);
  });

  await t.test('el puente no escribe la tabla de decisiones fuera del contrato', async () => {
    await bridge.query('BEGIN');
    try {
      await bridge.query("SELECT set_config('app.tenant_id',$1,true)", [beta.tenantId]);
      await assert.rejects(bridge.query(`INSERT INTO account_platform_eligibility_decisions(tenant_id,regulatory_class,sequence,action,declaration_id,reason,
        requested_by,approved_by,executed_by,admin_request_id) VALUES($1,'DEPOSIT_TAKING',1,'GRANTED',$2,'Inserción directa del puente',
        gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid())`, [beta.tenantId, beta.declaration]), { code: '42501' });
    } finally { await bridge.query('ROLLBACK'); }
    assert.equal(await eligible(beta.tenantId), false);
  });
});

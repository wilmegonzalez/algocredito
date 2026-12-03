import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import type { PoolClient } from 'pg';
import type { Request } from 'express';
import { dateInTimeZone } from '../src/shared/date-time.js';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeAsOwner } from './helpers/owner-cleanup.js';

/**
 * Compliance C1 (197) con el rol real de la aplicación (sin dueño ni BYPASSRLS).
 *
 * Perfil regulatorio con revisión independiente y evidencia; designación del
 * oficial con tres identidades distintas; barrera confidencial que ni el
 * propietario ni un permiso general atraviesan, también por SQL directo;
 * políticas versionadas; conservación de 10 años y cadena de la bitácora;
 * aislamiento entre empresas y concurrencia.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';

const VIEW = ['compliance.view'];
const PREPARER = [...VIEW, 'compliance.profile.manage', 'compliance.officer.manage', 'compliance.policies.manage'];
const APPROVER = [...VIEW, 'compliance.profile.approve', 'compliance.officer.confirm', 'compliance.policies.approve'];
// La persona designada también puede confirmar: la regla la excluye por identidad, no por permiso.
const CANDIDATE = [...VIEW, 'compliance.officer.confirm'];

type Actor = { id: string; permissions: string[]; role: 'OWNER' | 'CUSTOM' };

test('PostgreSQL: Compliance C1 — gobierno, barrera confidencial y conservación', { skip: !enabled }, async (t) => {
  // The full PostgreSQL runner uses an owner for legacy fixtures and exposes
  // the separately provisioned runtime. Keep the Compliance checks on that role.
  if (process.env.ACCOUNTS_RUNTIME_DATABASE_URL) {
    process.env.SECURITY_SWEEP_OWNER_URL ??= process.env.DATABASE_URL;
    if (process.env.COMPLIANCE_TEST_SUPER_URL) {
      process.env.SECURITY_SWEEP_ADMIN_URL ??= process.env.COMPLIANCE_TEST_SUPER_URL;
    }
    process.env.DATABASE_URL = process.env.ACCOUNTS_RUNTIME_DATABASE_URL;
  }
  const { pool } = await import('../src/core/database/database.js');
  const service = await import('../src/modules/compliance/compliance.service.js');
  const governance = await import('../src/modules/compliance/compliance-governance.service.js');
  const policies = await import('../src/modules/compliance/compliance-policies.service.js');
  const evidence = await import('../src/modules/compliance/compliance-evidence.service.js');

  const setup = await pool.connect();
  const tenants: string[] = [];
  const users: string[] = [];
  async function seedTenant(label: string, extra: Array<{ key: string; permissions: string[] }>) {
    const tenantId = randomUUID();
    tenants.push(tenantId);
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
    await setup.query(`INSERT INTO organizations (id, name, slug, currency, timezone) VALUES ($1, $2, $3, 'DOP', 'America/Santo_Domingo')`,
      [tenantId, `Cumplimiento ${label}`, `c1-${label.toLowerCase()}-${tenantId.slice(0, 8)}`]);
    const actors: Record<string, Actor> = {};
    for (const { key, permissions } of [{ key: 'owner', permissions: ['*'] }, ...extra]) {
      const userId = randomUUID();
      users.push(userId);
      const roleId = randomUUID();
      await setup.query(`INSERT INTO users (id, name, username, email, password_hash) VALUES ($1, $2, $3, $4, 'x')`,
        [userId, `${label} ${key}`, `c1-${key}-${userId.slice(0, 8)}`, `c1-${key}-${userId.slice(0, 8)}@example.test`]);
      await setup.query(`INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES ($1, $2, $3, $4, $5::text[], false, $6)`,
        [roleId, tenantId, key.toUpperCase(), key, permissions, key === 'owner']);
      await setup.query(`INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1, $2, $3, $4)`,
        [tenantId, userId, key === 'owner' ? 'OWNER' : 'CUSTOM', roleId]);
      actors[key] = { id: userId, permissions, role: key === 'owner' ? 'OWNER' : 'CUSTOM' };
    }
    return { tenantId, actors };
  }

  let a: Awaited<ReturnType<typeof seedTenant>>;
  let b: Awaited<ReturnType<typeof seedTenant>>;
  let solo: Awaited<ReturnType<typeof seedTenant>>;
  try {
    await assertSchemaIncludes(setup, 213);
    a = await seedTenant('A', [
      { key: 'preparer', permissions: PREPARER }, { key: 'approver', permissions: APPROVER },
      { key: 'candidate', permissions: CANDIDATE }, { key: 'viewer', permissions: VIEW },
      { key: 'preparer2', permissions: PREPARER }
    ]);
    b = await seedTenant('B', [{ key: 'candidate', permissions: CANDIDATE }, { key: 'viewer', permissions: VIEW }]);
    solo = await seedTenant('Solo', []);
  } finally {
    setup.release();
  }

  t.after(async () => {
    const ownerUrl = process.env.SECURITY_SWEEP_OWNER_URL;
    if (ownerUrl) {
      const owner = new pg.Pool({ connectionString: ownerUrl });
      try { await owner.query('DROP TABLE IF EXISTS zz_compliance_confidential_c1'); } finally { await owner.end(); }
    }
    await purgeAsOwner(pool, tenants, users);
  });

  const req = (tenantId: string, actor: Actor, body: unknown = {}, params: Record<string, string> = {},
    query: Record<string, string> = {}, headers: Record<string, string> = {}) => ({
    auth: { tenantId, userId: actor.id, role: actor.role, roleCode: actor.role, permissions: actor.permissions },
    body, params, query, headers,
    get: (name: string) => headers[name.toLowerCase()]
  }) as unknown as Request;
  const rejects = async (work: Promise<unknown>, code: string, status?: number) => {
    let caught: any;
    try { await work; } catch (error) { caught = error; }
    assert.ok(caught, `se esperaba ${code}`);
    assert.ok(caught.code === code || String(caught.message).includes(code), `se esperaba ${code}, llegó ${caught.code ?? ''} ${caught.message}`);
    if (status) assert.equal(caught.status, status);
  };
  async function asRuntime<T>(tenantId: string, actorId: string | null, work: (db: PoolClient) => Promise<T>): Promise<T> {
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      await db.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.compliance_actor', $2, true)`, [tenantId, actorId ?? '']);
      const result = await work(db);
      await db.query('ROLLBACK');
      return result;
    } catch (error) {
      await db.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      db.release();
    }
  }
  const sqlError = async (work: Promise<unknown>, pattern: RegExp) => {
    await assert.rejects(work, (error: any) => pattern.test(`${error.code} ${error.message}`));
  };
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF');
  const upload = (tenantId: string, actor: Actor, targetType: string, targetId: string, key = randomUUID(), bytes = pdf) =>
    evidence.uploadEvidence(Object.assign(req(tenantId, actor, bytes, { targetType, targetId }, {}, {
      'x-document-title': 'Acta sintética de cumplimiento', 'x-original-file-name': 'acta.pdf',
      'content-type': 'application/pdf', 'idempotency-key': key
    })));
  const today = dateInTimeZone(new Date(), 'America/Santo_Domingo');

  await t.test('perfil: sin presumir la condición, propuesto y aprobado por personas distintas', async () => {
    const { owner, preparer, approver } = a.actors;
    const first = await service.overview(req(a.tenantId, owner));
    assert.equal(first.profile, null);
    assert.ok(first.obligations.every((o) => o.applicability === 'PROFILE_PENDING'));
    const catalog = await service.catalog(req(a.tenantId, owner, {}, {}, { jurisdiction: 'DO' }));
    const lender = catalog.institutionTypes.find((type: any) => type.code === 'PRIVATE_LENDER');
    assert.equal(lender.statutoryStatus, 'NOT_LISTED');
    assert.equal(lender.supervisorCode, null);

    const key = randomUUID();
    const body = { jurisdiction: 'DO', institutionType: 'PRIVATE_LENDER', obligatedStatus: 'UNDETERMINED',
      legalBasis: 'La Ley 155-17 no nombra a las prestamistas; pendiente de confirmar con asesoría legal.',
      effectiveFrom: today, expectedVersion: 0, idempotencyKey: key };
    const proposed = await service.proposeProfile(req(a.tenantId, owner, body));
    assert.equal(proposed.version, 1);
    assert.equal((await service.proposeProfile(req(a.tenantId, owner, body))).replayed, true);
    await rejects(service.proposeProfile(req(a.tenantId, owner, { ...body, legalBasis: 'Otra justificación distinta del todo.' })), 'COMPLIANCE_KEY_REUSED', 409);
    await rejects(service.proposeProfile(req(a.tenantId, preparer, { ...body, idempotencyKey: randomUUID() })), 'COMPLIANCE_STALE', 409);
    // El propietario tiene todos los permisos y aun así no aprueba lo que propuso.
    await rejects(service.decideProfile(req(a.tenantId, owner, { reason: 'Me apruebo' }, { profileId: proposed.id }), 'APPROVED'),
      'COMPLIANCE_SELF_DECISION_FORBIDDEN', 403);
    await rejects(service.decideProfile(req(a.tenantId, preparer, { reason: 'Apruebo' }, { profileId: proposed.id }), 'APPROVED'),
      'PERMISSION_DENIED', 403);
    await service.decideProfile(req(a.tenantId, approver, { reason: 'Revisado; queda por determinar.' }, { profileId: proposed.id }), 'APPROVED');
    const undetermined = await service.overview(req(a.tenantId, owner));
    assert.equal(undetermined.profile?.obligatedStatus, 'UNDETERMINED');
    assert.ok(undetermined.obligations.every((o) => o.applicability === 'PENDING_DETERMINATION'), 'nada se activa sin determinar la condición');

    const coop = { jurisdiction: 'DO', institutionType: 'SAVINGS_CREDIT_COOPERATIVE', supervisorCode: 'IDECOOP',
      obligatedStatus: 'OBLIGATED', legalBasis: 'Cooperativa de ahorro y crédito: Ley 155-17, art. 32.6.',
      effectiveFrom: today, expectedVersion: 1, idempotencyKey: randomUUID() };
    const second = await service.proposeProfile(req(a.tenantId, preparer, coop));
    await rejects(service.decideProfile(req(a.tenantId, approver, { reason: 'Sin evidencia' }, { profileId: second.id }), 'APPROVED'),
      'COMPLIANCE_PROFILE_EVIDENCE_REQUIRED', 409);
    await upload(a.tenantId, preparer, 'PROFILE', second.id);
    await service.decideProfile(req(a.tenantId, approver, { reason: 'Evidencia revisada.' }, { profileId: second.id }), 'APPROVED');
    const listed = await service.listProfiles(req(a.tenantId, owner));
    assert.deepEqual(listed.items.map((p: any) => p.status), ['APPROVED', 'SUPERSEDED']);
    const obligations = (await service.overview(req(a.tenantId, owner))).obligations;
    const byCode = Object.fromEntries(obligations.map((o) => [o.code, o]));
    assert.equal(byCode['DO-IDECOOP-001']!.applicability, 'PENDING_CONFIRMATION', 'lo pendiente de confirmar no se activa solo');
    assert.equal(byCode['DO-OFFICER']!.applicability, 'APPLICABLE');
    assert.equal(byCode['DO-OFFICER']!.availability, 'AVAILABLE');
    assert.equal(byCode['DO-ROS']!.availability, 'PLANNED');
  });

  let designationId = '';
  await t.test('oficial: nadie se concede el acceso a sí mismo, tampoco el propietario', async () => {
    const { owner, preparer, approver, candidate, preparer2 } = a.actors;
    const self = await governance.proposeDesignation(req(a.tenantId, owner, {
      userId: owner.id, designationRole: 'PRINCIPAL', basis: 'Propuesta del propietario para sí mismo.', validFrom: today, idempotencyKey: randomUUID()
    }));
    await rejects(governance.transitionDesignation(req(a.tenantId, owner, { reason: 'Me confirmo' }, { designationId: self.id }), 'CONFIRM'),
      'COMPLIANCE_SELF_CONFIRMATION_FORBIDDEN', 403);
    // SQL directo con la identidad de sesión del propietario: la base lo rechaza también.
    await sqlError(asRuntime(a.tenantId, owner.id, (db) => db.query(
      `UPDATE compliance_officer_designations SET status = 'ACTIVE', confirmed_by = $2 WHERE id = $1`, [self.id, owner.id])), /23514|check/i);
    await sqlError(asRuntime(a.tenantId, owner.id, (db) => db.query(
      `UPDATE compliance_officer_designations SET status = 'ACTIVE', confirmed_by = $2 WHERE id = $1`, [self.id, approver.id])), /COMPLIANCE_ACTOR_MISMATCH/);
    await governance.transitionDesignation(req(a.tenantId, owner, { reason: 'Se retira la propuesta.' }, { designationId: self.id }), 'WITHDRAW');

    const proposal = await governance.proposeDesignation(req(a.tenantId, preparer, {
      userId: candidate.id, designationRole: 'PRINCIPAL', basis: 'Acta de consejo sintética 2026-01.', validFrom: today, idempotencyKey: randomUUID()
    }));
    await rejects(governance.transitionDesignation(req(a.tenantId, candidate, { reason: 'Acepto' }, { designationId: proposal.id }), 'CONFIRM'),
      'COMPLIANCE_SELF_CONFIRMATION_FORBIDDEN', 403);
    await rejects(governance.transitionDesignation(req(a.tenantId, preparer2, { reason: 'Confirmo una propuesta ajena' }, { designationId: proposal.id }), 'CONFIRM'),
      'PERMISSION_DENIED', 403);
    const fromProposer = await governance.listDesignations(req(a.tenantId, preparer));
    assert.equal(fromProposer.items.find(item => item.id === proposal.id)?.canConfirm, true);
    // La autorización del proponente se comprueba en SQL con los roles vigentes.
    await sqlError(asRuntime(a.tenantId, preparer.id, async db => {
      await db.query(`UPDATE roles SET permissions = ARRAY['compliance.view']
        WHERE (tenant_id,id) IN (SELECT tenant_id,role_id FROM memberships WHERE tenant_id=$1 AND user_id=$2)`,
        [a.tenantId, preparer.id]);
      await db.query(`UPDATE compliance_officer_designations SET status='ACTIVE', confirmed_by=$2 WHERE id=$1`,
        [proposal.id, preparer.id]);
    }), /COMPLIANCE_DESIGNATION_CONFIRM_PERMISSION_REQUIRED/);
    // Dos confirmaciones del proponente para un tercero: una sola cambia el estado.
    const confirm = () => governance.transitionDesignation(req(a.tenantId, preparer, {
      reason: 'Confirmo mi propuesta para otra persona.'
    }, { designationId: proposal.id }), 'CONFIRM');
    const results = await Promise.allSettled([confirm(), confirm()]);
    assert.equal((await governance.listDesignations(req(a.tenantId, preparer))).items.find(item => item.id === proposal.id)?.confirmedBy, preparer.id);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.code, 'COMPLIANCE_TRANSITION_INVALID');
    await asRuntime(a.tenantId, preparer.id, async db => {
      const events = await db.query(`SELECT actor_id, detail FROM compliance_audit_events
        WHERE tenant_id=$1 AND entity_id=$2 AND action='OFFICER_CONFIRMED'`, [a.tenantId, proposal.id]);
      assert.equal(events.rowCount, 1);
      assert.equal(events.rows[0]?.actor_id, preparer.id);
      assert.equal(events.rows[0]?.detail.confirmedOwnProposal, true);
    });
    designationId = proposal.id;
    assert.equal((await governance.confidentialStatus(req(a.tenantId, candidate))).hasAccess, true);
    assert.equal((await governance.confidentialStatus(req(a.tenantId, owner))).hasAccess, false);
  });

  await t.test('barrera confidencial: el comodín, los permisos generales y el SQL directo no la atraviesan', async () => {
    const { owner, candidate, approver } = a.actors;
    await rejects(governance.confidentialWorkspace(req(a.tenantId, owner)), 'COMPLIANCE_CONFIDENTIAL_ACCESS_REQUIRED', 403);
    await rejects(governance.confidentialWorkspace(req(a.tenantId, approver)), 'COMPLIANCE_CONFIDENTIAL_ACCESS_REQUIRED', 403);
    assert.equal((await governance.confidentialWorkspace(req(a.tenantId, candidate))).hasAccess, true);
    const denied = await service.events(req(a.tenantId, owner, {}, {}, { pageSize: '100' }));
    assert.ok(denied.items.some((e: any) => e.action === 'CONFIDENTIAL_ACCESS_DENIED'), 'el intento queda registrado');

    // Eventos confidenciales de la bitácora: solo el oficial los ve.
    const officerSession = await pool.connect();
    try {
      await officerSession.query('BEGIN');
      await officerSession.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.compliance_actor', $2, true)`, [a.tenantId, candidate.id]);
      await officerSession.query(`INSERT INTO compliance_audit_events (tenant_id, seq, actor_id, action, entity_type, confidential, prev_hash, hash)
        VALUES ($1, 1, $2, 'CASE_NOTE_SYNTHETIC', 'case', true, repeat('0',64), repeat('0',64))`, [a.tenantId, candidate.id]);
      await officerSession.query('COMMIT');
    } finally { officerSession.release(); }
    await asRuntime(a.tenantId, candidate.id, async (db) => {
      assert.equal((await db.query(`SELECT count(*)::int n FROM compliance_audit_events WHERE confidential`)).rows[0].n, 1);
      await db.query(`SELECT set_config('app.compliance_actor', $1, true)`, [owner.id]);
      assert.equal((await db.query(`SELECT count(*)::int n FROM compliance_audit_events WHERE confidential`)).rows[0].n, 0);
    });
    await sqlError(asRuntime(a.tenantId, owner.id, (db) => db.query(
      `INSERT INTO compliance_audit_events (tenant_id, seq, actor_id, action, entity_type, confidential, prev_hash, hash)
       VALUES ($1, 1, $2, 'CASE_NOTE_SYNTHETIC', 'case', true, repeat('0',64), repeat('0',64))`, [a.tenantId, owner.id])), /row-level security/);

    // Plantilla para tablas de casos y ROS: solo el migrador la aplica.
    await sqlError(pool.query(`SELECT compliance_protect_confidential_table_197('compliance_policies'::regclass)`), /permission denied/);
    const ownerUrl = process.env.SECURITY_SWEEP_OWNER_URL;
    if (!ownerUrl) return;
    const migrator = new pg.Pool({ connectionString: ownerUrl });
    try {
      const runtimeRole = (await pool.query<{ r: string }>('SELECT current_user AS r')).rows[0]!.r;
      await migrator.query(`CREATE TABLE zz_compliance_confidential_c1 (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, note text NOT NULL)`);
      await migrator.query(`ALTER TABLE zz_compliance_confidential_c1 ENABLE ROW LEVEL SECURITY`);
      await migrator.query(`CREATE POLICY tenant_isolation ON zz_compliance_confidential_c1
        USING (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))
        WITH CHECK (tenant_id = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid))`);
      await migrator.query(`SELECT compliance_protect_confidential_table_197('zz_compliance_confidential_c1'::regclass)`);
      await migrator.query(`GRANT SELECT, INSERT ON zz_compliance_confidential_c1 TO ${runtimeRole}`);
      const seen = async (actorId: string | null, tenantId = a.tenantId) => asRuntime(tenantId, actorId, async (db) =>
        (await db.query(`SELECT count(*)::int n FROM zz_compliance_confidential_c1`)).rows[0].n as number);
      await sqlError(asRuntime(a.tenantId, owner.id, (db) => db.query(
        `INSERT INTO zz_compliance_confidential_c1 (tenant_id, note) VALUES ($1, 'ros sintético')`, [a.tenantId])), /row-level security/);
      const ownSession = await pool.connect();
      try {
        await ownSession.query('BEGIN');
        await ownSession.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.compliance_actor', $2, true)`, [a.tenantId, candidate.id]);
        await ownSession.query(`INSERT INTO zz_compliance_confidential_c1 (tenant_id, note) VALUES ($1, 'ros sintético')`, [a.tenantId]);
        await ownSession.query('COMMIT');
      } finally { ownSession.release(); }
      assert.equal(await seen(candidate.id), 1);
      assert.equal(await seen(owner.id), 0, 'el propietario no la ve');
      assert.equal(await seen(approver.id), 0);
      assert.equal(await seen(null), 0, 'sin identidad no hay acceso');
      assert.equal(await seen(candidate.id, b.tenantId), 0, 'otra empresa no la ve');
      // Membresía desactivada: el acceso termina sin tocar la designación.
      await asRuntime(a.tenantId, null, async () => undefined);
      const deactivate = await pool.connect();
      try {
        await deactivate.query('BEGIN');
        await deactivate.query(`SELECT set_config('app.tenant_id', $1, true)`, [a.tenantId]);
        await deactivate.query(`UPDATE memberships SET is_active = false WHERE tenant_id = $1 AND user_id = $2`, [a.tenantId, candidate.id]);
        await deactivate.query(`SELECT set_config('app.compliance_actor', $1, true)`, [candidate.id]);
        assert.equal((await deactivate.query(`SELECT count(*)::int n FROM zz_compliance_confidential_c1`)).rows[0].n, 0);
        await deactivate.query('ROLLBACK');
      } finally { deactivate.release(); }
    } finally {
      await migrator.query('DROP TABLE IF EXISTS zz_compliance_confidential_c1');
      await migrator.end();
    }
  });

  await t.test('políticas: preparar, aprobar otra persona, sustituir y revocar; contenido inmutable', async () => {
    const { preparer, approver, viewer } = a.actors;
    const created = await policies.createPolicy(req(a.tenantId, preparer, {
      code: 'PLAFT-01', category: 'PROGRAM', title: 'Programa de prevención', summary: 'Resumen sintético.',
      content: 'Contenido sintético de la política de prevención.', effectiveFrom: today, idempotencyKey: randomUUID()
    }));
    const first = (await policies.listPolicies(req(a.tenantId, preparer))).items[0]!;
    assert.equal(first.draft!.canApprove, false);
    await rejects(policies.transitionPolicyVersion(req(a.tenantId, preparer, { reason: 'Aprobada' }, { versionId: created.versionId }), 'APPROVE'),
      'PERMISSION_DENIED', 403);
    await rejects(policies.transitionPolicyVersion(req(a.tenantId, viewer, { reason: 'Aprobada' }, { versionId: created.versionId }), 'APPROVE'),
      'PERMISSION_DENIED', 403);
    await policies.transitionPolicyVersion(req(a.tenantId, approver, { reason: 'Aprobada' }, { versionId: created.versionId }), 'APPROVE');
    const v2 = await policies.draftPolicyVersion(req(a.tenantId, preparer, {
      title: 'Programa de prevención v2', summary: 'Resumen v2.', content: 'Contenido sintético v2 de la política.',
      effectiveFrom: today, expectedVersion: 1, idempotencyKey: randomUUID()
    }, { policyId: created.id }));
    await policies.transitionPolicyVersion(req(a.tenantId, approver, { reason: 'Aprobada v2' }, { versionId: v2.id }), 'APPROVE');
    const own = await policies.createPolicy(req(a.tenantId, a.actors.owner, {
      code: 'PLAFT-02', category: 'TRAINING', title: 'Capacitación', summary: 'Resumen sintético.',
      content: 'Contenido sintético de capacitación anual.', effectiveFrom: today, idempotencyKey: randomUUID()
    }));
    await rejects(policies.transitionPolicyVersion(req(a.tenantId, a.actors.owner, { reason: 'Aprobada' }, { versionId: own.versionId }), 'APPROVE'),
      'COMPLIANCE_SELF_DECISION_FORBIDDEN', 403);
    const after = (await policies.listPolicies(req(a.tenantId, viewer))).items.find((p: any) => p.code === 'PLAFT-01')!;
    assert.deepEqual(after.versions.map((v: any) => [v.version, v.status]), [[2, 'APPROVED'], [1, 'SUPERSEDED']]);
    await sqlError(asRuntime(a.tenantId, preparer.id, (db) => db.query(
      `UPDATE compliance_policy_versions SET content = 'alterado' WHERE id = $1`, [v2.id])), /COMPLIANCE_RECORD_IMMUTABLE/);
    await policies.transitionPolicyVersion(req(a.tenantId, approver, { reason: 'Se revoca' }, { versionId: v2.id }), 'REVOKE');
    assert.equal((await policies.listPolicies(req(a.tenantId, viewer))).items.find((p: any) => p.code === 'PLAFT-01')!.current, null);
  });

  await t.test('conservación: nada se borra, la cadena detecta alteraciones y la purga de 24 meses no la toca', async () => {
    const { owner } = a.actors;
    for (const table of ['compliance_regulatory_profiles', 'compliance_officer_designations', 'compliance_policy_versions', 'compliance_evidence', 'compliance_audit_events']) {
      await sqlError(asRuntime(a.tenantId, owner.id, (db) => db.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [a.tenantId])), /permission denied/);
    }
    await sqlError(asRuntime(a.tenantId, owner.id, (db) => db.query(`UPDATE compliance_audit_events SET detail = '{}' WHERE tenant_id = $1`, [a.tenantId])), /permission denied/);
    await sqlError(pool.query(`DELETE FROM compliance_retention_rules`), /permission denied/);
    const before = (await service.retention(req(a.tenantId, owner))).status;
    assert.equal(before.chainIntact, true);
    assert.equal(before.hiddenOrMissing, 0, 'la cadena general no deja huecos que delaten actividad confidencial');
    const officerView = (await service.retention(req(a.tenantId, a.actors.candidate))).status;
    assert.equal(officerView.hiddenOrMissing, 0, 'el oficial ve la cadena completa');
    assert.equal(officerView.chainIntact, true);
    assert.equal(officerView.events, before.events + 1);
    const ownerUrl = process.env.SECURITY_SWEEP_OWNER_URL;
    const adminUrl = process.env.SECURITY_SWEEP_ADMIN_URL;
    if (ownerUrl) {
      const migrator = new pg.Pool({ connectionString: ownerUrl });
      try {
        // El dueño de las tablas tampoco borra: con el contexto de la empresa la guarda lo impide.
        const ownerSession = await migrator.connect();
        try {
          await ownerSession.query(`SELECT set_config('app.tenant_id', $1, false)`, [a.tenantId]);
          await sqlError(ownerSession.query(`DELETE FROM compliance_officer_designations WHERE tenant_id = $1`, [a.tenantId]), /COMPLIANCE_RECORD_RETAINED/);
          await sqlError(ownerSession.query(`DELETE FROM compliance_audit_events WHERE tenant_id = $1`, [a.tenantId]), /COMPLIANCE_RECORD_RETAINED/);
          // El dueño conserva potestad DDL. Quitar el último evento de una cadena
          // no deja hueco verificable con los datos restantes de esa misma base.
          await ownerSession.query('BEGIN');
          try {
            await ownerSession.query('ALTER TABLE compliance_audit_events DISABLE TRIGGER compliance_audit_chain_197');
            const tail = await ownerSession.query(`DELETE FROM compliance_audit_events
              WHERE tenant_id = $1 AND NOT confidential AND seq = (
                SELECT max(seq) FROM compliance_audit_events WHERE tenant_id = $1 AND NOT confidential
              )`, [a.tenantId]);
            assert.equal(tail.rowCount, 1);
            const check = await ownerSession.query(`SELECT compliance_audit_chain_break_197($1) AS broken,
              compliance_audit_chain_gaps_197($1)::int AS gaps`, [a.tenantId]);
            assert.deepEqual(check.rows[0], { broken: null, gaps: 0 });
          } finally {
            await ownerSession.query('ROLLBACK');
          }
        } finally { ownerSession.release(); }
        await sqlError(migrator.query(`TRUNCATE compliance_audit_events`), /COMPLIANCE_RECORD_RETAINED/);
        await sqlError(migrator.query(`DELETE FROM compliance_obligation_catalog`), /COMPLIANCE_CATALOG_IMMUTABLE/);
      } finally { await migrator.end(); }
    }
    const afterPurge = await asRuntime(a.tenantId, owner.id, async (db) => {
      await db.query('SELECT audit_purge_expired_147($1)', [a.tenantId]);
      return (await db.query(`SELECT count(*)::int n FROM compliance_audit_events WHERE tenant_id = $1`, [a.tenantId])).rows[0].n as number;
    });
    assert.equal(afterPurge, before.events, 'la purga ordinaria de la bitácora no toca la de cumplimiento');
    if (adminUrl) {
      const admin = new pg.Pool({ connectionString: adminUrl });
      try {
        const client = await admin.connect();
        try {
          await client.query(`SET session_replication_role = replica`);
          await client.query(`UPDATE compliance_audit_events SET detail = '{"alterado":true}' WHERE tenant_id = $1 AND NOT confidential AND seq = 2`, [a.tenantId]);
        } finally { client.release(); }
      } finally { await admin.end(); }
      const tampered = (await service.retention(req(a.tenantId, owner))).status;
      assert.equal(tampered.chainIntact, false);
      assert.equal(tampered.brokenAt, 2);
    }
  });

  await t.test('aislamiento entre empresas y empresa unipersonal sin atajos', async () => {
    const otherOwner = b.actors.owner;
    assert.equal((await service.listProfiles(req(b.tenantId, otherOwner))).items.length, 0);
    assert.equal((await governance.listDesignations(req(b.tenantId, otherOwner))).items.length, 0);
    const profileOfA = (await service.listProfiles(req(a.tenantId, a.actors.owner))).items[0]!.id;
    await rejects(evidence.listEvidence(req(b.tenantId, otherOwner, {}, { targetType: 'PROFILE', targetId: profileOfA })), 'COMPLIANCE_EVIDENCE_TARGET_NOT_FOUND', 404);
    await rejects(governance.transitionDesignation(req(b.tenantId, otherOwner, { reason: 'Revoco' }, { designationId }), 'REVOKE'),
      'COMPLIANCE_DESIGNATION_NOT_FOUND', 404);
    await sqlError(asRuntime(b.tenantId, otherOwner.id, (db) => db.query(
      `INSERT INTO compliance_policies (tenant_id, code, category, created_by) VALUES ($1, 'X-1', 'OTHER', $2)`, [a.tenantId, a.actors.owner.id])),
    /row-level security|COMPLIANCE_ACTOR_MISMATCH/);

    const otherCandidate = b.actors.candidate;
    const otherProposal = await governance.proposeDesignation(req(b.tenantId, otherOwner, {
      userId: otherCandidate.id, designationRole: 'PRINCIPAL', basis: 'Designación sintética sin confirmante elegible.',
      validFrom: today, idempotencyKey: randomUUID()
    }));
    const blocked = (await governance.listDesignations(req(b.tenantId, otherOwner))).summary;
    assert.equal(blocked.activeMembers, 3);
    assert.equal(blocked.pending[0]?.id, otherProposal.id);
    assert.equal(blocked.independentConfirmationPossible, false, 'no hay confirmante independiente elegible');
    assert.equal(blocked.confirmationPossible, true, 'el proponente puede confirmar a un tercero');
    const available = (await governance.listDesignations(req(a.tenantId, a.actors.owner))).summary;
    assert.equal(available.independentConfirmationPossible, true);

    const only = solo.actors.owner;
    const summary = (await governance.listDesignations(req(solo.tenantId, only))).summary;
    assert.equal(summary.independentConfirmationPossible, false);
    const own = await governance.proposeDesignation(req(solo.tenantId, only, {
      userId: only.id, designationRole: 'PRINCIPAL', basis: 'Persona natural titular, Reglamento 408-17 art. 28.', validFrom: today, idempotencyKey: randomUUID()
    }));
    await rejects(governance.transitionDesignation(req(solo.tenantId, only, { reason: 'Me confirmo' }, { designationId: own.id }), 'CONFIRM'),
      'COMPLIANCE_SELF_CONFIRMATION_FORBIDDEN', 403);
    assert.equal((await governance.confidentialStatus(req(solo.tenantId, only))).hasAccess, false);
  });

  await t.test('escalamiento, concurrencia e integridad de evidencias', async () => {
    const { owner, preparer, approver, viewer } = a.actors;
    // Quien administra roles sin ser propietario no concede permisos de Cumplimiento.
    const roles = await import('../src/modules/roles/roles.service.js');
    let status = 0; let body: any;
    const response = { status(value: number) { status = value; return this; }, json(value: unknown) { body = value; return this; } } as any;
    const admin: Actor = { id: approver.id, role: 'CUSTOM', permissions: [...APPROVER, 'roles.manage', 'roles.view'] };
    await roles.postRoles(req(a.tenantId, admin, { name: 'Autoconfirmación', permissions: ['compliance.officer.confirm', 'compliance.view'] }), response, (error: unknown) => { throw error; });
    assert.equal(status, 403, JSON.stringify(body));

    // Dos propuestas simultáneas para el mismo cargo: una queda, la otra se informa.
    const proposals = await Promise.allSettled([viewer, approver].map((designee) => governance.proposeDesignation(req(a.tenantId, preparer, {
      userId: designee.id, designationRole: 'ALTERNATE', basis: 'Suplente propuesto en paralelo.', validFrom: today, idempotencyKey: randomUUID()
    }))));
    assert.equal(proposals.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal((proposals.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.code, 'COMPLIANCE_DESIGNATION_PENDING');
    const pendingId = (proposals.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{ id: string }>).value.id;
    await governance.transitionDesignation(req(a.tenantId, preparer, { reason: 'Se retira la prueba.' }, { designationId: pendingId }), 'WITHDRAW');

    // La evidencia alterada en disco no se entrega.
    const profileId = (await service.listProfiles(req(a.tenantId, owner))).items[0]!.id;
    const stored = (await asRuntime(a.tenantId, owner.id, (db) => db.query(
      `SELECT f.storage_key FROM compliance_evidence e JOIN stored_files f ON f.tenant_id = e.tenant_id AND f.id = e.file_id
        WHERE e.tenant_id = $1 AND e.target_id = $2`, [a.tenantId, profileId]))).rows[0].storage_key;
    const items = (await evidence.listEvidence(req(a.tenantId, viewer, {}, { targetType: 'PROFILE', targetId: profileId }))).items;
    assert.equal(items.length, 1);
    const fs = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { config } = await import('../src/core/config/environment.js');
    const fullPath = join(config.FILE_STORAGE_ROOT, stored);
    const call = async () => {
      let sent: Buffer | undefined; let error: any;
      const res = { set() { return this; }, send(value: Buffer) { sent = value; } } as any;
      await evidence.evidenceContent(req(a.tenantId, viewer, {}, { targetType: 'PROFILE', targetId: profileId, evidenceId: items[0].id }), res, (e) => { error = e; });
      return { sent, error };
    };
    assert.deepEqual((await call()).sent, pdf);
    await fs.writeFile(fullPath, Buffer.from('alterado'));
    try { assert.equal((await call()).error?.code, 'COMPLIANCE_EVIDENCE_INTEGRITY'); } finally { await fs.writeFile(fullPath, pdf); }
    await rejects(upload(a.tenantId, viewer, 'PROFILE', profileId), 'PERMISSION_DENIED', 403);
  });

  await t.test('revocación y renuncia terminan el acceso; la historia se conserva', async () => {
    const { candidate } = a.actors;
    await governance.transitionDesignation(req(a.tenantId, candidate, { reason: 'Renuncia al cargo.' }, { designationId }), 'REVOKE');
    assert.equal((await governance.confidentialStatus(req(a.tenantId, candidate))).hasAccess, false);
    const history = (await governance.listDesignations(req(a.tenantId, a.actors.owner))).items;
    assert.ok(history.some((d: any) => d.id === designationId && d.status === 'REVOKED' && d.endReason === 'Renuncia al cargo.'));
  });
});

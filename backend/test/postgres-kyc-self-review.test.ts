import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request } from 'express';
import { fakeRequest, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { purgeAsOwner } from './helpers/owner-cleanup.js';

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('KYC: el catálogo cerrado conserva la revisión independiente', { skip: !enabled }, async t => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const compliance = await import('../src/modules/customers/client-compliance.service.js');
  const identity = await import('../src/modules/identity/identity.service.js');
  const fixtures: CashFixture[] = [];
  t.after(async () => {
    try {
      await purgeAsOwner(pool, fixtures.map(f => f.tenantId), fixtures.flatMap(f => [f.ownerId, f.officerId, f.cashierId]));
    } finally {
      await pool.end();
    }
  });

  const sql = (f: CashFixture, statement: string, parameters: unknown[]) =>
    withBranch(f, () => withTenant(f.tenantId, db => db.query(statement, parameters)));
  async function fixture(label: string) {
    const db = await pool.connect();
    try {
      const f = await seedCashTenant(db, { label });
      fixtures.push(f);
      return f;
    } finally {
      db.release();
    }
  }

  const f = await fixture('KYC sole owner');
  const clientId = randomUUID();
  await sql(f, `INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,
      approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
    VALUES ($1,$2,'Cliente','Sintético','8095550123',$3,'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
  [clientId, f.tenantId, f.ownerId, f.policyVersionId, f.branchId]);
  const profileInput = {
    nationality: 'DO', residenceCountry: 'DO', pepStatus: 'NOT_PEP', economicActivity: 'Comercio',
    sourceOfFunds: 'BUSINESS', expectedMonthlyBand: 'UP_TO_100K', riskRating: 'LOW',
    dueDiligenceLevel: 'STANDARD', nextReviewOn: '2035-01-01'
  };
  const profile = await withBranch(f, () => compliance.prepareComplianceProfile(fakeRequest(f, f.ownerId, {
    role: 'OWNER', permissions: ['*'], params: { clientId }, body: profileInput
  }) as Request));
  const profileId = profile.current.id as string;
  const decision = (actor: string, body: unknown, context = f) =>
    withBranch(context, () => compliance.reviewComplianceProfile(fakeRequest(context, actor, {
      role: 'OWNER', permissions: ['*'], params: { clientId, profileId }, body
    }) as Request));
  const approved = { decision: 'APPROVED', reason: 'Justificación sintética' };
  const denied = { status: 403, code: 'CLIENT_COMPLIANCE_SELF_REVIEW' };
  const loadQueue = (context: CashFixture) => withBranch(context, () => compliance.complianceReviewQueue(
    Object.assign(fakeRequest(context, context.ownerId, { role: 'OWNER', permissions: ['*'] }), { query: {} }) as Request
  ));

  await t.test('solo el Owner tiene permiso de revisión y su expediente indica que la excepción está cerrada', async () => {
    assert.deepEqual(profile.reviewers, []);
    assert.equal(profile.canReviewLatest, false);
    assert.equal(profile.reviewBlockReason, 'PREPARER');
    assert.deepEqual(profile.selfReviewPolicy, {
      policyVersion: 1, status: 'NO_APPROVED_PROCEDURE', available: false,
      defaultClassification: 'INDEPENDENT_REVIEW_REQUIRED',
      administration: { status: 'BLOCKED', blockers: ['NO_FORMAL_PROCEDURE', 'NO_DESIGNATED_AUTHORITY'] },
      procedures: { APPROVED: 'INDEPENDENT_REVIEW_REQUIRED', RETURNED: 'INDEPENDENT_REVIEW_REQUIRED' }
    });
    const queue = await loadQueue(f);
    assert.equal(queue.total, 1);
    assert.deepEqual(queue.selfReviewPolicy, profile.selfReviewPolicy);
    await assert.rejects(decision(f.ownerId, { ...approved, selfReviewPolicy: { available: true } }), { name: 'ZodError' });
    await assert.rejects(decision(f.ownerId, { ...approved, authorization: {
      approvedBy: f.ownerId, status: 'ACTIVE', policyVersion: 1
    } }), { name: 'ZodError' });
    await assert.rejects(decision(f.ownerId, { ...approved, decision: 'UNKNOWN' }), { name: 'ZodError' });
  });

  await t.test('decisiones propias concurrentes y escritura SQL como runtime son rechazadas', async () => {
    await Promise.all([
      assert.rejects(decision(f.ownerId, approved), denied),
      assert.rejects(decision(f.ownerId, { ...approved, decision: 'RETURNED' }), denied),
      assert.rejects(sql(f, `INSERT INTO client_compliance_reviews(tenant_id,profile_id,decision,reason,reviewed_by)
        VALUES($1,$2,'APPROVED','Revisión de prueba',$3)`, [f.tenantId, profileId, f.ownerId]),
      { code: '23514', message: 'CLIENT_COMPLIANCE_SELF_REVIEW' })
    ]);
    const result = await sql(f, `SELECT
      EXISTS (SELECT 1 FROM client_compliance_reviews WHERE profile_id=$1) AS reviewed,
      EXISTS (SELECT 1 FROM audit_logs WHERE action='CLIENT_COMPLIANCE_PROFILE_REVIEWED' AND entity_id=$2) AS audited`,
    [profileId, profileId]);
    assert.deepEqual(result.rows[0], { reviewed: false, audited: false });
  });

  await t.test('la otra empresa no accede al perfil', async () => {
    const other = await fixture('KYC other tenant');
    const queue = await loadQueue(other);
    assert.deepEqual(queue.items, []);
    assert.equal(queue.selfReviewPolicy.available, false);
    await assert.rejects(decision(other.ownerId, approved, other), { status: 404, code: 'CLIENT_COMPLIANCE_NOT_FOUND' });
    assert.equal((await sql(other, 'SELECT id FROM client_compliance_profiles WHERE id=$1', [profileId])).rowCount, 0);
  });

  await t.test('otro revisor habilitado conserva la vía independiente y el Owner sigue bloqueado', async () => {
    const employeePermissions = ['clients.compliance.edit', 'clients.compliance.review', 'branches.view-all'];
    await sql(f, `UPDATE roles SET permissions=permissions || $2::text[]
      WHERE tenant_id=$1 AND code='CASH_OFFICER'`, [f.tenantId, employeePermissions]);
    const employee = (params: Record<string, string>, body: unknown = {}) => fakeRequest(f, f.officerId, {
      role: 'CUSTOM', permissions: employeePermissions, params, body
    }) as Request;
    const before = await withBranch(f, () => compliance.complianceProfile(employee({ clientId })));
    assert.equal(before.reviewBlockReason, 'DECLARATION');
    await withBranch(f, () => identity.submitDeclaration(employee({}, { statement: 'NO_RELEVANT_RELATIONSHIPS' })));
    const after = await withBranch(f, () => compliance.complianceProfile(employee({ clientId })));
    assert.equal(after.canReviewLatest, true);
    assert.equal(after.selfReviewPolicy, undefined);
    await assert.rejects(decision(f.ownerId, approved), denied);
    const reviewed = await withBranch(f, () => compliance.reviewComplianceProfile(employee({ clientId, profileId }, approved)));
    assert.equal(reviewed.state, 'CURRENT');
    const result = await sql(f, 'SELECT reviewed_by FROM client_compliance_reviews WHERE profile_id=$1', [profileId]);
    assert.deepEqual(result.rows, [{ reviewed_by: f.officerId }]);
    const audit = await sql(f, `SELECT user_id FROM audit_logs
      WHERE action='CLIENT_COMPLIANCE_PROFILE_REVIEWED' AND entity_id=$1`, [profileId]);
    assert.deepEqual(audit.rows, [{ user_id: f.officerId }]);
    const next = await withBranch(f, () => compliance.prepareComplianceProfile(employee({ clientId }, profileInput)));
    await assert.rejects(withBranch(f, () => compliance.reviewComplianceProfile(employee({
      clientId, profileId: next.current.id
    }, approved))), denied);
  });
});

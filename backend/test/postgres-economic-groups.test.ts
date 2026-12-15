import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { runWithBranchContext } from '../src/core/database/branch-request-context.js';
import { seedAccountsUiLoan } from './fixtures/accounts-e2e-seed.js';
import { seedCashTenant, withBranch } from './helpers/cash-fixture.js';
import { withRestrictedRuntime } from './helpers/restricted-runtime.js';

test('218: graph review, concurrent overlap, immutable history and concentration at runtime', {
  skip: process.env.ECONOMIC_GROUP_PG_TEST !== '1' || process.env.RUN_POSTGRES_TESTS !== '1'
}, async t => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { readEconomicGroupExposure } = await import('../src/modules/reports/report-economic-group-source.js');
  t.after(() => pool.end());
  const seed = await pool.connect();
  let tenant, other;
  try {
    tenant = await seedCashTenant(seed, { label: 'EconomicGroupA' });
    other = await seedCashTenant(seed, { label: 'EconomicGroupB' });
  } finally { seed.release(); }

  const local = tenant;
  const members = Array.from({ length: 4 }, () => ({ clientId: randomUUID(), sector: 'Comercio' }));
  const foreign = randomUUID();
  const evidenceId = randomUUID();
  const today = await withBranch(local, () => withTenant(local.tenantId, async db => {
    await db.query(`UPDATE roles SET permissions=permissions||ARRAY[
      'clients.company.review','clients.view','clients.compliance.view','branches.view-all']
      WHERE tenant_id=$1 AND code='CASH_OFFICER'`, [local.tenantId]);
    await db.query(`INSERT INTO clients
      (id,tenant_id,first_name,last_name,phone,status,approval_status,created_by,reviewed_by,reviewed_at,
       policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      SELECT id,$2,'Cliente',('Sintético '||n),'8095550122','ACTIVE','APPROVED',$3,$4,now(),$5,'{}',$6,$6
      FROM unnest($1::uuid[]) WITH ORDINALITY AS ids(id,n)`,
    [members.map(m => m.clientId), local.tenantId, local.ownerId, local.officerId, local.policyVersionId, local.branchId]);
    await db.query("SELECT set_config('app.economic_group_actor',$1,true)", [local.ownerId]);
    const { rows: [file] } = await db.query(`INSERT INTO stored_files
      (tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,malware_scan_status,created_by)
      VALUES ($1,$2,'sintetico.pdf','application/pdf','pdf',50,$3,'SKIPPED_DEVELOPMENT',$4) RETURNING id`,
    [local.tenantId, `test/${randomUUID()}.pdf`, 'a'.repeat(64), local.ownerId]);
    await db.query(`INSERT INTO economic_group_evidence(id,tenant_id,file_id,title,sha256,uploaded_by)
      VALUES ($1,$2,$3,'Evidencia sintética',$4,$5)`, [evidenceId, local.tenantId, file.id, 'a'.repeat(64), local.ownerId]);
    return (await db.query('SELECT (now() AT TIME ZONE timezone)::date::text AS day FROM organizations WHERE id=$1',
      [local.tenantId])).rows[0].day as string;
  }));
  await withBranch(other, () => withTenant(other.tenantId, db => db.query(`INSERT INTO clients
    (id,tenant_id,first_name,last_name,phone,status,approval_status,created_by,reviewed_by,reviewed_at,
     policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
    VALUES ($1,$2,'Externo','Sintético','8095550122','ACTIVE','APPROVED',$3,$4,now(),$5,'{}',$6,$6)`,
  [foreign, other.tenantId, other.ownerId, other.officerId, other.policyVersionId, other.branchId])));

  const link = (fromId: string, toId: string) =>
    ({ fromId, toId, kind: 'CONTROL', note: 'Acuerdo sintético', evidenceId, evidenceSource: 'GROUP' });
  const [a, b, c, d] = members;
  const propose = (people: typeof members, links: ReturnType<typeof link>[]) =>
    withBranch(local, () => withTenant(local.tenantId, async db => {
      await db.query("SELECT set_config('app.economic_group_actor',$1,true)", [local.ownerId]);
      return (await db.query(`INSERT INTO economic_group_versions
        (tenant_id,group_id,version,name,valid_from,members,relationships,basis,prepared_by)
        VALUES ($1,gen_random_uuid(),1,'Conjunto sintético',$2,$3,$4,'Evidencia sintética de prueba',$5) RETURNING id`,
      [local.tenantId, today, JSON.stringify(people), JSON.stringify(links), local.ownerId])).rows[0].id as string;
    }));
  const review = (id: string, userId: string, status = 'APPROVED') =>
    withBranch(local, () => withTenant(local.tenantId, async db => {
      await db.query("SELECT set_config('app.economic_group_actor',$1,true)", [userId]);
      return db.query(`UPDATE economic_group_versions SET status=$3,decided_by=$4,decision_reason='Evidencia revisada en prueba'
        WHERE tenant_id=$1 AND id=$2`, [local.tenantId, id, status, userId]);
    }));

  await assert.rejects(propose([a!, b!], [link(a!.clientId, b!.clientId), link(a!.clientId, b!.clientId)]), /RELATIONSHIP_INVALID/);
  await assert.rejects(propose([a!, b!], [link(a!.clientId, b!.clientId), link(b!.clientId, a!.clientId)]), /CIRCULAR/);
  await assert.rejects(propose([a!, b!, c!], [link(a!.clientId, b!.clientId)]), /DISCONNECTED/);
  await assert.rejects(propose([a!, { clientId: foreign, sector: 'Comercio' }], [link(a!.clientId, foreign)]), /MEMBER_INVALID/);
  await assert.rejects(propose([a!, b!], [{ ...link(a!.clientId, b!.clientId), evidenceId: randomUUID() }]), /RELATIONSHIP_INVALID/);
  const pending = await propose([a!, b!], [link(a!.clientId, b!.clientId)]);
  await assert.rejects(review(pending, local.ownerId), /FORBIDDEN/);
  await assert.rejects(review(pending, local.cashierId), /FORBIDDEN/);
  await review(pending, local.officerId);
  await assert.rejects(review(pending, local.officerId, 'REJECTED'), /IMMUTABLE/);
  const overlap = await propose([a!, c!], [link(a!.clientId, c!.clientId)]);
  await assert.rejects(review(overlap, local.officerId), /OVERLAP/);
  await review(overlap, local.officerId, 'REJECTED');

  const queryGroup = (db: import('pg').PoolClient) => db.query('SELECT id FROM economic_group_versions WHERE id=$1', [pending]);
  assert.equal((await withBranch(other, () => withTenant(other.tenantId, queryGroup))).rowCount, 0);
  assert.equal((await runWithBranchContext({ ...local.branchContext, mode: 'BRANCH', branchId: local.branchId,
    canViewAll: false }, () => withTenant(local.tenantId, queryGroup))).rowCount, 0);
  await assert.rejects(withBranch(local, () => withRestrictedRuntime(local.tenantId, db =>
    db.query('DELETE FROM economic_group_versions WHERE id=$1',[pending]))), /permission denied/);

  for (const member of [a!, b!, d!]) await seedAccountsUiLoan(local.tenantId, local.ownerId, member.clientId);
  const filters = { from: today, to: today, operationalDate: today, branchId: '', productId: '', userId: '',
    clientId: '', search: '', status: '', assignedOnly: false, currentUserId: local.ownerId };
  const source = (status: string, search = '') => withBranch(local, () => withTenant(local.tenantId,
    db => readEconomicGroupExposure(db, local.tenantId, { ...filters, status, search }, 1, 25)));
  const { rows } = await source('GROUP');
  assert.deepEqual(rows.map(r => [r.label, Number(r.loanCount), Number(r.exposedCapital), Number(r.portfolioCapital), Number(r.share)]),
    [['Conjunto sintético', 2, 2000, 3000, 66.67], ['Sin grupo confirmado', 1, 1000, 3000, 33.33]]);
  assert.equal((await source('GROUP', 'Conjunto')).rows[0]?.portfolioCapital, '3000.00');
  assert.equal((await source('BORROWER')).total, 3);
  assert.equal((await source('SECTOR')).total, 2);
  assert.equal((await source('CURRENCY')).rows[0]?.share, '100.00');
  assert.equal((await source('PRODUCT')).total, 1);
  assert.equal((await source('BRANCH')).total, 1);

  const e = await propose([c!, d!], [link(c!.clientId, d!.clientId)]);
  const f = await propose([c!, d!], [link(d!.clientId, c!.clientId)]);
  const outcomes = await Promise.allSettled([review(e, local.officerId), review(f, local.officerId)]);
  assert.equal(outcomes.filter(o => o.status === 'fulfilled').length, 1);
  assert.match(String(outcomes.find(o => o.status === 'rejected')?.reason), /OVERLAP/);
});

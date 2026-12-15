import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, RequestHandler, Response } from 'express';
import { Pool } from 'pg';
import type { SessionUser } from '../src/shared/types.js';
import { makeBusinessOfficer } from './helpers/business-officer.js';
import { seedCashTenant } from './helpers/cash-fixture.js';

function capture(handler: RequestHandler, request: Partial<Request> & { auth: SessionUser }) {
  return new Promise<{ body: any; headers: Record<string, string> }>((resolve, reject) => {
    const headers: Record<string, string> = {};
    const response = {
      setHeader(name: string, value: string) { headers[name.toLowerCase()] = value; },
      attachment() { return response; },
      send(body: Buffer) { resolve({ body, headers }); },
      json(body: unknown) { resolve({ body, headers }); }
    };
    void Promise.resolve(handler(request as Request, response as unknown as Response, reject)).catch(reject);
  });
}

test('R3.1-C distribuye archivos con PostgreSQL y la cola canónica', {
  skip: process.env.RUN_REPORT_SCHEDULE_TESTS !== '1'
}, async t => {
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
  const { closeDatabase, withTenant } = await import('../src/core/database/database.js');
  const { branchContextFor } = await import('../src/modules/branches/branch-access.service.js');
  const { processNextJob } = await import('../src/modules/operations/job-worker.service.js');
  const { processNotificationOutbox } = await import('../src/modules/notifications/notification-worker.service.js');
  const { changeSchedule, createSchedule, createScheduleBatch, processReportSchedules, runSchedule, scheduleHistory, scheduleOptions } =
    await import('../src/modules/reports/report-schedules.service.js');
  const { invalidateRevokedScheduledFiles, maintainReportExports, reportExportJob } = await import('../src/modules/reports/report-jobs.service.js');
  const seeder = new Pool({ connectionString: process.env.REPORT_SCHEDULE_SEED_DATABASE_URL });
  t.after(async () => { await seeder.end(); await closeDatabase(); });
  const seed = await seeder.connect();
  const { f, outsider, north } = await (async () => {
    try {
      const f = await seedCashTenant(seed, { label: 'Reportes' });
      const outsider = await seedCashTenant(seed, { label: 'Otra' });
      const north = (await seed.query(`INSERT INTO branches (tenant_id,code,name,currency,timezone,is_main,status)
        VALUES ($1,'NORTE','Norte','DOP','America/Santo_Domingo',false,'ACTIVE') RETURNING id`, [f.tenantId])).rows[0].id;
      await seed.query(`UPDATE roles r SET permissions=permissions||ARRAY['reports.view','reports.export','clients.view','clients.scope.portfolio','clients.export','portfolio.assigned']
        FROM memberships m WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.role_id=r.id`,
      [f.tenantId, f.officerId]);
      await seed.query("SELECT set_config('app.tenant_id',$1,false)", [f.tenantId]);
      await makeBusinessOfficer(seed, { tenantId: f.tenantId, userId: f.officerId, assignedBy: f.ownerId });
      await seed.query(`INSERT INTO user_branch_assignments (tenant_id,user_id,branch_id,is_primary)
        VALUES ($1,$2,$3,true) ON CONFLICT DO NOTHING`, [f.tenantId, f.officerId, f.branchId]);
      for (const [name, branch, assignee] of [['SINTETICO_VISIBLE',f.branchId,f.officerId],
        ['SINTETICO_OCULTO',f.branchId,null], ['SINTETICO_NORTE',north,null]]) {
        await seed.query(`INSERT INTO clients (tenant_id,client_code,first_name,last_name,phone,status,
          approval_status,created_by,reviewed_by,reviewed_at,policy_version_id,policy_snapshot,
          origin_branch_id,servicing_branch_id,assigned_to)
          VALUES ($1,$2,$2,'Reporte','8095550100','ACTIVE','APPROVED',$3,$3,now(),$4,'{}',$5,$5,$6)`,
        [f.tenantId, name, f.ownerId, f.policyVersionId, branch, assignee]);
      }
      return { f, outsider, north };
    } finally {
      seed.release();
    }
  })();

  async function member(tenantId: string, userId: string): Promise<SessionUser> {
    return withTenant(tenantId, async c => {
      const { rows: [row] } = await c.query(`SELECT m.id AS "membershipId",m.role,r.code AS "roleCode",
        membership_effective_permissions_058(m.tenant_id,m.id) AS permissions
        FROM memberships m JOIN roles r ON r.id=m.role_id WHERE m.tenant_id=$1 AND m.user_id=$2`, [tenantId,userId]);
      return { ...row, tenantId, userId, sessionId: randomUUID() };
    });
  }
  const owner = await member(f.tenantId, f.ownerId);
  const officer = await member(f.tenantId, f.officerId);
  const other = await member(outsider.tenantId, outsider.ownerId);
  const ownerBranch = await branchContextFor(owner, 'ALL');
  const assigned = await branchContextFor(officer, f.branchId);
  const otherBranch = await branchContextFor(other, 'ALL');
  const base = { report: 'CLIENTS', branchId: f.branchId, filters: { search: 'SINTETICO' },
    frequency: 'DAILY', timezone: 'America/Santo_Domingo', startsOn: '2025-01-01', localTime: '09:00',
    recipientIds: [f.officerId], formats: ['csv','pdf','xlsx'] };
  const create = (body = base, key = randomUUID(), auth = owner, branchContext = ownerBranch) =>
    capture(createSchedule, { auth, branchContext, body, get: (() => key) as Request['get'] });
  const download = (jobId: string, auth = officer, branchContext = assigned) =>
    capture(reportExportJob, { auth, branchContext, params: { jobId }, method: 'GET', path: '/file' });
  const pump = () => withTenant(f.tenantId, c => processReportSchedules(c, f.tenantId));
  const readJobs = async (scheduleId: string) => (await withTenant(f.tenantId, c => c.query(
    `SELECT j.id,j.status,j.result,d.format,d.run_key FROM report_schedule_deliveries d
      JOIN background_jobs j ON (j.tenant_id,j.id)=(d.tenant_id,d.job_id)
      WHERE d.tenant_id=$1 AND d.schedule_id=$2 ORDER BY d.format`, [f.tenantId,scheduleId]))).rows;
  const inbox = () => capture(scheduleHistory, { auth: officer, branchContext: assigned, params: {}, query: {} });

  await t.test('prevalida destinatarios, sucursales, permisos y catálogos', async () => {
    await assert.rejects(create({ ...base, report: 'ROS' }));
    await assert.rejects(create({ ...base, report: 'INSTITUTIONAL_PROFITABILITY' }), { status: 403 });
    await assert.rejects(create({ ...base, recipientIds: [outsider.ownerId] }), { status: 403 });
    await assert.rejects(create({ ...base, branchId: north }), { status: 403 });
    await assert.rejects(create({ ...base, recipientIds: [owner.userId] }, randomUUID(), officer, assigned), { status: 403 });
    const lookup = await capture(scheduleOptions, { auth: owner, branchContext: ownerBranch,
      query: { report: 'CLIENTS', branchId: f.branchId, search: 'Oficial' } });
    for (const report of ['AGING_BALANCE', 'COLLECTION_PROJECTION', 'DELINQUENT_CLIENTS']) {
      const eligible = await capture(scheduleOptions, { auth: owner, branchContext: ownerBranch,
        query: { report, branchId: f.branchId, search: 'Oficial' } });
      assert.ok(eligible.body.recipients.some((person: { id: string }) => person.id === officer.userId));
      await assert.rejects(capture(scheduleOptions, { auth: officer, branchContext: assigned,
        query: { report, branchId: north } }), { status: 403 });
    }
    assert.ok(lookup.body.recipients.some((person: { id: string }) => person.id === officer.userId));
    assert.ok(!lookup.body.recipients.some((person: { id: string }) => person.id === outsider.officerId));
    const withoutClients = { ...officer, permissions: officer.permissions.filter(permission => permission !== 'clients.view') };
    const catalog = await capture(scheduleOptions, { auth: withoutClients, branchContext: assigned, query: {} });
    assert.ok(!catalog.body.reports.includes('CLIENTS'));
    assert.ok(!catalog.body.reports.includes('ROS'));
  });

  await t.test('crea varias sucursales de forma atómica y revalida a todos los destinatarios', async () => {
    const { branchId: _branchId, ...input } = base;
    const branches = [f.branchId, north];
    const future = '2099-01-01';
    const batch = (branchIds: string[], key: string, recipientIds = [owner.userId]) =>
      runWithBranchContext(ownerBranch, () => capture(createScheduleBatch, {
        auth: owner, branchContext: ownerBranch, body: { ...input, startsOn: future, branchIds, recipientIds },
        get: (() => key) as Request['get']
      }));
    const eligible = await capture(scheduleOptions, { auth: owner, branchContext: ownerBranch,
      query: { report: 'CLIENTS', branchIds: branches.join(','), search: 'Oficial' } });
    assert.ok(!eligible.body.recipients.some((item: { id: string }) => item.id === officer.userId));
    const rejected = randomUUID();
    await assert.rejects(batch(branches, rejected, [officer.userId]), { status: 403 });
    assert.equal((await withTenant(f.tenantId, c => c.query('SELECT 1 FROM report_schedules WHERE id=$1', [rejected]))).rowCount, 0);
    const key = randomUUID();
    const [first, replay] = await Promise.all([batch(branches, key), batch([...branches].reverse(), key)]);
    assert.deepEqual(first.body, replay.body);
    assert.deepEqual(first.body.items.map((item: { branchId: string }) => item.branchId), [...branches].sort());
    assert.equal(new Set(first.body.items.map((item: { id: string }) => item.id)).size, 2);
    await assert.rejects(batch([branches[0]!, branches[0]!], key));
    await assert.rejects(runWithBranchContext(ownerBranch, () => capture(createScheduleBatch, {
      auth: owner, branchContext: ownerBranch, body: { ...input, startsOn: future, branchIds: branches,
        recipientIds: [owner.userId], frequency: 'WEEKLY' },
      get: (() => key) as Request['get']
    })), { status: 409 });
    const wrongScope = await branchContextFor(owner, f.branchId);
    await assert.rejects(runWithBranchContext(wrongScope, () => capture(createScheduleBatch, {
      auth: owner, branchContext: wrongScope, body: { ...input, startsOn: future, branchIds: branches, recipientIds: [owner.userId] },
      get: (() => randomUUID()) as Request['get']
    })), { status: 403 });
  });

  const key = randomUUID();
  const schedule = (await create(base, key)).body;
  await t.test('ejecución manual y periódica concurrentes, idempotencia y suspensión', async () => {
    assert.equal((await create(base, key)).body.id, schedule.id);
    await assert.rejects(create({ ...base, frequency: 'ANNUAL' }, key), { status: 409 });
    const manual = (key: string, auth = owner, branchContext = ownerBranch) => capture(runSchedule,
      { auth, branchContext, params: { scheduleId: schedule.id }, get: (() => key) as Request['get'] });
    const runKey = randomUUID();
    const [first, second] = await Promise.all([manual(runKey),manual(runKey)]);
    assert.equal(first.body.runKey, second.body.runKey);
    await assert.rejects(manual(runKey, other, otherBranch), { status: 404 });
    const change = (status: string) => capture(changeSchedule,
      { auth: owner, branchContext: ownerBranch, params: { scheduleId: schedule.id }, body: { status } });
    assert.equal((await change('SUSPENDED')).body.nextAt, null);
    await assert.rejects(manual(randomUUID()), { status: 409 });
    assert.equal((await change('ACTIVE')).body.status, 'ACTIVE');
    await withTenant(f.tenantId, c => c.query("UPDATE report_schedules SET next_at=now()-interval '2 days' WHERE id=$1", [schedule.id]));
    await Promise.all([pump(),pump()]);
    const { rows } = await withTenant(f.tenantId, c => c.query(`SELECT run_key,count(*)::int AS count
      FROM report_schedule_deliveries WHERE schedule_id=$1 GROUP BY run_key ORDER BY run_key`, [schedule.id]));
    assert.deepEqual(rows.map(row => row.count), [3,3]);
    assert.equal((await readJobs(schedule.id)).length, 2);
    const cross = await withTenant(outsider.tenantId, c => c.query('SELECT id FROM report_schedules WHERE id=$1', [schedule.id]));
    assert.equal(cross.rowCount, 0);
    const wrongBranch = await branchContextFor(owner, north);
    const branchFiltered = await runWithBranchContext(wrongBranch, () => withTenant(f.tenantId, c =>
      c.query('SELECT id FROM report_schedule_deliveries WHERE schedule_id=$1', [schedule.id])));
    assert.equal(branchFiltered.rowCount, 0);
  });

  await t.test('PDF, Excel y CSV privados, revalidación y eliminación del archivo', async () => {
    for (let index=0; index<3; index++) {
      await pump();
      while (await processNextJob(f.tenantId)) { /* drain the queue */ }
    }
    const jobs = await readJobs(schedule.id);
    assert.equal(jobs.length, 6);
    for (const job of jobs) {
      assert.equal(job.status, 'SUCCEEDED');
      const signed = await download(job.id, { ...officer, sessionId: randomUUID() });
      assert.equal(signed.headers['cache-control'], 'private, no-store');
      if (job.format === 'csv') {
        assert.match(String(signed.body), /SINTETICO_VISIBLE/);
        assert.doesNotMatch(String(signed.body), /SINTETICO_OCULTO|SINTETICO_NORTE/);
      }
      if (job.format === 'pdf') assert.match(String(signed.body), /^%PDF/);
      if (job.format === 'xlsx') assert.equal(signed.body.subarray(0,2).toString(), 'PK');
      await assert.rejects(download(job.id, owner, ownerBranch), { status: 404 });
      await assert.rejects(download(job.id, other, otherBranch), { status: 404 });
    }
    assert.equal((await inbox()).body.items.filter((item: { downloadId: string }) => item.downloadId).length, 6);
    const withoutClients = { ...officer, permissions: officer.permissions.filter(permission => permission !== 'clients.view') };
    const hidden = await capture(scheduleHistory, { auth: withoutClients, branchContext: assigned, params: {}, query: {} });
    assert.deepEqual(hidden.body, { items: [], hasMore: false });
    const expired = jobs[0]!;
    await withTenant(f.tenantId, async c => {
      await c.query("UPDATE background_jobs SET created_at=now()-interval '1 day' WHERE id=$1",[expired.id]);
      await maintainReportExports(c, f.tenantId);
    });
    await assert.rejects(download(expired.id), { status: 404 });
    assert.equal((await readJobs(schedule.id)).find(job => job.id===expired.id)?.result, null);
    assert.ok((await inbox()).body.items.some((item: { status: string }) => item.status === 'EXPIRED'));
    await withTenant(f.tenantId, c => c.query('UPDATE users SET auth_version=auth_version+1 WHERE id=$1',[officer.userId]));
    await assert.rejects(download(jobs[1]!.id), { status: 403 });
    assert.equal((await readJobs(schedule.id)).find(job => job.id===jobs[1]!.id)?.result, null);
    await withTenant(f.tenantId, c => invalidateRevokedScheduledFiles(c, f.tenantId));
    assert.ok((await readJobs(schedule.id)).every(job => job.result === null));
    const completed = (await create({ ...base, recipientIds: [owner.userId], formats: ['csv'] })).body;
    const finished = { auth: owner, branchContext: ownerBranch, params: { scheduleId: completed.id } };
    await capture(runSchedule, { ...finished, get: (() => randomUUID()) as Request['get'] });
    await pump();
    assert.equal(await processNextJob(f.tenantId), true);
    assert.equal((await readJobs(completed.id))[0]?.status, 'SUCCEEDED');
    await capture(changeSchedule, { ...finished, body: { status: 'CANCELED' } });
    const [withdrawn] = await readJobs(completed.id);
    assert.equal(withdrawn.status, 'SUCCEEDED');
    assert.equal(withdrawn.result, null);
    const finishedHistory = await capture(scheduleHistory, { ...finished, query: {} });
    assert.equal(finishedHistory.body.items[0].status, 'WITHDRAWN');
    const pending = (await create({ ...base, recipientIds: [owner.userId], formats: ['pdf'] })).body;
    const cancellation = { auth: owner, branchContext: ownerBranch, params: { scheduleId: pending.id } };
    await capture(runSchedule, { ...cancellation, get: (() => randomUUID()) as Request['get'] });
    assert.equal((await capture(changeSchedule, { ...cancellation, body: { status: 'CANCELED' } })).body.status, 'CANCELED');
    const history = await capture(scheduleHistory, { ...cancellation, query: {} });
    assert.deepEqual(history.body.items.map((item: { status: string }) => item.status), ['CANCELED']);
    await assert.rejects(capture(runSchedule, { ...cancellation, get: (() => randomUUID()) as Request['get'] }), { status: 409 });
  });

  await t.test('despacha avisos genéricos al buzón privado y nunca a push', async () => {
    await processNotificationOutbox();
    await processNotificationOutbox();
    const notifications = await withTenant(f.tenantId, c => c.query(`
      SELECT o.affected_user_id AS expected,n.recipient_user_id AS recipient,n.action_url AS url,
        n.resource_id AS resource,n.metadata,n.body,
        EXISTS (SELECT 1 FROM notification_push_deliveries p WHERE p.notification_id=n.id) AS push
      FROM notifications n JOIN notification_outbox o ON o.id=n.outbox_id AND o.tenant_id=n.tenant_id
      WHERE o.tenant_id=$1 AND o.aggregate_type='report-export'`, [f.tenantId]));
    assert.ok(notifications.rows.length >= 7);
    for (const notice of notifications.rows) {
      assert.equal(notice.recipient, notice.expected);
      assert.equal(notice.url, '/reportes/programados');
      assert.equal(notice.resource, null);
      assert.deepEqual(notice.metadata, {});
      assert.doesNotMatch(notice.body, /SINTETICO|CLIENTS/);
      assert.equal(notice.push, false);
    }
  });
});

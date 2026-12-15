import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import pg from 'pg';
import { seedCashTenant, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { insertAssignment } from '../src/modules/business-officers/business-officers.repository.js';

/*
 * Alcance de cartera en las rutas ligadas a un cliente o préstamo. Antes solo
 * comprobaban la empresa: un usuario limitado a su cartera leía el perfil de
 * cumplimiento, las afiliaciones y las cuentas de clientes ajenos de su sucursal,
 * y podía archivarlos. Quien tiene el permiso sin esa limitación no cambia.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';

test('PostgreSQL: rutas de cliente respetan la cartera asignada', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { accountsRouter } = await import('../src/modules/accounts/accounts.routes.js');
  const { customersRouter } = await import('../src/modules/customers/customers.routes.js');
  const { guaranteesRouter } = await import('../src/modules/guarantees/guarantees.routes.js');
  const { branchesRouter } = await import('../src/modules/branches/branches.routes.js');
  const { errorHandler } = await import('../src/core/http/error.middleware.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
  const { runWithClientActor } = await import('../src/core/security/client-access.js');
  const admin = process.env.SECURITY_SWEEP_ADMIN_URL
    ? new pg.Pool({ connectionString: process.env.SECURITY_SWEEP_ADMIN_URL }) : pool;

  const setup = await admin.connect();
  let f!: CashFixture;
  const ids: Record<string, string> = {};
  const profile: Record<string, string> = {};
  try {
    f = await seedCashTenant(setup, { label: 'Alcance' });
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    await setup.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority) SELECT $1,id,'ACTIVE','LOCAL_LEGACY' FROM plans WHERE code='ADVANCED'`, [f.tenantId]);
    for (const officerUserId of [f.officerId, f.cashierId]) {
      await insertAssignment(setup, { tenantId: f.tenantId, officerUserId, reason: 'Fixture',
        effectiveFrom: null, effectiveUntil: null, assignedBy: f.ownerId });
    }
    const seed = async (key: string, clientOwner: string | null, loanOwner: string | null) => {
      const clientId = randomUUID();
      await setup.query(
        `INSERT INTO clients (id, tenant_id, client_code, first_name, last_name, phone, status, approval_status,
           created_by, reviewed_by, reviewed_at, assigned_to, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,$3,$4,'Alcance','8095550100','ACTIVE','APPROVED',$5,$5,CURRENT_TIMESTAMP,$6,$7,'{}'::jsonb,$8,$8)`,
        [clientId, f.tenantId, `CLI-${clientId.slice(0, 8)}`, `ALC${key}`, f.ownerId, clientOwner, f.policyVersionId, f.branchId]);
      ids[`client${key}`] = clientId;
      if (loanOwner !== undefined) {
        const loanId = randomUUID();
        await setup.query(
          `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
             installment_count, frequency, planned_first_payment_date, total_interest, total_payable, status,
             created_by, assigned_to, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
           VALUES ($1,$2,$3,$4,'DOP',100,0,1,'MONTHLY',CURRENT_DATE+30,0,100,'ACTIVE',$5,$6,$7,'{}'::jsonb,$8,$8)`,
          [loanId, f.tenantId, clientId, `ALC-${key}`, f.ownerId, loanOwner, f.policyVersionId, f.branchId]);
        ids[`loan${key}`] = loanId;
      }
      profile[key] = (await setup.query(
        `INSERT INTO client_compliance_profiles (tenant_id, client_id, version, nationality, residence_country, pep_status,
           economic_activity, source_of_funds, expected_monthly_band, risk_rating, due_diligence_level, next_review_on, prepared_by)
         VALUES ($1,$2,1,'DO','DO','NOT_PEP','SECRETO-OCUPACION','SALARY','UP_TO_25K','LOW','STANDARD',CURRENT_DATE+30,$3) RETURNING id`,
        [f.tenantId, clientId, f.ownerId])).rows[0].id;
    };
    await seed('Mine', f.officerId, null);
    await seed('ViaLoan', f.cashierId, f.officerId);
    await seed('Theirs', f.cashierId, f.cashierId);
    await seed('Archived', f.officerId, null);
    await setup.query(`UPDATE clients SET is_archived=true, archived_at=CURRENT_TIMESTAMP, archived_by=$3, archive_reason='Prueba de privacidad', status='INACTIVE'
      WHERE tenant_id=$1 AND id=$2`, [f.tenantId, ids.clientArchived, f.ownerId]);
    await setup.query(`SELECT set_config('app.tenant_id', '', false)`);
  } finally { setup.release(); }

  const base = ['clients.view', 'clients.compliance.view', 'clients.compliance.edit', 'clients.compliance.review',
    'clients.archive', 'clients.anonymize', 'clients.purge', 'accounts.view', 'accounts.manage', 'loans.view', 'guarantees.view'];
  const profiles: Record<string, { userId: string; role: 'OWNER' | 'CUSTOM'; permissions: string[] }> = {
    clientOnly: { userId: f.officerId, role: 'CUSTOM', permissions: ['clients.view', 'guarantees.view', 'portfolio.assigned', 'clients.scope.portfolio'] },
    limited: { userId: f.officerId, role: 'CUSTOM', permissions: [...base.filter((key) => !['clients.archive', 'clients.anonymize', 'clients.purge'].includes(key)), 'portfolio.assigned', 'clients.scope.portfolio'] },
    limitedAdmin: { userId: f.officerId, role: 'CUSTOM', permissions: [...base, 'portfolio.assigned', 'clients.scope.portfolio'] },
    full: { userId: f.officerId, role: 'CUSTOM', permissions: [...base.filter((key) => !['clients.archive', 'clients.anonymize', 'clients.purge'].includes(key)), 'clients.scope.legacy'] }
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const actor = profiles[String(req.headers['x-actor'])]!;
    const auth = { tenantId: f.tenantId, ...actor, roleCode: actor.role, roleName: actor.role, email: 'a@example.test' };
    Object.assign(req, { auth, branchContext: f.branchContext });
    runWithClientActor(auth, () => runWithBranchContext(f.branchContext, next));
  });
  app.use(accountsRouter, customersRouter, branchesRouter, guaranteesRouter);
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (actor: string, method: string, path: string, body?: unknown) => {
    const response = await fetch(url + path, { method, headers: { 'x-actor': actor, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, text: await response.text() };
  };

  try {
    const reads = (client: string) => [
      `/clients/${client}/compliance-profile`,
      `/clients/${client}/affiliations`,
      `/clients/${client}/accounts`,
      `/clients/${client}/branch-history`
    ];

    await t.test('lecturas de un cliente ajeno: 404 y sin datos', async () => {
      for (const path of reads(ids.clientTheirs!)) {
        const denied = await call('limited', 'GET', path);
        assert.equal(denied.status, 404, path);
        assert.doesNotMatch(denied.text, /SECRETO|ALCTheirs/, path);
      }
      assert.equal((await call('limited', 'GET', `/loans/${ids.loanTheirs}/branch-history`)).status, 404);
      assert.equal((await call('limitedAdmin', 'GET', `/clients/${ids.clientTheirs}/lifecycle`)).status, 404);
    });

    await t.test('expediente sin permiso de préstamos no entrega cifras de crédito', async () => {
      const path = `/clients/${ids.clientViaLoan}`;
      const limited = await call('clientOnly', 'GET', path);
      assert.equal(limited.status, 200);
      assert.equal(JSON.parse(limited.text).loanCount, 0);
      assert.deepEqual(JSON.parse(limited.text).activeCreditByCurrency, []);
      const authorized = await call('limited', 'GET', path);
      assert.equal(authorized.status, 200);
      assert.equal(JSON.parse(authorized.text).loanCount, 1);
      assert.equal((await call('clientOnly', 'GET', path + '/guarantees')).status, 403);
      assert.equal((await call('limited', 'GET', `/clients/${ids.clientTheirs}/guarantees`)).status, 404);
      assert.equal((await call('clientOnly', 'GET', `/accounts/summary?clientId=${ids.clientViaLoan}`)).status, 403);
    });

    await t.test('su cartera, directa o por un préstamo asignado, sigue accesible', async () => {
      for (const key of ['clientMine', 'clientViaLoan']) {
        for (const path of reads(ids[key]!)) assert.equal((await call('limited', 'GET', path)).status, 200, path);
        assert.equal((await call('limitedAdmin', 'GET', `/clients/${ids[key]}/lifecycle`)).status, 200);
      }
      assert.match((await call('limited', 'GET', `/clients/${ids.clientMine}/compliance-profile`)).text, /SECRETO-OCUPACION/);
      assert.equal((await call('limited', 'GET', `/loans/${ids.loanViaLoan}/branch-history`)).status, 200);
    });

    await t.test('quien no está limitado a su cartera no cambia', async () => {
      for (const path of reads(ids.clientTheirs!)) assert.equal((await call('full', 'GET', path)).status, 200, path);
      assert.equal((await call('full', 'GET', `/loans/${ids.loanTheirs}/branch-history`)).status, 200);
    });

    await t.test('un cliente archivado no se lee sin el permiso de archivo', async () => {
      assert.equal((await call('limited', 'GET', `/clients/${ids.clientArchived}/compliance-profile`)).status, 404);
      assert.equal((await call('full', 'GET', `/clients/${ids.clientArchived}/compliance-profile`)).status, 404);
      assert.equal((await call('limitedAdmin', 'GET', `/clients/${ids.clientArchived}/compliance-profile`)).status, 200);
    });

    await t.test('escrituras sobre un cliente ajeno: 404 y sin cambios', async () => {
      const before = await withTenant(f.tenantId, async (client) => (await client.query(
        `SELECT (SELECT is_archived FROM clients WHERE tenant_id=$1 AND id=$2) AS archived,
                (SELECT count(*)::int FROM client_compliance_profiles WHERE tenant_id=$1 AND client_id=$2) AS profiles,
                (SELECT count(*)::int FROM client_compliance_reviews WHERE tenant_id=$1 AND profile_id=$3) AS reviews,
                (SELECT count(*)::int FROM party_affiliations WHERE tenant_id=$1 AND client_id=$2) AS affiliations`,
        [f.tenantId, ids.clientTheirs, profile.Theirs])).rows[0]);
      const client = ids.clientTheirs!;
      assert.equal((await call('limitedAdmin', 'POST', `/clients/${client}/archive`, { reason: 'Intento fuera de cartera' })).status, 404);
      assert.equal((await call('limitedAdmin', 'POST', `/clients/${client}/restore`, { reason: 'Intento fuera de cartera' })).status, 404);
      for (const [action, confirmation] of [['anonymize', 'ANONIMIZAR'], ['purge', 'ELIMINAR DEFINITIVAMENTE']] as const) {
        const denied = await call('limitedAdmin', 'POST', `/clients/${client}/${action}`, {
          reason: 'Intento fuera de la cartera asignada', currentPassword: 'no-importa', confirmation });
        assert.equal(denied.status, 404, `${action}: ${denied.text}`);
      }
      const prepared = await call('limited', 'POST', `/clients/${client}/compliance-profile`, {
        nationality: 'DO', residenceCountry: 'DO', pepStatus: 'NOT_PEP', economicActivity: 'Intento', sourceOfFunds: 'SALARY',
        expectedMonthlyBand: 'UP_TO_25K', riskRating: 'LOW', dueDiligenceLevel: 'STANDARD', nextReviewOn: '2030-01-01' });
      assert.equal(prepared.status, 404, prepared.text);
      const review = await call('limited', 'POST', `/clients/${client}/compliance-profile/${profile.Theirs}/review`, {
        decision: 'APPROVED', reason: 'Intento fuera de la cartera asignada' });
      assert.equal(review.status, 404, review.text);
      const affiliation = await call('limited', 'POST', `/clients/${client}/affiliations`, { startedOn: '2026-01-01', idempotencyKey: randomUUID() });
      assert.equal(affiliation.status, 404, affiliation.text);
      const ended = await call('limited', 'POST', `/clients/${client}/affiliations/${randomUUID()}/end`, { endedOn: '2026-01-01', reason: 'Intento fuera de la cartera asignada' });
      assert.equal(ended.status, 404, ended.text);
      const transfer = await call('limited', 'POST', `/clients/${client}/branch-transfer`, { newBranchId: f.branchId, reason: 'Intento fuera de la cartera asignada' });
      assert.ok([403, 404].includes(transfer.status), transfer.text);
      const after = await withTenant(f.tenantId, async (db) => (await db.query(
        `SELECT (SELECT is_archived FROM clients WHERE tenant_id=$1 AND id=$2) AS archived,
                (SELECT count(*)::int FROM client_compliance_profiles WHERE tenant_id=$1 AND client_id=$2) AS profiles,
                (SELECT count(*)::int FROM client_compliance_reviews WHERE tenant_id=$1 AND profile_id=$3) AS reviews,
                (SELECT count(*)::int FROM party_affiliations WHERE tenant_id=$1 AND client_id=$2) AS affiliations`,
        [f.tenantId, ids.clientTheirs, profile.Theirs])).rows[0]);
      assert.deepEqual(after, before);
    });

    await t.test('la cola de cumplimiento solo lista su cartera', async () => {
      const limited = await call('limited', 'GET', '/clients/compliance-reviews');
      assert.equal(limited.status, 200, limited.text);
      assert.doesNotMatch(limited.text, /ALCTheirs/);
      assert.match(limited.text, /ALCMine/);
      assert.match((await call('full', 'GET', '/clients/compliance-reviews')).text, /ALCTheirs/);
    });
  } finally {
    server.close();
    const cleanup = await admin.connect();
    try {
      await purgeTenant(cleanup, f.tenantId).catch(() => undefined);
    } finally { cleanup.release(); }
    if (admin !== pool) await admin.end();
  }
});

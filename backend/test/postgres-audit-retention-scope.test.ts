import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { makeBusinessOfficer } from './helpers/business-officer.js';
import { purgeTenant } from './helpers/purge-tenant.js';

/*
 * Bitácora de auditoría: retención aprobada (AUD-08.1) y alcance de cartera en
 * la lectura global (AUD-08.3). Los privilegios del rol runtime (AUD-08.2) se
 * prueban con roles reales en deployment/tests/upgrade-146-147.test.sh.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: retención y alcance de la bitácora de auditoría', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { purgeExpiredAuditLogs, AUDIT_RETENTION_MONTHS } = await import('../src/core/database/retention.service.js');
  const auditService = await import('../src/modules/audit/audit.service.js');
  const { auditRouter } = await import('../src/modules/audit/audit.routes.js');
  const { errorHandler } = await import('../src/core/http/error.middleware.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
  const { audit } = await import('../src/shared/utils.js');

  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const ownerId = randomUUID();
  const collectorId = randomUUID();
  const officerId = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  const ids: Record<string, string> = {};
  let mainBranch = '';
  let northBranch = '';

  const setup = await pool.connect();
  try {
    await setup.query(
      `INSERT INTO users (id, name, username, email, password_hash)
       VALUES ($1,'Propietaria',$2,$3,'integration-test'),($4,'Cobradora',$5,$6,'integration-test'),
              ($7,'Oficial',$8,$9,'integration-test')`,
      [ownerId, `owner-${suffix}`, `owner-${suffix}@example.test`,
        collectorId, `col-${suffix}`, `col-${suffix}@example.test`,
        officerId, `off-${suffix}`, `off-${suffix}@example.test`]
    );
    for (const [tenant, slug] of [[tenantId, 'a'], [otherTenantId, 'b']]) {
      await setup.query(
        `INSERT INTO organizations (id, name, slug, currency, timezone)
         VALUES ($1,'Bitácora',$2,'DOP','America/Santo_Domingo')`,
        [tenant, `audit-scope-${slug}-${suffix}`]
      );
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenant]);
      const ownerRole = randomUUID();
      await setup.query(
        `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
         VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
        [ownerRole, tenant]
      );
      await setup.query(
        `INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1,$2,'OWNER',$3)`,
        [tenant, ownerId, ownerRole]
      );
    }
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
    const customRole = randomUUID();
    await setup.query(
      `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
       VALUES ($1,$2,'AUDITOR_CARTERA','Auditor de cartera',ARRAY['audit.view','portfolio.assigned','loans.view']::text[],false,false)`,
      [customRole, tenantId]
    );
    for (const user of [collectorId, officerId]) {
      await setup.query(
        `INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1,$2,'CUSTOM',$3)`,
        [tenantId, user, customRole]
      );
      await makeBusinessOfficer(setup, { tenantId, userId: user, assignedBy: ownerId });
    }
    const policyId = randomUUID();
    await setup.query(
      `INSERT INTO tenant_policy_versions (id, tenant_id, version, config, config_hash, change_reason, created_by)
       VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba',$3)`,
      [policyId, tenantId, ownerId]
    );
    await setup.query('UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1', [tenantId, policyId]);
    mainBranch = (await setup.query('SELECT id FROM branches WHERE tenant_id=$1 AND is_main=true', [tenantId])).rows[0].id;
    northBranch = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, status, is_main, timezone, created_by, currency)
       VALUES ($1,'NORTE','Norte','ACTIVE',false,'America/Santo_Domingo',$2,'DOP') RETURNING id`,
      [tenantId, ownerId]
    )).rows[0].id;
    await setup.query(
      `INSERT INTO user_branch_assignments (tenant_id,user_id,branch_id,is_primary,assigned_by)
       VALUES ($1,$2,$3,false,$4)`, [tenantId, collectorId, northBranch, ownerId]
    );

    async function client(key: string, assignedTo: string | null) {
      const id = randomUUID();
      ids[key] = id;
      await setup.query(
        `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, status,
           approval_status, reviewed_by, reviewed_at, policy_version_id, policy_snapshot, assigned_to,
           origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,$3,'Prueba','8095550111',$4,'ACTIVE','APPROVED',$4,CURRENT_TIMESTAMP,$5,'{}'::jsonb,$6,$7,$7)`,
        [id, tenantId, `Cliente${key}`, ownerId, policyId, assignedTo, mainBranch]
      );
    }
    async function loan(key: string, clientKey: string, assignedTo: string, branch = mainBranch) {
      const id = randomUUID();
      ids[key] = id;
      await setup.query(
        `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal,
           annual_interest_rate, installment_count, frequency, planned_first_payment_date,
           total_interest, total_payable, status, created_by, policy_version_id,
           policy_snapshot, origin_branch_id, servicing_branch_id, assigned_to)
         VALUES ($1,$2,$3,$4,'DOP',1000,12,1,'MONTHLY',DATE '2026-12-10',150,1150,'DISBURSED',$5,$6,'{}'::jsonb,$7,$7,$8)`,
        [id, tenantId, ids[clientKey], `AUD-${key}-${suffix}`, ownerId, policyId, branch, assignedTo]
      );
    }
    async function payment(key: string, loanKey: string) {
      const id = randomUUID();
      ids[key] = id;
      await setup.query(
        `INSERT INTO payments (id, tenant_id, loan_id, receipt_number, currency, amount, payment_date, method,
           payment_type, received_by, status, operational_date, balance_before, balance_after, recorded_by,
           collection_branch_id, collection_branch_source, payment_channel, cash_link_status, synchronized_at)
         VALUES ($1,$2,$3,$4,'DOP',100,CURRENT_TIMESTAMP,'CASH','INSTALLMENT',$5,'CONFIRMED',CURRENT_DATE,
           1150,1050,$5,$6,'LOAN_SERVICING_BRANCH','IN_PERSON','LEGACY_UNLINKED',CURRENT_TIMESTAMP)`,
        [id, tenantId, ids[loanKey], `AUD-${id.slice(0, 8)}`, ownerId, mainBranch]
      );
      await setup.query(
        `INSERT INTO payment_allocations (tenant_id, payment_id, installment_number_snapshot, amount,
           principal_amount, interest_amount, late_fee_amount, charges_amount, other_amount)
         VALUES ($1,$2,1,100,100,0,0,0,0)`, [tenantId, id]
      );
    }
    await client('C_OWN', null);          // tiene un préstamo de la cobradora
    await client('C_OTHER', null);        // solo préstamo de otro oficial
    await client('C_ASSIGNED', collectorId); // asignado a la cobradora, sin préstamos
    await loan('L_OWN', 'C_OWN', collectorId);
    await loan('L_OTHER', 'C_OTHER', officerId);
    await loan('L_NORTH', 'C_OWN', collectorId, northBranch);
    await payment('P_OWN', 'L_OWN');
    await payment('P_OTHER', 'L_OTHER');
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      await purgeTenant(cleanup, tenantId);
      await purgeTenant(cleanup, otherTenantId);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[ownerId, collectorId, officerId]]);
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  // Eventos reales de la bitácora, escritos por `audit()`.
  const events: Record<string, string> = {};
  await withTenant(tenantId, async (client) => {
    const write = async (key: string, action: string, type: string, entityId: string, metadata: Record<string, unknown> = {}) => {
      await audit(client, tenantId, ownerId, action, type, entityId, metadata);
      events[key] = entityId;
    };
    await write('loanOwn', 'LOAN_UPDATED', 'loan', ids.L_OWN!);
    await write('loanOther', 'LOAN_UPDATED', 'loan', ids.L_OTHER!);
    await write('loanNorth', 'LOAN_UPDATED', 'loan', ids.L_NORTH!);
    await write('paymentOwn', 'PAYMENT_RECEIVED', 'payment', ids.P_OWN!, { loanId: ids.L_OWN });
    await write('paymentOther', 'PAYMENT_RECEIVED', 'payment', ids.P_OTHER!, { loanId: ids.L_OTHER });
    await write('clientOwn', 'CLIENT_UPDATED', 'client', ids.C_OWN!);
    await write('clientOther', 'CLIENT_UPDATED', 'client', ids.C_OTHER!);
    await write('clientAssigned', 'CLIENT_UPDATED', 'client', ids.C_ASSIGNED!);
    await write('guarantorUnlinked', 'GUARANTOR_CREATED', 'guarantor', randomUUID());
    await write('cashForOther', 'CASH_MOVEMENT_REVERSED', 'cash-movement', randomUUID(), { loanId: ids.L_OTHER });
    // Administrativo (sección ADMIN): conserva su alcance, sin cartera.
    await write('admin', 'ORGANIZATION_SETTINGS_UPDATED', 'organization', randomUUID(), { fields: ['name'] });
  });

  /** Ejecuta el handler real de la bitácora con una identidad dada. */
  async function read(auth: Record<string, unknown>, query: Record<string, string> = {}, branch?: string) {
    let status = 200;
    let body: any;
    let failure: unknown;
    const branchContext = branch
      ? { mode: 'BRANCH', branchId: branch, canViewAll: false, allowedBranchIds: [branch], branches: [] }
      : { mode: 'ALL', branchId: null, canViewAll: true, allowedBranchIds: [mainBranch, northBranch], branches: [] };
    const req = { auth: { tenantId, ...auth }, query, params: {}, branchContext } as any;
    const res = {
      status(code: number) { status = code; return res; },
      json(value: unknown) { body = value; return res; }
    } as any;
    await runWithBranchContext(branchContext as never, () =>
      auditService.getAuditLogs(req, res, ((error: unknown) => { failure = error; }) as never) as Promise<void>);
    if (failure) throw failure;
    return { status, body };
  }
  const owner = { userId: ownerId, role: 'OWNER', roleCode: 'OWNER', permissions: ['*'] };
  const globalAuditor = { userId: officerId, role: 'CUSTOM', roleCode: 'AUDITOR', permissions: ['audit.view'] };
  const portfolioAuditor = {
    userId: collectorId, role: 'CUSTOM', roleCode: 'AUDITOR_CARTERA',
    permissions: ['audit.view', 'portfolio.assigned', 'loans.view']
  };
  const keysOf = (body: any) => Object.entries(events)
    .filter(([, entityId]) => body.items.some((item: any) => item.entityId === entityId))
    .map(([key]) => key).sort();

  await t.test('AUD-08.3 propietario y auditor global: toda la bitácora de la empresa', async () => {
    for (const identity of [owner, globalAuditor]) {
      const { body } = await read(identity, { limit: '100' });
      assert.deepEqual(keysOf(body), Object.keys(events).sort());
    }
  });

  await t.test('AUD-08.3 audit.view con cartera asignada: solo su cartera y lo administrativo', async () => {
    const { body } = await read(portfolioAuditor, { limit: '100' });
    assert.deepEqual(keysOf(body), [
      'admin', 'clientAssigned', 'clientOwn', 'loanNorth', 'loanOwn', 'paymentOwn'
    ]);
    assert.equal(body.pagination.total, body.items.length, 'filas y conteo con el mismo alcance');
    assert.equal(body.options.entityTypes.includes('guarantor'), false, 'opciones sin tipos solo de eventos ocultos');
    const searched = await read(portfolioAuditor, { search: ids.L_OTHER!.slice(0, 8), limit: '100' });
    assert.equal(searched.body.pagination.total, 0, 'buscar no descubre eventos fuera de cartera');
    const filtered = await read(portfolioAuditor, { entityType: 'payment', limit: '100' });
    assert.deepEqual(keysOf(filtered.body), ['paymentOwn']);
  });

  await t.test('AUD-08.3 sucursal restringida: sin eventos de otra sucursal', async () => {
    const { body } = await read(portfolioAuditor, { limit: '100' }, mainBranch);
    assert.equal(keysOf(body).includes('loanNorth'), false);
    assert.ok(keysOf(body).includes('loanOwn'));
  });

  await t.test('AUD-08.3 sin audit.view: 403; otra empresa: nada ajeno', async () => {
    const app = express();
    app.use((req, _res, next) => {
      Object.assign(req, { auth: { tenantId, userId: collectorId, role: 'CUSTOM', roleCode: 'X', permissions: ['loans.view'] } });
      next();
    });
    app.use('/api', auditRouter);
    app.use(errorHandler);
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      assert.equal((await fetch(`http://127.0.0.1:${address.port}/api/audit-logs`)).status, 403);
    } finally {
      server.close();
      await once(server, 'close');
    }
    const other = await withTenant(otherTenantId, async (client) => (await client.query(
      'SELECT count(*)::int AS n FROM audit_logs WHERE entity_id = ANY($1::uuid[])', [Object.values(events)]
    )).rows[0].n);
    assert.equal(other, 0);
  });

  await t.test('AUD-08.1 retención de 24 meses: la base y la aplicación declaran el mismo plazo', async () => {
    const months = await withTenant(tenantId, async (client) =>
      (await client.query('SELECT audit_retention_months_147() AS m')).rows[0].m);
    assert.equal(months, AUDIT_RETENTION_MONTHS);
    assert.equal(AUDIT_RETENTION_MONTHS, 24);
  });

  await t.test('AUD-08.1 purga: vencido fuera, vigente y contable protegido dentro, y se consulta', async () => {
    const aged: Record<string, string> = {};
    await withTenant(tenantId, async (client) => {
      for (const [key, action, type, age] of [
        ['expired', 'LOGIN_SUCCESS', 'user', '25 months'],
        ['retained', 'ROLE_UPDATED', 'role', '23 months'],
        ['accounting', 'ACCOUNTING_ENTRY_POSTED', 'accounting-entry', '30 months']
      ] as const) {
        const entityId = randomUUID();
        aged[key] = entityId;
        await client.query(
          `INSERT INTO audit_logs (tenant_id, user_id, action, entity_type, entity_id, metadata, created_at)
           VALUES ($1,$2,$3,$4,$5,'{}'::jsonb, CURRENT_TIMESTAMP - $6::interval)`,
          [tenantId, ownerId, action, type, entityId, age]
        );
      }
    });
    await purgeExpiredAuditLogs();
    const remaining = await withTenant(tenantId, async (client) => (await client.query(
      'SELECT entity_id::text AS id FROM audit_logs WHERE entity_id = ANY($1::uuid[])', [Object.values(aged)]
    )).rows.map((row: { id: string }) => row.id));
    assert.equal(remaining.includes(aged.expired!), false, 'más de 24 meses: purgado');
    assert.ok(remaining.includes(aged.retained!), 'menos de 24 meses: conservado');
    assert.ok(remaining.includes(aged.accounting!), 'auditoría contable: 10 años');
    const { body } = await read(owner, { limit: '100' });
    assert.ok(body.items.some((item: any) => item.entityId === aged.retained), 'la consulta alcanza el período conservado');
    assert.equal(body.retentionMonths, 24);
  });

  await t.test('AUD-08.2 funciones acotadas: otra empresa y borrado sin lápida rechazados', async () => {
    await assert.rejects(withTenant(tenantId, (client) =>
      client.query('SELECT audit_purge_expired_147($1)', [otherTenantId])), /AUDIT_RETENTION_TENANT_MISMATCH/);
    await assert.rejects(withTenant(tenantId, (client) =>
      client.query('SELECT audit_erase_client_147($1)', [ids.C_OTHER])), /AUDIT_ERASURE_REQUIRES_TOMBSTONE/);
    const kept = await withTenant(tenantId, async (client) => (await client.query(
      `SELECT count(*)::int AS n FROM audit_logs WHERE entity_type='client' AND entity_id=$1`, [ids.C_OTHER]
    )).rows[0].n);
    assert.equal(kept, 1, 'sin lápida no se borra nada');
  });
});

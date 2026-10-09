import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { purgeTenant } from './helpers/purge-tenant.js';

/*
 * REP-09 — moneda del reporte de clientes.
 *
 * La moneda de una fila es la de los préstamos del cliente (una fila por
 * cliente y moneda) y da sentido a su saldo y vencido. Un cliente sin
 * préstamos no tiene moneda ni importes que mostrar: no se le inventa DOP.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: REP-09 — clientes sin préstamos sin moneda inventada', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const reports = await import('../src/modules/reports/reports.repository.js');
  const { createDetailedReportXlsx, exportColumns } = await import('../src/modules/reports/report-export.service.js');
  const { REPORT_BY_CODE } = await import('../src/modules/reports/report-catalog.js');

  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const ownerId = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  const clients: Record<string, string> = {};
  let northBranch = '';

  const setup = await pool.connect();
  try {
    await setup.query(
      `INSERT INTO users (id, name, username, email, password_hash)
       VALUES ($1,'Propietario',$2,$3,'integration-test')`,
      [ownerId, `owner-${suffix}`, `owner-${suffix}@example.test`]
    );
    async function seedTenant(tenant: string, slug: string) {
      await setup.query(
        `INSERT INTO organizations (id, name, slug, currency, timezone)
         VALUES ($1,'Clientes REP-09',$2,'DOP','America/Santo_Domingo')`,
        [tenant, `rep09-${slug}-${suffix}`]
      );
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenant]);
      const roleId = randomUUID();
      await setup.query(
        `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
         VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
        [roleId, tenant]
      );
      await setup.query(
        `INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1,$2,'OWNER',$3)`,
        [tenant, ownerId, roleId]
      );
      const policyId = randomUUID();
      await setup.query(
        `INSERT INTO tenant_policy_versions (id, tenant_id, version, config, config_hash, change_reason, created_by)
         VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba',$3)`,
        [policyId, tenant, ownerId]
      );
      await setup.query('UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1', [tenant, policyId]);
      const main = (await setup.query(
        'SELECT id FROM branches WHERE tenant_id=$1 AND is_main=true', [tenant]
      )).rows[0].id as string;
      return { policyId, main };
    }

    async function client(tenant: string, ctx: { policyId: string }, key: string, branch: string) {
      const id = randomUUID();
      clients[key] = id;
      await setup.query(
        `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, status,
           approval_status, reviewed_by, reviewed_at, policy_version_id, policy_snapshot,
           origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,$3,'Prueba','8095550109',$4,'ACTIVE','APPROVED',$4,CURRENT_TIMESTAMP,$5,'{}'::jsonb,$6,$6)`,
        [id, tenant, `R09${key}${suffix}`, ownerId, ctx.policyId, branch]
      );
      return id;
    }

    /** Préstamo de 1000 con una cuota de 1150 vencida el 2026-09-10. */
    async function loan(tenant: string, ctx: { policyId: string }, clientKey: string, currency: string,
      status: string, branch: string) {
      const id = randomUUID();
      await setup.query(
        `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal,
           annual_interest_rate, installment_count, frequency, planned_first_payment_date,
           total_interest, total_payable, status, created_by, policy_version_id,
           policy_snapshot, origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,$3,$4,$5,1000,12,1,'MONTHLY',DATE '2026-09-10',150,1150,$6,$7,$8,'{}'::jsonb,$9,$9)`,
        [id, tenant, clients[clientKey], `R09-${id.slice(0, 8)}`, currency, status, ownerId, ctx.policyId, branch]
      );
      await setup.query(
        `INSERT INTO installments (tenant_id, loan_id, installment_number, due_date,
           principal_amount, interest_amount, total_amount, paid_amount, balance_after, status)
         VALUES ($1,$2,1,DATE '2026-09-10',1000,150,1150,$3::numeric,0,$4)`,
        [tenant, id, status === 'PAID' ? 1150 : 0, status === 'PAID' ? 'PAID' : 'PENDING']
      );
    }

    const a = await seedTenant(tenantId, 'a');
    northBranch = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, status, is_main, timezone, created_by, currency)
       VALUES ($1,'NORTE','Norte','ACTIVE',false,'America/Santo_Domingo',$2,'DOP') RETURNING id`,
      [tenantId, ownerId]
    )).rows[0].id;
    await client(tenantId, a, 'NONE', a.main);           // sin préstamos
    await client(tenantId, a, 'DOP', a.main);
    await client(tenantId, a, 'USD', a.main);
    await client(tenantId, a, 'MIXED', a.main);
    await client(tenantId, a, 'HISTORY', a.main);        // solo un préstamo PAID
    await client(tenantId, a, 'PENDING', a.main);        // solo un préstamo sin desembolsar
    await client(tenantId, a, 'NORTH', northBranch);     // sin préstamos, otra sucursal
    await loan(tenantId, a, 'DOP', 'DOP', 'DISBURSED', a.main);
    await loan(tenantId, a, 'USD', 'USD', 'ACTIVE', a.main);
    await loan(tenantId, a, 'MIXED', 'DOP', 'DISBURSED', a.main);
    await loan(tenantId, a, 'MIXED', 'USD', 'DISBURSED', a.main);
    await loan(tenantId, a, 'HISTORY', 'DOP', 'PAID', a.main);
    await loan(tenantId, a, 'PENDING', 'USD', 'READY_FOR_DISBURSEMENT', a.main);
    // Otra empresa: un solo cliente, sin préstamos.
    const b = await seedTenant(otherTenantId, 'b');
    await client(otherTenantId, b, 'OTHER', b.main);
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      await purgeTenant(cleanup, tenantId);
      await purgeTenant(cleanup, otherTenantId);
      await cleanup.query('DELETE FROM users WHERE id=$1', [ownerId]);
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  const baseFilters = {
    from: '2026-09-01', to: '2026-10-15', productId: '', status: '', userId: '', clientId: '',
    branchId: '', search: '', operationalDate: '2026-10-15', assignedOnly: false, currentUserId: ownerId
  };
  const run = (overrides: Partial<typeof baseFilters> = {}, code = 'CLIENTS', page = 1, pageSize = 50,
    tenant = tenantId) => withTenant(tenant, (client) => reports.detailedReportData(
    client, tenant, { ...baseFilters, ...overrides }, code as never, page, pageSize
  ));
  type Report = Awaited<ReturnType<typeof run>>;
  const rowsOf = (report: Report, key: string) => report.rows
    .filter((row) => row.clientId === clients[key])
    .map((row) => [row.currency, row.activeLoans, row.balance, row.overdue])
    .sort((x, y) => String(x[0]).localeCompare(String(y[0])));
  const totals = (report: Report) => Object.fromEntries(report.summary
    .filter((item) => item.type === 'money')
    .map((item) => [item.label, `${item.currency} ${item.value}`]));

  await t.test('cliente sin préstamos: sin moneda ni importes inventados', async () => {
    const report = await run();
    assert.deepEqual(rowsOf(report, 'NONE'), [[null, 0, null, null]]);
    assert.deepEqual(rowsOf(report, 'NORTH'), [[null, 0, null, null]]);
  });

  await t.test('una moneda real: la del préstamo; multimoneda: una fila por moneda', async () => {
    const report = await run();
    assert.deepEqual(rowsOf(report, 'DOP'), [['DOP', 1, '1150.00', '1150.00']]);
    assert.deepEqual(rowsOf(report, 'USD'), [['USD', 1, '1150.00', '1150.00']]);
    assert.deepEqual(rowsOf(report, 'MIXED'), [
      ['DOP', 1, '1150.00', '1150.00'],
      ['USD', 1, '1150.00', '1150.00']
    ]);
  });

  await t.test('historia y préstamos sin desembolsar conservan su moneda, sin saldo (REP-08)', async () => {
    const report = await run();
    assert.deepEqual(rowsOf(report, 'HISTORY'), [['DOP', 0, '0.00', '0.00']]);
    assert.deepEqual(rowsOf(report, 'PENDING'), [['USD', 0, '0.00', '0.00']]);
  });

  await t.test('totales por moneda real, sin grupo ficticio, también desde una página', async () => {
    const report = await run();
    assert.equal(report.total, 8, 'la población no cambia: una fila por cliente y moneda');
    assert.deepEqual(totals(report), { 'Total DOP': 'DOP 2300.00', 'Total USD': 'USD 2300.00' });
    const page = await run({}, 'CLIENTS', 1, 2);
    assert.deepEqual(totals(page), totals(report));
    assert.equal(page.total, 8);
  });

  await t.test('solo clientes sin préstamos: ningún total en DOP', async () => {
    const other = await run({}, 'CLIENTS', 1, 50, otherTenantId);
    assert.equal(other.total, 1);
    assert.deepEqual(other.rows.map((row) => row.currency), [null]);
    assert.deepEqual(totals(other), {});
    const north = await run({ branchId: northBranch });
    assert.equal(north.total, 1);
    assert.deepEqual(totals(north), {});
  });

  await t.test('clientes en mora: el cliente sin préstamos no entra', async () => {
    const delinquent = await run({}, 'DELINQUENT_CLIENTS');
    assert.equal(delinquent.rows.some((row) => row.clientId === clients.NONE), false);
    assert.equal(delinquent.rows.every((row) => typeof row.currency === 'string'), true);
  });

  await t.test('Excel: la misma moneda por fila y celdas vacías donde no aplica', async () => {
    const report = await run();
    const definition = REPORT_BY_CODE.get('CLIENTS')!;
    const exported = exportColumns({ definition, rows: report.rows, organization: { currency: 'DOP' } });
    assert.ok(exported.some((column) => column.key === 'currency'), 'columna Moneda con varias monedas');
    const xlsx = await createDetailedReportXlsx({
      definition,
      organization: { name: 'Empresa', currency: 'DOP', timezone: 'America/Santo_Domingo' },
      period: { from: '2026-09-01', to: '2026-10-15', operationalDate: '2026-10-15' },
      filters: {}, summary: report.summary, rows: report.rows
    });
    const sheet = strFromU8(unzipSync(xlsx)['xl/worksheets/sheet1.xml']!);
    const rowXml = sheet.split('<row ').find((row) => row.includes(`R09NONE${suffix}`))!;
    assert.ok(rowXml, 'el cliente sin préstamos se exporta');
    assert.equal(rowXml.includes('>DOP<'), false, 'sin DOP inventado en su fila');
    assert.ok(sheet.includes('Total DOP') && sheet.includes('Total USD'));
  });
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { makeBusinessOfficer } from './helpers/business-officer.js';
import { purgeTenant } from './helpers/purge-tenant.js';

/*
 * REP-07 — cartera por cobrador con varias monedas.
 *
 * El vencido de cada cobrador sale de la autoridad existente (cuotas activas
 * con saldo y vencimiento anterior a la fecha operativa, préstamo vivo) y se
 * informa por la moneda real de cada préstamo: nunca se pierde una moneda ni
 * se suman monedas distintas.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: REP-07 — vencido por cobrador y moneda', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const reports = await import('../src/modules/reports/reports.repository.js');
  const { createDetailedReportXlsx } = await import('../src/modules/reports/report-export.service.js');
  const { REPORT_BY_CODE } = await import('../src/modules/reports/report-catalog.js');

  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const ownerId = randomUUID();
  const collectorA = randomUUID();
  const collectorB = randomUUID();
  const collectorC = randomUUID();
  const otherCollector = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  let mainBranch = '';
  let northBranch = '';

  const setup = await pool.connect();
  try {
    for (const [id, slug] of [[tenantId, 'a'], [otherTenantId, 'b']]) {
      await setup.query(
        `INSERT INTO organizations (id, name, slug, currency, timezone)
         VALUES ($1, 'Cobradores REP-07', $2, 'DOP', 'America/Santo_Domingo')`,
        [id, `rep07-${slug}-${suffix}`]
      );
    }
    await setup.query(
      `INSERT INTO users (id, name, username, email, password_hash)
       VALUES ($1,'Propietario',$2,$3,'integration-test'),
              ($4,'Cobrador A',$5,$6,'integration-test'),
              ($7,'Cobrador B',$8,$9,'integration-test'),
              ($10,'Cobrador ajeno',$11,$12,'integration-test'),
              ($13,'Cobrador C',$14,$15,'integration-test')`,
      [ownerId, `owner-${suffix}`, `owner-${suffix}@example.test`,
        collectorA, `col-a-${suffix}`, `col-a-${suffix}@example.test`,
        collectorB, `col-b-${suffix}`, `col-b-${suffix}@example.test`,
        otherCollector, `col-x-${suffix}`, `col-x-${suffix}@example.test`,
        collectorC, `col-c-${suffix}`, `col-c-${suffix}@example.test`]
    );

    async function seedTenant(tenant: string, collectors: string[]) {
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenant]);
      const ownerRole = randomUUID();
      const collectorRole = randomUUID();
      await setup.query(
        `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
         VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true),
                ($3,$2,'COLLECTOR','Cobrador',ARRAY['loans.view']::text[],true,false)`,
        [ownerRole, tenant, collectorRole]
      );
      await setup.query(
        `INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1,$2,'OWNER',$3)`,
        [tenant, ownerId, ownerRole]
      );
      for (const collector of collectors) {
        await setup.query(
          `INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1,$2,'CUSTOM',$3)`,
          [tenant, collector, collectorRole]
        );
        // Recibir cartera exige la función operativa (070).
        await makeBusinessOfficer(setup, { tenantId: tenant, userId: collector, assignedBy: ownerId });
      }
      const policyId = randomUUID();
      await setup.query(
        `INSERT INTO tenant_policy_versions (id, tenant_id, version, config, config_hash, change_reason, created_by)
         VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba',$3)`,
        [policyId, tenant, ownerId]
      );
      await setup.query('UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1', [tenant, policyId]);
      const clientId = randomUUID();
      await setup.query(
        `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, status,
           approval_status, reviewed_by, reviewed_at, policy_version_id, policy_snapshot)
         VALUES ($1,$2,'Rosa','Peña','8095550107',$3,'ACTIVE','APPROVED',$3,CURRENT_TIMESTAMP,$4,'{}'::jsonb)`,
        [clientId, tenant, ownerId, policyId]
      );
      const main = (await setup.query(
        'SELECT id FROM branches WHERE tenant_id=$1 AND is_main=true', [tenant]
      )).rows[0].id as string;
      return { policyId, clientId, main };
    }

    const a = await seedTenant(tenantId, [collectorA, collectorB, collectorC]);
    mainBranch = a.main;
    northBranch = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, status, is_main, timezone, created_by, currency)
       VALUES ($1,'NORTE','Norte','ACTIVE',false,'America/Santo_Domingo',$2,'DOP') RETURNING id`,
      [tenantId, ownerId]
    )).rows[0].id;
    await setup.query(
      `INSERT INTO user_branch_assignments (tenant_id,user_id,branch_id,is_primary,assigned_by)
       VALUES ($1,$2,$3,false,$4)`,
      [tenantId, collectorA, northBranch, ownerId]
    );
    await setup.query(
      `INSERT INTO user_branch_assignments (tenant_id,user_id,branch_id,is_primary,assigned_by)
       VALUES ($1,$2,$3,false,$4)`,
      [tenantId, collectorC, northBranch, ownerId]
    );

    /** Préstamo con una cuota vencida (overdue) y otra futura (pending). */
    async function loan(tenant: string, ctx: { policyId: string; clientId: string }, options: {
      currency: string; status: string; assignedTo: string | null; branch: string;
      overdue: number; pending?: number;
    }) {
      const id = randomUUID();
      const total = options.overdue + (options.pending ?? 0);
      await setup.query(
        `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal,
           annual_interest_rate, installment_count, frequency, planned_first_payment_date,
           total_interest, total_payable, status, created_by, policy_version_id,
           policy_snapshot, origin_branch_id, servicing_branch_id, assigned_to)
         VALUES ($1,$2,$3,$4,$5,$6::numeric,12,2,'MONTHLY',DATE '2026-09-10',0,$6::numeric,$7,$8,$9,
                 '{}'::jsonb,$10,$10,$11)`,
        [id, tenant, ctx.clientId, `R07-${id.slice(0, 8)}`, options.currency, total,
          options.status, ownerId, ctx.policyId, options.branch, options.assignedTo]
      );
      let number = 1;
      for (const [due, amount] of [['2026-09-10', options.overdue], ['2026-11-10', options.pending ?? 0]] as const) {
        if (!amount) continue;
        await setup.query(
          `INSERT INTO installments (tenant_id, loan_id, installment_number, due_date,
             principal_amount, interest_amount, total_amount, paid_amount, balance_after, status)
           VALUES ($1,$2,$3,$4::date,$5::numeric,0,$5::numeric,0,0,'PENDING')`,
          [tenant, id, number, due, amount]
        );
        number += 1;
      }
      return id;
    }

    // Cobrador A: DOP en la principal (vivo y DEFAULTED vencidos), USD en la
    // norte; un origen de reestructuración CANCELED con cuota activa vencida
    // y un DEFAULTED sin nada vencido.
    const loanA1 = await loan(tenantId, a, { currency: 'DOP', status: 'DISBURSED', assignedTo: collectorA, branch: mainBranch, overdue: 1000, pending: 500 });
    await loan(tenantId, a, { currency: 'DOP', status: 'DEFAULTED', assignedTo: collectorA, branch: mainBranch, overdue: 200 });
    await loan(tenantId, a, { currency: 'USD', status: 'ACTIVE', assignedTo: collectorA, branch: northBranch, overdue: 50 });
    await loan(tenantId, a, { currency: 'DOP', status: 'CANCELED', assignedTo: collectorA, branch: mainBranch, overdue: 300 });
    await loan(tenantId, a, { currency: 'DOP', status: 'DEFAULTED', assignedTo: collectorA, branch: mainBranch, overdue: 0, pending: 400 });
    // Cobrador B: DOP y una tercera moneda, sin cobros.
    await loan(tenantId, a, { currency: 'DOP', status: 'DISBURSED', assignedTo: collectorB, branch: mainBranch, overdue: 700 });
    await loan(tenantId, a, { currency: 'EUR', status: 'DISBURSED', assignedTo: collectorB, branch: mainBranch, overdue: 30.25 });
    // Cobrador C (REP-07.1): cartera USD sin cobros ni vencido, en la norte.
    await loan(tenantId, a, { currency: 'USD', status: 'DISBURSED', assignedTo: collectorC, branch: northBranch, overdue: 0, pending: 400 });
    // Sin cobrador asignado.
    await loan(tenantId, a, { currency: 'DOP', status: 'DISBURSED', assignedTo: null, branch: mainBranch, overdue: 999 });
    // A cobró en DOP dentro del período.
    const paymentId = randomUUID();
    await setup.query(
      `INSERT INTO payments (id, tenant_id, loan_id, receipt_number, currency, amount, payment_date, method,
         payment_type, received_by, status, operational_date, balance_before, balance_after, recorded_by,
         collection_branch_id, collection_branch_source, payment_channel, cash_link_status, synchronized_at)
       VALUES ($1,$2,$3,$4,'DOP',100,CURRENT_TIMESTAMP,'CASH','INSTALLMENT',$5,'CONFIRMED',DATE '2026-10-05',
         1500,1400,$5,$6,'LOAN_SERVICING_BRANCH','IN_PERSON','LEGACY_UNLINKED',CURRENT_TIMESTAMP)`,
      [paymentId, tenantId, loanA1, `R07-${paymentId.slice(0, 8)}`, collectorA, mainBranch]
    );
    await setup.query(
      `INSERT INTO payment_allocations (tenant_id, payment_id, installment_number_snapshot, amount,
         principal_amount, interest_amount, late_fee_amount, charges_amount, other_amount)
       VALUES ($1,$2,2,100,100,0,0,0,0)`, [tenantId, paymentId]
    );
    // Otra empresa.
    const b = await seedTenant(otherTenantId, [otherCollector]);
    await loan(otherTenantId, b, { currency: 'USD', status: 'DISBURSED', assignedTo: otherCollector, branch: b.main, overdue: 777 });
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      await purgeTenant(cleanup, tenantId);
      await purgeTenant(cleanup, otherTenantId);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])',
        [[ownerId, collectorA, collectorB, collectorC, otherCollector]]);
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  const baseFilters = {
    from: '2026-10-01', to: '2026-10-15', productId: '', status: '', userId: '', clientId: '',
    branchId: '', search: '', operationalDate: '2026-10-15', assignedOnly: false, currentUserId: ownerId
  };
  const run = (overrides: Partial<typeof baseFilters> = {}, page = 1, pageSize = 50, tenant = tenantId) =>
    withTenant(tenant, (client) => reports.detailedReportData(
      client, tenant, { ...baseFilters, ...overrides }, 'PORTFOLIO_BY_COLLECTOR', page, pageSize
    ));
  type Report = Awaited<ReturnType<typeof run>>;
  /** collectorId → moneda → [cobrado, vencido]. */
  const byCollector = (report: Report) => {
    const result: Record<string, Record<string, [string, string]>> = {};
    for (const row of report.rows) {
      const id = String(row.collectorId);
      result[id] ??= {};
      assert.equal(result[id]![String(row.currency)], undefined, 'una fila por cobrador y moneda');
      result[id]![String(row.currency)] = [String(row.collected), String(row.overdue)];
    }
    return result;
  };
  const totals = (report: Report) => Object.fromEntries(report.summary
    .filter((item) => item.type === 'money')
    .map((item) => [item.label, String(item.value)]));

  await t.test('cobrador con DOP y USD: conserva ambas monedas aunque solo cobró en DOP', async () => {
    const rows = byCollector(await run());
    assert.deepEqual(rows[collectorA], {
      DOP: ['100.00', '1200.00'],
      USD: ['0.00', '50.00']
    });
  });

  await t.test('vencido de la autoridad: sin el origen CANCELED, con el DEFAULTED vencido, sin lo no vencido', async () => {
    const report = await run();
    const rowsA = report.rows.filter((row) => row.collectorId === collectorA);
    // DOP 1200 = 1000 del vivo + 200 del DEFAULTED vencido; ni los 300 del
    // origen CANCELED ni las cuotas futuras (500 y el DEFAULTED sin vencido).
    assert.deepEqual(rowsA.map((row) => [row.currency, row.overdue]).sort(), [['DOP', '1200.00'], ['USD', '50.00']]);
    // La cartera se cuenta en la moneda de cada préstamo: no se repite entre filas.
    assert.deepEqual(rowsA.map((row) => [row.currency, row.assignedLoans, row.assignedClients]).sort(),
      [['DOP', 4, 1], ['USD', 1, 1]]);
  });

  await t.test('otro cobrador con DOP y una tercera moneda, sin mezclar con A', async () => {
    const rows = byCollector(await run());
    assert.deepEqual(rows[collectorB], {
      DOP: ['0.00', '700.00'],
      EUR: ['0.00', '30.25']
    });
  });

  /** Filas crudas de un cobrador: [moneda, préstamos, cobros, cobrado, vencido]. */
  const raw = (report: Report, id: string) => report.rows
    .filter((row) => row.collectorId === id)
    .map((row) => [row.currency, row.assignedLoans, row.payments, row.collected, row.overdue]);

  await t.test('REP-07.1 sin actividad: visible, sin moneda ni importes inventados', async () => {
    const report = await run();
    assert.deepEqual(raw(report, ownerId), [[null, 0, 0, null, null]]);
  });

  await t.test('REP-07.1 cartera con importes cero: conserva su moneda real y sus ceros', async () => {
    const report = await run();
    assert.deepEqual(raw(report, collectorC), [['USD', 1, 0, '0.00', '0.00']]);
  });

  await t.test('REP-07.1 solo cobradores sin actividad: ningún total en la moneda de la empresa', async () => {
    const idle = await run({ userId: ownerId });
    assert.equal(idle.total, 1);
    assert.deepEqual(totals(idle), {});
  });

  await t.test('resumen por moneda del resultado completo: cobrado y vencido, nunca sumados', async () => {
    const report = await run();
    assert.deepEqual(totals(report), {
      'Total DOP': '100.00', 'Total vencido DOP': '1900.00',
      'Total EUR': '0.00', 'Total vencido EUR': '30.25',
      'Total USD': '0.00', 'Total vencido USD': '50.00'
    });
    const page = await run({}, 1, 2);
    assert.equal(page.rows.length, 2);
    assert.deepEqual(totals(page), totals(report));
    assert.equal(page.total, report.total);
  });

  await t.test('sucursal principal: sin el USD de la norte, en filas ni en resumen', async () => {
    const report = await run({ branchId: mainBranch });
    assert.deepEqual(byCollector(report)[collectorA], { DOP: ['100.00', '1200.00'] });
    assert.equal(report.rows.some((row) => row.currency === 'USD'), false);
    assert.deepEqual(raw(report, collectorC), [[null, 0, 0, null, null]], 'C no tiene actividad en la principal');
    assert.equal(Object.keys(totals(report)).some((label) => label.endsWith('USD')), false);
  });

  await t.test('una sola moneda: la UX de siempre, «Total» y «Total vencido»', async () => {
    const report = await run({ userId: collectorA, branchId: mainBranch });
    assert.deepEqual(byCollector(report), { [collectorA]: { DOP: ['100.00', '1200.00'] } });
    assert.deepEqual(totals(report), { Total: '100.00', 'Total vencido': '1200.00' });
  });

  await t.test('cartera asignada: el cobrador no obtiene el vencido de otro', async () => {
    const report = await run({ assignedOnly: true, currentUserId: collectorA });
    const rows = byCollector(report);
    assert.deepEqual(rows[collectorA], { DOP: ['100.00', '1200.00'], USD: ['0.00', '50.00'] });
    // B queda fuera de la cartera visible: sin actividad, sin moneda inventada.
    assert.deepEqual(raw(report, collectorB), [[null, 0, 0, null, null]]);
    assert.equal(totals(report)['Total vencido EUR'], undefined);
  });

  await t.test('otra empresa: ni filas, ni montos, ni monedas ajenas', async () => {
    const report = await run();
    assert.equal(report.rows.some((row) => row.collectorId === otherCollector), false);
    assert.equal(report.rows.some((row) => row.overdue === '777.00'), false);
    const other = byCollector(await run({}, 1, 50, otherTenantId));
    assert.deepEqual(other[otherCollector], { USD: ['0.00', '777.00'] });
    assert.equal(other[collectorA], undefined);
  });

  await t.test('Excel: las mismas filas por moneda y el mismo resumen', async () => {
    const report = await run();
    const xlsx = await createDetailedReportXlsx({
      definition: REPORT_BY_CODE.get('PORTFOLIO_BY_COLLECTOR')!,
      organization: { name: 'Empresa', currency: 'DOP', timezone: 'America/Santo_Domingo' },
      period: { from: '2026-10-01', to: '2026-10-15', operationalDate: '2026-10-15' },
      filters: {}, summary: report.summary, rows: report.rows
    });
    const sheet = strFromU8(unzipSync(xlsx)['xl/worksheets/sheet1.xml']!);
    for (const text of ['Total vencido USD', 'Total vencido EUR', 'Moneda', 'EUR', '30.25', '1900']) {
      assert.ok(sheet.includes(text), text);
    }
  });
});

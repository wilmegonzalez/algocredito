import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { purgeTenant } from './helpers/purge-tenant.js';

/*
 * REP-08 — «Saldo» del reporte LOANS.
 *
 * El saldo de un préstamo es el del módulo de préstamos: total pagadero menos
 * lo pagado al calendario, con suelo en cero, solo cuando el dinero salió
 * (DISBURSED, ACTIVE, PAID, DEFAULTED); en cualquier otro estado es 0. Un
 * préstamo aprobado o listo para desembolsar todavía no debe nada, y el origen
 * CANCELED de una reestructuración ya no debe lo que vive en el resultado.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: REP-08 — saldo del reporte de préstamos según la autoridad de Loans', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const reports = await import('../src/modules/reports/reports.repository.js');
  const { loanBalanceSql } = await import('../src/modules/loans/loan-balance.sql.js');
  const { createDetailedReportXlsx } = await import('../src/modules/reports/report-export.service.js');
  const { REPORT_BY_CODE } = await import('../src/modules/reports/report-catalog.js');

  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const ownerId = randomUUID();
  const clientId = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  const loans: Record<string, string> = {};
  let northBranch = '';

  const setup = await pool.connect();
  try {
    for (const [id, slug] of [[tenantId, 'a'], [otherTenantId, 'b']]) {
      await setup.query(
        `INSERT INTO organizations (id, name, slug, currency, timezone)
         VALUES ($1,'Saldo REP-08',$2,'DOP','America/Santo_Domingo')`,
        [id, `rep08-${slug}-${suffix}`]
      );
    }
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
    await setup.query(
      `INSERT INTO users (id, name, username, email, password_hash)
       VALUES ($1,'Propietario',$2,$3,'integration-test')`,
      [ownerId, `owner-${suffix}`, `owner-${suffix}@example.test`]
    );
    const roleId = randomUUID();
    await setup.query(
      `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
       VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
      [roleId, tenantId]
    );
    await setup.query(
      `INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1,$2,'OWNER',$3)`,
      [tenantId, ownerId, roleId]
    );
    const policyId = randomUUID();
    await setup.query(
      `INSERT INTO tenant_policy_versions (id, tenant_id, version, config, config_hash, change_reason, created_by)
       VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba',$3)`,
      [policyId, tenantId, ownerId]
    );
    await setup.query('UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1', [tenantId, policyId]);
    await setup.query(
      `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, status,
         approval_status, reviewed_by, reviewed_at, policy_version_id, policy_snapshot)
       VALUES ($1,$2,'Elena','Mota','8095550108',$3,'ACTIVE','APPROVED',$3,CURRENT_TIMESTAMP,$4,'{}'::jsonb)`,
      [clientId, tenantId, ownerId, policyId]
    );
    const mainBranch = (await setup.query(
      'SELECT id FROM branches WHERE tenant_id=$1 AND is_main=true', [tenantId]
    )).rows[0].id as string;
    northBranch = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, status, is_main, timezone, created_by, currency)
       VALUES ($1,'NORTE','Norte','ACTIVE',false,'America/Santo_Domingo',$2,'DOP') RETURNING id`,
      [tenantId, ownerId]
    )).rows[0].id;

    /** Principal 1000 con una cuota de 1150 vencida el 2026-09-10. */
    async function loan(key: string, status: string, options: {
      currency?: string; paid?: number; branch?: string; installmentPaid?: number;
    } = {}) {
      const id = randomUUID();
      loans[key] = id;
      await setup.query(
        `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal,
           annual_interest_rate, installment_count, frequency, planned_first_payment_date,
           total_interest, total_payable, status, created_by, policy_version_id,
           policy_snapshot, origin_branch_id, servicing_branch_id, created_at)
         VALUES ($1,$2,$3,$4,$5,1000,12,1,'MONTHLY',DATE '2026-09-10',150,1150,$6,$7,$8,
                 '{}'::jsonb,$9,$9,TIMESTAMPTZ '2026-09-05 12:00:00-04')`,
        [id, tenantId, clientId, `R08-${key}-${suffix}`, options.currency ?? 'DOP', status, ownerId,
          policyId, options.branch ?? mainBranch]
      );
      await setup.query(
        `INSERT INTO installments (tenant_id, loan_id, installment_number, due_date,
           principal_amount, interest_amount, total_amount, paid_amount, balance_after, status)
         VALUES ($1,$2,1,DATE '2026-09-10',1000,150,1150,$3::numeric,0,$4)`,
        [tenantId, id, options.installmentPaid ?? 0, (options.installmentPaid ?? 0) >= 1150 ? 'PAID' : 'PENDING']
      );
      if (options.paid) {
        const paymentId = randomUUID();
        await setup.query(
          `INSERT INTO payments (id, tenant_id, loan_id, receipt_number, currency, amount, payment_date, method,
             payment_type, received_by, status, operational_date, balance_before, balance_after, recorded_by,
             collection_branch_id, collection_branch_source, payment_channel, cash_link_status, synchronized_at)
           VALUES ($1,$2,$3,$4,$5,$6::numeric,CURRENT_TIMESTAMP,'CASH','INSTALLMENT',$7,'CONFIRMED',DATE '2026-09-20',
             1150,1150-$6::numeric,$7,$8,'LOAN_SERVICING_BRANCH','IN_PERSON','LEGACY_UNLINKED',CURRENT_TIMESTAMP)`,
          [paymentId, tenantId, id, `R08-${paymentId.slice(0, 8)}`, options.currency ?? 'DOP', options.paid,
            ownerId, options.branch ?? mainBranch]
        );
        await setup.query(
          `INSERT INTO payment_allocations (tenant_id, payment_id, installment_number_snapshot, amount,
             principal_amount, interest_amount, late_fee_amount, charges_amount, other_amount)
           VALUES ($1,$2,1,$3::numeric,$3::numeric,0,0,0,0)`, [tenantId, paymentId, options.paid]
        );
      }
      return id;
    }

    await loan('DRAFT', 'DRAFT');
    await loan('PENDING', 'PENDING_APPROVAL');
    await loan('DOCS', 'APPROVED_PENDING_DOCUMENTS');
    await loan('READY', 'READY_FOR_DISBURSEMENT');
    await loan('REJECTED', 'REJECTED');
    await loan('DISBURSED', 'DISBURSED');
    await loan('PARTIAL', 'ACTIVE', { paid: 300, installmentPaid: 300 });
    await loan('PAID', 'PAID', { paid: 1150, installmentPaid: 1150 });
    await loan('DEFAULTED', 'DEFAULTED', { paid: 100, installmentPaid: 100 });
    // Origen de una reestructuración: CANCELED con su cuota activa sin pagar.
    await loan('SOURCE', 'CANCELED', { paid: 200, installmentPaid: 200 });
    await loan('USD', 'DISBURSED', { currency: 'USD', paid: 50, installmentPaid: 50 });
    await loan('NORTH', 'READY_FOR_DISBURSEMENT', { branch: northBranch });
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
    from: '2026-09-01', to: '2026-09-30', productId: '', status: '', userId: '', clientId: '',
    branchId: '', search: '', operationalDate: '2026-10-15', assignedOnly: false, currentUserId: ownerId
  };
  const run = (overrides: Partial<typeof baseFilters> = {}, page = 1, pageSize = 50, tenant = tenantId) =>
    withTenant(tenant, (client) => reports.detailedReportData(
      client, tenant, { ...baseFilters, ...overrides }, 'LOANS', page, pageSize
    ));
  type Report = Awaited<ReturnType<typeof run>>;
  const byKey = (report: Report) => Object.fromEntries(Object.entries(loans)
    .map(([key, id]) => [key, report.rows.find((row) => row.loanId === id)])
    .filter(([, row]) => row));
  const totals = (report: Report) => Object.fromEntries(report.summary
    .filter((item) => item.type === 'money')
    .map((item) => [item.label, String(item.value)]));

  await t.test('antes del desembolso no hay saldo: 0, no el total pagadero', async () => {
    const rows = byKey(await run());
    for (const key of ['DRAFT', 'PENDING', 'DOCS', 'READY', 'REJECTED']) {
      assert.equal(rows[key]!.balance, '0.00', `${key}: sin dinero fuera no hay saldo`);
      assert.equal(rows[key]!.principal, '1000.00', `${key}: el monto del préstamo se conserva`);
      assert.equal(rows[key]!.totalPayable, '1150.00', `${key}: el total pactado se conserva`);
    }
  });

  await t.test('desembolsado, pagado en parte, PAID y DEFAULTED: la autoridad de Loans sin cambios', async () => {
    const report = await run();
    const rows = byKey(report);
    assert.equal(rows.DISBURSED!.balance, '1150.00');
    assert.equal(rows.PARTIAL!.balance, '850.00');
    assert.equal(rows.PAID!.balance, '0.00');
    assert.equal(rows.DEFAULTED!.balance, '1050.00', 'DEFAULTED consume el saldo real, sin regla propia');
    // La misma cifra que `loanBalanceSql` del módulo de préstamos.
    const authority = await withTenant(tenantId, async (client) => (await client.query(
      `SELECT loan.id, ROUND(${loanBalanceSql('loan')},2)::text AS balance
       FROM loans loan WHERE loan.tenant_id=$1 AND loan.status IN ('DISBURSED','ACTIVE','PAID','DEFAULTED')`,
      [tenantId]
    )).rows as Array<{ id: string; balance: string }>);
    for (const { id, balance } of authority) {
      assert.equal(report.rows.find((row) => row.loanId === id)!.balance, balance);
    }
  });

  await t.test('origen CANCELED de reestructuración: sin saldo ni vencido duplicados (REP-02)', async () => {
    const rows = byKey(await run());
    assert.equal(rows.SOURCE!.status, 'CANCELED', 'la fila histórica sigue en el listado');
    assert.equal(rows.SOURCE!.balance, '0.00');
    assert.equal(rows.SOURCE!.overdue, '0.00');
    assert.equal(rows.DISBURSED!.overdue, '1150.00', 'el vencido de un préstamo vivo no cambia');
  });

  await t.test('resumen por moneda: solo saldo de préstamos con dinero fuera', async () => {
    const report = await run();
    assert.equal(report.total, 12, 'la población del reporte no cambia');
    // DOP: 1150 + 850 + 0 + 1050; USD: 1100.
    assert.deepEqual(totals(report), { 'Total DOP': '3050.00', 'Total USD': '1100.00' });
    const page = await run({}, 1, 3);
    assert.deepEqual(totals(page), totals(report));
  });

  await t.test('filtros de estado y sucursal con la misma semántica', async () => {
    const ready = await run({ status: 'READY_FOR_DISBURSEMENT' });
    assert.equal(ready.total, 2);
    assert.deepEqual(totals(ready), { Total: '0.00' });
    const north = await run({ branchId: northBranch });
    assert.equal(north.total, 1);
    assert.equal(north.rows[0]!.balance, '0.00');
    const other = await run({}, 1, 50, otherTenantId);
    assert.equal(other.total, 0);
  });

  await t.test('Excel: el mismo saldo que la pantalla', async () => {
    const report = await run();
    const xlsx = await createDetailedReportXlsx({
      definition: REPORT_BY_CODE.get('LOANS')!,
      organization: { name: 'Empresa', currency: 'DOP', timezone: 'America/Santo_Domingo' },
      period: { from: '2026-09-01', to: '2026-09-30', operationalDate: '2026-10-15' },
      filters: {}, summary: report.summary, rows: report.rows
    });
    const sheet = strFromU8(unzipSync(xlsx)['xl/worksheets/sheet1.xml']!);
    assert.ok(sheet.includes('3050'), 'total DOP del resumen');
    assert.ok(sheet.includes(`R08-READY-${suffix}`), 'la fila no desembolsada sigue exportándose');
  });
});

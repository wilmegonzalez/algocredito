import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, Response } from 'express';
import { purgeTenant } from './helpers/purge-tenant.js';

/**
 * Integridad de los reportes sobre una cartera real de varias monedas y con
 * una reestructuración aplicada (auditoría de reporting 1.3.16).
 *
 * El reporte consume las autoridades existentes; aquí se comprueba que no
 * mezcle monedas en un total y que no vuelva a contar como vencida o por
 * cobrar la deuda de un préstamo de origen que una reestructuración canceló:
 * sus cuotas siguen activas en la base y la deuda vive en el préstamo
 * resultante (comentario de `work-inbox.repository` y de `portfolio-aging`).
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const OPERATIONAL_DATE = '2026-09-15';

test('PostgreSQL: reportes sin mezclar monedas ni contar deuda sustituida', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const reports = await import('../src/modules/reports/reports.repository.js');
  const { getDashboard } = await import('../src/modules/dashboard/dashboard.service.js');

  const tenantId = randomUUID();
  const ownerId = randomUUID();
  const clientId = randomUUID();
  const loans = {
    liveDop: randomUUID(), liveUsd: randomUUID(), canceledSource: randomUUID(),
    successor: randomUUID(), pending: randomUUID(), reversed: randomUUID()
  };
  const suffix = randomUUID().slice(0, 8);

  const setup = await pool.connect();
  try {
    await setup.query(
      `INSERT INTO organizations (id, name, slug, currency, timezone)
       VALUES ($1, 'Reportes multimoneda', $2, 'DOP', 'America/Santo_Domingo')`,
      [tenantId, `reporting-${suffix}`]
    );
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
    await setup.query(
      `INSERT INTO users (id, name, username, email, password_hash)
       VALUES ($1, 'Propietario', $2, $3, 'integration-test')`,
      [ownerId, `owner-${suffix}`, `owner-${suffix}@example.test`]
    );
    const roleId = randomUUID();
    await setup.query(
      `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
       VALUES ($1, $2, 'OWNER', 'Propietario', ARRAY['*']::text[], true, true)`,
      [roleId, tenantId]
    );
    await setup.query(
      `INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1, $2, 'OWNER', $3)`,
      [tenantId, ownerId, roleId]
    );
    const policyId = randomUUID();
    await setup.query(
      `INSERT INTO tenant_policy_versions (id, tenant_id, version, config, config_hash, change_reason, created_by)
       VALUES ($1, $2, 1, '{}'::jsonb, repeat('a', 64), 'Prueba', $3)`,
      [policyId, tenantId, ownerId]
    );
    await setup.query('UPDATE organizations SET current_policy_version_id = $2 WHERE id = $1', [tenantId, policyId]);
    await setup.query(
      `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, status,
         approval_status, reviewed_by, reviewed_at, policy_version_id, policy_snapshot)
       VALUES ($1, $2, 'Marta', 'Ruiz', '8095550111', $3, 'ACTIVE', 'APPROVED', $3,
               CURRENT_TIMESTAMP, $4, '{}'::jsonb)`,
      [clientId, tenantId, ownerId, policyId]
    );

    async function loan(id: string, currency: string, status: string, principal: number,
      installments: Array<[string, number]>) {
      const totalPayable = installments.reduce((sum, [, amount]) => sum + amount, 0);
      await setup.query(
        `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal,
           annual_interest_rate, installment_count, frequency, planned_first_payment_date,
           total_interest, total_payable, status, created_by, policy_version_id,
           policy_snapshot, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 12, $7, 'MONTHLY', DATE '2026-09-01',
                 $8, $9, $10, $11, $12, '{}'::jsonb, TIMESTAMPTZ '2026-09-05 12:00:00-04')`,
        [id, tenantId, clientId, `RP-${id.slice(0, 8)}`, currency, principal,
          Math.max(installments.length, 1), totalPayable - principal, totalPayable,
          status, ownerId, policyId]
      );
      let number = 1;
      for (const [dueDate, amount] of installments) {
        await setup.query(
          `INSERT INTO installments (tenant_id, loan_id, installment_number, due_date,
             principal_amount, interest_amount, total_amount, paid_amount, balance_after, status)
           VALUES ($1, $2, $3, $4::date, $5::numeric, $6::numeric, $5::numeric + $6::numeric, 0, 0, 'PENDING')`,
          [tenantId, id, number, dueDate, principal / installments.length,
            amount - principal / installments.length]
        );
        number += 1;
      }
    }

    async function disbursement(loanId: string, currency: string, amount: number,
      date: string, options: { internal?: boolean; reversed?: boolean } = {}) {
      await setup.query(
        `INSERT INTO loan_disbursements (tenant_id, loan_id, idempotency_key, request_hash,
           operational_date, disbursed_by, method, origin, amount, currency, status,
           reversed_at, reversed_by, reversal_reason)
         VALUES ($1, $2, $3, repeat('b', 64), $4::date, $5, $6, $7, $8, $9, $10,
                 $11::timestamptz, $12::uuid, $13)`,
        [tenantId, loanId, randomUUID(), date, ownerId,
          options.internal ? 'INTERNAL' : 'TRANSFER',
          options.internal ? 'WORKOUT_RESTRUCTURE_INTERNAL' : 'REAL_DISBURSEMENT',
          amount, currency, options.reversed ? 'REVERSED' : 'CONFIRMED',
          options.reversed ? '2026-09-11T12:00:00Z' : null,
          options.reversed ? ownerId : null,
          options.reversed ? 'Error de captura' : null]
      );
    }

    // Vivos: uno en DOP y otro en USD, cada uno con una cuota vencida.
    await loan(loans.liveDop, 'DOP', 'DISBURSED', 1000, [['2026-09-01', 550], ['2026-10-01', 550]]);
    await loan(loans.liveUsd, 'USD', 'DISBURSED', 500, [['2026-09-01', 275], ['2026-10-01', 275]]);
    // Reestructuración: el origen queda CANCELED con sus cuotas activas;
    // la deuda vive en el resultante, que todavía no vence.
    await loan(loans.canceledSource, 'DOP', 'CANCELED', 800, [['2026-09-01', 440], ['2026-10-01', 440]]);
    await loan(loans.successor, 'DOP', 'DISBURSED', 800, [['2026-10-15', 440], ['2026-11-15', 440]]);
    await loan(loans.pending, 'DOP', 'PENDING_APPROVAL', 300, []);
    await loan(loans.reversed, 'DOP', 'APPROVED_PENDING_DOCUMENTS', 200, []);
    await disbursement(loans.liveDop, 'DOP', 1000, '2026-09-10');
    await disbursement(loans.liveUsd, 'USD', 500, '2026-09-10');
    await disbursement(loans.canceledSource, 'DOP', 800, '2026-08-01');
    await disbursement(loans.successor, 'DOP', 800, '2026-09-10', { internal: true });
    await disbursement(loans.reversed, 'DOP', 200, '2026-09-10', { reversed: true });
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      await purgeTenant(cleanup, tenantId);
      await cleanup.query('DELETE FROM users WHERE id = $1', [ownerId]);
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  const filters = {
    from: '2026-09-01', to: '2026-09-30', productId: '', status: '', userId: '',
    clientId: '', branchId: '', search: '', operationalDate: OPERATIONAL_DATE,
    assignedOnly: false, currentUserId: ownerId
  };
  const detailed = (code: Parameters<typeof reports.detailedReportData>[3], page = 1, pageSize = 25) =>
    withTenant(tenantId, (client) => reports.detailedReportData(client, tenantId, filters, code, page, pageSize));
  const moneyTotals = (summary: Array<{ type: string; value: string | number; currency?: string; label: string }>) =>
    Object.fromEntries(summary.filter((item) => item.type === 'money' && /^Total/.test(item.label))
      .map((item) => [item.currency, String(item.value)]));

  await t.test('R-01: el total se informa por moneda; nunca 100 DOP + 100 USD = 200', async () => {
    // DIS-03 (opción C): desembolsos se resumen por concepto y moneda.
    const disbursements = await detailed('DISBURSEMENTS');
    const net = Object.fromEntries(disbursements.summary
      .filter((item) => item.metric === 'EXTERNAL_NET')
      .map((item) => [item.currency, String(item.value)]));
    assert.deepEqual(Object.keys(net).sort(), ['DOP', 'USD'], JSON.stringify(disbursements.summary));
    assert.equal(net.USD, '500.00');

    const payments = await detailed('LOANS');
    const loanTotals = moneyTotals(payments.summary);
    assert.deepEqual(Object.keys(loanTotals).sort(), ['DOP', 'USD'], JSON.stringify(payments.summary));
    assert.equal(loanTotals.USD, '550.00');

    const aging = await detailed('AGING_BALANCE');
    assert.deepEqual(Object.keys(moneyTotals(aging.summary)).sort(), ['DOP', 'USD'],
      JSON.stringify(aging.summary));
  });

  await t.test('R-01: los totales por moneda cubren todo el resultado, no solo la página', async () => {
    const firstPage = await detailed('LOANS', 1, 1);
    assert.equal(firstPage.rows.length, 1);
    assert.equal(firstPage.total, 6);
    assert.deepEqual(Object.keys(moneyTotals(firstPage.summary)).sort(), ['DOP', 'USD'],
      JSON.stringify(firstPage.summary));
  });

  await t.test('R-05: una página fuera de rango conserva el conteo del resultado', async () => {
    const beyond = await detailed('LOANS', 5, 25);
    assert.deepEqual(beyond.rows, []);
    assert.equal(beyond.total, 6);
  });

  await t.test('R-02: el préstamo cancelado por reestructuración no aparece vencido', async () => {
    const overdue = await detailed('OVERDUE_LOANS');
    const ids = overdue.rows.map((row) => row.loanId).sort();
    assert.deepEqual(ids, [loans.liveDop, loans.liveUsd].sort(), JSON.stringify(overdue.rows));

    const aging = await detailed('AGING_BALANCE');
    const dopOverdue = aging.rows.filter((row) => row.currency === 'DOP')
      .reduce((sum, row) => sum + Number(row.amount), 0);
    // El aging reparte todo el saldo pendiente por tramo (incluido «Al día»):
    // vivo DOP 1100 + resultante 880; el origen sustituido (880) no cuenta.
    assert.equal(dopOverdue, 1100 + 880,
      'solo la deuda viva: el origen sustituido no se cuenta otra vez');

    const projection = await detailed('COLLECTION_PROJECTION');
    assert.equal(projection.rows.some((row) => row.loanId === loans.canceledSource), false,
      'no se proyecta cobrar cuotas de un préstamo sustituido');

    const delinquent = await detailed('DELINQUENT_CLIENTS');
    const dopClient = delinquent.rows.find((row) => row.currency === 'DOP');
    assert.equal(dopClient?.overdue, '550.00', JSON.stringify(delinquent.rows));
  });

  await t.test('R-02/R-03: resumen de operaciones con vencido vivo y por moneda', async () => {
    const summary = await detailed('OPERATIONAL_SUMMARY');
    const overdueRows = summary.rows.filter((row) => row.metric === 'Cartera vencida');
    assert.deepEqual(
      overdueRows.map((row) => [row.currency, row.amount]).sort(),
      [['DOP', '550.00'], ['USD', '275.00']],
      JSON.stringify(summary.rows)
    );
  });

  await t.test('R-02: el resumen general no duplica vencido ni capital pendiente', async () => {
    const overview = await withTenant(tenantId, (client) => reports.reportData(client, tenantId, {
      from: '2026-09-01', to: '2026-09-30', productId: '', status: '', userId: '',
      clientId: '', operationalDate: OPERATIONAL_DATE, assignedOnly: false, currentUserId: ownerId
    }));
    const dop = overview.portfolio.find((row: { currency: string }) => row.currency === 'DOP');
    assert.equal(dop.overduePortfolio, '550.00', JSON.stringify(dop));
    assert.equal(dop.principalPending, '1800.00', 'origen sustituido fuera: vivo DOP 1000 + resultante 800');
  });

  await t.test('R-02: el panel no cuenta como vencida ni por vencer la deuda sustituida', async () => {
    let body: any;
    let failure: unknown;
    await getDashboard({
      query: {},
      auth: {
        userId: ownerId, tenantId, role: 'OWNER', roleCode: 'OWNER', permissions: ['*'],
        membershipId: randomUUID(), sessionId: randomUUID()
      }
    } as unknown as Request, {
      json(value: unknown) { body = value; return this; },
      status() { return this; }
    } as unknown as Response, (error?: unknown) => { failure = error; });
    if (failure) throw failure;
    const dop = body.metrics.overdueByCurrency.find((row: { currency: string }) => row.currency === 'DOP');
    // El panel usa la fecha operativa real del tenant, no el corte fijo de
    // los reportes anteriores. También vence la deuda viva del sustituto:
    // desde el 16/oct suma 440 y desde el 16/nov, otros 440. El origen
    // cancelado nunca entra. La expectativa sigue los importes del fixture,
    // con igualdad exacta: no se relaja el límite ni se copia el cálculo SQL.
    const today = body.operationalDate as string;
    assert.match(today, /^\d{4}-\d{2}-\d{2}$/);
    const liveDopInstallments: Array<[string, number]> = [
      ['2026-09-01', 550], ['2026-10-01', 550],
      ['2026-10-15', 440], ['2026-11-15', 440]
    ];
    const expectedDop = liveDopInstallments
      .filter(([dueOn]) => dueOn < today)
      .reduce((total, [, amount]) => total + amount, 0);
    assert.equal(dop?.amount ?? 0, expectedDop, JSON.stringify(body.metrics.overdueByCurrency));
    assert.equal(body.dueToday.some((row: { loanId: string }) => row.loanId === loans.canceledSource), false);
  });
});

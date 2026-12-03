import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { strFromU8, unzipSync } from 'fflate';
import { purgeTenant } from './helpers/purge-tenant.js';

/**
 * DIS-03 — reporte de desembolsos, opción C.
 *
 * Las filas son hechos históricos de `loan_disbursements` y se conservan
 * todas. El resumen, por moneda, distingue lo que es dinero externo de lo que
 * es interno de una reestructuración (`origin`, columna estructural de 121) y
 * separa los reversos (`status = 'REVERSED'`, que el servicio de reverso fija
 * junto con su fila de `financial_reversals`):
 *
 *   bruto externo − reversos externos = neto externo; interno aparte.
 *
 * El neto externo nunca incluye desembolsos internos de reestructuración.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: DIS-03 — desembolsos por moneda, externos, reversados e internos', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const reports = await import('../src/modules/reports/reports.repository.js');
  const { createDetailedReportPdf, createDetailedReportXlsx } = await import('../src/modules/reports/report-export.service.js');
  const { REPORT_BY_CODE } = await import('../src/modules/reports/report-catalog.js');
  const { reportsRouter } = await import('../src/modules/reports/reports.routes.js');
  const { errorHandler } = await import('../src/core/http/error.middleware.js');

  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const ownerId = randomUUID();
  const clientId = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  let mainBranch = '';
  let northBranch = '';
  const ids: Record<string, string> = {};

  const setup = await pool.connect();
  try {
    for (const [id, slug] of [[tenantId, 'a'], [otherTenantId, 'b']]) {
      await setup.query(
        `INSERT INTO organizations (id, name, slug, currency, timezone)
         VALUES ($1, 'Desembolsos DIS-03', $2, 'DOP', 'America/Santo_Domingo')`,
        [id, `dis03-${slug}-${suffix}`]
      );
    }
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
    mainBranch = (await setup.query(
      'SELECT id FROM branches WHERE tenant_id = $1 AND is_main = true', [tenantId]
    )).rows[0].id;
    northBranch = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, status, is_main, timezone, created_by, currency)
       VALUES ($1, 'NORTE', 'Norte', 'ACTIVE', false, 'America/Santo_Domingo', $2, 'DOP') RETURNING id`,
      [tenantId, ownerId]
    )).rows[0].id;
    await setup.query(
      `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, status,
         approval_status, reviewed_by, reviewed_at, policy_version_id, policy_snapshot)
       VALUES ($1, $2, 'Lucía', 'Báez', '8095550123', $3, 'ACTIVE', 'APPROVED', $3,
               CURRENT_TIMESTAMP, $4, '{}'::jsonb)`,
      [clientId, tenantId, ownerId, policyId]
    );

    async function loan(key: string, currency: string, principal: number, status: string, branch = mainBranch) {
      const id = randomUUID();
      ids[key] = id;
      await setup.query(
        `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal,
           annual_interest_rate, installment_count, frequency, planned_first_payment_date,
           total_interest, total_payable, status, created_by, policy_version_id,
           policy_snapshot, origin_branch_id, servicing_branch_id)
         VALUES ($1, $2, $3, $4, $5, $6, 12, 2, 'MONTHLY', DATE '2026-10-01',
                 0, $6, $7, $8, $9, '{}'::jsonb, $10, $10)`,
        [id, tenantId, clientId, `DS3-${key}-${suffix}`, currency, principal, status, ownerId, policyId, branch]
      );
      return id;
    }

    async function disbursement(loanId: string, currency: string, amount: number,
      options: { reversed?: boolean; internal?: boolean; branch?: string; method?: string } = {}) {
      const id = (await setup.query(
        `INSERT INTO loan_disbursements (tenant_id, loan_id, idempotency_key, request_hash,
           operational_date, disbursed_by, method, origin, amount, currency, branch_id,
           metadata, status, reversed_at, reversed_by, reversal_reason)
         VALUES ($1, $2, $3, repeat('c', 64), DATE '2026-09-10', $4, $5, $6, $7, $8, $9,
                 '{}'::jsonb, $10, $11::timestamptz, $12::uuid, $13)
         RETURNING id`,
        [tenantId, loanId, randomUUID(), ownerId,
          options.internal ? 'INTERNAL' : options.method ?? 'TRANSFER',
          options.internal ? 'WORKOUT_RESTRUCTURE_INTERNAL' : 'REAL_DISBURSEMENT',
          amount, currency, options.branch ?? mainBranch,
          options.reversed ? 'REVERSED' : 'CONFIRMED',
          options.reversed ? '2026-09-12T12:00:00Z' : null,
          options.reversed ? ownerId : null,
          options.reversed ? 'Error de captura del desembolso' : null]
      )).rows[0].id as string;
      if (options.reversed) {
        // Como lo deja el servicio de reverso: el compensatorio enlazado.
        await setup.query(
          `INSERT INTO financial_reversals (tenant_id, operation_type, operation_id,
             compensating_reference, reason, previous_snapshot, resulting_snapshot, reversed_by)
           VALUES ($1, 'DISBURSEMENT', $2, $3, 'Error de captura del desembolso',
                   '{}'::jsonb, '{}'::jsonb, $4)`,
          [tenantId, id, `REV-${id.slice(0, 8)}`, ownerId]
        );
      }
      return id;
    }

    // DOP: A externo vigente; B externo reversado y vuelto a desembolsar (E)
    // con otro capital; W interno de reestructuración.
    await disbursement(await loan('A', 'DOP', 1000, 'DISBURSED'), 'DOP', 1000, { method: 'TRANSFER' });
    const loanB = await loan('B', 'DOP', 450, 'DISBURSED');
    ids.reversedB = await disbursement(loanB, 'DOP', 400, { reversed: true });
    ids.redisbursedE = await disbursement(loanB, 'DOP', 450, { method: 'CHECK' });
    ids.internalW = await disbursement(await loan('W', 'DOP', 600, 'DISBURSED'), 'DOP', 600, { internal: true });
    // USD: C externo vigente; D externo reversado.
    await disbursement(await loan('C', 'USD', 500, 'DISBURSED'), 'USD', 500);
    await disbursement(await loan('D', 'USD', 100, 'APPROVED_PENDING_DOCUMENTS'), 'USD', 100, { reversed: true });
    // Otra sucursal: N externo vigente en DOP.
    await disbursement(await loan('N', 'DOP', 700, 'DISBURSED', northBranch), 'DOP', 700, { branch: northBranch });
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      await purgeTenant(cleanup, tenantId);
      await purgeTenant(cleanup, otherTenantId);
      await cleanup.query('DELETE FROM users WHERE id = $1', [ownerId]);
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  const baseFilters = {
    from: '2026-09-01', to: '2026-09-30', productId: '', status: '', userId: '',
    clientId: '', branchId: '', search: '', operationalDate: '2026-09-15',
    assignedOnly: false, currentUserId: ownerId
  };
  const run = (overrides: Partial<typeof baseFilters> = {}, page = 1, pageSize = 25, tenant = tenantId) =>
    withTenant(tenant, (client) => reports.detailedReportData(
      client, tenant, { ...baseFilters, ...overrides }, 'DISBURSEMENTS', page, pageSize
    ));
  type Summary = Awaited<ReturnType<typeof run>>['summary'];
  const metrics = (summary: Summary) => {
    const result: Record<string, Record<string, string>> = {};
    for (const item of summary) {
      if (!('metric' in item) || !item.metric || !item.currency) continue;
      result[item.currency] ??= {};
      result[item.currency]![item.metric as string] = String(item.value);
    }
    return result;
  };

  await t.test('opción C: bruto, reversos, neto e interno por moneda; el neto excluye lo interno', async () => {
    const report = await run();
    assert.deepEqual(metrics(report.summary), {
      DOP: {
        EXTERNAL_GROSS: '2550.00', EXTERNAL_REVERSALS: '400.00',
        EXTERNAL_NET: '2150.00', INTERNAL_WORKOUT: '600.00'
      },
      USD: {
        EXTERNAL_GROSS: '600.00', EXTERNAL_REVERSALS: '100.00',
        EXTERNAL_NET: '500.00', INTERNAL_WORKOUT: '0.00'
      }
    }, JSON.stringify(report.summary));
    assert.equal(report.summary.some((item) => /^Total/.test(item.label)), false,
      'sin un «Total» ambiguo');
  });

  await t.test('las filas históricas siguen todas, con origen, estado, método e importe del hecho', async () => {
    const report = await run();
    assert.equal(report.total, 7);
    const reversed = report.rows.find((row) => row.disbursementId === ids.reversedB)!;
    assert.equal(reversed.amount, '400.00', 'el importe del desembolso, no el capital actual del préstamo');
    assert.equal(reversed.status, 'REVERSED');
    assert.equal(reversed.origin, 'EXTERNAL');
    const internal = report.rows.find((row) => row.disbursementId === ids.internalW)!;
    assert.equal(internal.origin, 'WORKOUT_INTERNAL');
    assert.equal(internal.originLabel, 'Reestructuración interna');
    assert.equal(internal.method, 'INTERNAL');
    const redisbursed = report.rows.find((row) => row.disbursementId === ids.redisbursedE)!;
    assert.equal(redisbursed.method, 'CHECK');
    assert.equal(redisbursed.originLabel, 'Externo');
  });

  await t.test('el resumen es del resultado completo, también desde una página parcial', async () => {
    const page = await run({}, 1, 2);
    assert.equal(page.rows.length, 2);
    assert.equal(metrics(page.summary).DOP?.EXTERNAL_NET, '2150.00');
    assert.equal(metrics(page.summary).USD?.EXTERNAL_NET, '500.00');
  });

  await t.test('una sola moneda: los cuatro conceptos, sin sufijo de moneda en la etiqueta', async () => {
    const report = await run({ search: '%' });
    assert.ok(report.summary.length);
    const dopOnly = await run({ clientId: clientId, productId: '', branchId: northBranch });
    assert.deepEqual(metrics(dopOnly.summary), {
      DOP: { EXTERNAL_GROSS: '700.00', EXTERNAL_REVERSALS: '0.00', EXTERNAL_NET: '700.00', INTERNAL_WORKOUT: '0.00' }
    });
    assert.deepEqual(dopOnly.summary.filter((item) => item.type === 'money').map((item) => item.label), [
      'Bruto externo', 'Reversos externos', 'Neto externo', 'Reestructuración interna'
    ]);
  });

  await t.test('filtro de sucursal: filas y resumen solo de esa sucursal', async () => {
    const main = await run({ branchId: mainBranch });
    assert.equal(main.rows.some((row) => row.loanNumber === `DS3-N-${suffix}`), false);
    assert.equal(metrics(main.summary).DOP?.EXTERNAL_GROSS, '1850.00');
  });

  await t.test('filtro de estado REVERSED: el neto del subconjunto es cero, sin inventar', async () => {
    const reversedOnly = await run({ status: 'REVERSED' });
    assert.equal(reversedOnly.total, 2);
    assert.deepEqual(metrics(reversedOnly.summary).DOP, {
      EXTERNAL_GROSS: '400.00', EXTERNAL_REVERSALS: '400.00', EXTERNAL_NET: '0.00', INTERNAL_WORKOUT: '0.00'
    });
  });

  await t.test('cartera asignada y otra empresa: cero filas y cero resumen ajeno', async () => {
    const portfolio = await run({ assignedOnly: true, currentUserId: randomUUID() });
    assert.equal(portfolio.total, 0);
    assert.deepEqual(metrics(portfolio.summary), {});
    const other = await run({}, 1, 25, otherTenantId);
    assert.equal(other.total, 0);
    assert.deepEqual(metrics(other.summary), {});
  });

  await t.test('Excel usa el mismo resumen y la misma clasificación de filas', async () => {
    const report = await run();
    const xlsx = await createDetailedReportXlsx({
      definition: REPORT_BY_CODE.get('DISBURSEMENTS')!,
      organization: { name: 'Empresa', currency: 'DOP', timezone: 'America/Santo_Domingo' },
      period: { from: '2026-09-01', to: '2026-09-30', operationalDate: '2026-09-15' },
      filters: {}, summary: report.summary, rows: report.rows
    });
    const sheet = strFromU8(unzipSync(xlsx)['xl/worksheets/sheet1.xml']!);
    for (const text of ['Neto externo DOP', 'Reestructuración interna DOP', 'Neto externo USD', 'Origen']) {
      assert.ok(sheet.includes(text), text);
    }
    assert.ok(sheet.includes('2150'), 'neto externo DOP');
  });

  await t.test('PDF: misma población y mismo resumen canónico que pantalla y Excel', async () => {
    // La pantalla pide una página; la exportación, páginas de 500. El resumen
    // es el del resultado completo en ambos casos y el servicio entrega el
    // mismo objeto a PDF y Excel.
    const screen = await run({}, 1, 2);
    const exported = await run({}, 1, 500);
    assert.deepEqual(exported.summary, screen.summary);
    const pdf = createDetailedReportPdf({
      definition: REPORT_BY_CODE.get('DISBURSEMENTS')!,
      organization: { name: 'Empresa', currency: 'DOP', timezone: 'America/Santo_Domingo' },
      period: { from: '2026-09-01', to: '2026-09-30', operationalDate: '2026-09-15' },
      filters: {}, summary: exported.summary, rows: exported.rows
    });
    // Texto del PDF: cadenas de cada operador Tj, sin el escape de PDF.
    const text = [...pdf.toString('latin1').matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)]
      .map((match) => match[1]!.replace(/\\([0-7]{3}|.)/g, (_all, escaped: string) => (
        escaped.length === 3 ? String.fromCharCode(parseInt(escaped, 8)) : escaped
      )))
      .join(' ');
    for (const item of exported.summary.filter((entry) => entry.type === 'money')) {
      assert.ok(text.includes(`${item.label}: ${item.currency} ${item.value}`), item.label);
    }
    for (const [currency, values] of Object.entries(metrics(exported.summary))) {
      assert.ok(text.includes(`Neto externo ${currency}: ${currency} ${values.EXTERNAL_NET}`));
    }
    assert.equal(exported.rows.length, 7);
    const normalized = (value: string) => value.replace(/\s+/g, '');
    const pdfRows = normalized(text);
    for (const row of exported.rows) {
      const fields = [row.operationalDate, row.loanNumber, 'Lucía Báez', row.originLabel,
        row.methodLabel, row.status, row.amount, row.currency];
      assert.ok(pdfRows.includes(normalized(fields.join(' '))), fields.join(' | '));
    }
    assert.ok(pdfRows.includes(normalized(
      `DS3-B-${suffix} Lucía Báez Externo Transferencia REVERSED 400.00 DOP`)), 'el reversado con el importe del hecho');
    assert.ok(pdfRows.includes(normalized(
      `DS3-W-${suffix} Lucía Báez Reestructuración interna Interno CONFIRMED 600.00 DOP`)), 'el interno visible con su origen');
  });

  await t.test('sin permiso de reportes: 403 antes de consultar', async () => {
    const app = express();
    app.use((req, _res, next) => {
      Object.assign(req, { auth: { userId: ownerId, tenantId, role: 'CUSTOM', roleCode: 'X', permissions: ['loans.view'] } });
      next();
    });
    app.use('/api', reportsRouter);
    app.use(errorHandler);
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const response = await fetch(`http://127.0.0.1:${address.port}/api/reports/DISBURSEMENTS`);
      assert.equal(response.status, 403);
    } finally {
      server.close();
      await once(server, 'close');
    }
  });
});

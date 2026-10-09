import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { purgeTenant } from './helpers/purge-tenant.js';
import { seedCashTenant, type CashFixture } from './helpers/cash-fixture.js';

/*
 * REP-06 — neto del reporte CASH_MOVEMENTS.
 *
 * El reporte es histórico: el hecho original conserva su efecto en su fecha y
 * el reverso entra como evento compensatorio en la fecha en que Caja lo
 * registró. Los hechos se siembran como los deja Caja:
 *   - reverso genérico de un movimiento: el original pasa a REVERSED en la
 *     misma jornada (`cashRepository.reverseMovement`), sin otra fila;
 *   - anulación de cobro con la jornada abierta: el cobro pasa a VOIDED;
 *   - anulación después del cierre: además, el ajuste PAYMENT_REVERSAL con la
 *     fecha operativa de la anulación (`createPostClosureAdjustment`).
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: REP-06 — neto histórico de movimientos de caja', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const reports = await import('../src/modules/reports/reports.repository.js');
  const cashRepository = await import('../src/modules/cash/cash.repository.js');
  const { createDetailedReportXlsx } = await import('../src/modules/reports/report-export.service.js');
  const { REPORT_BY_CODE } = await import('../src/modules/reports/report-catalog.js');

  const D1 = '2026-09-01';
  const D2 = '2026-09-02';
  const D3 = '2026-09-03';
  let a: CashFixture;
  let b: CashFixture;
  let north = '';
  let usdBranch = '';
  let usdRegister = '';
  const ids: Record<string, string> = {};

  const setup = await pool.connect();
  try {
    a = await seedCashTenant(setup, { label: 'Rep06' });
    b = await seedCashTenant(setup, { label: 'Rep06Otra' });
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      for (const fixture of [a, b]) await purgeTenant(cleanup, fixture.tenantId);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])',
        [[a, b].flatMap((fixture) => [fixture.ownerId, fixture.officerId, fixture.cashierId])]);
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  async function register(fixture: CashFixture, branchId: string, currency: string, name: string) {
    return withTenant(fixture.tenantId, async (client) => (await client.query(
      `INSERT INTO cash_registers (tenant_id, branch_id, code, name, currency, status, created_by)
       VALUES ($1,$2,$3,$4,$5,'ACTIVE',$6) RETURNING id`,
      [fixture.tenantId, branchId, `CJ-${randomUUID().slice(0, 6).toUpperCase()}`, name, currency, fixture.ownerId]
    )).rows[0].id as string);
  }

  async function session(fixture: CashFixture, branchId: string, registerId: string, currency: string, date: string) {
    return withTenant(fixture.tenantId, async (client) => (await client.query(
      `INSERT INTO cash_sessions (tenant_id, branch_id, cash_register_id, opened_by, responsible_user_id,
         currency, operational_date, opening_amount, opened_at, status, last_activity_at, idempotency_key, session_code)
       VALUES ($1,$2,$3,$4,$4,$5,$6::date,0,CURRENT_TIMESTAMP,'OPEN',CURRENT_TIMESTAMP,gen_random_uuid(),$7)
       RETURNING id`,
      [fixture.tenantId, branchId, registerId, fixture.ownerId, currency, date,
        `S-${randomUUID().slice(0, 6).toUpperCase()}`]
    )).rows[0].id as string);
  }

  async function movement(fixture: CashFixture, sessionId: string, branchId: string, currency: string,
    date: string, type: string, direction: 'INFLOW' | 'OUTFLOW', amount: number,
    source: { type: string; id: string } | null = null) {
    return withTenant(fixture.tenantId, async (client) => (await client.query(
      `INSERT INTO cash_movements (tenant_id, branch_id, cash_session_id, movement_type, direction,
         category, amount, currency, operational_date, reason, created_by, idempotency_key,
         source_type, source_id)
       VALUES ($1,$2,$3,$4,$5,'Prueba',$6,$7,$8::date,'Movimiento de prueba REP-06',$9,gen_random_uuid(),$10,$11)
       RETURNING id`,
      [fixture.tenantId, branchId, sessionId, type, direction, amount, currency, date, fixture.ownerId,
        source?.type ?? null, source?.id ?? null]
    )).rows[0].id as string);
  }

  /** El reverso genérico de Caja, con su propia función de repositorio. */
  async function reverse(fixture: CashFixture, movementId: string) {
    await withTenant(fixture.tenantId, (client) => cashRepository.reverseMovement(client, {
      tenantId: fixture.tenantId, movementId, actorId: fixture.ownerId,
      reason: 'Captura equivocada en la gaveta'
    }));
  }

  async function payment(fixture: CashFixture, sessionId: string, registerId: string, branchId: string,
    currency: string, date: string, amount: number) {
    const clientId = randomUUID();
    const loanId = randomUUID();
    const paymentId = randomUUID();
    await withTenant(fixture.tenantId, async (client) => {
      await client.query(
        `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at,
           approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,'Ana','Reyes','8095550106',$3,$3,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
        [clientId, fixture.tenantId, fixture.ownerId, fixture.policyVersionId, branchId]);
      await client.query(
        `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal,
           annual_interest_rate, installment_count, frequency, planned_first_payment_date,
           total_interest, total_payable, status, created_by, policy_version_id,
           policy_snapshot, origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,$3,$4,$5,5000,12,2,'MONTHLY',DATE '2026-10-01',0,5000,'DISBURSED',$6,$7,'{}'::jsonb,$8,$8)`,
        [loanId, fixture.tenantId, clientId, `R06-${loanId.slice(0, 8)}`, currency, fixture.ownerId,
          fixture.policyVersionId, branchId]);
      await client.query(
        `INSERT INTO payments (id, tenant_id, loan_id, receipt_number, currency, amount, payment_date, method,
           payment_type, received_by, status, operational_date, balance_before, balance_after, recorded_by,
           collection_branch_id, collection_branch_source, payment_channel, cash_link_status, synchronized_at,
           cash_session_id, cash_register_id)
         VALUES ($1,$2,$3,$4,$5,$6::numeric,CURRENT_TIMESTAMP,'CASH','INSTALLMENT',$7,'CONFIRMED',$8::date,5000,5000-$6::numeric,$7,$9,
           'LOAN_SERVICING_BRANCH','IN_PERSON','SESSION_LINKED',CURRENT_TIMESTAMP,$10,$11)`,
        [paymentId, fixture.tenantId, loanId, `R06-${paymentId.slice(0, 8)}`, currency, amount,
          fixture.ownerId, date, branchId, sessionId, registerId]);
      await client.query(
        `INSERT INTO payment_allocations (tenant_id, payment_id, installment_number_snapshot, amount,
           principal_amount, interest_amount, late_fee_amount, charges_amount, other_amount)
         VALUES ($1,$2,1,$3,$3,0,0,0,0)`, [fixture.tenantId, paymentId, amount]);
    });
    return paymentId;
  }

  /** La anulación del cobro como la deja el servicio de anulación. */
  async function voidPayment(fixture: CashFixture, paymentId: string) {
    await withTenant(fixture.tenantId, (client) => client.query(
      `UPDATE payments SET status='VOIDED', voided_at=CURRENT_TIMESTAMP, voided_by=$3,
         void_reason='Cobro aplicado al préstamo equivocado'
       WHERE tenant_id=$1 AND id=$2`,
      [fixture.tenantId, paymentId, fixture.ownerId]));
  }

  async function closeSession(fixture: CashFixture, sessionId: string) {
    await withTenant(fixture.tenantId, (client) => client.query(
      `UPDATE cash_sessions SET status='CLOSED', closed_at=CURRENT_TIMESTAMP WHERE tenant_id=$1 AND id=$2`,
      [fixture.tenantId, sessionId]));
  }

  await withTenant(a.tenantId, async (client) => {
    north = (await client.query(
      `INSERT INTO branches (tenant_id, code, name, status, is_main, timezone, created_by, currency)
       VALUES ($1,'NORTE','Norte','ACTIVE',false,'America/Santo_Domingo',$2,'DOP') RETURNING id`,
      [a.tenantId, a.ownerId]
    )).rows[0].id;
    // Una sucursal opera en una sola moneda: los dólares van por la suya.
    usdBranch = (await client.query(
      `INSERT INTO branches (tenant_id, code, name, status, is_main, timezone, created_by, currency)
       VALUES ($1,'DOLARES','Dólares','ACTIVE',false,'America/Santo_Domingo',$2,'USD') RETURNING id`,
      [a.tenantId, a.ownerId]
    )).rows[0].id;
  });
  usdRegister = await register(a, usdBranch, 'USD', 'Caja dólares');
  const northRegister = await register(a, north, 'DOP', 'Caja norte');

  // DOP, sucursal principal, jornada del D1.
  const s1 = await session(a, a.branchId, a.registerId, 'DOP', D1);
  ids.inflowReversed = await movement(a, s1, a.branchId, 'DOP', D1, 'OTHER', 'INFLOW', 1000);
  ids.outflowReversed = await movement(a, s1, a.branchId, 'DOP', D1, 'WITHDRAWAL', 'OUTFLOW', 300);
  ids.kept = await movement(a, s1, a.branchId, 'DOP', D1, 'ADDITIONAL_FUND', 'INFLOW', 500);
  // El reverso de un desembolso en efectivo ya es su propia fila (116): la
  // salida y su entrada compensatoria siguen POSTED y no se derivan de nuevo.
  const disbursementId = randomUUID();
  ids.disbursementOut = await movement(a, s1, a.branchId, 'DOP', D1, 'LOAN_DISBURSEMENT', 'OUTFLOW', 250,
    { type: 'loan_disbursement', id: disbursementId });
  ids.disbursementBack = await movement(a, s1, a.branchId, 'DOP', D1, 'LOAN_DISBURSEMENT', 'INFLOW', 250,
    { type: 'loan_disbursement_reversal', id: disbursementId });
  ids.paymentKept = await payment(a, s1, a.registerId, a.branchId, 'DOP', D1, 200);
  ids.paymentVoidedLate = await payment(a, s1, a.registerId, a.branchId, 'DOP', D1, 400);
  ids.paymentVoidedOpen = await payment(a, s1, a.registerId, a.branchId, 'DOP', D1, 150);
  await reverse(a, ids.inflowReversed);
  await reverse(a, ids.outflowReversed);
  await voidPayment(a, ids.paymentVoidedOpen);
  await closeSession(a, s1);
  // Anulado el D3, con la jornada del D1 ya cerrada: ajuste posterior al cierre.
  await voidPayment(a, ids.paymentVoidedLate);
  await withTenant(a.tenantId, (client) => cashRepository.createPostClosureAdjustment(client, {
    tenantId: a.tenantId, branchId: a.branchId, sessionId: s1, paymentId: ids.paymentVoidedLate,
    type: 'PAYMENT_REVERSAL', direction: 'OUTFLOW', amount: 400, currency: 'DOP',
    operationalDate: D3, reason: 'Pago anulado después del cierre: cobro aplicado al préstamo equivocado'
  }));
  // Otra sucursal.
  const sNorth = await session(a, north, northRegister, 'DOP', D1);
  await movement(a, sNorth, north, 'DOP', D1, 'OTHER', 'INFLOW', 700);
  // USD, sucursal en dólares.
  const sUsd = await session(a, usdBranch, usdRegister, 'USD', D1);
  ids.usdReversed = await movement(a, sUsd, usdBranch, 'USD', D1, 'WITHDRAWAL', 'OUTFLOW', 50);
  await movement(a, sUsd, usdBranch, 'USD', D1, 'OTHER', 'INFLOW', 80);
  await reverse(a, ids.usdReversed);
  // Otra empresa, misma fecha.
  const sOther = await session(b, b.branchId, b.registerId, 'DOP', D1);
  await movement(b, sOther, b.branchId, 'DOP', D1, 'OTHER', 'INFLOW', 999);

  const baseFilters = {
    from: D1, to: D3, productId: '', status: '', userId: '', clientId: '', branchId: '',
    search: '', operationalDate: D3, assignedOnly: false, currentUserId: ''
  };
  const run = (overrides: Partial<typeof baseFilters> = {}, page = 1, pageSize = 50, fixture = a) =>
    withTenant(fixture.tenantId, (client) => reports.detailedReportData(
      client, fixture.tenantId, { ...baseFilters, currentUserId: fixture.ownerId, ...overrides },
      'CASH_MOVEMENTS', page, pageSize
    ));
  type Report = Awaited<ReturnType<typeof run>>;
  const nets = (report: Report) => Object.fromEntries(report.summary
    .filter((item) => item.type === 'money')
    .map((item) => [item.currency ?? '-', String(item.value)]));

  await t.test('rango con original y reverso: el neto es el de los hechos vigentes, sin doble ajuste', async () => {
    const report = await run();
    assert.deepEqual(nets(report), { DOP: '1400.00', USD: '80.00' }, JSON.stringify(report.summary));
    // 12 originales y 4 eventos de reverso; la historia no se borra.
    assert.equal(report.total, 16);
  });

  await t.test('entrada reversada: +1000 el original y -1000 el reverso, en la misma jornada', async () => {
    const report = await run({ search: '%' });
    const rows = report.rows.filter((row) => row.movementId === ids.inflowReversed);
    assert.deepEqual(rows.map((row) => [row.event, row.direction, row.amount, row.operationalDate, row.status]).sort(), [
      ['ORIGINAL', 'INFLOW', '1000.00', D1, 'REVERSED'],
      ['REVERSAL', 'OUTFLOW', '1000.00', D1, 'REVERSED']
    ]);
  });

  await t.test('salida reversada: -300 el original y +300 el reverso', async () => {
    const report = await run();
    const rows = report.rows.filter((row) => row.movementId === ids.outflowReversed);
    assert.deepEqual(rows.map((row) => [row.event, row.direction, row.amount]).sort(), [
      ['ORIGINAL', 'OUTFLOW', '300.00'],
      ['REVERSAL', 'INFLOW', '300.00']
    ]);
  });

  await t.test('original dentro y reverso fuera: el día del cobro conserva su efecto histórico', async () => {
    const day1 = await run({ from: D1, to: D1 });
    // 2650 de originales del D1, menos los reversos del mismo D1 (1000, -300 y 150).
    assert.deepEqual(nets(day1), { DOP: '1800.00', USD: '80.00' });
    assert.ok(day1.rows.some((row) => row.paymentId === ids.paymentVoidedLate && row.event === 'ORIGINAL'),
      'el cobro anulado después sigue en la historia de su día');
    assert.equal(day1.rows.some((row) => row.paymentId === ids.paymentVoidedLate && row.event === 'REVERSAL'), false);
  });

  await t.test('reverso dentro y original fuera: el día de la anulación muestra el efecto compensatorio', async () => {
    const day3 = await run({ from: D3, to: D3 });
    assert.deepEqual(nets(day3), { DOP: '-400.00' });
    assert.equal(day3.total, 1);
    const [row] = day3.rows;
    assert.equal(row!.paymentId, ids.paymentVoidedLate);
    assert.equal(row!.event, 'REVERSAL');
    assert.equal(row!.direction, 'OUTFLOW');
    const day2 = await run({ from: D2, to: D2 });
    assert.equal(day2.total, 0);
  });

  await t.test('movimientos y cobros no reversados conservan su efecto exacto', async () => {
    const report = await run();
    const kept = report.rows.filter((row) => row.movementId === ids.kept);
    assert.deepEqual(kept.map((row) => [row.event, row.direction, row.amount, row.status]),
      [['ORIGINAL', 'INFLOW', '500.00', 'POSTED']]);
    const paid = report.rows.filter((row) => row.paymentId === ids.paymentKept);
    assert.deepEqual(paid.map((row) => [row.event, row.direction, row.amount, row.status]),
      [['ORIGINAL', 'INFLOW', '200.00', 'CONFIRMED']]);
  });

  await t.test('reverso con fila propia (desembolso en efectivo): sin doble ajuste', async () => {
    const report = await run();
    const rows = report.rows.filter((row) =>
      row.movementId === ids.disbursementOut || row.movementId === ids.disbursementBack);
    assert.deepEqual(rows.map((row) => [row.event, row.direction, row.amount, row.status]).sort(), [
      ['ORIGINAL', 'INFLOW', '250.00', 'POSTED'],
      ['ORIGINAL', 'OUTFLOW', '250.00', 'POSTED']
    ]);
  });

  await t.test('cobro anulado con la jornada abierta: original y reverso en la jornada', async () => {
    const report = await run();
    const rows = report.rows.filter((row) => row.paymentId === ids.paymentVoidedOpen);
    assert.deepEqual(rows.map((row) => [row.event, row.direction, row.amount, row.operationalDate]).sort(), [
      ['ORIGINAL', 'INFLOW', '150.00', D1],
      ['REVERSAL', 'OUTFLOW', '150.00', D1]
    ]);
  });

  await t.test('el resumen es del resultado completo también desde una página parcial', async () => {
    const page = await run({}, 1, 3);
    assert.equal(page.rows.length, 3);
    assert.deepEqual(nets(page), { DOP: '1400.00', USD: '80.00' });
    assert.equal(page.total, 16);
  });

  await t.test('sucursal y caja: el neto solo de su alcance, una moneda con «Total»', async () => {
    const main = await run({ branchId: a.branchId });
    assert.deepEqual(nets(main), { DOP: '700.00' });
    assert.equal(main.summary.find((item) => item.type === 'money')!.label, 'Total');
    const northOnly = await run({ branchId: north });
    assert.deepEqual(nets(northOnly), { DOP: '700.00' });
    assert.equal(northOnly.total, 1);
    const usdOnly = await run({ search: 'Caja dólares' });
    assert.deepEqual(nets(usdOnly), { USD: '80.00' });
    assert.equal(usdOnly.total, 3);
    assert.equal(usdOnly.summary.find((item) => item.type === 'money')!.label, 'Total');
  });

  await t.test('filtro de estado: el subconjunto reversado netea cero, sin inventar', async () => {
    const reversed = await run({ status: 'REVERSED' });
    assert.deepEqual(nets(reversed), { DOP: '0.00', USD: '0.00' });
    assert.equal(reversed.total, 6);
    const voided = await run({ status: 'VOIDED' });
    assert.deepEqual(nets(voided), { DOP: '0.00' });
    assert.equal(voided.total, 4);
  });

  await t.test('otra empresa: ni filas ni neto ajenos', async () => {
    const other = await run({}, 1, 50, b);
    assert.deepEqual(nets(other), { DOP: '999.00' });
    assert.equal(other.total, 1);
    const own = await run();
    assert.equal(own.rows.some((row) => row.amount === '999.00'), false);
  });

  await t.test('Excel: el mismo neto y el evento de cada fila, sin recalcular', async () => {
    const report = await run();
    const xlsx = await createDetailedReportXlsx({
      definition: REPORT_BY_CODE.get('CASH_MOVEMENTS')!,
      organization: { name: 'Empresa', currency: 'DOP', timezone: 'America/Santo_Domingo' },
      period: { from: D1, to: D3, operationalDate: D3 },
      filters: {}, summary: report.summary, rows: report.rows
    });
    const sheet = strFromU8(unzipSync(xlsx)['xl/worksheets/sheet1.xml']!);
    for (const text of ['Total DOP', 'Total USD', 'Evento', 'Reverso', '1400']) {
      assert.ok(sheet.includes(text), text);
    }
  });
});

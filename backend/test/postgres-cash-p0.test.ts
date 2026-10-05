import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express, { type Request, type Response, type RequestHandler } from 'express';
import { pool, withTenant } from '../src/core/database/database.js';
import { fakeRequest, seedCashTenant, withBranch, physicalCashLines, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { useCashRecognition } from './helpers/accounting-policy.js';
import * as cash from '../src/modules/cash/cash.service.js';
import * as repository from '../src/modules/cash/cash.repository.js';
import * as transfers from '../src/modules/cash/cash-transfers.service.js';
import { postPayments } from '../src/modules/payments/payment-registration.service.js';
import { postPaymentVoid } from '../src/modules/payments/payment-void.service.js';
import { cashRouter } from '../src/modules/cash/cash.routes.js';
import { currentTenantPolicy } from '../src/core/policies/tenant-policy.service.js';
import { note } from './helpers/cash-fixture.js';

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL P0-2: cobros, caja y sus fronteras reales', { skip: !enabled }, async (t) => {
  const fixtures: CashFixture[] = [];
  t.after(async () => {
    const client = await pool.connect();
    try {
      for (const f of fixtures) await purgeTenant(client, f.tenantId);
      await client.query('DELETE FROM users WHERE id=ANY($1::uuid[])',
        [fixtures.flatMap(f => [f.ownerId, f.officerId, f.cashierId])]);
    } finally { client.release(); await pool.end(); }
  });
  const q = (f: CashFixture, sql: string, values: unknown[] = []) =>
    withBranch(f, () => withTenant(f.tenantId, client => client.query(sql, values)));
  const req = (f: CashFixture, body: unknown, params: Record<string, string> = {}) =>
    fakeRequest(f, f.ownerId, { role: 'OWNER', body, params });
  const run = <T>(f: CashFixture, action: () => Promise<T>) => withBranch(f, action);
  async function fixture(label: string) {
    const client = await pool.connect();
    try {
      const f = await seedCashTenant(client, { label: `P02${label}` });
      fixtures.push(f);
      // Match an initialized tenant: avoid lazy policy provisioning inside a cash race.
      await currentTenantPolicy(client, f.tenantId);
      await useCashRecognition(client, f.tenantId, f.ownerId);
      await client.query(`INSERT INTO subscriptions (tenant_id,plan_id,status,trial_ends_at)
        SELECT $1,id,'TRIALING',CURRENT_TIMESTAMP+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [f.tenantId]);
      return f;
    } finally { client.release(); }
  }
  async function open(f: CashFixture, key = randomUUID()) {
    return run(f, () => cash.openSession(req(f, { cashRegisterId: f.registerId, idempotencyKey: key })));
  }
  async function loan(f: CashFixture) {
    const id = randomUUID();
    const customer = randomUUID();
    await q(f, `INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,
      reviewed_by,reviewed_at,approval_status,status,policy_version_id,policy_snapshot,
      origin_branch_id,servicing_branch_id)
      VALUES ($1,$2,'Prueba','Caja','8095550101',$3,$3,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
    [customer, f.tenantId, f.ownerId, f.policyVersionId, f.branchId]);
    await q(f, `INSERT INTO loans (id,tenant_id,client_id,loan_number,principal,
      annual_interest_rate,installment_count,frequency,disbursement_date,first_payment_date,
      planned_first_payment_date,total_interest,total_payable,status,created_by,currency,
      policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES ($1,$2,$3,$4,200,12,2,'MONTHLY',CURRENT_DATE,CURRENT_DATE+35,CURRENT_DATE+35,
        20,220,'ACTIVE',$5,'DOP',$6,'{}',$7,$7)`,
    [id, f.tenantId, customer, `P02-${id.slice(0, 16)}`, f.ownerId, f.policyVersionId, f.branchId]);
    await q(f, `INSERT INTO installments (tenant_id,loan_id,installment_number,due_date,
      principal_amount,interest_amount,total_amount,paid_amount,balance_after,status)
      VALUES ($1,$2,1,CURRENT_DATE+35,100,10,110,0,100,'PENDING'),
             ($1,$2,2,CURRENT_DATE+70,100,10,110,0,0,'PENDING')`, [f.tenantId, id]);
    return id;
  }
  async function invoke(handler: RequestHandler, request: Request) {
    let status = 200; let body: any; let error: any;
    await handler(request, { status(value: number) { status = value; return this; },
      json(value: unknown) { body = value; return this; } } as Response, value => { error = value; });
    if (error) throw error;
    return { status, body };
  }
  function paymentReq(f: CashFixture, body: Record<string, unknown>, params: Record<string, string> = {}) {
    return Object.assign(req(f, body, params), { query: {}, headers: {},
      get: (name: string) => name.toLowerCase() === 'idempotency-key' ? body.idempotencyKey : undefined,
      branchContext: { ...f.branchContext, mode: 'BRANCH', branchId: f.branchId } }) as Request;
  }
  const collect = (f: CashFixture, id: string, sessionId: string, amount = 20, extra: Record<string, unknown> = {}) =>
    run(f, () => invoke(postPayments, paymentReq(f, { loanId: id, amount, method: 'CASH',
      paymentType: 'INSTALLMENT', collectorIsRecorder: true, cashSessionId: sessionId,
      idempotencyKey: randomUUID(), receivedDenominationLines: physicalCashLines(f, amount), ...extra })));
  const movement = (key = randomUUID()) => ({ movementType: 'OTHER', direction: 'INFLOW',
    category: 'Ingreso', amount: 10, reason: 'Ingreso aislado de prueba', idempotencyKey: key, denominationLines: physicalCashLines(fixtures[0], 10) });
  const declaration = (amount: number, key = randomUUID()) => ({ declarations: [
    { method: 'CASH', declaredAmount: amount, denominationLines: physicalCashLines(fixtures[0], amount) }], idempotencyKey: key });

  await t.test('la elegibilidad de efectivo exige sesión incluso al propietario, coherente con el cobro', async () => {
    const f = await fixture('Elegibilidad');
    const result = await run(f, () => cash.eligibleSessions(Object.assign(req(f, {}), { query: { method: 'CASH', currency: 'DOP' } })));
    assert.equal(result.sessionRequired, true); assert.equal(result.canOperateDirect, false);
    const bank = await run(f, () => cash.eligibleSessions(Object.assign(req(f, {}), { query: { method: 'TRANSFER', currency: 'DOP' } })));
    assert.equal(bank.sessionRequired, false); assert.equal(bank.canOperateDirect, true);
  });

  await t.test('un método desactivado conserva su cobro en el esperado y el cierre', async () => {
    const f = await fixture('Metodo'); const session = await open(f); const id = await loan(f);
    const pay = await collect(f, id, session.id, 20, { method: 'TRANSFER', reference: 'TRX-P02' });
    assert.equal(pay.status, 201);
    const cashBefore = await run(f, () => cash.detail(req(f, {}, { sessionId: session.id })));
    assert.equal(cashBefore.summary.find((line: any) => line.code === 'CASH').expectedAmount, 0,
      'Una transferencia bancaria no es efectivo físico');
    await q(f, `UPDATE tenant_payment_methods SET is_active=false WHERE tenant_id=$1 AND code='TRANSFER'`, [f.tenantId]);
    const detail = await run(f, () => cash.detail(req(f, {}, { sessionId: session.id })));
    assert.equal(detail.summary.find((line: any) => line.code === 'TRANSFER')?.expectedAmount, 20);
    const close = await run(f, () => cash.submit(req(f, { declarations: [
      { method: 'CASH', declaredAmount: 0 }, { method: 'TRANSFER', declaredAmount: 20, reference: 'TRX-P02' }
    ], idempotencyKey: randomUUID() }, { sessionId: session.id })));
    assert.equal(close.expectedTotal, 20); assert.equal(close.declaredTotal, 20);
  });
  await t.test('el retry concurrente de cierre devuelve el mismo cierre sin duplicar auditoría', async () => {
    const f = await fixture('Cierre'); const s = await open(f); const body = declaration(0);
    const results = await Promise.all([1, 2].map(() => run(f, () => cash.submit(req(f, body, { sessionId: s.id })))));
    assert.equal(results[0].id, results[1].id);
    const counts = await q(f, `SELECT (SELECT count(*)::int FROM cash_session_closures WHERE cash_session_id=$1) AS closes,
      (SELECT count(*)::int FROM audit_logs WHERE entity_id=$1::uuid AND action='CASH_SESSION_OWNER_DIRECT_CLOSED') AS audits`, [s.id]);
    assert.deepEqual(counts.rows[0], { closes: 1, audits: 1 });
    await assert.rejects(run(f, () => cash.submit(req(f, { ...body, declarations: [{ method: 'CASH', declaredAmount: 1 }] },
      { sessionId: s.id }))), (error: any) => error.code === 'IDEMPOTENCY_CONFLICT');
  });
  await t.test('la apertura repetida no duplica auditoría ni devuelve otra caja para la misma clave', async () => {
    const f = await fixture('Apertura'); const key = randomUUID(); const s = await open(f, key);
    const replay = await open(f, key); assert.equal(replay.id, s.id);
    const count = await q(f, `SELECT count(*)::int AS n FROM audit_logs WHERE entity_id=$1::uuid AND action='CASH_SESSION_OPENED'`, [s.id]);
    assert.equal(count.rows[0].n, 1);
    const second = await run(f, () => cash.createRegister(req(f, { branchId: f.branchId, code: 'SEGUNDA', name: 'Segunda caja', currency: 'DOP', registerType: 'PHYSICAL' })));
    await assert.rejects(run(f, () => cash.openSession(req(f, { cashRegisterId: second.id, idempotencyKey: key }))),
      (error: any) => error.code === 'IDEMPOTENCY_CONFLICT');
  });
  await t.test('el retry del movimiento rechaza monto distinto y funciona tras cierre sin nuevos efectos', async () => {
    const f = await fixture('Movimiento'); const s = await open(f); const body = movement();
    const original = await run(f, () => cash.addMovement(req(f, body, { sessionId: s.id })));
    await assert.rejects(run(f, () => cash.addMovement(req(f, { ...body, amount: 99 }, { sessionId: s.id }))),
      (error: any) => error.code === 'IDEMPOTENCY_CONFLICT');
    await run(f, () => cash.submit(req(f, declaration(10), { sessionId: s.id })));
    const replay = await run(f, () => cash.addMovement(req(f, body, { sessionId: s.id })));
    assert.equal(replay.id, original.id);
    await assert.rejects(run(f, () => cash.addMovement(req(f, movement(), { sessionId: s.id }))),
      (error: any) => error.code === 'CASH_SESSION_NOT_OPERABLE');
  });
  await t.test('diferencias actuales aparecen en reportes: faltante y sobrante', async () => {
    for (const declared of [8, 12]) {
      const f = await fixture(`Diferencia${declared}`); const s = await open(f);
      await run(f, () => cash.addMovement(req(f, movement(), { sessionId: s.id })));
      await run(f, () => cash.submit(req(f, declaration(declared), { sessionId: s.id })));
      const date = (await q(f, `SELECT operational_date::text AS date FROM cash_sessions WHERE id=$1`, [s.id])).rows[0].date;
      const report = await run(f, () => cash.dailySummary(Object.assign(req(f, {}), { query: { date } })));
      assert.equal(report.currencies[0].pendingDifferences, 1);
      assert.equal(declared < 10 ? report.currencies[0].shortages : report.currencies[0].overages, '2.00');
    }
  });
  await t.test('detalle de transferencia respeta el alcance de participantes del listado', async () => {
    const f = await fixture('IDOR');
    const created = await run(f, () => transfers.requestTransfer(req(f, { transferType: 'EXTRAORDINARY',
      sourceBranchId: f.branchId, destinationBranchId: f.branchId, amount: 10, reason: 'Traslado de prueba',
      isExtraordinary: true, extraordinaryReason: 'Prueba aislada', idempotencyKey: randomUUID() })));
    await assert.rejects(run(f, () => transfers.getTransfer(fakeRequest(f, f.cashierId, {
      permissions: ['cash.view'], params: { transferId: created.id }
    }))), (error: any) => error.status === 404);
    assert.equal((await run(f, () => transfers.getTransfer(req(f, {}, { transferId: created.id })))).id, created.id);
  });
  await t.test('transferencia reintentada no acepta un importe distinto bajo la misma clave', async () => {
    const f = await fixture('ReplayTraslado'); const body = { transferType: 'EXTRAORDINARY',
      sourceBranchId: f.branchId, destinationBranchId: f.branchId, amount: 10, reason: 'Traslado de prueba',
      isExtraordinary: true, extraordinaryReason: 'Prueba aislada', idempotencyKey: randomUUID() };
    const original = await run(f, () => transfers.requestTransfer(req(f, body)));
    const replay = await run(f, () => transfers.requestTransfer(req(f, body)));
    assert.equal(replay.id, original.id);
    await assert.rejects(run(f, () => transfers.requestTransfer(req(f, { ...body, amount: 11 }))),
      (error: any) => error.code === 'IDEMPOTENCY_CONFLICT');
  });
  await t.test('dos aperturas nuevas simultáneas solo crean una jornada compatible', async () => {
    const f = await fixture('DosAperturas'); const results = await Promise.allSettled([open(f), open(f)]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal((await q(f, 'SELECT count(*)::int AS n FROM cash_sessions WHERE tenant_id=$1', [f.tenantId])).rows[0].n, 1);
  });
  await t.test('cobro efectivo conserva pago, reparto, recibido, recibo, asiento y auditoría; retry no duplica', async () => {
    const f = await fixture('Cobro'); const s = await open(f); const id = await loan(f); const key = randomUUID();
    const first = await collect(f, id, s.id, 100, { idempotencyKey: key });
    const replay = await collect(f, id, s.id, 100, { idempotencyKey: key });
    assert.equal(first.status, 201); assert.equal(replay.body.id, first.body.id);
    const values = await q(f, `SELECT p.amount::text, p.receipt_number,
      (SELECT sum(principal_amount+interest_amount+charges_amount+late_fee_amount+other_amount)::text
       FROM payment_allocations WHERE payment_id=p.id) AS allocated,
      (SELECT count(*)::int FROM payment_receipts WHERE payment_id=p.id) AS receipts,
      (SELECT snapshot->>'amount' FROM payment_receipts WHERE payment_id=p.id) AS receipt_amount,
      (SELECT count(*)::int FROM accounting_events WHERE source_type='payment' AND source_id=p.id
       AND reversal_of_event_id IS NULL) AS events FROM payments p WHERE p.id=$1`, [first.body.id]);
    assert.equal(values.rows[0].amount, '100.00'); assert.equal(values.rows[0].allocated, '100.00');
    assert.equal(values.rows[0].receipts, 1); assert.equal(values.rows[0].events, 1);
    assert.equal(values.rows[0].receipt_amount, '100');
    const detail = await run(f, () => cash.detail(req(f, {}, { sessionId: s.id })));
    assert.equal(detail.summary.find((line: any) => line.code === 'CASH').expectedAmount, 100);
    assert.equal((await q(f, 'SELECT count(*)::int AS n FROM cash_movements WHERE cash_session_id=$1', [s.id])).rows[0].n, 0,
      'Payments es el hecho de dinero: no se duplica como movimiento manual');
  });
  await t.test('no se revierte un ingreso físico cuyos billetes ya salieron', async () => {
    const f = await fixture('StockReverso'); const s = await open(f);
    const original = await run(f, () => cash.addMovement(req(f, {
      ...movement(), amount: 100, denominationLines: [note(f, '100.00', 1)]
    }, { sessionId: s.id })));
    await run(f, () => cash.addMovement(req(f, {
      ...movement(), direction: 'OUTFLOW', amount: 100, denominationLines: [note(f, '100.00', 1)]
    }, { sessionId: s.id })));
    await assert.rejects(run(f, () => cash.reverseMovement(req(f, {
      reason: 'Reverso sin billetes disponibles'
    }, { movementId: original.id }))), (error: any) => error.code === 'CASH_DENOMINATION_INSUFFICIENT_INVENTORY');
    assert.equal((await q(f, 'SELECT status FROM cash_movements WHERE id=$1', [original.id])).rows[0].status, 'POSTED');
  });
  await t.test('el reporte diario cuenta un reverso sobre sesión abierta', async () => {
    const f = await fixture('ReporteReverso'); const s = await open(f); const id = await loan(f);
    const pay = await collect(f, id, s.id);
    const voided = await run(f, () => invoke(postPaymentVoid, paymentReq(f, { reason: 'Reverso en sesión abierta' }, { id: pay.body.id })));
    assert.equal(voided.status, 200);
    const date = (await q(f, `SELECT operational_date::text AS date FROM cash_sessions WHERE id=$1`, [s.id])).rows[0].date;
    const report = await run(f, () => cash.dailySummary(Object.assign(req(f, {}), { query: { date } })));
    assert.equal(report.currencies[0].reversals, 1);
    assert.equal(report.currencies[0].total, 0);
  });
  await t.test('un fallo de evidencia revierte todo el cobro, sin pago, recibo ni cambio de cuotas', async () => {
    const f = await fixture('Rollback'); const s = await open(f); const id = await loan(f);
    await assert.rejects(collect(f, id, s.id, 20, { evidenceIds: [randomUUID()] }));
    const values = await q(f, `SELECT (SELECT count(*)::int FROM payments WHERE loan_id=$1) AS payments,
      (SELECT sum(paid_amount)::text FROM installments WHERE loan_id=$1) AS paid`, [id]);
    assert.equal(values.rows[0].payments, 0); assert.equal(values.rows[0].paid, '0.00');
  });
  await t.test('cobro concurrente con cierre: se incluye completo o se rechaza completo', async () => {
    const f = await fixture('Carrera'); const s = await open(f); const id = await loan(f);
    await q(f, `UPDATE cash_settings SET late_payment_policy='REVIEW_REQUIRED' WHERE tenant_id=$1`, [f.tenantId]);
    const outcomes = await Promise.allSettled([collect(f, id, s.id), run(f, () => cash.submit(req(f, declaration(0), { sessionId: s.id })))]);
    assert.equal(outcomes[1].status, 'fulfilled', JSON.stringify(outcomes));
    const amount = (await q(f, `SELECT coalesce(sum(amount),0)::numeric(18,2)::text AS amount FROM payments WHERE loan_id=$1`, [id])).rows[0].amount;
    const close = (await q(f, `SELECT expected_total::text AS amount FROM cash_session_closures WHERE cash_session_id=$1`, [s.id])).rows[0].amount;
    assert.equal(amount, close); assert.ok(['0.00', '20.00'].includes(amount));
    if (outcomes[0].status === 'rejected') assert.equal(outcomes[0].reason.code, 'CASH_SESSION_CLOSED');
  });
  await t.test('reverso después del cierre conserva snapshot, recibo y ajuste único; doble reverso bloqueado', async () => {
    const f = await fixture('Reverso'); const s = await open(f); const id = await loan(f);
    const paid = await collect(f, id, s.id); await run(f, () => cash.submit(req(f, declaration(20), { sessionId: s.id })));
    const before = (await q(f, `SELECT snapshot,expected_total::text,declared_total::text FROM cash_session_closures WHERE cash_session_id=$1`, [s.id])).rows;
    const reversed = await run(f, () => invoke(postPaymentVoid, paymentReq(f, { reason: 'Reverso aislado después del cierre' }, { id: paid.body.id })));
    assert.equal(reversed.status, 200);
    const again = await run(f, () => invoke(postPaymentVoid, paymentReq(f, { reason: 'Segundo reverso bloqueado' }, { id: paid.body.id })));
    assert.equal(again.status, 409);
    assert.deepEqual((await q(f, `SELECT snapshot,expected_total::text,declared_total::text FROM cash_session_closures WHERE cash_session_id=$1`, [s.id])).rows, before);
    assert.equal((await q(f, `SELECT count(*)::int AS n FROM cash_post_closure_adjustments WHERE payment_id=$1`, [paid.body.id])).rows[0].n, 1);
    assert.equal((await q(f, `SELECT snapshot->>'status' AS status FROM payment_receipts WHERE payment_id=$1`, [paid.body.id])).rows[0].status, 'VOIDED');
    const date = (await q(f, `SELECT operational_date::text AS date FROM cash_sessions WHERE id=$1`, [s.id])).rows[0].date;
    const report = await run(f, () => cash.dailySummary(Object.assign(req(f, {}), { query: { date } })));
    assert.equal(report.currencies[0].reversals, 1, 'El ajuste posterior no cuenta dos veces el mismo reverso');
  });
  await t.test('tenant distinto no consulta ni opera la sesión; FK impide movimiento cruzado', async () => {
    const a = await fixture('TenantA'); const b = await fixture('TenantB'); const s = await open(a);
    await assert.rejects(run(b, () => cash.detail(req(b, {}, { sessionId: s.id }))), (error: any) => error.status === 404);
    await assert.rejects(run(b, () => cash.addMovement(req(b, movement(), { sessionId: s.id }))), (error: any) => error.status === 404);
    await assert.rejects(q(b, `INSERT INTO cash_movements (tenant_id,branch_id,cash_session_id,movement_type,direction,
      category,amount,currency,operational_date,reason,created_by,authorized_by,idempotency_key)
      VALUES ($1,$2,$3,'OTHER','INFLOW','Prueba',1,'DOP',CURRENT_DATE,'Prueba aislada',$4,$4,$5)`,
    [b.tenantId, b.branchId, s.id, b.ownerId, randomUUID()]), (error: any) => error.code === '23503');
  });
  await t.test('HTTP contra router Caja real: consulta no concede acciones críticas', async () => {
    const f = await fixture('HTTP'); const app = express(); app.use(express.json());
    app.use((request, _response, next) => {
      Object.assign(request, fakeRequest(f, f.cashierId, { permissions: ['cash.view'] }));
      next();
    });
    app.use('/api', cashRouter);
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening'); const address = server.address(); assert.ok(address && typeof address !== 'string');
      const id = randomUUID();
      for (const path of ['/cash/sessions', `/cash/sessions/${id}/movements`, `/cash/movements/${id}/reverse`,
        `/cash/sessions/${id}/submit`, `/cash/sessions/${id}/review`, `/cash/sessions/${id}/decision`,
        `/cash/sessions/${id}/close`, `/cash/sessions/${id}/reopen`, '/cash/transfers',
        `/cash/transfers/${id}/decision`, `/cash/transfers/${id}/dispatch`, `/cash/transfers/${id}/receive`,
        `/cash/transfers/${id}/reconcile`, `/cash/transfers/${id}/reverse`, '/cash/audits',
        `/cash/differences/${id}/closure`, '/cash/vaults/fund', '/cash/fund-deliveries']) {
        const response = await fetch(`http://127.0.0.1:${address.port}/api${path}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
        });
        assert.equal(response.status, 403, path);
        assert.equal((await response.json() as { code: string }).code, 'PERMISSION_DENIED');
      }
    } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  });
});

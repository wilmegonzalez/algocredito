import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import { readFileSync } from 'node:fs';
import pg, { type PoolClient } from 'pg';
import type { Request, Response } from 'express';
import { purgeTenant } from './helpers/purge-tenant.js';
import { closeDatabase } from '../src/core/database/database.js';
import { postPayments } from '../src/modules/payments/payment-registration.service.js';
import { postPaymentVoid } from '../src/modules/payments/payment-void.service.js';
import { moneyToMinor } from '../src/shared/money.js';
import * as inbox from '../src/modules/operations/work-inbox.repository.js';
import * as operations from '../src/modules/operations/operations.repository.js';
import { postInterestRateChange } from '../src/modules/loans/interest-rate-change.service.js';
import { postLoanWorkout, postWorkoutApply, postWorkoutReview } from '../src/modules/workouts/workouts.service.js';
import type { RequestHandler } from 'express';
import { previewPayment } from '../src/modules/payments/payment-preview.service.js';
import { readLoanAmortization } from '../src/modules/loans/loan-amortization.service.js';
import { amortizationQuerySchema } from '../src/modules/loans/loan-amortization.schemas.js';
import { getLoansById } from '../src/modules/loans/loans.service.js';
import { postLateFeeWaiver } from '../src/modules/collections/late-fee-waiver.service.js';
import { paymentIdempotencyLockKey } from '../src/modules/payments/payment-idempotency.service.js';
import { setTimeout as delay } from 'node:timers/promises';

async function invokeCore(handler: RequestHandler, req: Request) {
  let status = 200;
  let body: any;
  let error: unknown;
  await handler(req, { status(value: number) { status = value; return this; },
    json(value: unknown) { body = value; return this; } } as Response,
  (value?: unknown) => { error = value; });
  if (error) throw error;
  return { status, body };
}

async function p0Fixture(label: string, run: (client: PoolClient, fixture: Fixture) => Promise<void>) {
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Fixture | undefined;
  try {
    fixture = await createFixture(client, label);
    await run(client, fixture);
  } finally {
    if (fixture) {
      await purgeTenant(client, fixture.tenantId);
      if (fixture.reviewerId) await client.query('DELETE FROM users WHERE id=$1', [fixture.reviewerId]);
    }
    client.release();
    await pool.end();
  }
}

async function futureFlat(client: PoolClient, fixture: Fixture, charges = 0) {
  await client.query(`UPDATE loans SET calculation_method='FLAT_INTEREST',
    total_payable=220+$3::numeric WHERE tenant_id=$1 AND id=$2`,
  [fixture.tenantId, fixture.loanId, charges]);
  await client.query(`UPDATE installments SET due_date=CURRENT_DATE + (installment_number * 35),
    total_amount=110 + CASE WHEN installment_number=1 THEN $3::numeric ELSE 0 END
    WHERE tenant_id=$1 AND loan_id=$2`, [fixture.tenantId, fixture.loanId, charges]);
}

async function readyWorkout(client: PoolClient, f: Fixture, principal = 200) {
  const date = (await client.query(`SELECT (CURRENT_DATE+35)::text AS date`)).rows[0].date;
  const req = authRequest(f, { workoutType: 'REFINANCING', proposedPrincipal: principal,
    annualInterestRate: 12, installmentCount: 2, frequency: 'MONTHLY', firstPaymentDate: date,
    reason: 'Refinanciamiento de prueba', idempotencyKey: randomUUID() });
  req.params = { loanId: f.loanId };
  const requested = await invokeCore(postLoanWorkout, req);
  assert.equal(requested.status, 201, JSON.stringify(requested.body));
  await setTenant(client, f.tenantId);
  const fileId = randomUUID();
  const documentId = randomUUID();
  await client.query(`INSERT INTO stored_files (id, tenant_id, storage_key, original_name, mime_type,
    extension, byte_size, sha256, malware_scan_status, created_by)
    VALUES ($1,$2,$3,'adenda.pdf','application/pdf','pdf',10,repeat('a',64),'SKIPPED_DEVELOPMENT',$4)`,
  [fileId, f.tenantId, `test/${fileId}`, f.userId]);
  await client.query(`INSERT INTO loan_supporting_documents (id,tenant_id,loan_id,file_id,
    document_type,title,version,signature_status,integrity_sha256,uploaded_by)
    VALUES ($1,$2,$3,$4,'ADDENDUM','Adenda firmada',1,'SIGNED',repeat('a',64),$5)`,
  [documentId, f.tenantId, f.loanId, fileId, f.userId]);
  const reviewerId = randomUUID();
  f.reviewerId = reviewerId;
  const reviewerRole = randomUUID();
  await client.query(`INSERT INTO users (id,name,username,email,password_hash)
    VALUES ($1,'Revisión independiente',$2,$3,'synthetic')`, [reviewerId, reviewerId, `${reviewerId}@example.test`]);
  await client.query(`INSERT INTO roles (id,tenant_id,code,name,permissions)
    VALUES($1,$2,'WORKOUT_REVIEW','Revisión independiente',ARRAY['workouts.approve','portfolio.all'])`, [reviewerRole,f.tenantId]);
  const { rows: [reviewer] } = await client.query(`INSERT INTO memberships (tenant_id,user_id,role,role_id)
    VALUES($1,$2,'CUSTOM',$3) RETURNING id`, [f.tenantId,reviewerId,reviewerRole]);
  const review = authRequest({...f,userId:reviewerId}, { action: 'APPROVE', reason: 'Aprobación con adenda firmada',
    signedDocumentId: documentId });
  Object.assign(review.auth!, { membershipId:reviewer.id, role:'CUSTOM', roleId:reviewerRole,
    roleCode:'WORKOUT_REVIEW', permissions:['workouts.approve','portfolio.all'] });
  review.params = { id: requested.body.id };
  const reviewed = await invokeCore(postWorkoutReview, review);
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body));
  assert.equal(reviewed.body.status, 'READY_TO_APPLY');
  const apply = authRequest(f, { expectedWorkoutId: requested.body.id });
  apply.params = { id: requested.body.id };
  const key = randomUUID();
  apply.get = (() => key) as Request['get'];
  return { id: requested.body.id as string, apply };
}

test('P0: latest payment follows loan mutation order even when an older transaction waits', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  await p0Fixture('OrdenRealReversos', async (client, f) => {
    const key = randomUUID();
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1,0))`,
      [paymentIdempotencyLockKey(f.tenantId, key)]);
    const waiting = invoke(authRequest(f, paymentBody(f, 30, key)));
    let last: Awaited<ReturnType<typeof invoke>> | undefined;
    try {
      let blocked = false;
      for (let attempt = 0; attempt < 200 && !blocked; attempt += 1) {
        await client.query('SELECT pg_stat_clear_snapshot()');
        const activity = await client.query(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
          WHERE pid<>pg_backend_pid() AND wait_event='advisory' AND query LIKE '%pg_advisory_xact_lock%') AS blocked`);
        blocked = activity.rows[0].blocked;
        if (!blocked) await delay(10);
      }
      assert.ok(blocked, 'the earlier payment transaction must be waiting');
      const first = await invoke(authRequest(f, paymentBody(f, 40, randomUUID())));
      assert.equal(first.status, 201);
      await client.query('ROLLBACK');
      last = await waiting;
      assert.equal(last.status, 201);
      const req = authRequest(f, { reason: 'Reverso del último cobro aplicado' });
      req.params = { id: last.body.id };
      const reversed = await invokeVoid(req);
      assert.equal(reversed.status, 200, JSON.stringify(reversed.body));
      await setTenant(client, f.tenantId);
      assert.equal((await client.query(`SELECT SUM(paid_amount)::text AS paid FROM installments WHERE loan_id=$1`, [f.loanId])).rows[0].paid, '40.00');
    } finally {
      await client.query('ROLLBACK');
      if (!last) await waiting;
    }
  });
});

test('P0: amortization execution separates collected mora and preserves daily balance history', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  await p0Fixture('AmortizacionMoraDiaria', async (client, f) => {
    await client.query(`UPDATE loans SET product_snapshot='{"lateFeeMode":"DAILY","lateFeePercent":36}'::jsonb
      WHERE id=$1`, [f.loanId]);
    await client.query(`UPDATE installments SET due_date=(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date
      + CASE WHEN installment_number=1 THEN -10 ELSE 35 END WHERE loan_id=$1`, [f.loanId]);
    assert.equal((await invoke(authRequest(f, paymentBody(f, 30, randomUUID())))).status, 201);
    const view = await readLoanAmortization({ tenantId: f.tenantId, userId: f.userId },
      f.loanId, false, amortizationQuerySchema.parse({ view: 'EXECUTION' }));
    assert.ok(view);
    assert.equal(view.items[0]?.paidAmount, 28.92);
    assert.equal(view.items[0]?.paidLateFee, 1.08);
    assert.equal(view.items[0]?.remainingAmount, 81.08);
    assert.equal(view.items[0]?.lateFeeAccrued, 1.08);
    assert.equal(view.items[0]?.lateFeeOutstanding, 0);
    assert.equal(view.totals.remainingAmount, 191.08);
    assert.equal((await invoke(authRequest(f, paymentBody(f, 191.08, randomUUID())))).status, 201);
    const settled = await readLoanAmortization({ tenantId: f.tenantId, userId: f.userId },
      f.loanId, false, amortizationQuerySchema.parse({ view: 'EXECUTION' }));
    assert.ok(settled);
    assert.equal(settled.totals.remainingAmount, 0);
    assert.equal(settled.items[0]?.lateFeeAccrued, 1.08, 'collected mora remains visible after payoff');
    assert.equal(settled.items[0]?.lateFeeOutstanding, 0);
  });
});

test('P0: closed loan detail cannot continue advertising collectable daily mora', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  await p0Fixture('MoraPrestamoCerrado', async (client, f) => {
    await client.query(`UPDATE loans SET status='CANCELED',
      product_snapshot='{"lateFeeMode":"DAILY","lateFeePercent":36}'::jsonb WHERE id=$1`, [f.loanId]);
    const req = authRequest(f, {});
    req.params = { id: f.loanId };
    const detail = await invokeCore(getLoansById, req);
    assert.equal(detail.status, 200, JSON.stringify(detail.body));
    assert.ok(detail.body.installments.every((item: any) => item.lateFeeOutstanding === 0 && item.lateFeeDaily === 0));
  });
});

test('P0: direct late fee waiver cannot mutate a canceled loan', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  await p0Fixture('CondonacionCerrado', async (client, f) => {
    await client.query(`UPDATE loans SET status='CANCELED', product_snapshot='{"fixedPenalty":20}'::jsonb WHERE id=$1`, [f.loanId]);
    const installment = (await client.query(`SELECT id FROM installments WHERE loan_id=$1 ORDER BY installment_number LIMIT 1`, [f.loanId])).rows[0];
    const req = authRequest(f, { installmentId: installment.id, amount: 1,
      reason: 'Condonación sobre préstamo cerrado', idempotencyKey: randomUUID() });
    req.params = { loanId: f.loanId };
    const result = await invokeCore(postLateFeeWaiver, req);
    assert.equal(result.status, 409);
    assert.equal(result.body.code, 'LOAN_NOT_LIVE');
  });
});

test('P0: a payment after approval invalidates stale workout terms instead of creating capital', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  await p0Fixture('WorkoutDesactualizado', async (client, f) => {
    await futureFlat(client, f);
    const workout = await readyWorkout(client, f);
    assert.equal((await invoke(authRequest(f, paymentBody(f, 30, randomUUID())))).status, 201);
    const applied = await invokeCore(postWorkoutApply, workout.apply);
    assert.equal(applied.status, 409);
    assert.equal(applied.body.code, 'SOURCE_CHANGED');
    await setTenant(client, f.tenantId);
    assert.equal((await client.query(`SELECT COUNT(*)::int AS n FROM loans WHERE predecessor_loan_id=$1`, [f.loanId])).rows[0].n, 0);
    assert.equal((await client.query(`SELECT status FROM loan_workouts WHERE id=$1`, [workout.id])).rows[0].status, 'CANCELED');
  });
});

test('P0: payment and workout application serialize without leaving two live loans', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  await p0Fixture('PagoWorkoutConcurrente', async (client, f) => {
    await futureFlat(client, f);
    const workout = await readyWorkout(client, f);
    const [paid, applied] = await Promise.all([
      invoke(authRequest(f, paymentBody(f, 30, randomUUID()))),
      invokeCore(postWorkoutApply, workout.apply)
    ]);
    assert.deepEqual([paid.status, applied.status].sort(), [201, 409]);
    await setTenant(client, f.tenantId);
    const live = await client.query(`SELECT COUNT(*)::int AS n FROM loans
      WHERE (id=$1 OR predecessor_loan_id=$1) AND status IN ('ACTIVE','DISBURSED','DEFAULTED')`, [f.loanId]);
    assert.equal(live.rows[0].n, 1);
  });
});

test('P0: void preserves a real applied refinancing and its predecessor link', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  await p0Fixture('ReversoRefinanciamiento', async (client, f) => {
    await futureFlat(client, f);
    const payment = await invoke(authRequest(f, paymentBody(f, 40, randomUUID())));
    assert.equal(payment.status, 201);
    await setTenant(client, f.tenantId);
    const workout = await readyWorkout(client, f, 170);
    const applied = await invokeCore(postWorkoutApply, workout.apply);
    assert.equal(applied.status, 201, JSON.stringify(applied.body));
    const req = authRequest(f, { reason: 'Reverso posterior al refinanciamiento' });
    req.params = { id: payment.body.id };
    const reversed = await invokeVoid(req);
    assert.equal(reversed.status, 409);
    await setTenant(client, f.tenantId);
    const successor = (await client.query(`SELECT predecessor_loan_id,status FROM loans WHERE id=$1`, [applied.body.resultingLoanId])).rows[0];
    assert.deepEqual(successor, { predecessor_loan_id: f.loanId, status: 'ACTIVE' });
    assert.equal((await client.query(`SELECT status FROM loans WHERE id=$1`, [f.loanId])).rows[0].status, 'CANCELED');
  });
});

test('P0: void cannot overwrite a rate change performed after collection', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  await p0Fixture('ReversoTasa', async (client, f) => {
    await futureFlat(client, f);
    const paid = await invoke(authRequest(f, paymentBody(f, 40, randomUUID())));
    assert.equal(paid.status, 201);
    await setTenant(client, f.tenantId);
    const date = (await client.query(`SELECT due_date::text AS date FROM installments
      WHERE loan_id=$1 AND installment_number=2`, [f.loanId])).rows[0].date;
    const rate = authRequest(f, { annualInterestRate: 18, effectiveFrom: date,
      reason: 'Cambio autorizado posterior al cobro', idempotencyKey: randomUUID() });
    rate.params = { id: f.loanId };
    const changed = await invokeCore(postInterestRateChange, rate);
    assert.equal(changed.status, 201, JSON.stringify(changed.body));
    const req = authRequest(f, { reason: 'Reverso anterior al cambio de tasa' });
    req.params = { id: paid.body.id };
    const reversed = await invokeVoid(req);
    assert.equal(reversed.status, 409);
    assert.equal(reversed.body.code, 'PAYMENT_HAS_LATER_DEPENDENCIES');
  });
});

test('P0: mora collected cannot close a loan whose schedule still has debt', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  await p0Fixture('MoraCierre', async (client, f) => {
    await client.query(`UPDATE loans SET product_snapshot='{"fixedPenalty":20}'::jsonb
      WHERE tenant_id=$1 AND id=$2`, [f.tenantId, f.loanId]);
    // Una cuota vencida y otra futura: aislar el cierre del tratamiento de
    // una penalidad fija cuando cambia la cuota vencida más antigua.
    await client.query(`UPDATE installments SET due_date=CURRENT_DATE+35
      WHERE loan_id=$1 AND installment_number=2`, [f.loanId]);
    const paid = await invoke(authRequest(f, paymentBody(f, 220, randomUUID())));
    assert.equal(paid.status, 201);
    await setTenant(client, f.tenantId);
    const loan = await client.query(`SELECT status FROM loans WHERE id=$1`, [f.loanId]);
    assert.notEqual(loan.rows[0].status, 'PAID', 'mora is not a schedule payment');
    const final = await invoke(authRequest(f, paymentBody(f, 20, randomUUID())));
    assert.equal(final.status, 201, JSON.stringify(final.body));
    await setTenant(client, f.tenantId);
    assert.equal((await client.query(`SELECT status FROM loans WHERE id=$1`, [f.loanId])).rows[0].status, 'PAID');
    assert.equal((await client.query(`SELECT SUM(amount)::text AS amount,
      SUM(principal_amount+interest_amount+charges_amount+late_fee_amount+other_amount)::text AS components
      FROM payment_allocations WHERE tenant_id=$1`, [f.tenantId])).rows[0].amount, '240.00');
  });
});

test('P0: a defaulted live loan still admits collection through the canonical payment service', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  await p0Fixture('CobroAtraso', async (client, f) => {
    await client.query(`UPDATE loans SET status='DEFAULTED' WHERE id=$1`, [f.loanId]);
    const result = await invoke(authRequest(f, paymentBody(f, 20, randomUUID())));
    assert.equal(result.status, 201, JSON.stringify(result.body));
  });
});

test('P0: two simultaneous payoffs close and collect only once', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  await p0Fixture('DoblePayoff', async (client, f) => {
    const responses = await Promise.all([1, 2].map(() =>
      invoke(authRequest(f, paymentBody(f, 220, randomUUID())))));
    assert.deepEqual(responses.map((result) => result.status).sort(), [201, 409]);
    await setTenant(client, f.tenantId);
    assert.equal((await client.query(`SELECT COUNT(*)::int AS n FROM payments WHERE loan_id=$1`, [f.loanId])).rows[0].n, 1);
    assert.equal((await client.query(`SELECT status FROM loans WHERE id=$1`, [f.loanId])).rows[0].status, 'PAID');
  });
});

test('P0: the last cent can be collected and closes the loan exactly', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  await p0Fixture('UltimoCentavo', async (client, f) => {
    assert.equal((await invoke(authRequest(f, paymentBody(f, 219.99, randomUUID())))).status, 201);
    assert.equal((await invoke(authRequest(f, paymentBody(f, 0.01, randomUUID())))).status, 201);
    await setTenant(client, f.tenantId);
    assert.equal((await client.query(`SELECT status FROM loans WHERE id=$1`, [f.loanId])).rows[0].status, 'PAID');
  });
});

test('P0: principal prepayment preserves flat interest and unpaid charges', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  await p0Fixture('FlatCargos', async (client, f) => {
    await futureFlat(client, f, 10);
    const result = await invoke(authRequest(f, { ...paymentBody(f, 50, randomUUID()),
      paymentType: 'PRINCIPAL', principalStrategy: 'REDUCE_PAYMENT' }));
    assert.equal(result.status, 201, JSON.stringify(result.body));
    await setTenant(client, f.tenantId);
    const schedule = await client.query(`SELECT SUM(principal_amount)::text AS principal,
      SUM(interest_amount)::text AS interest,
      SUM(total_amount-principal_amount-interest_amount)::text AS charges
      FROM installments WHERE loan_id=$1 AND is_active`, [f.loanId]);
    assert.deepEqual(schedule.rows[0], { principal: '150.00', interest: '3.00', charges: '10.00' });
  });
});

test('P0: a principal payoff cannot silently forgive pending charges', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  await p0Fixture('PayoffCargos', async (client, f) => {
    await futureFlat(client, f, 10);
    const result = await invoke(authRequest(f, { ...paymentBody(f, 200, randomUUID()),
      paymentType: 'PRINCIPAL', principalStrategy: 'REDUCE_PAYMENT' }));
    assert.equal(result.status, 409);
    assert.equal(result.body.code, 'PRINCIPAL_CHARGES_PENDING');
    const preview = await previewPayment(authRequest(f, {
      loanId: f.loanId, amount: 200, paymentType: 'PRINCIPAL'
    }));
    assert.ok(preview.blockers.some((message) => message.includes('cargos pendientes')));
    await setTenant(client, f.tenantId);
    assert.equal((await client.query(`SELECT COUNT(*)::int AS n FROM payments WHERE loan_id=$1`, [f.loanId])).rows[0].n, 0);
  });
});

test('P0: rate changes carry unpaid charges without charging them twice', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  await p0Fixture('TasaCargos', async (client, f) => {
    await futureFlat(client, f, 10);
    const date = (await client.query(`SELECT CURRENT_DATE::text AS date`)).rows[0].date;
    const req = authRequest(f, { annualInterestRate: 18, effectiveFrom: date,
      reason: 'Cambio autorizado de prueba', idempotencyKey: randomUUID() });
    req.params = { id: f.loanId };
    const result = await invokeCore(postInterestRateChange, req);
    assert.equal(result.status, 201, JSON.stringify(result.body));
    await setTenant(client, f.tenantId);
    const row = (await client.query(`SELECT SUM(total_amount-principal_amount-interest_amount)::text AS charges
      FROM installments WHERE loan_id=$1 AND is_active`, [f.loanId])).rows[0];
    assert.equal(row.charges, '10.00');
  });
});

test('P0: void cannot reopen a canceled loan after a later operation', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  await p0Fixture('ReversoCierre', async (client, f) => {
    const paid = await invoke(authRequest(f, paymentBody(f, 40, randomUUID())));
    assert.equal(paid.status, 201);
    await setTenant(client, f.tenantId);
    await client.query(`UPDATE loans SET status='CANCELED' WHERE id=$1`, [f.loanId]);
    const req = authRequest(f, { reason: 'Reverso posterior al cierre' });
    req.params = { id: paid.body.id };
    const result = await invokeVoid(req);
    assert.equal(result.status, 409);
    assert.equal(result.body.code, 'PAYMENT_HAS_LATER_DEPENDENCIES');
    await setTenant(client, f.tenantId);
    assert.equal((await client.query(`SELECT status FROM loans WHERE id=$1`, [f.loanId])).rows[0].status, 'CANCELED');
  });
});

test('P0: assigned portfolio scope also protects rate changes and workout application', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  await p0Fixture('AlcanceCore', async (client, f) => {
    await futureFlat(client, f);
    const date = (await client.query(`SELECT (CURRENT_DATE+35)::text AS date`)).rows[0].date;
    const request = authRequest(f, { workoutType: 'RESTRUCTURING', proposedPrincipal: 200,
      annualInterestRate: 12, installmentCount: 2, frequency: 'MONTHLY', firstPaymentDate: date,
      reason: 'Solicitud autorizada de prueba', idempotencyKey: randomUUID() });
    request.params = { loanId: f.loanId };
    const requested = await invokeCore(postLoanWorkout, request);
    assert.equal(requested.status, 201, JSON.stringify(requested.body));
    const rate = authRequest(f, { annualInterestRate: 18, effectiveFrom: date,
      reason: 'Intento fuera de cartera', idempotencyKey: randomUUID() });
    rate.params = { id: f.loanId };
    (rate as any).auth.roleCode = 'COLLECTOR';
    (rate as any).auth.permissions = ['portfolio.assigned', 'loans.interest-rate.override'];
    const changed = await invokeCore(postInterestRateChange, rate);
    assert.equal(changed.status, 404);
    const apply = authRequest(f, { expectedWorkoutId: requested.body.id });
    apply.params = { id: requested.body.id };
    apply.get = (() => randomUUID()) as Request['get'];
    (apply as any).auth.roleCode = 'COLLECTOR';
    (apply as any).auth.permissions = ['portfolio.assigned'];
    const applied = await invokeCore(postWorkoutApply, apply);
    assert.equal(applied.status, 404, JSON.stringify(applied.body));
  });
});

test('P0: workout idempotency cannot replay a different source loan', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  await p0Fixture('ClaveWorkout', async (client, f) => {
    const date = (await client.query(`SELECT (CURRENT_DATE+35)::text AS date`)).rows[0].date;
    const req = authRequest(f, { workoutType: 'RESTRUCTURING', proposedPrincipal: 200,
      annualInterestRate: 12, installmentCount: 2, frequency: 'MONTHLY', firstPaymentDate: date,
      reason: 'Solicitud de prueba', idempotencyKey: randomUUID() });
    req.params = { loanId: f.loanId };
    const first = await invokeCore(postLoanWorkout, req);
    assert.equal(first.status, 201);
    const replay = await invokeCore(postLoanWorkout, req);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.id, first.body.id);
    req.body.annualInterestRate = 18;
    const changed = await invokeCore(postLoanWorkout, req);
    assert.equal(changed.status, 409);
    assert.equal(changed.body.code, 'IDEMPOTENCY_CONFLICT');
    req.params = { loanId: randomUUID() };
    const second = await invokeCore(postLoanWorkout, req);
    assert.equal(second.status, 409);
    assert.equal(second.body.code, 'IDEMPOTENCY_CONFLICT');
  });
});

test('P0: a workout cannot silently reinterpret unsupported product charge collection', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  await p0Fixture('WorkoutCargosNoSoportados', async (client, f) => {
    const product = (await client.query(`UPDATE loan_products
      SET charges='[{"name":"Comisión","kind":"FIXED","value":10,"collection":"CAPITALIZED"}]'::jsonb
      WHERE tenant_id=$1 RETURNING id`, [f.tenantId])).rows[0];
    const date = (await client.query(`SELECT (CURRENT_DATE+35)::text AS date`)).rows[0].date;
    const req = authRequest(f, { workoutType: 'REFINANCING', productId: product.id,
      proposedPrincipal: 200, annualInterestRate: 12, installmentCount: 2, frequency: 'MONTHLY',
      firstPaymentDate: date, reason: 'Refinanciamiento de prueba', idempotencyKey: randomUUID() });
    req.params = { loanId: f.loanId };
    await assert.rejects(invokeCore(postLoanWorkout, req), (error: any) =>
      error.status === 422 && error.code === 'LOAN_CHARGE_COLLECTION_UNSUPPORTED');
    await setTenant(client, f.tenantId);
    assert.equal((await client.query(`SELECT COUNT(*)::int AS n FROM loan_workouts WHERE tenant_id=$1`, [f.tenantId])).rows[0].n, 0);
  });
});

/**
 * Concurrencia real sobre el registro de pagos.
 *
 * No se simula: se lanzan dos peticiones a la vez contra la misma base, cada
 * una con su propia conexión y su propia transacción. Es la única forma de
 * comprobar que los bloqueos hacen lo que se supone, porque una prueba en
 * serie pasa igual aunque no hubiera ningún bloqueo.
 *
 * Lo que se afirma:
 *
 *   1. Dos cobros simultáneos sobre el mismo préstamo se aplican **los dos**,
 *      sin perder ninguno y sin aplicar ninguno dos veces.
 *   2. Dos envíos simultáneos con la **misma clave de idempotencia** registran
 *      un único pago; el segundo responde con el ya registrado.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const connectionString = process.env.APP_TEST_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://algocredito:algocredito_dev@localhost:5432/algocredito';

const { Pool } = pg;
const databaseUrl = new URL(connectionString);
const useLocalSocket = process.env.APP_TEST_USE_TCP !== '1'
  && ['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname);
const poolOptions = useLocalSocket
  ? {
      host: '/tmp',
      port: Number(databaseUrl.port || 5432),
      database: databaseUrl.pathname.slice(1),
      user: decodeURIComponent(databaseUrl.username),
      password: decodeURIComponent(databaseUrl.password)
    }
  : { connectionString };

// La conexión global la abre el servicio al registrar el pago; se cierra una
// sola vez al terminar el archivo, no dentro de cada prueba.
after(async () => {
  await closeDatabase();
});

async function setTenant(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
}

interface Fixture {
  reviewerId?: string;
  tenantId: string;
  userId: string;
  clientId: string;
  loanId: string;
  branch: { id: string; code: string; name: string };
}

async function createFixture(client: PoolClient, label: string): Promise<Fixture> {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const roleId = randomUUID();
  const clientId = randomUUID();
  const loanId = randomUUID();
  const productId = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

  await client.query(
    `INSERT INTO organizations (id, name, slug, currency, timezone)
     VALUES ($1, $2, $3, 'DOP', 'America/Santo_Domingo')`,
    [tenantId, `Prueba ${label}`, `concurrency-${slug}-${suffix}`]
  );
  await client.query(
    `INSERT INTO users (id, name, username, email, password_hash)
     VALUES ($1, $2, $3, $4, 'integration-test')`,
    [
      userId,
      `Owner ${label}`,
      `concurrency-${slug}-${suffix}`,
      `concurrency-${slug}-${suffix}@example.test`
    ]
  );
  await setTenant(client, tenantId);
  await client.query(
    `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
     VALUES ($1, $2, 'OWNER', 'Propietario', ARRAY['*']::text[], true, true)`,
    [roleId, tenantId]
  );
  await client.query(
    `INSERT INTO memberships (tenant_id, user_id, role, role_id)
     VALUES ($1, $2, 'OWNER', $3)`,
    [tenantId, userId, roleId]
  );
  await client.query(
    `INSERT INTO tenant_policy_versions (
       id, tenant_id, version, config, config_hash, change_reason, created_by
     ) VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba',$3)`,
    [randomUUID(), tenantId, userId]
  );
  await client.query(
    `UPDATE organizations SET current_policy_version_id = (
       SELECT id FROM tenant_policy_versions WHERE tenant_id = $1
     ) WHERE id = $1`,
    [tenantId]
  );
  await client.query(
    `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
     SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days'
     FROM plans WHERE code = 'ESSENTIAL'`,
    [tenantId]
  );
  await client.query(
    `INSERT INTO clients
      (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by,
       reviewed_at, approval_status, status, policy_version_id, policy_snapshot)
     VALUES ($1, $2, 'Cliente', $3, '8095550101', $4, $4,
             CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE',
             (SELECT current_policy_version_id FROM organizations WHERE id=$2),
             '{}'::jsonb)`,
    [clientId, tenantId, label, userId]
  );
  await client.query(
    `INSERT INTO loan_products
      (id, tenant_id, name, minimum_amount, maximum_amount,
       annual_interest_rate, calculation_method,
       minimum_installments, maximum_installments, allowed_frequencies,
       created_by, updated_by)
     VALUES ($1, $2, 'Producto de prueba', 100, 1000000, 12, 'FLAT_INTEREST',
             1, 60, ARRAY['MONTHLY']::text[], $3, $3)`,
    [productId, tenantId, userId]
  );
  await client.query(
    `INSERT INTO loans
      (id, tenant_id, client_id, loan_number, principal,
       annual_interest_rate, installment_count, frequency,
       disbursement_date, first_payment_date, planned_first_payment_date,
       total_interest, total_payable, status, created_by, currency,
       policy_version_id, policy_snapshot)
     VALUES ($1, $2, $3, $4, 200.00, 12.0000, 2, 'MONTHLY',
             DATE '2026-07-01', DATE '2026-08-01', DATE '2026-08-01',
             20.00, 220.00, 'ACTIVE', $5, 'DOP',
             (SELECT current_policy_version_id FROM organizations WHERE id=$2),
             '{}'::jsonb)`,
    [loanId, tenantId, clientId, `PG-CC-${suffix}`, userId]
  );
  await client.query(
    `INSERT INTO installments
      (tenant_id, loan_id, installment_number, due_date,
       principal_amount, interest_amount, total_amount, paid_amount,
       balance_after, status)
     VALUES
       ($1, $2, 1, DATE '2026-08-01', 100.00, 10.00, 110.00, 0, 110.00, 'PENDING'),
       ($1, $2, 2, DATE '2026-09-01', 100.00, 10.00, 110.00, 0, 0.00, 'PENDING')`,
    [tenantId, loanId]
  );
  const branch = await client.query<{ id: string; code: string; name: string }>(
    `SELECT id, code, name FROM branches WHERE tenant_id = $1 AND is_main = true`,
    [tenantId]
  );
  return { tenantId, userId, clientId, loanId, branch: branch.rows[0]! };
}

function authRequest(fixture: Fixture, body: Record<string, unknown>): Request {
  return {
    query: {},
    params: {},
    body,
    // El registro de pagos lee cabeceras opcionales —canal, dispositivo—.
    // Al invocar el handler sin Express hay que aportar el accesor.
    get: () => undefined,
    headers: {},
    auth: {
      userId: fixture.userId,
      tenantId: fixture.tenantId,
      membershipId: randomUUID(),
      sessionId: randomUUID(),
      role: 'OWNER',
      roleId: randomUUID(),
      roleCode: 'OWNER',
      roleName: 'Propietario',
      permissions: ['*'],
      authVersion: 1,
      requiresPasswordChange: false,
      email: 'owner@example.test',
      sessionDurationMinutes: 240,
      cnf: { jkt: 'integration-test' }
    },
    branchContext: {
      mode: 'BRANCH',
      branchId: fixture.branch.id,
      canViewAll: true,
      allowedBranchIds: [fixture.branch.id],
      branches: [{
        id: fixture.branch.id,
        code: fixture.branch.code,
        name: fixture.branch.name,
        isMain: true,
        isPrimary: true
      }]
    }
  } as unknown as Request;
}

async function invoke(req: Request): Promise<{ status: number; body: any }> {
  let status = 200;
  let body: any;
  let nextError: unknown;
  const res = {
    status(value: number) { status = value; return this; },
    json(value: unknown) { body = value; return this; }
  } as unknown as Response;
  await postPayments(req, res, (error?: unknown) => { nextError = error; });
  if (nextError) throw nextError;
  return { status, body };
}

async function invokeVoid(req: Request): Promise<{ status: number; body: any }> {
  let status = 200;
  let body: any;
  let nextError: unknown;
  const res = {
    status(value: number) { status = value; return this; },
    json(value: unknown) { body = value; return this; }
  } as unknown as Response;
  await postPaymentVoid(req, res, (error?: unknown) => { nextError = error; });
  if (nextError) throw nextError;
  return { status, body };
}

function paymentBody(
  fixture: Fixture,
  amount: number,
  idempotencyKey: string
): Record<string, unknown> {
  return {
    loanId: fixture.loanId,
    amount,
    paymentDate: '2026-08-02T14:00:00.000Z',
    method: 'CASH',
    paymentType: 'INSTALLMENT',
    collectorIsRecorder: true,
    idempotencyKey
  };
}

test('PostgreSQL: dos cobros simultáneos se aplican los dos, sin duplicar', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Fixture | null = null;
  try {
    fixture = await createFixture(client, 'Simultaneo');

    // Dos peticiones distintas, lanzadas a la vez: cada una toma su propia
    // conexión del pool y abre su propia transacción.
    const [first, second] = await Promise.all([
      invoke(authRequest(fixture, paymentBody(fixture, 50, randomUUID()))),
      invoke(authRequest(fixture, paymentBody(fixture, 30, randomUUID())))
    ]);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(second.status, 201, JSON.stringify(second.body));

    await setTenant(client, fixture.tenantId);
    const confirmed = await client.query<{ total: string; count: string }>(
      `SELECT COALESCE(SUM(amount), 0)::text AS total, COUNT(*)::text AS count
       FROM payments
       WHERE tenant_id = $1 AND loan_id = $2 AND status = 'CONFIRMED'`,
      [fixture.tenantId, fixture.loanId]
    );
    assert.equal(confirmed.rows[0].count, '2', 'deben quedar los dos cobros');
    assert.equal(
      moneyToMinor(confirmed.rows[0].total),
      moneyToMinor('80.00'),
      'la suma cobrada no coincide con lo recibido'
    );

    // Invariante: lo aplicado a las cuotas es exactamente lo cobrado.
    const applied = await client.query<{ total: string }>(
      `SELECT COALESCE(SUM(paid_amount), 0)::text AS total
       FROM installments
       WHERE tenant_id = $1 AND loan_id = $2 AND is_active = true`,
      [fixture.tenantId, fixture.loanId]
    );
    assert.equal(
      moneyToMinor(applied.rows[0].total),
      moneyToMinor('80.00'),
      'lo aplicado a cuotas no cuadra con lo cobrado'
    );

    // Ninguna cuota puede quedar pagada por encima de su total.
    const overpaid = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM installments
       WHERE tenant_id = $1 AND loan_id = $2
         AND is_active = true AND paid_amount > total_amount`,
      [fixture.tenantId, fixture.loanId]
    );
    assert.equal(overpaid.rows[0].count, '0', 'una cuota quedó sobrepagada');
  } finally {
    if (fixture) await purgeTenant(client, fixture.tenantId);
    client.release();
    await pool.end();
  }
});

test('PostgreSQL: la misma clave de idempotencia registra un solo pago', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Fixture | null = null;
  try {
    fixture = await createFixture(client, 'Idempotente');
    const key = randomUUID();
    const body = paymentBody(fixture, 40, key);

    const [first, second] = await Promise.all([
      invoke(authRequest(fixture, { ...body })),
      invoke(authRequest(fixture, { ...body }))
    ]);
    for (const response of [first, second]) {
      assert.ok(
        [200, 201].includes(response.status),
        `respuesta inesperada: ${response.status} ${JSON.stringify(response.body)}`
      );
    }
    // Uno registra y el otro reproduce el mismo pago: nunca dos cobros.
    assert.equal(
      first.body.id,
      second.body.id,
      'las dos respuestas deben referirse al mismo pago'
    );

    await setTenant(client, fixture.tenantId);
    const registered = await client.query<{ count: string; total: string }>(
      `SELECT COUNT(*)::text AS count, COALESCE(SUM(amount), 0)::text AS total
       FROM payments
       WHERE tenant_id = $1 AND loan_id = $2 AND status = 'CONFIRMED'`,
      [fixture.tenantId, fixture.loanId]
    );
    assert.equal(registered.rows[0].count, '1', 'se registró el cobro dos veces');
    assert.equal(
      moneyToMinor(registered.rows[0].total),
      moneyToMinor('40.00'),
      'el importe cobrado se duplicó'
    );

    const applied = await client.query<{ total: string }>(
      `SELECT COALESCE(SUM(paid_amount), 0)::text AS total
       FROM installments
       WHERE tenant_id = $1 AND loan_id = $2 AND is_active = true`,
      [fixture.tenantId, fixture.loanId]
    );
    assert.equal(
      moneyToMinor(applied.rows[0].total),
      moneyToMinor('40.00'),
      'el pago se aplicó dos veces a las cuotas'
    );
  } finally {
    if (fixture) await purgeTenant(client, fixture.tenantId);
    client.release();
    await pool.end();
  }
});

/**
 * Un préstamo sustituido deja de ser trabajo pendiente.
 *
 * Reestructurar o refinanciar cancela el préstamo de origen y crea otro en
 * su lugar, pero **no desactiva las cuotas del original**: siguen activas y
 * sin pagar. La bandeja de trabajo y el panel de inicio no filtraban por el
 * estado del préstamo, así que esas cuotas volvían a aparecer como pendientes
 * y se reclamaba una deuda ya sustituida —contada además dos veces, en el
 * préstamo viejo y en el nuevo—.
 *
 * El análisis de cartera sí filtraba. Aquí se comprueba que los tres
 * consumidores coinciden.
 */
test('PostgreSQL: las cuotas de un préstamo cancelado no son trabajo pendiente', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Fixture | null = null;
  try {
    fixture = await createFixture(client, 'Sustituido');
    await setTenant(client, fixture.tenantId);

    // Cuota vencida sobre el préstamo, todavía vivo.
    await client.query(
      `UPDATE installments SET due_date = DATE '2026-01-01'
       WHERE tenant_id = $1 AND loan_id = $2 AND installment_number = 1`,
      [fixture.tenantId, fixture.loanId]
    );

    const pendingBefore = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM installments AS installment
       JOIN loans AS loan ON loan.id = installment.loan_id
       WHERE installment.tenant_id = $1
         AND loan.status::text IN ('DISBURSED', 'ACTIVE', 'DEFAULTED')
         AND installment.is_active = true
         AND installment.status <> 'PAID'
         AND installment.due_date < DATE '2026-08-19'`,
      [fixture.tenantId]
    );
    assert.ok(
      Number(pendingBefore.rows[0].count) > 0,
      'la cuota vencida debería contar mientras el préstamo esté vivo'
    );

    // Se sustituye el préstamo, igual que hace aplicar una reestructuración.
    await client.query(
      `UPDATE loans SET status = 'CANCELED',
                        status_reason = 'Sustituido por reestructuración'
       WHERE tenant_id = $1 AND id = $2`,
      [fixture.tenantId, fixture.loanId]
    );

    // Las cuotas siguen activas: la aplicación no las desactiva.
    const stillActive = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM installments
       WHERE tenant_id = $1 AND loan_id = $2
         AND is_active = true AND status <> 'PAID'`,
      [fixture.tenantId, fixture.loanId]
    );
    assert.ok(
      Number(stillActive.rows[0].count) > 0,
      'la sustitución no desactiva las cuotas: la premisa del filtro'
    );

    // Y aun así ya no son trabajo pendiente.
    const pendingAfter = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM installments AS installment
       JOIN loans AS loan ON loan.id = installment.loan_id
       WHERE installment.tenant_id = $1
         AND loan.status::text IN ('DISBURSED', 'ACTIVE', 'DEFAULTED')
         AND installment.is_active = true
         AND installment.status <> 'PAID'
         AND installment.due_date < DATE '2026-08-19'`,
      [fixture.tenantId]
    );
    assert.equal(
      pendingAfter.rows[0].count,
      '0',
      'una deuda sustituida no puede seguir reclamándose'
    );
  } finally {
    if (fixture) await purgeTenant(client, fixture.tenantId);
    client.release();
    await pool.end();
  }
});

test('PostgreSQL: un préstamo DEFAULTED sigue consumiendo activeLoans', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Fixture | null = null;
  try {
    fixture = await createFixture(client, 'Defaulted cupo');
    await setTenant(client, fixture.tenantId);
    await client.query(
      `UPDATE loans SET status='DEFAULTED'
        WHERE tenant_id=$1 AND id=$2`,
      [fixture.tenantId,fixture.loanId]
    );
    const live=await client.query<{total:number}>(
      `SELECT count(*)::int AS total FROM loans
        WHERE tenant_id=$1
          AND status IN ('DISBURSED','ACTIVE','DEFAULTED')`,
      [fixture.tenantId]
    );
    assert.equal(live.rows[0].total,1);
    await client.query(
      `UPDATE loans SET status='PAID'
        WHERE tenant_id=$1 AND id=$2`,
      [fixture.tenantId,fixture.loanId]
    );
    const closed=await client.query<{total:number}>(
      `SELECT count(*)::int AS total FROM loans
        WHERE tenant_id=$1
          AND status IN ('DISBURSED','ACTIVE','DEFAULTED')`,
      [fixture.tenantId]
    );
    assert.equal(closed.rows[0].total,0);
  } finally {
    if (fixture) await purgeTenant(client,fixture.tenantId);
    client.release();
    await pool.end();
  }
});

/**
 * El filtro debe estar en el código, no solo en esta prueba.
 *
 * Se comprueba sobre el SQL que cada consulta emite de verdad, no sobre el
 * texto del archivo: el alcance se arma con fragmentos compartidos, así que
 * contar apariciones en el código fuente diría «uno» cuando las consultas
 * afectadas son tres. Lo que importa es lo que llega a PostgreSQL.
 */
test('la bandeja y el panel filtran por préstamo vivo', async () => {
  const emitted: string[] = [];
  const spy = {
    query(text: string) {
      emitted.push(text);
      return Promise.resolve({ rows: [] });
    }
  } as unknown as PoolClient;
  const scope = {
    tenantId: randomUUID(),
    branchId: null,
    allowedBranchIds: [],
    userId: randomUUID(),
    operationalDate: '2026-08-19',
    mineOnly: false,
    limitPerGroup: 20
  };
  // Cuotas vencidas, cuotas próximas y promesas incumplidas.
  await inbox.overdueInstallments(spy, scope);
  await inbox.upcomingInstallments(spy, scope);
  await inbox.brokenPromises(spy, scope);
  assert.equal(emitted.length, 3);
  for (const sql of emitted) {
    assert.match(
      sql,
      /IN \('DISBURSED', 'ACTIVE', 'DEFAULTED'\)/,
      'falta el filtro de préstamo vivo en una consulta de la bandeja'
    );
  }
  // El panel: cuotas vencidas, próximas y las dos ventanas de promesas.
  const counters: string[] = [];
  const counterSpy = {
    query(text: string) {
      counters.push(text);
      return Promise.resolve({ rows: [{}] });
    }
  } as unknown as PoolClient;
  await operations.pendingWork(counterSpy, {
    tenantId: scope.tenantId,
    branchId: null,
    allowedBranchIds: [],
    userId: scope.userId,
    operationalDate: scope.operationalDate
  });
  assert.equal(counters.length, 1);
  assert.equal(
    counters[0]!.match(/IN \('DISBURSED', 'ACTIVE', 'DEFAULTED'\)/g)?.length,
    4,
    'faltan filtros de préstamo vivo en los contadores del panel'
  );
});

/**
 * Los contadores del panel tampoco pueden volver a materializar la cartera.
 *
 * `visible_loans` se consultaba siete veces, así que PostgreSQL copiaba los
 * 30 000 préstamos a disco y los recorría entero siete veces: 268 ms para
 * pintar unas cifras. Sin el `WITH`, cada contador entra por su índice.
 */
test('los contadores del panel no materializan la cartera', async () => {
  let sql = '';
  const spy = {
    query(text: string) {
      sql = text;
      return Promise.resolve({ rows: [{}] });
    }
  } as unknown as PoolClient;
  await operations.pendingWork(spy, {
    tenantId: randomUUID(),
    branchId: null,
    allowedBranchIds: [],
    userId: randomUUID(),
    operationalDate: '2026-08-19'
  });
  assert.doesNotMatch(sql, /visible_loans/, 'volvió la tabla derivada de préstamos');
  assert.doesNotMatch(sql, /visible_clients/, 'volvió la tabla derivada de clientes');
});

/**
 * El alcance no puede volver a esconderse tras una tabla derivada.
 *
 * Cuando las constantes vivían en un `WITH scope AS (...)`, el planificador
 * dejaba de ver que `due_date < $4` recorta el índice y empezaba por los
 * préstamos: 130 234 filas intermedias y 517 ms para devolver 20. Con los
 * parámetros a la vista son 10 ms. La consulta debe partir de la cuota.
 */
test('la bandeja parte de las cuotas, no de los préstamos', async () => {
  let sql = '';
  const spy = {
    query(text: string) {
      sql = text;
      return Promise.resolve({ rows: [] });
    }
  } as unknown as PoolClient;
  await inbox.overdueInstallments(spy, {
    tenantId: randomUUID(),
    branchId: null,
    allowedBranchIds: [],
    userId: randomUUID(),
    operationalDate: '2026-08-19',
    mineOnly: false,
    limitPerGroup: 20
  });
  assert.doesNotMatch(sql, /WITH\s+scope/i, 'el alcance volvió a un CTE');
  assert.match(sql, /FROM installments i/, 'la consulta debe partir de la cuota');
  assert.match(sql, /i\.due_date < \$4::date/, 'el filtro de fecha debe ver el parámetro');
});

/**
 * Registrar y anular a la vez sobre el mismo préstamo.
 *
 * Los dos caminos bloquean el préstamo —`FOR UPDATE` en el registro,
 * `FOR UPDATE OF p, l` en la anulación—, así que uno espera al otro. Lo que
 * no puede pasar es que el préstamo quede con las cuotas y el saldo
 * descuadrados por haberse cruzado a mitad.
 */
test('PostgreSQL: registrar y anular a la vez deja las cuentas cuadradas', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Fixture | null = null;
  try {
    fixture = await createFixture(client, 'Carrera');

    // Primer cobro, ya confirmado.
    const first = await invoke(
      authRequest(fixture, paymentBody(fixture, 60, randomUUID()))
    );
    assert.equal(first.status, 201, JSON.stringify(first.body));

    // Anular ese cobro mientras entra otro nuevo, a la vez.
    const voidRequest = authRequest(fixture, {});
    (voidRequest as any).params = { id: first.body.id };
    (voidRequest as any).body = { reason: 'Anulación de prueba concurrente' };

    const [voided, second] = await Promise.allSettled([
      invokeVoid(voidRequest),
      invoke(authRequest(fixture, paymentBody(fixture, 25, randomUUID())))
    ]);

    await setTenant(client, fixture.tenantId);
    const confirmed = await client.query<{ total: string }>(
      `SELECT COALESCE(SUM(amount), 0)::text AS total
       FROM payments
       WHERE tenant_id = $1 AND loan_id = $2 AND status = 'CONFIRMED'`,
      [fixture.tenantId, fixture.loanId]
    );
    const applied = await client.query<{ total: string }>(
      `SELECT COALESCE(SUM(paid_amount), 0)::text AS total
       FROM installments
       WHERE tenant_id = $1 AND loan_id = $2 AND is_active = true`,
      [fixture.tenantId, fixture.loanId]
    );

    // Invariante: lo aplicado a cuotas iguala lo confirmado, se haya
    // resuelto la carrera como se haya resuelto.
    assert.equal(
      moneyToMinor(applied.rows[0].total),
      moneyToMinor(confirmed.rows[0].total),
      `descuadre tras la carrera: aplicado ${applied.rows[0].total}, `
      + `confirmado ${confirmed.rows[0].total} `
      + `(anulación: ${voided.status}, segundo cobro: ${second.status})`
    );

    const overpaid = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM installments
       WHERE tenant_id = $1 AND loan_id = $2
         AND is_active = true AND (paid_amount > total_amount OR paid_amount < 0)`,
      [fixture.tenantId, fixture.loanId]
    );
    assert.equal(overpaid.rows[0].count, '0', 'cuota sobrepagada o negativa');
  } finally {
    if (fixture) await purgeTenant(client, fixture.tenantId);
    client.release();
    await pool.end();
  }
});

/*
 * La fecha del cobro la pone el servidor.
 *
 * Antes venía en el cuerpo: quien registraba podía escribir el año pasado y el
 * recibo salía con esa fecha. Un instante que puede escribirse no prueba
 * cuándo se recibió el dinero, y rompe el recibo, la conciliación y la
 * auditoría a la vez.
 */
test('PostgreSQL: una fecha escrita en la petición no llega al pago', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Fixture | null = null;
  try {
    fixture = await createFixture(client, 'FechaServidor');
    const antes = Date.now();
    const respuesta = await invoke(authRequest(fixture, {
      ...paymentBody(fixture, 25, randomUUID()),
      // Un año y medio atrás: si se aceptara, el recibo lo diría.
      paymentDate: '2019-01-15T03:00:00.000Z'
    }));
    assert.equal(respuesta.status, 201, JSON.stringify(respuesta.body));

    await setTenant(client, fixture.tenantId);
    const guardado = await client.query<{
      paymentDate: string; operationalDate: string; sameDay: boolean;
    }>(
      `SELECT payment_date::text AS "paymentDate",
              operational_date::text AS "operationalDate",
              (payment_date >= $3::timestamptz - interval '5 minutes'
               AND payment_date <= CURRENT_TIMESTAMP + interval '5 minutes')
                AS "sameDay"
         FROM payments
        WHERE tenant_id = $1 AND loan_id = $2
        ORDER BY created_at DESC LIMIT 1`,
      [fixture.tenantId, fixture.loanId, new Date(antes).toISOString()]
    );
    const fila = guardado.rows[0]!;
    assert.equal(fila.sameDay, true, `payment_date fuera de rango: ${fila.paymentDate}`);
    assert.ok(
      !fila.paymentDate.startsWith('2019'),
      'la fecha escrita en la petición llegó al pago'
    );

    // El recibo cuenta lo mismo que la tabla: no hay dos versiones del hecho.
    const recibo = await client.query<{ paymentDate: string }>(
      `SELECT (snapshot->>'paymentDate') AS "paymentDate"
         FROM payment_receipts receipt
         JOIN payments p ON p.tenant_id = receipt.tenant_id
          AND p.id = receipt.payment_id
        WHERE receipt.tenant_id = $1 AND p.loan_id = $2
        ORDER BY receipt.generated_at DESC LIMIT 1`,
      [fixture.tenantId, fixture.loanId]
    );
    if (recibo.rows.length) {
      assert.ok(
        !recibo.rows[0]!.paymentDate.startsWith('2019'),
        'el recibo se emitió con la fecha escrita en la petición'
      );
    }
  } finally {
    if (fixture) await purgeTenant(client, fixture.tenantId);
    client.release();
    await pool.end();
  }
});

/*
 * Reintentar el mismo cobro sigue devolviendo el pago ya registrado.
 *
 * La huella de la petición dejó de incluir la fecha justo por esto: como
 * ahora la pone el servidor, dos intentos separados por segundos habrían
 * producido huellas distintas y el reintento se habría rechazado como
 * conflicto en lugar de responder con el pago que ya existe.
 */
test('PostgreSQL: el reintento con la misma clave no choca por la fecha', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Fixture | null = null;
  try {
    fixture = await createFixture(client, 'ReintentoFecha');
    const clave = randomUUID();
    const cuerpo = paymentBody(fixture, 25, clave);
    const primero = await invoke(authRequest(fixture, cuerpo));
    assert.equal(primero.status, 201, JSON.stringify(primero.body));
    const segundo = await invoke(authRequest(fixture, cuerpo));
    assert.ok(
      [200, 201].includes(segundo.status),
      `respuesta inesperada: ${segundo.status} ${JSON.stringify(segundo.body)}`
    );
    // El mismo pago, no uno nuevo: el reintento no puede cobrar dos veces.
    assert.equal(segundo.body.id, primero.body.id);

    await setTenant(client, fixture.tenantId);
    const cuenta = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM payments
        WHERE tenant_id = $1 AND loan_id = $2 AND status = 'CONFIRMED'`,
      [fixture.tenantId, fixture.loanId]
    );
    assert.equal(cuenta.rows[0]!.count, '1');
  } finally {
    if (fixture) await purgeTenant(client, fixture.tenantId);
    client.release();
    await pool.end();
  }
});

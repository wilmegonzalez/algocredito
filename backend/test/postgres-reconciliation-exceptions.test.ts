import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, RequestHandler, Response } from 'express';
import { seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { purgeAsOwner } from './helpers/owner-cleanup.js';
import { useCashRecognition } from './helpers/accounting-policy.js';

/*
 * Excepciones de conciliación y cobros duplicados — PostgreSQL real, handlers
 * reales y cobros registrados por el servicio de pagos.
 *
 * - Detalle de la excepción: cobro, recibo, reversos que pueden resolverla e
 *   historial con quién investigó, cambió y resolvió.
 * - Notas de investigación sin cambiar estado ni importes.
 * - Resolver exige una referencia real (reverso o asiento de la empresa).
 * - Concurrencia optimista: no se pisa la decisión de otra persona.
 * - Nombres de clientes solo con `clients.view`; moneda del préstamo.
 * - Posibles cobros duplicados: señal de solo lectura, con alcance.
 * Nada de esto mueve dinero: cobros, reversos y asientos quedan iguales.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

type Outcome = { status: number; body: any };

function call(handler: RequestHandler, req: Request): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    let status = 200;
    const res = {
      status(value: number) { status = value; return res; },
      json(body: unknown) { resolve({ status, body }); return res; },
      send(body: unknown) { resolve({ status, body }); return res; },
      setHeader() { return res; }
    } as unknown as Response;
    void Promise.resolve(handler(req, res, (error?: any) => (error
      ? (typeof error?.status === 'number' ? resolve({ status: error.status, body: error }) : reject(error))
      : resolve({ status, body: undefined }))));
  });
}

test('PostgreSQL: excepciones de conciliación, historial y cobros duplicados', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const reconciliation = await import('../src/modules/reconciliation/reconciliation.controller.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { postPaymentVoid } = await import('../src/modules/payments/payment-void.service.js');

  let f!: CashFixture;
  let other!: CashFixture;
  let north = '';
  let loanId = '';
  let loanNumber = '';
  let findingId = '';
  const membership: Record<string, string> = {};
  const setup = await pool.connect();
  try {
    f = await seedCashTenant(setup, { label: 'Excepciones' });
    other = await seedCashTenant(setup, { label: 'Excepciones otra' });
    for (const fixture of [f, other]) await useCashRecognition(setup, fixture.tenantId, fixture.ownerId);
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    north = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, currency, timezone, is_main, status)
       SELECT tenant_id, 'NORTE', 'Norte', currency, timezone, false, 'ACTIVE' FROM branches WHERE id = $1 RETURNING id`,
      [f.branchId])).rows[0].id;
    for (const row of (await setup.query('SELECT id, user_id FROM memberships WHERE tenant_id = $1', [f.tenantId])).rows) {
      membership[row.user_id] = row.id;
    }
    const clientId = randomUUID();
    await setup.query(
      `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at,
         approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1,$2,'Clienta','Excepción','8095550101',$3,$3,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$4,'{}'::jsonb,$5,$5)`,
      [clientId, f.tenantId, f.ownerId, f.policyVersionId, f.branchId]);
    loanId = randomUUID();
    loanNumber = `PG-EXC-${randomUUID().slice(0, 6).toUpperCase()}`;
    await setup.query(
      `INSERT INTO loans (id, tenant_id, client_id, loan_number, principal, annual_interest_rate, installment_count,
         frequency, disbursement_date, first_payment_date, planned_first_payment_date, total_interest, total_payable,
         status, created_by, currency, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1,$2,$3,$4,200.00,12.0000,2,'MONTHLY',DATE '2026-07-01',DATE '2026-08-01',DATE '2026-08-01',
               20.00,220.00,'ACTIVE',$5,'DOP',$6,'{}'::jsonb,$7,$7)`,
      [loanId, f.tenantId, clientId, loanNumber, f.ownerId, f.policyVersionId, f.branchId]);
    await setup.query(
      `INSERT INTO installments (tenant_id, loan_id, installment_number, due_date, principal_amount, interest_amount,
         total_amount, paid_amount, balance_after, status)
       VALUES ($1,$2,1,DATE '2026-08-01',100.00,10.00,110.00,0,110.00,'PENDING'),
              ($1,$2,2,DATE '2026-09-01',100.00,10.00,110.00,0,0.00,'PENDING')`,
      [f.tenantId, loanId]);
  } finally {
    setup.release();
  }

  t.after(async () => {
    try {
      await purgeAsOwner(pool, [f.tenantId, other.tenantId],
        [f.ownerId, f.officerId, f.cashierId, other.ownerId, other.officerId, other.cashierId]);
    } finally { await pool.end(); }
  });

  const companyContext = { ...f.branchContext, allowedBranchIds: [f.branchId, north] };
  const northOnly = { ...f.branchContext, mode: 'ALL' as const, branchId: null, canViewAll: false, allowedBranchIds: [north] };
  const as = (userId: string, permissions: string[], options: {
    params?: Record<string, string>; query?: Record<string, unknown>; body?: unknown;
    context?: typeof companyContext; owner?: boolean;
  } = {}) => ({
    auth: {
      tenantId: f.tenantId, userId, membershipId: membership[userId],
      role: options.owner ? 'OWNER' : 'CUSTOM', roleCode: options.owner ? 'OWNER' : 'CUSTOM', permissions,
      sessionId: randomUUID(), authVersion: 1, cnf: { jkt: 'integration-test' }
    },
    branchContext: options.context ?? companyContext,
    params: options.params ?? {}, query: options.query ?? {}, body: options.body ?? {}, headers: {},
    get: () => undefined
  }) as unknown as Request;
  const run = <T>(work: () => Promise<T>, context = companyContext) => withBranch({ ...f, branchContext: context }, work);
  const owner = (body: Record<string, unknown>, params: Record<string, string> = {}) => ({
    ...(as(f.ownerId, ['*'], { body, params, owner: true }) as object),
    branchContext: { ...f.branchContext, mode: 'BRANCH', branchId: f.branchId }
  }) as unknown as Request;

  const REVIEWER = ['reconciliation.view', 'reconciliation.review', 'payments.view'];
  const ledger = async () => (await withTenant(f.tenantId, (c) => c.query(
    `SELECT (SELECT count(*) FROM payments WHERE tenant_id=$1)::int AS payments,
            (SELECT count(*) FROM payments WHERE tenant_id=$1 AND status='VOIDED')::int AS voided,
            (SELECT count(*) FROM financial_reversals WHERE tenant_id=$1)::int AS reversals,
            (SELECT count(*) FROM accounting_journal_lines WHERE tenant_id=$1)::int AS lines,
            (SELECT coalesce(sum(paid_amount),0)::text FROM installments WHERE tenant_id=$1) AS paid`,
    [f.tenantId]))).rows[0];

  // Dos cobros iguales del mismo préstamo, uno tras otro: un posible duplicado.
  const paymentIds: string[] = [];
  await t.test('0. dos cobros iguales registrados por el servicio de pagos', async () => {
    for (let index = 0; index < 2; index += 1) {
      const outcome = await run(() => call(postPayments as RequestHandler, owner({
        loanId, amount: 50, paymentDate: '2026-09-11T14:00:00.000Z', method: 'TRANSFER',
        paymentType: 'INSTALLMENT', collectorIsRecorder: true, reference: 'TRX-DUP-1', idempotencyKey: randomUUID()
      })));
      assert.equal(outcome.status, 201, JSON.stringify(outcome.body));
      paymentIds.push(outcome.body.id ?? outcome.body.payment?.id);
    }
    findingId = (await withTenant(f.tenantId, (c) => c.query(
      `INSERT INTO financial_reconciliation_findings (tenant_id, branch_id, client_id, loan_id, payment_id, finding_type,
         severity, expected_amount, found_amount, difference_amount, detail, operational_date, fingerprint)
       SELECT $1, $2, client_id, id, $3, 'ALLOCATION_SUM_MISMATCH', 'CRITICAL', 50, 40, -10, '{}'::jsonb, CURRENT_DATE, $4
         FROM loans WHERE tenant_id = $1 AND id = $5 RETURNING id`,
      [f.tenantId, f.branchId, paymentIds[0], `exc-${randomUUID()}`, loanId]))).rows[0].id;
  });

  await t.test('1. listado: búsqueda por préstamo, moneda y nombre solo con clients.view', async () => {
    const withoutClients = await run(() => call(reconciliation.getFindings,
      as(f.officerId, REVIEWER, { query: { q: loanNumber } })));
    assert.equal(withoutClients.status, 200);
    assert.deepEqual(withoutClients.body.items.map((item: any) => item.id), [findingId]);
    assert.equal(withoutClients.body.items[0].currency, 'DOP');
    assert.equal(withoutClients.body.items[0].clientName, null, 'sin clients.view no hay nombre');
    const byName = await run(() => call(reconciliation.getFindings,
      as(f.officerId, REVIEWER, { query: { q: 'Clienta Excepción' } })));
    assert.equal(byName.body.items.length, 0, 'sin clients.view no se busca por nombre');
    const withClients = await run(() => call(reconciliation.getFindings,
      as(f.officerId, [...REVIEWER, 'clients.view'], { query: { q: 'Clienta Excepción' } })));
    assert.equal(withClients.body.items[0].clientName, 'Clienta Excepción');
    const byStatus = await run(() => call(reconciliation.getFindings,
      as(f.officerId, REVIEWER, { query: { reviewStatus: 'RESOLVED', q: loanNumber } })));
    assert.equal(byStatus.body.items.length, 0);
  });

  await t.test('2. detalle: cobro, recibo e historial; fuera de alcance no existe', async () => {
    const detail = await run(() => call(reconciliation.getFinding,
      as(f.officerId, REVIEWER, { params: { findingId } })));
    assert.equal(detail.status, 200, JSON.stringify(detail.body));
    assert.equal(detail.body.payment.id, paymentIds[0]);
    assert.ok(detail.body.payment.receiptNumber);
    assert.equal(detail.body.payment.method, 'TRANSFER');
    assert.deepEqual(detail.body.history, []);
    assert.deepEqual(detail.body.resolutionCandidates, []);
    const noPayments = await run(() => call(reconciliation.getFinding,
      as(f.officerId, ['reconciliation.view'], { params: { findingId } })));
    assert.equal(noPayments.body.payment, null, 'sin payments.view no se ve el cobro');
    const outside = await run(() => call(reconciliation.getFinding,
      as(f.officerId, REVIEWER, { params: { findingId }, context: northOnly })), northOnly);
    assert.equal(outside.status, 404);
  });

  let investigatorNote = '';
  await t.test('3. nota de investigación: queda en el historial sin cambiar estado ni importes', async () => {
    const before = await ledger();
    investigatorNote = 'Se pidió al banco el extracto del día';
    const noted = await run(() => call(reconciliation.postFindingNote,
      as(f.officerId, REVIEWER, { params: { findingId }, body: { notes: investigatorNote, expectedStatus: 'PENDING_REVIEW' } })));
    assert.equal(noted.status, 201, JSON.stringify(noted.body));
    assert.equal(noted.body.reviewStatus, 'PENDING_REVIEW');
    const stale = await run(() => call(reconciliation.postFindingNote,
      as(f.officerId, REVIEWER, { params: { findingId }, body: { notes: 'Otra nota', expectedStatus: 'RESOLVED' } })));
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'FINDING_STALE');
    assert.deepEqual(await ledger(), before);
  });

  await t.test('4. resolver exige un reverso o asiento real; el historial guarda cada paso', async () => {
    const before = await ledger();
    const investigating = await run(() => call(reconciliation.postFindingReview, as(f.officerId, REVIEWER, {
      params: { findingId }, body: { reviewStatus: 'UNDER_REVIEW', notes: 'Investigando', expectedStatus: 'PENDING_REVIEW' }
    })));
    assert.equal(investigating.status, 200, JSON.stringify(investigating.body));
    const fake = await run(() => call(reconciliation.postFindingReview, as(f.ownerId, REVIEWER, {
      params: { findingId }, owner: true,
      body: { reviewStatus: 'RESOLVED', notes: 'Resuelto con nada', resolutionReference: randomUUID() }
    })));
    assert.equal(fake.status, 422);
    assert.equal(fake.body.code, 'FINDING_RESOLUTION_REFERENCE_NOT_FOUND');
    assert.deepEqual(await ledger(), before, 'consultar y revisar no mueven dinero');

    // El cobro duplicado se anula por su flujo, con su permiso y motivo.
    const voided = await run(() => call(postPaymentVoid as RequestHandler,
      owner({ reason: 'Cobro registrado dos veces' }, { id: paymentIds[1]! })));
    assert.equal(voided.status, 200, JSON.stringify(voided.body));
    const detail = await run(() => call(reconciliation.getFinding, as(f.officerId, REVIEWER, { params: { findingId } })));
    const candidate = detail.body.resolutionCandidates[0];
    assert.ok(candidate, 'el reverso del préstamo aparece como posible resolución');
    assert.equal(candidate.kind, 'REVERSAL');
    assert.match(candidate.label, /Anulación del cobro/);

    const otherTenantReversal = await withTenant(other.tenantId, (c) => c.query(
      `INSERT INTO financial_reversals (tenant_id, operation_type, operation_id, compensating_reference, reason,
         previous_snapshot, resulting_snapshot, reversed_by)
       VALUES ($1,'OTHER',$2,$3,'Reverso ajeno','{}'::jsonb,'{}'::jsonb,$4) RETURNING id`,
      [other.tenantId, randomUUID(), `ajeno-${randomUUID()}`, other.ownerId]));
    const foreign = await run(() => call(reconciliation.postFindingReview, as(f.ownerId, REVIEWER, {
      params: { findingId }, owner: true,
      body: { reviewStatus: 'RESOLVED', notes: 'Con un reverso ajeno', resolutionReference: otherTenantReversal.rows[0].id }
    })));
    assert.equal(foreign.status, 422, 'un reverso de otra empresa no resuelve');

    const resolved = await run(() => call(reconciliation.postFindingReview, as(f.ownerId, REVIEWER, {
      params: { findingId }, owner: true,
      body: { reviewStatus: 'RESOLVED', notes: 'Duplicado anulado', resolutionReference: candidate.id, expectedStatus: 'UNDER_REVIEW' }
    })));
    assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
    const final = await run(() => call(reconciliation.getFinding, as(f.officerId, REVIEWER, { params: { findingId } })));
    assert.equal(final.body.reviewStatus, 'RESOLVED');
    assert.equal(final.body.resolution.id, candidate.id);
    const steps = final.body.history.map((entry: any) => [entry.action, entry.to ?? null]);
    assert.deepEqual(steps, [
      ['RECONCILIATION_FINDING_NOTED', null],
      ['RECONCILIATION_FINDING_REVIEWED', 'UNDER_REVIEW'],
      ['RECONCILIATION_FINDING_REVIEWED', 'RESOLVED']
    ]);
    assert.equal(final.body.history[0].notes, investigatorNote);
    assert.ok(final.body.history.every((entry: any) => entry.actorName), 'cada paso tiene autor');
    assert.notEqual(final.body.history[1].actorName, final.body.history[2].actorName, 'investigó uno, resolvió otro');
  });

  await t.test('5. dos personas a la vez: la segunda no pisa la primera', async () => {
    await run(() => call(reconciliation.postFindingReview, as(f.ownerId, REVIEWER, {
      params: { findingId }, owner: true, body: { reviewStatus: 'UNDER_REVIEW', notes: 'Reabrir para revisar' }
    })));
    const [first, second] = await Promise.all([
      run(() => call(reconciliation.postFindingReview, as(f.officerId, REVIEWER, {
        params: { findingId }, body: { reviewStatus: 'ACCEPTED', notes: 'Se acepta la diferencia', expectedStatus: 'UNDER_REVIEW' }
      }))),
      run(() => call(reconciliation.postFindingReview, as(f.ownerId, REVIEWER, {
        params: { findingId }, owner: true,
        body: { reviewStatus: 'FALSE_POSITIVE', notes: 'No es una diferencia', expectedStatus: 'UNDER_REVIEW' }
      })))
    ]);
    const statuses = [first.status, second.status].sort();
    assert.deepEqual(statuses, [200, 409], JSON.stringify([first.body, second.body]));
    assert.equal([first, second].find((o) => o.status === 409)!.body.code, 'FINDING_STALE');
  });

  await t.test('6. posibles duplicados: señal de solo lectura, con alcance', async () => {
    // Con el segundo anulado ya no hay par.
    const after = await run(() => call(reconciliation.getDuplicatePayments, as(f.officerId, REVIEWER, {})));
    assert.equal(after.status, 200);
    assert.equal(after.body.items.length, 0);
    // Un tercer cobro igual vuelve a formar un par con el primero.
    const again = await run(() => call(postPayments as RequestHandler, owner({
      loanId, amount: 50, paymentDate: '2026-09-11T14:05:00.000Z', method: 'TRANSFER',
      paymentType: 'INSTALLMENT', collectorIsRecorder: true, reference: 'TRX-DUP-1', idempotencyKey: randomUUID()
    })));
    assert.equal(again.status, 201, JSON.stringify(again.body));
    const before = await ledger();
    const listed = await run(() => call(reconciliation.getDuplicatePayments, as(f.officerId, REVIEWER, {})));
    assert.equal(listed.body.items.length, 1);
    const pair = listed.body.items[0];
    assert.equal(pair.firstId, paymentIds[0]);
    assert.equal(pair.loanNumber, loanNumber);
    assert.equal(pair.sameReference, true);
    assert.equal(pair.clientName, null, 'sin clients.view no hay nombre');
    assert.deepEqual(await ledger(), before, 'listar no anula ni ajusta nada');
    const narrow = await run(() => call(reconciliation.getDuplicatePayments,
      as(f.officerId, REVIEWER, { query: { windowMinutes: '1', from: '2000-01-01', to: '2000-01-02' } })));
    assert.equal(narrow.body.items.length, 0);
    const otherBranch = await run(() => call(reconciliation.getDuplicatePayments,
      as(f.officerId, REVIEWER, { context: northOnly })), northOnly);
    assert.equal(otherBranch.body.items.length, 0, 'otra sucursal no ve los cobros de esta');
    const assigned = await run(() => call(reconciliation.getDuplicatePayments,
      as(f.officerId, [...REVIEWER, 'portfolio.assigned'], {})));
    assert.equal(assigned.body.items.length, 0, 'cartera asignada: el préstamo no es suyo');
    const noPayments = await run(() => call(reconciliation.getDuplicatePayments,
      as(f.officerId, ['reconciliation.view'], {})));
    assert.equal(noPayments.status, 403);
    // El manejador global convierte la validación en 400; aquí llega el ZodError.
    await assert.rejects(run(() => call(reconciliation.getDuplicatePayments,
      as(f.officerId, REVIEWER, { query: { from: '2026-02-01', to: '2026-01-01' } }))),
      (error: any) => error?.name === 'ZodError');
  });

  await t.test('7. otra empresa: ni la excepción ni los cobros existen', async () => {
    const foreignRequest = {
      ...(as(other.ownerId, ['*'], { params: { findingId }, owner: true }) as object),
      auth: { tenantId: other.tenantId, userId: other.ownerId, role: 'OWNER', roleCode: 'OWNER', permissions: ['*'] },
      branchContext: other.branchContext
    } as unknown as Request;
    const detail = await withBranch(other, () => call(reconciliation.getFinding, foreignRequest));
    assert.equal(detail.status, 404);
    const duplicates = await withBranch(other, () => call(reconciliation.getDuplicatePayments,
      { ...(foreignRequest as object), params: {}, query: {} } as unknown as Request));
    assert.equal(duplicates.body.items.length, 0);
  });
});

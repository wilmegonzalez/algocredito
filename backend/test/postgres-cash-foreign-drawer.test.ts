import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, Response } from 'express';
import { purgeTenant } from './helpers/purge-tenant.js';
import { fakeRequest, note, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';

/**
 * D-6: el efectivo entra y sale de una caja solo por quien responde por ella.
 *
 * Registrar en la caja de otro dejaba a ese cajero respondiendo en su arqueo por
 * dinero que no recibió ni entregó. Corregir sigue siendo posible para quien
 * tiene el permiso: reverso de movimiento, ajuste formal y anulación de cobro.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: nadie registra efectivo en la caja de otra persona', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const cashRepository = await import('../src/modules/cash/cash.repository.js');
  const denominations = await import('../src/modules/cash/cash-denomination.repository.js');
  const cashService = await import('../src/modules/cash/cash.service.js');
  const deliveryService = await import('../src/modules/cash/cash-fund-delivery.service.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { postPaymentVoid } = await import('../src/modules/payments/payment-void.service.js');
  const { postLoanDisbursement } = await import('../src/modules/loans/loans.service.js');

  let f: CashFixture;
  let clientId: string;
  let loanId: string;
  let disbursableLoanId: string;
  const setup = await pool.connect();
  try {
    f = await seedCashTenant(setup, { label: 'CajaAjena' });
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    await setup.query(
      `UPDATE organizations SET require_identity_document_for_disbursement = false,
         require_signed_contract_for_disbursement = false, require_signed_contract_copy_for_disbursement = false
       WHERE id = $1`, [f.tenantId]
    );
    await setup.query(
      `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
       SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days' FROM plans WHERE code = 'ESSENTIAL'`, [f.tenantId]
    );
    clientId = randomUUID();
    await setup.query(
      `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at,
         approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1,$2,'Ana','Mena','8095550199',$3,$3,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$4,'{}'::jsonb,$5,$5)`,
      [clientId, f.tenantId, f.ownerId, f.policyVersionId, f.branchId]
    );
    loanId = randomUUID();
    await setup.query(
      `INSERT INTO loans (id, tenant_id, client_id, loan_number, principal, annual_interest_rate, installment_count, frequency,
         disbursement_date, first_payment_date, planned_first_payment_date, total_interest, total_payable, status, created_by,
         currency, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1,$2,$3,$4,20000,12,2,'MONTHLY',DATE '2026-07-01',DATE '2026-08-01',DATE '2026-08-01',200,20200,'ACTIVE',$5,
         'DOP',$6,'{}'::jsonb,$7,$7)`,
      [loanId, f.tenantId, clientId, `PG-AJE-${randomUUID().slice(0, 6)}`, f.ownerId, f.policyVersionId, f.branchId]
    );
    await setup.query(
      `INSERT INTO installments (tenant_id, loan_id, installment_number, due_date, principal_amount, interest_amount, total_amount, paid_amount, balance_after, status)
       VALUES ($1,$2,1,DATE '2026-08-01',10000,100,10100,0,10100,'PENDING'), ($1,$2,2,DATE '2026-09-01',10000,100,10100,0,0,'PENDING')`,
      [f.tenantId, loanId]
    );
    disbursableLoanId = randomUUID();
    await setup.query(
      `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate, installment_count, frequency,
         planned_first_payment_date, total_interest, total_payable, status, created_by, approved_at, approved_by,
         policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1,$2,$3,$4,'DOP',2000,12,2,'MONTHLY',
         ((CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date + interval '1 month')::date,
         20,2020,'READY_FOR_DISBURSEMENT',$5,CURRENT_TIMESTAMP,$5,$6,'{}'::jsonb,$7,$7)`,
      [disbursableLoanId, f.tenantId, clientId, `PG-AJD-${randomUUID().slice(0, 6)}`, f.ownerId, f.policyVersionId, f.branchId]
    );
  } finally {
    setup.release();
  }
  t.after(async () => {
    const cleanup = await pool.connect();
    try { await purgeTenant(cleanup, f.tenantId); } finally { cleanup.release(); }
  });

  const q = (sql: string, params: unknown[] = []) => withTenant(f.tenantId, (client) => client.query(sql, params));
  const today = async () => (await q(`SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date::text AS d`)).rows[0].d as string;

  const REVIEW = ['cash.view', 'cash.sessions.review', 'cash.movements.create', 'cash.sessions.operate', 'payments.create', 'payments.view', 'loans.view', 'clients.view'];
  const BYPASS = ['cash.view', 'cash.reconciliation.bypass', 'payments.create', 'payments.view', 'loans.view', 'clients.view'];
  const TELLER = ['cash.view', 'cash.sessions.operate', 'cash.movements.create', 'payments.create', 'payments.view', 'loans.view', 'clients.view'];
  const reviewerId = f.officerId;
  type Who = { userId: string; role: 'OWNER' | 'CUSTOM'; permissions: string[] };
  const OWNER: Who = { userId: f.ownerId, role: 'OWNER', permissions: ['*'] };
  const REVIEWER: Who = { userId: reviewerId, role: 'CUSTOM', permissions: REVIEW };
  const BYPASSER: Who = { userId: reviewerId, role: 'CUSTOM', permissions: BYPASS };
  const CASHIER: Who = { userId: f.cashierId, role: 'CUSTOM', permissions: TELLER };

  const handlerRequest = (who: Who, body: Record<string, unknown>, params: Record<string, string> = {}, key?: string): Request => ({
    query: {}, params, body, headers: {},
    get: (name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined,
    auth: {
      userId: who.userId, tenantId: f.tenantId, membershipId: randomUUID(), sessionId: randomUUID(), role: who.role, roleId: randomUUID(),
      roleCode: who.role, roleName: who.role, permissions: who.permissions, authVersion: 1, requiresPasswordChange: false,
      email: 'caja@example.test', sessionDurationMinutes: 240, cnf: { jkt: 'integration-test' }
    },
    branchContext: { ...f.branchContext, mode: 'BRANCH', branchId: f.branchId }
  }) as unknown as Request;
  const invoke = async (handler: (req: Request, res: Response, next: (error?: unknown) => void) => unknown, req: Request) => {
    let status = 200; let body: any; let failure: unknown;
    const res = { status(value: number) { status = value; return this; }, json(value: unknown) { body = value; return this; } } as unknown as Response;
    await handler(req, res, (error?: unknown) => { failure = error; });
    if (failure) throw failure;
    return { status, body };
  };
  const service = (who: Who, body: unknown, params: Record<string, string> = {}) =>
    fakeRequest(f, who.userId, { role: who.role, permissions: who.permissions, body, params });
  const rejectsWith = (work: Promise<unknown>, status: number, code: string) =>
    assert.rejects(work, (error: any) => error?.status === status && error?.code === code, `esperaba ${status} ${code}`);

  const openDrawer = async (responsible: string, code: string) => {
    const registerId = randomUUID(); const date = await today();
    await q(`INSERT INTO cash_registers(id,tenant_id,branch_id,code,name,currency) VALUES($1,$2,$3,$4,$4,'DOP')`, [registerId, f.tenantId, f.branchId, code]);
    return withBranch(f, () => withTenant(f.tenantId, async (client) => {
      const session = await cashRepository.openSession(client, {
        tenantId: f.tenantId, branchId: f.branchId, registerId, actorId: f.ownerId, responsibleUserId: responsible, currency: f.currency,
        operationalDate: date, openingAmount: 20000, idempotencyKey: randomUUID(), sessionCode: `CAJ-${randomUUID().slice(0, 8).toUpperCase()}`
      });
      await denominations.recordDenominationMovements(client, {
        tenantId: f.tenantId, branchId: f.branchId, cashRegisterId: registerId, cashSessionId: session.id, cashierUserId: responsible, currency: f.currency,
        direction: 'IN', sourceType: 'FUND_DELIVERY', sourceId: randomUUID(), operationalDate: date, actorId: f.ownerId, lines: [note(f, '2000.00', 10)]
      });
      return session.id as string;
    }));
  };
  const cashierDrawer = await openDrawer(f.cashierId, 'AJENA1');
  const ownerDrawer = await openDrawer(f.ownerId, 'AJENA2');

  const cashBody = (session: string) => ({
    loanId, amount: 100, method: 'CASH', paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID(),
    cashSessionId: session, receivedDenominationLines: [note(f, '100.00', 1)]
  });
  const movementBody = (movementType = 'OTHER') => ({
    movementType, direction: 'INFLOW', category: 'Prueba', amount: 100, reason: 'Efectivo de prueba', evidenceUrls: [],
    denominationLines: [note(f, '100.00', 1)], idempotencyKey: randomUUID()
  });
  /** Lo que el arqueo del cajero ve: si cambia, alguien tocó su caja. */
  const drawerFootprint = async () => (await q(
    `SELECT (SELECT count(*)::int FROM payments WHERE tenant_id=$1 AND cash_session_id=$2) AS payments,
            (SELECT count(*)::int FROM cash_movements WHERE tenant_id=$1 AND cash_session_id=$2) AS movements,
            (SELECT count(*)::int FROM cash_denomination_movements WHERE tenant_id=$1 AND cash_session_id=$2) AS notes`,
    [f.tenantId, cashierDrawer]
  )).rows[0];

  await t.test('cobro en efectivo: solo quien responde por la caja', async () => {
    const before = await drawerFootprint();
    for (const who of [OWNER, REVIEWER, BYPASSER]) {
      await rejectsWith(invoke(postPayments, handlerRequest(who, cashBody(cashierDrawer))), 403, 'CASH_SESSION_RESPONSIBLE_MISMATCH');
    }
    assert.deepEqual(await drawerFootprint(), before, 'el rechazo no deja rastro en la caja del cajero');
    const own = await invoke(postPayments, handlerRequest(CASHIER, cashBody(cashierDrawer)));
    assert.equal(own.status, 201, JSON.stringify(own.body));
    const ownerOwn = await invoke(postPayments, handlerRequest(OWNER, cashBody(ownerDrawer)));
    assert.equal(ownerOwn.status, 201, JSON.stringify(ownerOwn.body));
  });

  await t.test('los cobros que no son efectivo conservan su regla', async () => {
    const wire = await invoke(postPayments, handlerRequest(OWNER, {
      loanId, amount: 100, method: 'TRANSFER', reference: `TRX-${randomUUID().slice(0, 8)}`, paymentType: 'INSTALLMENT', collectorIsRecorder: true,
      idempotencyKey: randomUUID(), cashSessionId: cashierDrawer
    }));
    assert.equal(wire.status, 201, JSON.stringify(wire.body));
  });

  await t.test('movimiento de caja: solo quien responde por ella', async () => {
    const before = await drawerFootprint();
    for (const who of [OWNER, REVIEWER]) {
      await rejectsWith(withBranch(f, () => cashService.addMovement(service(who, movementBody(), { sessionId: cashierDrawer }))), 403, 'CASH_MOVEMENT_NOT_RESPONSIBLE');
    }
    assert.deepEqual(await drawerFootprint(), before);
    const own = await withBranch(f, () => cashService.addMovement(service(CASHIER, movementBody(), { sessionId: cashierDrawer }))) as { id: string };
    assert.ok(own.id);
    const ownerOwn = await withBranch(f, () => cashService.addMovement(service(OWNER, movementBody(), { sessionId: ownerDrawer }))) as { id: string };
    assert.ok(ownerOwn.id);
  });

  await t.test('devolución de efectivo: solo quien responde por la caja', async () => {
    await rejectsWith(withBranch(f, () => deliveryService.registerReturn(service(OWNER, {
      cashSessionId: cashierDrawer, amount: 2000, lines: [note(f, '2000.00', 1)], reason: 'Devolución de prueba', idempotencyKey: randomUUID()
    }))), 403, 'CASH_RETURN_DENIED');
  });

  await t.test('desembolso en efectivo: OWNER no paga desde la caja de otro', async () => {
    const before = await drawerFootprint();
    await rejectsWith(invoke(postLoanDisbursement, handlerRequest(OWNER, {
      expectedLoanId: disbursableLoanId, reason: 'Desembolso de prueba', method: 'CASH', cashSessionId: cashierDrawer, denominationLines: [note(f, '2000.00', 1)]
    }, { id: disbursableLoanId }, randomUUID())), 403, 'CASH_DISBURSEMENT_NOT_RESPONSIBLE');
    assert.deepEqual(await drawerFootprint(), before);
    const status = (await q('SELECT status FROM loans WHERE tenant_id=$1 AND id=$2', [f.tenantId, disbursableLoanId])).rows[0].status;
    assert.equal(status, 'READY_FOR_DISBURSEMENT', 'el préstamo no cambia');
    const own = await invoke(postLoanDisbursement, handlerRequest(OWNER, {
      expectedLoanId: disbursableLoanId, reason: 'Desembolso de prueba', method: 'CASH', cashSessionId: ownerDrawer, denominationLines: [note(f, '2000.00', 1)]
    }, { id: disbursableLoanId }, randomUUID()));
    assert.equal(own.status, 201, JSON.stringify(own.body));
  });

  await t.test('corregir sigue siendo posible, con su permiso', async () => {
    const movement = await withBranch(f, () => cashService.addMovement(service(CASHIER, movementBody(), { sessionId: cashierDrawer }))) as { id: string };
    const reversed = await withBranch(f, () => cashService.reverseMovement(service(REVIEWER, { reason: 'Corrección de un revisor' }, { movementId: movement.id }))) as { status?: string };
    assert.ok(reversed, 'el reverso de un revisor procede');
    assert.equal((await q('SELECT status FROM cash_movements WHERE tenant_id=$1 AND id=$2', [f.tenantId, movement.id])).rows[0].status, 'REVERSED');

    const adjustment = await withBranch(f, () => cashService.addMovement(service(OWNER, movementBody('FORMAL_ADJUSTMENT'), { sessionId: cashierDrawer }))) as { id: string };
    assert.ok(adjustment.id, 'el ajuste formal de OWNER procede: es una corrección');
    await rejectsWith(withBranch(f, () => cashService.addMovement(service(REVIEWER, movementBody('FORMAL_ADJUSTMENT'), { sessionId: cashierDrawer }))), 403, 'CASH_ADJUSTMENT_DENIED');

    const paid = await invoke(postPayments, handlerRequest(CASHIER, cashBody(cashierDrawer)));
    const paymentId = paid.body.id ?? paid.body.payment?.id;
    const voided = await invoke(postPaymentVoid, handlerRequest(OWNER, { reason: 'Corrección de un cobro' }, { id: paymentId }, randomUUID()));
    assert.equal(voided.status, 200, JSON.stringify(voided.body));
  });

  await t.test('ajuste posterior al cierre: el efectivo tardío tampoco entra en caja ajena', async () => {
    await q(`UPDATE cash_settings SET late_payment_policy='POST_CLOSURE_ADJUSTMENT' WHERE tenant_id=$1`, [f.tenantId]);
    const closing = await openDrawer(reviewerId, 'AJENA3');
    await withBranch(f, () => cashService.submit(service(REVIEWER, {
      declarations: [{ method: 'CASH', declaredAmount: 20000, evidenceUrls: [], denominationLines: [note(f, '2000.00', 10)] }], idempotencyKey: randomUUID()
    }, { sessionId: closing })));
    await rejectsWith(invoke(postPayments, handlerRequest(OWNER, cashBody(closing))), 403, 'CASH_SESSION_RESPONSIBLE_MISMATCH');
    await rejectsWith(invoke(postPayments, handlerRequest(CASHIER, cashBody(closing))), 403, 'CASH_SESSION_RESPONSIBLE_MISMATCH');
    const late = await invoke(postPayments, handlerRequest(REVIEWER, cashBody(closing)));
    assert.equal(late.status, 201, JSON.stringify(late.body));
    const linked = (await q('SELECT cash_link_status FROM payments WHERE tenant_id=$1 AND id=$2', [f.tenantId, late.body.id ?? late.body.payment?.id])).rows[0];
    assert.equal(linked.cash_link_status, 'LATE_ADJUSTMENT', 'quien responde por la caja sí registra su cobro tardío');
  });
});

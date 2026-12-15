import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import {
  fakeRequest, note, seedCashTenant, withBranch, type CashFixture
} from './helpers/cash-fixture.js';

/**
 * Huecos de cobertura detectados al congelar el contrato de Caja
 * (docs/cash/TEST_TRACEABILITY.md). Cada subprueba cierra un hueco concreto
 * ejecutando la regla, no leyendo el código:
 *
 *   1. una entrega confirmada con otro importe se rechaza y abre un
 *      expediente HANDOFF sin mover billetes (VAULT-INV-007);
 *   2. una jornada enviada no admite movimientos; un cobro tardío solo entra
 *      como LATE_ADJUSTMENT con la política que lo permite (CASH-INV-002);
 *   3. el reverso de un desembolso exige la jornada abierta (CASH-INV-015);
 *   4. las guardas 113/114/115 de bóveda, entregas y cierres rechazan el SQL
 *      directo del rol de la aplicación (CASH-INV-008, 009, 011; VAULT-INV-004);
 *   5. un asiento con una sola línea no se confirma (ACC-INV-004);
 *   6. con el módulo apagado ninguna entrada mutable opera (CASH-INV-013).
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: huecos del contrato de Caja cerrados por ejecución', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const vaultRepository = await import('../src/modules/cash/cash-vault.repository.js');
  const denominationRepository = await import('../src/modules/cash/cash-denomination.repository.js');
  const vaultService = await import('../src/modules/cash/cash-vault.service.js');
  const vaultDayService = await import('../src/modules/cash/cash-vault-day.service.js');
  const cashService = await import('../src/modules/cash/cash.service.js');
  const deliveryService = await import('../src/modules/cash/cash-fund-delivery.service.js');
  const transfersService = await import('../src/modules/cash/cash-transfers.service.js');
  const differencesService = await import('../src/modules/cash/cash-differences.service.js');
  const auditsService = await import('../src/modules/cash/cash-audits.service.js');
  const officers = await import('../src/modules/cash/cash-officers.repository.js');
  const cashiers = await import('../src/modules/cash/cash-cashiers.repository.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { postLoanDisbursement } = await import('../src/modules/loans/loans.service.js');
  const { postDisbursementReversal } = await import('../src/modules/financial-operations/financial-operations.service.js');

  const OWNER_PASSWORD = 'Prueba-Caja-2026!';
  let h: CashFixture;   // jornada, entregas, desembolso
  let v: CashFixture;   // guardas de bóveda y contabilidad
  let k: CashFixture;   // módulo apagado
  let loanForPayments: string;
  let loanForDisbursement: string;

  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 118);
    h = await seedCashTenant(setup, { label: 'Huecos', cashFunctions: true });
    v = await seedCashTenant(setup, { label: 'Guardas', cashFunctions: true });
    k = await seedCashTenant(setup, { label: 'Apagado', cashFunctions: true });
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [h.tenantId]);
    await setup.query(
      `UPDATE organizations
          SET require_identity_document_for_disbursement = false,
              require_signed_contract_for_disbursement = false,
              require_signed_contract_copy_for_disbursement = false
        WHERE id = $1`,
      [h.tenantId]
    );
    await setup.query(
      `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
       SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days'
         FROM plans WHERE code = 'ESSENTIAL'`,
      [h.tenantId]
    );
    const clientId = randomUUID();
    await setup.query(
      `INSERT INTO clients
        (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by,
         reviewed_at, approval_status, status, policy_version_id, policy_snapshot,
         origin_branch_id, servicing_branch_id)
       VALUES ($1, $2, 'Luis', 'Peña', '8095550102', $3, $3,
               CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE', $4, '{}'::jsonb, $5, $5)`,
      [clientId, h.tenantId, h.ownerId, h.policyVersionId, h.branchId]
    );
    loanForPayments = randomUUID();
    await setup.query(
      `INSERT INTO loans
        (id, tenant_id, client_id, loan_number, principal, annual_interest_rate,
         installment_count, frequency, disbursement_date, first_payment_date,
         planned_first_payment_date, total_interest, total_payable, status,
         created_by, currency, policy_version_id, policy_snapshot,
         origin_branch_id, servicing_branch_id)
       VALUES ($1, $2, $3, $4, 200.00, 12.0000, 2, 'MONTHLY',
               DATE '2026-07-01', DATE '2026-08-01', DATE '2026-08-01',
               20.00, 220.00, 'ACTIVE', $5, 'DOP', $6, '{}'::jsonb, $7, $7)`,
      [loanForPayments, h.tenantId, clientId, `PG-GAP-${randomUUID().slice(0, 6)}`,
        h.ownerId, h.policyVersionId, h.branchId]
    );
    await setup.query(
      `INSERT INTO installments
        (tenant_id, loan_id, installment_number, due_date, principal_amount,
         interest_amount, total_amount, paid_amount, balance_after, status)
       VALUES
         ($1, $2, 1, DATE '2026-08-01', 100.00, 10.00, 110.00, 0, 110.00, 'PENDING'),
         ($1, $2, 2, DATE '2026-09-01', 100.00, 10.00, 110.00, 0, 0.00, 'PENDING')`,
      [h.tenantId, loanForPayments]
    );
    loanForDisbursement = randomUUID();
    await setup.query(
      `INSERT INTO loans (
         id, tenant_id, client_id, loan_number, currency, principal,
         annual_interest_rate, installment_count, frequency,
         planned_first_payment_date, total_interest, total_payable,
         status, created_by, approved_at, approved_by,
         policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id
       ) VALUES (
         $1, $2, $3, $4, 'DOP', 10000, 12, 2, 'MONTHLY',
         ((CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date + interval '1 month')::date,
         100, 10100, 'READY_FOR_DISBURSEMENT', $5, CURRENT_TIMESTAMP, $5,
         $6, '{}'::jsonb, $7, $7
       )`,
      [loanForDisbursement, h.tenantId, clientId, `PG-GAPD-${randomUUID().slice(0, 6)}`,
        h.ownerId, h.policyVersionId, h.branchId]
    );
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [k.tenantId]);
    await setup.query(
      'UPDATE users SET password_hash = $2 WHERE id = $1',
      [k.ownerId, await bcrypt.hash(OWNER_PASSWORD, 4)]
    );
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      for (const fixture of [h, v, k]) await purgeTenant(cleanup, fixture.tenantId);
      await cleanup.query(
        'DELETE FROM users WHERE id = ANY($1::uuid[])',
        [[h, v, k].flatMap((fixture) => [fixture.ownerId, fixture.officerId, fixture.cashierId])]
      );
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  const owner = (fixture: CashFixture, body: unknown, params: Record<string, string> = {}) =>
    fakeRequest(fixture, fixture.ownerId, { role: 'OWNER', body, params });
  const officer = (fixture: CashFixture, body: unknown, params: Record<string, string> = {}) =>
    fakeRequest(fixture, fixture.officerId, {
      permissions: [
        'cash.view', 'cash.sessions.fund', 'cash.custody.open', 'cash.vault.manage',
        'cash.transfers.approve', 'cash.transfers.receive', 'cash.transfers.reverse'
      ],
      body, params
    });
  const cashier = (fixture: CashFixture, body: unknown, params: Record<string, string> = {}) =>
    fakeRequest(fixture, fixture.cashierId, {
      permissions: ['cash.view', 'cash.sessions.operate', 'cash.movements.create'],
      body, params
    });
  const handlerRequest = (
    fixture: CashFixture, userId: string, body: Record<string, unknown>,
    params: Record<string, string> = {}, idempotencyKey?: string
  ): Request => ({
    query: {}, params, body, headers: {},
    get: (name: string) => name.toLowerCase() === 'idempotency-key' ? idempotencyKey : undefined,
    auth: {
      userId, tenantId: fixture.tenantId, membershipId: randomUUID(),
      sessionId: randomUUID(), role: 'OWNER', roleId: randomUUID(),
      roleCode: 'OWNER', roleName: 'Propietario', permissions: ['*'],
      authVersion: 1, requiresPasswordChange: false, email: 'owner@example.test',
      sessionDurationMinutes: 240, cnf: { jkt: 'integration-test' }
    },
    branchContext: { ...fixture.branchContext, mode: 'BRANCH', branchId: fixture.branchId }
  }) as unknown as Request;
  async function invoke(
    handler: (req: Request, res: Response, next: (error?: unknown) => void) => Promise<void> | void,
    req: Request
  ): Promise<{ status: number; body: any }> {
    let status = 200;
    let body: any;
    let nextError: unknown;
    const res = {
      status(value: number) { status = value; return this; },
      json(value: unknown) { body = value; return this; }
    } as unknown as Response;
    await handler(req, res, (error?: unknown) => { nextError = error; });
    if (nextError) throw nextError;
    return { status, body };
  }
  const q = (fixture: CashFixture, sql: string, params: unknown[] = []) =>
    withTenant(fixture.tenantId, (client) => client.query(sql, params));
  const rejects = (promise: Promise<unknown>, code: string) =>
    assert.rejects(promise, (error: any) => error?.code === code, `esperaba ${code}`);
  const rejectsSql = (promise: Promise<unknown>, text: string) =>
    assert.rejects(promise, (error: any) => String(error?.message).includes(text), `esperaba ${text}`);
  async function officerQuantity(fixture: CashFixture, custodyId: string, faceValue: string) {
    const rows = await withTenant(fixture.tenantId, (client) => denominationRepository.officerInventory(client, fixture.tenantId, custodyId));
    return rows.find((row) => row.denominationId === fixture.denominations.get(faceValue))?.expectedQuantity ?? 0;
  }
  async function prepareBranch(fixture: CashFixture, custodyNotes: number) {
    await withBranch(fixture, () => vaultDayService.openVaultDay(owner(fixture, {
      branchId: fixture.branchId, currency: fixture.currency, lines: [], notes: 'Apertura', idempotencyKey: randomUUID()
    })));
    await withBranch(fixture, () => vaultService.fundVault(owner(fixture, {
      branchId: fixture.branchId, currency: fixture.currency, amount: 1000000,
      lines: [note(fixture, '2000.00', 500)], reason: 'Fondeo inicial', idempotencyKey: randomUUID()
    })));
    const vault = await withTenant(fixture.tenantId, (client) => vaultRepository.ensureVault(client, {
      tenantId: fixture.tenantId, branchId: fixture.branchId, currency: fixture.currency, actorId: fixture.ownerId
    }));
    await withTenant(fixture.tenantId, async (client) => {
      await officers.createAssignment(client, {
        tenantId: fixture.tenantId, branchId: fixture.branchId, vaultId: vault.id, officerUserId: fixture.officerId,
        reason: 'Oficial de prueba', actorId: fixture.ownerId, effectiveFrom: '2026-01-01', effectiveUntil: null
      });
      await cashiers.createAssignment(client, {
        tenantId: fixture.tenantId, branchId: fixture.branchId, vaultId: vault.id, cashRegisterId: fixture.registerId,
        currency: fixture.currency, cashierUserId: fixture.cashierId, reason: 'Cajero de prueba',
        actorId: fixture.ownerId, effectiveFrom: '2026-01-01', effectiveUntil: null
      });
    });
    const custody = await withBranch(fixture, () => vaultService.openCustody(officer(fixture, {
      branchId: fixture.branchId, currency: fixture.currency, lines: [note(fixture, '2000.00', custodyNotes)], idempotencyKey: randomUUID()
    })));
    return { vaultId: vault.id, custodyId: custody.id };
  }

  let custodyId: string;
  let sessionId: string;
  let disbursementId: string;

  await t.test('1. una entrega confirmada con otro importe se rechaza y abre un expediente HANDOFF', async () => {
    ({ custodyId } = await prepareBranch(h, 300));
    const delivery = await withBranch(h, () => deliveryService.registerDelivery(officer(h, {
      cashierUserId: h.cashierId, cashRegisterId: h.registerId, deliveryType: 'OPENING', amount: 20000,
      lines: [note(h, '2000.00', 10)], reason: 'Fondo inicial', idempotencyKey: randomUUID()
    })));
    const outcome = await withBranch(h, () => deliveryService.confirmDelivery(cashier(h, {
      confirmedAmount: 18000, lines: [note(h, '2000.00', 9)]
    }, { deliveryId: delivery.id })));
    assert.equal(outcome.matched, false);
    assert.ok(outcome.differenceId, 'El rechazo abre un expediente.');
    const difference = (await q(h, `SELECT origin, custody_kind, difference_type, amount::text, status, delivery_id FROM cash_reconciliation_differences WHERE id=$1`, [outcome.differenceId])).rows[0];
    assert.deepEqual(difference, {
      origin: 'FUND_DELIVERY', custody_kind: 'HANDOFF', difference_type: 'SHORTAGE',
      amount: '2000.00', status: 'PENDING_EXPLANATION', delivery_id: delivery.id
    });
    assert.equal((await q(h, `SELECT status FROM cash_fund_deliveries WHERE id=$1`, [delivery.id])).rows[0].status, 'REJECTED');
    assert.equal(await officerQuantity(h, custodyId, '2000.00'), 300, 'Ningún billete cambió de manos.');
    assert.equal((await q(h, `SELECT status FROM cash_sessions WHERE tenant_id=$1 AND cash_register_id=$2`, [h.tenantId, h.registerId])).rows[0].status, 'PENDING_FUNDING');

    // La base fija el rechazo: ni el estado ni el importe se reescriben.
    await rejectsSql(
      q(h, `UPDATE cash_fund_deliveries SET status='CONFIRMED' WHERE id=$1`, [delivery.id]),
      'CASH_FUND_DELIVERY_ALREADY_CLOSED'
    );
    await rejectsSql(
      q(h, `UPDATE cash_fund_deliveries SET amount = amount + 1 WHERE id=$1`, [delivery.id]),
      'CASH_FUND_DELIVERY_IMMUTABLE'
    );
    await rejectsSql(
      q(h, `DELETE FROM cash_fund_deliveries WHERE id=$1`, [delivery.id]),
      'CASH_FUND_DELIVERY_CANNOT_BE_DELETED'
    );

    // Con una entrega correcta la jornada abre.
    const opening = await withBranch(h, () => deliveryService.registerDelivery(officer(h, {
      cashierUserId: h.cashierId, cashRegisterId: h.registerId, deliveryType: 'OPENING', amount: 20000,
      lines: [note(h, '2000.00', 10)], reason: 'Fondo inicial', idempotencyKey: randomUUID()
    })));
    await withBranch(h, () => deliveryService.confirmDelivery(cashier(h, {
      confirmedAmount: 20000, lines: [note(h, '2000.00', 10)]
    }, { deliveryId: opening.id })));
    const session = (await q(h, `SELECT id, status FROM cash_sessions WHERE tenant_id=$1 AND cash_register_id=$2`, [h.tenantId, h.registerId])).rows[0];
    assert.equal(session.status, 'OPEN');
    sessionId = session.id;
  });

  await t.test('2. una jornada enviada no admite movimientos y el cobro tardío depende de la política', async () => {
    // Desembolso en efectivo desde la jornada abierta (lo usa la prueba 3).
    const disbursed = await invoke(postLoanDisbursement, handlerRequest(h, h.cashierId, {
      expectedLoanId: loanForDisbursement, reason: 'Desembolso en efectivo de prueba',
      method: 'CASH', cashSessionId: sessionId, denominationLines: [note(h, '2000.00', 5)]
    }, { id: loanForDisbursement }, randomUUID()));
    assert.equal(disbursed.status, 201, JSON.stringify(disbursed.body));
    disbursementId = (await q(h, `SELECT id FROM loan_disbursements WHERE tenant_id=$1 AND loan_id=$2`, [h.tenantId, loanForDisbursement])).rows[0].id;

    await withBranch(h, () => cashService.submit(cashier(h, {
      declarations: [{ method: 'CASH', declaredAmount: 10000, evidenceUrls: [], denominationLines: [note(h, '2000.00', 5)] }],
      idempotencyKey: randomUUID()
    }, { sessionId })));
    assert.equal((await q(h, `SELECT status FROM cash_sessions WHERE id=$1`, [sessionId])).rows[0].status, 'SUBMITTED');

    await rejects(
      withBranch(h, () => cashService.addMovement(cashier(h, {
        movementType: 'OTHER', direction: 'INFLOW', category: 'Tarde', amount: 2000,
        reason: 'Movimiento fuera de hora', evidenceUrls: [], denominationLines: [note(h, '2000.00', 1)], idempotencyKey: randomUUID()
      }, { sessionId }))),
      'CASH_SESSION_NOT_OPERABLE'
    );

    // Sin política de ajuste posterior, el cobro sobre la jornada enviada se rechaza.
    const paymentBody = () => ({
      loanId: loanForPayments, amount: 100, paymentDate: '2026-09-11T14:00:00.000Z',
      method: 'TRANSFER', reference: 'TRX-TARDE', paymentType: 'INSTALLMENT', collectorIsRecorder: true,
      cashSessionId: sessionId, idempotencyKey: randomUUID()
    });
    await q(h, `UPDATE cash_settings SET late_payment_policy='REVIEW_REQUIRED' WHERE tenant_id=$1`, [h.tenantId]);
    await rejects(invoke(postPayments, handlerRequest(h, h.cashierId, paymentBody())), 'CASH_SESSION_CLOSED');

    // Con la política, entra como ajuste posterior sin reabrir ni reescribir el cierre.
    await q(h, `UPDATE cash_settings SET late_payment_policy='POST_CLOSURE_ADJUSTMENT' WHERE tenant_id=$1`, [h.tenantId]);
    const late = await invoke(postPayments, handlerRequest(h, h.cashierId, paymentBody()));
    assert.equal(late.status, 201, JSON.stringify(late.body));
    const paymentId = late.body.id ?? late.body.payment?.id;
    const linked = (await q(h, `SELECT cash_link_status, cash_session_id FROM payments WHERE id=$1`, [paymentId])).rows[0];
    assert.deepEqual(linked, { cash_link_status: 'LATE_ADJUSTMENT', cash_session_id: sessionId });
    assert.equal((await q(h, `SELECT status FROM cash_sessions WHERE id=$1`, [sessionId])).rows[0].status, 'SUBMITTED');

    // El cierre declarado no se reescribe por SQL.
    const closure = (await q(h, `SELECT id FROM cash_session_closures WHERE tenant_id=$1 AND cash_session_id=$2`, [h.tenantId, sessionId])).rows[0];
    await rejectsSql(
      q(h, `UPDATE cash_session_closures SET declared_total = declared_total + 1 WHERE id=$1`, [closure.id]),
      'CASH_CLOSURE_IMMUTABLE'
    );
  });

  await t.test('3. el reverso de un desembolso exige la jornada de origen abierta', async () => {
    await withBranch(h, () => cashService.decide(owner(h, { decision: 'APPROVE', reason: 'Cuadre correcto' }, { sessionId })));
    const devolucion = await withBranch(h, () => deliveryService.registerReturn(cashier(h, {
      cashSessionId: sessionId, amount: 10000, lines: [note(h, '2000.00', 5)], reason: 'Devolución', idempotencyKey: randomUUID()
    })));
    await withBranch(h, () => deliveryService.confirmDelivery(officer(h, {
      confirmedAmount: 10000, lines: [note(h, '2000.00', 5)]
    }, { deliveryId: devolucion.id })));
    await withBranch(h, () => cashService.close(owner(h, { reason: 'Cierre' }, { sessionId })));
    assert.equal((await q(h, `SELECT status FROM cash_sessions WHERE id=$1`, [sessionId])).rows[0].status, 'CLOSED');

    await rejects(
      invoke(postDisbursementReversal, handlerRequest(h, h.ownerId, { reason: 'Reverso tardío' }, { id: disbursementId }, randomUUID())),
      'CASH_DISBURSEMENT_REVERSAL_SESSION_CLOSED'
    );
    const state = (await q(h, `SELECT d.status, l.status AS loan_status FROM loan_disbursements d JOIN loans l ON l.id = d.loan_id WHERE d.id=$1`, [disbursementId])).rows[0];
    assert.deepEqual(state, { status: 'CONFIRMED', loan_status: 'DISBURSED' }, 'Nada quedó a medias.');
  });

  /** Origen del asiento cojo de la prueba 5, sembrado con la bóveda abierta. */
  let origenDelAsientoCojo: string;

  await t.test('4. las guardas de bóveda, día y conteos rechazan el SQL directo', async () => {
    await withBranch(v, () => vaultDayService.openVaultDay(owner(v, {
      branchId: v.branchId, currency: v.currency, lines: [], notes: 'Apertura', idempotencyKey: randomUUID()
    })));
    await withBranch(v, () => vaultService.fundVault(owner(v, {
      branchId: v.branchId, currency: v.currency, amount: 4000,
      lines: [note(v, '2000.00', 2)], reason: 'Fondeo', idempotencyKey: randomUUID()
    })));
    const vault = await withTenant(v.tenantId, (client) => vaultRepository.ensureVault(client, {
      tenantId: v.tenantId, branchId: v.branchId, currency: v.currency, actorId: v.ownerId
    }));
    const today = (await q(v, `SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date::text AS d`)).rows[0].d;

    // 130: el asiento cojo de la prueba siguiente nace de un traspaso real y ya
    // despachado, y un despacho exige su salida física de bóveda. Las dos filas
    // se siembran aquí, con el día de la bóveda todavía abierto.
    origenDelAsientoCojo = (await q(v,
      `INSERT INTO cash_transfers (tenant_id, transfer_code, transfer_type, source_branch_id, destination_branch_id,
         source_vault_id, destination_vault_id,
         currency, amount, operational_date, reason, requested_by, idempotency_key, is_extraordinary, extraordinary_reason,
         status, dispatched_by, dispatched_at)
       VALUES ($1, $2, 'EXTRAORDINARY', $3, $3, $7, $7, $4, 100, $8::date, 'Origen del asiento cojo', $5, $6, true,
         'Traspaso extraordinario de prueba', 'DISPATCHED', $5, CURRENT_TIMESTAMP) RETURNING id`,
      [v.tenantId, `TR-${randomUUID().slice(0, 8).toUpperCase()}`, v.branchId, v.currency, v.ownerId,
        randomUUID(), vault.id, today])).rows[0].id as string;
    await q(v,
      `INSERT INTO cash_vault_movements (tenant_id, branch_id, vault_id, currency, movement_type, direction,
         amount, operational_date, reason, created_by, idempotency_key, denominated, source_type, source_id)
       VALUES ($1, $2, $3, $4, 'WITHDRAWAL', 'OUTFLOW', 100, $6::date, 'Salida del traspaso de prueba',
         $5, gen_random_uuid(), false, 'CASH_TRANSFER', $7)`,
      [v.tenantId, v.branchId, vault.id, v.currency, v.ownerId, today, origenDelAsientoCojo]);
    // Y se cierra como un traspaso rechazado y devuelto: su efectivo vuelve a
    // la bóveda y deja de estar en curso, que es lo que esta misma prueba
    // necesita para poder cerrar el día más abajo.
    await q(v,
      `INSERT INTO cash_vault_movements (tenant_id, branch_id, vault_id, currency, movement_type, direction,
         amount, operational_date, reason, created_by, idempotency_key, denominated, source_type, source_id)
       VALUES ($1, $2, $3, $4, 'FUND_IN', 'INFLOW', 100, $6::date, 'Devolución del traspaso de prueba',
         $5, gen_random_uuid(), false, 'CASH_TRANSFER', $7)`,
      [v.tenantId, v.branchId, vault.id, v.currency, v.ownerId, today, origenDelAsientoCojo]);
    await q(v,
      `UPDATE cash_transfers
          SET status='REJECTED', rejected_by=$2, rejected_at=CURRENT_TIMESTAMP, rejection_reason='Prueba',
              reversed_by=$2, reversed_at=CURRENT_TIMESTAMP, reversal_reason='Devuelto a su bóveda'
        WHERE tenant_id=$1 AND id=$3`,
      [v.tenantId, v.ownerId, origenDelAsientoCojo]);

    // Un movimiento denominado sin billetes que lo sumen no se confirma.
    await rejectsSql(
      q(v, `INSERT INTO cash_vault_movements (tenant_id, branch_id, vault_id, currency, movement_type, direction, amount, operational_date, reason, created_by, idempotency_key, source_type, denominated)
            VALUES ($1,$2,$3,$4,'FUND_IN','INFLOW',2000,$5::date,'SQL directo',$6,$7,'VAULT_FUNDING',true)`,
        [v.tenantId, v.branchId, vault.id, v.currency, today, v.ownerId, randomUUID()]),
      'CASH_VAULT_DENOMINATION_SUM_MISMATCH'
    );
    // El inventario de bóveda es de solo inserción.
    await rejectsSql(
      q(v, `UPDATE cash_vault_denomination_movements SET quantity = quantity + 1 WHERE tenant_id=$1`, [v.tenantId]),
      'CASH_VAULT_DENOMINATION_IMMUTABLE'
    );
    await rejectsSql(
      q(v, `DELETE FROM cash_vault_denomination_movements WHERE tenant_id=$1`, [v.tenantId]),
      'CASH_VAULT_DENOMINATION_CANNOT_BE_DELETED'
    );

    const closed = await withBranch(v, () => vaultDayService.closeVaultDay(owner(v, {
      branchId: v.branchId, currency: v.currency,
      lines: [{ denominationId: v.denominations.get('2000.00'), declaredQuantity: 2 }],
      notes: 'Cierre', idempotencyKey: randomUUID()
    })));
    assert.equal(closed.balanced, true);
    const day = (await q(v, `SELECT id FROM cash_vault_days WHERE tenant_id=$1 AND vault_id=$2 AND status='CLOSED'`, [v.tenantId, vault.id])).rows[0];
    await rejectsSql(q(v, `UPDATE cash_vault_days SET status='OPEN' WHERE id=$1`, [day.id]), 'CASH_VAULT_DAY_ALREADY_CLOSED');
    await rejectsSql(q(v, `UPDATE cash_vault_days SET closing_declared = closing_declared + 1 WHERE id=$1`, [day.id]), 'CASH_VAULT_DAY_ALREADY_CLOSED');
    await rejectsSql(q(v, `UPDATE cash_vault_days SET opening_declared = opening_declared + 1 WHERE id=$1`, [day.id]), 'CASH_VAULT_DAY_IMMUTABLE');
    await rejectsSql(q(v, `DELETE FROM cash_vault_days WHERE id=$1`, [day.id]), 'CASH_VAULT_DAY_CANNOT_BE_DELETED');
    await rejectsSql(
      q(v, `UPDATE cash_vault_day_count_lines SET declared_quantity = declared_quantity + 1 WHERE vault_day_id=$1`, [day.id]),
      'CASH_VAULT_DAY_COUNT_IMMUTABLE'
    );
    await rejectsSql(
      q(v, `DELETE FROM cash_vault_day_count_lines WHERE vault_day_id=$1`, [day.id]),
      'CASH_VAULT_DAY_COUNT_CANNOT_BE_DELETED'
    );
  });

  await t.test('5. un asiento con una sola línea no se confirma', async () => {
    const period = (await q(v, `SELECT id FROM accounting_periods WHERE tenant_id=$1 AND status='OPEN' ORDER BY period_start DESC LIMIT 1`, [v.tenantId])).rows[0];
    const account = (await q(v, `SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='1100'`, [v.tenantId])).rows[0];
    assert.ok(period && account, 'La empresa tiene plan y período como en el alta real.');
    // Desde la 120 todo asiento nace de un hecho contable, así que la prueba
    // crea el hecho y el asiento tal como lo haría el motor, y solo una línea.
    // 124: el hecho prueba su origen, así que el origen es un hecho de negocio
    // real de la empresa.
    // 127: y un hecho de negocio tiene un solo hecho contable vivo, así que
    // este asiento cojo estrena el suyo: un traspaso propio, sin contabilizar.
    // 129: un traspaso solo admite sus dos tramos económicos, y el despacho
    // exige que el traspaso haya salido de verdad; el origen se siembra ya
    // despachado para que el tramo sea legítimo.
    // 130: y el despacho exige además la salida física de la bóveda de origen.
    // El día de la bóveda ya se cerró en la prueba anterior, así que el origen
    // y su salida se sembraron allí, con el día todavía abierto.
    const sourceId = origenDelAsientoCojo;
    await rejectsSql(
      withTenant(v.tenantId, async (client) => {
        const event = await client.query(
          `INSERT INTO accounting_events (tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, idempotency_key, created_by)
           VALUES ($1,$2,'CASH_TRANSFER_DISPATCH','cash_transfer',$3,CURRENT_DATE,$4,100,'Asiento cojo',$5,$6) RETURNING id`,
          [v.tenantId, v.branchId, sourceId, v.currency, `CASH_TRANSFER_DISPATCH:cash_transfer:${sourceId}`, v.ownerId]
        );
        const entry = await client.query(
          `INSERT INTO accounting_journal_entries (tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
           VALUES ($1,$2,'POSTING','CASH_TRANSFER_DISPATCH','cash_transfer',$3,$4,CURRENT_DATE,$5,100,'Asiento cojo',$6,$7,$8) RETURNING id`,
          [v.tenantId, v.branchId, sourceId, v.currency, period.id, `CASH_TRANSFER_DISPATCH:cash_transfer:${sourceId}`, v.ownerId, event.rows[0].id]
        );
        // 131: el hecho contable y su asiento se reconocen al COMMIT, así que la
        // prueba enlaza los dos lados como lo hace el motor; lo que se comprueba
        // aquí sigue siendo que un asiento con una sola línea no cuadra.
        await client.query(
          `UPDATE accounting_events SET status = 'POSTED', journal_entry_id = $3, posted_at = CURRENT_TIMESTAMP
            WHERE tenant_id = $1 AND id = $2`,
          [v.tenantId, event.rows[0].id, entry.rows[0].id]
        );
        await client.query(
          `INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id) VALUES ($1,$2,$3,'DEBIT',100,$4)`,
          [v.tenantId, entry.rows[0].id, account.id, v.branchId]
        );
      }),
      'ACCOUNTING_ENTRY_REQUIRES_LINES'
    );
  });

  await t.test('6. con el módulo apagado ninguna entrada mutable opera', async () => {
    // Un movimiento real, registrado con el módulo activo, para que el reverso
    // llegue hasta la guarda y no se quede en «no encontrado».
    const session = await withBranch(k, () => cashService.openSession(owner(k, { cashRegisterId: k.registerId, openingAmount: 0, idempotencyKey: randomUUID() })));
    const movement = await withBranch(k, () => cashService.addMovement(owner(k, {
      movementType: 'ADDITIONAL_FUND', direction: 'INFLOW', category: 'Fondo', amount: 2000,
      reason: 'Fondo del propietario', evidenceUrls: [], denominationLines: [note(k, '2000.00', 1)], idempotencyKey: randomUUID()
    }, { sessionId: session.id })));
    const movementId = movement.id as string;
    await q(k, 'UPDATE organizations SET cash_module_enabled = false WHERE id = $1', [k.tenantId]);
    const id = randomUUID();
    const lines = [note(k, '2000.00', 1)];
    const attempts: Array<[string, () => Promise<unknown>]> = [
      ['openSession', () => cashService.openSession(owner(k, { cashRegisterId: k.registerId, openingAmount: 0, idempotencyKey: id }))],
      ['addMovement', () => cashService.addMovement(owner(k, { movementType: 'OTHER', direction: 'INFLOW', category: 'Prueba', amount: 2000, reason: 'Sin módulo activo', evidenceUrls: [], denominationLines: lines, idempotencyKey: id }, { sessionId: id }))],
      ['reverseMovement', () => cashService.reverseMovement(owner(k, { reason: 'Sin módulo activo' }, { movementId }))],
      ['submit', () => cashService.submit(owner(k, { declarations: [{ method: 'CASH', declaredAmount: 0, evidenceUrls: [], denominationLines: [] }], idempotencyKey: id }, { sessionId: id }))],
      ['review', () => cashService.review(owner(k, { reason: 'Sin módulo activo' }, { sessionId: id }))],
      ['decide', () => cashService.decide(owner(k, { decision: 'APPROVE', reason: 'Sin módulo' }, { sessionId: id }))],
      ['close', () => cashService.close(owner(k, { reason: 'Sin módulo' }, { sessionId: id }))],
      ['reopen', () => cashService.reopen(owner(k, { reason: 'Sin módulo' }, { sessionId: id }))],
      ['fundVault', () => vaultService.fundVault(owner(k, { branchId: k.branchId, currency: k.currency, amount: 2000, lines, reason: 'Sin módulo', idempotencyKey: id }))],
      ['withdrawVault', () => vaultService.withdrawVault(owner(k, { branchId: k.branchId, currency: k.currency, amount: 2000, lines, reason: 'Sin módulo', idempotencyKey: id }))],
      ['openCustody', () => vaultService.openCustody(officer(k, { branchId: k.branchId, currency: k.currency, lines, idempotencyKey: id }))],
      ['submitCustodyClosure', () => vaultService.submitCustodyClosure(officer(k, { declaredTotal: 2000, denominationLines: lines }, { custodyId: id }))],
      ['reviewCustody', () => vaultService.reviewCustody(owner(k, { reason: 'Sin módulo activo' }, { custodyId: id }))],
      ['decideCustody', () => vaultService.decideCustody(owner(k, { decision: 'APPROVE', reason: 'Sin módulo' }, { custodyId: id }))],
      ['closeCustody', () => vaultService.closeCustody(owner(k, { reason: 'Sin módulo' }, { custodyId: id }))],
      ['reopenCustody', () => vaultService.reopenCustody(owner(k, { reason: 'Sin módulo' }, { custodyId: id }))],
      ['countVault', () => vaultService.countVault(owner(k, { declaredTotal: '2000.00', denominationLines: [{ denominationId: k.denominations.get('2000.00'), declaredQuantity: 1 }], observations: 'Sin módulo activo', evidenceUrls: [] }, { vaultId: id }))],
      ['openVaultDay', () => vaultDayService.openVaultDay(owner(k, { branchId: k.branchId, currency: k.currency, lines: [], notes: 'Sin módulo', idempotencyKey: id }))],
      ['closeVaultDay', () => vaultDayService.closeVaultDay(owner(k, { branchId: k.branchId, currency: k.currency, lines: [], notes: 'Sin módulo', idempotencyKey: id }))],
      ['registerDelivery', () => deliveryService.registerDelivery(officer(k, { cashierUserId: k.cashierId, cashRegisterId: k.registerId, deliveryType: 'OPENING', amount: 2000, lines, reason: 'Sin módulo', idempotencyKey: id }))],
      ['registerReturn', () => deliveryService.registerReturn(owner(k, { cashSessionId: id, amount: 2000, lines, reason: 'Sin módulo', idempotencyKey: id }))],
      ['confirmDelivery', () => deliveryService.confirmDelivery(owner(k, { confirmedAmount: 2000, lines }, { deliveryId: id }))],
      ['cancelDelivery', () => deliveryService.cancelDelivery(owner(k, { reason: 'Sin módulo activo' }, { deliveryId: id }))],
      ['requestTransfer', () => transfersService.requestTransfer(owner(k, { transferType: 'VAULT_TO_OFFICER', sourceBranchId: k.branchId, destinationBranchId: k.branchId, receiverUserId: k.officerId, amount: 2000, reason: 'Sin módulo activo', evidenceUrls: [], idempotencyKey: id }))],
      ['approveTransfer', () => transfersService.approveTransfer(owner(k, { decision: 'APPROVE', reason: 'Sin módulo' }, { transferId: id }))],
      ['dispatchTransfer', () => transfersService.dispatchTransfer(owner(k, { lines }, { transferId: id }))],
      ['receiveTransfer', () => transfersService.receiveTransfer(owner(k, { lines }, { transferId: id }))],
      ['reconcileTransfer', () => transfersService.reconcileTransfer(owner(k, {}, { transferId: id }))],
      ['cancelTransfer', () => transfersService.cancelTransfer(owner(k, {}, { transferId: id }))],
      ['reverseTransfer', () => transfersService.reverseTransfer(owner(k, { reason: 'Sin módulo activo', idempotencyKey: id }, { transferId: id }))],
      ['requestAudit', () => auditsService.requestAudit(owner(k, { auditType: 'VAULT', branchId: k.branchId, password: OWNER_PASSWORD, idempotencyKey: id }))],
      ['declareAudit', () => auditsService.declareAudit(owner(k, { lines, evidenceUrls: [] }, { auditId: id }))],
      ['signAudit', () => auditsService.signAudit(owner(k, {}, { auditId: id }))],
      ['resolveAudit', () => auditsService.resolveAudit(owner(k, { result: 'APPROVED', resolutionNotes: 'Sin módulo activo', password: OWNER_PASSWORD }, { auditId: id }))],
      ['cancelAudit', () => auditsService.cancelAudit(owner(k, { reason: 'Sin módulo' }, { auditId: id }))],
      ['explainDifference', () => differencesService.explainDifference(owner(k, { classification: 'OTHER', explanation: 'Sin módulo activo', evidenceUrls: [] }, { differenceId: id }))],
      ['decideDifference', () => differencesService.decideDifference(owner(k, { decision: 'APPROVED', notes: 'Sin módulo activo' }, { differenceId: id }))],
      ['approveAdditionally', () => differencesService.approveAdditionally(owner(k, { notes: 'Sin módulo activo' }, { differenceId: id }))],
      ['closeDifference', () => differencesService.closeDifference(owner(k, { resolution: 'Sin módulo activo', registerCompensation: true, compensationLines: [] }, { differenceId: id }))]
    ];
    const outcomes: string[] = [];
    for (const [name, attempt] of attempts) {
      try {
        await withBranch(k, attempt);
        outcomes.push(`${name}: ACEPTADO`);
      } catch (error: any) {
        outcomes.push(`${name}: ${error?.code ?? error?.name ?? String(error?.message).slice(0, 80)}`);
      }
    }
    const wrong = outcomes.filter((line) => !line.endsWith(': CASH_MODULE_DISABLED'));
    assert.deepEqual(wrong, [], `Entradas que no rechazaron por módulo apagado:\n${wrong.join('\n')}`);
    assert.equal(outcomes.length, attempts.length);
  });
});

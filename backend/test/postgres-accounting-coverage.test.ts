import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Request, Response } from 'express';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import {
  fakeRequest, note, seedCashTenant, withBranch, type CashFixture
} from './helpers/cash-fixture.js';
import { useCashRecognition } from './helpers/accounting-policy.js';

/**
 * Cobertura contable de los hechos de negocio (121), recorrida por handlers y
 * servicios reales contra PostgreSQL:
 *
 *   1. desembolso real, cobro por reparto y anulación: cada hecho tiene su
 *      evento, el subledger de cartera cuadra con la cuenta del rol
 *      LOAN_PRINCIPAL_RECEIVABLE después de cada paso, y el interés se
 *      reconoce una sola vez, al cobro;
 *   2. workouts (140): el capital sale del préstamo sustituido y entra en el
 *      resultante, cada línea con su préstamo; lo capitalizado que nunca fue
 *      ingreso queda por realizar (1296) y absorbe primero una condonación;
 *      la condonación restante queda UNMAPPED hasta que el contable asigna
 *      WORKOUT_PRINCIPAL_WRITEDOWN, y la cartera vuelve a cuadrar; el
 *      desembolso interno no es salida de dinero ni se revierte; aplicar dos
 *      veces no duplica nada;
 *   3. un cobro que esperaba cuenta y se anula pasa a CANCELED y sale de la
 *      cola: nunca se asentará un cobro que ya no existe;
 *   4. mora: se reconoce solo al cobro; una condonación no toca el mayor y
 *      queda trazada; el cobro posterior no reconoce lo condonado;
 *   5. cargos de originación: el efectivo que sale es el capital; el cargo
 *      se reconoce al cobrarse con la primera cuota;
 *   6. nómina: aprobar devenga (UNMAPPED hasta asignar roles); anular una
 *      aprobada reversa el devengo;
 *   7. un hecho de negocio sin evento aparece como huérfano en la cobertura;
 *   8. RLS: el rol de la aplicación no evita RLS; sin contexto de empresa no
 *      se ve ningún hecho; la verificación 121 los ve empresa por empresa y
 *      la RLS sigue forzada.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: cobertura contable de los hechos de negocio (121)', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const vaultRepository = await import('../src/modules/cash/cash-vault.repository.js');
  const vaultService = await import('../src/modules/cash/cash-vault.service.js');
  const vaultDayService = await import('../src/modules/cash/cash-vault-day.service.js');
  const deliveryService = await import('../src/modules/cash/cash-fund-delivery.service.js');
  const officers = await import('../src/modules/cash/cash-officers.repository.js');
  const cashiers = await import('../src/modules/cash/cash-cashiers.repository.js');
  const accountingService = await import('../src/modules/accounting/accounting.service.js');
  const accountingRepository = await import('../src/modules/accounting/accounting.repository.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { postPaymentVoid } = await import('../src/modules/payments/payment-void.service.js');
  const { postLoanDisbursement } = await import('../src/modules/loans/loans.service.js');
  const { postDisbursementReversal } = await import('../src/modules/financial-operations/financial-operations.service.js');
  const workouts = await import('../src/modules/workouts/workouts.service.js');
  const { postLateFeeWaiver } = await import('../src/modules/collections/late-fee-waiver.service.js');
  const payroll = await import('../src/modules/payroll/payroll.service.js');

  let f: CashFixture;   // módulo de Caja activo: desembolsos, cobros, workouts, nómina
  let g: CashFixture;   // módulo apagado: mora, condonaciones, huérfanos

  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 121);
    f = await seedCashTenant(setup, { label: 'Cobertura', cashFunctions: true });
    g = await seedCashTenant(setup, { label: 'Mora', cashFunctions: true });
    // Interés, mora y cargos "solo al cobro": la base de efectivo (140).
    for (const fixture of [f, g]) await useCashRecognition(setup, fixture.tenantId, fixture.ownerId);
    for (const fixture of [f, g]) {
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [fixture.tenantId]);
      await setup.query(`UPDATE roles SET permissions=permissions||ARRAY['workouts.approve','portfolio.all']
        WHERE tenant_id=$1 AND id=(SELECT role_id FROM memberships WHERE tenant_id=$1 AND user_id=$2)`,
      [fixture.tenantId, fixture.officerId]);
      await setup.query(
        `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
         SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days'
           FROM plans WHERE code = 'ESSENTIAL'`,
        [fixture.tenantId]
      );
    }
    await setup.query('UPDATE organizations SET cash_module_enabled = false WHERE id = $1', [g.tenantId]);
    // Los requisitos documentales del desembolso no son lo que se prueba aquí.
    await setup.query(
      `UPDATE organizations
          SET require_identity_document_for_disbursement = false,
              require_signed_contract_for_disbursement = false,
              require_signed_contract_copy_for_disbursement = false
        WHERE id = ANY($1::uuid[])`,
      [[f.tenantId, g.tenantId]]
    );
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      for (const fixture of [f, g]) await purgeTenant(cleanup, fixture.tenantId);
      await cleanup.query(
        'DELETE FROM users WHERE id = ANY($1::uuid[])',
        [[f, g].flatMap((fixture) => [fixture.ownerId, fixture.officerId, fixture.cashierId])]
      );
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  // --- Peticiones ----------------------------------------------------------
  const owner = (fixture: CashFixture, body: unknown, params: Record<string, string> = {}, query: Record<string, unknown> = {}) => {
    const request = fakeRequest(fixture, fixture.ownerId, { role: 'OWNER', body, params }) as any;
    request.query = query;
    return request as Request;
  };
  const officer = (fixture: CashFixture, body: unknown, params: Record<string, string> = {}) =>
    fakeRequest(fixture, fixture.officerId, {
      permissions: ['cash.view', 'cash.sessions.fund', 'cash.custody.open', 'cash.vault.manage'],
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
  const accountId = async (fixture: CashFixture, code: string) =>
    (await q(fixture, `SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2`, [fixture.tenantId, code])).rows[0].id as string;
  const today = () => new Date().toISOString().slice(0, 10);
  const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

  // --- Lecturas ------------------------------------------------------------
  /** Líneas del asiento vigente (o del reverso) de un hecho, ordenadas. */
  async function journalLines(fixture: CashFixture, sourceType: string, sourceId: string, reversal = false) {
    const rows = (await q(fixture,
      `SELECT line.direction, account.code, line.amount::text AS amount
         FROM accounting_journal_entries entry
         JOIN accounting_journal_lines line ON line.entry_id = entry.id AND line.tenant_id = entry.tenant_id
         JOIN accounting_chart_of_accounts account ON account.id = line.account_id
        WHERE entry.tenant_id = $1 AND entry.source_type = $2 AND entry.source_id = $3
          AND entry.entry_kind = 'POSTING'
          AND (entry.reversal_of_entry_id IS NOT NULL) = $4
        ORDER BY line.direction DESC, account.code`,
      [fixture.tenantId, sourceType, sourceId, reversal])).rows;
    return rows.map((row: any) => `${row.direction} ${row.code} ${row.amount}`);
  }
  async function eventOf(fixture: CashFixture, sourceType: string, sourceId: string, reversal = false) {
    return (await q(fixture,
      `SELECT id, status, amount::text AS amount, journal_entry_id AS "entryId",
              unmapped_operation_id AS "unmappedId", reversed_by_event_id AS "reversedBy"
         FROM accounting_events
        WHERE tenant_id = $1 AND source_type = $2 AND source_id = $3
          AND (reversal_of_event_id IS NOT NULL) = $4`,
      [fixture.tenantId, sourceType, sourceId, reversal])).rows[0];
  }
  async function componentsOf(fixture: CashFixture, eventId: string) {
    return (await q(fixture,
      `SELECT component, amount::text AS amount FROM accounting_event_components
        WHERE tenant_id = $1 AND event_id = $2 ORDER BY component`,
      [fixture.tenantId, eventId])).rows;
  }
  /** Saldo (débitos − créditos) de una cuenta en el mayor de la empresa. */
  async function ledgerBalance(fixture: CashFixture, code: string) {
    return (await q(fixture,
      `SELECT coalesce(sum(CASE WHEN line.direction = 'DEBIT' THEN line.amount ELSE -line.amount END), 0::numeric(18,2))::text AS balance
         FROM accounting_journal_lines line
         JOIN accounting_chart_of_accounts account ON account.id = line.account_id AND account.tenant_id = line.tenant_id
        WHERE line.tenant_id = $1 AND account.code = $2`,
      [fixture.tenantId, code])).rows[0].balance as string;
  }
  async function coverage(fixture: CashFixture) {
    return withBranch(fixture, () => accountingService.unaccountedOperations(
      owner(fixture, {}, {}, { from: '2026-01-01', to: '2030-12-31' })
    )) as Promise<any[]>;
  }
  async function loanReconciliation(fixture: CashFixture) {
    return withBranch(fixture, () => accountingService.loanReconciliation(owner(fixture, {}, {}, {}))) as Promise<any>;
  }
  async function assertPortfolioReconciled(fixture: CashFixture, expected: string, step: string) {
    const result = await loanReconciliation(fixture);
    const total = result.totals.find((row: any) => row.currency === 'DOP');
    assert.ok(total, `${step}: hay conciliación en DOP`);
    assert.equal(total.subledgerBalance, expected, `${step}: subledger de cartera`);
    assert.equal(total.ledgerBalance, expected, `${step}: cuenta del rol LOAN_PRINCIPAL_RECEIVABLE`);
    assert.equal(total.matches, true, `${step}: cuadra`);
    assert.deepEqual(result.exceptions, [], `${step}: sin excepciones`);
    assert.equal(result.branches[0].accountCode, '1200', 'La cuenta la resuelve el rol, no un código fijo.');
  }

  // --- Datos ---------------------------------------------------------------
  async function seedClient(fixture: CashFixture) {
    const clientId = randomUUID();
    await q(fixture,
      `INSERT INTO clients
        (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by,
         reviewed_at, approval_status, status, policy_version_id, policy_snapshot,
         origin_branch_id, servicing_branch_id)
       VALUES ($1, $2, 'Rosa', 'Núñez', '8095550103', $3, $3,
               CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE', $4, '{}'::jsonb, $5, $5)`,
      [clientId, fixture.tenantId, fixture.ownerId, fixture.policyVersionId, fixture.branchId]);
    return clientId;
  }
  /** Préstamo listo para desembolsar: 12% anual, 4 cuotas mensuales. */
  async function seedReadyLoan(fixture: CashFixture, principal: number, charges: Array<{ description: string; amount: number }> = []) {
    const clientId = await seedClient(fixture);
    const loanId = randomUUID();
    await q(fixture,
      `INSERT INTO loans (
         id, tenant_id, client_id, loan_number, currency, principal,
         annual_interest_rate, installment_count, frequency,
         planned_first_payment_date, total_interest, total_payable,
         status, created_by, approved_at, approved_by, charges,
         policy_version_id, policy_snapshot, product_snapshot, origin_branch_id, servicing_branch_id
       ) VALUES (
         $1, $2, $3, $4, 'DOP', $5, 12, 4, 'MONTHLY',
         ((CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date + interval '1 month')::date,
         0, $5, 'READY_FOR_DISBURSEMENT', $6, CURRENT_TIMESTAMP, $6, $7::jsonb,
         $8, '{}'::jsonb, '{}'::jsonb, $9, $9
       )`,
      [loanId, fixture.tenantId, clientId, `PG-COB-${randomUUID().slice(0, 6)}`, principal,
        fixture.ownerId, JSON.stringify(charges), fixture.policyVersionId, fixture.branchId]);
    return loanId;
  }
  /** Préstamo activo con una cuota vencida (100 + 8) y penalidad fija de 2. */
  async function seedOverdueLoan(fixture: CashFixture) {
    const clientId = await seedClient(fixture);
    const loanId = randomUUID();
    await q(fixture,
      `INSERT INTO loans
        (id, tenant_id, client_id, loan_number, principal, annual_interest_rate,
         installment_count, frequency, disbursement_date, first_payment_date,
         planned_first_payment_date, total_interest, total_payable, status,
         created_by, currency, policy_version_id, policy_snapshot,
         product_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1, $2, $3, $4, 200.00, 12.0000, 2, 'MONTHLY',
               DATE '2026-07-01', DATE '2026-08-01', DATE '2026-08-01',
               16.00, 216.00, 'ACTIVE', $5, 'DOP', $6, '{}'::jsonb,
               '{"lateFeeMode":"FLAT","lateFeePercent":0,"fixedPenalty":2,"gracePeriodDays":0}'::jsonb,
               $7, $7)`,
      [loanId, fixture.tenantId, clientId, `PG-MOR-${randomUUID().slice(0, 6)}`,
        fixture.ownerId, fixture.policyVersionId, fixture.branchId]);
    await q(fixture,
      `INSERT INTO installments
        (tenant_id, loan_id, installment_number, due_date, principal_amount,
         interest_amount, total_amount, paid_amount, balance_after, status)
       VALUES
         ($1, $2, 1, DATE '2026-08-01', 100.00, 8.00, 108.00, 0, 108.00, 'PENDING'),
         ($1, $2, 2, DATE '2026-09-01', 100.00, 8.00, 108.00, 0, 0.00, 'PENDING')`,
      [fixture.tenantId, loanId]);
    return loanId;
  }
  async function disburse(fixture: CashFixture, loanId: string, extra: Record<string, unknown> = {}) {
    // El efectivo lo entrega quien responde por la caja (D-6).
    const result = await invoke(postLoanDisbursement, handlerRequest(fixture, extra.method === 'CASH' ? fixture.cashierId : fixture.ownerId, {
      expectedLoanId: loanId, reason: 'Desembolso de prueba', method: 'TRANSFER', ...extra
    }, { id: loanId }, randomUUID()));
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.id as string;
  }
  const paymentBody = (loanId: string, amount: number, method: string, extra: Record<string, unknown> = {}) => ({
    loanId, amount, paymentDate: `${today()}T14:00:00.000Z`,
    method, paymentType: 'INSTALLMENT', collectorIsRecorder: true,
    idempotencyKey: randomUUID(), ...extra
  });
  const paymentId = (result: { body: any }) => (result.body.id ?? result.body.payment?.id) as string;
  /** Documento firmado, requisito para aplicar un workout. */
  async function signedDocument(fixture: CashFixture, loanId: string) {
    const fileId = randomUUID();
    const sha = randomUUID().replace(/-/g, '').padEnd(64, '0');
    await q(fixture,
      `INSERT INTO stored_files (id, tenant_id, storage_key, original_name, mime_type, extension,
         byte_size, sha256, malware_scan_status, created_by)
       VALUES ($1, $2, $3, 'adenda.pdf', 'application/pdf', 'pdf', 10, $4, 'SKIPPED_DEVELOPMENT', $5)`,
      [fileId, fixture.tenantId, `test/${fileId}`, sha, fixture.ownerId]);
    const documentId = randomUUID();
    await q(fixture,
      `INSERT INTO loan_supporting_documents (id, tenant_id, loan_id, file_id, document_type, title,
         version, signature_status, integrity_sha256, uploaded_by)
       VALUES ($1, $2, $3, $4, 'ADDENDUM', 'Adenda firmada', 1, 'SIGNED', $5, $6)`,
      [documentId, fixture.tenantId, loanId, fileId, sha, fixture.ownerId]);
    return documentId;
  }
  /** Solicita, aprueba con documento y aplica un workout; devuelve ids. */
  async function applyWorkout(fixture: CashFixture, loanId: string, terms: Record<string, unknown>) {
    const requested = await invoke(workouts.postLoanWorkout, handlerRequest(fixture, fixture.ownerId, {
      workoutType: 'RESTRUCTURING', proposedPrincipal: 0, annualInterestRate: 12, installmentCount: 4,
      frequency: 'MONTHLY', firstPaymentDate: inDays(35), capitalizeOverdue: false, gracePeriodDays: 0,
      reason: 'Reestructuración de prueba', idempotencyKey: randomUUID(), ...terms
    }, { loanId }));
    assert.equal(requested.status, 201, JSON.stringify(requested.body));
    const workoutId = requested.body.id as string;
    const documentId = await signedDocument(fixture, loanId);
    const review = handlerRequest(fixture, fixture.officerId, {
      action: 'APPROVE', reason: 'Aprobada con documento firmado', signedDocumentId: documentId
    }, { id: workoutId });
    Object.assign((review as import('../src/shared/types.js').AuthenticatedRequest).auth, {
      role: 'CUSTOM', roleCode: 'CASH_OFFICER', permissions: ['workouts.approve', 'portfolio.all']
    });
    const reviewed = await invoke(workouts.postWorkoutReview, review);
    assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body));
    assert.equal(reviewed.body.status, 'READY_TO_APPLY');
    const key = randomUUID();
    const applied = await invoke(workouts.postWorkoutApply, handlerRequest(fixture, fixture.ownerId, {
      expectedWorkoutId: workoutId
    }, { id: workoutId }, key));
    assert.equal(applied.status, 201, JSON.stringify(applied.body));
    return { workoutId, resultingLoanId: applied.body.resultingLoanId as string, key };
  }

  let sessionId: string;
  let loanA: string;
  let disbursementA: string;

  // =========================================================================
  await t.test('1. desembolso, cobro y anulación: cada hecho con su evento y la cartera cuadrada', async () => {
    await withBranch(f, () => vaultDayService.openVaultDay(owner(f, {
      branchId: f.branchId, currency: f.currency, lines: [], notes: 'Apertura', idempotencyKey: randomUUID()
    })));
    await withBranch(f, () => vaultService.fundVault(owner(f, {
      branchId: f.branchId, currency: f.currency, amount: 1_000_000,
      lines: [note(f, '2000.00', 500)], reason: 'Fondeo inicial', idempotencyKey: randomUUID()
    })));
    const vault = await withTenant(f.tenantId, (client) => vaultRepository.ensureVault(client, {
      tenantId: f.tenantId, branchId: f.branchId, currency: f.currency, actorId: f.ownerId
    }));
    await withTenant(f.tenantId, async (client) => {
      await officers.createAssignment(client, {
        tenantId: f.tenantId, branchId: f.branchId, vaultId: vault.id, officerUserId: f.officerId,
        reason: 'Oficial de prueba', actorId: f.ownerId, effectiveFrom: '2026-01-01', effectiveUntil: null
      });
      await cashiers.createAssignment(client, {
        tenantId: f.tenantId, branchId: f.branchId, vaultId: vault.id, cashRegisterId: f.registerId,
        currency: f.currency, cashierUserId: f.cashierId, reason: 'Cajero de prueba',
        actorId: f.ownerId, effectiveFrom: '2026-01-01', effectiveUntil: null
      });
    });
    await withBranch(f, () => vaultService.openCustody(officer(f, {
      branchId: f.branchId, currency: f.currency, lines: [note(f, '2000.00', 200)], idempotencyKey: randomUUID()
    })));
    const delivery = await withBranch(f, () => deliveryService.registerDelivery(officer(f, {
      cashierUserId: f.cashierId, cashRegisterId: f.registerId, deliveryType: 'OPENING', amount: 200_000,
      lines: [note(f, '2000.00', 100)], reason: 'Fondo inicial', idempotencyKey: randomUUID()
    })));
    await withBranch(f, () => deliveryService.confirmDelivery(cashier(f, {
      confirmedAmount: 200_000, lines: [note(f, '2000.00', 100)]
    }, { deliveryId: delivery.id })));
    sessionId = (await q(f, `SELECT id FROM cash_sessions WHERE tenant_id=$1 AND cash_register_id=$2`, [f.tenantId, f.registerId])).rows[0].id;
    // Todo lo físico de la jornada ya tiene su hecho: nada huérfano.
    assert.deepEqual(await coverage(f), []);

    // Desembolso real por banco: Dr cartera / Cr banco, evento POSTED.
    loanA = await seedReadyLoan(f, 50_000);
    disbursementA = await disburse(f, loanA);
    assert.deepEqual(await journalLines(f, 'loan_disbursement', disbursementA), ['DEBIT 1200 50000.00', 'CREDIT 1120 50000.00']);
    const disbursementRow = (await q(f, `SELECT origin, method, amount::text FROM loan_disbursements WHERE id=$1`, [disbursementA])).rows[0];
    assert.deepEqual(disbursementRow, { origin: 'REAL_DISBURSEMENT', method: 'TRANSFER', amount: '50000.00' });
    assert.equal((await eventOf(f, 'loan_disbursement', disbursementA)).status, 'POSTED');
    await assertPortfolioReconciled(f, '50000.00', 'tras el desembolso');

    // Cobro de 5,000 por banco: 500 de interés de la primera cuota y 4,500 de capital.
    const payment = await invoke(postPayments, handlerRequest(f, f.ownerId, paymentBody(loanA, 5_000, 'TRANSFER', { reference: 'TRX-COB-1' })));
    assert.equal(payment.status, 201, JSON.stringify(payment.body));
    const paymentA = paymentId(payment);
    assert.deepEqual(await journalLines(f, 'payment', paymentA), ['DEBIT 1120 5000.00', 'CREDIT 1200 4500.00', 'CREDIT 4100 500.00']);
    await assertPortfolioReconciled(f, '45500.00', 'tras el cobro');
    // El interés se reconoce una sola vez y solo al cobro: el mayor de 4100
    // tiene exactamente lo cobrado como interés, ni el devengado del cuadro.
    assert.equal(await ledgerBalance(f, '4100'), '-500.00');
    const interestAllocated = (await q(f, `SELECT coalesce(sum(a.interest_amount),0)::text AS s FROM payment_allocations a JOIN payments p ON p.id=a.payment_id WHERE a.tenant_id=$1 AND p.status='CONFIRMED'`, [f.tenantId])).rows[0].s;
    assert.equal(interestAllocated, '500.00');
    assert.deepEqual(await coverage(f), []);

    // Anulación: reverso línea por línea; la cartera vuelve a 50,000.
    const voided = await invoke(postPaymentVoid, handlerRequest(f, f.ownerId, { reason: 'Cobro duplicado' }, { id: paymentA }));
    assert.equal(voided.status, 200, JSON.stringify(voided.body));
    assert.deepEqual(await journalLines(f, 'payment', paymentA, true), ['DEBIT 1200 4500.00', 'DEBIT 4100 500.00', 'CREDIT 1120 5000.00']);
    assert.equal((await eventOf(f, 'payment', paymentA)).status, 'REVERSED');
    assert.equal(await ledgerBalance(f, '4100'), '0.00', 'El interés anulado ya no está reconocido.');
    await assertPortfolioReconciled(f, '50000.00', 'tras la anulación');
    assert.deepEqual(await coverage(f), [], 'Un cobro anulado con su evento REVERSED no es huérfano.');
  });

  // =========================================================================
  let loanB: string;
  let loanC: string;
  let loanD: string;
  await t.test('2. workouts: sin efectivo, con hecho durable y la cartera cuadrada en cada paso', async () => {
    // (a) Conserva la cartera: capitaliza lo vencido (nada) → mismo capital.
    // 140: el capital sale del préstamo sustituido y entra en el resultante,
    // cada línea con su préstamo; el total de cartera no cambia.
    const first = await applyWorkout(f, loanA, { proposedPrincipal: 1, capitalizeOverdue: true });
    loanB = first.resultingLoanId;
    const eventSameCapital = await eventOf(f, 'loan_workout', first.workoutId);
    assert.equal(eventSameCapital.status, 'POSTED');
    assert.equal(eventSameCapital.amount, '50000.00');
    assert.deepEqual(await journalLines(f, 'loan_workout', first.workoutId), ['DEBIT 1200 50000.00', 'CREDIT 1200 50000.00']);
    assert.deepEqual(await componentsOf(f, eventSameCapital.id), [
      { component: 'PRINCIPAL_DECREASE', amount: '50000.00' }, { component: 'PRINCIPAL_INCREASE', amount: '50000.00' }
    ]);
    const byLoan = (await q(f, `SELECT line.loan_id AS "loanId", line.direction FROM accounting_journal_lines line
      WHERE line.tenant_id=$1 AND line.entry_id=$2 ORDER BY line.direction`, [f.tenantId, eventSameCapital.entryId])).rows;
    assert.deepEqual(byLoan, [{ loanId: loanA, direction: 'CREDIT' }, { loanId: loanB, direction: 'DEBIT' }],
      'La cartera sale del sustituido y entra en el resultante.');
    const internal = (await q(f, `SELECT origin, method, amount::text, cash_movement_id, cash_session_id FROM loan_disbursements WHERE tenant_id=$1 AND loan_id=$2`, [f.tenantId, loanB])).rows[0];
    assert.deepEqual(internal, { origin: 'WORKOUT_RESTRUCTURE_INTERNAL', method: 'INTERNAL', amount: '50000.00', cash_movement_id: null, cash_session_id: null });
    assert.equal((await q(f, `SELECT count(*)::int AS n FROM cash_movements WHERE tenant_id=$1 AND movement_type='LOAN_DISBURSEMENT'`, [f.tenantId])).rows[0].n, 0, 'Ningún billete se movió.');
    assert.equal((await q(f, `SELECT count(*)::int AS n FROM accounting_events WHERE tenant_id=$1 AND source_type='loan_disbursement' AND source_id=(SELECT id FROM loan_disbursements WHERE loan_id=$2)`, [f.tenantId, loanB])).rows[0].n, 0, 'El desembolso interno no se contabiliza como salida de dinero.');
    assert.equal((await q(f, `SELECT status FROM loans WHERE id=$1`, [loanA])).rows[0].status, 'CANCELED');
    await assertPortfolioReconciled(f, '50000.00', 'tras el workout sin cambio');
    // Reintento del mismo apply: replay, un solo hecho.
    const replay = await invoke(workouts.postWorkoutApply, handlerRequest(f, f.ownerId, { expectedWorkoutId: first.workoutId }, { id: first.workoutId }, first.key));
    assert.equal(replay.status, 200);
    assert.equal(replay.body.replayed, true);
    assert.equal((await q(f, `SELECT count(*)::int AS n FROM accounting_events WHERE tenant_id=$1 AND source_type='loan_workout'`, [f.tenantId])).rows[0].n, 1);
    // El desembolso interno no tiene reverso.
    const internalId = (await q(f, `SELECT id FROM loan_disbursements WHERE tenant_id=$1 AND loan_id=$2`, [f.tenantId, loanB])).rows[0].id;
    const refused = await invoke(postDisbursementReversal, handlerRequest(f, f.ownerId, { reason: 'Intento de reverso' }, { id: internalId }));
    assert.equal(refused.status, 409);
    assert.match(refused.body.message, /interno/);

    // (b) Un capital por encima del saldo vivo no es un workout: es inventar cartera.
    const invented = await invoke(workouts.postLoanWorkout, handlerRequest(f, f.ownerId, {
      workoutType: 'RESTRUCTURING', proposedPrincipal: 52_000, annualInterestRate: 12, installmentCount: 4,
      frequency: 'MONTHLY', firstPaymentDate: inDays(35), capitalizeOverdue: false, gracePeriodDays: 0,
      reason: 'Capital inventado', idempotencyKey: randomUUID()
    }, { loanId: loanB }));
    assert.equal(invented.status, 409);
    assert.equal(invented.body.code, 'PRINCIPAL_EXCEEDS_OUTSTANDING');
    assert.equal(invented.body.principalOutstanding, '50000.00');
    // Sube la cartera solo por capitalización: la primera cuota (500 de
    // interés) vence, y el analista capitaliza lo vencido → +500. En base de
    // efectivo ese interés nunca se reconoció: no es ingreso, queda como
    // capitalizado por realizar (1296, rol de la plantilla 2026.2).
    await q(f, `UPDATE installments SET due_date = CURRENT_DATE - 10 WHERE tenant_id=$1 AND loan_id=$2 AND installment_number=1`, [f.tenantId, loanB]);
    const second = await applyWorkout(f, loanB, { proposedPrincipal: 1, capitalizeOverdue: true });
    loanC = second.resultingLoanId;
    const increase = await eventOf(f, 'loan_workout', second.workoutId);
    assert.equal(increase.status, 'POSTED');
    assert.equal(increase.amount, '50500.00');
    assert.deepEqual(await componentsOf(f, increase.id), [
      { component: 'CAPITALIZATION', amount: '500.00' }, { component: 'PRINCIPAL_DECREASE', amount: '50000.00' },
      { component: 'PRINCIPAL_INCREASE', amount: '50500.00' }
    ]);
    const proposed = (await q(f, `SELECT proposed_snapshot AS terms FROM loan_workouts WHERE id=$1`, [second.workoutId])).rows[0].terms;
    assert.equal(proposed.capitalizedOverdueAmount, 500);
    assert.equal(proposed.principalOutstandingAtRequest, '50000.00');
    assert.deepEqual(await journalLines(f, 'loan_workout', second.workoutId),
      ['DEBIT 1200 50500.00', 'CREDIT 1200 50000.00', 'CREDIT 1296 500.00']);
    assert.equal(await ledgerBalance(f, '4100'), '0.00', 'Capitalizar no inventa ingreso.');
    assert.deepEqual(await coverage(f), []);
    await assertPortfolioReconciled(f, '50500.00', 'tras capitalizar');

    // (c) Refinanciación que baja la cartera: 40,000 sobre 50,500 → −10,500 de
    // condonación explícita. Los 500 capitalizados que nunca fueron ingreso la
    // absorben primero: la pérdida real es 10,000.
    const third = await applyWorkout(f, loanC, { workoutType: 'REFINANCING', proposedPrincipal: 40_000 });
    loanD = third.resultingLoanId;
    const decrease = await eventOf(f, 'loan_workout', third.workoutId);
    assert.equal(decrease.status, 'UNMAPPED');
    assert.deepEqual(await componentsOf(f, decrease.id), [
      { component: 'CAPITALIZATION_TRANSFERRED', amount: '500.00' }, { component: 'PRINCIPAL_DECREASE', amount: '50500.00' },
      { component: 'PRINCIPAL_INCREASE', amount: '40000.00' }, { component: 'WRITEDOWN', amount: '10000.00' }
    ]);
    const loss = await withBranch(f, async () => accountingService.createAccount(owner(f, {
      parentId: await accountId(f, '51'), code: '5111', name: 'Pérdida por condonación de capital'
    })));
    await withBranch(f, () => accountingService.saveAccountRole(owner(f, {
      roleCode: 'WORKOUT_PRINCIPAL_WRITEDOWN', currency: 'DOP', accountId: loss.id, changeReason: 'Condonación de capital.'
    })));
    await withBranch(f, () => accountingService.resolveUnmapped(owner(f, {}, { unmappedId: decrease.unmappedId })));
    assert.deepEqual(await journalLines(f, 'loan_workout', third.workoutId),
      ['DEBIT 1200 40000.00', 'DEBIT 1296 500.00', 'DEBIT 5111 10000.00', 'CREDIT 1200 50500.00']);
    assert.equal(await ledgerBalance(f, '1296'), '0.00', 'Lo capitalizado por realizar salió con la condonación.');
    await assertPortfolioReconciled(f, '40000.00', 'tras refinanciar a la baja');
    assert.deepEqual(await coverage(f), []);
    // Cada préstamo sustituido conserva su historia y su vínculo.
    const chain = (await q(f, `SELECT id, status, predecessor_loan_id FROM loans WHERE tenant_id=$1 AND id = ANY($2::uuid[]) ORDER BY created_at`, [f.tenantId, [loanA, loanB, loanC, loanD]])).rows;
    assert.deepEqual(chain.map((row: any) => [row.status, row.predecessor_loan_id]), [
      ['CANCELED', null], ['CANCELED', loanA], ['CANCELED', loanB], ['ACTIVE', loanC]
    ]);
  });

  // =========================================================================
  await t.test('3. un cobro que esperaba cuenta y se anula pasa a CANCELED y sale de la cola', async () => {
    const card = await invoke(postPayments, handlerRequest(f, f.ownerId, paymentBody(loanD, 1_000, 'CARD', { reference: 'AUTH-COB-1' })));
    assert.equal(card.status, 201, JSON.stringify(card.body));
    const cardId = paymentId(card);
    const unmapped = await eventOf(f, 'payment', cardId);
    assert.equal(unmapped.status, 'UNMAPPED');
    const voided = await invoke(postPaymentVoid, handlerRequest(f, f.ownerId, { reason: 'Tarjeta rechazada' }, { id: cardId }));
    assert.equal(voided.status, 200, JSON.stringify(voided.body));
    const canceled = await eventOf(f, 'payment', cardId);
    assert.equal(canceled.status, 'CANCELED');
    assert.equal(canceled.entryId, null);
    const queue = (await q(f, `SELECT status, resolved_entry_id FROM accounting_unmapped_operations WHERE id=$1`, [unmapped.unmappedId])).rows[0];
    assert.deepEqual(queue, { status: 'CANCELED', resolved_entry_id: null });
    // Ya no se puede "resolver": no hay cobro que asentar.
    await rejects(
      withBranch(f, () => accountingService.resolveUnmapped(owner(f, {}, { unmappedId: unmapped.unmappedId }))),
      'ACCOUNTING_UNMAPPED_ALREADY_RESOLVED'
    );
    assert.deepEqual(await journalLines(f, 'payment', cardId), []);
    await assertPortfolioReconciled(f, '40000.00', 'tras anular el cobro sin cuenta');
    assert.deepEqual(await coverage(f), []);
    // Por SQL tampoco: un hecho CANCELED es terminal.
    await assert.rejects(
      q(f, `UPDATE accounting_events SET status='UNMAPPED' WHERE id=$1`, [canceled.id]),
      (error: any) => String(error.message).includes('ACCOUNTING_EVENT_INVALID_TRANSITION')
    );
  });

  // =========================================================================
  await t.test('4. mora: solo al cobro; la condonación no toca el mayor y queda trazada', async () => {
    const loan = await seedOverdueLoan(g);
    // La cuota está vencida y la mora corre, pero no hay ingreso ni cuenta por cobrar de mora en el mayor.
    assert.equal(await ledgerBalance(g, '4200'), '0.00');
    const installmentId = (await q(g, `SELECT id FROM installments WHERE tenant_id=$1 AND loan_id=$2 AND installment_number=1`, [g.tenantId, loan])).rows[0].id;
    const waived = await invoke(postLateFeeWaiver, handlerRequest(g, g.ownerId, {
      installmentId, amount: 2, reason: 'Cliente puntual hasta hoy', idempotencyKey: randomUUID()
    }, { loanId: loan }));
    assert.equal(waived.status, 201, JSON.stringify(waived.body));
    // Trazable: fila propia con lo devengado en ese momento, y auditoría.
    const waiver = (await q(g, `SELECT amount::text, accrued_at_waiver::text AS accrued FROM loan_late_fee_waivers WHERE tenant_id=$1 AND installment_id=$2`, [g.tenantId, installmentId])).rows[0];
    assert.deepEqual(waiver, { amount: '2.00', accrued: '2.00' });
    assert.equal((await q(g, `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND action='LOAN_LATE_FEE_WAIVED'`, [g.tenantId])).rows[0].n, 1);
    // Nunca fue reconocida: nada que reversar, ningún hecho contable.
    assert.equal((await q(g, `SELECT count(*)::int AS n FROM accounting_events WHERE tenant_id=$1`, [g.tenantId])).rows[0].n, 0);
    assert.equal(await ledgerBalance(g, '4200'), '0.00');
    // El cobro posterior de 108 no reconoce mora: 100 capital, 8 interés.
    const payment = await invoke(postPayments, handlerRequest(g, g.ownerId, paymentBody(loan, 108, 'TRANSFER', { reference: 'TRX-MOR-1' })));
    assert.equal(payment.status, 201, JSON.stringify(payment.body));
    const id = paymentId(payment);
    const allocation = (await q(g, `SELECT principal_amount::text AS p, interest_amount::text AS i, late_fee_amount::text AS l FROM payment_allocations WHERE tenant_id=$1 AND payment_id=$2`, [g.tenantId, id])).rows[0];
    assert.deepEqual(allocation, { p: '100.00', i: '8.00', l: '0.00' });
    assert.deepEqual(await journalLines(g, 'payment', id), ['DEBIT 1120 108.00', 'CREDIT 1200 100.00', 'CREDIT 4100 8.00']);
    assert.equal(await ledgerBalance(g, '4200'), '0.00');
    // Un segundo préstamo con la mora sin condonar: los 2 entran a 4200 al cobrarse, y solo entonces.
    const other = await seedOverdueLoan(g);
    const collected = await invoke(postPayments, handlerRequest(g, g.ownerId, paymentBody(other, 110, 'TRANSFER', { reference: 'TRX-MOR-2' })));
    assert.equal(collected.status, 201, JSON.stringify(collected.body));
    assert.deepEqual(await journalLines(g, 'payment', paymentId(collected)), ['DEBIT 1120 110.00', 'CREDIT 1200 100.00', 'CREDIT 4100 8.00', 'CREDIT 4200 2.00']);
    assert.equal(await ledgerBalance(g, '4200'), '-2.00');
    assert.deepEqual(await coverage(g), []);
  });

  // =========================================================================
  await t.test('5. cargos de originación: sale el capital; el cargo se reconoce al cobrarse', async () => {
    const loan = await seedReadyLoan(f, 50_000, [{ description: 'Gastos de cierre', amount: 1_000 }]);
    const disbursementId = await disburse(f, loan, { method: 'CASH', cashSessionId: sessionId, denominationLines: [note(f, '2000.00', 25)] });
    const movement = (await q(f, `SELECT amount::text FROM cash_movements WHERE tenant_id=$1 AND source_type='loan_disbursement' AND source_id=$2`, [f.tenantId, disbursementId])).rows[0];
    assert.equal(movement.amount, '50000.00', 'Salen exactamente 50,000: el cargo no se retiene del desembolso.');
    assert.deepEqual(await journalLines(f, 'loan_disbursement', disbursementId), ['DEBIT 1200 50000.00', 'CREDIT 1105 50000.00']);
    const first = (await q(f, `SELECT principal_amount::text AS p, interest_amount::text AS i, total_amount::text AS t FROM installments WHERE tenant_id=$1 AND loan_id=$2 AND installment_number=1`, [f.tenantId, loan])).rows[0];
    assert.equal(first.i, '500.00');
    assert.equal(Number(first.t) - Number(first.p) - Number(first.i), 1000, 'El cargo va sumado a la primera cuota.');
    await assertPortfolioReconciled(f, '90000.00', 'tras el desembolso con cargo');
    // Cobra 1,500: 500 de interés y 1,000 del cargo; nada de capital.
    const payment = await invoke(postPayments, handlerRequest(f, f.cashierId, paymentBody(loan, 1_500, 'CASH', {
      cashSessionId: sessionId, receivedDenominationLines: [note(f, '1000.00', 1), note(f, '500.00', 1)]
    })));
    assert.equal(payment.status, 201, JSON.stringify(payment.body));
    const id = paymentId(payment);
    const allocation = (await q(f, `SELECT principal_amount::text AS p, interest_amount::text AS i, charges_amount::text AS c FROM payment_allocations WHERE tenant_id=$1 AND payment_id=$2`, [f.tenantId, id])).rows[0];
    assert.deepEqual(allocation, { p: '0.00', i: '500.00', c: '1000.00' });
    assert.deepEqual(await journalLines(f, 'payment', id), ['DEBIT 1105 1500.00', 'CREDIT 4100 500.00', 'CREDIT 4300 1000.00']);
    await assertPortfolioReconciled(f, '90000.00', 'tras cobrar el cargo');
    assert.deepEqual(await coverage(f), []);
  });

  // =========================================================================
  await t.test('6. nómina: aprobar devenga (UNMAPPED hasta asignar roles); anular reversa', async () => {
    const employee = (await q(f,
      `INSERT INTO employees (tenant_id, employee_code, first_name, last_name, position, hired_on, base_salary, currency, created_by)
       VALUES ($1, $2, 'Ana', 'Pérez', 'Cajera', '2026-01-01', 40000, 'DOP', $3) RETURNING id`,
      [f.tenantId, `EMP-${randomUUID().slice(0, 6)}`, f.ownerId])).rows[0].id;
    const advance = (await q(f,
      `INSERT INTO employee_advances (tenant_id, employee_id, granted_on, amount, currency, installments, installment_amount, outstanding, reason, created_by)
       VALUES ($1, $2, '2026-08-01', 3000, 'DOP', 3, 1000, 3000, 'Adelanto de prueba', $3) RETURNING id`,
      [f.tenantId, employee, f.ownerId])).rows[0].id;
    async function calculatedPeriod(code: string) {
      const periodId = (await q(f,
        `INSERT INTO payroll_periods (tenant_id, code, name, starts_on, ends_on, pay_date, pay_frequency, currency, status,
           employee_count, total_gross, total_deductions, total_net, calculated_at, calculated_by, created_by)
         VALUES ($1, $2, $2, $3, $4, $4, 'MONTHLY', 'DOP', 'CALCULATED', 1, 40000, 2148, 37852, CURRENT_TIMESTAMP, $5, $5)
         RETURNING id`,
        [f.tenantId, code, code === 'NOM-A' ? '2026-08-01' : '2026-09-01', code === 'NOM-A' ? '2026-08-31' : '2026-09-30', f.ownerId])).rows[0].id;
      const itemId = (await q(f,
        `INSERT INTO payroll_items (tenant_id, period_id, employee_id, employee_snapshot, base_salary_snapshot, currency, gross_amount, deductions_amount, net_amount)
         VALUES ($1, $2, $3, '{"fullName":"Ana Pérez"}'::jsonb, 40000, 'DOP', 40000, 2148, 37852) RETURNING id`,
        [f.tenantId, periodId, employee])).rows[0].id;
      await q(f,
        `INSERT INTO payroll_item_lines (tenant_id, item_id, advance_id, kind, code, label, calculation, amount, source) VALUES
           ($1, $2, NULL, 'EARNING', 'BASE', 'Sueldo', 'FIXED', 40000, 'BASE'),
           ($1, $2, NULL, 'DEDUCTION', 'RET', 'Retención', 'PERCENT_OF_BASE', 1148, 'RULE'),
           ($1, $2, $3, 'DEDUCTION', 'ADV', 'Adelanto', 'FIXED', 1000, 'ADVANCE')`,
        [f.tenantId, itemId, advance]);
      return periodId as string;
    }
    const periodA = await calculatedPeriod('NOM-A');
    const approved = await invoke(payroll.postPayrollApproval, handlerRequest(f, f.ownerId, {}, { id: periodA }));
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    const accrual = await eventOf(f, 'payroll_period', periodA);
    assert.equal(accrual.status, 'UNMAPPED', 'Sin roles de nómina no se inventa ninguna cuenta.');
    assert.equal(accrual.amount, '40000.00');
    assert.deepEqual(await componentsOf(f, accrual.id), [
      { component: 'ADVANCE_RECOVERY', amount: '1000.00' },
      { component: 'DEDUCTIONS_WITHHELD', amount: '1148.00' },
      { component: 'GROSS_EARNINGS', amount: '40000.00' },
      { component: 'NET_PAYABLE', amount: '37852.00' }
    ]);
    const pending = (await q(f, `SELECT description FROM accounting_unmapped_operations WHERE id=$1`, [accrual.unmappedId])).rows[0];
    assert.match(pending.description, /PAYROLL_EXPENSE/);
    // 122: el adelanto no tiene rol asignable (su otorgamiento no está
    // modelado); su descuento va al neto por pagar.
    assert.doesNotMatch(pending.description, /EMPLOYEE_ADVANCES_RECEIVABLE/);
    const bankAccountId = await accountId(f, '1120');
    await rejects(
      withBranch(f, () => accountingService.saveAccountRole(owner(f, {
        roleCode: 'EMPLOYEE_ADVANCES_RECEIVABLE', currency: 'DOP', accountId: bankAccountId,
        changeReason: 'Intento de asignar un rol bloqueado.'
      }))),
      'ACCOUNTING_ROLE_BLOCKED'
    );
    assert.deepEqual(await coverage(f), []);
    // El contable asigna las cuatro cuentas; la cola asienta el devengo completo.
    // Subcuentas propias bajo su grupo del plan (138).
    const accounts: Array<[string, string, string, string]> = [
      ['PAYROLL_EXPENSE', '5201', 'Sueldos y salarios', '52'],
      ['PAYROLL_NET_PAYABLE', '2301', 'Nómina por pagar', '23'],
      ['PAYROLL_DEDUCTIONS_PAYABLE', '2302', 'Retenciones por pagar', '23']
    ];
    for (const [role, code, name, parentCode] of accounts) {
      const account = await withBranch(f, async () => accountingService.createAccount(owner(f, { parentId: await accountId(f, parentCode), code, name })));
      await withBranch(f, () => accountingService.saveAccountRole(owner(f, {
        roleCode: role, currency: 'DOP', accountId: account.id, changeReason: `Cuenta de ${name.toLowerCase()}.`
      })));
    }
    await withBranch(f, () => accountingService.resolveUnmapped(owner(f, {}, { unmappedId: accrual.unmappedId })));
    assert.deepEqual(await journalLines(f, 'payroll_period', periodA), [
      'DEBIT 5201 40000.00', 'CREDIT 2301 38852.00', 'CREDIT 2302 1148.00'
    ], 'El neto por pagar incluye el adelanto descontado: la obligación antes de compensar adelantos.');
    assert.equal((await eventOf(f, 'payroll_period', periodA)).status, 'POSTED');
    // Segunda nómina: con roles ya asignados se asienta al aprobar; anularla reversa.
    const periodB = await calculatedPeriod('NOM-B');
    const approvedB = await invoke(payroll.postPayrollApproval, handlerRequest(f, f.ownerId, {}, { id: periodB }));
    assert.equal(approvedB.status, 200, JSON.stringify(approvedB.body));
    assert.equal((await eventOf(f, 'payroll_period', periodB)).status, 'POSTED');
    const canceled = await invoke(payroll.postPayrollCancellation, handlerRequest(f, f.ownerId, { reason: 'Nómina calculada con datos incorrectos' }, { id: periodB }));
    assert.equal(canceled.status, 200, JSON.stringify(canceled.body));
    assert.equal((await eventOf(f, 'payroll_period', periodB)).status, 'REVERSED');
    assert.deepEqual(await journalLines(f, 'payroll_period', periodB, true), [
      'DEBIT 2301 38852.00', 'DEBIT 2302 1148.00', 'CREDIT 5201 40000.00'
    ]);
    assert.equal(await ledgerBalance(f, '5201'), '40000.00', 'Solo queda el gasto de la nómina vigente.');
    assert.deepEqual(await coverage(f), []);
  });

  // =========================================================================
  await t.test('7. un hecho de negocio sin evento aparece como huérfano', async () => {
    // Un workout "aplicado" que nunca pasó por el motor contable.
    const orphan = randomUUID();
    await q(g,
      `INSERT INTO loan_workouts (id, tenant_id, source_loan_id, resulting_loan_id, workout_type, status, reason,
         previous_snapshot, proposed_snapshot, proposed_schedule, requested_by, idempotency_key, applied_by, applied_at)
       SELECT $1, $2, id, id, 'RESTRUCTURING', 'APPLIED', 'Huérfano de prueba', '{}', '{}', '[]', $3, $4, $3, CURRENT_TIMESTAMP
         FROM loans WHERE tenant_id = $2 LIMIT 1`,
      [orphan, g.tenantId, g.ownerId, randomUUID()]);
    const found = (await coverage(g)).filter((row: any) => row.sourceId === orphan);
    assert.equal(found.length, 1);
    assert.equal(found[0].sourceType, 'loan_workout');
    assert.equal(found[0].problem, 'MISSING_EVENT');
    assert.deepEqual(found[0].expectedStatuses, ['POSTED', 'UNMAPPED', 'NO_GL_EFFECT']);
    await q(g, `DELETE FROM loan_workouts WHERE id=$1`, [orphan]);
    assert.deepEqual(await coverage(g), []);
    // Y la cobertura de la otra empresa no ve nada ajeno.
    assert.deepEqual(await coverage(f), []);
  });

  // =========================================================================
  await t.test('8. RLS: el rol no evita RLS, sin contexto no ve hechos, la verificación los ve empresa por empresa', async () => {
    const client = await pool.connect();
    try {
      const role = (await client.query(`SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user`)).rows[0];
      assert.deepEqual(role, { rolbypassrls: false, rolsuper: false });
      const forced = (await client.query(
        `SELECT count(*)::int AS n FROM pg_class WHERE relname IN ('accounting_events','loans','payments','loan_workouts','payroll_periods','loan_disbursements','branches')
           AND relrowsecurity AND relforcerowsecurity`
      )).rows[0].n;
      assert.equal(forced, 7, 'RLS sigue forzada para todos, dueño incluido.');
      // Sin contexto de empresa (una empresa que no existe) no se ve nada.
      await client.query(`SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false)`);
      const blind = (await client.query(`SELECT count(*)::int AS n FROM accounting_events`)).rows[0].n;
      assert.equal(blind, 0, 'Sin contexto de empresa, RLS oculta todos los hechos.');
      let total = 0;
      for (const tenantId of [f.tenantId, g.tenantId]) {
        await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
        total += (await client.query(`SELECT count(*)::int AS n FROM accounting_events`)).rows[0].n;
      }
      await client.query(`SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', false)`);
      assert.ok(total >= 12, `Con contexto por empresa se ven los hechos (${total}).`);
      // La verificación 121, tal como la ejecuta migrate.sh (solo lectura), examina las empresas y sus hechos.
      const notices: string[] = [];
      client.on('notice', (notice) => notices.push(String(notice.message)));
      const sql = readFileSync(new URL('../../database/algocredito_verify_121_accounting_business_events.sql', import.meta.url), 'utf8')
        .split('\n').filter((line) => !line.startsWith('\\set')).join('\n');
      await client.query('BEGIN');
      await client.query('SET LOCAL default_transaction_read_only = on');
      const result = await client.query(sql);
      await client.query('ROLLBACK');
      const last = Array.isArray(result) ? result[result.length - 1] : result;
      assert.equal((last as any).rows[0].resultado, 'VERIFY 121 OK');
      const summary = notices.find((line) => line.startsWith('VERIFY 121:'));
      assert.ok(summary, 'La verificación informa cuántas empresas y hechos examinó.');
      const examined = Number(/(\d+) hechos revisados/.exec(summary!)?.[1]);
      assert.ok(examined >= 12, `La verificación vio los hechos bajo RLS forzada (${summary}).`);
    } finally {
      client.release();
    }
  });
});

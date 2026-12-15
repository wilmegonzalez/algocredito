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
import { useCashRecognition } from './helpers/accounting-policy.js';

/**
 * Caja de punta a punta por los SERVICIOS, contra PostgreSQL y con el plan de
 * cuentas puesto.
 *
 * La auditoría final encontró que confirmar una entrega, despachar o recibir
 * un traspaso y resolver una diferencia reventaban en el servicio mientras
 * todas las pruebas pasaban: llamaban a los repositorios. Aquí no hay
 * repositorio que valga: cada paso entra por la función que atiende la
 * petición, y cada asiento se comprueba cuenta por cuenta.
 *
 * Lo que se demuestra, en orden:
 *   1. bóveda: día, fondeo y custodia del oficial con su libro de billetes;
 *   2. entrega al cajero confirmada por el servicio, y dos entregas
 *      simultáneas sobre el último efectivo de la custodia;
 *   3. movimientos idempotentes bajo reintento concurrente;
 *   4. cobro en efectivo y su anulación, cobro bancario y con tarjeta;
 *   5. desembolso en efectivo por el ciclo real del préstamo, su reverso
 *      formal y la negativa del reverso genérico;
 *   6. cuadre a ciegas con faltante: el expediente se compensa en la gaveta,
 *      nunca en la bóveda, y la jornada cierra tras devolver el efectivo;
 *   7. cierre de custodia contra el libro del oficial y cierre del día;
 *   8. un día cerrado no recibe movimientos ni reaperturas;
 *   9. traspasos: el oficial no despacha lo que no tiene; una recepción
 *      rechazada vuelve a su origen antes de cerrar el expediente;
 *  10. las guardas de la base sobre los insumos del esperado;
 *  11. la jornada abre en cero y el módulo apagado no opera;
 *  7b y 13. una custodia cerrada es terminal y la reapertura exige la fecha
 *      viva (VAULT-INV-010, ADR-007).
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: Caja por los servicios, con contabilidad real', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const vaultRepository = await import('../src/modules/cash/cash-vault.repository.js');
  const denominationRepository = await import('../src/modules/cash/cash-denomination.repository.js');
  const cashRepository = await import('../src/modules/cash/cash.repository.js');
  const vaultService = await import('../src/modules/cash/cash-vault.service.js');
  const vaultDayService = await import('../src/modules/cash/cash-vault-day.service.js');
  const cashService = await import('../src/modules/cash/cash.service.js');
  const deliveryService = await import('../src/modules/cash/cash-fund-delivery.service.js');
  const deliveryRepository = await import('../src/modules/cash/cash-fund-delivery.repository.js');
  const ledger = await import('../src/modules/accounting/accounting-ledger.service.js');
  const accounting = await import('../src/modules/accounting/accounting.service.js');
  const transfersService = await import('../src/modules/cash/cash-transfers.service.js');
  const differencesService = await import('../src/modules/cash/cash-differences.service.js');
  const auditsService = await import('../src/modules/cash/cash-audits.service.js');
  const officers = await import('../src/modules/cash/cash-officers.repository.js');
  const cashiers = await import('../src/modules/cash/cash-cashiers.repository.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { postPaymentVoid } = await import('../src/modules/payments/payment-void.service.js');
  const { postLoanDisbursement } = await import('../src/modules/loans/loans.service.js');
  const { postDisbursementReversal } = await import('../src/modules/financial-operations/financial-operations.service.js');

  const OWNER_PASSWORD = 'Prueba-Caja-2026!';
  let f: CashFixture;
  let g: CashFixture;
  let h: CashFixture;
  const legacyFixtures: CashFixture[] = [];
  const additionalUsers: string[] = [];
  let loanForPayments: string;
  let loanForDisbursement: string;

  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 119);
    f = await seedCashTenant(setup, { label: 'Servicios', cashFunctions: true });
    g = await seedCashTenant(setup, { label: 'Traspasos', cashFunctions: true });
    h = await seedCashTenant(setup, { label: 'Reapertura', cashFunctions: true });
    for (const label of ['Recuperación período abierto', 'Recuperación período cerrado']) {
      legacyFixtures.push(await seedCashTenant(setup, { label, cashFunctions: true }));
    }
    // El reparto del cobro contra la caja, en base de efectivo (140).
    for (const fixture of [f, g, h, ...legacyFixtures]) await useCashRecognition(setup, fixture.tenantId, fixture.ownerId);
    for (const fixture of [f, g, h]) {
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [fixture.tenantId]);
      await setup.query(
        `UPDATE organizations
            SET require_identity_document_for_disbursement = false,
                require_signed_contract_for_disbursement = false,
                require_signed_contract_copy_for_disbursement = false
          WHERE id = $1`,
        [fixture.tenantId]
      );
      await setup.query(
        `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
         SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days'
           FROM plans WHERE code = 'ESSENTIAL'`,
        [fixture.tenantId]
      );
      await setup.query(
        'UPDATE users SET password_hash = $2 WHERE id = $1',
        [fixture.ownerId, await bcrypt.hash(OWNER_PASSWORD, 4)]
      );
    }
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    const clientId = randomUUID();
    await setup.query(
      `INSERT INTO clients
        (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by,
         reviewed_at, approval_status, status, policy_version_id, policy_snapshot,
         origin_branch_id, servicing_branch_id)
       VALUES ($1, $2, 'Ana', 'Gómez', '8095550101', $3, $3,
               CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE', $4, '{}'::jsonb, $5, $5)`,
      [clientId, f.tenantId, f.ownerId, f.policyVersionId, f.branchId]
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
      [loanForPayments, f.tenantId, clientId, `PG-SVC-${randomUUID().slice(0, 6)}`,
        f.ownerId, f.policyVersionId, f.branchId]
    );
    await setup.query(
      `INSERT INTO installments
        (tenant_id, loan_id, installment_number, due_date, principal_amount,
         interest_amount, total_amount, paid_amount, balance_after, status)
       VALUES
         ($1, $2, 1, DATE '2026-08-01', 100.00, 10.00, 110.00, 0, 110.00, 'PENDING'),
         ($1, $2, 2, DATE '2026-09-01', 100.00, 10.00, 110.00, 0, 0.00, 'PENDING')`,
      [f.tenantId, loanForPayments]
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
         $1, $2, $3, $4, 'DOP', 50000, 12, 4, 'MONTHLY',
         ((CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date + interval '1 month')::date,
         1250, 51250, 'READY_FOR_DISBURSEMENT', $5, CURRENT_TIMESTAMP, $5,
         $6, '{}'::jsonb, $7, $7
       )`,
      [loanForDisbursement, f.tenantId, clientId, `PG-DES-${randomUUID().slice(0, 6)}`,
        f.ownerId, f.policyVersionId, f.branchId]
    );
  } finally {
    setup.release();
  }

  t.after(async () => {
    const ownerUrl = process.env.SECURITY_SWEEP_OWNER_URL;
    const cleanupPool = ownerUrl ? new (await import('pg')).Pool({ connectionString: ownerUrl }) : pool;
    const cleanup = await cleanupPool.connect();
    try {
      for (const fixture of [f, g, h, ...legacyFixtures]) await purgeTenant(cleanup, fixture.tenantId);
      await cleanup.query(
        'DELETE FROM users WHERE id = ANY($1::uuid[])',
        [[...additionalUsers, ...[f, g, h, ...legacyFixtures].flatMap((fixture) => [fixture.ownerId, fixture.officerId, fixture.cashierId])]]
      );
    } finally {
      cleanup.release();
      if (cleanupPool !== pool) await cleanupPool.end();
      await pool.end();
    }
  });

  // --- Peticiones ----------------------------------------------------------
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
  /** Petición completa para los handlers de pagos y préstamos. */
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
    // Los handlers de pagos y préstamos operan sobre una sucursal concreta.
    branchContext: {
      ...fixture.branchContext,
      mode: 'BRANCH',
      branchId: fixture.branchId
    }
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

  // --- Lecturas ------------------------------------------------------------
  const q = (fixture: CashFixture, sql: string, params: unknown[] = []) =>
    withTenant(fixture.tenantId, (client) => client.query(sql, params));
  async function vaultOf(fixture: CashFixture) {
    return withTenant(fixture.tenantId, (client) => vaultRepository.ensureVault(client, {
      tenantId: fixture.tenantId, branchId: fixture.branchId,
      currency: fixture.currency, actorId: fixture.ownerId
    }));
  }
  async function vaultBalance(fixture: CashFixture) {
    const vault = await vaultOf(fixture);
    return withTenant(fixture.tenantId, (client) => vaultRepository.vaultBalance(client, fixture.tenantId, vault.id));
  }
  async function vaultInventory(fixture: CashFixture, faceValue: string) {
    const vault = await vaultOf(fixture);
    const rows = await withTenant(fixture.tenantId, (client) => vaultRepository.vaultInventory(client, fixture.tenantId, vault.id));
    return rows.find((row: any) => row.denominationId === fixture.denominations.get(faceValue))?.quantity ?? 0;
  }
  async function cashierQuantity(fixture: CashFixture, sessionId: string, faceValue: string) {
    return withTenant(fixture.tenantId, (client) => denominationRepository.expectedQuantityForDenomination(
      client, fixture.tenantId, sessionId, fixture.denominations.get(faceValue)!
    ));
  }
  async function officerQuantity(fixture: CashFixture, custodyId: string, faceValue: string) {
    const rows = await withTenant(fixture.tenantId, (client) => denominationRepository.officerInventory(client, fixture.tenantId, custodyId));
    return rows.find((row) => row.denominationId === fixture.denominations.get(faceValue))?.expectedQuantity ?? 0;
  }
  async function expectedCash(fixture: CashFixture, sessionId: string) {
    const summary = await withTenant(fixture.tenantId, (client) => cashRepository.sessionSummary(client, fixture.tenantId, sessionId));
    return summary.find((line: any) => line.code === 'CASH')?.expectedAmount ?? '0.00';
  }
  /** El asiento de un hecho: cuenta debitada, acreditada, importe y estado. */
  /** Saldo de la cuenta de tránsito (128): cero salvo traspasos en camino. */
  async function transitBalance(fixture: CashFixture) {
    return (await q(fixture,
      `SELECT coalesce(sum(CASE WHEN line.direction='DEBIT' THEN line.amount ELSE -line.amount END), 0)::numeric(18,2)::text AS saldo
         FROM accounting_journal_lines line
         JOIN accounting_journal_entries entry ON entry.id = line.entry_id AND entry.tenant_id = line.tenant_id
         JOIN accounting_chart_of_accounts account ON account.id = line.account_id
        WHERE line.tenant_id = $1 AND account.code = '1110' AND entry.entry_kind = 'POSTING'`,
      [fixture.tenantId])).rows[0].saldo as string;
  }
  async function journal(fixture: CashFixture, sourceType: string, sourceId: string) {
    const rows = (await q(fixture,
      `SELECT entry.operation_type AS "operationType", entry.status, entry.amount::text,
              line.direction, account.code
         FROM accounting_journal_entries entry
         JOIN accounting_journal_lines line ON line.entry_id = entry.id AND line.tenant_id = entry.tenant_id
         JOIN accounting_chart_of_accounts account ON account.id = line.account_id
        WHERE entry.tenant_id = $1 AND entry.source_type = $2 AND entry.source_id = $3
          AND entry.entry_kind = 'POSTING'
        ORDER BY entry.created_at, line.direction`,
      [fixture.tenantId, sourceType, sourceId])).rows;
    if (!rows.length) return null;
    const first = rows[0];
    return {
      operationType: first.operationType as string,
      status: first.status as string,
      amount: first.amount as string,
      debit: rows.find((row: any) => row.direction === 'DEBIT')?.code as string,
      credit: rows.find((row: any) => row.direction === 'CREDIT')?.code as string,
      entries: new Set(rows.map((row: any) => row.operationType)).size
    };
  }
  /** Todas las líneas del asiento vigente de un hecho, cuenta e importe. */
  async function journalLines(fixture: CashFixture, sourceType: string, sourceId: string) {
    const rows = (await q(fixture,
      `SELECT line.direction, account.code, line.amount::text AS amount
         FROM accounting_journal_entries entry
         JOIN accounting_journal_lines line ON line.entry_id = entry.id AND line.tenant_id = entry.tenant_id
         JOIN accounting_chart_of_accounts account ON account.id = line.account_id
        WHERE entry.tenant_id = $1 AND entry.source_type = $2 AND entry.source_id = $3
          AND entry.entry_kind = 'POSTING' AND entry.reversal_of_entry_id IS NULL
        ORDER BY line.direction DESC, account.code`,
      [fixture.tenantId, sourceType, sourceId])).rows;
    return rows.map((row: any) => `${row.direction} ${row.code} ${row.amount}`);
  }
  async function balances(fixture: CashFixture) {
    const rows = (await q(fixture,
      `SELECT account.code,
              coalesce(sum(CASE WHEN line.direction = 'DEBIT' THEN line.amount ELSE -line.amount END), 0)::text AS balance
         FROM accounting_chart_of_accounts account
         LEFT JOIN accounting_journal_lines line ON line.account_id = account.id
        WHERE account.tenant_id = $1
        GROUP BY account.code`,
      [fixture.tenantId])).rows;
    return Object.fromEntries(rows.map((row: any) => [row.code, row.balance])) as Record<string, string>;
  }
  const rejects = (promise: Promise<unknown>, code: string) =>
    assert.rejects(promise, (error: any) => error?.code === code, `esperaba ${code}`);

  // =========================================================================
  // 1. Bóveda: día, fondeo y custodia del oficial
  // =========================================================================
  let vaultId: string;
  let custodyId: string;
  await t.test('1. la bóveda abre el día, se fondea y asigna custodia con billetes', async () => {
    await withBranch(f, () => vaultDayService.openVaultDay(owner(f, {
      branchId: f.branchId, currency: f.currency, lines: [], notes: 'Apertura', idempotencyKey: randomUUID()
    })));
    await withBranch(f, () => vaultService.fundVault(owner(f, {
      branchId: f.branchId, currency: f.currency, amount: 1000000,
      lines: [note(f, '2000.00', 500)], reason: 'Fondeo inicial', idempotencyKey: randomUUID()
    })));
    vaultId = (await vaultOf(f)).id;
    const funding = (await q(f, `SELECT id FROM cash_vault_movements WHERE tenant_id=$1 AND vault_id=$2 AND source_type='VAULT_FUNDING'`, [f.tenantId, vaultId])).rows[0];
    assert.deepEqual(
      await journal(f, 'cash_vault_movement', funding.id),
      { operationType: 'VAULT_FUNDING', status: 'POSTED', amount: '1000000.00', debit: '1100', credit: '1120', entries: 1 }
    );

    await withTenant(f.tenantId, async (client) => {
      await officers.createAssignment(client, {
        tenantId: f.tenantId, branchId: f.branchId, vaultId, officerUserId: f.officerId,
        reason: 'Oficial de prueba', actorId: f.ownerId, effectiveFrom: '2026-01-01', effectiveUntil: null
      });
      await cashiers.createAssignment(client, {
        tenantId: f.tenantId, branchId: f.branchId, vaultId, cashRegisterId: f.registerId,
        currency: f.currency, cashierUserId: f.cashierId, reason: 'Cajero de prueba',
        actorId: f.ownerId, effectiveFrom: '2026-01-01', effectiveUntil: null
      });
    });
    const custody = await withBranch(f, () => vaultService.openCustody(officer(f, {
      branchId: f.branchId, currency: f.currency, lines: [note(f, '2000.00', 300)], idempotencyKey: randomUUID()
    })));
    custodyId = custody.id;
    assert.equal(await vaultBalance(f), '400000.00');
    assert.equal(await vaultInventory(f, '2000.00'), 200);
    assert.equal(await officerQuantity(f, custodyId, '2000.00'), 300, 'El libro del oficial recibe los billetes asignados.');
    const allocation = (await q(f, `SELECT id FROM cash_vault_movements WHERE tenant_id=$1 AND source_type='OFFICER_ALLOCATION' AND source_id=$2`, [f.tenantId, custodyId])).rows[0];
    assert.deepEqual(
      await journal(f, 'cash_vault_movement', allocation.id),
      { operationType: 'OFFICER_FUNDING', status: 'POSTED', amount: '600000.00', debit: '1108', credit: '1100', entries: 1 }
    );
  });

  // =========================================================================
  // 2. Entrega al cajero por el servicio; carrera sobre el último efectivo
  // =========================================================================
  let sessionId: string;
  await t.test('2. la entrega se confirma por el servicio y abre la jornada', async () => {
    const payload = {
      cashierUserId: f.cashierId, cashRegisterId: f.registerId, deliveryType: 'OPENING',
      amount: 200000, lines: [note(f, '2000.00', 100)], reason: 'Fondo inicial', idempotencyKey: randomUUID()
    };
    const delivery = await withBranch(f, () => deliveryService.registerDelivery(officer(f, payload)));
    assert.equal((await withBranch(f, () => deliveryService.registerDelivery(officer(f, payload)))).id, delivery.id);
    await rejects(withBranch(f, () => deliveryService.registerDelivery(officer(f, {
      ...payload, amount: 202000, lines: [note(f, '2000.00', 101)]
    }))), 'IDEMPOTENCY_CONFLICT');
    const confirmed = await withBranch(f, () => deliveryService.confirmDelivery(cashier(f, {
      confirmedAmount: 200000, lines: [note(f, '2000.00', 100)]
    }, { deliveryId: delivery.id })));
    assert.equal(confirmed.matched, true);
    const session = (await q(f, `SELECT id, status, opening_amount::text AS opening FROM cash_sessions WHERE tenant_id=$1 AND cash_register_id=$2`, [f.tenantId, f.registerId])).rows[0];
    sessionId = session.id;
    assert.equal(session.status, 'OPEN');
    assert.equal(session.opening, '200000.00');
    assert.equal(await cashierQuantity(f, sessionId, '2000.00'), 100);
    assert.equal(await officerQuantity(f, custodyId, '2000.00'), 200, 'Los billetes entregados salen del libro del oficial.');
    assert.deepEqual(
      await journal(f, 'cash_fund_delivery', delivery.id),
      { operationType: 'CASHIER_FUNDING', status: 'POSTED', amount: '200000.00', debit: '1105', credit: '1108', entries: 1 }
    );
  });

  await t.test('2b. dos entregas simultáneas sobre el último efectivo: solo una gana', async () => {
    // Disponible en custodia: 600,000 − 200,000 = 400,000. Dos de 250,000 no caben.
    const attempt = () => withBranch(f, () => deliveryService.registerDelivery(officer(f, {
      cashierUserId: f.cashierId, cashRegisterId: f.registerId, deliveryType: 'ADDITIONAL',
      amount: 250000, lines: [note(f, '2000.00', 125)], reason: 'Fondo adicional', idempotencyKey: randomUUID()
    })));
    const results = await Promise.allSettled([attempt(), attempt(), attempt()]);
    const accepted = results.filter((result) => result.status === 'fulfilled');
    assert.equal(accepted.length, 1, JSON.stringify(results.map((result) => result.status === 'rejected' ? (result.reason as any).code : 'ok')));
    for (const rejected of results.filter((result) => result.status === 'rejected') as PromiseRejectedResult[]) {
      assert.ok(
        ['CASH_CUSTODY_INSUFFICIENT_FUNDS', 'CASH_DELIVERY_ALREADY_PENDING'].includes(rejected.reason?.code),
        String(rejected.reason?.code)
      );
    }
    const pending = (await q(f, `SELECT coalesce(sum(amount),0)::text AS total FROM cash_fund_deliveries WHERE tenant_id=$1 AND custody_id=$2 AND status='PENDING_CONFIRMATION'`, [f.tenantId, custodyId])).rows[0].total;
    assert.equal(pending, '250000.00');
    // Se cancela para seguir con una gaveta de 200,000.
    const pendingId = (accepted[0] as PromiseFulfilledResult<any>).value.id;
    await withBranch(f, () => deliveryService.cancelDelivery(officer(f, { reason: 'Prueba de carrera' }, { deliveryId: pendingId })));
    const available = await withTenant(f.tenantId, (client) => vaultRepository.custodyAvailableCash(client, f.tenantId, custodyId));
    assert.equal(available.remainingCash, '400000.00');
  });

  // =========================================================================
  // 3. Movimientos idempotentes bajo reintento concurrente
  // =========================================================================
  let movementId: string;
  await t.test('3. el mismo movimiento reintentado en paralelo existe una sola vez', async () => {
    const idempotencyKey = randomUUID();
    const body = {
      movementType: 'OTHER', direction: 'INFLOW', category: 'Cobro varios', amount: 10000,
      reason: 'Ingreso de prueba', evidenceUrls: [], denominationLines: [note(f, '2000.00', 5)], idempotencyKey
    };
    const attempt = () => withBranch(f, () => cashService.addMovement(cashier(f, body, { sessionId })));
    const [a, b, c] = await Promise.all([attempt(), attempt(), attempt()]);
    assert.equal(a.id, b.id);
    assert.equal(b.id, c.id);
    movementId = a.id;
    assert.equal(await cashierQuantity(f, sessionId, '2000.00'), 105, 'Los billetes entran una sola vez.');
    const audits = (await q(f, `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND entity_id=$2 AND action='CASH_MOVEMENT_POSTED'`, [f.tenantId, movementId])).rows[0].n;
    assert.equal(audits, 1, 'Un solo evento de auditoría.');
    assert.deepEqual(
      await journal(f, 'cash_movement', movementId),
      { operationType: 'CASH_INFLOW', status: 'POSTED', amount: '10000.00', debit: '1105', credit: '1120', entries: 1 }
    );
    assert.equal(await expectedCash(f, sessionId), '210000.00');
  });

  await t.test('3b. depósito y gasto autorizado usan cuentas reales y no duplican el gasto', async () => {
    const operations=await import('../src/modules/accounting/operational-accounting.service.js');
    const account=async(code:string)=>(await q(f,
      `SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2`,
      [f.tenantId,code])).rows[0].id as string;
    const date=(await q(f,`SELECT operational_date::text AS d FROM cash_sessions
      WHERE tenant_id=$1 AND id=$2`,[f.tenantId,sessionId])).rows[0].d as string;
    const bank=await withBranch(f,async()=>operations.createBankAccount(owner(f,{
      branchId:f.branchId,name:'Banco de caja',currency:f.currency,
      glAccountId:await account('1120')
    })));
    // Mueve el efectivo quien responde por la caja; corrige OWNER (D-6).
    const responsible=(body:unknown,params:Record<string,string>)=>fakeRequest(f,f.cashierId,{
      permissions:['cash.view','cash.sessions.operate','cash.movements.create','accounting.journal.post'],body,params
    });
    const deposit=await withBranch(f,()=>cashService.addMovement(responsible({
      movementType:'DEPOSIT',direction:'OUTFLOW',category:'Depósito bancario',amount:2000,
      reason:'Traspaso de caja a banco',bankAccountId:bank!.id,evidenceUrls:[],
      denominationLines:[note(f,'2000.00',1)],idempotencyKey:randomUUID()
    },{sessionId})));
    assert.deepEqual(await journalLines(f,'cash_movement',deposit.id),[
      'DEBIT 1120 2000.00','CREDIT 1105 2000.00']);
    await withBranch(f,()=>cashService.reverseMovement(owner(f,{reason:'Prueba de reverso'},
      {movementId:deposit.id})));
    const expense=await withBranch(f,async()=>operations.createExpense(owner(f,{
      branchId:f.branchId,businessDate:date,currency:f.currency,
      description:'Gasto autorizado de prueba',expenseAccountId:await account('5300'),
      payableAccountId:await account('2100'),baseAmount:'2000.00',
      idempotencyKey:randomUUID()
    })));
    const cashPayment=await withBranch(f,()=>cashService.addMovement(responsible({
      movementType:'AUTHORIZED_EXPENSE',direction:'OUTFLOW',category:'Gasto autorizado',
      amount:2000,reason:'Pago de factura de prueba',expenseId:expense.id,
      evidenceUrls:[],denominationLines:[note(f,'2000.00',1)],idempotencyKey:randomUUID()
    },{sessionId})));
    const paymentId=(await q(f,`SELECT id FROM accounting_operational_expense_payments
      WHERE tenant_id=$1 AND cash_movement_id=$2`,[f.tenantId,cashPayment.id])).rows[0].id as string;
    assert.deepEqual(await journalLines(f,'operational_expense_payment',paymentId),[
      'DEBIT 2100 2000.00','CREDIT 1105 2000.00']);
    assert.equal(await journal(f,'cash_movement',cashPayment.id),null);
    await withBranch(f,()=>cashService.reverseMovement(owner(f,{reason:'Reverso de gasto'},
      {movementId:cashPayment.id})));
    assert.equal((await q(f,`SELECT status FROM accounting_operational_expenses
      WHERE tenant_id=$1 AND id=$2`,[f.tenantId,expense.id])).rows[0].status,'PENDING');
    assert.equal(await expectedCash(f,sessionId),'210000.00');
  });

  // =========================================================================
  // 4. Cobros: efectivo y su anulación, bancario, tarjeta
  // =========================================================================
  await t.test('4. cada cobro va contra la cuenta de su método y devuelve sus billetes al anularse', async () => {
    const paymentBody = (method: string, extra: Record<string, unknown> = {}) => ({
      loanId: loanForPayments, amount: 100, paymentDate: '2026-09-11T14:00:00.000Z',
      method, paymentType: 'INSTALLMENT', collectorIsRecorder: true,
      idempotencyKey: randomUUID(), ...extra
    });
    // Efectivo, en la jornada del cajero, con sus billetes: 1 x 100.
    const cash = await invoke(postPayments, handlerRequest(f, f.cashierId, paymentBody('CASH', {
      cashSessionId: sessionId,
      receivedDenominationLines: [note(f, '100.00', 1)]
    })));
    assert.equal(cash.status, 201, JSON.stringify(cash.body));
    const cashPaymentId = cash.body.id ?? cash.body.payment?.id;
    assert.ok(cashPaymentId, JSON.stringify(cash.body));
    // Reparto real de la cuota (10 de interés primero, 90 de capital): cada
    // componente va a su cuenta; el medio de cobro recibe el total.
    assert.deepEqual(
      await journalLines(f, 'payment', cashPaymentId),
      ['DEBIT 1105 100.00', 'CREDIT 1200 90.00', 'CREDIT 4100 10.00']
    );
    assert.equal((await journal(f, 'payment', cashPaymentId))?.operationType, 'LOAN_PAYMENT');
    assert.equal(await cashierQuantity(f, sessionId, '100.00'), 1);
    assert.equal(await expectedCash(f, sessionId), '210100.00');

    // P0-2: el reverso no puede devolver el billete del cobro si ya salió.
    const spent = await withBranch(f, () => cashService.addMovement(cashier(f, {
      movementType: 'OTHER', direction: 'OUTFLOW', category: 'Salida de prueba', amount: 100,
      reason: 'Billete del cobro utilizado', evidenceUrls: [],
      denominationLines: [note(f, '100.00', 1)], idempotencyKey: randomUUID()
    }, { sessionId })));
    await rejects(invoke(postPaymentVoid, handlerRequest(f, f.ownerId,
      { reason: 'Intento sin billetes disponibles' }, { id: cashPaymentId })),
    'CASH_DENOMINATION_INSUFFICIENT_INVENTORY');
    assert.equal((await q(f, 'SELECT status FROM payments WHERE id=$1', [cashPaymentId])).rows[0].status, 'CONFIRMED');
    assert.equal((await journal(f, 'payment', cashPaymentId))?.status, 'POSTED');
    assert.equal((await q(f, `SELECT snapshot->>'status' AS status FROM payment_receipts WHERE payment_id=$1`, [cashPaymentId])).rows[0].status, 'CONFIRMED');
    assert.equal((await q(f, `SELECT sum(paid_amount)::text AS paid FROM installments WHERE loan_id=$1`, [loanForPayments])).rows[0].paid, '100.00');
    assert.equal(await cashierQuantity(f, sessionId, '100.00'), 0);
    await withBranch(f, () => cashService.reverseMovement(owner(f,
      { reason: 'Devolución del billete antes de anular cobro' }, { movementId: spent.id })));
    assert.equal(await cashierQuantity(f, sessionId, '100.00'), 1);

    // Anulación: el asiento se reversa y el billete sale del inventario.
    const voided = await invoke(postPaymentVoid, handlerRequest(f, f.ownerId, { reason: 'Cobro duplicado' }, { id: cashPaymentId }));
    assert.equal(voided.status, 200, JSON.stringify(voided.body));
    const entry = await journal(f, 'payment', cashPaymentId);
    assert.equal(entry?.status, 'REVERSED');
    assert.equal(await cashierQuantity(f, sessionId, '100.00'), 0, 'El billete del cobro anulado ya no se espera en la gaveta.');
    assert.equal(await expectedCash(f, sessionId), '210000.00');

    // Transferencia bancaria: la cuenta de origen es Bancos.
    const bank = await invoke(postPayments, handlerRequest(f, f.ownerId, paymentBody('TRANSFER', { reference: 'TRX-001' })));
    assert.equal(bank.status, 201, JSON.stringify(bank.body));
    assert.deepEqual(
      await journalLines(f, 'payment', bank.body.id ?? bank.body.payment?.id),
      ['DEBIT 1120 100.00', 'CREDIT 1200 90.00', 'CREDIT 4100 10.00']
    );
    assert.equal((await journal(f, 'payment', bank.body.id ?? bank.body.payment?.id))?.operationType, 'LOAN_PAYMENT_BANK');

    // Tarjeta: sin cuenta de compensación configurada no se inventa ninguna.
    const card = await invoke(postPayments, handlerRequest(f, f.ownerId, paymentBody('CARD', { reference: 'CARD-001' })));
    assert.equal(card.status, 201, JSON.stringify(card.body));
    const cardId = card.body.id ?? card.body.payment?.id;
    assert.equal(await journal(f, 'payment', cardId), null);
    const unmapped = (await q(f, `SELECT operation_type FROM accounting_unmapped_operations WHERE tenant_id=$1 AND source_id=$2`, [f.tenantId, cardId])).rows[0];
    assert.equal(unmapped?.operation_type, 'LOAN_PAYMENT_CARD');
  });

  // =========================================================================
  // 5. Desembolso en efectivo por el ciclo real del préstamo
  // =========================================================================
  let disbursementId: string;
  await t.test('5. el desembolso en efectivo sale de la gaveta y se contabiliza contra ella', async () => {
    const result = await invoke(postLoanDisbursement, handlerRequest(f, f.cashierId, {
      expectedLoanId: loanForDisbursement, reason: 'Desembolso en efectivo de prueba',
      method: 'CASH', cashSessionId: sessionId, denominationLines: [note(f, '2000.00', 25)]
    }, { id: loanForDisbursement }, randomUUID()));
    assert.equal(result.status, 201, JSON.stringify(result.body));
    const row = (await q(f, `SELECT id, cash_movement_id AS "cashMovementId", method FROM loan_disbursements WHERE tenant_id=$1 AND loan_id=$2`, [f.tenantId, loanForDisbursement])).rows[0];
    disbursementId = row.id;
    assert.equal(row.method, 'CASH');
    assert.ok(row.cashMovementId);
    const movement = (await q(f, `SELECT movement_type, direction, amount::text, source_type, source_id FROM cash_movements WHERE id=$1`, [row.cashMovementId])).rows[0];
    assert.deepEqual(movement, { movement_type: 'LOAN_DISBURSEMENT', direction: 'OUTFLOW', amount: '50000.00', source_type: 'loan_disbursement', source_id: disbursementId });
    assert.deepEqual(
      await journal(f, 'loan_disbursement', disbursementId),
      { operationType: 'LOAN_DISBURSEMENT_CASH', status: 'POSTED', amount: '50000.00', debit: '1200', credit: '1105', entries: 1 },
      'El diario y el libro de caja comparten origen y la cuenta acreditada es la gaveta.'
    );
    assert.equal(await cashierQuantity(f, sessionId, '2000.00'), 80);
    assert.equal(await expectedCash(f, sessionId), '160000.00');

    // El reverso genérico no alcanza a un movimiento atado al préstamo...
    await rejects(
      withBranch(f, () => cashService.reverseMovement(owner(f, { reason: 'Reverso genérico' }, { movementId: row.cashMovementId }))),
      'CASH_MOVEMENT_SOURCE_BOUND'
    );
    // ...ni la base lo deja marcar REVERSED por SQL directo.
    await assert.rejects(
      q(f, `UPDATE cash_movements SET status='REVERSED', reversed_at=now(), reversed_by=$2, reversal_reason='SQL directo' WHERE id=$1`, [row.cashMovementId, f.ownerId]),
      (error: any) => String(error.message).includes('CASH_MOVEMENT_SOURCE_BOUND')
    );

    // El reverso formal devuelve dinero y billetes a la gaveta y reversa el asiento.
    const reversed = await invoke(postDisbursementReversal, handlerRequest(f, f.ownerId, { reason: 'Cliente desistió del préstamo' }, { id: disbursementId }));
    assert.equal(reversed.status, 200, JSON.stringify(reversed.body));
    const compensating = (await q(f, `SELECT direction, amount::text FROM cash_movements WHERE tenant_id=$1 AND source_type='loan_disbursement_reversal' AND source_id=$2`, [f.tenantId, disbursementId])).rows[0];
    assert.deepEqual(compensating, { direction: 'INFLOW', amount: '50000.00' });
    assert.equal((await journal(f, 'loan_disbursement', disbursementId))?.status, 'REVERSED');
    assert.equal(await cashierQuantity(f, sessionId, '2000.00'), 105, 'Los billetes del desembolso volvieron.');
    assert.equal(await expectedCash(f, sessionId), '210000.00');
    const loan = (await q(f, `SELECT status FROM loans WHERE id=$1`, [loanForDisbursement])).rows[0];
    assert.notEqual(loan.status, 'DISBURSED');
  });

  // =========================================================================
  // 6. Cuadre a ciegas con faltante: se compensa en la gaveta
  // =========================================================================
  let differenceId: string;
  await t.test('6. el faltante del cajero se compensa en su jornada y contra su cuenta', async () => {
    // Esperado 105 x 2000 = 210,000; declara 104 x 2000 = 208,000.
    await withBranch(f, () => cashService.submit(cashier(f, {
      declarations: [{ method: 'CASH', declaredAmount: 208000, evidenceUrls: [], denominationLines: [note(f, '2000.00', 104)] }],
      idempotencyKey: randomUUID()
    }, { sessionId })));
    const difference = (await q(f, `SELECT id, custody_kind, amount::text, difference_type FROM cash_reconciliation_differences WHERE tenant_id=$1 AND cash_session_id=$2`, [f.tenantId, sessionId])).rows[0];
    differenceId = difference.id;
    assert.deepEqual({ kind: difference.custody_kind, amount: difference.amount, type: difference.difference_type }, { kind: 'CASHIER', amount: '2000.00', type: 'SHORTAGE' });

    // Revisor aprueba con excepción; el expediente queda APPROVED.
    await withBranch(f, () => cashService.decide(owner(f, { decision: 'APPROVE', reason: 'Aprobado con faltante', allowDifferenceException: true }, { sessionId })));

    // Posponer la compensación no cierra.
    await rejects(
      withBranch(f, () => differencesService.closeDifference(owner(f, { resolution: 'Después', registerCompensation: false, compensationLines: [] }, { differenceId }))),
      'CASH_DIFFERENCE_COMPENSATION_REQUIRED'
    );
    assert.equal((await q(f, `SELECT status FROM cash_reconciliation_differences WHERE id=$1`, [differenceId])).rows[0].status, 'APPROVED');

    const vaultBefore = await vaultBalance(f);
    const accountsBefore = await balances(f);
    await withBranch(f, () => differencesService.closeDifference(owner(f, {
      resolution: 'Faltante asumido por el cajero', registerCompensation: true, compensationLines: []
    }, { differenceId })));
    const accountsAfter = await balances(f);
    assert.equal(await vaultBalance(f), vaultBefore, 'Ningún billete salió de la bóveda: su libro no cambia.');
    assert.equal(accountsAfter['1100'], accountsBefore['1100']);
    assert.equal(
      (BigInt(accountsBefore['1105'].replace('.', '')) - BigInt(accountsAfter['1105'].replace('.', ''))).toString(),
      '200000',
      'La cuenta del cajero baja los 2,000 del faltante.'
    );
    assert.deepEqual(
      await journal(f, 'cash_reconciliation_difference', differenceId),
      { operationType: 'CASHIER_SHORTAGE', status: 'POSTED', amount: '2000.00', debit: '5900', credit: '1105', entries: 1 }
    );
    const adjustment = (await q(f, `SELECT movement_type, direction, amount::text FROM cash_movements WHERE tenant_id=$1 AND source_type='cash_reconciliation_difference' AND source_id=$2`, [f.tenantId, differenceId])).rows[0];
    assert.deepEqual(adjustment, { movement_type: 'FORMAL_ADJUSTMENT', direction: 'OUTFLOW', amount: '2000.00' });
    assert.equal(await cashierQuantity(f, sessionId, '2000.00'), 104, 'El inventario ya es lo físico.');
    assert.equal(await expectedCash(f, sessionId), '208000.00');
    assert.equal((await q(f, `SELECT status FROM cash_reconciliation_differences WHERE id=$1`, [differenceId])).rows[0].status, 'CLOSED');

    // La gaveta no cierra con dinero dentro: primero la devolución.
    await rejects(
      withBranch(f, () => cashService.close(owner(f, { reason: 'Cierre' }, { sessionId }))),
      'CASH_SESSION_HANDOFF_PENDING'
    );
    const blockedCustody = await withBranch(f, () => vaultService.custodyDetail(owner(f, {}, { custodyId })));
    assert.ok(blockedCustody.blockers.sessions.some((row: any) => row.id === sessionId));
    await rejects(withBranch(f, () => vaultService.submitCustodyClosure(officer(f, {
      declaredTotal: 400000, denominationLines: [note(f, '2000.00', 200)]
    }, { custodyId }))), 'CASH_CUSTODY_CASHIERS_PENDING');
    const handoff = await withBranch(f, () => cashService.detail(cashier(f, {}, { sessionId })));
    assert.equal(handoff.handoff?.amountDue, 208000);
    // Un error de digitación antes de entregar no debe exigir que el cajero
    // tenga poderes generales de traspaso ni que se altere el efectivo.
    const wrongReturn = {
      cashSessionId: sessionId, amount: 2000, lines: [note(f, '2000.00', 1)],
      reason: 'Registro de prueba a corregir', idempotencyKey: randomUUID()
    };
    const pending = await withBranch(f, () => deliveryService.registerReturn(cashier(f, wrongReturn)));
    const replay = await withBranch(f, () => deliveryService.registerReturn(cashier(f, wrongReturn)));
    assert.equal(replay.id, pending.id);
    await rejects(withBranch(f, () => deliveryService.registerReturn(cashier(f, {
      ...wrongReturn, reason: 'La misma clave no autoriza otro registro'
    }))), 'IDEMPOTENCY_CONFLICT');
    await rejects(withBranch(f, () => cashService.reopen(owner(f, {reason: 'Intento durante entrega'}, {sessionId}))),
      'CASH_SESSION_HANDOFF_IN_PROGRESS');
    await rejects(withBranch(f, () => deliveryService.cancelDelivery(officer(f, {reason: 'No es mi solicitud'}, {deliveryId: pending.id}))),
      'CASH_DELIVERY_CANCEL_DENIED');
    await withBranch(f, () => deliveryService.cancelDelivery(cashier(f, {reason: 'Corregir antes de entregar'}, {deliveryId: pending.id})));
    const cancellationAudits = (await q(f, `SELECT count(*)::int AS n FROM audit_logs
      WHERE tenant_id=$1 AND entity_id=$2 AND action='CASH_FUND_DELIVERY_CANCELLED'`,
    [f.tenantId, pending.id])).rows[0].n;
    assert.equal(cancellationAudits, 1);
    assert.equal(await expectedCash(f, sessionId), '208000.00');
    assert.equal(await cashierQuantity(f, sessionId, '2000.00'), 104);
    const devolucion = await withBranch(f, () => deliveryService.registerReturn(cashier(f, {
      cashSessionId: sessionId, amount: 208000, lines: [note(f, '2000.00', 104)], reason: 'Devolución', idempotencyKey: randomUUID()
    })));
    await withBranch(f, () => deliveryService.confirmDelivery(officer(f, { confirmedAmount: 208000, lines: [note(f, '2000.00', 104)] }, { deliveryId: devolucion.id })));
    await rejects(withBranch(f, () => deliveryService.cancelDelivery(cashier(f,
      {reason: 'Ya fue contada y recibida'}, {deliveryId: devolucion.id}))), 'CASH_DELIVERY_NOT_PENDING');
    assert.equal(await expectedCash(f, sessionId), '0.00');
    assert.equal(await officerQuantity(f, custodyId, '2000.00'), 304);
    assert.deepEqual(
      await journal(f, 'cash_fund_delivery', devolucion.id),
      { operationType: 'CASHIER_FUND_RETURN', status: 'POSTED', amount: '208000.00', debit: '1108', credit: '1105', entries: 1 }
    );
    // Con el efectivo ya devuelto al oficial, la jornada (APPROVED) no se reabre.
    await rejects(
      withBranch(f, () => cashService.reopen(owner(f, { reason: 'Reabrir tras devolver' }, { sessionId }))),
      'CASH_SESSION_HANDED_OFF'
    );
    await withBranch(f, () => cashService.close(owner(f, { reason: 'Cierre' }, { sessionId })));
    assert.equal((await q(f, `SELECT status FROM cash_sessions WHERE id=$1`, [sessionId])).rows[0].status, 'CLOSED');
    assert.equal((await balances(f))['1105'], '0.00', 'La cuenta del cajero queda en cero: nada fantasma.');

    // Cerrada, ni se reabre ni admite reversos.
    await rejects(
      withBranch(f, () => cashService.reopen(owner(f, { reason: 'Reabrir' }, { sessionId }))),
      'CASH_SESSION_REOPEN_INVALID'
    );
    await rejects(
      withBranch(f, () => cashService.reverseMovement(owner(f, { reason: 'Tarde' }, { movementId }))),
      'CASH_SESSION_NOT_OPERABLE'
    );
  });

  // =========================================================================
  // 7. Cierre de custodia contra el libro del oficial; cierre del día
  // =========================================================================
  await t.test('7. la custodia cierra contra su libro y la bóveda cierra el día cuadrada', async () => {
    // Esperado del oficial: 600,000 − 200,000 + 208,000 = 608,000 = 304 x 2000.
    await rejects(
      withBranch(f, () => vaultService.submitCustodyClosure(officer(f, { declaredTotal: 608000, denominationLines: [note(f, '2000.00', 303)] }, { custodyId }))),
      'CASH_DENOMINATION_SUM_MISMATCH'
    );
    const closure = await withBranch(f, () => vaultService.submitCustodyClosure(officer(f, {
      declaredTotal: 608000, denominationLines: [note(f, '2000.00', 304)]
    }, { custodyId })));
    assert.equal(closure.differenceTotal, 0);
    const lines = (await q(f, `SELECT expected_quantity, declared_quantity FROM cash_officer_custody_closure_denomination_lines WHERE tenant_id=$1 AND closure_id=$2`, [f.tenantId, closure.id])).rows;
    assert.deepEqual(lines, [{ expected_quantity: 304, declared_quantity: 304 }], 'El esperado sale del libro del servidor.');
    await withBranch(f, () => vaultService.decideCustody(owner(f, { decision: 'APPROVE', reason: 'Custodia aprobada' }, { custodyId })));
    await withBranch(f, () => vaultService.closeCustody(owner(f, { reason: 'Cierre de custodia' }, { custodyId })));
    assert.equal(await vaultBalance(f), '1008000.00');
    assert.equal(await vaultInventory(f, '2000.00'), 504);
    assert.equal(await officerQuantity(f, custodyId, '2000.00'), 0, 'El libro del oficial queda en cero al devolver.');
    const returned = (await q(f, `SELECT id FROM cash_vault_movements WHERE tenant_id=$1 AND source_type='OFFICER_RETURN' AND source_id=$2`, [f.tenantId, custodyId])).rows[0];
    assert.deepEqual(
      await journal(f, 'cash_vault_movement', returned.id),
      { operationType: 'OFFICER_FUND_RETURN', status: 'POSTED', amount: '608000.00', debit: '1100', credit: '1108', entries: 1 }
    );
    const accounts = await balances(f);
    assert.equal(accounts['1108'], '0.00');
    assert.equal(accounts['1100'], '1008000.00', 'Contabilidad y libro de bóveda coinciden.');

    const day = await withBranch(f, () => vaultDayService.closeVaultDay(owner(f, {
      branchId: f.branchId, currency: f.currency,
      lines: [{ denominationId: f.denominations.get('2000.00'), declaredQuantity: 504 }],
      notes: 'Cierre', idempotencyKey: randomUUID()
    })));
    assert.equal(day.balanced, true, 'Físico = libro = inventario: sin diferencia falsa.');
    assert.equal(day.closingDeclared, 1008000);
  });

  // =========================================================================
  // 7b. Una custodia cerrada es terminal (VAULT-INV-010, ADR-007)
  // =========================================================================
  await t.test('7b. la custodia cerrada no se reabre ni por el servicio ni por SQL', async () => {
    // El remanente de la custodia de la prueba 7 ya está en la bóveda
    // (608,000). Si volviera a REOPENED, `custodyAvailableCash` partiría de
    // `allocated_amount` y mostraría disponible ese mismo efectivo.
    const before = (await q(f, `SELECT status, closed_at, allocated_amount::text AS allocated FROM cash_officer_custodies WHERE tenant_id=$1 AND id=$2`, [f.tenantId, custodyId])).rows[0];
    assert.equal(before.status, 'CLOSED');
    assert.ok(before.closed_at);

    await rejects(
      withBranch(f, () => vaultService.reopenCustody(owner(f, { reason: 'Reabrir una custodia cerrada' }, { custodyId }))),
      'CASH_CUSTODY_REOPEN_INVALID'
    );
    // Un UPDATE directo del rol de la aplicación tampoco la saca de CLOSED.
    await assert.rejects(
      q(f, `UPDATE cash_officer_custodies SET status = 'REOPENED', reopened_at = CURRENT_TIMESTAMP, reopened_by = $3, reopen_reason = 'SQL directo', closed_at = NULL WHERE tenant_id=$1 AND id=$2`, [f.tenantId, custodyId, f.ownerId]),
      (error: any) => error.code === 'P0001' && String(error.message).includes('CASH_CUSTODY_ALREADY_CLOSED')
    );
    await assert.rejects(
      q(f, `UPDATE cash_officer_custodies SET status = 'OPEN' WHERE tenant_id=$1 AND id=$2`, [f.tenantId, custodyId]),
      (error: any) => error.code === 'P0001' && String(error.message).includes('CASH_CUSTODY_ALREADY_CLOSED')
    );

    const after = (await q(f, `SELECT status, closed_at FROM cash_officer_custodies WHERE tenant_id=$1 AND id=$2`, [f.tenantId, custodyId])).rows[0];
    assert.deepEqual(after, { status: 'CLOSED', closed_at: before.closed_at });
    assert.equal((await q(f, `SELECT count(*)::int AS n FROM cash_officer_custody_closures WHERE tenant_id=$1 AND custody_id=$2 AND status = 'SUPERSEDED'`, [f.tenantId, custodyId])).rows[0].n, 0, 'La revisión aprobada no se reemplazó.');
    assert.equal(await vaultBalance(f), '1008000.00', 'El remanente devuelto sigue en la bóveda, una sola vez.');
    assert.equal(await officerQuantity(f, custodyId, '2000.00'), 0);
    assert.equal((await q(f, `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND action = 'CASH_CUSTODY_REOPENED' AND entity_id = $2`, [f.tenantId, custodyId])).rows[0].n, 0);
  });

  // =========================================================================
  // 8. Un día cerrado no recibe movimientos
  // =========================================================================
  await t.test('8. ni el servicio ni la base aceptan movimientos en un día cerrado', async () => {
    const today = (await q(f, `SELECT business_date::text AS d FROM cash_vault_days WHERE tenant_id=$1 ORDER BY business_date DESC LIMIT 1`, [f.tenantId])).rows[0].d;
    // Una jornada nueva de hoy (caja auxiliar sin cajero) no puede moverse.
    const auxRegister = (await q(f, `INSERT INTO cash_registers (tenant_id, branch_id, code, name, currency, created_by) VALUES ($1,$2,'AUX','Caja auxiliar',$3,$4) RETURNING id`, [f.tenantId, f.branchId, f.currency, f.ownerId])).rows[0].id;
    const aux = await withBranch(f, () => cashService.openSession(owner(f, { cashRegisterId: auxRegister, openingAmount: 0, idempotencyKey: randomUUID() })));
    await rejects(
      withBranch(f, () => cashService.addMovement(owner(f, {
        movementType: 'ADDITIONAL_FUND', direction: 'INFLOW', category: 'Fondo', amount: 2000,
        reason: 'Fondo del propietario', evidenceUrls: [], denominationLines: [note(f, '2000.00', 1)], idempotencyKey: randomUUID()
      }, { sessionId: aux.id }))),
      'CASH_VAULT_DAY_CLOSED'
    );
    await assert.rejects(
      q(f, `INSERT INTO cash_movements (tenant_id, branch_id, cash_session_id, movement_type, direction, category, amount, currency, operational_date, reason, evidence_urls, authorized_by, created_by, idempotency_key)
            VALUES ($1,$2,$3,'OTHER','INFLOW','SQL',1,$4,$5::date,'SQL directo','{}',$6,$6,$7)`,
        [f.tenantId, f.branchId, aux.id, f.currency, today, f.ownerId, randomUUID()]),
      (error: any) => String(error.message).includes('CASH_VAULT_DAY_CLOSED')
    );
  });

  // =========================================================================
  // 9. Traspasos: una sola cadena de custodia
  // =========================================================================
  await t.test('9. el oficial no despacha lo que no tiene y lo rechazado vuelve a su origen', async () => {
    await withBranch(g, () => vaultDayService.openVaultDay(owner(g, { branchId: g.branchId, currency: g.currency, lines: [], notes: 'Apertura', idempotencyKey: randomUUID() })));
    await withBranch(g, () => vaultService.fundVault(owner(g, { branchId: g.branchId, currency: g.currency, amount: 1000000, lines: [note(g, '2000.00', 500)], reason: 'Fondeo', idempotencyKey: randomUUID() })));
    const gVault = await vaultOf(g);
    await withTenant(g.tenantId, async (client) => {
      await officers.createAssignment(client, { tenantId: g.tenantId, branchId: g.branchId, vaultId: gVault.id, officerUserId: g.officerId, reason: 'Oficial de prueba', actorId: g.ownerId, effectiveFrom: '2026-01-01', effectiveUntil: null });
      await cashiers.createAssignment(client, { tenantId: g.tenantId, branchId: g.branchId, vaultId: gVault.id, cashRegisterId: g.registerId, currency: g.currency, cashierUserId: g.cashierId, reason: 'Cajero de prueba', actorId: g.ownerId, effectiveFrom: '2026-01-01', effectiveUntil: null });
    });

    // Sin custodia abierta el oficial no recibe ni envía.
    await rejects(
      withBranch(g, () => transfersService.requestTransfer(owner(g, { transferType: 'VAULT_TO_OFFICER', sourceBranchId: g.branchId, destinationBranchId: g.branchId, receiverUserId: g.officerId, amount: 20000, reason: 'Sin custodia', evidenceUrls: [], idempotencyKey: randomUUID() }))),
      'CASH_CUSTODY_NOT_OPEN'
    );
    const custody = await withBranch(g, () => vaultService.openCustody(officer(g, { branchId: g.branchId, currency: g.currency, lines: [note(g, '2000.00', 100)], idempotencyKey: randomUUID() })));

    // VAULT_TO_OFFICER 20,000: entra en la custodia y en el libro del oficial.
    const inbound = await withBranch(g, () => transfersService.requestTransfer(owner(g, { transferType: 'VAULT_TO_OFFICER', sourceBranchId: g.branchId, destinationBranchId: g.branchId, receiverUserId: g.officerId, amount: 20000, reason: 'Refuerzo', evidenceUrls: [], idempotencyKey: randomUUID() })));
    await withBranch(g, () => transfersService.approveTransfer(officer(g, { decision: 'APPROVE', reason: 'Aprobado' }, { transferId: inbound.id })));
    await withBranch(g, () => transfersService.dispatchTransfer(owner(g, { lines: [note(g, '2000.00', 10)] }, { transferId: inbound.id })));
    assert.equal(await vaultBalance(g), '780000.00', 'Despachado: fuera de la bóveda, en tránsito.');
    const received = await withBranch(g, () => transfersService.receiveTransfer(officer(g, { lines: [note(g, '2000.00', 10)] }, { transferId: inbound.id })));
    assert.equal(received.accepted, true);
    let available = await withTenant(g.tenantId, (client) => vaultRepository.custodyAvailableCash(client, g.tenantId, custody.id));
    assert.equal(available.remainingCash, '220000.00');
    assert.equal(await officerQuantity(g, custody.id, '2000.00'), 110);
    /*
     * 128: el traspaso se contabiliza en dos tramos. El despacho saca el
     * efectivo de la bóveda hacia el tránsito; la recepción lo saca del
     * tránsito y lo entrega a la custodia del oficial. El neto es el de
     * siempre (1108 contra 1100) y el tránsito queda en cero.
     */
    assert.deepEqual(
      await journal(g, 'cash_transfer', inbound.id),
      { operationType: 'CASH_TRANSFER_DISPATCH', status: 'POSTED', amount: '20000.00', debit: '1110', credit: '1100', entries: 2 }
    );
    assert.deepEqual(
      (await q(g, `SELECT entry.operation_type AS "operationType",
                          string_agg(account.code || ':' || line.direction, ',' ORDER BY line.direction DESC) AS lineas
                     FROM accounting_journal_entries entry
                     JOIN accounting_journal_lines line ON line.entry_id = entry.id AND line.tenant_id = entry.tenant_id
                     JOIN accounting_chart_of_accounts account ON account.id = line.account_id
                    WHERE entry.tenant_id=$1 AND entry.source_type='cash_transfer' AND entry.source_id=$2
                      AND entry.operation_type='CASH_TRANSFER_RECEIPT'
                    GROUP BY entry.id, entry.operation_type`, [g.tenantId, inbound.id])).rows,
      [{ operationType: 'CASH_TRANSFER_RECEIPT', lineas: '1108:DEBIT,1110:CREDIT' }]
    );
    assert.equal(await transitBalance(g), '0.00', 'Recibido el traspaso, el tránsito vuelve a cero.');

    // Más de lo que custodia: rechazado en la solicitud.
    await rejects(
      withBranch(g, () => transfersService.requestTransfer(officer(g, { transferType: 'OFFICER_TO_VAULT', sourceBranchId: g.branchId, destinationBranchId: g.branchId, senderUserId: g.officerId, amount: 900000, reason: 'Sin respaldo', evidenceUrls: [], idempotencyKey: randomUUID() }))),
      'CASH_CUSTODY_INSUFFICIENT_FUNDS'
    );

    // OFFICER_TO_VAULT 4,000 despachado y rechazado al recibir: tránsito.
    const outbound = await withBranch(g, () => transfersService.requestTransfer(officer(g, { transferType: 'OFFICER_TO_VAULT', sourceBranchId: g.branchId, destinationBranchId: g.branchId, senderUserId: g.officerId, amount: 4000, reason: 'Devolución parcial', evidenceUrls: [], idempotencyKey: randomUUID() })));
    available = await withTenant(g.tenantId, (client) => vaultRepository.custodyAvailableCash(client, g.tenantId, custody.id));
    assert.equal(available.remainingCash, '216000.00', 'Solicitado: ya reservado en la custodia.');
    await withBranch(g, () => transfersService.approveTransfer(owner(g, { decision: 'APPROVE', reason: 'Aprobado' }, { transferId: outbound.id })));
    await withBranch(g, () => transfersService.dispatchTransfer(officer(g, { lines: [note(g, '2000.00', 2)] }, { transferId: outbound.id })));
    assert.equal(await officerQuantity(g, custody.id, '2000.00'), 108);
    // Con el traspaso en camino la bóveda no cierra el día.
    await rejects(
      withBranch(g, () => vaultDayService.closeVaultDay(owner(g, { branchId: g.branchId, currency: g.currency, lines: [{ denominationId: g.denominations.get('2000.00'), declaredQuantity: 390 }], notes: 'Intento', idempotencyKey: randomUUID() }))),
      'CASH_VAULT_DAY_HAS_PENDING_WORK'
    );
    const rejected = await withBranch(g, () => transfersService.receiveTransfer(owner(g, { lines: [note(g, '2000.00', 1)] }, { transferId: outbound.id })));
    assert.equal(rejected.accepted, false);
    const transitDifference = rejected.difference?.id as string;
    assert.ok(transitDifference);
    assert.equal((await q(g, `SELECT custody_kind FROM cash_reconciliation_differences WHERE id=$1`, [transitDifference])).rows[0].custody_kind, 'TRANSIT');
    assert.equal(await vaultBalance(g), '780000.00', 'Lo rechazado no entra en la bóveda.');

    // El expediente no cierra hasta que el traspaso vuelva a su origen.
    await rejects(
      withBranch(g, () => differencesService.closeDifference(officer(g, { resolution: 'Cerrar', registerCompensation: true, compensationLines: [] }, { differenceId: transitDifference }))),
      'CASH_DIFFERENCE_TRANSFER_PENDING'
    );
    const returned = await withBranch(g, () => transfersService.reverseTransfer(officer(g, { reason: 'Vuelve al oficial', idempotencyKey: randomUUID() }, { transferId: outbound.id })));
    assert.equal(returned.returnedToSender, true);
    assert.equal(await officerQuantity(g, custody.id, '2000.00'), 110, 'Los billetes despachados vuelven al libro del oficial.');
    available = await withTenant(g.tenantId, (client) => vaultRepository.custodyAvailableCash(client, g.tenantId, custody.id));
    assert.equal(available.remainingCash, '220000.00');
  });

  // =========================================================================
  // 10. Guardas de la base sobre los insumos del esperado
  // =========================================================================
  await t.test('10. el rol de la aplicación no reescribe ni borra los insumos del esperado', async () => {
    const session = (await q(g, `SELECT id FROM cash_sessions WHERE tenant_id=$1 LIMIT 1`, [g.tenantId])).rows[0]
      ?? (await withBranch(g, () => deliveryService.registerDelivery(officer(g, {
        cashierUserId: g.cashierId, cashRegisterId: g.registerId, deliveryType: 'OPENING',
        amount: 20000, lines: [note(g, '2000.00', 10)], reason: 'Fondo inicial', idempotencyKey: randomUUID()
      })).then(async (delivery) => {
        await withBranch(g, () => deliveryService.confirmDelivery(cashier(g, { confirmedAmount: 20000, lines: [note(g, '2000.00', 10)] }, { deliveryId: delivery.id })));
        return (await q(g, `SELECT id FROM cash_sessions WHERE tenant_id=$1 LIMIT 1`, [g.tenantId])).rows[0];
      })));
    await assert.rejects(
      q(g, `UPDATE cash_sessions SET opening_amount = 999999 WHERE id=$1`, [session.id]),
      (error: any) => String(error.message).includes('CASH_SESSION_OPENING_IMMUTABLE')
    );
    await assert.rejects(
      q(g, `DELETE FROM cash_denomination_movements WHERE tenant_id=$1 AND cash_session_id=$2`, [g.tenantId, session.id]),
      (error: any) => String(error.message).includes('CASH_DENOMINATION_CANNOT_BE_DELETED')
    );
    await assert.rejects(
      q(g, `UPDATE cash_officer_custodies SET allocated_amount = allocated_amount + 1 WHERE tenant_id=$1`, [g.tenantId]),
      (error: any) => String(error.message).includes('CASH_CUSTODY_IMMUTABLE')
    );
    await assert.rejects(
      q(g, `DELETE FROM cash_officer_denomination_movements WHERE tenant_id=$1`, [g.tenantId]),
      (error: any) => String(error.message).includes('CASH_OFFICER_DENOMINATION_CANNOT_BE_DELETED')
    );
  });

  // =========================================================================
  // 11. Apertura en cero y módulo apagado
  // =========================================================================
  await t.test('11. la jornada abre en cero, el fondo entra con billetes y el módulo apagado no opera', async () => {
    const auxRegister = (await q(g, `INSERT INTO cash_registers (tenant_id, branch_id, code, name, currency, created_by) VALUES ($1,$2,'AUX','Caja auxiliar',$3,$4) RETURNING id`, [g.tenantId, g.branchId, g.currency, g.ownerId])).rows[0].id;
    await rejects(
      withBranch(g, () => cashService.openSession(owner(g, { cashRegisterId: auxRegister, openingAmount: 5000, idempotencyKey: randomUUID() }))),
      'CASH_OPENING_AMOUNT_NOT_ALLOWED'
    );
    const aux = await withBranch(g, () => cashService.openSession(owner(g, { cashRegisterId: auxRegister, openingAmount: 0, idempotencyKey: randomUUID() })));
    assert.equal(aux.openingAmount, 0);
    await rejects(
      withBranch(g, () => cashService.addMovement(owner(g, {
        movementType: 'ADDITIONAL_FUND', direction: 'INFLOW', category: 'Fondo', amount: 4000,
        reason: 'Fondo sin billetes', evidenceUrls: [], denominationLines: [], idempotencyKey: randomUUID()
      }, { sessionId: aux.id }))),
      'CASH_DENOMINATION_REQUIRED'
    );
    const fund = await withBranch(g, () => cashService.addMovement(owner(g, {
      movementType: 'ADDITIONAL_FUND', direction: 'INFLOW', category: 'Fondo', amount: 4000,
      reason: 'Fondo del propietario', evidenceUrls: [], denominationLines: [note(g, '2000.00', 2)], idempotencyKey: randomUUID()
    }, { sessionId: aux.id })));
    assert.deepEqual(
      await journal(g, 'cash_movement', fund.id),
      { operationType: 'CASH_INFLOW', status: 'POSTED', amount: '4000.00', debit: '1105', credit: '1120', entries: 1 }
    );
    assert.equal(await expectedCash(g, aux.id), '4000.00');

    await q(g, `UPDATE organizations SET cash_module_enabled = false WHERE id=$1`, [g.tenantId]).catch(() => null);
    // El interruptor del módulo se prueba al final (12), tras el arqueo.
    const disabled = (await q(g, `SELECT cash_module_enabled FROM organizations WHERE id=$1`, [g.tenantId])).rows[0].cash_module_enabled;
    if (!disabled) {
      await rejects(
        withBranch(g, () => vaultService.fundVault(owner(g, { branchId: g.branchId, currency: g.currency, amount: 2000, lines: [note(g, '2000.00', 1)], reason: 'Con módulo apagado', idempotencyKey: randomUUID() }))),
        'CASH_MODULE_DISABLED'
      );
      await q(g, `UPDATE organizations SET cash_module_enabled = true WHERE id=$1`, [g.tenantId]);
    }
  });

  // =========================================================================
  // 12. Arqueo sorpresa por el servicio y cierre operativo del día
  // =========================================================================
  await t.test('12. el arqueo resuelve su diferencia y el cierre operativo lee los estados reales', async () => {
    const session = (await q(g, `SELECT id FROM cash_sessions WHERE tenant_id=$1 AND cash_register_id=$2 AND status IN ('OPEN','REOPENED')`, [g.tenantId, g.registerId])).rows[0];
    assert.ok(session, 'La jornada del cajero de la prueba 10 sigue abierta.');
    const audit = await withBranch(g, () => auditsService.requestAudit(owner(g, {
      auditType: 'CASHIER', branchId: g.branchId, cashRegisterId: g.registerId,
      password: OWNER_PASSWORD, idempotencyKey: randomUUID()
    })));
    assert.equal(audit.status, 'OPEN');
    // Con el arqueo abierto la caja está congelada.
    await rejects(
      withBranch(g, () => cashService.addMovement(cashier(g, {
        movementType: 'OTHER', direction: 'INFLOW', category: 'Cobro', amount: 2000, reason: 'Durante el arqueo',
        evidenceUrls: [], denominationLines: [note(g, '2000.00', 1)], idempotencyKey: randomUUID()
      }, { sessionId: session.id }))),
      'CASH_AUDIT_IN_PROGRESS'
    );
    // Esperado 10 x 2000; se cuentan 9.
    await withBranch(g, () => auditsService.declareAudit(owner(g, { lines: [note(g, '2000.00', 9)], evidenceUrls: [] }, { auditId: audit.id })));
    const resolved = await withBranch(g, () => auditsService.resolveAudit(owner(g, {
      result: 'OBSERVED', resolutionNotes: 'Faltan dos mil pesos en la gaveta', password: OWNER_PASSWORD
    }, { auditId: audit.id })));
    assert.equal(resolved.status, 'RESOLVED');
    const difference = (await q(g, `SELECT custody_kind, difference_type, amount::text, status FROM cash_reconciliation_differences WHERE tenant_id=$1 AND audit_id=$2`, [g.tenantId, audit.id])).rows[0];
    assert.deepEqual(difference, { custody_kind: 'CASHIER', difference_type: 'SHORTAGE', amount: '2000.00', status: 'PENDING_EXPLANATION' });

    // El cierre operativo cuenta como resueltas las diferencias cerradas, no
    // solo los estados de expedientes antiguos.
    const reconciliation = await import('../src/modules/reconciliation/reconciliation.repository.js');
    const today = (await q(f, `SELECT business_date::text AS d FROM cash_vault_days WHERE tenant_id=$1 ORDER BY business_date DESC LIMIT 1`, [f.tenantId])).rows[0].d;
    const activity = await withTenant(f.tenantId, (client) => reconciliation.dayActivity(client, { tenantId: f.tenantId, operationalDate: today }));
    assert.equal(Number(activity.unresolvedDifferences), 0, 'El faltante del cajero de la prueba 6 está CLOSED y no bloquea la fecha.');
  });

  // =========================================================================
  // 13. Reabrir una custodia exige la fecha viva (VAULT-INV-010, ADR-007)
  // =========================================================================
  await t.test('13. la custodia enviada no se reabre sobre una fecha cerrada, y sí cuando la fecha vuelve a abrirse', async () => {
    // La custodia de g todavía tiene jornadas abiertas: no puede enviarse.
    const busyCustody = (await q(g, `SELECT id FROM cash_officer_custodies WHERE tenant_id=$1 AND status IN ('OPEN','REOPENED')`, [g.tenantId])).rows[0];
    assert.ok(busyCustody);
    const busyQuantity = await officerQuantity(g, busyCustody.id, '2000.00');
    await rejects(withBranch(g, () => vaultService.submitCustodyClosure(officer(g, {
      declaredTotal: busyQuantity * 2000, denominationLines: [note(g, '2000.00', busyQuantity)]
    }, { custodyId: busyCustody.id }))), 'CASH_CUSTODY_CASHIERS_PENDING');

    // La prueba de reapertura usa una empresa aislada sin jornadas pendientes.
    await withBranch(h, () => vaultDayService.openVaultDay(owner(h, {
      branchId: h.branchId, currency: h.currency, lines: [], notes: 'Apertura', idempotencyKey: randomUUID()
    })));
    await withBranch(h, () => vaultService.fundVault(owner(h, {
      branchId: h.branchId, currency: h.currency, amount: 20000,
      lines: [note(h, '2000.00', 10)], reason: 'Fondeo de prueba', idempotencyKey: randomUUID()
    })));
    const hVault = await vaultOf(h);
    await withTenant(h.tenantId, (client) => officers.createAssignment(client, {
      tenantId: h.tenantId, branchId: h.branchId, vaultId: hVault.id, officerUserId: h.officerId,
      reason: 'Oficial de prueba', actorId: h.ownerId, effectiveFrom: '2026-01-01', effectiveUntil: null
    }));
    await withBranch(h, () => vaultService.openCustody(officer(h, {
      branchId: h.branchId, currency: h.currency, lines: [note(h, '2000.00', 6)], idempotencyKey: randomUUID()
    })));
    const custody = (await q(h, `SELECT id, operational_date::text AS "operationalDate" FROM cash_officer_custodies WHERE tenant_id=$1 AND status IN ('OPEN','REOPENED')`, [h.tenantId])).rows[0];
    assert.ok(custody);
    const quantity = await officerQuantity(h, custody.id, '2000.00');
    const submitted = await withBranch(h, () => vaultService.submitCustodyClosure(officer(h, {
      declaredTotal: quantity * 2000, denominationLines: [note(h, '2000.00', quantity)]
    }, { custodyId: custody.id })));
    assert.equal(submitted.differenceTotal, 0);
    assert.equal((await q(h, `SELECT status FROM cash_officer_custodies WHERE id=$1`, [custody.id])).rows[0].status, 'SUBMITTED');

    // Corte operativo (067) cerrado sobre la fecha de la custodia.
    await q(h, `INSERT INTO operational_day_closures (tenant_id, operational_date, closed_by, summary) VALUES ($1, $2::date, $3, '{}'::jsonb)`, [h.tenantId, custody.operationalDate, h.ownerId]);
    await rejects(
      withBranch(h, () => vaultService.reopenCustody(owner(h, { reason: 'Reabrir sobre fecha cerrada' }, { custodyId: custody.id }))),
      'CASH_OPERATIONAL_DAY_CLOSED'
    );
    assert.equal((await q(h, `SELECT status FROM cash_officer_custodies WHERE id=$1`, [custody.id])).rows[0].status, 'SUBMITTED', 'La negativa no deja rastro en la custodia.');

    // Con la fecha reabierta la reapertura desde SUBMITTED sigue siendo válida:
    // la guarda 119 solo cierra la salida de CLOSED.
    await q(h, `UPDATE operational_day_closures SET status = 'REOPENED', reopened_by = $3, reopened_at = CURRENT_TIMESTAMP, reopen_reason = 'Reapertura para la prueba' WHERE tenant_id=$1 AND operational_date = $2::date`, [h.tenantId, custody.operationalDate, h.ownerId]);
    const reopened = await withBranch(h, () => vaultService.reopenCustody(owner(h, { reason: 'Corregir el cuadre enviado' }, { custodyId: custody.id })));
    assert.equal(reopened.status, 'REOPENED');
    assert.equal((await q(h, `SELECT status FROM cash_officer_custody_closures WHERE id=$1`, [submitted.id])).rows[0].status, 'SUPERSEDED');
    assert.equal(await officerQuantity(h, custody.id, '2000.00'), quantity, 'Reabrir desde SUBMITTED no mueve billetes: nada había vuelto a la bóveda.');
  });

  // PG-C03/C10/C11: dos personas con nombramiento operativo, sin depender del
  // rol proyectado, y dos cierres independientes en la misma custodia.
  await t.test('14. dos cajeros independientes, carrera de devolución y cierre real sin efectivo', async () => {
    const custody = (await q(h, `SELECT id, vault_id AS "vaultId", operational_date::text AS d FROM cash_officer_custodies
      WHERE tenant_id=$1 AND status='REOPENED'`, [h.tenantId])).rows[0];
    assert.ok(custody);
    const second = randomUUID(), register = randomUUID(), roleId = randomUUID();
    additionalUsers.push(second);
    const { assign } = await import('../src/modules/users/operational-functions.repository.js');
    const { isEligibleCashParticipant } = await import('../src/modules/cash/cash-operational-eligibility.js');
    const permissions = await withTenant(h.tenantId, async client => {
      await client.query(`INSERT INTO users(id,name,username,email,password_hash) VALUES ($1,'Segundo cajero',$2,$3,'synthetic')`,
        [second, `cash-${second}`, `${second}@example.test`]);
      await client.query(`INSERT INTO roles(id,tenant_id,code,name,permissions) VALUES
        ($1,$2,'LOCAL_237','Nombre ajeno a Caja',ARRAY['cash.view','cash.sessions.operate']::text[])`, [roleId,h.tenantId]);
      const member = (await client.query(`INSERT INTO memberships(tenant_id,user_id,role,role_id)
        VALUES($1,$2,'CUSTOM',$3) RETURNING id`, [h.tenantId,second,roleId])).rows[0];
      await client.query(`UPDATE membership_roles SET is_primary=false WHERE tenant_id=$1 AND membership_id=$2`, [h.tenantId,member.id]);
      assert.equal(await isEligibleCashParticipant(client,h.tenantId,custody.d,'CASHIER',second,h.branchId),false);
      await assign(client,{tenantId:h.tenantId,userId:second,functionCode:'CASHIER',branchId:h.branchId,
        effectiveFrom:custody.d,actorId:h.ownerId,reason:'Nombramiento independiente'});
      assert.equal(await isEligibleCashParticipant(client,h.tenantId,custody.d,'CASHIER',second,h.branchId),true);
      await client.query(`INSERT INTO cash_registers(id,tenant_id,branch_id,code,name,currency,created_by)
        VALUES($1,$2,$3,'CAJA-02','Caja dos',$4,$5)`,[register,h.tenantId,h.branchId,h.currency,h.ownerId]);
      for (const [id, box] of [[h.cashierId,h.registerId],[second,register]]) {
        await cashiers.createAssignment(client,{tenantId:h.tenantId,branchId:h.branchId,vaultId:custody.vaultId,
          cashRegisterId:box,cashierUserId:id,currency:h.currency,actorId:h.ownerId,
          reason:'Caja de prueba 237',effectiveFrom:custody.d,effectiveUntil:null});
      }
      return (await client.query(`SELECT membership_effective_permissions_058($1,$2) AS p`,[h.tenantId,member.id])).rows[0].p as string[];
    });
    assert.ok(permissions.includes('cash.sessions.operate'));
    assert.ok(!permissions.includes('cash.transfers.request'));
    // Una jornada abierta en otra sucursal de la misma empresa no bloquea
    // la custodia ni el cierre de la bóveda principal.
    const northId = await withTenant(h.tenantId, async client => {
      const { rows: [north] } = await client.query<{ id: string }>(
        `INSERT INTO branches (tenant_id,code,name,currency,timezone,is_main,status)
          SELECT tenant_id,'NORTE-CIERRE','Norte de recertificación',currency,timezone,false,'ACTIVE'
            FROM branches WHERE tenant_id=$1 AND id=$2 RETURNING id`, [h.tenantId,h.branchId]);
      assert.ok(north);
      return north.id;
    });
    const north: CashFixture = {
      ...h, branchId: northId, branchContext: {
        ...h.branchContext, mode: 'BRANCH', branchId: northId, canViewAll: false, allowedBranchIds: [northId],
        branches: [{ id: northId, code: 'NORTE-CIERRE', name: 'Norte de recertificación', isMain: false, isPrimary: true }]
      }
    };
    await withBranch(north,()=>vaultDayService.openVaultDay(owner(north,{
      branchId:northId,currency:h.currency,lines:[],idempotencyKey:randomUUID()
    })));
    const northSession = await withBranch(north,()=>cashService.openSession(owner(north,{
      branchId:northId,idempotencyKey:randomUUID()
    })));
    const actor = (id: string, body: unknown, params: Record<string,string> = {}) =>
      id === h.cashierId ? cashier(h,body,params) : fakeRequest(h,second,{permissions,body,params});
    const open = async (id:string, box:string) => {
      const delivery = await withBranch(h,()=>deliveryService.registerDelivery(officer(h,{
        cashierUserId:id,cashRegisterId:box,deliveryType:'OPENING',amount:2000,lines:[note(h,'2000.00',1)],
        reason:'Fondo inicial',idempotencyKey:randomUUID()
      })));
      await withBranch(h,()=>deliveryService.confirmDelivery(actor(id,{confirmedAmount:2000,lines:[note(h,'2000.00',1)]},{deliveryId:delivery.id})));
      return delivery.cashSessionId as string;
    };
    const [one,two] = await Promise.all([open(h.cashierId,h.registerId),open(second,register)]);
    const submit = async (id:string,sessionId:string,amount:number) => {
      await withBranch(h,()=>cashService.submit(actor(id,{
        declarations:[{method:'CASH',declaredAmount:amount,evidenceUrls:[],denominationLines:amount ? [note(h,'2000.00',1)] : []}],
        idempotencyKey:randomUUID()
      },{sessionId})));
      await withBranch(h,()=>cashService.decide(owner(h,{decision:'APPROVE',reason:'Aprobado'},{sessionId})));
    };
    const returnPayload = (cashSessionId:string) => ({cashSessionId,amount:2000,lines:[note(h,'2000.00',1)],
      reason:'Devolución',idempotencyKey:randomUUID()});
    await submit(h.cashierId,one,2000);
    const race = await Promise.allSettled([
      withBranch(h,()=>deliveryService.registerReturn(actor(h.cashierId,returnPayload(one)))),
      withBranch(h,()=>transfersService.requestTransfer(owner(h,{
        transferType:'CASHIER_TO_OFFICER',sourceBranchId:h.branchId,destinationBranchId:h.branchId,
        senderUserId:h.cashierId,receiverUserId:h.officerId,cashRegisterId:h.registerId,
        amount:2000,reason:'Devolución concurrente',evidenceUrls:[],idempotencyKey:randomUUID()
      })))
    ]);
    assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
    let firstDelivery;
    if(race[0]?.status==='fulfilled') firstDelivery=race[0].value;
    else {
      assert.ok(race[1]?.status==='fulfilled');
      await withBranch(h,()=>transfersService.cancelTransfer(owner(h,{}, {transferId:(race[1] as PromiseFulfilledResult<any>).value.id})));
      firstDelivery=await withBranch(h,()=>deliveryService.registerReturn(actor(h.cashierId,returnPayload(one))));
    }
    await assert.rejects(withBranch(north,()=>deliveryService.cancelDelivery(owner(north,
      {reason:'No pertenece a esta sucursal'},{deliveryId:firstDelivery.id}))),
    (error: {status?:number}) => error.status === 403 || error.status === 404);
    await withBranch(h,()=>deliveryService.cancelDelivery(actor(h.cashierId,
      {reason:'Corregir devolución antes del recuento'},{deliveryId:firstDelivery.id})));
    const [reopen, replacement] = await Promise.allSettled([
      withBranch(h,()=>cashService.reopen(owner(h,{reason:'Revisar jornada concurrente'},{sessionId:one}))),
      withBranch(h,()=>deliveryService.registerReturn(actor(h.cashierId,returnPayload(one))))
    ]);
    assert.equal(replacement.status,'fulfilled');
    firstDelivery = replacement.value;
    if (reopen.status === 'fulfilled') {
      // Si la reapertura se confirmó primero, la devolución durante una
      // jornada reabierta sigue siendo válida. Se vuelve a presentar el cuadre.
      await withBranch(h,()=>deliveryService.cancelDelivery(actor(h.cashierId,
        {reason:'Volver a declarar el cuadre'},{deliveryId:firstDelivery.id})));
      await submit(h.cashierId,one,2000);
      firstDelivery=await withBranch(h,()=>deliveryService.registerReturn(actor(h.cashierId,returnPayload(one))));
    } else {
      assert.equal(reopen.reason?.code,'CASH_SESSION_HANDOFF_IN_PROGRESS');
    }
    assert.equal(await expectedCash(h,one),'2000.00');
    await withBranch(h,()=>deliveryService.confirmDelivery(officer(h,{confirmedAmount:2000,lines:[note(h,'2000.00',1)]},{deliveryId:firstDelivery.id})));
    await assert.rejects(withBranch(h,()=>cashService.reopen(owner(h,
      {reason:'No se reabre tras entregar'},{sessionId:one}))),{code:'CASH_SESSION_HANDED_OFF'});
    await withBranch(h,()=>cashService.close(owner(h,{reason:'Cierre'},{sessionId:one})));
    assert.equal(await expectedCash(h,one),'0.00');
    const detail=await withBranch(h,()=>vaultService.custodyDetail(owner(h,{}, {custodyId:custody.id})));
    assert.deepEqual(detail.blockers.sessions.map((row:any)=>row.id),[two]);
    // Segunda gaveta devuelve su fondo durante la jornada y declara cero al cerrar.
    const secondDelivery=await withBranch(h,()=>deliveryService.registerReturn(actor(second,returnPayload(two))));
    await withBranch(h,()=>deliveryService.confirmDelivery(officer(h,{confirmedAmount:2000,lines:[note(h,'2000.00',1)]},{deliveryId:secondDelivery.id})));
    await submit(second,two,0);
    await withBranch(h,()=>cashService.close(owner(h,{reason:'Cierre sin efectivo'},{sessionId:two})));
    assert.equal(await expectedCash(h,two),'0.00');
    assert.equal(await officerQuantity(h,custody.id,'2000.00'),6);
    const closure=await withBranch(h,()=>vaultService.submitCustodyClosure(officer(h,{
      declaredTotal:12000,denominationLines:[note(h,'2000.00',6)]
    }, {custodyId:custody.id})));
    assert.equal(closure.differenceTotal,0);
    await withBranch(h,()=>vaultService.decideCustody(owner(h,{decision:'APPROVE',reason:'Cuadre revisado'},{custodyId:custody.id})));
    await withBranch(h,()=>vaultService.closeCustody(owner(h,{reason:'Cierre de prueba'},{custodyId:custody.id})));
    assert.equal(await vaultBalance(h),'20000.00');
    assert.equal(await officerQuantity(h,custody.id,'2000.00'),0);
    assert.equal((await balances(h))['1105'],'0.00');
    assert.equal((await balances(h))['1108'],'0.00');
    const day=await withBranch(h,()=>vaultDayService.closeVaultDay(owner(h,{
      branchId:h.branchId,currency:h.currency,lines:[{denominationId:h.denominations.get('2000.00'),declaredQuantity:10}],
      notes:'Cierre final',idempotencyKey:randomUUID()
    })));
    assert.equal(day.balanced,true);
    assert.equal((await withBranch(north,()=>cashService.detail(owner(north,{}, {sessionId:northSession.id})))).session.status,'OPEN');
  });

  async function recoverPreviousSession(r: CashFixture, periodStatus: 'OPEN' | 'CLOSED') {
    const scope = { branchId: r.branchId, currency: r.currency };
    const lines = [note(r, '2000.00', 1)];
    const vault = await vaultOf(r);
    const date = await withTenant(r.tenantId, client => cashRepository.operationalDate(client, r.tenantId));
    const priorDate = (await q(r, `SELECT (date_trunc('month',$1::date)-interval '1 day')::date::text AS date`, [date])).rows[0].date as string;
    assert.ok(priorDate < date);
    await withTenant(r.tenantId, async client => {
      await officers.createAssignment(client, { ...scope, tenantId: r.tenantId, vaultId: vault.id,
        officerUserId: r.officerId, reason: 'Oficial de recuperación', actorId: r.ownerId, effectiveFrom: date, effectiveUntil: null });
      await cashiers.createAssignment(client, { ...scope, tenantId: r.tenantId, vaultId: vault.id,
        cashRegisterId: r.registerId, cashierUserId: r.cashierId, actorId: r.ownerId,
        effectiveFrom: date, effectiveUntil: null, reason: 'Gaveta de recuperación' });
    });
    await withBranch(r, () => vaultDayService.openVaultDay(owner(r, { ...scope, lines: [], idempotencyKey: randomUUID() })));
    const custody = () => withBranch(r, () => vaultService.openCustody(officer(r, { ...scope, lines, idempotencyKey: randomUUID() })));

    // Sembrar hechos anteriores en sus fechas originales por los repositorios,
    // con libros de bóveda, billetes, contrapartida y contabilidad reconciliados.
    const { original, opening } = await withBranch(r, () => withTenant(r.tenantId, async client => {
      const scopeAtOrigin = { tenantId: r.tenantId, ...scope, vaultId: vault.id, operationalDate: priorDate };
      const funds = { ...scopeAtOrigin, amount: '2000.00', lines, reason: 'Fondo sintético de la fecha de origen' };
      const funding = await vaultRepository.createVaultMovement(client, { ...funds, movementType: 'FUND_IN',
        direction: 'INFLOW', sourceType: 'VAULT_FUNDING', actorId: r.ownerId, idempotencyKey: randomUUID() });
      await ledger.recordAccountingEvent(client, { ...funds, operationType: 'VAULT_FUNDING', sourceType: 'cash_vault_movement',
        sourceId: funding.id, description: funds.reason, actorId: r.ownerId });
      const custodyPolicy = await vaultRepository.currentCustodyPolicy(client, r.tenantId);
      const original = await vaultRepository.createCustody(client, { ...scopeAtOrigin, officerUserId: r.officerId,
        custodyCode: 'CUS-ORIGEN', policyVersionId: custodyPolicy.id, vaultBalanceAtOpen: funds.amount,
        allocationPercent: 100, allocatedAmount: funds.amount, openedBy: r.officerId, idempotencyKey: randomUUID() });
      const allocation = await vaultRepository.createVaultMovement(client, { ...funds, movementType: 'ALLOCATE_TO_OFFICER',
        direction: 'OUTFLOW', sourceType: 'OFFICER_ALLOCATION', sourceId: original.id, relatedCustodyId: original.id,
        actorId: r.officerId, idempotencyKey: randomUUID() });
      await denominationRepository.recordOfficerDenominationMovements(client, { ...scopeAtOrigin, lines,
        officerUserId: r.officerId, custodyId: original.id, direction: 'IN', sourceType: 'OFFICER_ALLOCATION',
        sourceId: original.id, actorId: r.officerId });
      await ledger.recordAccountingEvent(client, { ...funds, operationType: 'OFFICER_FUNDING', sourceType: 'cash_vault_movement',
        sourceId: allocation.id, description: funds.reason, actorId: r.officerId });
      const session = await cashRepository.openSession(client, { ...scopeAtOrigin, registerId: r.registerId,
        actorId: r.officerId, responsibleUserId: r.cashierId, openingAmount: 0, status: 'PENDING_FUNDING',
        sessionCode: 'CAJ-ORIGEN', idempotencyKey: randomUUID() });
      const opening = await deliveryRepository.createDelivery(client, { ...funds,
        lines: lines.map(line => ({ ...line, currency: r.currency, subtotal: funds.amount })),
        custodyId: original.id, cashSessionId: session.id, cashRegisterId: r.registerId,
        officerUserId: r.officerId, cashierUserId: r.cashierId, deliveryType: 'OPENING',
        direction: 'OFFICER_TO_CASHIER', deliveryCode: 'ENT-ORIGEN', registeredBy: r.officerId, idempotencyKey: randomUUID() });
      return { original, opening };
    }));
    const sessionId = opening.cashSessionId as string;
    await withBranch(r, () => deliveryService.confirmDelivery(cashier(r, {confirmedAmount: 2000, lines}, { deliveryId: opening.id })));
    await withBranch(r, () => cashService.submit(cashier(r, { declarations: [
      { method: 'CASH', declaredAmount: 2000, evidenceUrls: [], denominationLines: lines }
    ], idempotencyKey: randomUUID() }, { sessionId })));
    await withBranch(r, () => cashService.decide(owner(r, { decision: 'APPROVE', reason: 'Cuadre histórico aprobado' }, { sessionId })));
    // Simula el estado legado: el oficial ya había entregado todos sus billetes
    // y terminó la custodia antes de que se exigiera concluir la jornada.
    assert.equal(await officerQuantity(r, original.id, '2000.00'), 0);
    await q(r, "UPDATE cash_officer_custodies SET status='CLOSED', closed_at=now() WHERE id=$1", [original.id]);
    const snapshot = (await q(r, 'SELECT * FROM cash_officer_custodies WHERE id=$1', [original.id])).rows[0];
    const period = (await q(r, 'SELECT period_id AS id FROM accounting_period_for_date_124($1,$2::date)',
      [r.tenantId, priorDate])).rows[0].id;
    if (periodStatus === 'CLOSED') {
      const closure = await withBranch(r, () => accounting.closePeriod(owner(r,
        { reason: 'Cierre formal del mes de origen' }, { periodId: period })));
      assert.equal(closure.status, 'CLOSED');
    }
    const originalPeriod = (await q(r, 'SELECT * FROM accounting_periods WHERE id=$1', [period])).rows[0];
    assert.equal(originalPeriod.status, periodStatus);
    const originalJournal = () => q(r, `SELECT to_jsonb(e) AS entry FROM accounting_journal_entries e
      WHERE e.tenant_id=$1 AND e.period_id=$2 ORDER BY e.id`, [r.tenantId, period]);
    const oldEntries = (await originalJournal()).rows;
    assert.ok(oldEntries.some(row => row.entry.source_id === opening.id));
    await withBranch(r, () => vaultService.fundVault(owner(r, { ...scope, amount: 10000, lines: [note(r, '2000.00', 5)],
      reason: 'Fondo físico de la fecha de recuperación', idempotencyKey: randomUUID() })));
    const destination = await custody();
    assert.notEqual(destination.id, original.id);
    const originalEntry = await journal(r, 'cash_fund_delivery', opening.id);
    const payload = {
      transferType: 'CASHIER_TO_OFFICER', sourceBranchId: r.branchId, destinationBranchId: r.branchId,
      cashRegisterId: r.registerId, senderUserId: r.cashierId, receiverUserId: r.officerId, amount: 2000,
      reason: 'Devolución de fondos históricos', evidenceUrls: [], idempotencyKey: randomUUID()
    };
    const requestor = (body: unknown) => fakeRequest(r, r.cashierId, {
      body, permissions: ['cash.transfers.request', 'cash.transfers.extraordinary', 'cash.sessions.operate']
    });
    const request = (body: unknown) => withBranch(r, () => transfersService.requestTransfer(requestor(body)));
    await rejects(request(payload), 'CASH_HISTORICAL_RECOVERY_REQUIRED');
    const recovery = { ...payload, recoverySessionId: sessionId, isExtraordinary: true,
      extraordinaryReason: 'La custodia que entregó el efectivo terminó' };
    await assert.rejects(withBranch(g, () => transfersService.requestTransfer(owner(g, recovery))),
      (error: {status?:number}) => error.status === 403 || error.status === 404);
    await rejects(request({ ...recovery, amount: 1000 }), 'CASH_HISTORICAL_RECOVERY_AMOUNT');
    const transfer = await request(recovery);
    assert.equal(transfer.status, 'REQUESTED');
    assert.equal((await request(recovery)).id, transfer.id);
    // En el clúster desechable, envejece la constancia para comprobar
    // que el purgado de bitácora no deja el traspaso sin su origen.
    await q(r, `UPDATE audit_logs SET created_at=now()-interval '25 months'
      WHERE tenant_id=$1 AND entity_id=$2 AND action='ACCOUNTING_CASH_HISTORICAL_RECOVERY_REQUESTED'`,
    [r.tenantId, transfer.id]);
    await q(r, 'SELECT audit_purge_expired_147($1)', [r.tenantId]);
    await rejects(request({ ...recovery, idempotencyKey: randomUUID() }), 'CASH_SESSION_TRANSFER_PENDING');
    const transferId = transfer.id;
    await rejects(withBranch(r, () => transfersService.dispatchTransfer(cashier(r, { lines }, { transferId }))),
      'CASH_TRANSFER_APPROVAL_REQUIRED');
    await rejects(withBranch(r, () => transfersService.approveTransfer(officer(r,
      { decision: 'APPROVE', reason: 'Revisión por quien recibe' }, { transferId }))), 'CASH_HISTORICAL_RECOVERY_INDEPENDENT_REVIEW');
    await withBranch(r, () => transfersService.approveTransfer(owner(r,
      { decision: 'APPROVE', reason: 'Evidencia comprobada por un tercero' }, { transferId })));
    await rejects(withBranch(r, () => transfersService.dispatchTransfer(owner(r, { lines }, { transferId }))),
      'CASH_TRANSFER_DISPATCH_DENIED');
    await withBranch(r, () => transfersService.dispatchTransfer(cashier(r, { lines }, { transferId })));
    assert.equal((await balances(r))['1110'], '2000.00');
    const mismatch = await withBranch(r, () => transfersService.receiveTransfer(officer(r,
      { lines: [note(r, '1000.00', 2)] }, { transferId })));
    assert.equal(mismatch.accepted, false);
    assert.equal((await balances(r))['1110'], '2000.00');
    assert.equal(await officerQuantity(r, destination.id, '2000.00'), 1);
    await rejects(withBranch(r, () => transfersService.receiveTransfer(owner(r, { lines }, { transferId }))),
      'CASH_TRANSFER_RECEIPT_DENIED');
    assert.equal((await withBranch(r, () => transfersService.receiveTransfer(officer(r, { lines }, { transferId })))).accepted, true);
    await rejects(withBranch(r, () => cashService.close(owner(r, {reason: 'Sin conciliación'}, {sessionId}))),
      'CASH_HISTORICAL_RECOVERY_RECONCILE_REQUIRED');
    await withBranch(r, () => transfersService.reconcileTransfer(owner(r, {}, { transferId })));
    await withBranch(r, () => cashService.close(owner(r, {reason: 'Recuperación conciliada'}, {sessionId})));
    assert.equal(await expectedCash(r, sessionId), '0.00');
    assert.equal(await officerQuantity(r, destination.id, '2000.00'), 2);
    const finalBalances = await balances(r);
    assert.equal(finalBalances['1110'], '0.00');
    assert.equal(finalBalances['1105'], '0.00');
    assert.equal(finalBalances['1108'], '4000.00');
    assert.deepEqual((await q(r, 'SELECT * FROM cash_officer_custodies WHERE id=$1', [original.id])).rows[0], snapshot);
    assert.deepEqual(await journal(r, 'cash_fund_delivery', opening.id), originalEntry);
    const checkpoints = (await q(r, `SELECT e.operational_date::text AS date, p.status
      FROM accounting_journal_entries e
      JOIN accounting_periods p ON p.id=e.period_id AND p.tenant_id=e.tenant_id
      JOIN cash_session_closures c ON c.id=e.source_id AND c.tenant_id=e.tenant_id
      WHERE e.tenant_id=$1 AND c.cash_session_id=$2
        AND e.operation_type='CASHIER_CLOSURE' AND e.entry_kind='CHECKPOINT'`,
    [r.tenantId, sessionId])).rows;
    assert.ok(checkpoints.length > 0, 'la recuperación conserva constancia contable de cierre');
    assert.ok(checkpoints.every(row => row.date === date && row.status === 'OPEN'));
    assert.deepEqual((await originalJournal()).rows, oldEntries);
    assert.deepEqual((await q(r, 'SELECT * FROM accounting_periods WHERE id=$1', [period])).rows[0], originalPeriod);
    const events = (await q(r, `SELECT action FROM audit_logs WHERE tenant_id=$1 AND entity_id=$2
      ORDER BY created_at, id`, [r.tenantId, transferId])).rows.map(row => row.action);
    for (const action of ['ACCOUNTING_CASH_HISTORICAL_RECOVERY_REQUESTED','CASH_TRANSFER_APPROVED','CASH_TRANSFER_DISPATCHED',
      'CASH_HISTORICAL_RECOVERY_COUNT_MISMATCH','CASH_TRANSFER_RECEIVED','CASH_TRANSFER_RECONCILED']) {
      assert.equal(events.filter(value => value === action).length, 1, action);
    }
    assert.equal((await q(r, 'SELECT status FROM cash_sessions WHERE id=$1', [sessionId])).rows[0].status, 'CLOSED');
  }

  await t.test('15a. recupera una jornada del mes anterior en período abierto', () =>
    recoverPreviousSession(legacyFixtures[0]!, 'OPEN'));
  await t.test('15b. recupera una jornada del mes anterior en período cerrado', () =>
    recoverPreviousSession(legacyFixtures[1]!, 'CLOSED'));

});

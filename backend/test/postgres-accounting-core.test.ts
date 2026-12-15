import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, Response } from 'express';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import {
  fakeRequest, note, seedCashTenant, withBranch, type CashFixture
} from './helpers/cash-fixture.js';
import { useCashRecognition } from './helpers/accounting-policy.js';

/**
 * Núcleo contable (120), recorrido por handlers y servicios reales contra
 * PostgreSQL, con el plan de cuentas y los roles del alta:
 *
 *   1. un cobro de 110 (100 capital, 8 interés, 2 mora) se asienta por su
 *      reparto real: Dr medio 110 / Cr cartera 100 / Cr interés 8 / Cr mora 2,
 *      en efectivo, por banco y con tarjeta configurada;
 *   2. con tarjeta sin cuenta, o con un rol de ingreso sin cuenta, no hay
 *      asiento parcial: el hecho entero queda UNMAPPED y se resuelve desde la
 *      cola cuando el contable configura el rol;
 *   3. la anulación reversa las tres líneas y deja hecho y asiento REVERSED
 *      enlazados; reintentar el mismo hecho en paralelo no lo asienta dos
 *      veces;
 *   4. un cobro en efectivo sin jornada no sube la caja mientras el módulo
 *      de Caja esté activo; con el módulo apagado no hay libro físico con el
 *      que divergir;
 *   5. cuentas: inactiva no recibe roles ni líneas; usada por un rol no se
 *      desactiva; con historia no cambia de código;
 *   6. guardas de la base con el rol de la aplicación: POSTED no pasa a
 *      REVERSED sin reverso, un POSTING no queda sin líneas, el origen tiene
 *      que ser formal y las cuentas controladas solo las mueve su subledger.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: núcleo contable por reparto, hechos durables y guardas', {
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
  const ledger = await import('../src/modules/accounting/accounting-ledger.service.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { postPaymentVoid } = await import('../src/modules/payments/payment-void.service.js');

  let f: CashFixture;   // módulo de Caja activo
  let m: CashFixture;   // módulo de Caja apagado (cobro manual)
  const loans: string[] = [];

  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 120);
    f = await seedCashTenant(setup, { label: 'Contable', cashFunctions: true });
    m = await seedCashTenant(setup, { label: 'Manual', cashFunctions: true });
    // Estas pruebas especifican el reparto de un cobro en base de efectivo.
    for (const fixture of [f, m]) await useCashRecognition(setup, fixture.tenantId, fixture.ownerId);
    for (const fixture of [f, m]) {
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [fixture.tenantId]);
      await setup.query(
        `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
         SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days'
           FROM plans WHERE code = 'ESSENTIAL'`,
        [fixture.tenantId]
      );
    }
    await setup.query('UPDATE organizations SET cash_module_enabled = false WHERE id = $1', [m.tenantId]);
  } finally {
    setup.release();
  }

  /**
   * Préstamo con una cuota vencida de 100 de capital y 8 de interés y una
   * penalidad fija de 2 por atraso: el cobro de 110 reparte 100/8/2.
   */
  async function seedLoan(fixture: CashFixture) {
    return withTenant(fixture.tenantId, async (client) => {
      const clientId = randomUUID();
      await client.query(
        `INSERT INTO clients
          (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by,
           reviewed_at, approval_status, status, policy_version_id, policy_snapshot,
           origin_branch_id, servicing_branch_id)
         VALUES ($1, $2, 'Rosa', 'Núñez', '8095550103', $3, $3,
                 CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE', $4, '{}'::jsonb, $5, $5)`,
        [clientId, fixture.tenantId, fixture.ownerId, fixture.policyVersionId, fixture.branchId]
      );
      const loanId = randomUUID();
      await client.query(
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
        [loanId, fixture.tenantId, clientId, `PG-ACC-${randomUUID().slice(0, 6)}`,
          fixture.ownerId, fixture.policyVersionId, fixture.branchId]
      );
      await client.query(
        `INSERT INTO installments
          (tenant_id, loan_id, installment_number, due_date, principal_amount,
           interest_amount, total_amount, paid_amount, balance_after, status)
         VALUES
           ($1, $2, 1, DATE '2026-08-01', 100.00, 8.00, 108.00, 0, 108.00, 'PENDING'),
           ($1, $2, 2, DATE '2026-09-01', 100.00, 8.00, 108.00, 0, 0.00, 'PENDING')`,
        [fixture.tenantId, loanId]
      );
      loans.push(loanId);
      return loanId;
    });
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      for (const fixture of [f, m]) await purgeTenant(cleanup, fixture.tenantId);
      await cleanup.query(
        'DELETE FROM users WHERE id = ANY($1::uuid[])',
        [[f, m].flatMap((fixture) => [fixture.ownerId, fixture.officerId, fixture.cashierId])]
      );
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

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
    params: Record<string, string> = {}
  ): Request => ({
    query: {}, params, body, headers: {},
    get: () => undefined,
    auth: {
      userId, tenantId: fixture.tenantId, membershipId: randomUUID(),
      sessionId: randomUUID(), role: 'OWNER', roleId: randomUUID(),
      roleCode: 'OWNER', roleName: 'Propietario', permissions: ['*'],
      isTenantOwner: userId === fixture.ownerId,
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
    assert.rejects(promise, (error: any) => String(error?.message).includes(text) || error?.code === text, `esperaba ${text}`);
  const accountId = async (fixture: CashFixture, code: string) =>
    (await q(fixture, `SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2`, [fixture.tenantId, code])).rows[0].id as string;
  /** Líneas del asiento vigente (no reverso) de un hecho. */
  async function journalLines(fixture: CashFixture, sourceId: string, reversal = false) {
    const rows = (await q(fixture,
      `SELECT line.direction, account.code, line.amount::text AS amount
         FROM accounting_journal_entries entry
         JOIN accounting_journal_lines line ON line.entry_id = entry.id AND line.tenant_id = entry.tenant_id
         JOIN accounting_chart_of_accounts account ON account.id = line.account_id
        WHERE entry.tenant_id = $1 AND entry.source_type = 'payment' AND entry.source_id = $2
          AND entry.entry_kind = 'POSTING'
          AND (entry.reversal_of_entry_id IS NOT NULL) = $3
        ORDER BY line.direction DESC, account.code`,
      [fixture.tenantId, sourceId, reversal])).rows;
    return rows.map((row: any) => `${row.direction} ${row.code} ${row.amount}`);
  }
  async function eventOf(fixture: CashFixture, sourceId: string, reversal = false) {
    return (await q(fixture,
      `SELECT status, journal_entry_id AS "entryId", control_role AS "controlRole",
              reversal_of_event_id AS "reversalOf", reversed_by_event_id AS "reversedBy",
              unmapped_operation_id AS "unmappedId"
         FROM accounting_events
        WHERE tenant_id = $1 AND source_type = 'payment' AND source_id = $2
          AND (reversal_of_event_id IS NOT NULL) = $3`,
      [fixture.tenantId, sourceId, reversal])).rows[0];
  }
  const paymentBody = (loanId: string, method: string, extra: Record<string, unknown> = {}) => ({
    loanId, amount: 110, paymentDate: '2026-09-11T14:00:00.000Z',
    method, paymentType: 'INSTALLMENT', collectorIsRecorder: true,
    idempotencyKey: randomUUID(), ...extra
  });
  const paymentId = (result: { body: any }) => (result.body.id ?? result.body.payment?.id) as string;

  let sessionId: string;

  await t.test('1. el cobro en efectivo se asienta por su reparto real dentro de una jornada', async () => {
    await withBranch(f, () => vaultDayService.openVaultDay(owner(f, {
      branchId: f.branchId, currency: f.currency, lines: [], notes: 'Apertura', idempotencyKey: randomUUID()
    })));
    await withBranch(f, () => vaultService.fundVault(owner(f, {
      branchId: f.branchId, currency: f.currency, amount: 100000,
      lines: [note(f, '2000.00', 50)], reason: 'Fondeo inicial', idempotencyKey: randomUUID()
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
      branchId: f.branchId, currency: f.currency, lines: [note(f, '2000.00', 20)], idempotencyKey: randomUUID()
    })));
    const delivery = await withBranch(f, () => deliveryService.registerDelivery(officer(f, {
      cashierUserId: f.cashierId, cashRegisterId: f.registerId, deliveryType: 'OPENING', amount: 20000,
      lines: [note(f, '2000.00', 10)], reason: 'Fondo inicial', idempotencyKey: randomUUID()
    })));
    await withBranch(f, () => deliveryService.confirmDelivery(cashier(f, {
      confirmedAmount: 20000, lines: [note(f, '2000.00', 10)]
    }, { deliveryId: delivery.id })));
    sessionId = (await q(f, `SELECT id FROM cash_sessions WHERE tenant_id=$1 AND cash_register_id=$2`, [f.tenantId, f.registerId])).rows[0].id;

    const loanId = await seedLoan(f);
    const cash = await invoke(postPayments, handlerRequest(f, f.cashierId, paymentBody(loanId, 'CASH', {
      cashSessionId: sessionId,
      receivedDenominationLines: [note(f, '100.00', 1), note(f, '10.00', 1)]
    })));
    assert.equal(cash.status, 201, JSON.stringify(cash.body));
    const id = paymentId(cash);
    const allocation = (await q(f, `SELECT principal_amount::text AS p, interest_amount::text AS i, late_fee_amount::text AS l FROM payment_allocations WHERE tenant_id=$1 AND payment_id=$2`, [f.tenantId, id])).rows[0];
    assert.deepEqual(allocation, { p: '100.00', i: '8.00', l: '2.00' }, 'El reparto real es 100 / 8 / 2.');
    assert.deepEqual(
      await journalLines(f, id),
      ['DEBIT 1105 110.00', 'CREDIT 1200 100.00', 'CREDIT 4100 8.00', 'CREDIT 4200 2.00']
    );
    const event = await eventOf(f, id);
    assert.equal(event.status, 'POSTED');
    assert.equal(event.controlRole, 'PAYMENT_CASH_CONTROL');
    const entry = (await q(f, `SELECT status, event_id, operation_type FROM accounting_journal_entries WHERE id=$1`, [event.entryId])).rows[0];
    assert.deepEqual(entry, { status: 'POSTED', event_id: (await q(f, `SELECT id FROM accounting_events WHERE journal_entry_id=$1`, [event.entryId])).rows[0].id, operation_type: 'LOAN_PAYMENT' });
    const components = (await q(f, `SELECT component, amount::text FROM accounting_event_components WHERE tenant_id=$1 AND event_id=(SELECT id FROM accounting_events WHERE journal_entry_id=$2) ORDER BY component`, [f.tenantId, event.entryId])).rows;
    assert.deepEqual(components, [
      { component: 'INTEREST', amount: '8.00' }, { component: 'LATE_FEE', amount: '2.00' }, { component: 'PRINCIPAL', amount: '100.00' }
    ]);

    // Anular: reverso línea por línea, hecho y asiento REVERSED enlazados.
    const voided = await invoke(postPaymentVoid, handlerRequest(f, f.ownerId, { reason: 'Cobro duplicado' }, { id }));
    assert.equal(voided.status, 200, JSON.stringify(voided.body));
    assert.deepEqual(
      await journalLines(f, id, true),
      ['DEBIT 1200 100.00', 'DEBIT 4100 8.00', 'DEBIT 4200 2.00', 'CREDIT 1105 110.00']
    );
    const original = await eventOf(f, id);
    const reversal = await eventOf(f, id, true);
    assert.equal(original.status, 'REVERSED');
    assert.equal(reversal.status, 'POSTED');
    assert.equal(original.reversedBy, (await q(f, `SELECT id FROM accounting_events WHERE journal_entry_id=$1`, [reversal.entryId])).rows[0].id);
    const originalEntry = (await q(f, `SELECT status, reversed_by_entry_id FROM accounting_journal_entries WHERE id=$1`, [original.entryId])).rows[0];
    assert.equal(originalEntry.status, 'REVERSED');
    assert.equal(originalEntry.reversed_by_entry_id, reversal.entryId);
  });

  await t.test('2. banco y tarjeta: la cuenta de control la decide el método; sin rol, UNMAPPED', async () => {
    const loanId = await seedLoan(f);
    const bank = await invoke(postPayments, handlerRequest(f, f.ownerId, paymentBody(loanId, 'TRANSFER', { reference: 'TRX-0001' })));
    assert.equal(bank.status, 201, JSON.stringify(bank.body));
    assert.deepEqual(
      await journalLines(f, paymentId(bank)),
      ['DEBIT 1120 110.00', 'CREDIT 1200 100.00', 'CREDIT 4100 8.00', 'CREDIT 4200 2.00']
    );

    // Tarjeta sin cuenta de compensación: sin asiento, sin líneas parciales.
    const loanCard = await seedLoan(f);
    const card = await invoke(postPayments, handlerRequest(f, f.ownerId, paymentBody(loanCard, 'CARD', { reference: 'AUTH-0001' })));
    assert.equal(card.status, 201, JSON.stringify(card.body));
    const cardId = paymentId(card);
    assert.deepEqual(await journalLines(f, cardId), []);
    const unmappedEvent = await eventOf(f, cardId);
    assert.equal(unmappedEvent.status, 'UNMAPPED');
    assert.ok(unmappedEvent.unmappedId);
    const pending = (await q(f, `SELECT id, status, description, event_id FROM accounting_unmapped_operations WHERE id=$1`, [unmappedEvent.unmappedId])).rows[0];
    assert.equal(pending.status, 'PENDING');
    assert.match(pending.description, /PAYMENT_CARD_CONTROL/);
    // Resolver sin rol todavía: sigue sin cuenta.
    await rejects(
      withBranch(f, () => accountingService.resolveUnmapped(owner(f, {}, { unmappedId: pending.id }))),
      'ACCOUNTING_MAPPING_STILL_MISSING'
    );
    // El contable configura la cuenta de la tarjeta (usa Bancos como clearing)
    // y la cola se resuelve con el mismo reparto.
    const bankAccount = await accountId(f, '1120');
    await withBranch(f, () => accountingService.saveAccountRole(owner(f, {
      roleCode: 'PAYMENT_CARD_CONTROL', currency: 'DOP', accountId: bankAccount,
      changeReason: 'Clearing de tarjeta en la cuenta bancaria.'
    })));
    const resolved = await withBranch(f, () => accountingService.resolveUnmapped(owner(f, {}, { unmappedId: pending.id })));
    assert.ok(resolved);
    assert.deepEqual(
      await journalLines(f, cardId),
      ['DEBIT 1120 110.00', 'CREDIT 1200 100.00', 'CREDIT 4100 8.00', 'CREDIT 4200 2.00']
    );
    assert.equal((await eventOf(f, cardId)).status, 'POSTED');
    assert.equal((await q(f, `SELECT status FROM accounting_unmapped_operations WHERE id=$1`, [pending.id])).rows[0].status, 'RESOLVED');

    // Un rol de ingreso sin cuenta deja el hecho entero sin asentar.
    // 124: una fila de configuración solo se retira con actor y momento.
    await q(f, `UPDATE accounting_account_roles SET status='INACTIVE', disabled_by=$2, disabled_at=CURRENT_TIMESTAMP WHERE tenant_id=$1 AND role_code='INTEREST_INCOME' AND status='ACTIVE'`, [f.tenantId, f.ownerId]);
    const loanNoInterest = await seedLoan(f);
    const partial = await invoke(postPayments, handlerRequest(f, f.ownerId, paymentBody(loanNoInterest, 'TRANSFER', { reference: 'TRX-0002' })));
    assert.equal(partial.status, 201);
    assert.deepEqual(await journalLines(f, paymentId(partial)), [], 'Nunca un asiento parcial.');
    const partialEvent = await eventOf(f, paymentId(partial));
    assert.equal(partialEvent.status, 'UNMAPPED');
    assert.match((await q(f, `SELECT description FROM accounting_unmapped_operations WHERE id=$1`, [partialEvent.unmappedId])).rows[0].description, /INTEREST_INCOME/);
    const interestAccount = await accountId(f, '4100');
    await withBranch(f, () => accountingService.saveAccountRole(owner(f, {
      roleCode: 'INTEREST_INCOME', currency: 'DOP', accountId: interestAccount,
      changeReason: 'Se restituye la cuenta de interés.'
    })));
    await withBranch(f, () => accountingService.resolveUnmapped(owner(f, {}, { unmappedId: partialEvent.unmappedId })));
    assert.deepEqual(
      await journalLines(f, paymentId(partial)),
      ['DEBIT 1120 110.00', 'CREDIT 1200 100.00', 'CREDIT 4100 8.00', 'CREDIT 4200 2.00']
    );
  });

  /** Un cobro real de la empresa, insertado como fila (124: el hecho prueba su origen). */
  async function seedPaymentRow(fixture: CashFixture, loanId: string, amount: string) {
    return (await q(fixture,
      `INSERT INTO payments (tenant_id, loan_id, receipt_number, currency, amount, payment_date, method, payment_type, received_by, status,
         operational_date, balance_before, balance_after, recorded_by, collection_branch_id, collection_branch_source, payment_channel,
         cash_link_status, synchronized_at)
       VALUES ($1, $2, $3, 'DOP', $4, CURRENT_TIMESTAMP, 'TRANSFER', 'INSTALLMENT', $5, 'CONFIRMED', CURRENT_DATE, $4, 0, $5, $6,
         'LOAN_SERVICING_BRANCH', 'BANK', 'DIRECT_OWNER', CURRENT_TIMESTAMP) RETURNING id`,
      [fixture.tenantId, loanId, `PG-${randomUUID().slice(0, 10).toUpperCase()}`, amount, fixture.ownerId, fixture.branchId])).rows[0].id as string;
  }

  await t.test('3. el mismo hecho reintentado en paralelo produce un solo asiento', async () => {
    const sourceId = await seedPaymentRow(f, await seedLoan(f), '110.00');
    const post = () => withTenant(f.tenantId, (client) => ledger.recordAllocatedAccountingEvent(client, {
      tenantId: f.tenantId, operationType: 'LOAN_PAYMENT_BANK', controlRole: 'PAYMENT_BANK_CONTROL',
      sourceType: 'payment', sourceId, branchId: f.branchId, currency: 'DOP', amount: '110.00',
      components: [
        { component: 'PRINCIPAL', amount: '100.00' }, { component: 'INTEREST', amount: '8.00' },
        { component: 'LATE_FEE', amount: '2.00' }
      ],
      operationalDate: '2026-09-12', description: 'Reintento concurrente.', actorId: f.ownerId
    }));
    const results = await Promise.all([post(), post(), post()]);
    const entryIds = new Set(results.map((result) => (result as any).entryId));
    assert.equal(entryIds.size, 1);
    assert.equal((await q(f, `SELECT count(*)::int AS n FROM accounting_journal_entries WHERE tenant_id=$1 AND source_id=$2`, [f.tenantId, sourceId])).rows[0].n, 1);
    assert.equal((await q(f, `SELECT count(*)::int AS n FROM accounting_events WHERE tenant_id=$1 AND source_id=$2`, [f.tenantId, sourceId])).rows[0].n, 1);
    assert.equal((await q(f, `SELECT count(*)::int AS n FROM accounting_journal_lines WHERE tenant_id=$1 AND entry_id=$2`, [f.tenantId, [...entryIds][0]])).rows[0].n, 4);
  });

  await t.test('4. un cobro en efectivo sin jornada no sube la caja mientras el módulo esté activo', async () => {
    const loanId = await seedLoan(f);
    await rejects(
      invoke(postPayments, handlerRequest(f, f.ownerId, paymentBody(loanId, 'CASH'))),
      'CASH_SESSION_REQUIRED'
    );
    assert.equal((await q(f, `SELECT count(*)::int AS n FROM payments WHERE tenant_id=$1 AND loan_id=$2`, [f.tenantId, loanId])).rows[0].n, 0);
    // Con el módulo apagado no existe libro físico: el cobro manual sigue.
    const loanManual = await seedLoan(m);
    const manual = await invoke(postPayments, handlerRequest(m, m.ownerId, paymentBody(loanManual, 'CASH')));
    assert.equal(manual.status, 201, JSON.stringify(manual.body));
    assert.equal((await q(m, `SELECT cash_link_status FROM payments WHERE id=$1`, [paymentId(manual)])).rows[0].cash_link_status, 'DIRECT_OWNER');
    assert.deepEqual(
      await journalLines(m, paymentId(manual)),
      ['DEBIT 1105 110.00', 'CREDIT 1200 100.00', 'CREDIT 4100 8.00', 'CREDIT 4200 2.00']
    );
  });

  await t.test('5. una cuenta inactiva no recibe roles ni líneas, una usada no se desactiva y la historia no se reescribe', async () => {
    const free = await withBranch(f, async () => accountingService.createAccount(owner(f, {
      parentId: await accountId(f, '45'), code: '4501', name: 'Otros ingresos'
    })));
    await withBranch(f, () => accountingService.updateAccount(owner(f, { name: 'Otros ingresos', isActive: false }, { accountId: free.id })));
    await rejects(
      withBranch(f, () => accountingService.saveAccountRole(owner(f, {
        roleCode: 'OTHER_CHARGE_INCOME', currency: 'DOP', accountId: free.id, changeReason: 'Hacia una cuenta inactiva.'
      }))),
      'ACCOUNTING_ACCOUNT_INACTIVE'
    );
    const cashierAccount = await accountId(f, '1105');
    await rejects(
      withBranch(f, () => accountingService.saveMapping(owner(f, {
        operationType: 'BANK_DEPOSIT', currency: 'DOP', debitAccountId: free.id,
        creditAccountId: cashierAccount, changeReason: 'Hacia una cuenta inactiva.'
      }))),
      'ACCOUNTING_ACCOUNT_INACTIVE'
    );
    // Por SQL tampoco: ni el rol ni una línea.
    await rejectsSql(
      q(f, `INSERT INTO accounting_account_roles (tenant_id, branch_id, role_code, currency, account_id, change_reason, created_by) VALUES ($1,NULL,'OTHER_CHARGE_INCOME','DOP',$2,'sql',$3)`, [f.tenantId, free.id, f.ownerId]),
      'ACCOUNTING_ACCOUNT_INACTIVE'
    );
    // Usada por un rol activo: no se desactiva.
    const lateFeeAccount = await accountId(f, '4200');
    await rejects(
      withBranch(f, () => accountingService.updateAccount(owner(f, { name: 'Ingresos por mora', isActive: false }, { accountId: lateFeeAccount }))),
      'ACCOUNTING_ACCOUNT_IN_USE'
    );
    await rejectsSql(
      q(f, `UPDATE accounting_chart_of_accounts SET is_active=false WHERE tenant_id=$1 AND code='4200'`, [f.tenantId]),
      'ACCOUNTING_ACCOUNT_IN_USE'
    );
    // Con historia, el código, el tipo y la naturaleza quedan fijos.
    await rejectsSql(q(f, `UPDATE accounting_chart_of_accounts SET code='1200X' WHERE tenant_id=$1 AND code='1200'`, [f.tenantId]), 'ACCOUNTING_ACCOUNT_HISTORY_LOCKED');
    await rejectsSql(q(f, `UPDATE accounting_chart_of_accounts SET account_type='INCOME', normal_balance='CREDIT' WHERE tenant_id=$1 AND code='1200'`, [f.tenantId]), 'ACCOUNTING_ACCOUNT_HISTORY_LOCKED');
    // 138: 1200 es además cuenta del sistema, y eso la protege primero. Una
    // cuenta propia con asientos responde CANNOT_BE_DELETED
    // (postgres-accounting-chart.test.ts §8).
    await rejectsSql(q(f, `DELETE FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='1200'`, [f.tenantId]), 'ACCOUNTING_ACCOUNT_SYSTEM_LOCKED');
  });

  await t.test('6. las guardas de la base rechazan al rol de la aplicación', async () => {
    const posted = (await q(f, `SELECT entry.id, entry.period_id, entry.event_id, entry.source_id, entry.source_type FROM accounting_journal_entries entry WHERE entry.tenant_id=$1 AND entry.status='POSTED' AND entry.entry_kind='POSTING' AND entry.source_type='payment' LIMIT 1`, [f.tenantId])).rows[0];
    // POSTED -> REVERSED sin reverso.
    await rejectsSql(q(f, `UPDATE accounting_journal_entries SET status='REVERSED' WHERE id=$1`, [posted.id]), 'ACCOUNTING_ENTRY_REVERSAL_REQUIRED');
    await rejectsSql(q(f, `UPDATE accounting_journal_entries SET status='REVERSED', reversed_by_entry_id=$2 WHERE id=$1`, [posted.id, posted.id]), 'ACCOUNTING_ENTRY_REVERSAL_REQUIRED');
    await rejectsSql(q(f, `UPDATE accounting_events SET status='REVERSED' WHERE id=$1`, [posted.event_id]), 'accounting_event_shape_12');
    await rejectsSql(q(f, `DELETE FROM accounting_events WHERE id=$1`, [posted.event_id]), 'ACCOUNTING_EVENT_CANNOT_BE_DELETED');
    await rejectsSql(q(f, `UPDATE accounting_events SET amount = amount + 1 WHERE id=$1`, [posted.event_id]), 'ACCOUNTING_EVENT_IMMUTABLE');

    // 124: cada hecho prueba su origen; se siembra un movimiento de bóveda real por hecho.
    const vaultRow = (await q(f, `SELECT id FROM cash_branch_vaults WHERE tenant_id=$1 AND branch_id=$2 LIMIT 1`, [f.tenantId, f.branchId])).rows[0];
    const newSource = () => withTenant(f.tenantId, async (client) => (await client.query(
      `INSERT INTO cash_vault_movements (tenant_id, branch_id, vault_id, currency, movement_type, direction, amount, operational_date, reason, created_by, idempotency_key, denominated)
       VALUES ($1,$2,$3,'DOP','FUND_IN','INFLOW',100,CURRENT_DATE,'Guardas de prueba',$4,$5,false) RETURNING id`,
      [f.tenantId, f.branchId, vaultRow.id, f.ownerId, randomUUID()])).rows[0].id as string);
    const newEvent = () => withTenant(f.tenantId, async (client) => {
      const sourceId = await newSource();
      const event = await client.query(
        `INSERT INTO accounting_events (tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, idempotency_key, created_by)
         VALUES ($1,$2,'CASH_INFLOW','cash_vault_movement',$3,CURRENT_DATE,'DOP',100,'Guardas',$4,$5) RETURNING id`,
        [f.tenantId, f.branchId, sourceId, `CASH_INFLOW:cash_vault_movement:${sourceId}`, f.ownerId]
      );
      return { eventId: event.rows[0].id as string, sourceId };
    });
    const entrySql = `INSERT INTO accounting_journal_entries (tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
                      VALUES ($1,$2,'POSTING','CASH_INFLOW',$3,$4,'DOP',CURRENT_DATE,$5,100,'Guardas',$6,$7,$8) RETURNING id`;

    // POSTING sin líneas. 131: el asiento y la marca del hecho van juntos, como
    // los escribe el motor, para que lo único que falle sea lo que se prueba.
    const orphan = await newEvent();
    await rejectsSql(
      withTenant(f.tenantId, async (client) => {
        const entry = await client.query(entrySql,
          [f.tenantId, f.branchId, 'cash_vault_movement', orphan.sourceId, posted.period_id, randomUUID(), f.ownerId, orphan.eventId]);
        await client.query(
          `UPDATE accounting_events SET status='POSTED', journal_entry_id=$3, posted_at=CURRENT_TIMESTAMP
            WHERE tenant_id=$1 AND id=$2`,
          [f.tenantId, orphan.eventId, entry.rows[0].id]);
      }),
      'ACCOUNTING_ENTRY_REQUIRES_LINES'
    );
    // Origen arbitrario (124: la guarda de origen lo rechaza antes que el CHECK).
    const manual = await newEvent();
    await rejectsSql(
      q(f, entrySql, [f.tenantId, f.branchId, 'manual', manual.sourceId, posted.period_id, randomUUID(), f.ownerId, manual.eventId]),
      'ACCOUNTING_SOURCE_NOT_FOUND'
    );
    await rejectsSql(
      q(f, `INSERT INTO accounting_events (tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, idempotency_key, created_by) VALUES ($1,$2,'CASH_INFLOW','manual',$3,CURRENT_DATE,'DOP',100,'x',$4,$5)`, [f.tenantId, f.branchId, randomUUID(), randomUUID(), f.ownerId]),
      'ACCOUNTING_SOURCE_NOT_FOUND'
    );
    // Origen formal con identificador inexistente (124).
    await rejectsSql(
      q(f, `INSERT INTO accounting_events (tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, idempotency_key, created_by) VALUES ($1,$2,'CASH_INFLOW','cash_vault_movement',$3,CURRENT_DATE,'DOP',100,'x',$4,$5)`, [f.tenantId, f.branchId, randomUUID(), randomUUID(), f.ownerId]),
      'ACCOUNTING_SOURCE_NOT_FOUND'
    );
    // Asiento sin evento.
    await rejectsSql(
      q(f, entrySql.replace(',$8)', ',NULL)'), [f.tenantId, f.branchId, 'cash_vault_movement', await newSource(), posted.period_id, randomUUID(), f.ownerId]),
      'accounting_entry_event_required_120'
    );
    // Cuenta controlada por Préstamos tocada desde un hecho de caja; caja
    // tocada desde un cierre (origen formal, pero ajeno al subledger).
    const controlled = await newEvent();
    await rejectsSql(
      withTenant(f.tenantId, async (client) => {
        const entry = await client.query(entrySql, [f.tenantId, f.branchId, 'cash_vault_movement', controlled.sourceId, posted.period_id, randomUUID(), f.ownerId, controlled.eventId]);
        await client.query(`INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id) VALUES ($1,$2,$3,'DEBIT',100,$4)`, [f.tenantId, entry.rows[0].id, await accountId(f, '1200'), f.branchId]);
      }),
      'ACCOUNTING_ACCOUNT_SYSTEM_CONTROLLED'
    );
    const vaultDay = (await q(f, `SELECT id FROM cash_vault_days WHERE tenant_id=$1 AND branch_id=$2 ORDER BY business_date DESC LIMIT 1`, [f.tenantId, f.branchId])).rows[0];
    await rejectsSql(
      withTenant(f.tenantId, async (client) => {
        const entry = await client.query(entrySql.replace("'POSTING'", "'CHECKPOINT'").replace(',$8)', ',NULL)'), [f.tenantId, f.branchId, 'cash_vault_day', vaultDay.id, posted.period_id, randomUUID(), f.ownerId]);
        await client.query(`INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id) VALUES ($1,$2,$3,'DEBIT',100,$4)`, [f.tenantId, entry.rows[0].id, await accountId(f, '1105'), f.branchId]);
      }),
      'ACCOUNTING_ACCOUNT_SYSTEM_CONTROLLED'
    );
    // Desbalanceado y con una cuenta inactiva.
    const unbalanced = await newEvent();
    await rejectsSql(
      withTenant(f.tenantId, async (client) => {
        const entry = await client.query(entrySql, [f.tenantId, f.branchId, 'cash_vault_movement', unbalanced.sourceId, posted.period_id, randomUUID(), f.ownerId, unbalanced.eventId]);
        await client.query(`INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id) VALUES ($1,$2,$3,'DEBIT',100,$5),($1,$2,$4,'CREDIT',60,$5)`, [f.tenantId, entry.rows[0].id, await accountId(f, '1105'), await accountId(f, '4900'), f.branchId]);
      }),
      'ACCOUNTING_ENTRY_NOT_BALANCED'
    );
    const inactive = await newEvent();
    await rejectsSql(
      withTenant(f.tenantId, async (client) => {
        const entry = await client.query(entrySql, [f.tenantId, f.branchId, 'cash_vault_movement', inactive.sourceId, posted.period_id, randomUUID(), f.ownerId, inactive.eventId]);
        await client.query(`INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id) VALUES ($1,$2,$3,'DEBIT',100,$5),($1,$2,$4,'CREDIT',100,$5)`, [f.tenantId, entry.rows[0].id, await accountId(f, '1105'), await accountId(f, '4501'), f.branchId]);
      }),
      'ACCOUNTING_ACCOUNT_INACTIVE'
    );
    // Segundo asiento para el mismo hecho (con el origen real del hecho).
    await rejectsSql(
      q(f, entrySql, [f.tenantId, f.branchId, 'payment', posted.source_id, posted.period_id, randomUUID(), f.ownerId, posted.event_id]),
      'accounting_entry_one_event_131'
    );
  });
});

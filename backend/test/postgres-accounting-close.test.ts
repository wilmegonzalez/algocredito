import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, Response } from 'express';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import {
  fakeRequest, note, seedCashTenant, withBranch, type CashFixture
} from './helpers/cash-fixture.js';

/**
 * Cierre de período, reporting y conciliaciones (122), por handlers y
 * servicios reales contra PostgreSQL con el rol de la aplicación:
 *
 *   1. dos sucursales con caja: traspaso de bóveda a bóveda, cobro de un
 *      préstamo de otra sucursal, desembolso en efectivo; la conciliación de
 *      caja (bóveda, gavetas, oficial) y la de cartera cuadran POR SUCURSAL
 *      y en total; el balance de comprobación cuadra y el mayor de la
 *      cartera lleva saldo corrido con trazabilidad al hecho de origen;
 *   2. cierre de período: bloqueado con UNMAPPED, con hecho de negocio sin
 *      evento, con cartera descuadrada; válido cuando todo cuadra; reabrir
 *      exige motivo; SQL directo CLOSED → OPEN rechazado; ningún asiento
 *      entra en un período cerrado (servicio y SQL); un cobro de un período
 *      cerrado solo se reversa cuando el período admite asientos, sin
 *      reabrirlo en silencio; el reporte distingue bruto, reversos y neto;
 *   3. roles: la API devuelve código y nombre de cuenta (no solo UUID) y el
 *      rol de adelantos no se puede asignar; RLS: nada de otra empresa.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: cierre de período, conciliaciones y reporting (122)', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
  const vaultRepository = await import('../src/modules/cash/cash-vault.repository.js');
  const vaultService = await import('../src/modules/cash/cash-vault.service.js');
  const vaultDayService = await import('../src/modules/cash/cash-vault-day.service.js');
  const deliveryService = await import('../src/modules/cash/cash-fund-delivery.service.js');
  const transfersService = await import('../src/modules/cash/cash-transfers.service.js');
  const officers = await import('../src/modules/cash/cash-officers.repository.js');
  const cashiers = await import('../src/modules/cash/cash-cashiers.repository.js');
  const accountingService = await import('../src/modules/accounting/accounting.service.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { postPaymentVoid } = await import('../src/modules/payments/payment-void.service.js');
  const { postLoanDisbursement } = await import('../src/modules/loans/loans.service.js');

  let f: CashFixture;   // módulo de Caja activo, dos sucursales
  let h: CashFixture;   // módulo apagado: cierre de período
  let north: string;

  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 122);
    f = await seedCashTenant(setup, { label: 'Cierre', cashFunctions: true });
    h = await seedCashTenant(setup, { label: 'Periodo', cashFunctions: true });
    for (const fixture of [f, h]) {
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [fixture.tenantId]);
      await setup.query(
        `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
         SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days' FROM plans WHERE code = 'ESSENTIAL'`,
        [fixture.tenantId]
      );
    }
    await setup.query('UPDATE organizations SET cash_module_enabled = false WHERE id = $1', [h.tenantId]);
    await setup.query(
      `UPDATE organizations SET require_identity_document_for_disbursement = false,
          require_signed_contract_for_disbursement = false, require_signed_contract_copy_for_disbursement = false
        WHERE id = ANY($1::uuid[])`,
      [[f.tenantId, h.tenantId]]
    );
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    north = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, status, is_main, timezone, created_by, currency)
       VALUES ($1, 'NORTE', 'Norte', 'ACTIVE', false, 'America/Santo_Domingo', $2, $3) RETURNING id`,
      [f.tenantId, f.ownerId, f.currency]
    )).rows[0].id;
    f.branchContext = {
      ...f.branchContext,
      allowedBranchIds: [f.branchId, north],
      branches: [...f.branchContext.branches, { id: north, code: 'NORTE', name: 'Norte', isMain: false, isPrimary: false }]
    };
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      for (const fixture of [f, h]) await purgeTenant(cleanup, fixture.tenantId);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])',
        [[f, h].flatMap((fixture) => [fixture.ownerId, fixture.officerId, fixture.cashierId])]);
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
      permissions: ['cash.view', 'cash.sessions.fund', 'cash.custody.open', 'cash.vault.manage',
        'cash.transfers.approve', 'cash.transfers.receive', 'cash.transfers.view-all'],
      body, params
    });
  const cashier = (fixture: CashFixture, body: unknown, params: Record<string, string> = {}) =>
    fakeRequest(fixture, fixture.cashierId, {
      permissions: ['cash.view', 'cash.sessions.operate', 'cash.movements.create'], body, params
    });
  const handlerRequest = (
    fixture: CashFixture, userId: string, body: Record<string, unknown>,
    params: Record<string, string> = {}, idempotencyKey?: string, branchId?: string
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
    branchContext: { ...fixture.branchContext, mode: 'BRANCH', branchId: branchId ?? fixture.branchId }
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
  // La fecha operativa es la de la empresa (América/Santo_Domingo), no la
  // UTC del proceso: entre las 20:00 y la medianoche difieren.
  const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santo_Domingo' });
  const monthStart = () => `${today().slice(0, 7)}-01`;
  const accountId = async (fixture: CashFixture, code: string) =>
    (await q(fixture, `SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2`, [fixture.tenantId, code])).rows[0].id as string;
  async function journalLines(fixture: CashFixture, sourceType: string, sourceId: string, reversal = false) {
    const rows = (await q(fixture,
      `SELECT line.direction, account.code, line.amount::text AS amount, branch.code AS branch
         FROM accounting_journal_entries entry
         JOIN accounting_journal_lines line ON line.entry_id = entry.id AND line.tenant_id = entry.tenant_id
         JOIN accounting_chart_of_accounts account ON account.id = line.account_id
         JOIN branches branch ON branch.id = line.branch_id
        WHERE entry.tenant_id = $1 AND entry.source_type = $2 AND entry.source_id = $3
          AND entry.entry_kind = 'POSTING' AND (entry.reversal_of_entry_id IS NOT NULL) = $4
        ORDER BY line.direction DESC, account.code, branch.code`,
      [fixture.tenantId, sourceType, sourceId, reversal])).rows;
    return rows.map((row: any) => `${row.direction} ${row.code}@${row.branch} ${row.amount}`);
  }
  async function seedReadyLoan(fixture: CashFixture, principal: number, branchId: string) {
    const clientId = randomUUID();
    await q(fixture,
      `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at,
         approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1, $2, 'Rosa', 'Núñez', '8095550103', $3, $3, CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE', $4, '{}', $5, $5)`,
      [clientId, fixture.tenantId, fixture.ownerId, fixture.policyVersionId, branchId]);
    const loanId = randomUUID();
    await q(fixture,
      `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
         installment_count, frequency, planned_first_payment_date, total_interest, total_payable, status, created_by,
         approved_at, approved_by, charges, policy_version_id, policy_snapshot, product_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1, $2, $3, $4, 'DOP', $5, 12, 4, 'MONTHLY',
         ((CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date + interval '1 month')::date,
         0, $5, 'READY_FOR_DISBURSEMENT', $6, CURRENT_TIMESTAMP, $6, '[]', $7, '{}', '{}', $8, $8)`,
      [loanId, fixture.tenantId, clientId, `PG-CIE-${randomUUID().slice(0, 6)}`, principal, fixture.ownerId, fixture.policyVersionId, branchId]);
    return loanId;
  }
  async function disburse(fixture: CashFixture, loanId: string, branchId: string, extra: Record<string, unknown> = {}) {
    // El efectivo lo entrega quien responde por la caja (D-6).
    const result = await invoke(postLoanDisbursement, handlerRequest(fixture, extra.method === 'CASH' ? fixture.cashierId : fixture.ownerId, {
      expectedLoanId: loanId, reason: 'Desembolso de prueba', method: 'TRANSFER', ...extra
    }, { id: loanId }, randomUUID(), branchId));
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.id as string;
  }
  const paymentBody = (loanId: string, amount: number, method: string, extra: Record<string, unknown> = {}) => ({
    loanId, amount, paymentDate: `${today()}T14:00:00.000Z`, method, paymentType: 'INSTALLMENT',
    collectorIsRecorder: true, idempotencyKey: randomUUID(), ...extra
  });
  const paymentId = (result: { body: any }) => (result.body.id ?? result.body.payment?.id) as string;
  const withNorth = <T,>(work: () => Promise<T>) => runWithBranchContext(
    { ...f.branchContext, mode: 'BRANCH', branchId: north } as any, work
  );
  const cashReconciliation = (fixture: CashFixture) =>
    withBranch(fixture, () => accountingService.cashReconciliation(owner(fixture, {}, {}, {}))) as Promise<any>;
  const loanReconciliation = (fixture: CashFixture) =>
    withBranch(fixture, () => accountingService.loanReconciliation(owner(fixture, {}, {}, {}))) as Promise<any>;
  const preflight = (fixture: CashFixture, periodId: string) =>
    withBranch(fixture, () => accountingService.periodPreflight(owner(fixture, {}, { periodId }))) as Promise<any>;
  const currentPeriod = async (fixture: CashFixture) =>
    (await q(fixture, `SELECT id, status FROM accounting_periods WHERE tenant_id=$1 AND period_start=$2::date`, [fixture.tenantId, monthStart()])).rows[0];

  let sessionId: string;
  let loanNorth: string;

  // =========================================================================
  await t.test('1. dos sucursales: traspaso entre bóvedas, cobro cruzado y conciliaciones por sucursal', async () => {
    for (const branchId of [f.branchId, north]) {
      await withBranch(f, () => vaultDayService.openVaultDay(owner(f, {
        branchId, currency: f.currency, lines: [], notes: 'Apertura', idempotencyKey: randomUUID()
      })));
    }
    await withBranch(f, () => vaultService.fundVault(owner(f, {
      branchId: f.branchId, currency: f.currency, amount: 1_000_000,
      lines: [note(f, '2000.00', 500)], reason: 'Fondeo inicial', idempotencyKey: randomUUID()
    })));
    // Traspaso de bóveda a bóveda: principal → Norte, 100,000.
    const transfer = await withBranch(f, () => transfersService.requestTransfer(owner(f, {
      transferType: 'VAULT_TO_VAULT', sourceBranchId: f.branchId, destinationBranchId: north,
      amount: 100_000, reason: 'Fondeo de la sucursal Norte', evidenceUrls: [], idempotencyKey: randomUUID()
    })));
    await withBranch(f, () => transfersService.approveTransfer(officer(f, { decision: 'APPROVE', reason: 'Aprobado' }, { transferId: transfer.id })));
    await withBranch(f, () => transfersService.dispatchTransfer(owner(f, { lines: [note(f, '2000.00', 50)] }, { transferId: transfer.id })));
    await withNorth(() => transfersService.receiveTransfer(owner(f, { lines: [note(f, '2000.00', 50)] }, { transferId: transfer.id })));
    /*
     * 128: el traspaso tiene dos tramos. Al despacharse, el efectivo sale de
     * la bóveda de origen hacia el tránsito de esa misma sucursal; al
     * recibirse, sale del tránsito y entra en la bóveda de destino. El neto
     * es el de siempre —la caja de origen baja y la de destino sube— y el
     * tránsito queda en cero.
     */
    assert.deepEqual(
      await journalLines(f, 'cash_transfer', transfer.id),
      [
        'DEBIT 1100@NORTE 100000.00',
        'DEBIT 1110@' + f.branchContext.branches[0].code + ' 100000.00',
        'CREDIT 1100@' + f.branchContext.branches[0].code + ' 100000.00',
        'CREDIT 1110@' + f.branchContext.branches[0].code + ' 100000.00'
      ],
      'La caja de origen baja y la de destino sube, pasando por el tránsito: cada línea con su sucursal.'
    );

    // Custodia y gaveta en la principal.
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

    // Préstamo de Norte desembolsado por banco; cobrado desde la principal.
    loanNorth = await seedReadyLoan(f, 50_000, north);
    const disbursementId = await disburse(f, loanNorth, north);
    assert.deepEqual(await journalLines(f, 'loan_disbursement', disbursementId), ['DEBIT 1200@NORTE 50000.00', 'CREDIT 1120@NORTE 50000.00']);
    const cross = await invoke(postPayments, handlerRequest(f, f.ownerId, paymentBody(loanNorth, 5_000, 'TRANSFER', { reference: 'TRX-CRUZ' })));
    assert.equal(cross.status, 201, JSON.stringify(cross.body));
    const main = f.branchContext.branches[0].code;
    assert.deepEqual(
      await journalLines(f, 'payment', paymentId(cross)),
      [`DEBIT 1120@${main} 5000.00`, 'CREDIT 1200@NORTE 4500.00', 'CREDIT 4100@NORTE 500.00'],
      'El medio de cobro está donde se cobró; la cartera y el ingreso, donde vive el préstamo.'
    );
    // Desembolso en efectivo en la principal, desde la gaveta.
    const loanMain = await seedReadyLoan(f, 50_000, f.branchId);
    await disburse(f, loanMain, f.branchId, { method: 'CASH', cashSessionId: sessionId, denominationLines: [note(f, '2000.00', 25)] });
    // Cobro en efectivo en la gaveta.
    const cash = await invoke(postPayments, handlerRequest(f, f.cashierId, paymentBody(loanMain, 1_000, 'CASH', {
      cashSessionId: sessionId, receivedDenominationLines: [note(f, '1000.00', 1)]
    })));
    assert.equal(cash.status, 201, JSON.stringify(cash.body));

    // Conciliación de caja: bóveda, gaveta y oficial por sucursal, por roles.
    const cashRecon = await cashReconciliation(f);
    assert.equal(cashRecon.cashModuleEnabled, true);
    const byKey = new Map(cashRecon.custodies.map((row: any) => [`${row.branchName}:${row.custody}`, row]));
    assert.deepEqual(
      ['Norte:VAULT', 'Norte:CASHIER', 'Norte:OFFICER'].map((key) => [key, byKey.get(key)?.subledgerBalance, byKey.get(key)?.ledgerBalance, byKey.get(key)?.status]),
      [['Norte:VAULT', '100000.00', '100000.00', 'OK'], ['Norte:CASHIER', '0.00', '0.00', 'OK'], ['Norte:OFFICER', '0.00', '0.00', 'OK']]
    );
    const mainName = f.branchContext.branches[0].name;
    assert.deepEqual(
      ['VAULT', 'CASHIER', 'OFFICER'].map((custody) => [custody, byKey.get(`${mainName}:${custody}`)?.subledgerBalance, byKey.get(`${mainName}:${custody}`)?.ledgerBalance, byKey.get(`${mainName}:${custody}`)?.status]),
      [['VAULT', '500000.00', '500000.00', 'OK'], ['CASHIER', '151000.00', '151000.00', 'OK'], ['OFFICER', '200000.00', '200000.00', 'OK']],
      'Bóveda 1,000,000 − 100,000 traspaso − 400,000 custodia; gaveta 200,000 − 50,000 + 1,000; oficial 400,000 − 200,000.'
    );
    assert.deepEqual(cashRecon.exceptions, []);
    assert.equal(cashRecon.custodies.every((row: any) => row.accountCode && row.accountId), true, 'Las cuentas salen de los roles técnicos.');
    // Cartera por sucursal y en total.
    const loans = await loanReconciliation(f);
    const branches = Object.fromEntries(loans.branches.map((row: any) => [row.branchName, [row.subledgerBalance, row.ledgerBalance, row.matches]]));
    assert.deepEqual(branches['Norte'], ['45500.00', '45500.00', true]);
    assert.deepEqual(branches[mainName], ['49500.00', '49500.00', true], '50,000 − 500 de capital del cobro en efectivo.');
    assert.deepEqual(loans.exceptions, []);
    // Balance de comprobación: Σ débitos = Σ créditos; saldos abren en cero.
    const trial = await withBranch(f, () => accountingService.trialBalance(owner(f, {}, {}, { from: monthStart(), to: today() }))) as any;
    assert.equal(trial.totals.length, 1);
    assert.equal(trial.totals[0].balanced, true, JSON.stringify(trial.totals));
    assert.equal(trial.totals[0].periodDebits, trial.totals[0].periodCredits);
    const receivable = trial.accounts.find((row: any) => row.accountCode === '1200');
    assert.deepEqual(
      { opening: receivable.openingBalance, debits: receivable.periodDebits, credits: receivable.periodCredits, closing: receivable.closingBalance },
      { opening: '0.00', debits: '100000.00', credits: '5000.00', closing: '95000.00' }
    );
    // Por sucursal: el balance de Norte solo lleva las líneas de Norte.
    // Una sucursal sola no cuadra por construcción: el efectivo que recibió
    // de la principal y el cobro que la principal recibió por ella son
    // posiciones entre sucursales, sin cuenta puente inventada. El total sí.
    const trialNorth = await withBranch(f, () => accountingService.trialBalance(owner(f, {}, {}, { from: monthStart(), to: today(), branchId: north }))) as any;
    assert.equal(trialNorth.totals[0].balanced, false);
    assert.equal(trialNorth.totals[0].interbranchPosition, '95000.00', 'Norte recibió 100,000 en efectivo y la principal cobró 5,000 por ella.');
    assert.equal(trialNorth.accounts.find((row: any) => row.accountCode === '1200').closingBalance, '45500.00');
    // Mayor de la cartera con saldo corrido y trazabilidad al hecho.
    const receivableId = await accountId(f, '1200');
    const ledger = await withBranch(f, () => accountingService.generalLedger(owner(f, {}, {}, {
      accountId: receivableId, from: monthStart(), to: today()
    }))) as any;
    assert.equal(ledger.openingBalance, '0.00');
    assert.equal(ledger.lines.at(-1).runningBalance, '95000.00');
    assert.deepEqual(
      ledger.lines.map((line: any) => [line.sourceType, line.debit, line.credit, line.runningBalance]),
      [
        ['loan_disbursement', '50000.00', '0.00', '50000.00'], ['payment', '0.00', '4500.00', '45500.00'],
        ['loan_disbursement', '50000.00', '0.00', '95500.00'], ['payment', '0.00', '500.00', '95000.00']
      ]
    );
    assert.ok(ledger.lines.every((line: any) => line.entryId && line.eventId && line.eventStatus === 'POSTED' && line.sourceId));
    // Para caja, el mayor apunta al movimiento físico.
    const cashierAccountId = await accountId(f, '1105');
    const cashLedger = await withBranch(f, () => accountingService.generalLedger(owner(f, {}, {}, {
      accountId: cashierAccountId, from: monthStart(), to: today()
    }))) as any;
    const cashOut = cashLedger.lines.find((line: any) => line.sourceType === 'loan_disbursement');
    assert.ok(cashOut.physicalReference, 'El desembolso en efectivo enlaza su movimiento de caja.');
    assert.equal((await q(f, `SELECT count(*)::int AS n FROM cash_movements WHERE id=$1`, [cashOut.physicalReference])).rows[0].n, 1);

    // El cierre de esta empresa: los días de bóveda siguen abiertos (bloquea)
    // y un billete que aparece en el libro del oficial sin hecho contable
    // descuadra la caja (bloquea); al salir el billete, solo queda el día.
    const periodF = await currentPeriod(f);
    let check = await preflight(f, periodF.id);
    assert.deepEqual(check.blockers.map((b: any) => b.code), ['OPEN_VAULT_DAYS']);
    const custodyId = (await q(f, `SELECT id FROM cash_officer_custodies WHERE tenant_id=$1 AND officer_user_id=$2`, [f.tenantId, f.officerId])).rows[0].id;
    const denomination = f.denominations.get('2000.00');
    const phantomIn = randomUUID();
    const phantomOut = randomUUID();
    await q(f, `INSERT INTO cash_officer_denomination_movements (tenant_id, branch_id, custody_id, officer_user_id, denomination_id, currency, direction, quantity, source_type, source_id, operational_date, created_by)
                VALUES ($1,$2,$3,$4,$5,'DOP','IN',1,'CASH_TRANSFER',$7,CURRENT_DATE,$6)`, [f.tenantId, f.branchId, custodyId, f.officerId, denomination, f.ownerId, phantomIn]);
    check = await preflight(f, periodF.id);
    assert.deepEqual(check.blockers.map((b: any) => b.code).sort(), ['CASH_RECONCILIATION_MISMATCH', 'OPEN_VAULT_DAYS']);
    assert.match(check.blockers.find((b: any) => b.code === 'CASH_RECONCILIATION_MISMATCH').sample[0], /OFFICER: 202000\.00 \/ 200000\.00/);
    await rejects(
      withBranch(f, () => accountingService.closePeriod(owner(f, { reason: 'Cierre con caja descuadrada' }, { periodId: periodF.id }))),
      'ACCOUNTING_PERIOD_CLOSE_BLOCKED'
    );
    await q(f, `INSERT INTO cash_officer_denomination_movements (tenant_id, branch_id, custody_id, officer_user_id, denomination_id, currency, direction, quantity, source_type, source_id, operational_date, created_by)
                VALUES ($1,$2,$3,$4,$5,'DOP','OUT',1,'CASH_TRANSFER',$7,CURRENT_DATE,$6)`, [f.tenantId, f.branchId, custodyId, f.officerId, denomination, f.ownerId, phantomOut]);
    check = await preflight(f, periodF.id);
    assert.deepEqual(check.blockers.map((b: any) => b.code), ['OPEN_VAULT_DAYS']);
  });

  // =========================================================================
  let periodH: { id: string; status: string };
  let paymentH: string;
  let loanH: string;
  await t.test('2. el cierre de período lo decide el backend: bloqueadores, cierre válido, reapertura con motivo', async () => {
    loanH = await seedReadyLoan(h, 50_000, h.branchId);
    await disburse(h, loanH, h.branchId);
    const paid = await invoke(postPayments, handlerRequest(h, h.ownerId, paymentBody(loanH, 5_000, 'TRANSFER', { reference: 'TRX-H-1' })));
    assert.equal(paid.status, 201, JSON.stringify(paid.body));
    paymentH = paymentId(paid);
    periodH = await currentPeriod(h);
    assert.equal(periodH.status, 'OPEN');

    // (a) UNMAPPED: un cobro con tarjeta sin rol de tarjeta.
    const card = await invoke(postPayments, handlerRequest(h, h.ownerId, paymentBody(loanH, 1_000, 'CARD', { reference: 'AUTH-H' })));
    assert.equal(card.status, 201);
    let check = await preflight(h, periodH.id);
    assert.equal(check.canClose, false);
    assert.deepEqual(check.blockers.map((b: any) => b.code).sort(), ['LOAN_RECONCILIATION_MISMATCH', 'UNMAPPED_EVENTS']);
    await rejects(
      withBranch(h, () => accountingService.closePeriod(owner(h, { reason: 'Cierre con pendientes' }, { periodId: periodH.id }))),
      'ACCOUNTING_PERIOD_CLOSE_BLOCKED'
    );
    assert.equal((await currentPeriod(h)).status, 'OPEN', 'Un cierre bloqueado deja el período como estaba.');
    assert.equal((await q(h, `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND action='ACCOUNTING_PERIOD_CLOSE_BLOCKED'`, [h.tenantId])).rows[0].n, 1);
    // Se anula el cobro con tarjeta: el hecho pasa a CANCELED, la cartera vuelve a cuadrar.
    assert.equal((await invoke(postPaymentVoid, handlerRequest(h, h.ownerId, { reason: 'Tarjeta rechazada' }, { id: paymentId(card) }))).status, 200);
    check = await preflight(h, periodH.id);
    assert.equal(check.canClose, true, JSON.stringify(check.blockers));

    // (b) Un hecho de negocio sin evento (workout aplicado a mano).
    const orphan = randomUUID();
    await q(h,
      `INSERT INTO loan_workouts (id, tenant_id, source_loan_id, resulting_loan_id, workout_type, status, reason,
         previous_snapshot, proposed_snapshot, proposed_schedule, requested_by, idempotency_key, applied_by, applied_at)
       VALUES ($1, $2, $3, $3, 'RESTRUCTURING', 'APPLIED', 'Huérfano', '{}', '{}', '[]', $4, $5, $4, CURRENT_TIMESTAMP)`,
      [orphan, h.tenantId, loanH, h.ownerId, randomUUID()]);
    check = await preflight(h, periodH.id);
    assert.deepEqual(check.blockers.map((b: any) => b.code), ['MISSING_ACCOUNTING_EVENTS']);
    await q(h, `DELETE FROM loan_workouts WHERE id=$1`, [orphan]);

    // (c) Cartera descuadrada: un préstamo activo que nadie desembolsó por el sistema.
    const ghostClient = randomUUID();
    await q(h, `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at, approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
                VALUES ($1,$2,'Fantasma','Cartera','8095550199',$3,$3,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$4,'{}',$5,$5)`, [ghostClient, h.tenantId, h.ownerId, h.policyVersionId, h.branchId]);
    const ghost = randomUUID();
    await q(h, `INSERT INTO loans (id, tenant_id, client_id, loan_number, principal, annual_interest_rate, installment_count, frequency, disbursement_date, first_payment_date, planned_first_payment_date, total_interest, total_payable, status, created_by, currency, policy_version_id, policy_snapshot, product_snapshot, origin_branch_id, servicing_branch_id)
                VALUES ($1,$2,$3,'PG-GHOST',200,12,2,'MONTHLY',CURRENT_DATE,CURRENT_DATE+30,CURRENT_DATE+30,0,200,'ACTIVE',$4,'DOP',$5,'{}','{}',$6,$6)`, [ghost, h.tenantId, ghostClient, h.ownerId, h.policyVersionId, h.branchId]);
    check = await preflight(h, periodH.id);
    assert.deepEqual(check.blockers.map((b: any) => b.code), ['LOAN_RECONCILIATION_MISMATCH']);
    assert.match(check.blockers[0].sample[0], /subledger 45700\.00 \/ mayor 45500\.00/);
    await q(h, `DELETE FROM loans WHERE id=$1`, [ghost]);
    await q(h, `DELETE FROM clients WHERE id=$1`, [ghostClient]);

    // (d) Cierre válido: OPEN → CLOSING → CLOSED, con rastro.
    check = await preflight(h, periodH.id);
    assert.equal(check.canClose, true, JSON.stringify(check.blockers));
    assert.ok(check.warnings.some((w: any) => w.code === 'CASH_MODULE_DISABLED'));
    const closed = await withBranch(h, () => accountingService.closePeriod(owner(h, { reason: 'Cierre mensual' }, { periodId: periodH.id }))) as any;
    assert.equal(closed.status, 'CLOSED');
    const transitions = await withBranch(h, () => accountingService.periodTransitions(owner(h, {}, { periodId: periodH.id }))) as any[];
    assert.deepEqual(transitions.map((row) => `${row.previousStatus}→${row.nextStatus}`), ['CLOSING→CLOSED', 'OPEN→CLOSING']);
    assert.ok(transitions.every((row) => row.actorId === h.ownerId && row.reason === 'Cierre mensual' && row.createdAt));
    assert.equal((await q(h, `SELECT closed_reason FROM accounting_periods WHERE id=$1`, [periodH.id])).rows[0].closed_reason, 'Cierre mensual');

    // (e) Ningún asiento entra en el período cerrado: por servicio ni por SQL.
    const blockedPayment = await invoke(postPayments, handlerRequest(h, h.ownerId, paymentBody(loanH, 500, 'TRANSFER', { reference: 'TRX-H-CERRADO' })))
      .catch((error: any) => ({ status: 0, body: error }));
    assert.ok(blockedPayment.status !== 201, 'Un cobro nuevo no puede asentarse en un período cerrado.');
    assert.equal((blockedPayment.body as any)?.message ?? (blockedPayment.body as any)?.code, 'ACCOUNTING_PERIOD_CLOSED');
    assert.equal((await q(h, `SELECT count(*)::int AS n FROM payments WHERE tenant_id=$1 AND reference='TRX-H-CERRADO'`, [h.tenantId])).rows[0].n, 0, 'La transacción entera se deshizo.');
    await rejectsSql(
      q(h, `INSERT INTO accounting_journal_entries (tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by)
            VALUES ($1,$2,'CHECKPOINT','CASHIER_CLOSURE','cash_session_closure',$3,'DOP',CURRENT_DATE,$4,0,'SQL en cerrado',$5,$6)`,
        [h.tenantId, h.branchId, randomUUID(), periodH.id, randomUUID(), h.ownerId]),
      'ACCOUNTING_PERIOD_CLOSED'
    );
    // El reverso de un cobro del período cerrado tampoco entra: no se reabre en silencio.
    const blockedVoid = await invoke(postPaymentVoid, handlerRequest(h, h.ownerId, { reason: 'Anular tras el cierre' }, { id: paymentH }))
      .catch((error: any) => ({ status: 0, body: error }));
    assert.ok(blockedVoid.status !== 200);
    assert.equal((await q(h, `SELECT status FROM payments WHERE id=$1`, [paymentH])).rows[0].status, 'CONFIRMED');

    // (f) SQL directo CLOSED → OPEN: rechazado; REOPENED sin motivo: rechazado.
    await rejectsSql(q(h, `UPDATE accounting_periods SET status='OPEN', closed_by=NULL, closed_at=NULL, closed_reason=NULL WHERE id=$1`, [periodH.id]), 'ACCOUNTING_PERIOD_WORKFLOW_REQUIRED');
    // 124: la transición técnica no es una API del runtime: solo la invocan el
    // cierre y la reapertura formales (pila de llamadas), y el testigo manual
    // de la 122 ya no existe.
    await rejectsSql(q(h, `SELECT accounting_period_transition_124($1,$2,'OPEN',$3,'Volver a abrir a mano')`, [h.tenantId, periodH.id, h.ownerId]), 'ACCOUNTING_PERIOD_WORKFLOW_REQUIRED');
    await rejectsSql(withTenant(h.tenantId, async (client) => {
      await client.query(`SELECT set_config('app.accounting_period_workflow','accounting_period_transition_122',true)`);
      await client.query(`UPDATE accounting_periods SET status='REOPENED', reopened_at=now(), reopened_by=$2, reopened_reason='token manual', reopen_count=1, closed_by=NULL, closed_at=NULL, closed_reason=NULL WHERE id=$1`, [periodH.id, h.ownerId]);
    }), 'ACCOUNTING_PERIOD_WORKFLOW_REQUIRED');
    await rejectsSql(q(h, `SELECT accounting_period_reopen_124($1,$2,$3,'')`, [h.tenantId, periodH.id, h.ownerId]), 'ACCOUNTING_PERIOD_REOPEN_REASON_REQUIRED');
    await rejectsSql(q(h, `SELECT accounting_period_close_124($1,$2,$3,'Cerrar lo cerrado')`, [h.tenantId, periodH.id, h.ownerId]), 'ACCOUNTING_PERIOD_ALREADY_CLOSED');
    await rejectsSql(q(h, `INSERT INTO accounting_period_transitions (tenant_id, period_id, previous_status, next_status, actor_id, reason) VALUES ($1,$2,'CLOSED','REOPENED',$3,'falsa')`, [h.tenantId, periodH.id, h.ownerId]), 'ACCOUNTING_PERIOD_WORKFLOW_REQUIRED');
    await rejectsSql(q(h, `DELETE FROM accounting_periods WHERE id=$1`, [periodH.id]), 'ACCOUNTING_PERIOD_CANNOT_BE_DELETED');
    await rejectsSql(q(h, `UPDATE accounting_period_transitions SET reason='editado' WHERE period_id=$1`, [periodH.id]), 'ACCOUNTING_PERIOD_TRANSITION_IMMUTABLE');
    // Reabrir sin motivo por la API: validación.
    await assert.rejects(
      withBranch(h, () => accountingService.reopenPeriod(owner(h, {}, { periodId: periodH.id }))),
      (error: any) => error?.name === 'ZodError'
    );

    // (g) Reabrir con motivo → REOPENED; el reverso ahora sí entra, con su enlace al original.
    const reopened = await withBranch(h, () => accountingService.reopenPeriod(owner(h, { reason: 'Corregir un cobro registrado dos veces' }, { periodId: periodH.id }))) as any;
    assert.equal(reopened.status, 'REOPENED');
    const period = (await q(h, `SELECT status, reopen_count, reopened_reason, closed_at FROM accounting_periods WHERE id=$1`, [periodH.id])).rows[0];
    assert.deepEqual(period, { status: 'REOPENED', reopen_count: 1, reopened_reason: 'Corregir un cobro registrado dos veces', closed_at: null });
    const voided = await invoke(postPaymentVoid, handlerRequest(h, h.ownerId, { reason: 'Cobro registrado dos veces' }, { id: paymentH }));
    assert.equal(voided.status, 200, JSON.stringify(voided.body));
    const pair = (await q(h,
      `SELECT original.operational_date::text AS original_date, original.status AS original_status,
              reverso.operational_date::text AS reversal_date, reverso.reversal_of_entry_id = original.id AS linked,
              reverso.period_id = original.period_id AS same_period
         FROM accounting_journal_entries original
         JOIN accounting_journal_entries reverso ON reverso.id = original.reversed_by_entry_id
        WHERE original.tenant_id=$1 AND original.source_type='payment' AND original.source_id=$2 AND original.reversal_of_entry_id IS NULL`,
      [h.tenantId, paymentH])).rows[0];
    assert.deepEqual(pair, { original_date: today(), original_status: 'REVERSED', reversal_date: today(), linked: true, same_period: true });

    // (h) El reporte distingue bruto, reversos y neto: cobro 5,000 + reverso 5,000 no es actividad de 10,000.
    const report = await withBranch(h, () => accountingService.report(owner(h, {}, {}, { from: monthStart(), to: today(), groupBy: 'OPERATION_TYPE' }))) as any;
    const payments = report.rows.find((row: any) => row.label === 'LOAN_PAYMENT_BANK');
    assert.deepEqual(
      { entries: payments.entries, effective: payments.effectiveEntries, reversalEntries: payments.reversalEntries, gross: payments.grossPostings, reversals: payments.reversals, reversed: payments.reversedAmount, net: payments.netEffect },
      { entries: 2, effective: 0, reversalEntries: 1, gross: '10000.00', reversals: '5000.00', reversed: '5000.00', net: '0.00' }
    );
    // Y vuelve a cerrarse: REOPENED → CLOSING → CLOSED.
    const closedAgain = await withBranch(h, () => accountingService.closePeriod(owner(h, { reason: 'Cierre tras la corrección' }, { periodId: periodH.id }))) as any;
    assert.equal(closedAgain.status, 'CLOSED');
    const history = await withBranch(h, () => accountingService.periodTransitions(owner(h, {}, { periodId: periodH.id }))) as any[];
    assert.deepEqual(history.map((row) => `${row.previousStatus}→${row.nextStatus}`), ['CLOSING→CLOSED', 'REOPENED→CLOSING', 'CLOSED→REOPENED', 'CLOSING→CLOSED', 'OPEN→CLOSING']);
    // Balance de comprobación del período cerrado: cuadra y el cobro anulado neta cero.
    const trial = await withBranch(h, () => accountingService.trialBalance(owner(h, {}, {}, { from: monthStart(), to: today() }))) as any;
    assert.equal(trial.totals[0].balanced, true);
    assert.equal(trial.accounts.find((row: any) => row.accountCode === '4100').closingBalance, '0.00');
  });

  // =========================================================================
  await t.test('3. roles con nombre de cuenta, rol bloqueado y aislamiento', async () => {
    const roles = await withBranch(f, () => accountingService.listAccountRoles(owner(f, {}, {}, {}))) as any[];
    const vaultRole = roles.find((row) => row.roleCode === 'VAULT_CASH_CONTROL');
    assert.ok(vaultRole, 'El rol técnico de bóveda se sembró en la 122.');
    assert.deepEqual({ code: vaultRole.accountCode, name: typeof vaultRole.accountName, currency: vaultRole.currency }, { code: '1100', name: 'string', currency: 'DOP' });
    assert.ok(roles.every((row) => row.accountCode && row.accountName), 'Cada rol viaja con código y nombre de cuenta, no solo con su UUID.');
    assert.equal(roles.some((row) => row.roleCode === 'EMPLOYEE_ADVANCES_RECEIVABLE'), false);
    // RLS: la otra empresa no ve nada de esta.
    const foreign = await withBranch(h, () => accountingService.cashReconciliation(owner(h, {}, {}, {}))) as any;
    assert.equal(foreign.custodies.some((row: any) => row.branchName === 'Norte'), false);
    const foreignAccountId = await accountId(f, '1200');
    const foreignLedger = await withBranch(h, () => accountingService.generalLedger(owner(h, {}, {}, {
      accountId: foreignAccountId, from: monthStart(), to: today()
    }))).catch((error: any) => error);
    assert.equal(foreignLedger?.code, 'ACCOUNTING_ACCOUNT_NOT_FOUND');
    await q(h, `SELECT set_config('app.tenant_id', $1, false)`, [h.tenantId]);
    assert.equal((await q(h, `SELECT count(*)::int AS n FROM accounting_period_transitions WHERE tenant_id=$1`, [f.tenantId])).rows[0].n, 0);
    const role = (await q(h, `SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user`)).rows[0];
    assert.deepEqual(role, { rolbypassrls: false, rolsuper: false });
  });
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, Response } from 'express';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import {
  fakeRequest, seedCashTenant, withBranch, type CashFixture
} from './helpers/cash-fixture.js';

/**
 * Integridad del origen de un hecho contable (127), por handlers y servicios
 * reales contra PostgreSQL con el rol de la aplicación (sin SUPERUSER ni
 * BYPASSRLS). Cierra los dos defectos de la auditoría posterior a la 124:
 *
 *   H5-A  el rol de la aplicación creaba `pg_temp.payments` con una fila
 *         inventada y la comprobación del origen la daba por buena, porque
 *         leía `payments` sin calificar y sin `search_path` propio —y
 *         PostgreSQL recorre `pg_temp` antes que el resto cuando no aparece
 *         en él—. Así podía fabricar un hecho y su asiento sobre un origen
 *         inexistente;
 *   H5-B  nada impedía un segundo hecho contable sobre un cobro ya
 *         contabilizado: bastaba otra `idempotency_key`.
 *
 * Además comprueba que el camino honesto no cambió: un hecho, un asiento,
 * balanza y mayor sin cifras que ningún hecho de negocio explique, y el
 * período cierra.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: el origen de un hecho contable no se fabrica (127)', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const accountingService = await import('../src/modules/accounting/accounting.service.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { postLoanDisbursement } = await import('../src/modules/loans/loans.service.js');

  let f: CashFixture;
  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 127);
    f = await seedCashTenant(setup, { label: 'Integridad' });
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    await setup.query(
      `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
       SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days' FROM plans WHERE code = 'ESSENTIAL'`,
      [f.tenantId]
    );
    await setup.query(
      `UPDATE organizations SET cash_module_enabled = false,
          require_identity_document_for_disbursement = false,
          require_signed_contract_for_disbursement = false,
          require_signed_contract_copy_for_disbursement = false
        WHERE id = $1`,
      [f.tenantId]
    );
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      await purgeTenant(cleanup, f.tenantId);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])',
        [[f.ownerId, f.officerId, f.cashierId]]);
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  // --- Utilidades ----------------------------------------------------------
  const owner = (body: unknown, params: Record<string, string> = {}, query: Record<string, unknown> = {}) => {
    const request = fakeRequest(f, f.ownerId, { role: 'OWNER', body, params }) as any;
    request.query = query;
    return request as Request;
  };
  const handlerRequest = (
    body: Record<string, unknown>, params: Record<string, string> = {}, idempotencyKey?: string
  ): Request => ({
    query: {}, params, body, headers: {},
    get: (name: string) => name.toLowerCase() === 'idempotency-key' ? idempotencyKey : undefined,
    auth: {
      userId: f.ownerId, tenantId: f.tenantId, membershipId: randomUUID(),
      sessionId: randomUUID(), role: 'OWNER', roleId: randomUUID(),
      roleCode: 'OWNER', roleName: 'Propietario', permissions: ['*'],
      authVersion: 1, requiresPasswordChange: false, email: 'owner@example.test',
      sessionDurationMinutes: 240, cnf: { jkt: 'integration-test' }
    },
    branchContext: { ...f.branchContext, mode: 'BRANCH', branchId: f.branchId }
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
  const q = (sql: string, params: unknown[] = []) =>
    withTenant(f.tenantId, (client) => client.query(sql, params));
  const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santo_Domingo' });
  const monthStart = () => `${today().slice(0, 7)}-01`;
  const accountId = async (code: string) =>
    (await q(`SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2`, [f.tenantId, code])).rows[0].id as string;
  const trialBalance = () =>
    withBranch(f, () => accountingService.trialBalance(owner({}, {}, { from: monthStart(), to: today() }))) as Promise<any>;
  const generalLedger = (account: string) =>
    withBranch(f, () => accountingService.generalLedger(owner({}, {}, { accountId: account, from: monthStart(), to: today() }))) as Promise<any>;
  const preflight = (periodId: string) =>
    withBranch(f, () => accountingService.periodPreflight(owner({}, { periodId }))) as Promise<any>;
  const currentPeriod = async () =>
    (await q(`SELECT id, status FROM accounting_periods WHERE tenant_id=$1 AND period_start=$2::date`, [f.tenantId, monthStart()])).rows[0];
  const eventsOf = async (sourceType: string, sourceId: string) =>
    (await q(`SELECT count(*)::int AS n FROM accounting_events WHERE tenant_id=$1 AND source_type=$2 AND source_id=$3`, [f.tenantId, sourceType, sourceId])).rows[0].n as number;
  const entriesOf = async (sourceType: string, sourceId: string) =>
    (await q(`SELECT count(*)::int AS n FROM accounting_journal_entries WHERE tenant_id=$1 AND source_type=$2 AND source_id=$3`, [f.tenantId, sourceType, sourceId])).rows[0].n as number;

  /** Una conexión propia: las tablas temporales viven en su sesión. */
  async function inOwnSession<T>(work: (client: any) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query(`SELECT set_config('app.tenant_id', $1, false),
                                 set_config('app.branch_scope_enabled', 'false', false)`, [f.tenantId]);
      return await work(client);
    } finally {
      await client.query('DISCARD TEMP').catch(() => undefined);
      client.release();
    }
  }
  const fails = async (promise: Promise<unknown>, text: string) => {
    let raised: any;
    try { await promise; } catch (error) { raised = error; }
    assert.ok(raised, `esperaba un rechazo con ${text}`);
    const message = `${raised?.code ?? ''} ${raised?.message ?? ''} ${raised?.constraint ?? ''}`;
    assert.ok(message.includes(text), `esperaba ${text} y llegó: ${message}`);
    return raised;
  };

  let loanId: string;
  let disbursementId: string;
  let paymentId: string;
  let periodId: string;
  let balanceBefore: string;
  let receivable: string;

  // =========================================================================
  await t.test('0. un cobro y un desembolso por el camino normal', async () => {
    const clientId = randomUUID();
    await q(
      `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at,
         approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1, $2, 'Rosa', 'Núñez', '8095550127', $3, $3, CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE', $4, '{}', $5, $5)`,
      [clientId, f.tenantId, f.ownerId, f.policyVersionId, f.branchId]);
    loanId = randomUUID();
    await q(
      `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
         installment_count, frequency, planned_first_payment_date, total_interest, total_payable, status, created_by,
         approved_at, approved_by, charges, policy_version_id, policy_snapshot, product_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1, $2, $3, $4, 'DOP', 10000, 12, 4, 'MONTHLY',
         ((CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date + interval '1 month')::date,
         0, 10000, 'READY_FOR_DISBURSEMENT', $5, CURRENT_TIMESTAMP, $5, '[]', $6, '{}', '{}', $7, $7)`,
      [loanId, f.tenantId, clientId, `PG-127-${randomUUID().slice(0, 6)}`, f.ownerId, f.policyVersionId, f.branchId]);
    const disbursed = await invoke(postLoanDisbursement, handlerRequest(
      { expectedLoanId: loanId, reason: 'Desembolso de prueba', method: 'TRANSFER' }, { id: loanId }, randomUUID()
    ));
    assert.equal(disbursed.status, 201, JSON.stringify(disbursed.body));
    disbursementId = disbursed.body.id;
    const paid = await invoke(postPayments, handlerRequest({
      loanId, amount: 1_000, paymentDate: `${today()}T14:00:00.000Z`, method: 'TRANSFER',
      paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID(), reference: 'REF-127'
    }));
    assert.equal(paid.status, 201, JSON.stringify(paid.body));
    paymentId = paid.body.id ?? paid.body.payment?.id;
    periodId = (await currentPeriod()).id;
    receivable = await accountId('1200');
    balanceBefore = (await trialBalance()).totals[0].periodDebits;
    assert.equal(await eventsOf('payment', paymentId), 1);
    assert.equal(await entriesOf('payment', paymentId), 1);
  });

  // =========================================================================
  await t.test('1. H5-A: una sombra en pg_temp no hace existir un hecho de negocio', async () => {
    const fantasma = randomUUID();
    await inOwnSession(async (client) => {
      await client.query('CREATE TEMP TABLE payments (id uuid, tenant_id uuid)');
      await client.query('INSERT INTO pg_temp.payments VALUES ($1, $2)', [fantasma, f.tenantId]);
      const visto = await client.query(
        `SELECT accounting_source_exists_124($1,'payment',$2) AS existe`, [f.tenantId, fantasma]);
      assert.equal(visto.rows[0].existe, false, 'la sombra en pg_temp no puede hacer existir un cobro');

      await fails(client.query(
        `INSERT INTO accounting_events (tenant_id, branch_id, operation_type, source_type, source_id,
           business_date, currency, amount, description, status, idempotency_key, created_by)
         VALUES ($1,$2,'LOAN_PAYMENT','payment',$3,CURRENT_DATE,'DOP',555,'fabricado','PENDING',$4,$5)`,
        [f.tenantId, f.branchId, fantasma, `SOMBRA:${randomUUID()}`, f.ownerId]
      ), 'ACCOUNTING_SOURCE_NOT_FOUND');

      // La sombra también sobre el período: el asiento tampoco entra.
      await client.query(`CREATE TEMP TABLE accounting_periods (LIKE public.accounting_periods INCLUDING ALL)`);
      await client.query(
        `INSERT INTO pg_temp.accounting_periods (id, tenant_id, period_start, period_end, fiscal_year, status)
         SELECT id, tenant_id, period_start, period_end, fiscal_year, 'OPEN' FROM public.accounting_periods WHERE tenant_id = $1`,
        [f.tenantId]);
      await fails(client.query(
        `INSERT INTO accounting_journal_entries (tenant_id, branch_id, entry_kind, operation_type, source_type,
           source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
         VALUES ($1,$2,'POSTING','LOAN_PAYMENT','payment',$3,'DOP',CURRENT_DATE,$4,555,'fabricado',$5,$6,
           (SELECT id FROM public.accounting_events WHERE tenant_id=$1 AND source_id=$7 LIMIT 1))`,
        [f.tenantId, f.branchId, fantasma, periodId, `SOMBRA-E:${randomUUID()}`, f.ownerId, paymentId]
      ), 'ACCOUNTING_SOURCE_NOT_FOUND');
    });
    assert.equal((await q(
      `SELECT count(*)::int AS n FROM accounting_events WHERE tenant_id=$1 AND source_id=$2`, [f.tenantId, fantasma]
    )).rows[0].n, 0, 'no puede quedar ningún hecho del origen inventado');
  });

  // =========================================================================
  await t.test('2. H5-B: un segundo hecho contable sobre el mismo cobro no entra', async () => {
    const segundo = (operationType: string) => q(
      `INSERT INTO accounting_events (tenant_id, branch_id, operation_type, source_type, source_id,
         business_date, currency, amount, description, status, idempotency_key, created_by)
       VALUES ($1,$2,$3,'payment',$4,CURRENT_DATE,'DOP',999999,'segundo hecho','PENDING',$5,$6)`,
      [f.tenantId, f.branchId, operationType, paymentId, `OTRA-CLAVE:${randomUUID()}`, f.ownerId]);
    // Otro tipo de operación con otra clave: la idempotencia no lo veía.
    await fails(segundo('LOAN_PAYMENT'), 'accounting_event_one_live_per_source_');
    // El mismo tipo de operación con otra clave.
    await fails(segundo('LOAN_PAYMENT_BANK'), 'accounting_event_one_live_per_source_');
    // La reclasificación histórica solo la escribió su migración.
    await fails(segundo('LOAN_PAYMENT_RECLASSIFICATION'), 'ACCOUNTING_EVENT_OPERATION_NOT_ALLOWED');
    // Y tampoco sobre el desembolso.
    await fails(q(
      `INSERT INTO accounting_events (tenant_id, branch_id, operation_type, source_type, source_id,
         business_date, currency, amount, description, status, idempotency_key, created_by)
       VALUES ($1,$2,'LOAN_DISBURSEMENT','loan_disbursement',$3,CURRENT_DATE,'DOP',999999,'segundo hecho','PENDING',$4,$5)`,
      [f.tenantId, f.branchId, disbursementId, `OTRA-CLAVE:${randomUUID()}`, f.ownerId]
    ), 'accounting_event_one_live_per_source_');
  });

  // =========================================================================
  await t.test('3. queda un hecho y un asiento; balanza, mayor y cierre sin contaminar', async () => {
    assert.equal(await eventsOf('payment', paymentId), 1);
    assert.equal(await entriesOf('payment', paymentId), 1);
    assert.equal(await eventsOf('loan_disbursement', disbursementId), 1);
    assert.equal(await entriesOf('loan_disbursement', disbursementId), 1);

    const balance = await trialBalance();
    assert.equal(balance.totals[0].periodDebits, balanceBefore, 'la balanza no cambió');
    assert.equal(balance.totals[0].balanced, true);
    assert.equal(balance.totals[0].periodDebits, balance.totals[0].periodCredits);

    const ledger = await generalLedger(receivable);
    const movimientos = (ledger.rows ?? ledger.entries ?? ledger.lines ?? []) as any[];
    assert.equal(movimientos.length, 2, 'el mayor de la cartera solo tiene el desembolso y el cobro');
    assert.equal(
      (await q(
        `SELECT coalesce(sum(CASE WHEN linea.direction='DEBIT' THEN linea.amount ELSE -linea.amount END), 0)::numeric(18,2)::text AS saldo
           FROM accounting_journal_lines linea
           JOIN accounting_chart_of_accounts cuenta ON cuenta.id = linea.account_id
          WHERE linea.tenant_id = $1 AND cuenta.account_type IN ('INCOME', 'EXPENSE')`,
        [f.tenantId]
      )).rows[0].saldo,
      '-100.00',
      'los resultados son exactamente el interés del cobro, sin cifras inventadas'
    );

    const check = await preflight(periodId);
    assert.deepEqual(check.blockers.map((blocker: any) => blocker.code), []);
    assert.equal(check.canClose, true);
    const closed = await withBranch(f, () => accountingService.closePeriod(
      owner({ reason: 'Cierre tras la prueba de integridad' }, { periodId })
    )) as any;
    assert.equal(closed.status, 'CLOSED');
  });
});

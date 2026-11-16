import assert from 'node:assert/strict';
import { grantPlatformEligibility } from './helpers/platform-eligibility.js';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import type { Request, RequestHandler, Response } from 'express';
import { authorizationDocument, signEnvelope, testSigner, trustFor } from './helpers/regulatory-signing.js';

/**
 * Gestión de excepciones de débitos automáticos (sin migración, sobre 171/172),
 * en PostgreSQL desechable. Los fixtures se copian de la suite 172. Fixture base:
 * Cierre 2H-03 (172) sobre PostgreSQL desechable: alertas operativas de débitos
 * automáticos. El worker real de 171 cobra (o falla) y, al terminar cada pasada,
 * el barrido levanta, despeja o reabre alertas; el monitor independiente usa el
 * mismo barrido (`runAutoDebitAlertScan`). Se comprueba:
 *
 * - clasificación: fondos insuficientes con reintentos pendientes no es incidente;
 *   reintentos agotados, fallo definitivo, fallo técnico reiterado y atraso sí;
 *   mandato revocado, cuota pagada y cobro exitoso no;
 * - duplicados: reejecuciones, dos barridos y dos workers simultáneos, reinicio;
 *   lo atendido no se regenera y solo un atraso autodespejado se reabre;
 * - bandeja: filtros, contadores, alcance de sucursal, cartera y empresa, nombre
 *   del titular según permiso, reconocimiento, atención con nota, conflicto de
 *   interés (sin excepción OWNER), concurrencia por versión, historia y auditoría;
 * - consultar, reconocer o atender no cambia dinero, cuotas, ejecuciones ni mandatos;
 * - guardas de la base frente a SQL directo y avisos internos con alcance.
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const trustDir = mkdtempSync(join(tmpdir(), 'accounts-exceptions-trust-'));
const trustFile = join(trustDir, 'trust.json');
const signer = testSigner('regauth-autodebit-exceptions');
writeFileSync(trustFile, JSON.stringify(trustFor([{ signer }])));
process.env.REGULATORY_TRUST_FILE = trustFile;
const TEST_RNC = '130862346';

/** Zona IANA fija cuya hora local ahora es `targetHour` (±1 h). Etc/GMT invierte el signo. */
function zoneAtLocalHour(targetHour: number) {
  let offset = targetHour - new Date().getUTCHours();
  if (offset > 14) offset -= 24;
  if (offset < -12) offset += 24;
  return offset === 0 ? 'Etc/GMT' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
}
const minutesLater = (minutes: number) => new Date(Date.now() + minutes * 60_000);

test('PostgreSQL: bandeja de excepciones de débitos automáticos', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
  const { fakeRequest, seedCashTenant, withBranch, note } = await import('./helpers/cash-fixture.js');
  const { purgeTenant } = await import('./helpers/purge-tenant.js');
  const { useCashRecognition } = await import('./helpers/accounting-policy.js');
  const { currentTenantPolicy } = await import('../src/core/policies/tenant-policy.service.js');
  const { postLoanDisbursement } = await import('../src/modules/loans/loans.service.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { generateSchedule } = await import('../src/modules/loans/amortization.service.js');
  const { moneyToMinor, minorToMoneyText } = await import('../src/shared/money.js');
  const accounts = await import('../src/modules/accounts/accounts.service.js');
  const deposits = await import('../src/modules/accounts/account-deposit.service.js');
  const autodebit = await import('../src/modules/accounts/account-autodebit.service.js');
  const runner = await import('../src/modules/accounts/account-autodebit-runner.service.js');
  const alerts = await import('../src/modules/accounts/account-autodebit-alerts.service.js');
  const exceptions = await import('../src/modules/accounts/account-autodebit-exceptions.service.js');
  const ledger = await import('../src/modules/accounts/account-ledger.service.js');
  const identity = await import('../src/modules/identity/identity.service.js');
  const cashRepository = await import('../src/modules/cash/cash.repository.js');
  const denominations = await import('../src/modules/cash/cash-denomination.repository.js');
  const notifications = await import('../src/modules/notifications/notifications.repository.js');
  const { verifyEnvelope } = await import('../src/modules/accounts/regulatory-authorization.js');
  const { importVerifiedAuthorization, closeRegulatoryPool } = await import('../src/modules/accounts/regulatory-import.repository.js');
  const { selectSimulation } = await import('../src/modules/subscriptions/dev-subscription.service.js');
  type Fixture = Awaited<ReturnType<typeof seedCashTenant>>;
  type Access = { role?: 'OWNER' | 'CUSTOM'; permissions?: string[] };

  const fixtures: Fixture[] = [];
  const users: string[] = [];
  t.after(async () => {
    const client = await pool.connect();
    try {
      for (const f of fixtures) await purgeTenant(client, f.tenantId);
      await client.query('DELETE FROM users WHERE id=ANY($1::uuid[])',
        [[...fixtures.flatMap(f => [f.ownerId, f.officerId, f.cashierId]), ...users]]);
    } finally { client.release(); await closeRegulatoryPool(); await pool.end(); }
  });

  const sql = (f: Fixture, text: string, values: unknown[] = []) =>
    withBranch(f, () => withTenant(f.tenantId, c => c.query(text, values)));
  const req = (f: Fixture, actor: string, body: unknown = {}, params: Record<string, string> = {}, access: Access = {},
    query: Record<string, unknown> = {}) => {
    const value = fakeRequest(f, actor, { role: access.role ?? 'OWNER', permissions: access.permissions ?? ['*'], body, params }) as Request;
    value.query = query as Request['query'];
    value.headers = {};
    value.get = (() => undefined) as Request['get'];
    if (!value.path) Object.defineProperty(value, 'path', { value: '/', configurable: true });
    return value;
  };
  const call = <T>(f: Fixture, work: () => Promise<T>) => withBranch(f, work);
  async function invoke(handler: RequestHandler, request: Request) {
    let status = 200; let body: any; let error: unknown;
    await handler(request, { status(value: number) { status = value; return this; },
      json(value: unknown) { body = value; return this; } } as Response, value => { error = value; });
    if (error) throw error;
    return { status, body };
  }
  async function rejects(work: Promise<unknown>, code: string | RegExp, status?: number) {
    await assert.rejects(work, (error: { code?: string; status?: number; message?: string }) => {
      const text = `${error.code ?? ''} ${error.message ?? ''}`;
      assert.ok(typeof code === 'string' ? text.includes(code) : code.test(text), `${text} ≠ ${code}`);
      if (status) assert.equal(error.status, status);
      return true;
    });
  }
  const chain = new Map<string, { sequence: number; last: string | null }>();
  async function authorizeTenant(f: Fixture) {
    const installationId = (await pool.query<{ id: string }>('SELECT platform_installation_id_161() AS id')).rows[0]!.id;
    const state = chain.get(f.tenantId) ?? { sequence: 0, last: null };
    const document = authorizationDocument({ tenantId: f.tenantId, installationId, signer, legalId: { type: 'RNC', number: TEST_RNC },
      sequence: state.sequence + 1, previousAuthorizationId: state.last, action: 'GRANTED' });
    await importVerifiedAuthorization({ tenantId: f.tenantId, verified: verifyEnvelope(signEnvelope(document, signer)),
      via: 'ON_PREMISES_IMPORT', importedBy: 'operator:test', url: process.env.DATABASE_URL });
    await grantPlatformEligibility(f.tenantId);
    chain.set(f.tenantId, { sequence: Number(document.sequence), last: String(document.authorizationId) });
  }
  async function member(f: Fixture, label: string) {
    const id = randomUUID();
    users.push(id);
    await pool.query(`INSERT INTO users(id,name,username,email,password_hash) VALUES($1,$2,$3,$4,'x')`,
      [id, label, `${label}-${id.slice(0, 8)}`, `${id}@example.test`]);
    await sql(f, `INSERT INTO memberships(tenant_id,user_id,role,role_id)
      SELECT $1,$2,'ADMIN',id FROM roles WHERE tenant_id=$1 ORDER BY is_owner DESC LIMIT 1`, [f.tenantId, id]);
    return id;
  }
  async function customer(f: Fixture) {
    const id = randomUUID();
    const document = `0${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}2`;
    await sql(f, `INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
        approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,document_type,document_number)
      VALUES ($1,$2,'Ana','Alerta','8095550172',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5,'CEDULA',$6)`,
    [id, f.tenantId, f.ownerId, f.policyVersionId, f.branchId, document]);
    return id;
  }
  const declare = (f: Fixture, actor: string, body: Record<string, unknown> = { statement: 'NO_RELEVANT_RELATIONSHIPS' }) =>
    call(f, () => identity.submitDeclaration(req(f, actor, body)));
  async function liabilityRole(f: Fixture) {
    await sql(f, `WITH parent AS (SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='29'),
        created AS (INSERT INTO accounting_chart_of_accounts(tenant_id,parent_id,code,name,account_type,normal_balance,allows_posting,created_by)
          SELECT $1,parent.id,'2920','Depósitos de clientes a la vista','LIABILITY','CREDIT',true,$2 FROM parent RETURNING id)
      INSERT INTO accounting_account_roles(tenant_id,branch_id,role_code,currency,account_id,change_reason,created_by)
        SELECT $1,NULL,'CUSTOMER_DEPOSITS_LIABILITY','DOP',id,'Pasivo de depósitos de prueba',$2 FROM created`, [f.tenantId, f.ownerId]);
  }
  const today = async (f: Fixture) =>
    (await sql(f, `SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`, [f.tenantId])).rows[0].d as string;
  const FUND: Array<[string, number]> = [['2000.00', 60], ['1000.00', 30], ['500.00', 20], ['100.00', 30]];
  async function openSession(f: Fixture, responsible: string) {
    const date = await today(f);
    return withBranch(f, () => withTenant(f.tenantId, async client => {
      const total = FUND.reduce((sum, [face, quantity]) => sum + Number(face) * quantity, 0);
      const session = await cashRepository.openSession(client, {
        tenantId: f.tenantId, branchId: f.branchId, registerId: f.registerId, actorId: f.ownerId, responsibleUserId: responsible,
        currency: f.currency, operationalDate: date, openingAmount: total, idempotencyKey: randomUUID(),
        sessionCode: `CAJ-${randomUUID().slice(0, 8).toUpperCase()}`
      });
      await denominations.recordDenominationMovements(client, {
        tenantId: f.tenantId, branchId: f.branchId, cashRegisterId: f.registerId, cashSessionId: session.id,
        cashierUserId: responsible, currency: f.currency, direction: 'IN', sourceType: 'FUND_DELIVERY', sourceId: randomUUID(),
        operationalDate: date, actorId: f.ownerId, lines: FUND.map(([face, quantity]) => note(f, face, quantity))
      });
      return session.id as string;
    }));
  }
  async function saveSettings(f: Fixture, settings: Record<string, unknown>) {
    const { canConfigure: _c, configured: _k, updatedAt: _u, ...current } =
      await call(f, () => autodebit.getAutoDebitSettings(req(f, f.ownerId))) as any;
    return call(f, () => autodebit.saveAutoDebitSettings(req(f, f.ownerId, { ...current, ...settings, version: current.version,
      reason: 'Configuración de prueba' }))) as Promise<any>;
  }

  /** Empresa lista con hora local cercana al mediodía y ventana 08:00–17:00. */
  async function world(label: string, settings: Record<string, unknown> = {}) {
    const client = await pool.connect();
    let f: Fixture;
    try {
      f = await seedCashTenant(client, { label: `ALR ${label}` });
      fixtures.push(f);
      await client.query('UPDATE organizations SET timezone=$2 WHERE id=$1', [f.tenantId, zoneAtLocalHour(12)]);
      await useCashRecognition(client, f.tenantId, f.ownerId);
      await currentTenantPolicy(client, f.tenantId);
      await client.query(`UPDATE organizations SET tax_id_type='RNC', tax_id=$2, require_identity_document_for_disbursement=false,
        require_signed_contract_for_disbursement=false, require_signed_contract_copy_for_disbursement=false WHERE id=$1`,
      [f.tenantId, TEST_RNC]);
      await client.query(`INSERT INTO subscriptions (tenant_id,plan_id,status,trial_ends_at)
        SELECT $1,id,'TRIALING',now()+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [f.tenantId]);
    } finally { client.release(); }
    await withTenant(f.tenantId, c => selectSimulation(c, f.tenantId, { plan: 'ENTERPRISE', cycle: 'MONTHLY', status: 'ACTIVE',
      usage: { users: 0, clients: 0, loans: 0, branches: 0, loanProducts: 0 } }));
    await authorizeTenant(f);
    await liabilityRole(f);
    const actors = { approver: await member(f, 'aprobador'), manager: await member(f, 'gestor'), teller: await member(f, 'cajero') };
    for (const actor of [f.ownerId, ...Object.values(actors)]) await declare(f, actor);
    const product = await call(f, () => accounts.createProduct(req(f, f.ownerId, { code: 'AHO-AL', productType: 'SAVINGS_DEMAND',
      version: { name: 'Ahorro alertas', changeReason: 'Producto de prueba', requiresIdentityDocument: false,
        loanPaymentsEnabled: true, loanAutodebitEnabled: true } }))) as any;
    await openSession(f, actors.teller);
    await saveSettings(f, { enabled: true, windowStart: '08:00', windowEnd: '17:00', retryIntervalMinutes: 15, maxAttempts: 3,
      weekendPolicy: 'SAME_DAY', includeOverdue: true, maxCatchUpDays: 3, mandateApprovalRequired: true,
      overdueAlertMinutes: 60, ...settings });
    return { f, ...actors, productId: product.id as string, day: await today(f) };
  }
  type World = Awaited<ReturnType<typeof world>>;

  async function activeAccount(w: World, clientId: string) {
    const requested = (await call(w.f, () => accounts.requestAccount(req(w.f, w.manager,
      { productId: w.productId, clientId, idempotencyKey: randomUUID() }))) as any).body;
    const active = await call(w.f, () => accounts.approveAccount(req(w.f, w.approver,
      { version: requested.version, reason: 'Aprobada' }, { accountId: requested.id }))) as any;
    return { id: active.id as string, clientId };
  }
  async function fund(w: World, account: { id: string; clientId: string }, amount: string) {
    return call(w.f, () => deposits.createDeposit(req(w.f, w.teller, { depositorClientId: account.clientId, amount,
      idempotencyKey: randomUUID(), receivedLines: [note(w.f, '1000.00', Number(amount) / 1000)] }, { accountId: account.id })));
  }
  /** Préstamo desembolsado con la primera cuota venciendo hoy (fecha local de la empresa). */
  async function loan(w: World, clientId: string, assignedTo: string | null = null) {
    const { f } = w;
    const id = randomUUID(), principal = 12000;
    await sql(f, `INSERT INTO loans (id,tenant_id,client_id,loan_number,principal,currency,annual_interest_rate,installment_count,
        frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,approved_by,approved_at,
        policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES ($1,$2,$3,$4,$5,'DOP',0,2,'MONTHLY',$6::date,0,$5,'READY_FOR_DISBURSEMENT',$7,$7,now(),$8,'{}',$9,$9)`,
    [id, f.tenantId, clientId, `ALR-${id.slice(0, 12)}`, principal, w.day, f.ownerId, f.policyVersionId, f.branchId]);
    if (assignedTo) {
      // Solo en la base desechable: la elegibilidad de oficiales (070) no es objeto de esta prueba.
      await withBranch(f, () => withTenant(f.tenantId, async client => {
        await client.query('ALTER TABLE loans DISABLE TRIGGER loans_portfolio_officer_eligibility_070');
        await client.query('UPDATE loans SET assigned_to=$2 WHERE id=$1', [id, assignedTo]);
        await client.query('ALTER TABLE loans ENABLE TRIGGER loans_portfolio_officer_eligibility_070');
      }));
    }
    const schedule = generateSchedule({ principal, annualRate: 0, installments: 2, frequency: 'MONTHLY', firstPaymentDate: w.day });
    const total = schedule.reduce((sum, item) => sum + moneyToMinor(item.totalAmount), 0n);
    await sql(f, 'UPDATE loans SET total_payable=$2 WHERE id=$1', [id, minorToMoneyText(total)]);
    const request = req(f, f.ownerId, { expectedLoanId: id, method: 'TRANSFER', reason: 'Desembolso de prueba 2H-03' }, { id });
    const key = randomUUID();
    request.get = ((name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined) as Request['get'];
    const result = await call(f, () => invoke(postLoanDisbursement, request));
    assert.ok([200, 201].includes(result.status), JSON.stringify(result.body));
    const first = (await sql(f, `SELECT total_amount::text AS total FROM installments WHERE tenant_id=$1 AND loan_id=$2 AND is_active
       ORDER BY installment_number LIMIT 1`, [f.tenantId, id])).rows[0];
    return { id, number: `ALR-${id.slice(0, 12)}`, firstInstallment: first.total as string };
  }
  const mandateBody = (loanId: string, accountId: string, extra: Record<string, unknown> = {}) => ({
    loanId, accountId, idempotencyKey: randomUUID(), ...extra,
    consent: { identityVerified: true, informed: true, method: 'SIGNED_FORM_ARCHIVED', reference: `AUT-${randomUUID().slice(0, 12)}`,
      archiveLocation: 'Archivo físico sucursal principal, carpeta 2026' }
  });
  async function activeMandate(w: World, loanId: string, accountId: string, extra: Record<string, unknown> = {}) {
    const pending = await call(w.f, () => autodebit.createAutoDebitMandate(req(w.f, w.manager,
      { startDate: w.day, ...mandateBody(loanId, accountId, extra) }))) as any;
    return await call(w.f, () => autodebit.transitionAutoDebitMandate(req(w.f, w.approver,
      { version: pending.version, reason: 'Firma verificada' }, { mandateId: pending.id }), 'approve')) as any;
  }
  /** Préstamo con mandato activo sobre una cuenta con `balance`. */
  async function scenario(w: World, balance: string, extra: Record<string, unknown> = {}, assignedTo: string | null = null) {
    const clientId = await customer(w.f), account = await activeAccount(w, clientId), credit = await loan(w, clientId, assignedTo);
    if (balance !== '0.00') await fund(w, account, balance);
    const mandate = await activeMandate(w, credit.id, account.id, extra);
    return { clientId, account, credit, mandate };
  }
  const run = (w: World, asOf: Date = new Date(), batchSize?: number) =>
    runner.runAutoDebits({ tenantId: w.f.tenantId, asOf, ...(batchSize === undefined ? {} : { batchSize }) });
  const scan = (w: World, asOf: Date | null = null) => alerts.runAutoDebitAlertScan(w.f.tenantId, asOf);
  const execution = async (w: World, mandateId: string) => (await sql(w.f, `SELECT id, status, attempts, last_outcome
    FROM customer_account_autodebit_executions WHERE tenant_id=$1 AND mandate_id=$2 ORDER BY obligation_due_date LIMIT 1`,
  [w.f.tenantId, mandateId])).rows[0];
  const alertsOf = async (w: World, mandateId: string) => (await sql(w.f, `SELECT id, alert_kind AS kind, category, priority, status,
      resolution, outcome, attempts, occurrences, version FROM customer_account_autodebit_alerts
     WHERE tenant_id=$1 AND mandate_id=$2 ORDER BY raised_at, alert_kind`, [w.f.tenantId, mandateId])).rows;
  const outbox = async (w: World, alertIds: string[]) => (await sql(w.f, `SELECT resource_id AS "alertId", event_type AS "eventType",
      resource_type AS "resourceType", action_url AS "actionUrl", metadata, title, body
     FROM notification_outbox WHERE tenant_id=$1 AND resource_id = ANY($2::uuid[]) ORDER BY created_at`,
  [w.f.tenantId, alertIds])).rows;
  const list = (w: World, actor: string, query: Record<string, unknown> = {}, access: Access = {}) =>
    call(w.f, () => alerts.listAutoDebitAlerts(req(w.f, actor, {}, {}, access, query))) as Promise<any>;
  const decide = (w: World, actor: string, alertId: string, action: 'acknowledge' | 'resolve', body: Record<string, unknown>,
    access: Access = {}) => call(w.f, () => alerts.decideAutoDebitAlert(req(w.f, actor, body, { alertId }, access), action)) as Promise<any>;
  /** Huella del dinero y de la operación de cobro: consultar o decidir alertas no la cambia. */
  const money = async (w: World) => (await sql(w.f, `SELECT
      (SELECT count(*)::int FROM payments WHERE tenant_id=$1) AS payments,
      (SELECT count(*)::int FROM payment_allocations WHERE tenant_id=$1) AS allocations,
      (SELECT coalesce(sum(amount),0)::text FROM customer_account_movements WHERE tenant_id=$1) AS movements,
      (SELECT count(*)::int FROM accounting_journal_entries WHERE tenant_id=$1) AS journals,
      (SELECT count(*)::int FROM customer_account_loan_payment_vouchers WHERE tenant_id=$1) AS vouchers,
      (SELECT count(*)::int FROM payment_receipts WHERE tenant_id=$1) AS receipts,
      (SELECT string_agg(status || ':' || paid_amount::text, ',' ORDER BY id) FROM installments WHERE tenant_id=$1) AS installments,
      (SELECT string_agg(status || ':' || attempts || ':' || version, ',' ORDER BY id) FROM customer_account_autodebit_executions
        WHERE tenant_id=$1) AS executions,
      (SELECT count(*)::int FROM customer_account_autodebit_attempts WHERE tenant_id=$1) AS attempts,
      (SELECT string_agg(status || ':' || version, ',' ORDER BY id) FROM customer_account_autodebit_mandates WHERE tenant_id=$1) AS mandates`,
  [w.f.tenantId])).rows[0];
  /** Falla inducida con el SQLSTATE y el mensaje reales de PostgreSQL (solo en la base desechable). */
  async function induce(table: string, work: () => Promise<void>, message = 'TEST_INDUCED_FAILURE', sqlState = 'P0001') {
    await pool.query(`CREATE OR REPLACE FUNCTION zz_test_fail_exc() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION '${message}' USING ERRCODE = '${sqlState}'; END $$`);
    await pool.query(`CREATE TRIGGER zz_test_fail_exc BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION zz_test_fail_exc()`);
    try { await work(); } finally { await pool.query(`DROP TRIGGER zz_test_fail_exc ON ${table}`); }
  }


  const listX = (w: World, actor: string, query: Record<string, unknown> = {}, access: Access = {}) =>
    call(w.f, () => exceptions.listAutoDebitExceptions(req(w.f, actor, {}, {}, access, query))) as Promise<any>;
  const detailX = (w: World, actor: string, executionId: string, access: Access = {}) =>
    call(w.f, () => exceptions.autoDebitExceptionDetail(req(w.f, actor, {}, { executionId }, access))) as Promise<any>;
  const noteX = (w: World, actor: string, executionId: string, note: string, idempotencyKey: string = randomUUID(), access: Access = {}) =>
    call(w.f, () => exceptions.addAutoDebitExceptionNote(req(w.f, actor, { note, idempotencyKey }, { executionId }, access))) as Promise<any>;
  const noteRows = async (w: World, executionId: string) => (await sql(w.f, `SELECT user_id, metadata FROM audit_logs
     WHERE tenant_id=$1 AND action='ACCOUNT_AUTODEBIT_EXCEPTION_NOTED' AND metadata->>'executionId'=$2 ORDER BY created_at`,
  [w.f.tenantId, executionId])).rows;
  /** Lleva una ejecución sin fondos a FAILED (3 intentos). */
  async function exhausted(w: World, assignedTo: string | null = null) {
    const s = await scenario(w, '0.00', {}, assignedTo);
    await run(w); await run(w, minutesLater(20)); await run(w, minutesLater(40));
    const x = await execution(w, s.mandate.id);
    assert.deepEqual([x.status, x.attempts], ['FAILED', 3]);
    return { ...s, executionId: x.id as string };
  }

  const w = await world('principal');
  const { f } = w;

  await t.test('01 sin débitos, la bandeja responde vacía en todas las vistas', async () => {
    for (const view of ['ATTENTION', 'FAILED', 'RESCHEDULED', 'PENDING', 'COMPLETED', 'ALL']) {
      const page = await listX(w, f.ownerId, { view });
      assert.equal(page.total, 0, view);
      assert.deepEqual(page.summary, { attention: 0, failed: 0, rescheduled: 0, pending: 0, completed: 0 });
    }
    await rejects(listX(w, f.ownerId, { from: '2026-12-01', to: '2026-01-01' }), /período es inválido/);
    await rejects(listX(w, f.ownerId, { view: 'RAW_SQL' }), /invalid|Invalid/);
    await rejects(detailX(w, f.ownerId, 'no-es-uuid'), 'ACCOUNT_AUTODEBIT_EXECUTION_NOT_FOUND', 404);
    await rejects(detailX(w, f.ownerId, randomUUID()), 'ACCOUNT_AUTODEBIT_EXECUTION_NOT_FOUND', 404);
  });

  await t.test('02 reintentos agotados por fondos: requiere atención, motivo del cliente y cobro manual en Pagos', async () => {
    const before = await money(w);
    const s = await exhausted(w);
    const page = await listX(w, f.ownerId, { view: 'ATTENTION' });
    const item = page.items.find((row: any) => row.id === s.executionId);
    assert.ok(item, 'el débito fallido aparece en Requieren atención');
    assert.deepEqual({ situation: item.situation, obligation: item.obligationState, attention: item.requiresAttention,
      cls: item.failure.failureClass, title: item.failure.title, step: item.nextStep.kind, attempts: item.attempts, max: item.maxAttempts },
    { situation: 'FAILED', obligation: 'PENDING', attention: true, cls: 'BUSINESS', title: 'Fondos insuficientes',
      step: 'COLLECT_MANUALLY', attempts: 3, max: 3 });
    assert.equal(item.holderName, 'Ana Alerta');
    assert.ok(page.summary.attention >= 1 && page.summary.failed >= 1);
    const detail = await detailX(w, f.ownerId, s.executionId);
    assert.equal(detail.attemptHistory.length, 3);
    assert.ok(detail.attemptHistory.every((a: any) => a.failure?.title === 'Fondos insuficientes'));
    assert.equal(detail.alerts[0].kind, 'RETRIES_EXHAUSTED');
    assert.deepEqual(detail.capabilities, { canNote: true, canCollect: true, canRetry: false });
    // Consultar no cambia nada (salvo lo que el worker hizo en esta prueba).
    const after = await money(w);
    await listX(w, f.ownerId, { view: 'ALL' }); await detailX(w, f.ownerId, s.executionId);
    assert.deepEqual(await money(w), after);
    assert.equal(after.payments, before.payments, 'un débito fallido no crea pagos');
  });

  await t.test('03 55P03 y 40P01: se reprograman como falla técnica, sin códigos SQL y sin mover dinero', async () => {
    const cases = [
      { message: 'canceling statement due to lock timeout', sqlState: '55P03', title: 'Préstamo o cuenta ocupados' },
      { message: 'deadlock detected', sqlState: '40P01', title: 'Conflicto entre procesos simultáneos' }
    ];
    for (const item of cases) {
      const s = await scenario(w, '20000.00');
      const before = await money(w);
      await induce('customer_account_loan_payments', () => run(w).then(() => undefined), item.message, item.sqlState);
      const x = await execution(w, s.mandate.id);
      assert.deepEqual([x.status, x.attempts, x.last_outcome], ['RETRY_PENDING', 1, 'TECHNICAL_ERROR']);
      const page = await listX(w, f.ownerId, { view: 'RESCHEDULED' });
      const row = page.items.find((value: any) => value.id === x.id);
      assert.deepEqual({ cls: row.failure.failureClass, title: row.failure.title, transient: row.failure.transient,
        step: row.nextStep.kind, attention: row.requiresAttention, situation: row.situation, detail: row.lastDetail },
      { cls: 'TECHNICAL', title: item.title, transient: true, step: 'WAIT', attention: false, situation: 'RESCHEDULED', detail: null });
      const detail = await detailX(w, f.ownerId, x.id);
      const text = JSON.stringify({ page, detail });
      for (const internal of [item.sqlState, item.message, 'SQLSTATE', 'deadlock', 'canceling', 'TEST_INDUCED']) {
        assert.doesNotMatch(text, new RegExp(internal, 'i'), `no se muestra «${internal}»`);
      }
      assert.match(detail.failure.explanation, /No se movió dinero/);
      const after = await money(w);
      assert.equal(after.payments, before.payments); assert.equal(after.vouchers, before.vouchers);
      assert.equal(after.movements, before.movements); assert.equal(after.receipts, before.receipts);
      // Se recupera solo en el siguiente intento automático: un cobro, no dos.
      await run(w, minutesLater(20));
      assert.equal((await execution(w, s.mandate.id)).status, 'SUCCEEDED');
      const done = (await listX(w, f.ownerId, { view: 'COMPLETED' })).items.find((value: any) => value.id === x.id);
      assert.deepEqual([done.situation, done.obligationState, done.failure, done.nextStep.kind], ['COMPLETED', 'PAID', null, 'NONE']);
      assert.equal((await money(w)).payments, before.payments + 1, 'un solo cobro tras la recuperación');
    }
  });

  await t.test('04 reintentos técnicos agotados: requiere atención y se cobra por el medio canónico sin tocar la ejecución', async () => {
    const s = await scenario(w, '20000.00');
    await induce('customer_account_loan_payments', async () => {
      await run(w); await run(w, minutesLater(20)); await run(w, minutesLater(40));
    }, 'deadlock detected', '40P01');
    const x = await execution(w, s.mandate.id);
    assert.deepEqual([x.status, x.attempts], ['FAILED', 3]);
    const item = (await listX(w, f.ownerId, { view: 'ATTENTION' })).items.find((row: any) => row.id === x.id);
    assert.deepEqual([item.failure.failureClass, item.nextStep.kind, item.requiresAttention], ['TECHNICAL', 'COLLECT_MANUALLY', true]);
    // Recuperación controlada: el cobro canónico (aquí por transferencia) de la cuota; la bandeja no cobra.
    const paymentsBefore = (await money(w)).payments;
    await call(f, () => invoke(postPayments, req(f, f.ownerId, { loanId: s.credit.id, amount: Number(s.credit.firstInstallment),
      method: 'TRANSFER', reference: 'BANCO-EXC', paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID() })));
    const paid = await detailX(w, f.ownerId, x.id);
    assert.deepEqual([paid.status, paid.obligationState, paid.nextStep.kind, paid.capabilities.canCollect],
      ['FAILED', 'PAID', 'CONFIRM_RESULT', false], 'la ejecución conserva su estado: nunca se marca SUCCEEDED a mano');
    assert.equal(paid.requiresAttention, true, 'la alerta abierta sigue pidiendo confirmar el resultado');
    // Confirmar el resultado: cerrar la alerta registra el estado de la cuota.
    const alert = (await alertsOf(w, s.mandate.id)).find((row: any) => row.status !== 'RESOLVED');
    assert.ok(alert, 'hay una alerta abierta de reintentos agotados');
    await decide(w, w.manager, alert.id, 'resolve', { version: alert.version, note: 'Cobrada por transferencia' });
    const audit = (await sql(f, `SELECT metadata FROM audit_logs WHERE tenant_id=$1 AND action='ACCOUNT_AUTODEBIT_ALERT_RESOLVED'
      AND metadata->>'alertId'=$2`, [f.tenantId, alert.id])).rows[0];
    assert.equal(audit.metadata.obligationState, 'PAID');
    const closed = await detailX(w, f.ownerId, x.id);
    assert.deepEqual([closed.requiresAttention, closed.nextStep.kind], [false, 'CONFIRM_RESULT']);
    assert.equal((await listX(w, f.ownerId, { view: 'ATTENTION' })).items.some((row: any) => row.id === x.id), false);
    // El worker no vuelve a cobrar una ejecución fallida ni una cuota pagada.
    await run(w, minutesLater(90)); await scan(w);
    assert.equal((await money(w)).payments, paymentsBefore + 1, 'un solo pago de la cuota');
    assert.equal((await execution(w, s.mandate.id)).status, 'FAILED');
  });

  await t.test('05 observaciones: auditoría append-only, idempotencia, conflicto, concurrencia y sin efecto monetario', async () => {
    const s = await exhausted(w);
    const before = await money(w);
    const key = randomUUID();
    const first = await noteX(w, w.manager, s.executionId, 'Llamé al titular; deposita el viernes', key);
    assert.deepEqual([first.replayed, first.notes.length, first.notes[0].actorName], [false, 1, 'gestor']);
    const replay = await noteX(w, w.manager, s.executionId, 'Llamé al titular; deposita el viernes', key);
    assert.equal(replay.replayed, true);
    await rejects(noteX(w, w.manager, s.executionId, 'Otro contenido', key), 'IDEMPOTENCY_CONFLICT', 409);
    await rejects(noteX(w, w.approver, s.executionId, 'Llamé al titular; deposita el viernes', key), 'IDEMPOTENCY_CONFLICT', 409);
    // Doble clic / red: la misma clave a la vez deja una sola observación.
    const racing = randomUUID();
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => noteX(w, w.manager, s.executionId, 'Doble clic', racing)));
    assert.ok(results.every(r => r.status === 'fulfilled'), JSON.stringify(results.filter(r => r.status === 'rejected')));
    const rows = await noteRows(w, s.executionId);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((row: any) => row.metadata.note), ['Llamé al titular; deposita el viernes', 'Doble clic']);
    assert.equal(rows[0].metadata.obligationState, 'PENDING');
    // Observaciones con un worker corriendo a la vez: no cambian la ejecución ni el dinero.
    await Promise.all([run(w, minutesLater(100)), noteX(w, w.manager, s.executionId, 'Seguimiento A'),
      noteX(w, w.approver, s.executionId, 'Seguimiento B'), scan(w)]);
    assert.equal((await noteRows(w, s.executionId)).length, 4);
    assert.deepEqual(await money(w), before, 'las observaciones no cambian dinero, cuotas, ejecuciones, intentos ni mandatos');
    // La auditoría es de solo añadir para el runtime (147): se prueba con el rol real en 08.
    await rejects(noteX(w, w.manager, s.executionId, 'x'), /al menos 3/);
  });

  await t.test('06 permisos, conflicto de interés sin excepción OWNER, cartera, sucursal, empresa y nombre del titular', async () => {
    const s = await exhausted(w);
    const viewer = { role: 'CUSTOM' as const, permissions: ['accounts.view'] };
    // Sin permiso de gestión: consulta, pero no registra observaciones ni ve el nombre del titular.
    const page = await listX(w, w.teller, { view: 'ALL' }, viewer);
    const row = page.items.find((value: any) => value.id === s.executionId);
    assert.equal(row.holderName, null);
    assert.equal((await listX(w, w.teller, { view: 'ALL', search: 'Alerta' }, viewer)).total, 0, 'sin clients.view no se busca por nombre');
    assert.ok((await listX(w, f.ownerId, { view: 'ALL', search: 'Alerta' })).total > 0);
    // Mismo criterio en las consultas 171: mandatos, ejecuciones y detalle del mandato.
    const legacy = async (handler: (request: Request) => Promise<any>, params: Record<string, string> = {}, access: Access = {}) =>
      call(w.f, () => handler(req(w.f, access.permissions ? w.teller : f.ownerId, {}, params, access, {})));
    const names = (rows: any[]) => rows.filter(value => value.holderFirstName || value.holderLastName).length;
    const hiddenExecutions = (await legacy(autodebit.listAutoDebitExecutions, {}, viewer)).items;
    const hiddenMandates = (await legacy(autodebit.listAutoDebitMandates, {}, viewer)).items;
    const hiddenDetail = await legacy(autodebit.autoDebitMandateDetail, { mandateId: s.mandate.id }, viewer);
    assert.ok(hiddenExecutions.length > 0 && hiddenMandates.length > 0);
    assert.equal(names([...hiddenExecutions, ...hiddenMandates, hiddenDetail, ...hiddenDetail.executions]), 0,
      'sin clients.view las consultas 171 no devuelven el nombre del titular');
    const shownDetail = await legacy(autodebit.autoDebitMandateDetail, { mandateId: s.mandate.id });
    assert.ok(names((await legacy(autodebit.listAutoDebitExecutions)).items) > 0 && names([shownDetail, ...shownDetail.executions]) > 0,
      'con clients.view se conserva el nombre');
    const limited = await detailX(w, w.teller, s.executionId, viewer);
    assert.deepEqual(limited.capabilities, { canNote: false, canCollect: false, canRetry: false });
    await rejects(noteX(w, w.teller, s.executionId, 'Sin permiso', randomUUID(), viewer), 'FORBIDDEN', 403);
    // Conflicto de interés: aunque tenga todos los permisos (OWNER incluido).
    const related = await member(f, 'relacionado-exc');
    await declare(f, related, { statement: 'HAS_RELATIONSHIPS', relations: [{ clientId: s.clientId, relationship: 'SPOUSE_PARTNER' }] });
    await rejects(noteX(w, related, s.executionId, 'Seguimiento propio'), 'ACCOUNT_CONFLICT_OF_INTEREST', 403);
    // Cartera asignada: solo sus préstamos; el resto 404.
    const collector = await member(f, 'cobrador-exc');
    const mine = await exhausted(w, collector);
    const scoped = { role: 'CUSTOM' as const, permissions: ['accounts.view', 'portfolio.assigned'] };
    const own = await listX(w, collector, { view: 'ALL' }, scoped);
    assert.deepEqual([...new Set(own.items.map((value: any) => value.loanId))], [mine.credit.id]);
    assert.equal(own.summary.failed, own.items.filter((value: any) => value.status === 'FAILED').length);
    await rejects(detailX(w, collector, s.executionId, scoped), 'ACCOUNT_AUTODEBIT_EXECUTION_NOT_FOUND', 404);
    await rejects(noteX(w, collector, s.executionId, 'Fuera de cartera', randomUUID(),
      { role: 'CUSTOM', permissions: ['accounts.view', 'accounts.autodebit.manage', 'portfolio.assigned'] }),
    'ACCOUNT_AUTODEBIT_EXECUTION_NOT_FOUND', 404);
    // Filtros: préstamo y período.
    const byLoan = await listX(w, f.ownerId, { view: 'ALL', loanId: s.credit.id });
    assert.deepEqual(byLoan.items.map((value: any) => value.id), [s.executionId]);
    assert.equal((await listX(w, f.ownerId, { view: 'ALL', from: '2000-01-01', to: '2000-01-31' })).total, 0);
    assert.ok((await listX(w, f.ownerId, { view: 'ALL', from: w.day, to: w.day, branchId: f.branchId })).total > 0);
    // Otra sucursal: la RLS de cuentas y préstamos oculta los débitos.
    const other = { mode: 'BRANCH' as const, branchId: randomUUID(), canViewAll: false, allowedBranchIds: [randomUUID()], branches: [] };
    const hidden = await runWithBranchContext(other as any, () => exceptions.listAutoDebitExceptions(req(f, f.ownerId, {}, {}, {}, { view: 'ALL' })));
    assert.deepEqual([hidden.total, hidden.summary.failed], [0, 0]);
    await rejects(runWithBranchContext(other as any, () => exceptions.autoDebitExceptionDetail(req(f, f.ownerId, {}, { executionId: s.executionId }))),
      'ACCOUNT_AUTODEBIT_EXECUTION_NOT_FOUND', 404);
    // Otra empresa no ve ni anota los débitos de esta.
    const elsewhere = await world('ajena-exc');
    assert.equal((await listX(elsewhere, elsewhere.f.ownerId, { view: 'ALL' })).total, 0);
    await rejects(detailX(elsewhere, elsewhere.f.ownerId, s.executionId), 'ACCOUNT_AUTODEBIT_EXECUTION_NOT_FOUND', 404);
    await rejects(noteX(elsewhere, elsewhere.f.ownerId, s.executionId, 'Ajena'), 'ACCOUNT_AUTODEBIT_EXECUTION_NOT_FOUND', 404);
    assert.equal((await noteRows(w, s.executionId)).length, 0);
  });

  await t.test('07 caída antes del COMMIT de una observación: nada queda registrado y el reintento la registra una vez', async () => {
    const s = await exhausted(w);
    const key = randomUUID();
    await induce('audit_logs', async () => {
      await rejects(noteX(w, w.manager, s.executionId, 'Antes de la caída', key), 'TEST_INDUCED_FAILURE');
    });
    assert.equal((await noteRows(w, s.executionId)).length, 0);
    const retried = await noteX(w, w.manager, s.executionId, 'Antes de la caída', key);
    assert.equal(retried.replayed, false);
    assert.equal((await noteX(w, w.manager, s.executionId, 'Antes de la caída', key)).replayed, true, 'después del COMMIT, repetir no duplica');
    assert.equal((await noteRows(w, s.executionId)).length, 1);
  });

  await t.test('08 rol runtime real (no dueño): lee la bandeja con RLS y no puede borrar ni reescribir observaciones', async () => {
    assert.ok(process.env.ACCOUNTS_RUNTIME_DATABASE_URL, 'el harness prepara un runtime real no propietario');
    const s = await exhausted(w);
    await noteX(w, w.manager, s.executionId, 'Para el runtime');
    const runtime = new pg.Client({ connectionString: process.env.ACCOUNTS_RUNTIME_DATABASE_URL });
    await runtime.connect();
    try {
      const role = (await runtime.query(`SELECT rolsuper OR rolbypassrls AS privileged FROM pg_roles WHERE rolname=current_user`)).rows[0];
      assert.equal(role.privileged, false);
      for (const statement of [
        `UPDATE audit_logs SET metadata = metadata || '{"note":"cambio"}' WHERE action='ACCOUNT_AUTODEBIT_EXCEPTION_NOTED'`,
        `DELETE FROM audit_logs WHERE action='ACCOUNT_AUTODEBIT_EXCEPTION_NOTED'`,
        `UPDATE customer_account_autodebit_executions SET status='SUCCEEDED' WHERE id='${s.executionId}'`]) {
        await runtime.query('BEGIN');
        await runtime.query(`SELECT set_config('app.tenant_id',$1,true)`, [f.tenantId]);
        await assert.rejects(runtime.query(statement), /permission denied|ACCOUNT_AUTODEBIT|IMMUTABLE|not allowed/i, statement);
        await runtime.query('ROLLBACK');
      }
      // Sin contexto de empresa no ve ejecuciones ni auditoría.
      assert.equal((await runtime.query('SELECT count(*)::int AS n FROM customer_account_autodebit_executions')).rows[0].n, 0);
    } finally { await runtime.end(); }
    assert.equal((await execution(w, s.mandate.id)).status, 'FAILED');
    assert.equal((await noteRows(w, s.executionId)).length, 1);
  });
});

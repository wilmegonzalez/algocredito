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
const trustDir = mkdtempSync(join(tmpdir(), 'accounts172-trust-'));
const trustFile = join(trustDir, 'trust.json');
const signer = testSigner('regauth-autodebit-alerts');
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

test('PostgreSQL 172: alertas operativas de débitos automáticos', { skip: !enabled }, async (t) => {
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
  async function induce(table: string, work: () => Promise<void>) {
    await pool.query(`CREATE OR REPLACE FUNCTION zz_test_fail_172() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'TEST_INDUCED_FAILURE_172'; END $$`);
    await pool.query(`CREATE TRIGGER zz_test_fail_172 BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION zz_test_fail_172()`);
    try { await work(); } finally { await pool.query(`DROP TRIGGER zz_test_fail_172 ON ${table}`); }
  }

  const w = await world('principal');
  const { f } = w;

  await t.test('01 el schema de alertas está confirmado y la bandeja empieza vacía', async () => {
    assert.equal(await alerts.autoDebitAlertsSchemaState(), 'READY');
    const empty = await list(w, f.ownerId);
    assert.equal(empty.total, 0);
    assert.equal(empty.summary.pending, 0);
  });

  await t.test('02 fondos insuficientes: sin incidente mientras quedan reintentos; al agotarlos, una sola alerta y un aviso', async () => {
    const s = await scenario(w, '0.00');
    await run(w);
    assert.equal((await execution(w, s.mandate.id)).status, 'RETRY_PENDING');
    await run(w, minutesLater(20));
    assert.deepEqual(await alertsOf(w, s.mandate.id), [], 'un reintento pendiente por fondos es un resultado esperado');
    await run(w, minutesLater(40));
    const failed = await execution(w, s.mandate.id);
    assert.deepEqual({ status: failed.status, attempts: failed.attempts, outcome: failed.last_outcome },
      { status: 'FAILED', attempts: 3, outcome: 'INSUFFICIENT_FUNDS' });
    const [alert, ...rest] = await alertsOf(w, s.mandate.id);
    assert.equal(rest.length, 0);
    assert.deepEqual({ kind: alert.kind, category: alert.category, priority: alert.priority, status: alert.status,
      outcome: alert.outcome, attempts: alert.attempts },
    { kind: 'RETRIES_EXHAUSTED', category: 'BUSINESS', priority: 'MEDIUM', status: 'OPEN', outcome: 'INSUFFICIENT_FUNDS', attempts: 3 });
    // Repetir el worker, el monitor y un reinicio no crea otra alerta ni otro aviso.
    await run(w, minutesLater(60)); await scan(w); await scan(w); await run(w, minutesLater(120));
    assert.equal((await alertsOf(w, s.mandate.id)).length, 1);
    const sent = await outbox(w, [alert.id]);
    assert.equal(sent.length, 1, 'un aviso por alerta');
    assert.deepEqual({ eventType: sent[0].eventType, resourceType: sent[0].resourceType, actionUrl: sent[0].actionUrl },
      { eventType: 'OPERATIONAL_ALERT', resourceType: 'account_autodebit_alert', actionUrl: '/cuentas?pestana=alerts' });
    assert.deepEqual(Object.keys(sent[0].metadata).sort(), ['alertCode', 'loanId', 'severity']);
    assert.doesNotMatch(`${sent[0].title} ${sent[0].body}`, /\d+\.\d{2}/, 'el aviso no lleva importes');
  });

  await t.test('03 límite superado: fallo definitivo de una vez', async () => {
    const s = await scenario(w, '20000.00', { maxAmount: '100.00' });
    await run(w);
    assert.equal((await execution(w, s.mandate.id)).status, 'FAILED');
    const [alert] = await alertsOf(w, s.mandate.id);
    assert.deepEqual({ kind: alert.kind, category: alert.category, outcome: alert.outcome, attempts: alert.attempts },
      { kind: 'FAILED_DEFINITIVE', category: 'BUSINESS', outcome: 'LIMIT_EXCEEDED', attempts: 1 });
  });

  await t.test('04 fallo técnico reiterado: aviso temprano crítico que pasa a definitivo al agotar intentos', async () => {
    const s = await scenario(w, '20000.00');
    await induce('customer_account_loan_payments', async () => {
      await run(w);
      assert.deepEqual(await alertsOf(w, s.mandate.id), [], 'un solo fallo técnico se reintenta sin alerta');
      await run(w, minutesLater(20));
      const [early] = await alertsOf(w, s.mandate.id);
      assert.deepEqual({ kind: early.kind, category: early.category, priority: early.priority, status: early.status },
        { kind: 'TECHNICAL_REPEATED', category: 'TECHNICAL', priority: 'CRITICAL', status: 'OPEN' });
      await scan(w);
      assert.equal((await alertsOf(w, s.mandate.id)).length, 1, 'otro barrido no repite el aviso temprano');
      await run(w, minutesLater(40));
    });
    const rows = await alertsOf(w, s.mandate.id);
    assert.deepEqual(rows.map((row: any) => [row.kind, row.status, row.resolution]),
      [['TECHNICAL_REPEATED', 'RESOLVED', 'SUPERSEDED'], ['RETRIES_EXHAUSTED', 'OPEN', null]]);
    assert.equal(rows[1].category, 'TECHNICAL');
    assert.equal((await outbox(w, rows.map((row: any) => row.id))).length, 2, 'un aviso temprano y uno definitivo');
    assert.equal((await list(w, f.ownerId, { view: 'TECHNICAL' })).items.some((item: any) => item.mandateId === s.mandate.id), true);
  });

  await t.test('05 fallo técnico que se corrige solo: el aviso temprano se despeja', async () => {
    const s = await scenario(w, '20000.00');
    await induce('customer_account_loan_payments', async () => { await run(w); await run(w, minutesLater(20)); });
    assert.equal((await alertsOf(w, s.mandate.id))[0].status, 'OPEN');
    await run(w, minutesLater(40));
    assert.equal((await execution(w, s.mandate.id)).status, 'SUCCEEDED');
    const [cleared] = await alertsOf(w, s.mandate.id);
    assert.deepEqual([cleared.status, cleared.resolution], ['RESOLVED', 'AUTO_CLEARED']);
    assert.equal((await list(w, f.ownerId, { view: 'PENDING' })).items.some((item: any) => item.mandateId === s.mandate.id), false);
  });

  await t.test('06 resultados esperados no son incidentes: cobro, mandato revocado y cuota pagada', async () => {
    const ok = await scenario(w, '20000.00');
    const revoked = await scenario(w, '0.00');
    await run(w);
    assert.equal((await execution(w, ok.mandate.id)).status, 'SUCCEEDED');
    const current = await call(f, () => autodebit.autoDebitMandateDetail(req(f, f.ownerId, {}, { mandateId: revoked.mandate.id }))) as any;
    await call(f, () => autodebit.transitionAutoDebitMandate(req(f, w.manager, { version: current.version, reason: 'El titular revocó' },
      { mandateId: revoked.mandate.id }), 'revoke'));
    await run(w, minutesLater(20));
    assert.equal((await execution(w, revoked.mandate.id)).status, 'CANCELLED');
    const paid = await scenario(w, '20000.00');
    await call(f, () => invoke(postPayments, req(f, f.ownerId, { loanId: paid.credit.id, amount: Number(paid.credit.firstInstallment),
      method: 'TRANSFER', reference: 'BANCO-2H03', paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID() })));
    await run(w, minutesLater(40)); await scan(w);
    for (const mandate of [ok.mandate, revoked.mandate, paid.mandate]) assert.deepEqual(await alertsOf(w, mandate.id), []);
  });

  await t.test('07 ejecución atrasada más allá del margen: aviso de procesamiento, despeje, reapertura y nunca regenerar lo atendido', async () => {
    const lag = await world('atraso', { overdueAlertMinutes: 30 });
    const s = await scenario(lag, '0.00');
    // Se planifica sin procesar (el worker no toma nada): así se ve un worker detenido.
    await run(lag, new Date(), 0);
    const planned = await execution(lag, s.mandate.id);
    assert.deepEqual([planned.status, planned.attempts], ['SCHEDULED', 0]);
    await scan(lag, minutesLater(20));
    assert.deepEqual(await alertsOf(lag, s.mandate.id), [], 'dentro del margen no hay atraso');
    await scan(lag, minutesLater(40));
    const [overdue] = await alertsOf(lag, s.mandate.id);
    assert.deepEqual({ kind: overdue.kind, category: overdue.category, priority: overdue.priority, status: overdue.status },
      { kind: 'OVERDUE_UNPROCESSED', category: 'PROCESSING', priority: 'CRITICAL', status: 'OPEN' });
    // Fuera de la ventana nada está atrasado y el aviso no se duplica.
    await scan(lag, minutesLater(6 * 60));
    assert.equal((await alertsOf(lag, s.mandate.id)).length, 1);
    // El worker vuelve: intenta (sin fondos, reintento a 15 min) y el aviso se despeja.
    await run(lag, minutesLater(41));
    assert.equal((await execution(lag, s.mandate.id)).status, 'RETRY_PENDING');
    assert.deepEqual([(await alertsOf(lag, s.mandate.id))[0].status, (await alertsOf(lag, s.mandate.id))[0].resolution],
      ['RESOLVED', 'AUTO_CLEARED']);
    // Vuelve a atrasarse: el sistema reabre el mismo aviso (no crea otro) y avisa otra vez.
    await scan(lag, minutesLater(41 + 15 + 31));
    const [reopened, ...others] = await alertsOf(lag, s.mandate.id);
    assert.equal(others.length, 0);
    assert.deepEqual([reopened.status, reopened.occurrences], ['OPEN', 2]);
    assert.equal((await outbox(lag, [reopened.id])).length, 2);
    // Una persona lo atiende: un barrido posterior, aunque siga atrasado, no lo regenera.
    await decide(lag, lag.manager, reopened.id, 'resolve', { version: reopened.version, note: 'Servicio de débitos reiniciado' });
    await scan(lag, minutesLater(41 + 15 + 60));
    const [attended] = await alertsOf(lag, s.mandate.id);
    assert.deepEqual([attended.status, attended.resolution, attended.occurrences], ['RESOLVED', 'ATTENDED', 2]);
    assert.equal((await outbox(lag, [attended.id])).length, 2, 'lo atendido no vuelve a avisar');
  });

  await t.test('08 dos barridos y dos workers a la vez: una alerta y un aviso por ejecución', async () => {
    const race = await world('carrera');
    const items = [await scenario(race, '0.00'), await scenario(race, '0.00')];
    await run(race); await run(race, minutesLater(20));
    await Promise.all([run(race, minutesLater(40)), run(race, minutesLater(40)), scan(race), scan(race)]);
    await Promise.all([scan(race), scan(race), scan(race)]);
    // Un barrido puede retener la ejecución y el worker la deja para su siguiente
    // pasada (caso 08b): esta pasada completa el intento que se haya aplazado.
    await run(race, minutesLater(41));
    await Promise.all([scan(race), scan(race)]);
    for (const item of items) {
      const rows = await alertsOf(race, item.mandate.id);
      assert.equal(rows.length, 1, JSON.stringify(rows));
      assert.equal((await outbox(race, [rows[0].id])).length, 1);
    }
    const versions = (await sql(race.f, `SELECT count(*)::int AS events, count(DISTINCT (alert_id, alert_version))::int AS distinct
      FROM customer_account_autodebit_alert_events WHERE tenant_id=$1`, [race.f.tenantId])).rows[0];
    assert.equal(versions.events, versions.distinct, 'un evento por versión');
  });

  await t.test('08b una ejecución retenida por el barrido se aplaza sin perder el intento ni la alerta', async () => {
    const held = await world('retenida');
    const item = await scenario(held, '0.00');
    await run(held); await run(held, minutesLater(20));
    const before = await execution(held, item.mandate.id);
    assert.equal(before.attempts, 2);
    const scanner = await pool.connect();
    try {
      await scanner.query('BEGIN');
      await scanner.query(`SELECT set_config('app.tenant_id',$1,true)`, [held.f.tenantId]);
      const locked = await scanner.query(`SELECT id FROM customer_account_autodebit_executions
        WHERE tenant_id=$1 AND id=$2 FOR KEY SHARE`, [held.f.tenantId, before.id]);
      assert.equal(locked.rowCount, 1);
      await run(held, minutesLater(40));
      assert.equal((await execution(held, item.mandate.id)).attempts, 2, 'el worker no toma lo retenido');
    } finally {
      await scanner.query('ROLLBACK');
      scanner.release();
    }
    await run(held, minutesLater(41));
    await scan(held);
    const after = await execution(held, item.mandate.id);
    assert.deepEqual([after.attempts, after.status], [3, 'FAILED']);
    assert.equal((await alertsOf(held, item.mandate.id)).length, 1);
  });

  await t.test('09 bandeja: reconocer y atender sin efecto monetario, con historia, auditoría y versión', async () => {
    const page = await list(w, f.ownerId, { view: 'EXHAUSTED' });
    const target = page.items[0];
    assert.ok(target, 'hay una alerta de reintentos agotados');
    assert.equal(target.recommendedAction.length > 10, true);
    assert.equal(typeof target.holderName, 'string');
    assert.deepEqual(target.capabilities, { canAcknowledge: true, canResolve: true });
    assert.ok(page.summary.exhausted >= 1 && page.summary.pending >= page.summary.exhausted);
    const before = await money(w);
    const acknowledged = await decide(w, w.manager, target.id, 'acknowledge', { version: target.version, note: 'Revisando con el titular' });
    assert.deepEqual([acknowledged.status, acknowledged.acknowledgedByName], ['ACKNOWLEDGED', 'gestor']);
    await rejects(decide(w, w.manager, target.id, 'acknowledge', { version: acknowledged.version }), 'ACCOUNT_AUTODEBIT_ALERT_TRANSITION_INVALID', 409);
    await rejects(decide(w, w.manager, target.id, 'resolve', { version: target.version, note: 'Versión vieja' }),
      'ACCOUNT_AUTODEBIT_ALERT_VERSION_CONFLICT', 409);
    await rejects(decide(w, w.manager, target.id, 'resolve', { version: acknowledged.version, note: '' }), /too_small|Indica qué se hizo/);
    const resolved = await decide(w, w.manager, target.id, 'resolve', { version: acknowledged.version,
      note: 'El titular pagó la cuota en caja' });
    assert.deepEqual([resolved.status, resolved.resolution, resolved.resolvedByName, resolved.resolutionNote],
      ['RESOLVED', 'ATTENDED', 'gestor', 'El titular pagó la cuota en caja']);
    assert.deepEqual(resolved.capabilities, { canAcknowledge: false, canResolve: false });
    await rejects(decide(w, w.manager, target.id, 'resolve', { version: resolved.version, note: 'Otra vez' }),
      'ACCOUNT_AUTODEBIT_ALERT_TRANSITION_INVALID', 409);
    assert.deepEqual(await money(w), before, 'reconocer y atender no cambian dinero, cuotas, ejecuciones, intentos ni mandatos');
    const detail = await call(f, () => alerts.autoDebitAlertDetail(req(f, f.ownerId, {}, { alertId: target.id }))) as any;
    assert.deepEqual(detail.history.map((event: any) => [event.event, event.toStatus]),
      [['RAISED', 'OPEN'], ['ACKNOWLEDGED', 'ACKNOWLEDGED'], ['RESOLVED', 'RESOLVED']]);
    assert.equal(detail.history[2].note, 'El titular pagó la cuota en caja');
    assert.equal(detail.attemptHistory.length, 3);
    const audits = (await sql(f, `SELECT action FROM audit_logs WHERE tenant_id=$1 AND metadata->>'alertId'=$2 ORDER BY created_at`,
      [f.tenantId, target.id])).rows.map((row: any) => row.action);
    assert.deepEqual(audits, ['ACCOUNT_AUTODEBIT_ALERT_ACKNOWLEDGED', 'ACCOUNT_AUTODEBIT_ALERT_RESOLVED']);
    const attended = await list(w, f.ownerId, { view: 'ATTENDED' });
    assert.equal(attended.items.some((item: any) => item.id === target.id), true);
    assert.equal((await list(w, f.ownerId, { view: 'PENDING' })).items.some((item: any) => item.id === target.id), false);
    // Consultar tampoco cambia nada.
    await list(w, f.ownerId, { view: 'ALL' });
    assert.deepEqual(await money(w), before);
  });

  await t.test('10 permisos y alcance: conflicto de interés sin excepción OWNER, cartera, sucursal, empresa y nombre del titular', async () => {
    const s = await scenario(w, '20000.00', { maxAmount: '50.00' });
    await run(w);
    const [alert] = await alertsOf(w, s.mandate.id);
    // Quien declaró una relación con el titular no reconoce ni atiende (aunque sea dueño de todos los permisos).
    const related = await member(f, 'relacionado');
    await declare(f, related, { statement: 'HAS_RELATIONSHIPS', relations: [{ clientId: s.clientId, relationship: 'SPOUSE_PARTNER' }] });
    await rejects(decide(w, related, alert.id, 'acknowledge', { version: alert.version }), 'ACCOUNT_CONFLICT_OF_INTEREST', 403);
    await rejects(sql(f, `UPDATE customer_account_autodebit_alerts SET last_event='ACKNOWLEDGED', last_actor_id=$2, version=version+1
      WHERE id=$1`, [alert.id, related]), 'ACCOUNT_CONFLICT_OF_INTEREST');
    // Cartera asignada: solo ve las alertas de sus préstamos (fuera de alcance, 404).
    const collector = await member(f, 'cobrador');
    const mine = await scenario(w, '20000.00', { maxAmount: '50.00' }, collector);
    await run(w);
    const scoped = { role: 'CUSTOM' as const, permissions: ['accounts.view', 'portfolio.assigned'] };
    const own = await list(w, collector, { view: 'ALL' }, scoped);
    assert.deepEqual([...new Set(own.items.map((item: any) => item.mandateId))], [mine.mandate.id]);
    assert.equal(own.summary.pending, own.items.filter((item: any) => item.status !== 'RESOLVED').length);
    await rejects(call(f, () => alerts.autoDebitAlertDetail(req(f, collector, {}, { alertId: alert.id }, scoped))),
      'ACCOUNT_AUTODEBIT_ALERT_NOT_FOUND', 404);
    // Sin `clients.view` no se muestra el nombre del titular.
    assert.equal(own.items[0].holderName, null);
    assert.deepEqual(own.items[0].capabilities, { canAcknowledge: false, canResolve: false });
    // Otra sucursal: la RLS de la cuenta oculta la alerta.
    const other = { mode: 'BRANCH' as const, branchId: randomUUID(), canViewAll: false, allowedBranchIds: [randomUUID()], branches: [] };
    const hidden = await runWithBranchContext(other as any, () => alerts.listAutoDebitAlerts(req(f, f.ownerId, {}, {}, {}, { view: 'ALL' })));
    assert.equal(hidden.total, 0);
    assert.equal(hidden.summary.pending, 0);
    // Otra empresa no ve nada de esta.
    const elsewhere = await world('ajena');
    const foreign = await list(elsewhere, elsewhere.f.ownerId, { view: 'ALL' });
    assert.equal(foreign.total, 0);
    await rejects(call(elsewhere.f, () => alerts.autoDebitAlertDetail(req(elsewhere.f, elsewhere.f.ownerId, {}, { alertId: alert.id }))),
      'ACCOUNT_AUTODEBIT_ALERT_NOT_FOUND', 404);
    const rls = (await sql(elsewhere.f, 'SELECT count(*)::int AS n FROM customer_account_autodebit_alerts')).rows[0].n;
    assert.equal(rls, 0);
  });

  await t.test('11 avisos internos: solo quien puede ver Cuentas ve el contenido', async () => {
    const s = await scenario(w, '20000.00', { maxAmount: '50.00' });
    await run(w);
    const [alert] = await alertsOf(w, s.mandate.id);
    await sql(f, `INSERT INTO notifications(tenant_id,outbox_id,recipient_user_id,event_type,title,body,resource_type,resource_id,metadata)
      SELECT tenant_id,id,$2,event_type,title,body,resource_type,resource_id,metadata FROM notification_outbox
       WHERE tenant_id=$1 AND resource_id=$3`, [f.tenantId, w.manager, alert.id]);
    const read = (accounts: boolean) => withBranch(f, () => withTenant(f.tenantId, client => notifications.listNotifications(client,
      f.tenantId, w.manager, 1, 20, false, [], { loans: true, payments: true, clients: true, organization: true, assignedOnly: false,
        readArchivedClients: false, accounts })));
    const visible = (await read(true)).items.find((item: any) => item.resourceId === alert.id);
    assert.equal(visible?.restricted, false);
    const hidden = (await read(false)).items.find((item: any) => item.restricted && item.title === 'Aviso no disponible');
    assert.ok(hidden, 'sin permiso de Cuentas el aviso queda sin contenido');
  });

  await t.test('12 guardas de la base: identidad inmutable, sin borrado, condición real e historia de solo añadir', async () => {
    const [anyAlert] = (await sql(f, `SELECT id, execution_id, alert_kind FROM customer_account_autodebit_alerts WHERE tenant_id=$1
      ORDER BY raised_at LIMIT 1`, [f.tenantId])).rows;
    await rejects(sql(f, `UPDATE customer_account_autodebit_alerts SET alert_kind='OVERDUE_UNPROCESSED', last_event='ACKNOWLEDGED',
      last_actor_id=$2, version=version+1 WHERE id=$1`, [anyAlert.id, w.manager]), 'ACCOUNT_AUTODEBIT_ALERT_IMMUTABLE');
    await rejects(sql(f, 'DELETE FROM customer_account_autodebit_alerts WHERE id=$1', [anyAlert.id]), 'ACCOUNT_AUTODEBIT_ALERT_IMMUTABLE');
    await rejects(sql(f, `UPDATE customer_account_autodebit_alerts SET last_event='RESOLVED', last_actor_id=NULL, last_note='x',
      version=version+1 WHERE id=$1`, [anyAlert.id]), /ACCOUNT_AUTODEBIT_ALERT_(ACTOR_REQUIRED|TRANSITION_INVALID)/);
    await rejects(sql(f, 'UPDATE customer_account_autodebit_alert_events SET note=$2 WHERE alert_id=$1', [anyAlert.id, 'cambio']),
      'ACCOUNT_AUTODEBIT_ALERT_IMMUTABLE');
    await rejects(sql(f, `INSERT INTO customer_account_autodebit_alert_events(tenant_id,alert_id,alert_version,event,to_status)
      VALUES($1,$2,99,'RESOLVED','RESOLVED')`, [f.tenantId, anyAlert.id]), 'ACCOUNT_AUTODEBIT_ALERT_EVENT_INVALID');
    // Una ejecución cobrada no justifica una alerta de fallo.
    const ok = (await sql(f, `SELECT x.id, x.mandate_id, x.loan_id, x.account_id, a.branch_id FROM customer_account_autodebit_executions x
      JOIN customer_accounts a ON a.tenant_id=x.tenant_id AND a.id=x.account_id WHERE x.tenant_id=$1 AND x.status='SUCCEEDED' LIMIT 1`,
    [f.tenantId])).rows[0];
    await rejects(sql(f, `INSERT INTO customer_account_autodebit_alerts(id,tenant_id,execution_id,mandate_id,loan_id,account_id,branch_id,
        alert_kind,category,priority,attempts,max_attempts,status,last_event)
      VALUES($1,$2,$3,$4,$5,$6,$7,'RETRIES_EXHAUSTED','BUSINESS','MEDIUM',1,3,'OPEN','RAISED')`,
    [randomUUID(), f.tenantId, ok.id, ok.mandate_id, ok.loan_id, ok.account_id, ok.branch_id]), 'ACCOUNT_AUTODEBIT_ALERT_CONDITION_INVALID');
    await rejects(sql(f, 'TRUNCATE customer_account_autodebit_alert_events'), /ACCOUNT_AUTODEBIT_ALERT_IMMUTABLE|permission denied/);
  });
  await t.test('13 rol runtime real (no dueño): barre y reconoce; no borra alertas ni reescribe su historia', async () => {
    assert.ok(process.env.ACCOUNTS_RUNTIME_DATABASE_URL, 'el harness prepara un runtime real no propietario');
    const rt = await world('runtime', { overdueAlertMinutes: 30 });
    const s = await scenario(rt, '0.00');
    await run(rt, new Date(), 0);
    const runtime = new pg.Client({ connectionString: process.env.ACCOUNTS_RUNTIME_DATABASE_URL });
    await runtime.connect();
    try {
      const role = (await runtime.query(`SELECT rolsuper OR rolbypassrls AS privileged FROM pg_roles WHERE rolname=current_user`)).rows[0];
      assert.equal(role.privileged, false);
      await runtime.query('BEGIN');
      await runtime.query(`SELECT set_config('app.tenant_id',$1,true)`, [rt.f.tenantId]);
      const result = await alerts.scanAutoDebitAlerts(runtime, rt.f.tenantId, minutesLater(40));
      assert.equal(result.raised, 1);
      const [row] = (await runtime.query(`SELECT id, version FROM customer_account_autodebit_alerts WHERE mandate_id=$1`, [s.mandate.id])).rows;
      await runtime.query(`UPDATE customer_account_autodebit_alerts SET last_event='ACKNOWLEDGED', last_actor_id=$2, last_note='Visto',
        version=version+1 WHERE id=$1`, [row.id, rt.manager]);
      await runtime.query('COMMIT');
      for (const statement of [`DELETE FROM customer_account_autodebit_alerts WHERE id='${row.id}'`,
        `UPDATE customer_account_autodebit_alert_events SET note='x' WHERE alert_id='${row.id}'`,
        `DELETE FROM customer_account_autodebit_alert_events WHERE alert_id='${row.id}'`,
        'TRUNCATE customer_account_autodebit_alert_events', 'TRUNCATE customer_account_autodebit_alerts']) {
        await runtime.query('BEGIN');
        await runtime.query(`SELECT set_config('app.tenant_id',$1,true)`, [rt.f.tenantId]);
        await assert.rejects(runtime.query(statement), /permission denied/, statement);
        await runtime.query('ROLLBACK');
      }
      // Sin contexto de empresa, el runtime no ve alertas ni historia.
      assert.equal((await runtime.query('SELECT count(*)::int AS n FROM customer_account_autodebit_alerts')).rows[0].n, 0);
      assert.equal((await runtime.query('SELECT count(*)::int AS n FROM customer_account_autodebit_alert_events')).rows[0].n, 0);
    } finally { await runtime.end(); }
    const [stored] = await alertsOf(rt, s.mandate.id);
    assert.deepEqual([stored.kind, stored.status], ['OVERDUE_UNPROCESSED', 'ACKNOWLEDGED']);
  });
});

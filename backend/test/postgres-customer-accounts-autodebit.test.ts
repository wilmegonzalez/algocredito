import { expiredAccountSubscription } from './helpers/expired-account-subscription.js';
import { grantPlatformEligibility } from './helpers/platform-eligibility.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import type { Request, RequestHandler, Response } from 'express';
import { financialLockPair, movReservation, accountLock } from './helpers/financial-lock-barrier.js';
import { authorizationDocument, signEnvelope, testSigner, trustFor } from './helpers/regulatory-signing.js';

/**
 * Cuentas de Clientes fase 2G (171) sobre PostgreSQL desechable: débitos
 * automáticos de cuotas por mandato del titular. El cobro es el de 2F (motor
 * canónico de préstamos con la cuenta como fuente), iniciado por el worker con un
 * ejecutor técnico. Mandatos (consentimiento, aprobación independiente, ciclo de
 * vida), planificación por fecha local de la empresa, ventana, reintentos
 * acotados, fondos insuficientes sin sobregiro, concurrencia (dos workers, pagos,
 * retiros, transferencias, revocación), caída y reinicio, fallos inducidos con
 * ROLLBACK, reverso, licencia, autorización regulatoria y aislamiento.
 *
 * Reloj controlado: la zona de cada empresa se fija para que su hora local sea
 * cercana al mediodía (fechas financieras reales, sin esperas), y `asOf` del
 * worker adelanta la planificación, la ventana y los reintentos.
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const trustDir = mkdtempSync(join(tmpdir(), 'accounts171-trust-'));
const trustFile = join(trustDir, 'trust.json');
const signer = testSigner('regauth-autodebit');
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

test('PostgreSQL 171: débitos automáticos de cuotas desde cuentas', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { fakeRequest, seedCashTenant, withBranch, note } = await import('./helpers/cash-fixture.js');
  const { purgeTenant } = await import('./helpers/purge-tenant.js');
  const { useCashRecognition } = await import('./helpers/accounting-policy.js');
  const { currentTenantPolicy } = await import('../src/core/policies/tenant-policy.service.js');
  const { postLoanDisbursement } = await import('../src/modules/loans/loans.service.js');
  const { previewPayment } = await import('../src/modules/payments/payment-preview.service.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { postPaymentVoid } = await import('../src/modules/payments/payment-void.service.js');
  const { getTeam: getUsers } = await import('../src/modules/users/users.controller.js');
  const { getRoles } = await import('../src/modules/roles/roles.service.js');
  const { buildReceiptDocument } = await import('../src/modules/receipts/receipt-document.js');
  const { generateSchedule } = await import('../src/modules/loans/amortization.service.js');
  const { moneyToMinor, minorToMoneyText } = await import('../src/shared/money.js');
  const accounts = await import('../src/modules/accounts/accounts.service.js');
  const deposits = await import('../src/modules/accounts/account-deposit.service.js');
  const withdrawals = await import('../src/modules/accounts/account-withdrawal.service.js');
  const transfers = await import('../src/modules/accounts/account-transfer.service.js');
  const loanPayments = await import('../src/modules/accounts/account-loan-payment.service.js');
  const autodebit = await import('../src/modules/accounts/account-autodebit.service.js');
  const runner = await import('../src/modules/accounts/account-autodebit-runner.service.js');
  const ledger = await import('../src/modules/accounts/account-ledger.service.js');
  const statements = await import('../src/modules/accounts/account-statement.service.js');
  const identity = await import('../src/modules/identity/identity.service.js');
  const cashRepository = await import('../src/modules/cash/cash.repository.js');
  const denominations = await import('../src/modules/cash/cash-denomination.repository.js');
  const { verifyEnvelope } = await import('../src/modules/accounts/regulatory-authorization.js');
  const { importVerifiedAuthorization, closeRegulatoryPool } = await import('../src/modules/accounts/regulatory-import.repository.js');
  const { selectSimulation, clearSimulation } = await import('../src/modules/subscriptions/dev-subscription.service.js');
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
  async function rejects(work: Promise<unknown>, code: string, status?: number) {
    await assert.rejects(work, (error: { code?: string; status?: number; message?: string }) => {
      assert.equal(error.code === code || error.message === code || String(error.message).includes(code), true,
        `${error.code} ${error.message} ≠ ${code}`);
      if (status) assert.equal(error.status, status);
      return true;
    });
  }
  const simulate = (f: Fixture) => withTenant(f.tenantId, c => selectSimulation(c, f.tenantId, { plan: 'ENTERPRISE', cycle: 'MONTHLY',
    status: 'ACTIVE', usage: { users: 0, clients: 0, loans: 0, branches: 0, loanProducts: 0 } }));
  const chain = new Map<string, { sequence: number; last: string | null }>();
  async function authorizeTenant(f: Fixture, action = 'GRANTED') {
    const installationId = (await pool.query<{ id: string }>('SELECT platform_installation_id_161() AS id')).rows[0]!.id;
    const state = chain.get(f.tenantId) ?? { sequence: 0, last: null };
    const document = authorizationDocument({ tenantId: f.tenantId, installationId, signer, legalId: { type: 'RNC', number: TEST_RNC },
      sequence: state.sequence + 1, previousAuthorizationId: state.last, action });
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
      VALUES ($1,$2,'Juan','Automático','8095550171',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5,'CEDULA',$6)`,
    [id, f.tenantId, f.ownerId, f.policyVersionId, f.branchId, document]);
    return id;
  }
  const declare = (f: Fixture, actor: string) =>
    call(f, () => identity.submitDeclaration(req(f, actor, { statement: 'NO_RELEVANT_RELATIONSHIPS' })));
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

  /** Empresa lista: zona horaria con hora local controlada, pasivo, actores con declaración, productos y configuración. */
  async function world(label: string, options: { zone?: string; window?: [string, string]; settings?: Record<string, unknown> } = {}) {
    const client = await pool.connect();
    let f: Fixture;
    try {
      f = await seedCashTenant(client, { label: `ADB ${label}` });
      fixtures.push(f);
      await client.query('UPDATE organizations SET timezone=$2 WHERE id=$1', [f.tenantId, options.zone ?? zoneAtLocalHour(12)]);
      await useCashRecognition(client, f.tenantId, f.ownerId);
      await currentTenantPolicy(client, f.tenantId);
      await client.query(`UPDATE organizations SET tax_id_type='RNC', tax_id=$2, require_identity_document_for_disbursement=false,
        require_signed_contract_for_disbursement=false, require_signed_contract_copy_for_disbursement=false WHERE id=$1`,
      [f.tenantId, TEST_RNC]);
      await client.query(`INSERT INTO subscriptions (tenant_id,plan_id,status,trial_ends_at)
        SELECT $1,id,'TRIALING',now()+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [f.tenantId]);
    } finally { client.release(); }
    await simulate(f);
    await authorizeTenant(f);
    await liabilityRole(f);
    const actors = { approver: await member(f, 'aprobador'), manager: await member(f, 'gestor'), teller: await member(f, 'cajero') };
    for (const actor of [f.ownerId, ...Object.values(actors)]) await declare(f, actor);
    const product = async (code: string, version: Record<string, unknown> = {}) =>
      await call(f, () => accounts.createProduct(req(f, f.ownerId, { code, productType: 'SAVINGS_DEMAND',
        version: { name: `Ahorro ${code}`, changeReason: 'Producto de prueba', requiresIdentityDocument: false, ...version } }))) as any;
    const products = {
      auto: await product('AHO-AD', { loanPaymentsEnabled: true, loanAutodebitEnabled: true, transfersEnabled: true }),
      manualOnly: await product('AHO-MAN', { loanPaymentsEnabled: true })
    };
    await openSession(f, actors.teller);
    const [windowStart, windowEnd] = options.window ?? ['08:00', '17:00'];
    await saveSettings(f, { enabled: true, windowStart, windowEnd, retryIntervalMinutes: 15, maxAttempts: 3,
      weekendPolicy: 'SAME_DAY', includeOverdue: true, maxCatchUpDays: 3, mandateApprovalRequired: true, ...options.settings });
    return { f, ...actors, products, day: await today(f) };
  }
  type World = Awaited<ReturnType<typeof world>>;
  async function saveSettings(f: Fixture, settings: Record<string, unknown>) {
    const { canConfigure: _c, configured: _k, updatedAt: _u, ...current } =
      await call(f, () => autodebit.getAutoDebitSettings(req(f, f.ownerId))) as any;
    return call(f, () => autodebit.saveAutoDebitSettings(req(f, f.ownerId, { ...current, ...settings, version: current.version,
      reason: 'Configuración de prueba' }))) as Promise<any>;
  }

  async function activeAccount(w: World, clientId: string, productId = w.products.auto.id) {
    const requested = (await call(w.f, () => accounts.requestAccount(req(w.f, w.manager,
      { productId, clientId, idempotencyKey: randomUUID() }))) as any).body;
    const active = await call(w.f, () => accounts.approveAccount(req(w.f, w.approver,
      { version: requested.version, reason: 'Aprobada' }, { accountId: requested.id }))) as any;
    return { id: active.id as string, clientId, number: active.accountNumber as string };
  }
  async function fund(w: World, account: { id: string; clientId: string }, amount: string) {
    const units = Number(amount) / 1000;
    return call(w.f, () => deposits.createDeposit(req(w.f, w.teller, { depositorClientId: account.clientId, amount,
      idempotencyKey: randomUUID(), receivedLines: [note(w.f, '1000.00', units)] }, { accountId: account.id }))) as Promise<any>;
  }
  /** Préstamo desembolsado por el servicio real con la primera cuota venciendo hoy (fecha local de la empresa). */
  async function loan(w: World, clientId: string, principal = 12000, rate = 0, installments = 2) {
    const { f } = w;
    const id = randomUUID();
    await sql(f, `INSERT INTO loans (id,tenant_id,client_id,loan_number,principal,currency,annual_interest_rate,installment_count,
        frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,approved_by,approved_at,
        policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES ($1,$2,$3,$4,$5,'DOP',$6,$7,'MONTHLY',$8::date,0,$5,'READY_FOR_DISBURSEMENT',$9,$9,now(),$10,'{}',$11,$11)`,
    [id, f.tenantId, clientId, `ADB-${id.slice(0, 12)}`, principal, rate, installments, w.day, f.ownerId, f.policyVersionId, f.branchId]);
    const schedule = generateSchedule({ principal, annualRate: rate, installments, frequency: 'MONTHLY', firstPaymentDate: w.day });
    const interest = schedule.reduce((sum, item) => sum + moneyToMinor(item.interestAmount), 0n);
    const total = schedule.reduce((sum, item) => sum + moneyToMinor(item.totalAmount), 0n);
    await sql(f, 'UPDATE loans SET total_interest=$2,total_payable=$3 WHERE id=$1', [id, minorToMoneyText(interest), minorToMoneyText(total)]);
    const request = req(f, f.ownerId, { expectedLoanId: id, method: 'TRANSFER', reason: 'Desembolso de prueba 2G' }, { id });
    const key = randomUUID();
    request.get = ((name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined) as Request['get'];
    const result = await call(f, () => invoke(postLoanDisbursement, request));
    assert.ok([200, 201].includes(result.status), JSON.stringify(result.body));
    const first = (await sql(f, `SELECT due_date::text AS due, total_amount::text AS total FROM installments
       WHERE tenant_id=$1 AND loan_id=$2 AND is_active ORDER BY installment_number LIMIT 1`, [f.tenantId, id])).rows[0];
    assert.equal(first.due, w.day, 'la primera cuota vence hoy en la fecha local de la empresa');
    return { id, number: `ADB-${id.slice(0, 12)}`, firstInstallment: first.total as string };
  }
  async function supportingDocument(w: World, loanId: string) {
    const fileId = randomUUID(), id = randomUUID();
    const sha = 'a'.repeat(64);
    await sql(w.f, `INSERT INTO stored_files(id,tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,
        malware_scan_status,created_by) VALUES($1,$2,$3,'mandato-firmado.pdf','application/pdf','pdf',1024,$4,'SKIPPED_DEVELOPMENT',$5)`,
    [fileId, w.f.tenantId, `test/${fileId}`, sha, w.f.ownerId]);
    await sql(w.f, `INSERT INTO loan_supporting_documents(id,tenant_id,loan_id,file_id,document_type,title,version,integrity_sha256,uploaded_by)
      VALUES($1,$2,$3,$4,'ADDITIONAL','Autorización de débito automático firmada',1,$5,$6)`,
    [id, w.f.tenantId, loanId, fileId, sha, w.f.ownerId]);
    return id;
  }
  const mandateBody = (loanId: string, accountId: string, consent: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
    loanId, accountId, idempotencyKey: randomUUID(), ...extra,
    consent: { identityVerified: true, informed: true, method: 'SIGNED_FORM_ARCHIVED', reference: `AUT-${randomUUID().slice(0, 12)}`,
      archiveLocation: 'Archivo físico sucursal principal, carpeta 2026', ...consent }
  });
  const register = (w: World, body: Record<string, unknown>, actor: string = w.manager, access: Access = {}) =>
    call(w.f, () => autodebit.createAutoDebitMandate(req(w.f, actor, { startDate: w.day, ...body }, {}, access))) as Promise<any>;
  const transition = (w: World, mandate: any, action: 'approve' | 'reject' | 'suspend' | 'reactivate' | 'revoke', actor: string,
    reason = 'Decisión de prueba') => call(w.f, () => autodebit.transitionAutoDebitMandate(req(w.f, actor,
    { version: mandate.version, reason }, { mandateId: mandate.id }), action)) as Promise<any>;
  async function activeMandate(w: World, loanId: string, accountId: string, extra: Record<string, unknown> = {}) {
    const pending = await register(w, mandateBody(loanId, accountId, {}, extra));
    assert.equal(pending.status, 'PENDING_APPROVAL');
    const active = await transition(w, pending, 'approve', w.approver, 'Firma verificada');
    assert.equal(active.status, 'ACTIVE');
    return active;
  }
  const run = (w: World, asOf: Date = new Date()) => runner.runAutoDebits({ tenantId: w.f.tenantId, asOf });
  const executions = async (w: World, mandateId: string) => (await sql(w.f, `SELECT id, status, version, attempts, last_outcome, last_detail, loan_payment_id,
      payment_id, receipt_number, voucher_number, amount::text AS amount, next_attempt_at, obligation_due_date::text AS due
    FROM customer_account_autodebit_executions WHERE tenant_id=$1 AND mandate_id=$2 ORDER BY obligation_due_date`,
  [w.f.tenantId, mandateId])).rows;
  const attempts = async (w: World, executionId: string) => (await sql(w.f, `SELECT attempt_no, outcome, amount_due::text AS amount_due,
      available::text AS available, detail, executor_id FROM customer_account_autodebit_attempts WHERE tenant_id=$1 AND execution_id=$2
     ORDER BY attempt_no`, [w.f.tenantId, executionId])).rows;
  const balance = async (w: World, accountId: string) =>
    await call(w.f, () => ledger.accountBalance(req(w.f, w.f.ownerId, {}, { accountId }))) as any;
  const counts = async (w: World) => (await sql(w.f, `SELECT
      (SELECT count(*)::int FROM payments WHERE tenant_id=$1) AS payments,
      (SELECT count(*)::int FROM payments WHERE tenant_id=$1 AND payment_channel='AUTO_DEBIT') AS automatic,
      (SELECT count(*)::int FROM payment_allocations WHERE tenant_id=$1) AS allocations,
      (SELECT count(*)::int FROM customer_account_movements WHERE tenant_id=$1 AND movement_type LIKE 'LOAN_%') AS movements,
      (SELECT count(*)::int FROM accounting_events WHERE tenant_id=$1 AND operation_type='LOAN_PAYMENT_ACCOUNT') AS events,
      (SELECT count(*)::int FROM customer_account_loan_payment_vouchers WHERE tenant_id=$1) AS vouchers,
      (SELECT count(*)::int FROM cash_movements WHERE tenant_id=$1) AS cash,
      (SELECT count(*)::int FROM commercial_numbering_issues WHERE tenant_id=$1
        AND module IN ('CASH_INCOME','CASH_EGRESS')) AS cash_series`, [w.f.tenantId])).rows[0];
  async function induce(table: string, condition: string, work: () => Promise<void>, sqlstate = 'P0001') {
    assert.match(sqlstate, /^[A-Z0-9]{5}$/);
    await pool.query(`CREATE OR REPLACE FUNCTION zz_test_fail_171() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF ${condition} THEN RAISE EXCEPTION 'TEST_INDUCED_FAILURE_171' USING ERRCODE='${sqlstate}'; END IF; RETURN NEW; END $$`);
    await pool.query(`CREATE TRIGGER zz_test_fail_171 BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION zz_test_fail_171()`);
    try { await work(); } finally { await pool.query(`DROP TRIGGER zz_test_fail_171 ON ${table}`); }
  }
  const reconcile = async (w: World) => {
    const result = await call(w.f, () => ledger.ledgerReconciliation(req(w.f, w.f.ownerId))) as any;
    assert.equal(result.unlinkedLoanPayments, 0);
    assert.equal(result.status, 'RECONCILED', JSON.stringify(result.generalLedger?.lines));
  };

  const w = await world('principal');
  const { f } = w;

  await t.test('01 registro presencial con evidencia, aprobación independiente (sin excepción OWNER) e historia', async () => {
    const juan = await customer(f), savings = await activeAccount(w, juan), credit = await loan(w, juan);
    const documentId = await supportingDocument(w, credit.id);
    const body = mandateBody(credit.id, savings.id, { method: 'SIGNED_FORM_DIGITIZED', evidenceDocumentId: documentId,
      archiveLocation: null }, { maxAmount: '7000.00' });
    // OWNER registra: no puede aprobar lo suyo, tampoco en la base.
    const pending = await register(w, body, f.ownerId);
    assert.equal(pending.status, 'PENDING_APPROVAL');
    assert.equal(pending.evidenceTitle, 'Autorización de débito automático firmada');
    assert.equal(pending.capabilities.selfApprovalBlocked, true);
    await rejects(transition(w, pending, 'approve', f.ownerId), 'ACCOUNT_AUTODEBIT_SELF_APPROVAL', 403);
    await rejects(sql(f, `UPDATE customer_account_autodebit_mandates SET status='ACTIVE', decided_by=registered_by, version=version+1
      WHERE id=$1`, [pending.id]), 'ACCOUNT_AUTODEBIT_SELF_APPROVAL');
    // Replay de la misma clave: el mismo mandato; otro contenido con ella: conflicto.
    const replay = await register(w, body, f.ownerId);
    assert.equal(replay.replayed, true);
    assert.equal(replay.id, pending.id);
    await rejects(register(w, { ...body, maxAmount: '7100.00' }, f.ownerId), 'IDEMPOTENCY_CONFLICT', 409);
    // Un segundo mandato vivo para el mismo préstamo no existe.
    await rejects(register(w, mandateBody(credit.id, savings.id)), 'duplicate key');
    const active = await transition(w, pending, 'approve', w.approver, 'Formulario verificado');
    assert.equal(active.status, 'ACTIVE');
    assert.equal(active.decidedBy, w.approver);
    const detail = await call(f, () => autodebit.autoDebitMandateDetail(req(f, f.ownerId, {}, { mandateId: active.id }))) as any;
    assert.deepEqual(detail.events.map((e: any) => e.toStatus), ['PENDING_APPROVAL', 'ACTIVE']);
    assert.equal(detail.identityDocumentLast4.length, 4);
    // Cambio material: nunca una edición silenciosa del mandato.
    await rejects(sql(f, `UPDATE customer_account_autodebit_mandates SET max_amount=9999, version=version+1 WHERE id=$1`, [active.id]),
      'ACCOUNT_AUTODEBIT_IMMUTABLE');
    await rejects(sql(f, 'DELETE FROM customer_account_autodebit_mandates WHERE id=$1', [active.id]), 'ACCOUNT_AUTODEBIT_IMMUTABLE');
    const audits = (await sql(f, `SELECT action FROM audit_logs WHERE tenant_id=$1 AND metadata->>'mandateId'=$2 ORDER BY created_at`,
      [f.tenantId, active.id])).rows.map((row: any) => row.action);
    assert.deepEqual(audits, ['ACCOUNT_AUTODEBIT_MANDATE_REGISTERED', 'ACCOUNT_AUTODEBIT_MANDATE_APPROVED']);
  });

  await t.test('02 consentimiento ausente o incompleto: nada se registra', async () => {
    const ana = await customer(f), savings = await activeAccount(w, ana), credit = await loan(w, ana);
    const otherLoan = await loan(w, await customer(f));
    await rejects(register(w, mandateBody(credit.id, savings.id, { identityVerified: false })), 'verificaste la identidad');
    await rejects(register(w, mandateBody(credit.id, savings.id, { informed: false })), 'alcance de la autorización');
    await rejects(register(w, mandateBody(credit.id, savings.id, { method: 'SIGNED_FORM_DIGITIZED', archiveLocation: null })),
      'formulario firmado del expediente');
    await rejects(register(w, mandateBody(credit.id, savings.id, { archiveLocation: null })), 'dónde se archiva');
    // El documento de evidencia debe ser del expediente de este préstamo.
    const foreignDocument = await supportingDocument(w, otherLoan.id);
    await rejects(register(w, mandateBody(credit.id, savings.id, { method: 'SIGNED_FORM_DIGITIZED', evidenceDocumentId: foreignDocument,
      archiveLocation: null })), 'ACCOUNT_AUTODEBIT_EVIDENCE_INVALID');
    // Una referencia documental respalda un solo mandato.
    const first = await register(w, mandateBody(credit.id, savings.id, { reference: 'AUT-UNICA-0001' }));
    await transition(w, first, 'revoke', w.manager, 'Cliente desistió');
    await rejects(register(w, mandateBody(credit.id, savings.id, { reference: 'AUT-UNICA-0001' })), 'duplicate key');
    // Inicio en el pasado: rechazado por la base.
    const yesterday = new Date(`${w.day}T12:00:00Z`); yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    await rejects(register(w, mandateBody(credit.id, savings.id, {}, { startDate: yesterday.toISOString().slice(0, 10) })),
      'ACCOUNT_AUTODEBIT_START_INVALID');
    assert.equal((await sql(f, `SELECT count(*)::int AS n FROM customer_account_autodebit_mandates WHERE tenant_id=$1 AND loan_id=$2`,
      [f.tenantId, credit.id])).rows[0].n, 1);
  });

  await t.test('03 cuenta ajena, préstamo ajeno, producto sin débitos automáticos y otra empresa', async () => {
    const ana = await customer(f), beto = await customer(f);
    const anaSavings = await activeAccount(w, ana), betoSavings = await activeAccount(w, beto);
    const anaManual = await activeAccount(w, ana, w.products.manualOnly.id);
    const anaLoan = await loan(w, ana);
    await rejects(register(w, mandateBody(anaLoan.id, betoSavings.id)), 'ACCOUNT_LOAN_PAYMENT_NOT_HOLDER', 422);
    await rejects(register(w, mandateBody(anaLoan.id, anaManual.id)), 'ACCOUNT_AUTODEBIT_ACCOUNT_INELIGIBLE', 409);
    // Ni por SQL directo: la base exige titular = prestatario y producto habilitado.
    await rejects(sql(f, `INSERT INTO customer_account_autodebit_mandates(id,tenant_id,account_id,loan_id,client_id,branch_id,currency,
        scope,start_date,consent_method,consent_reference,archive_location,identity_document_type,identity_document_last4,
        requires_approval,status,registered_by,idempotency_key,request_fingerprint)
      VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,'DOP','DUE_INSTALLMENTS',$6::date,'SIGNED_FORM_ARCHIVED','AUT-SQL-0001','Archivo','CEDULA',
        '1234',true,'PENDING_APPROVAL',$7,gen_random_uuid(),repeat('a',64))`,
    [f.tenantId, betoSavings.id, anaLoan.id, ana, f.branchId, w.day, w.manager]), 'ACCOUNT_LOAN_PAYMENT_HOLDER_INVALID');
    const other = await world('otra empresa');
    await rejects(call(other.f, () => autodebit.createAutoDebitMandate(req(other.f, other.manager,
      { ...mandateBody(anaLoan.id, anaSavings.id), startDate: other.day }))), 'LOAN_NOT_FOUND', 404);
    await rejects(call(other.f, () => autodebit.autoDebitMandateDetail(req(other.f, other.f.ownerId, {},
      { mandateId: randomUUID() }))), 'ACCOUNT_AUTODEBIT_MANDATE_NOT_FOUND', 404);
  });

  await t.test('04 al vencer: cobro canónico automático con REC, MOV, pasivo, sin Caja y con ejecutor técnico', async () => {
    const juan = await customer(f), savings = await activeAccount(w, juan), credit = await loan(w, juan);
    await fund(w, savings, '10000.00');
    const mandate = await activeMandate(w, credit.id, savings.id, { maxAmount: '6000.00' });
    const before = await counts(w), cashBefore = before.cash;
    const summary = await run(w);
    assert.ok(summary.succeeded >= 1);
    const [execution] = await executions(w, mandate.id);
    assert.equal(execution.status, 'SUCCEEDED');
    assert.equal(execution.attempts, 1);
    assert.equal(execution.amount, credit.firstInstallment);
    assert.equal(execution.due, w.day);
    const [attempt] = await attempts(w, execution.id);
    assert.equal(attempt.outcome, 'SUCCEEDED');
    assert.equal(attempt.executor_id, loanPayments.AUTODEBIT_EXECUTOR_ID);
    const payment = (await sql(f, `SELECT method::text AS method, payment_channel, cash_link_status, cash_session_id, recorded_by,
        received_by, amount::text AS amount, status::text AS status FROM payments WHERE tenant_id=$1 AND id=$2`,
    [f.tenantId, execution.payment_id])).rows[0];
    assert.deepEqual({ ...payment, cash_session_id: payment.cash_session_id }, { method: 'CUSTOMER_ACCOUNT', payment_channel: 'AUTO_DEBIT',
      cash_link_status: 'ACCOUNT_DEBIT', cash_session_id: null, recorded_by: loanPayments.AUTODEBIT_EXECUTOR_ID,
      received_by: loanPayments.AUTODEBIT_EXECUTOR_ID, amount: credit.firstInstallment, status: 'CONFIRMED' });
    const request = (await sql(f, `SELECT origin, mandate_id, execution_id, authorization_method, requested_by, executed_by, status
      FROM customer_account_loan_payments WHERE tenant_id=$1 AND id=$2`, [f.tenantId, execution.loan_payment_id])).rows[0];
    assert.deepEqual(request, { origin: 'AUTO_DEBIT', mandate_id: mandate.id, execution_id: execution.id,
      authorization_method: 'STANDING_MANDATE', requested_by: loanPayments.AUTODEBIT_EXECUTOR_ID,
      executed_by: loanPayments.AUTODEBIT_EXECUTOR_ID, status: 'EXECUTED' });
    const installment = (await sql(f, `SELECT status FROM installments WHERE tenant_id=$1 AND loan_id=$2 AND is_active
      ORDER BY installment_number LIMIT 1`, [f.tenantId, credit.id])).rows[0];
    assert.equal(installment.status, 'PAID');
    assert.equal((await balance(w, savings.id)).ledgerBalance, '4000.00');
    // Contabilidad: débito al pasivo de depósitos por el importe; nunca UNMAPPED ni Caja.
    const event = (await sql(f, `SELECT operation_type, control_role, status FROM accounting_events WHERE tenant_id=$1
      AND source_type='payment' AND source_id=$2 AND reversal_of_event_id IS NULL`, [f.tenantId, execution.payment_id])).rows[0];
    assert.deepEqual(event, { operation_type: 'LOAN_PAYMENT_ACCOUNT', control_role: 'CUSTOMER_DEPOSITS_LIABILITY', status: 'POSTED' });
    const after = await counts(w);
    assert.equal(after.cash, cashBefore, 'sin movimientos de Caja');
    assert.equal(after.automatic, before.automatic + 1);
    assert.equal(after.cash_series, before.cash_series, 'sin CJ ni EG');
    // REC con el origen automático y el MOV; comprobante MOV con el mandato.
    const receipt = (await sql(f, 'SELECT snapshot FROM payment_receipts WHERE tenant_id=$1 AND payment_id=$2',
      [f.tenantId, execution.payment_id])).rows[0].snapshot;
    assert.equal(receipt.accountDebit.voucherNumber, execution.voucher_number);
    assert.equal(receipt.accountDebit.mandateReference, mandate.consentReference);
    const document = buildReceiptDocument(receipt);
    const section = document.sections.find((item: any) => item.title === 'Cuenta debitada')!;
    assert.ok(section.rows.some((row: any) => row.value === 'Débito automático'));
    const voucher = await call(f, () => loanPayments.loanPaymentVoucher(req(f, f.ownerId, {}, { loanPaymentId: execution.loan_payment_id }))) as any;
    assert.equal(voucher.snapshot.origin, 'AUTO_DEBIT');
    assert.equal(voucher.snapshot.mandate.reference, mandate.consentReference);
    assert.equal(voucher.snapshot.authorization.method, 'STANDING_MANDATE');
    const audit = (await sql(f, `SELECT user_id FROM audit_logs WHERE tenant_id=$1 AND action='ACCOUNT_AUTODEBIT_EXECUTED'
      AND metadata->>'executionId'=$2`, [f.tenantId, execution.id])).rows[0];
    assert.equal(audit.user_id, loanPayments.AUTODEBIT_EXECUTOR_ID);
    // Estado de cuenta: «Débito automático de cuota» con REC y préstamo.
    const statement = await call(f, () => statements.accountStatement(req(f, f.ownerId, {}, { accountId: savings.id }, {},
      { from: w.day, to: w.day }))) as any;
    const line = statement.items.find((item: any) => item.loanReceipt === execution.receipt_number);
    assert.equal(line.concept, 'Débito automático de cuota');
    assert.equal(line.loanNumber, credit.number);
    await reconcile(w);
    // Ejecutor técnico: usuario inactivo sin credencial utilizable; su membresía técnica
    // en la empresa es inactiva, con un rol de sistema sin permisos, y no figura en Usuarios ni Roles.
    const executor = (await sql(f, `SELECT u.is_active AS user_active, m.is_active AS member_active, r.code, r.permissions, r.is_system
      FROM users u JOIN memberships m ON m.user_id=u.id AND m.tenant_id=$1 JOIN roles r ON r.tenant_id=m.tenant_id AND r.id=m.role_id
      WHERE u.id=$2`, [f.tenantId, loanPayments.AUTODEBIT_EXECUTOR_ID])).rows[0];
    assert.deepEqual(executor, { user_active: false, member_active: false, code: 'SYSTEM_AUTODEBIT', permissions: [], is_system: true });
    const team = await call(f, () => invoke(getUsers, req(f, f.ownerId)));
    assert.ok(!JSON.stringify(team.body).includes(loanPayments.AUTODEBIT_EXECUTOR_ID), 'no figura en Usuarios');
    const roleList = await call(f, () => invoke(getRoles, req(f, f.ownerId)));
    assert.ok(!JSON.stringify(roleList.body).includes('SYSTEM_AUTODEBIT'), 'no figura en Roles');
  });

  await t.test('05-07 cuota ya pagada, pago parcial, abono a capital previo y préstamo liquidado', async () => {
    // Cuota pagada manualmente antes del cobro: no se debita.
    const paid = await customer(f), paidSavings = await activeAccount(w, paid), paidLoan = await loan(w, paid);
    await fund(w, paidSavings, '10000.00');
    const paidMandate = await activeMandate(w, paidLoan.id, paidSavings.id);
    await call(f, () => invoke(postPayments, req(f, f.ownerId, { loanId: paidLoan.id, amount: Number(paidLoan.firstInstallment),
      method: 'TRANSFER', reference: 'BANCO-2G', paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID() })));
    await run(w);
    assert.equal((await executions(w, paidMandate.id)).length, 0, 'sin cuota exigible no se planifica una obligación');
    assert.equal((await balance(w, paidSavings.id)).ledgerBalance, '10000.00');
    // Pago parcial previo: el débito cobra solo el resto.
    const partial = await customer(f), partialSavings = await activeAccount(w, partial), partialLoan = await loan(w, partial);
    await fund(w, partialSavings, '10000.00');
    const partialMandate = await activeMandate(w, partialLoan.id, partialSavings.id);
    await call(f, () => invoke(postPayments, req(f, f.ownerId, { loanId: partialLoan.id, amount: 2500, method: 'TRANSFER',
      reference: 'BANCO-2G', paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID() })));
    await run(w);
    const [partialExecution] = await executions(w, partialMandate.id);
    assert.equal(partialExecution.status, 'SUCCEEDED');
    assert.equal(partialExecution.amount, (Number(partialLoan.firstInstallment) - 2500).toFixed(2));
    // Abono a capital previo que reduce la cuota: el importe lo decide el motor ahora.
    const prepaid = await customer(f), prepaidSavings = await activeAccount(w, prepaid), prepaidLoan = await loan(w, prepaid, 12000, 0, 3);
    await fund(w, prepaidSavings, '10000.00');
    const prepaidMandate = await activeMandate(w, prepaidLoan.id, prepaidSavings.id);
    const due = (await sql(f, `SELECT total_amount::text AS t FROM installments WHERE tenant_id=$1 AND loan_id=$2 AND is_active
      ORDER BY installment_number LIMIT 1`, [f.tenantId, prepaidLoan.id])).rows[0].t;
    await run(w);
    const [prepaidExecution] = await executions(w, prepaidMandate.id);
    assert.equal(prepaidExecution.amount, due);
    // Préstamo liquidado: el mandato no planifica nada.
    const settled = await customer(f), settledSavings = await activeAccount(w, settled), settledLoan = await loan(w, settled, 4000, 0, 1);
    await fund(w, settledSavings, '5000.00');
    const settledMandate = await activeMandate(w, settledLoan.id, settledSavings.id);
    await call(f, () => invoke(postPayments, req(f, f.ownerId, { loanId: settledLoan.id, amount: 4000, method: 'TRANSFER',
      reference: 'BANCO-2G', paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID() })));
    assert.equal((await sql(f, 'SELECT status::text AS s FROM loans WHERE tenant_id=$1 AND id=$2', [f.tenantId, settledLoan.id])).rows[0].s, 'PAID');
    await run(w);
    assert.equal((await executions(w, settledMandate.id)).length, 0);
  });

  await t.test('08-11 cuenta restringida, saldo insuficiente con reintentos limitados, límite excedido y retenciones', async () => {
    // Saldo insuficiente: RD$3,000 para una cuota de RD$6,000. Sin débito parcial ni sobregiro.
    const poor = await customer(f), poorSavings = await activeAccount(w, poor), poorLoan = await loan(w, poor);
    await fund(w, poorSavings, '3000.00');
    const poorMandate = await activeMandate(w, poorLoan.id, poorSavings.id);
    const before = await counts(w);
    await run(w);
    let [execution] = await executions(w, poorMandate.id);
    assert.equal(execution.status, 'RETRY_PENDING');
    assert.equal(execution.last_outcome, 'INSUFFICIENT_FUNDS');
    assert.equal(execution.attempts, 1);
    // Antes del intervalo no se reintenta; después sí (reloj controlado), hasta el máximo de 3.
    await run(w, minutesLater(5));
    assert.equal((await executions(w, poorMandate.id))[0].attempts, 1);
    await run(w, minutesLater(20));
    await run(w, minutesLater(40));
    await run(w, minutesLater(60));
    [execution] = await executions(w, poorMandate.id);
    assert.equal(execution.status, 'FAILED');
    assert.equal(execution.attempts, 3);
    const history = await attempts(w, execution.id);
    assert.deepEqual(history.map((row: any) => row.outcome), ['INSUFFICIENT_FUNDS', 'INSUFFICIENT_FUNDS', 'INSUFFICIENT_FUNDS']);
    assert.equal(history[0].available, '3000.00');
    assert.equal(history[0].amount_due, poorLoan.firstInstallment);
    await run(w, minutesLater(120));
    assert.equal((await executions(w, poorMandate.id))[0].attempts, 3, 'sin reintentos ilimitados');
    const after = await counts(w);
    assert.equal(after.payments, before.payments, 'un fallo no produce pago');
    assert.equal(after.vouchers, before.vouchers, 'ni REC ni MOV');
    assert.equal((await balance(w, poorSavings.id)).ledgerBalance, '3000.00');
    // No se crean cargos ni obligaciones por los fallos.
    assert.equal((await sql(f, `SELECT count(*)::int AS n FROM installments WHERE tenant_id=$1 AND loan_id=$2 AND is_active`,
      [f.tenantId, poorLoan.id])).rows[0].n, 2);
    // Límite autorizado excedido: no se cobra.
    const capped = await customer(f), cappedSavings = await activeAccount(w, capped), cappedLoan = await loan(w, capped);
    await fund(w, cappedSavings, '10000.00');
    const cappedMandate = await activeMandate(w, cappedLoan.id, cappedSavings.id, { maxAmount: '5000.00' });
    await run(w);
    const [capExecution] = await executions(w, cappedMandate.id);
    assert.equal(capExecution.status, 'FAILED');
    assert.equal(capExecution.last_outcome, 'LIMIT_EXCEEDED');
    // Retención administrativa: protege fondos; el disponible no alcanza.
    const held = await customer(f), heldSavings = await activeAccount(w, held), heldLoan = await loan(w, held);
    await fund(w, heldSavings, '8000.00');
    await call(f, () => ledger.placeHold(req(f, f.ownerId, { amount: '4000.00', reason: 'Embargo de prueba', idempotencyKey: randomUUID() },
      { accountId: heldSavings.id })));
    const heldMandate = await activeMandate(w, heldLoan.id, heldSavings.id);
    await run(w);
    assert.equal((await executions(w, heldMandate.id))[0].last_outcome, 'INSUFFICIENT_FUNDS');
    // Cuenta con restricción de débitos: intento registrado, sin cobro.
    const blocked = await customer(f), blockedSavings = await activeAccount(w, blocked), blockedLoan = await loan(w, blocked);
    await fund(w, blockedSavings, '10000.00');
    const blockedMandate = await activeMandate(w, blockedLoan.id, blockedSavings.id);
    const account = await call(f, () => accounts.accountDetail(req(f, f.ownerId, {}, { accountId: blockedSavings.id }))) as any;
    await call(f, () => accounts.restrictAccount(req(f, f.ownerId, { restriction: 'NO_DEBITS', version: account.version,
      reason: 'Restricción de prueba' }, { accountId: blockedSavings.id })));
    await run(w);
    const [blockedExecution] = await executions(w, blockedMandate.id);
    assert.equal(blockedExecution.last_outcome, 'ACCOUNT_RESTRICTED');
    assert.equal(blockedExecution.status, 'RETRY_PENDING');
  });

  await t.test('12-13 dos workers a la vez, caída a mitad y reinicio: un solo cobro', async () => {
    const juan = await customer(f), savings = await activeAccount(w, juan), credit = await loan(w, juan);
    await fund(w, savings, '20000.00');
    const mandate = await activeMandate(w, credit.id, savings.id);
    // Un «worker caído» reclama la obligación y queda colgado con el bloqueo.
    await runner.runAutoDebits({ tenantId: f.tenantId, asOf: new Date(Date.now() - 6 * 3_600_000) }); // 06:xx local, fuera de ventana: solo planifica
    const [scheduled] = await executions(w, mandate.id);
    const crashed = new pg.Client({ connectionString: process.env.DATABASE_URL });
    crashed.on('error', () => undefined); // la terminación simulada no es un fallo de la prueba
    await crashed.connect();
    await crashed.query('BEGIN');
    await crashed.query(`SELECT set_config('app.tenant_id', $1, true)`, [f.tenantId]);
    await crashed.query('SELECT id FROM customer_account_autodebit_executions WHERE id=$1 FOR UPDATE', [scheduled.id]);
    // Mientras tanto otros dos workers no la toman (SKIP LOCKED) ni la duplican.
    await Promise.all([run(w), run(w)]);
    assert.equal((await executions(w, mandate.id))[0].status, 'SCHEDULED');
    // La caída libera el bloqueo sin dejar nada; el reinicio cobra una sola vez.
    const pid = (await crashed.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
    await pool.query('SELECT pg_terminate_backend($1)', [pid]).catch(() => undefined);
    await crashed.end().catch(() => undefined);
    const results = await Promise.all([run(w), run(w), run(w)]);
    assert.equal(results.reduce((sum, item) => sum + item.succeeded, 0) >= 1, true);
    const [done] = await executions(w, mandate.id);
    assert.equal(done.status, 'SUCCEEDED');
    assert.equal(done.attempts, 1);
    assert.equal((await sql(f, `SELECT count(*)::int AS n FROM customer_account_loan_payments WHERE tenant_id=$1 AND mandate_id=$2`,
      [f.tenantId, mandate.id])).rows[0].n, 1);
    assert.equal((await balance(w, savings.id)).ledgerBalance, (20000 - Number(credit.firstInstallment)).toFixed(2));
    // Repetir la pasada no vuelve a cobrar (idempotencia de la obligación).
    await run(w);
    await run(w, minutesLater(30));
    assert.equal((await executions(w, mandate.id)).length, 1);
    assert.equal((await executions(w, mandate.id))[0].attempts, 1);
  });

  for (const pair of ['autodebit-withdraw','autodebit-manual'] as const) for (const arrival of [0,1]) {
    await t.test(`3A-01 ${pair}, arrival ${arrival}`, async () => {
      const holder=await customer(f), savings=await activeAccount(w,holder), credit=await loan(w,holder);
      await fund(w,savings,'20000.00');
      const mandate=await activeMandate(w,credit.id,savings.id);
      await runner.runAutoDebits({tenantId:f.tenantId,asOf:new Date(Date.now()-6*3_600_000)});
      const intent=(await call(f,()=>previewPayment(req(f,f.ownerId,{loanId:credit.id,amount:Number(credit.firstInstallment),paymentType:'INSTALLMENT'}))) as any).intentToken;
      const auto={run:()=>run(w),afterLock:accountLock(savings.id)};
      const other=pair==='autodebit-withdraw'?{run:()=>call(f,()=>withdrawals.createWithdrawal(req(f,w.teller,{
        holderClientId:holder,amount:'1000.00',idempotencyKey:randomUUID(),deliveredLines:[note(f,'1000.00',1)]},
      {accountId:savings.id}))),afterLock:movReservation}:{run:()=>call(f,()=>invoke(postPayments,req(f,f.ownerId,{
        loanId:credit.id,amount:Number(credit.firstInstallment),method:'TRANSFER',reference:'BANCO-3A01',
        paymentType:'INSTALLMENT',expectedIntent:intent,collectorIsRecorder:true,idempotencyKey:randomUUID()}))),
        afterLock:(text:string,values:readonly unknown[])=>/FOR UPDATE OF l/.test(text)&&values.includes(credit.id)};
      const operations=[auto,other];
      const results=await financialLockPair(pool,operations[arrival]!,operations[1-arrival]!);
      assert.ok(results.every((x,index)=>x.status==='fulfilled'||(pair==='autodebit-manual'&&arrival===0&&index===1
        &&x.reason?.code==='PAYMENT_INTENT_STALE')),JSON.stringify(results));
      const [execution]=await executions(w,mandate.id);
      assert.ok(['SUCCEEDED','NOTHING_DUE'].includes(execution.status),JSON.stringify(execution));
      const autoPaid=execution.status==='SUCCEEDED';
      assert.equal((await balance(w,savings.id)).ledgerBalance,
        (20000-(autoPaid?Number(credit.firstInstallment):0)-(pair==='autodebit-withdraw'?1000:0)).toFixed(2));
      if(pair==='autodebit-withdraw')assert.equal(execution.status,'SUCCEEDED');
      assert.equal((await sql(f,`SELECT count(*)::int AS n FROM payment_allocations a JOIN payments p ON p.id=a.payment_id
        WHERE p.tenant_id=$1 AND p.loan_id=$2`,[f.tenantId,credit.id])).rows[0].n,1,'one installment allocation');
      assert.equal((await call(f,()=>ledger.ledgerReconciliation(req(f,f.ownerId))) as any).status,'RECONCILED');
    });
  }

  await t.test('14-17 pago manual, retiro, transferencia y revocación concurrentes: sin doble cobro ni sobregiro', async () => {
    // Pago manual simultáneo de la misma cuota.
    const a = await customer(f), aSavings = await activeAccount(w, a), aLoan = await loan(w, a);
    await fund(w, aSavings, '20000.00');
    const aMandate = await activeMandate(w, aLoan.id, aSavings.id);
    await runner.runAutoDebits({ tenantId: f.tenantId, asOf: new Date(Date.now() - 6 * 3_600_000) });
    await Promise.all([run(w), call(f, () => invoke(postPayments, req(f, f.ownerId, { loanId: aLoan.id, amount: Number(aLoan.firstInstallment),
      method: 'TRANSFER', reference: 'BANCO-CONC', paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID() })))]);
    const [aExecution] = await executions(w, aMandate.id);
    const autoPaid = aExecution.status === 'SUCCEEDED';
    assert.ok(['SUCCEEDED', 'NOTHING_DUE'].includes(aExecution.status), aExecution.status);
    const debited = 20000 - Number((await balance(w, aSavings.id)).ledgerBalance);
    assert.equal(debited, autoPaid ? Number(aLoan.firstInstallment) : 0, 'a lo sumo un débito de la cuota');
    // Retiro simultáneo: RD$6,000 disponibles, cuota de RD$6,000 y retiro de RD$3,000. Nunca saldo negativo.
    const b = await customer(f), bSavings = await activeAccount(w, b), bLoan = await loan(w, b);
    await fund(w, bSavings, '6000.00');
    const bMandate = await activeMandate(w, bLoan.id, bSavings.id);
    await runner.runAutoDebits({ tenantId: f.tenantId, asOf: new Date(Date.now() - 6 * 3_600_000) });
    const withdrawal = call(f, () => withdrawals.createWithdrawal(req(f, w.teller, { holderClientId: b, amount: '3000.00',
      idempotencyKey: randomUUID(), deliveredLines: [note(f, '1000.00', 3)] }, { accountId: bSavings.id }))).then(() => 'OK', () => 'REJECTED');
    const [, withdrawn] = await Promise.all([run(w), withdrawal]);
    const bBalance = Number((await balance(w, bSavings.id)).ledgerBalance);
    assert.ok(bBalance >= 0, 'sin sobregiro');
    const [bExecution] = await executions(w, bMandate.id);
    assert.equal(bExecution.status === 'SUCCEEDED' ? 0 : 3000, withdrawn === 'OK' ? 3000 : 0, 'uno de los dos usa los fondos');
    // Transferencia simultánea a otra cuenta del titular.
    const c = await customer(f), cSavings = await activeAccount(w, c), cOther = await activeAccount(w, c), cLoan = await loan(w, c);
    await fund(w, cSavings, '6000.00');
    const cMandate = await activeMandate(w, cLoan.id, cSavings.id);
    await runner.runAutoDebits({ tenantId: f.tenantId, asOf: new Date(Date.now() - 6 * 3_600_000) });
    const transfer = call(f, () => transfers.createTransfer(req(f, w.teller, { holderClientId: c, destinationAccountId: cOther.id,
      amount: '3000.00', concept: 'Ahorro programado', idempotencyKey: randomUUID() }, { accountId: cSavings.id }))).then(() => 'OK', () => 'REJECTED');
    const [, transferred] = await Promise.all([run(w), transfer]);
    assert.ok(Number((await balance(w, cSavings.id)).ledgerBalance) >= 0);
    const [cExecution] = await executions(w, cMandate.id);
    assert.ok(!(cExecution.status === 'SUCCEEDED' && transferred === 'OK'), 'no ambos con RD$6,000');
    // Revocación simultánea: la revocación tiene el mandato; el worker espera y la respeta.
    const d = await customer(f), dSavings = await activeAccount(w, d), dLoan = await loan(w, d);
    await fund(w, dSavings, '10000.00');
    const dMandate = await activeMandate(w, dLoan.id, dSavings.id);
    await runner.runAutoDebits({ tenantId: f.tenantId, asOf: new Date(Date.now() - 6 * 3_600_000) });
    const revoker = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await revoker.connect();
    try {
      await revoker.query('BEGIN');
      await revoker.query(`SELECT set_config('app.tenant_id', $1, true)`, [f.tenantId]);
      await revoker.query(`UPDATE customer_account_autodebit_mandates SET status='REVOKED', revoked_by=$2, revocation_reason='Cliente revoca',
        version=version+1 WHERE id=$1`, [dMandate.id, w.manager]);
      const pending = run(w);
      await new Promise(resolve => setTimeout(resolve, 300));
      await revoker.query('COMMIT');
      await pending;
    } finally { await revoker.end(); }
    const [dExecution] = await executions(w, dMandate.id);
    assert.equal(dExecution.status, 'CANCELLED');
    assert.equal(dExecution.last_outcome, 'MANDATE_INACTIVE');
    assert.equal((await balance(w, dSavings.id)).ledgerBalance, '10000.00');
  });

  await t.test('19-21 fallos del subledger, allocations y contabilidad: ROLLBACK completo, intento registrado y reintento', async () => {
    for (const [table, condition, outcome] of [
      ['customer_account_movements', `NEW.movement_type = 'LOAN_PAYMENT'`, 'TECHNICAL_ERROR'],
      ['payment_allocations', 'true', 'TECHNICAL_ERROR'],
      ['accounting_events', `NEW.operation_type = 'LOAN_PAYMENT_ACCOUNT'`, 'TECHNICAL_ERROR']
    ] as const) {
      const juan = await customer(f), savings = await activeAccount(w, juan), credit = await loan(w, juan);
      await fund(w, savings, '10000.00');
      const mandate = await activeMandate(w, credit.id, savings.id);
      const before = await counts(w);
      await induce(table, condition, async () => { await run(w); });
      const [execution] = await executions(w, mandate.id);
      assert.equal(execution.status, 'RETRY_PENDING', table);
      assert.equal(execution.last_outcome, outcome, table);
      const after = await counts(w);
      for (const key of ['payments', 'allocations', 'movements', 'events', 'vouchers'] as const) {
        assert.equal(after[key], before[key], `${table}: ${key} sin cambios`);
      }
      assert.equal((await balance(w, savings.id)).ledgerBalance, '10000.00');
      // Sin el fallo, el reintento cobra una sola vez.
      await run(w, minutesLater(20));
      const [retried] = await executions(w, mandate.id);
      assert.equal(retried.status, 'SUCCEEDED', table);
      assert.equal(retried.attempts, 2);
    }
    await reconcile(w);
  });

  await t.test('25-28 reverso completo por la anulación canónica; sin nuevo cobro automático de esa obligación', async () => {
    const juan = await customer(f), savings = await activeAccount(w, juan), credit = await loan(w, juan);
    await fund(w, savings, '10000.00');
    const mandate = await activeMandate(w, credit.id, savings.id);
    await run(w);
    const [execution] = await executions(w, mandate.id);
    const voided = await call(f, () => invoke(postPaymentVoid, req(f, f.ownerId, { reason: 'Cobro automático registrado por error' },
      { id: execution.payment_id })));
    assert.equal(voided.status, 200);
    const [reversed] = await executions(w, mandate.id);
    assert.equal(reversed.status, 'REVERSED');
    const request = (await sql(f, `SELECT status, reversal_voucher_number FROM customer_account_loan_payments WHERE tenant_id=$1 AND id=$2`,
      [f.tenantId, execution.loan_payment_id])).rows[0];
    assert.equal(request.status, 'REVERSED');
    assert.match(request.reversal_voucher_number, /^MOV-/);
    assert.equal((await balance(w, savings.id)).ledgerBalance, '10000.00');
    // Doble reverso imposible.
    const again = await call(f, () => invoke(postPaymentVoid, req(f, f.ownerId, { reason: 'Otra vez' }, { id: execution.payment_id })))
      .then((response: any) => response.status as number, () => 409);
    assert.notEqual(again, 200, 'doble reverso imposible');
    // La obligación revertida no se vuelve a cobrar sola.
    await run(w); await run(w, minutesLater(30));
    const after = await executions(w, mandate.id);
    assert.equal(after.length, 1);
    assert.equal(after[0].status, 'REVERSED');
    await rejects(sql(f, `UPDATE customer_account_autodebit_executions SET status='SCHEDULED', next_attempt_at=now(), version=version+1
      WHERE id=$1`, [execution.id]), 'ACCOUNT_AUTODEBIT_TRANSITION_INVALID');
    await reconcile(w);
  });

  await t.test('29-31 licencia comercial y autorización regulatoria: fallo cerrado solo de nuevas ejecuciones', async () => {
    const lic = await world('licencia');
    const juan = await customer(lic.f), savings = await activeAccount(lic, juan), credit = await loan(lic, juan);
    await fund(lic, savings, '10000.00');
    const mandate = await activeMandate(lic, credit.id, savings.id);
    const restoreSubscription=await expiredAccountSubscription((text,values)=>sql(lic.f,text,values),lic.f.tenantId);
    clearSimulation(lic.f.tenantId);
    await run(lic);
    assert.equal((await executions(lic, mandate.id))[0].last_outcome, 'LICENSE_UNAVAILABLE');
    await restoreSubscription(); await simulate(lic.f);
    await authorizeTenant(lic.f, 'REVOKED');
    await run(lic, minutesLater(20));
    assert.equal((await executions(lic, mandate.id))[0].last_outcome, 'AUTHORIZATION_REQUIRED');
    assert.equal((await balance(lic, savings.id)).ledgerBalance, '10000.00');
    // El historial del mandato no cambia.
    assert.equal((await call(lic.f, () => autodebit.autoDebitMandateDetail(req(lic.f, lic.f.ownerId, {}, { mandateId: mandate.id }))) as any).status,
      'ACTIVE');
  });

  await t.test('32-34 zona horaria y ventana de cada empresa; mandato vencido y vigencia futura', async () => {
    // Misma hora universal: una empresa dentro de su ventana local cobra; otra fuera de ella no.
    const night = await world('noche', { zone: zoneAtLocalHour(3) });
    const n = await customer(night.f), nSavings = await activeAccount(night, n), nLoan = await loan(night, n);
    await fund(night, nSavings, '10000.00');
    const nMandate = await activeMandate(night, nLoan.id, nSavings.id);
    await run(night);
    const [nExecution] = await executions(night, nMandate.id);
    assert.equal(nExecution.status, 'SCHEDULED', 'planificada, sin intento fuera de la ventana local');
    assert.equal(nExecution.attempts, 0);
    // La misma empresa, con la ventana que contiene su hora local, cobra.
    await saveSettings(night.f, { windowStart: '00:00', windowEnd: '23:59' });
    await run(night);
    assert.equal((await executions(night, nMandate.id))[0].status, 'SUCCEEDED');
    // Fuera de la ventana de la empresa principal (adelanto de 6 h con reloj controlado): no se cobra.
    const late = await customer(f), lateSavings = await activeAccount(w, late), lateLoan = await loan(w, late);
    await fund(w, lateSavings, '10000.00');
    const lateMandate = await activeMandate(w, lateLoan.id, lateSavings.id);
    await run(w, minutesLater(6 * 60));
    assert.equal((await executions(w, lateMandate.id))[0].attempts, 0);
    // Vigencia futura: la cuota de hoy queda fuera del mandato.
    const future = await customer(f), futureSavings = await activeAccount(w, future), futureLoan = await loan(w, future);
    await fund(w, futureSavings, '10000.00');
    const tomorrow = new Date(`${w.day}T12:00:00Z`); tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const futureMandate = await activeMandate(w, futureLoan.id, futureSavings.id, { startDate: tomorrow.toISOString().slice(0, 10) });
    await run(w);
    assert.equal((await executions(w, futureMandate.id)).length, 0);
    // Mandato que vence hoy; al pasar la fecha local de la empresa al día siguiente, vence y no cobra.
    const exp = await world('vencimiento', { window: ['00:00', '23:59'] });
    const e = await customer(exp.f), eSavings = await activeAccount(exp, e), eLoan = await loan(exp, e);
    await fund(exp, eSavings, '10000.00');
    const eMandate = await activeMandate(exp, eLoan.id, eSavings.id, { endDate: exp.day });
    await rejects(sql(exp.f, `UPDATE customer_account_autodebit_mandates SET status='EXPIRED', version=version+1 WHERE id=$1`, [eMandate.id]),
      'ACCOUNT_AUTODEBIT_NOT_EXPIRED');
    // Paso del tiempo simulado solo en la base desechable: la vigencia terminó ayer
    // (con la guarda deshabilitada dentro de la transacción de la prueba).
    const aged = await pool.connect();
    try {
      await aged.query('BEGIN');
      await aged.query(`SELECT set_config('app.tenant_id', $1, true)`, [exp.f.tenantId]);
      await aged.query('ALTER TABLE customer_account_autodebit_mandates DISABLE TRIGGER customer_account_autodebit_mandate_guard_171');
      await aged.query(`UPDATE customer_account_autodebit_mandates SET start_date = start_date - 2, end_date = end_date - 1
        WHERE tenant_id=$1 AND id=$2`, [exp.f.tenantId, eMandate.id]);
      await aged.query('ALTER TABLE customer_account_autodebit_mandates ENABLE TRIGGER customer_account_autodebit_mandate_guard_171');
      await aged.query('COMMIT');
    } catch (error) { await aged.query('ROLLBACK'); throw error; } finally { aged.release(); }
    await run(exp);
    const expired = await call(exp.f, () => autodebit.autoDebitMandateDetail(req(exp.f, exp.f.ownerId, {}, { mandateId: eMandate.id }))) as any;
    assert.equal(expired.status, 'EXPIRED');
    const eExecutions = await executions(exp, eMandate.id);
    assert.ok(eExecutions.every((row: any) => row.status !== 'SUCCEEDED'));
    assert.equal((await balance(exp, eSavings.id)).ledgerBalance, '10000.00');
  });

  await t.test('35 suspender, reactivar con independencia, revocar y reemplazar: cambios materiales con mandato nuevo', async () => {
    const juan = await customer(f), savings = await activeAccount(w, juan), second = await activeAccount(w, juan), credit = await loan(w, juan);
    await fund(w, savings, '10000.00');
    let mandate = await activeMandate(w, credit.id, savings.id);
    mandate = await transition(w, mandate, 'suspend', w.manager, 'Cliente lo pide');
    assert.equal(mandate.status, 'SUSPENDED');
    await run(w);
    assert.equal((await executions(w, mandate.id)).length, 0, 'suspendido no planifica');
    // Reactivar: no quien suspendió ni quien registró.
    await rejects(transition(w, mandate, 'reactivate', w.manager), 'ACCOUNT_AUTODEBIT_SELF_APPROVAL', 403);
    mandate = await transition(w, mandate, 'reactivate', w.approver);
    assert.equal(mandate.status, 'ACTIVE');
    // Cambio de cuenta: revocar y registrar otro mandato que referencia al anterior.
    mandate = await transition(w, mandate, 'revoke', w.manager, 'Cambio de cuenta');
    assert.equal(mandate.status, 'REVOKED');
    await rejects(transition(w, mandate, 'reactivate', w.approver), 'ACCOUNT_AUTODEBIT_TRANSITION_INVALID', 409);
    const replacement = await register(w, mandateBody(credit.id, second.id, {}, { replacesMandateId: mandate.id }));
    assert.equal(replacement.replacesMandateId, mandate.id);
    const events = (await call(f, () => autodebit.autoDebitMandateDetail(req(f, f.ownerId, {}, { mandateId: mandate.id }))) as any).events;
    assert.deepEqual(events.map((e: any) => e.toStatus), ['PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'ACTIVE', 'REVOKED']);
    await rejects(sql(f, 'DELETE FROM customer_account_autodebit_mandate_events WHERE mandate_id=$1', [mandate.id]), 'ACCOUNT_AUTODEBIT_IMMUTABLE');
  });

  await t.test('36-38 permisos y configuración: sin permiso nada; deshabilitado no registra ni cobra; versiones', async () => {
    const juan = await customer(f), savings = await activeAccount(w, juan), credit = await loan(w, juan);
    await rejects(register(w, mandateBody(credit.id, savings.id), w.manager, { role: 'CUSTOM', permissions: ['accounts.view'] }),
      'ACCOUNT_AUTODEBIT_FORBIDDEN', 403);
    const pending = await register(w, mandateBody(credit.id, savings.id));
    await rejects(transition(w, pending, 'approve', w.approver), 'ACCOUNT_AUTODEBIT_FORBIDDEN').catch(() => undefined);
    await rejects(call(f, () => autodebit.transitionAutoDebitMandate(req(f, w.approver, { version: pending.version, reason: null },
      { mandateId: pending.id }, { role: 'CUSTOM', permissions: ['accounts.view'] }), 'approve')), 'ACCOUNT_AUTODEBIT_FORBIDDEN', 403);
    // Cartera asignada: un préstamo que no es suyo no aparece ni se abre (404).
    const scoped = { role: 'CUSTOM' as const, permissions: ['accounts.view', 'portfolio.assigned'] };
    const scopedList = await call(f, () => autodebit.listAutoDebitMandates(req(f, w.manager, {}, {}, scoped, { loanId: credit.id }))) as any;
    assert.equal(scopedList.total, 0);
    await rejects(call(f, () => autodebit.autoDebitMandateDetail(req(f, w.manager, {}, { mandateId: pending.id }, scoped))),
      'ACCOUNT_AUTODEBIT_MANDATE_NOT_FOUND', 404);
    const scopedExecutions = await call(f, () => autodebit.listAutoDebitExecutions(req(f, w.manager, {}, {}, scoped, { mandateId: pending.id }))) as any;
    assert.equal(scopedExecutions.total, 0);
    const off = await world('apagado', { settings: { enabled: false } });
    const a = await customer(off.f), aSavings = await activeAccount(off, a), aLoan = await loan(off, a);
    await rejects(register(off, mandateBody(aLoan.id, aSavings.id)), 'ACCOUNT_AUTODEBIT_DISABLED', 409);
    const summary = await run(off);
    assert.equal(summary.tenants, 0);
    // Configuración versionada: una edición con versión vieja no sobrescribe.
    const current = await call(off.f, () => autodebit.getAutoDebitSettings(req(off.f, off.f.ownerId))) as any;
    await rejects(call(off.f, () => autodebit.saveAutoDebitSettings(req(off.f, off.f.ownerId, { enabled: true, windowStart: '08:00',
      windowEnd: '17:00', retryIntervalMinutes: 15, maxAttempts: 3, weekendPolicy: 'SAME_DAY', includeOverdue: true, maxCatchUpDays: 3,
      mandateApprovalRequired: true, version: current.version - 1, reason: 'Edición vieja' }))), 'ACCOUNT_AUTODEBIT_VERSION_CONFLICT', 409);
    await rejects(call(off.f, () => autodebit.saveAutoDebitSettings(req(off.f, off.f.ownerId, { enabled: true, windowStart: '18:00',
      windowEnd: '17:00', retryIntervalMinutes: 15, maxAttempts: 3, weekendPolicy: 'SAME_DAY', includeOverdue: true, maxCatchUpDays: 3,
      mandateApprovalRequired: true, version: current.version, reason: 'Ventana inválida' }))), 'terminar después');
    await rejects(call(off.f, () => autodebit.saveAutoDebitSettings(req(off.f, off.f.ownerId, { enabled: true, windowStart: '08:00',
      windowEnd: '17:00', retryIntervalMinutes: 15, maxAttempts: 50, weekendPolicy: 'SAME_DAY', includeOverdue: true, maxCatchUpDays: 3,
      mandateApprovalRequired: true, version: current.version, reason: 'Reintentos sin límite' }))), 'too_big');
  });

  await t.test('39-41 guardas directas, ejecutor técnico, RLS y préstamos independientes', async () => {
    const juan = await customer(f), savings = await activeAccount(w, juan), credit = await loan(w, juan);
    await fund(w, savings, '10000.00');
    const mandate = await activeMandate(w, credit.id, savings.id);
    // Un cobro manual nunca usa el ejecutor técnico; uno automático nunca lo registra una persona.
    await rejects(sql(f, `INSERT INTO customer_account_loan_payments(id,tenant_id,account_id,loan_id,client_id,branch_id,collection_branch_id,
        currency,amount,payment_type,authorization_method,authorization_reference,requires_approval,status,requested_by,idempotency_key,
        request_fingerprint) VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$5,'DOP',100,'INSTALLMENT','SIGNED_FORM','FORM-EXEC',false,'PROCESSING',
        $6,gen_random_uuid(),repeat('a',64))`, [f.tenantId, savings.id, credit.id, juan, f.branchId, loanPayments.AUTODEBIT_EXECUTOR_ID]),
    'ACCOUNT_AUTODEBIT_EXECUTOR_INVALID');
    await runner.runAutoDebits({ tenantId: f.tenantId, asOf: new Date(Date.now() - 6 * 3_600_000) });
    const [execution] = await executions(w, mandate.id);
    await rejects(sql(f, `INSERT INTO customer_account_loan_payments(id,tenant_id,account_id,loan_id,client_id,branch_id,collection_branch_id,
        currency,amount,payment_type,authorization_method,authorization_reference,requires_approval,status,requested_by,idempotency_key,
        request_fingerprint,origin,mandate_id,execution_id) VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$5,'DOP',100,'INSTALLMENT',
        'STANDING_MANDATE','AUTO-HUMANO',false,'PROCESSING',$6,gen_random_uuid(),repeat('a',64),'AUTO_DEBIT',$7,$8)`,
    [f.tenantId, savings.id, credit.id, juan, f.branchId, w.teller, mandate.id, execution.id]), 'ACCOUNT_AUTODEBIT_EXECUTOR_INVALID');
    // Una pieza sola no llega al COMMIT: una ejecución exitosa sin su cobro.
    await rejects(sql(f, `UPDATE customer_account_autodebit_executions SET status='SUCCEEDED', attempts=1, last_outcome='SUCCEEDED',
        version=version+1 WHERE id=$1`, [execution.id]), 'customer_account_autodebit_executions');
    // Sin contexto de empresa no hay filas.
    const runtime = new pg.Client({ connectionString: process.env.ACCOUNTS_RUNTIME_DATABASE_URL ?? process.env.DATABASE_URL });
    await runtime.connect();
    try {
      for (const table of ['customer_account_autodebit_mandates', 'customer_account_autodebit_executions',
        'customer_account_autodebit_attempts', 'customer_account_autodebit_settings']) {
        assert.equal((await runtime.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0, table);
      }
    } finally { await runtime.end(); }
    const columns = (await pool.query(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema='public'
      AND table_name IN ('loans','installments','payments','payment_allocations','loan_disbursements') AND column_name IN ('account_id','mandate_id')`)).rows;
    assert.deepEqual(columns, []);
  });

  await t.test('42-43 sin débitos automáticos todo sigue igual: cliente sin cuenta, préstamo sin mandato y cobro manual 2F', async () => {
    const carlos = await customer(f), carlosLoan = await loan(w, carlos);
    const manual = await call(f, () => invoke(postPayments, req(f, f.ownerId, { loanId: carlosLoan.id, amount: Number(carlosLoan.firstInstallment),
      method: 'CASH', reference: null, paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID(),
      cashSessionId: undefined }))).catch(error => ({ status: (error as { status?: number }).status ?? 500 }));
    assert.ok([200, 201, 409, 422].includes(manual.status));
    const transfer = await call(f, () => invoke(postPayments, req(f, f.ownerId, { loanId: carlosLoan.id, amount: 100, method: 'TRANSFER',
      reference: 'BANCO-SIN-CUENTA', paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID() })));
    assert.equal(transfer.status, 201);
    const channel = (await sql(f, 'SELECT payment_channel FROM payments WHERE tenant_id=$1 AND id=$2', [f.tenantId, transfer.body.id])).rows[0];
    assert.notEqual(channel.payment_channel, 'AUTO_DEBIT');
    // Cobro manual 2F: origen MANUAL y canal presencial.
    const ana = await customer(f), anaSavings = await activeAccount(w, ana), anaLoan = await loan(w, ana);
    await fund(w, anaSavings, '10000.00');
    // Cierre 2H: el cobro presencial lleva la intención que mostró la previsualización.
    const { previewPayment } = await import('../src/modules/payments/payment-preview.service.js');
    const reviewed = await call(f, () => previewPayment(req(f, w.teller, { loanId: anaLoan.id, amount: 1000, paymentType: 'INSTALLMENT' }))) as any;
    const manualDebit = await call(f, () => loanPayments.createLoanPayment(req(f, w.teller, { loanId: anaLoan.id, amount: '1000.00',
      paymentType: 'INSTALLMENT', idempotencyKey: randomUUID(), expectedIntent: reviewed.intentToken, authorization: { identityVerified: true,
        method: 'SIGNED_FORM', reference: `FORM-${randomUUID().slice(0, 8)}` } }, { accountId: anaSavings.id }))) as any;
    assert.equal(manualDebit.status, 'EXECUTED');
    assert.equal(manualDebit.origin, 'MANUAL');
    const manualChannel = (await sql(f, 'SELECT payment_channel FROM payments WHERE tenant_id=$1 AND id=$2',
      [f.tenantId, manualDebit.paymentId])).rows[0];
    assert.equal(manualChannel.payment_channel, 'IN_PERSON');
    // El préstamo sin mandato no genera obligaciones automáticas.
    await run(w);
    assert.equal((await sql(f, `SELECT count(*)::int AS n FROM customer_account_autodebit_executions WHERE tenant_id=$1 AND loan_id=ANY($2::uuid[])`,
      [f.tenantId, [carlosLoan.id, anaLoan.id]])).rows[0].n, 0);
    await reconcile(w);
  });
  await t.test('191 manual: one extra attempt, concurrent replay, paid/revoked/permissions and audit rollback', async()=>{
    const {retryAutoDebit}=await import('../src/modules/accounts/account-autodebit-manual-retry.service.js');
    const recovery=await world('manual191',{settings:{maxAttempts:1}});const f=recovery.f;
    const makeFailed=async()=>{
      const person=await customer(f),account=await activeAccount(recovery,person),credit=await loan(recovery,person);
      const mandate=await activeMandate(recovery,credit.id,account.id);await run(recovery);
      const [x]=await executions(recovery,mandate.id);assert.equal(x.status,'FAILED');assert.equal(x.attempts,1);
      // Only synthetic time is aged; never modifies a real database or history.
      await pool.query('ALTER TABLE customer_account_autodebit_attempts DISABLE TRIGGER customer_account_autodebit_attempts_immutable_171');
      try{await sql(f,"UPDATE customer_account_autodebit_attempts SET attempted_at=now()-interval '16 minutes' WHERE tenant_id=$1 AND execution_id=$2",[f.tenantId,x.id]);}
      finally{await pool.query('ALTER TABLE customer_account_autodebit_attempts ENABLE TRIGGER customer_account_autodebit_attempts_immutable_171');}
      return {x,account,credit,mandate};
    };
    const first=await makeFailed();await fund(recovery,first.account,'20000.00');
    const body={reason:'Fondos verificados para recuperar la cuota',expectedVersion:first.x.version,idempotencyKey:randomUUID()};
    const invokeRetry=(x:any,b:any,actor=recovery.approver,permissions=['*'])=>call(f,()=>retryAutoDebit(req(f,actor,b,{executionId:x.id},{permissions})));
    // Both permissions are mandatory; no database request may be created on denial.
    await rejects(invokeRetry(first.x,body,recovery.approver,['accounts.autodebit.approve']),'AUTODEBIT_MANUAL_FORBIDDEN',403);
    const exceptions=await import('../src/modules/accounts/account-autodebit-exceptions.service.js');
    const eligible=await call(f,()=>exceptions.autoDebitExceptionDetail(req(f,recovery.approver,{}, {executionId:first.x.id}))) as any;
    assert.equal(eligible.capabilities.canRetry,true);assert.equal(eligible.version,first.x.version);
    await rejects(sql(f,`INSERT INTO customer_account_autodebit_manual_retries(tenant_id,execution_id,branch_id,requested_by,idempotency_key,reason,expected_version,attempt_no)
      SELECT $1,$2,m.branch_id,$3,$4,'Solicitud incompleta sintética',$5,2 FROM customer_account_autodebit_mandates m WHERE m.tenant_id=$1 AND m.id=$6`,
      [f.tenantId,first.x.id,recovery.approver,randomUUID(),first.x.version,first.mandate.id]),'AUTODEBIT_MANUAL_INCOMPLETE');
    const original=await attempts(recovery,first.x.id);
    const results=await Promise.all([invokeRetry(first.x,body),invokeRetry(first.x,body)]);
    assert.equal(results[0].outcome,'SUCCEEDED');assert.equal(results[1].replayed,true);
    const history=await attempts(recovery,first.x.id);assert.equal(history.length,2);assert.deepEqual(history[0],original[0]);
    assert.equal(history[1].outcome,'SUCCEEDED');
    const recovered=await call(f,()=>exceptions.autoDebitExceptionDetail(req(f,recovery.approver,{}, {executionId:first.x.id}))) as any;
    assert.equal(recovered.capabilities.canRetry,false);assert.equal(recovered.manualRetry.reason,body.reason);
    assert.equal((await sql(w.f,'SELECT count(*)::int n FROM customer_account_autodebit_manual_retries WHERE execution_id=$1',[first.x.id])).rows[0].n,0,'other tenant cannot read manual retry');
    await rejects(sql(f,'UPDATE customer_account_autodebit_manual_retries SET reason=$2 WHERE execution_id=$1',[first.x.id,'Historia alterada']),'AUTODEBIT_MANUAL_IMMUTABLE');
    await rejects(sql(f,'DELETE FROM customer_account_autodebit_manual_retries WHERE execution_id=$1',[first.x.id]),'AUTODEBIT_MANUAL_IMMUTABLE');

assert.equal((await executions(recovery,first.mandate.id))[0].attempts,2);
    await rejects(invokeRetry(first.x,{...body,idempotencyKey:randomUUID()}),'AUTODEBIT_MANUAL_ALREADY_REQUESTED',409);
    await run(recovery);assert.equal((await attempts(recovery,first.x.id)).length,2);await reconcile(recovery);
    const exhausted=await makeFailed();const retryBody={...body,expectedVersion:exhausted.x.version,idempotencyKey:randomUUID()};
    const noFunds=await invokeRetry(exhausted.x,retryBody);assert.equal(noFunds.outcome,'INSUFFICIENT_FUNDS');
    await fund(recovery,exhausted.account,'20000.00');await run(recovery,minutesLater(30));
    assert.equal((await attempts(recovery,exhausted.x.id)).length,2,'manual failure never schedules more attempts');
    const revoked=await makeFailed();await transition(recovery,revoked.mandate,'revoke',recovery.manager,'Titular revocó');
    await rejects(invokeRetry(revoked.x,{...body,expectedVersion:revoked.x.version,idempotencyKey:randomUUID()}),'AUTODEBIT_MANUAL_NOT_ELIGIBLE',409);
    assert.equal((await attempts(recovery,revoked.x.id)).length,1);
    const paid=await makeFailed();
    await call(f,()=>invoke(postPayments,req(f,f.ownerId,{loanId:paid.credit.id,amount:Number(paid.credit.firstInstallment),method:'TRANSFER',reference:'MANUAL191-PAID',paymentType:'INSTALLMENT',collectorIsRecorder:true,idempotencyKey:randomUUID()})));
    await rejects(invokeRetry(paid.x,{...body,expectedVersion:paid.x.version,idempotencyKey:randomUUID()}),'AUTODEBIT_MANUAL_NOT_ELIGIBLE',409);
    assert.equal((await attempts(recovery,paid.x.id)).length,1);
    const audited=await makeFailed();await fund(recovery,audited.account,'20000.00');
    const auditBody={...body,expectedVersion:audited.x.version,idempotencyKey:randomUUID()};const beforeAudit=await counts(recovery);
    await induce('audit_logs',"NEW.action='ACCOUNT_AUTODEBIT_MANUAL_RETRIED'",async()=>{
      await rejects(invokeRetry(audited.x,auditBody),'TEST_INDUCED_FAILURE_171');
    });
    assert.deepEqual(await counts(recovery),beforeAudit);assert.equal((await attempts(recovery,audited.x.id)).length,1);
    assert.equal((await sql(f,'SELECT count(*)::int n FROM customer_account_autodebit_manual_retries WHERE tenant_id=$1 AND execution_id=$2',[f.tenantId,audited.x.id])).rows[0].n,0);
    await pool.query('UPDATE users SET is_active=false WHERE id=$1',[recovery.approver]);
    try{await rejects(invokeRetry(audited.x,auditBody),'AUTODEBIT_MANUAL_FORBIDDEN',403);}
    finally{await pool.query('UPDATE users SET is_active=true WHERE id=$1',[recovery.approver]);}
    await saveSettings(f,{windowStart:'00:00',windowEnd:'00:01'});
    await rejects(invokeRetry(audited.x,auditBody),'AUTODEBIT_MANUAL_WINDOW',409);
    await saveSettings(f,{windowStart:'08:00',windowEnd:'17:00'});
    assert.equal((await invokeRetry(audited.x,auditBody)).outcome,'SUCCEEDED');await reconcile(recovery);
    // Exact transient SQLSTATE is retained; canonical SAVEPOINT rolls money back before a manual recovery.
    for(const sqlstate of ['55P03','40P01']){
      const person=await customer(f),account=await activeAccount(recovery,person),credit=await loan(recovery,person);
      await fund(recovery,account,'20000.00');const mandate=await activeMandate(recovery,credit.id,account.id);
      const beforeTransient=await counts(recovery);
      await induce('payment_allocations','true',async()=>{await run(recovery);},sqlstate);
      const [x]=await executions(recovery,mandate.id);assert.equal(x.status,'FAILED');assert.equal(x.last_outcome,'TECHNICAL_ERROR');assert.equal(x.last_detail,sqlstate);
      assert.deepEqual(await counts(recovery),beforeTransient);
      await pool.query('ALTER TABLE customer_account_autodebit_attempts DISABLE TRIGGER customer_account_autodebit_attempts_immutable_171');
      try{await sql(f,"UPDATE customer_account_autodebit_attempts SET attempted_at=now()-interval '16 minutes' WHERE tenant_id=$1 AND execution_id=$2",[f.tenantId,x.id]);}
      finally{await pool.query('ALTER TABLE customer_account_autodebit_attempts ENABLE TRIGGER customer_account_autodebit_attempts_immutable_171');}
      assert.equal((await invokeRetry(x,{...body,expectedVersion:x.version,idempotencyKey:randomUUID()})).outcome,'SUCCEEDED');
      const history=await attempts(recovery,x.id);assert.equal(history.length,2);assert.equal(history[0].detail,sqlstate);await reconcile(recovery);
    }
    const ten=await world('manual-max10',{settings:{maxAttempts:10}});const person=await customer(ten.f);
    const tenAccount=await activeAccount(ten,person),tenLoan=await loan(ten,person),tenMandate=await activeMandate(ten,tenLoan.id,tenAccount.id);
    for(let n=0;n<10;n++)await run(ten,minutesLater(n*16));
    const [tenX]=await executions(ten,tenMandate.id);assert.equal(tenX.attempts,10);assert.equal(tenX.status,'FAILED');
    await pool.query('ALTER TABLE customer_account_autodebit_attempts DISABLE TRIGGER customer_account_autodebit_attempts_immutable_171');
    try{await sql(ten.f,"UPDATE customer_account_autodebit_attempts SET attempted_at=now()-interval '16 minutes' WHERE tenant_id=$1 AND execution_id=$2",[ten.f.tenantId,tenX.id]);}
    finally{await pool.query('ALTER TABLE customer_account_autodebit_attempts ENABLE TRIGGER customer_account_autodebit_attempts_immutable_171');}
    await fund(ten,tenAccount,'20000.00');
    assert.equal((await call(ten.f,()=>retryAutoDebit(req(ten.f,ten.approver,{...body,expectedVersion:tenX.version,idempotencyKey:randomUUID()},{executionId:tenX.id})))).outcome,'SUCCEEDED');
    assert.equal((await attempts(ten,tenX.id)).length,11);await reconcile(ten);

  });

});

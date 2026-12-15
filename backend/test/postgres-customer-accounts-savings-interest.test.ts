import { expiredAccountSubscription } from './helpers/expired-account-subscription.js';
import { grantPlatformEligibility } from './helpers/platform-eligibility.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request, RequestHandler, Response } from 'express';
import { financialLockPair, movReservation, accountLock } from './helpers/financial-lock-barrier.js';
import { authorizationDocument, signEnvelope, testSigner, trustFor } from './helpers/regulatory-signing.js';

/**
 * Cuentas de Clientes fase 3A (173) sobre PostgreSQL desechable: cálculo,
 * devengo y acreditación de intereses de ahorro. Condiciones por producto con
 * aprobación de otra persona, interés simple diario sobre el saldo contable al
 * cierre de cada día local (con retenciones si la base lo pide), mínimo,
 * suspensión, cambio de tasa, base 365/360, redondeo una vez por tramo, devengo
 * (gasto / intereses por pagar) y acreditación (por pagar / pasivo) con su
 * movimiento INTEREST_CREDIT y MOV, worker con ejecutor técnico, idempotencia y
 * concurrencia, liquidación anticipada y cierre, reversos con aprobación,
 * licencia, autorización regulatoria, seguridad y conciliación.
 *
 * Historia: las fechas pasadas (activación, vigencias, movimientos, retenciones,
 * estados) se preparan solo en esta base desechable con las guardas
 * deshabilitadas dentro de la transacción de la preparación. Devengo,
 * acreditación, reversos y conciliación corren después con las guardas activas.
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const trustDir = mkdtempSync(join(tmpdir(), 'accounts173-trust-'));
const trustFile = join(trustDir, 'trust.json');
const signer = testSigner('regauth-interest');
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
const addDays = (date: string, days: number) => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};
const monthStart = (date: string, delta = 0) => {
  const [y, m] = date.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 10);
};
const monthEnd = (date: string) => addDays(monthStart(date, 1), -1);
const cents = (text: string) => {
  const negative = text.startsWith('-');
  const [w, f = ''] = (negative ? text.slice(1) : text).split('.');
  const value = BigInt(w!) * 100n + BigInt((f + '00').slice(0, 2));
  return negative ? -value : value;
};
const text = (value: bigint) => `${value < 0n ? '-' : ''}${(value < 0n ? -value : value) / 100n}.${((value < 0n ? -value : value) % 100n).toString().padStart(2, '0')}`;
/** Interés esperado de un tramo, en centavos: Σ(elegible × tasa) / (100 × base), redondeado una vez (mitad hacia arriba). */
function expectedCents(days: Array<{ eligible: string; rate: string; basis?: 365 | 360 }>) {
  const groups = new Map<number, bigint>();
  for (const day of days) {
    const [w, f = ''] = day.rate.split('.');
    const micro = BigInt(w!) * 1_000_000n + BigInt((f + '000000').slice(0, 6));
    const basis = day.basis ?? 365;
    groups.set(basis, (groups.get(basis) ?? 0n) + cents(day.eligible) * micro);
  }
  // Σ por base de (centavos × micro) / (100 × 1e6 × base) = centavos de interés; se suman exactos y se redondea una vez.
  let numerator = 0n; let denominator = 1n;
  for (const [basis, weighted] of groups) {
    const d = 100n * 1_000_000n * BigInt(basis);
    numerator = numerator * d + weighted * denominator;
    denominator *= d;
  }
  return (2n * numerator + denominator) / (2n * denominator);
}

test('PostgreSQL 173: intereses de ahorro (cálculo, devengo, acreditación y reversos)', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { fakeRequest, seedCashTenant, withBranch, note } = await import('./helpers/cash-fixture.js');
  const { purgeTenant } = await import('./helpers/purge-tenant.js');
  const { useCashRecognition } = await import('./helpers/accounting-policy.js');
  const { currentTenantPolicy } = await import('../src/core/policies/tenant-policy.service.js');
  const cashRepository = await import('../src/modules/cash/cash.repository.js');
  const denominations = await import('../src/modules/cash/cash-denomination.repository.js');
  const accounts = await import('../src/modules/accounts/accounts.service.js');
  const deposits = await import('../src/modules/accounts/account-deposit.service.js');
  const withdrawals = await import('../src/modules/accounts/account-withdrawal.service.js');
  const transfers = await import('../src/modules/accounts/account-transfer.service.js');
  const ledger = await import('../src/modules/accounts/account-ledger.service.js');
  const statements = await import('../src/modules/accounts/account-statement.service.js');
  const interest = await import('../src/modules/accounts/account-interest.service.js');
  const loanPayments = await import('../src/modules/accounts/account-loan-payment.service.js');
  const { postLoanDisbursement } = await import('../src/modules/loans/loans.service.js');
  const { previewPayment } = await import('../src/modules/payments/payment-preview.service.js');
  const { generateSchedule } = await import('../src/modules/loans/amortization.service.js');
  const { moneyToMinor, minorToMoneyText } = await import('../src/shared/money.js');
  const runner = await import('../src/modules/accounts/account-interest-runner.service.js');
  const identity = await import('../src/modules/identity/identity.service.js');
  const { getTeam: getUsers } = await import('../src/modules/users/users.controller.js');
  const { getRoles } = await import('../src/modules/roles/roles.service.js');
  const { INTEREST_EXECUTOR_ID, ensureInterestExecutor, ensureInterestExecutorMembership } =
    await import('../src/shared/system-actors.js');
  const { OWNER_ONLY_GRANT_PERMISSIONS } = await import('../src/core/security/permissions.js');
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
  // Tipos sintéticos solo de esta base desechable (el catálogo real no se toca).
  await pool.query(`INSERT INTO account_movement_types(code,label,direction,family,status,requires_accounting_event) VALUES
    ('TEST_CREDIT','Crédito sintético de prueba','CREDIT','ADJUSTMENT','ENABLED',false),
    ('TEST_DEBIT','Débito sintético de prueba','DEBIT','ADJUSTMENT','ENABLED',false)
    ON CONFLICT (code) DO NOTHING`);

  const sql = (f: Fixture, query: string, values: unknown[] = []) =>
    withBranch(f, () => withTenant(f.tenantId, c => c.query(query, values)));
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
    const document = `0${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}3`;
    await sql(f, `INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
        approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,document_type,document_number)
      VALUES ($1,$2,'Ana','Ahorro','8095550173',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5,'CEDULA',$6)`,
    [id, f.tenantId, f.ownerId, f.policyVersionId, f.branchId, document]);
    return id;
  }
  const declare = (f: Fixture, actor: string) =>
    call(f, () => identity.submitDeclaration(req(f, actor, { statement: 'NO_RELEVANT_RELATIONSHIPS' })));
  /** Pasivo de depósitos, gasto por intereses e intereses por pagar: cuentas propias de la empresa de prueba. */
  async function accountingRoles(f: Fixture, options: { interest?: boolean } = {}) {
    const role = (parent: string, code: string, name: string, type: string, balance: string, roleCode: string) =>
      sql(f, `WITH parent AS (SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$3),
          created AS (INSERT INTO accounting_chart_of_accounts(tenant_id,parent_id,code,name,account_type,normal_balance,allows_posting,created_by)
            SELECT $1,parent.id,$4,$5,$6,$7,true,$2 FROM parent RETURNING id)
        INSERT INTO accounting_account_roles(tenant_id,branch_id,role_code,currency,account_id,change_reason,created_by)
          SELECT $1,NULL,$8,'DOP',id,'Cuenta de prueba 173',$2 FROM created`,
      [f.tenantId, f.ownerId, parent, code, name, type, balance, roleCode]);
    await role('29', '2920', 'Depósitos de clientes a la vista', 'LIABILITY', 'CREDIT', 'CUSTOMER_DEPOSITS_LIABILITY');
    if (options.interest === false) return;
    await role('56', '5690', 'Intereses sobre depósitos de ahorro', 'EXPENSE', 'DEBIT', 'CUSTOMER_SAVINGS_INTEREST_EXPENSE');
    await role('29', '2930', 'Intereses por pagar sobre depósitos', 'LIABILITY', 'CREDIT', 'CUSTOMER_SAVINGS_INTEREST_PAYABLE');
  }
  const today = async (f: Fixture) =>
    (await sql(f, `SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`, [f.tenantId])).rows[0].d as string;
  const FUND: Array<[string, number]> = [['2000.00', 60], ['1000.00', 60], ['500.00', 20], ['100.00', 30]];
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

  /** Empresa lista: hora local controlada, licencia, autorización, cuentas contables, actores con declaración y productos. */
  async function world(label: string, options: { zone?: string; interestRoles?: boolean } = {}) {
    const client = await pool.connect();
    let f: Fixture;
    try {
      f = await seedCashTenant(client, { label: `INT ${label}` });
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
    await accountingRoles(f, { interest: options.interestRoles });
    const actors = { approver: await member(f, 'aprobador'), manager: await member(f, 'gestor'), teller: await member(f, 'cajero') };
    for (const actor of [f.ownerId, ...Object.values(actors)]) await declare(f, actor);
    const product = async (code: string) =>
      await call(f, () => accounts.createProduct(req(f, f.ownerId, { code, productType: 'SAVINGS_DEMAND',
        version: { name: `Ahorro ${code}`, changeReason: 'Producto de prueba', requiresIdentityDocument: false, transfersEnabled: true } }))) as any;
    const products = { monthly: await product('AHO-INT'), plain: await product('AHO-SIN') };
    await openSession(f, actors.teller);
    return { f, ...actors, products, day: await today(f) };
  }
  type World = Awaited<ReturnType<typeof world>>;

  async function activeAccount(w: World, clientId: string, productId = w.products.monthly.id) {
    const requested = (await call(w.f, () => accounts.requestAccount(req(w.f, w.manager,
      { productId, clientId, idempotencyKey: randomUUID() }))) as any).body;
    const active = await call(w.f, () => accounts.approveAccount(req(w.f, w.approver,
      { version: requested.version, reason: 'Aprobada' }, { accountId: requested.id }))) as any;
    return { id: active.id as string, clientId, number: active.accountNumber as string };
  }
  const deposit = (w: World, account: { id: string; clientId: string }, amount: string) =>
    call(w.f, () => deposits.createDeposit(req(w.f, w.teller, { depositorClientId: account.clientId, amount,
      idempotencyKey: randomUUID(), receivedLines: [note(w.f, '1000.00', Number(amount) / 1000)] }, { accountId: account.id }))) as Promise<any>;
  const synthetic = (w: World, accountId: string, direction: 'CREDIT' | 'DEBIT', amount: string, date: string) =>
    withBranch(w.f, () => withTenant(w.f.tenantId, client => ledger.postMovement(client, {
      tenantId: w.f.tenantId, accountId, movementType: direction === 'CREDIT' ? 'TEST_CREDIT' : 'TEST_DEBIT', direction, amount,
      currency: 'DOP', operationalDate: date, actorId: w.f.ownerId, sourceModule: 'tests', sourceType: 'interest_fixture',
      idempotencyKey: randomUUID() })));
  /**
   * Prepara historia en la base desechable: guardas deshabilitadas solo dentro de esta
   * transacción. La cuenta se activa el mediodía local de `activatedOn` y su historia de
   * estados se desplaza con ella; los movimientos indicados toman su fecha operativa.
   */
  async function history(w: World, work: (client: import('pg').PoolClient) => Promise<void>, tables: string[]) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.branch_all', 'true', true)`, [w.f.tenantId]);
      for (const table of tables) await client.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
      await work(client);
      for (const table of tables) await client.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  }
  const activatedOn = (w: World, accountId: string, date: string) => history(w, async client => {
    const shift = (await client.query<{ shift: string }>(`SELECT (a.activated_at - (($2::date + time '12:00') AT TIME ZONE o.timezone))::text AS shift
       FROM customer_accounts a JOIN organizations o ON o.id=a.tenant_id WHERE a.tenant_id=$1 AND a.id=$3`,
    [w.f.tenantId, date, accountId])).rows[0]!.shift;
    await client.query(`UPDATE customer_accounts SET activated_at = activated_at - $3::interval, requested_at = requested_at - $3::interval,
        decided_at = decided_at - $3::interval WHERE tenant_id=$1 AND id=$2`, [w.f.tenantId, accountId, shift]);
    await client.query(`UPDATE customer_account_status_events SET created_at = created_at - $3::interval WHERE tenant_id=$1 AND account_id=$2`,
      [w.f.tenantId, accountId, shift]);
  }, ['customer_accounts', 'customer_account_status_events']);
  const movedTo = (w: World, movementId: string, date: string) => history(w, client =>
    client.query('UPDATE customer_account_movements SET operational_date=$3::date WHERE tenant_id=$1 AND id=$2',
      [w.f.tenantId, movementId, date]).then(() => undefined), ['customer_account_movements']);
  /** Condiciones aprobadas con vigencia pasada (preparación); las de hoy en adelante pasan por la API. */
  const pastTerms = (w: World, productId: string, effectiveFrom: string, terms: Record<string, unknown> = {}) => history(w, client =>
    client.query(`INSERT INTO account_product_interest_terms(tenant_id,product_id,remunerated,annual_rate,day_count,balance_basis,min_balance,
        posting_frequency,suspended_policy,tax_treatment,tax_basis,effective_from,status,request_reason,requested_by,decided_by,decided_at,
        idempotency_key,request_fingerprint,version)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::date,'APPROVED','Condiciones históricas de prueba',$13,$14,now(),$15,repeat('a',64),2)`,
    [w.f.tenantId, productId, terms.remunerated ?? true, terms.annualRate ?? '5', terms.dayCount ?? 'ACT_365F',
      terms.balanceBasis ?? 'LEDGER', terms.minBalance ?? '0', terms.postingFrequency ?? 'MONTHLY', terms.suspendedPolicy ?? 'ACCRUE',
      (terms.remunerated ?? true) ? 'NO_WITHHOLDING_DECLARED' : null, (terms.remunerated ?? true) ? 'Dictamen fiscal de prueba' : null,
      effectiveFrom, w.manager, w.approver, randomUUID()]).then(() => undefined), ['account_product_interest_terms']);
  // El fixture fija el día civil de la empresa, no una hora UTC que puede caer en otro día.
  const statusAt = (w: World, accountId: string, status: string, localDate: string, previous = 'ACTIVE') => history(w, client =>
    client.query(`INSERT INTO customer_account_status_events(tenant_id,account_id,event_type,previous_status,new_status,
        previous_restriction,new_restriction,actor_id,reason,created_at)
      VALUES($1,$2,$7,$3,$4,'NONE','NONE',$5,'Historia de prueba',
        (($6::date + time '16:00') AT TIME ZONE (SELECT timezone FROM organizations WHERE id=$1)))`,
    [w.f.tenantId, accountId, previous, status, w.f.ownerId, localDate, status === 'SUSPENDED' ? 'SUSPENDED' : 'REACTIVATED'])
      .then(() => undefined), ['customer_account_status_events']);
  const daily = async (w: World, accountId: string, from: string, to: string) => (await sql(w.f,
    `SELECT day::text, eligible_balance::text AS eligible, annual_rate::text AS rate, day_count, account_status, held_balance::text AS held
       FROM customer_account_interest_daily_173($1,$2,$3::date,$4::date)`, [w.f.tenantId, accountId, from, to])).rows;
  const accruals = async (w: World, accountId: string) => (await sql(w.f, `SELECT id, kind, period_start::text AS start, period_end::text AS end,
      amount::text AS amount, gross_interest::text AS gross, status, created_by, posting_id FROM customer_account_interest_accruals
     WHERE tenant_id=$1 AND account_id=$2 ORDER BY period_start`, [w.f.tenantId, accountId])).rows;
  const postings = async (w: World, accountId: string) => (await sql(w.f, `SELECT id, kind, period_start::text AS start, period_end::text AS end,
      amount::text AS amount, status, voucher_number, movement_id, operational_date::text AS date FROM customer_account_interest_postings
     WHERE tenant_id=$1 AND account_id=$2 ORDER BY period_start`, [w.f.tenantId, accountId])).rows;
  const balance = async (w: World, accountId: string) =>
    await call(w.f, () => ledger.accountBalance(req(w.f, w.f.ownerId, {}, { accountId }))) as any;
  const run = (w: World) => runner.runInterest({ tenantId: w.f.tenantId });
  const summary = (w: World, accountId: string, actor = w.f.ownerId, access: Access = {}) =>
    call(w.f, () => interest.accountInterest(req(w.f, actor, {}, { accountId }, access))) as Promise<any>;
  const roleBalance = async (w: World, role: string) => (await sql(w.f, `SELECT coalesce(sum(CASE WHEN l.direction='CREDIT'
      THEN l.amount ELSE -l.amount END),0)::numeric(20,2)::text AS balance FROM accounting_journal_lines l
      JOIN accounting_account_roles r ON r.tenant_id=l.tenant_id AND r.account_id=l.account_id AND r.role_code=$2
      JOIN accounting_journal_entries e ON e.tenant_id=l.tenant_id AND e.id=l.entry_id AND e.entry_kind='POSTING'
     WHERE l.tenant_id=$1`, [w.f.tenantId, role])).rows[0].balance as string;
  const lastRun = async (w: World) => (await sql(w.f, `SELECT status, accounts, accruals, postings, credited_amount::text AS credited, blocked,
      details, error_code FROM customer_account_interest_runs WHERE tenant_id=$1 ORDER BY started_at DESC LIMIT 1`, [w.f.tenantId])).rows[0];
  const reconciliation = async (w: World) => await call(w.f, () => ledger.ledgerReconciliation(req(w.f, w.f.ownerId))) as any;

  // ---------------------------------------------------------------- condiciones
  const w = await world('principal');
  const { f } = w;

  await t.test('01 condiciones: solicitud, decisión de otra persona (sin excepción OWNER), sin retroactividad e historia', async () => {
    const productId = w.products.plain.id;
    const body = (extra: Record<string, unknown> = {}) => ({ remunerated: true, annualRate: '4.5', dayCount: 'ACT_365F',
      balanceBasis: 'LEDGER', minBalance: '500.00', postingFrequency: 'MONTHLY', suspendedPolicy: 'PAUSE',
      taxTreatment: 'NO_WITHHOLDING_DECLARED', taxBasis: 'Dictamen fiscal interno de prueba', effectiveFrom: w.day,
      reason: 'Tasa de prueba', idempotencyKey: randomUUID(), ...extra });
    // Validación: tasa negativa, sin declaración fiscal y tasa sin remuneración se rechazan antes de la base.
    await assert.rejects(call(f, () => interest.requestInterestTerms(req(f, w.manager, body({ annualRate: '-1' }), { productId }))));
    await assert.rejects(call(f, () => interest.requestInterestTerms(req(f, w.manager, body({ taxTreatment: null, taxBasis: null }), { productId }))));
    await assert.rejects(call(f, () => interest.requestInterestTerms(req(f, w.manager, body({ remunerated: false }), { productId }))));
    // Retroactiva: la base la rechaza aunque llegue al servidor.
    await rejects(call(f, () => interest.requestInterestTerms(req(f, w.manager, body({ effectiveFrom: addDays(w.day, -1) }), { productId }))),
      'ACCOUNT_INTEREST_TERMS_RETROACTIVE');
    // OWNER solicita: no decide lo suyo, tampoco en la base.
    const own = await call(f, () => interest.requestInterestTerms(req(f, f.ownerId, body(), { productId }))) as any;
    const pending = (await call(f, () => interest.productInterestTerms(req(f, f.ownerId, {}, { productId }))) as any).pending[0];
    assert.equal(pending.id, own.id);
    assert.equal(pending.capabilities.selfDecisionBlocked, true);
    await rejects(call(f, () => interest.decideInterestTerms(req(f, f.ownerId, { version: pending.version }, { termsId: own.id }), 'APPROVED')),
      'ACCOUNT_INTEREST_SELF_DECISION', 403);
    await assert.rejects(sql(f, `UPDATE account_product_interest_terms SET status='APPROVED', decided_by=requested_by, decided_at=now(),
      version=version+1 WHERE id=$1`, [own.id]));
    // Replay idempotente y conflicto de clave.
    const key = randomUUID();
    const blocked = await call(f, () => interest.requestInterestTerms(req(f, w.manager, body({ idempotencyKey: key, effectiveFrom: addDays(w.day, 40) }),
      { productId }))).then(() => null, error => error);
    assert.ok(blocked instanceof Error, 'solo una solicitud pendiente por producto');
    await call(f, () => interest.cancelInterestTerms(req(f, f.ownerId, { version: pending.version, reason: 'Se reemplaza' }, { termsId: own.id })));
    const created = await call(f, () => interest.requestInterestTerms(req(f, w.manager, body({ idempotencyKey: key }), { productId }))) as any;
    const replay = await call(f, () => interest.requestInterestTerms(req(f, w.manager, body({ idempotencyKey: key }), { productId }))) as any;
    assert.equal(replay.replayed, true);
    assert.equal(replay.id, created.id);
    await rejects(call(f, () => interest.requestInterestTerms(req(f, w.manager, body({ idempotencyKey: key, annualRate: '9' }), { productId }))),
      'IDEMPOTENCY_CONFLICT', 409);
    const view = await call(f, () => interest.productInterestTerms(req(f, w.approver, {}, { productId }))) as any;
    const approved = await call(f, () => interest.decideInterestTerms(req(f, w.approver, { version: view.pending[0].version },
      { termsId: created.id }), 'APPROVED')) as any;
    assert.equal(approved.status, 'APPROVED');
    const after = await call(f, () => interest.productInterestTerms(req(f, w.approver, {}, { productId }))) as any;
    assert.equal(after.current.annualRate, '4.500000');
    assert.equal(after.current.requestedByName.startsWith('gestor'), true);
    assert.equal(after.current.decidedByName.startsWith('aprobador'), true);
    assert.equal(after.history.length, 2);
    // Tasa 0% remunerada se admite; otra vigencia igual o anterior a la aprobada, no.
    const zero = await call(f, () => interest.requestInterestTerms(req(f, w.manager, body({ annualRate: '0', effectiveFrom: w.day }), { productId }))) as any;
    const zeroView = (await call(f, () => interest.productInterestTerms(req(f, w.approver, {}, { productId }))) as any).pending[0];
    await rejects(call(f, () => interest.decideInterestTerms(req(f, w.approver, { version: zeroView.version }, { termsId: zero.id }), 'APPROVED')),
      'ACCOUNT_INTEREST_TERMS_OUT_OF_ORDER');
    await call(f, () => interest.decideInterestTerms(req(f, w.approver, { version: zeroView.version, reason: 'Fuera de orden' },
      { termsId: zero.id }), 'REJECTED'));
    // Las condiciones son inmutables y no se borran.
    await rejects(sql(f, `UPDATE account_product_interest_terms SET annual_rate=9 WHERE id=$1`, [created.id]), 'ACCOUNT_INTEREST_TERMS_IMMUTABLE');
    await rejects(sql(f, `DELETE FROM account_product_interest_terms WHERE id=$1`, [created.id]), 'ACCOUNT_INTEREST_TERMS_IMMUTABLE');
  });

  // ---------------------------------------------------------------- cálculo
  await t.test('02 cálculo: saldo al cierre del día, mismo día, mínimo, retenciones, suspensión, cambio de tasa y redondeo único', async () => {
    const calc = await world('calculo');
    const m0 = monthStart(calc.day, -2), m1 = monthStart(calc.day, -1);
    // Producto A: 5% 365, mínimo 1,000, pausa en suspensión, saldo menos retenciones; cambio a 8% el día 16 de m0.
    const product = (await call(calc.f, () => accounts.createProduct(req(calc.f, calc.f.ownerId, { code: 'AHO-CALC', productType: 'SAVINGS_DEMAND',
      version: { name: 'Ahorro cálculo', changeReason: 'Prueba', requiresIdentityDocument: false } }))) as any).id;
    await pastTerms(calc, product, m0, { annualRate: '5', minBalance: '1000.00', suspendedPolicy: 'PAUSE', balanceBasis: 'LEDGER_LESS_HOLDS' });
    await pastTerms(calc, product, addDays(m0, 15), { annualRate: '8', minBalance: '1000.00', suspendedPolicy: 'PAUSE', balanceBasis: 'LEDGER_LESS_HOLDS' });
    const holder = await customer(calc.f), account = await activeAccount(calc, holder, product);
    await activatedOn(calc, account.id, m0);
    await synthetic(calc, account.id, 'CREDIT', '10000.00', m0);
    // Mismo día: entra y sale; cuenta el saldo al cierre.
    await synthetic(calc, account.id, 'CREDIT', '2000.00', addDays(m0, 4));
    await synthetic(calc, account.id, 'DEBIT', '500.00', addDays(m0, 4));
    // Por debajo del mínimo del día 21 al 24: no gana.
    await synthetic(calc, account.id, 'DEBIT', '10800.00', addDays(m0, 20));
    await synthetic(calc, account.id, 'CREDIT', '10800.00', addDays(m0, 24));
    // Retención administrativa del día 8 al 12 (2,000.00): se resta del saldo elegible esos días.
    const hold = await call(calc.f, () => ledger.placeHold(req(calc.f, calc.manager, { amount: '2000.00', reason: 'Embargo de prueba',
      idempotencyKey: randomUUID() }, { accountId: account.id }))) as any;
    const tz = (await pool.query<{ tz: string }>('SELECT timezone AS tz FROM organizations WHERE id=$1', [calc.f.tenantId])).rows[0]!.tz;
    await history(calc, client => client.query(`UPDATE customer_account_holds SET created_at=(($3::date + time '09:00') AT TIME ZONE $5),
        closed_at=(($4::date + time '09:00') AT TIME ZONE $5), status='RELEASED', closed_by=$6, close_reason='Fin de prueba'
      WHERE tenant_id=$1 AND id=$2`, [calc.f.tenantId, hold.id, addDays(m0, 7), addDays(m0, 12), tz, calc.approver]).then(() => undefined),
    ['customer_account_holds']);
    // Suspendida (pausa) desde el día 27 y reactivada el 29 de m0.
    await statusAt(calc, account.id, 'SUSPENDED', addDays(m0, 26));
    await statusAt(calc, account.id, 'ACTIVE', addDays(m0, 28), 'SUSPENDED');
    const days = await daily(calc, account.id, m0, monthEnd(m0));
    assert.equal(days.length, Number(monthEnd(m0).slice(8)), 'una fila por día del mes');
    const ledgerOn = (day: string) => {
      let value = 10000_00n;
      if (day >= addDays(m0, 4)) value += 2000_00n - 500_00n;
      if (day >= addDays(m0, 20)) value -= 10800_00n;
      if (day >= addDays(m0, 24)) value += 10800_00n;
      return value;
    };
    const expected = days.map(row => {
      const held = row.day >= addDays(m0, 7) && row.day < addDays(m0, 12) ? 2000_00n : 0n;
      const suspended = row.day >= addDays(m0, 26) && row.day < addDays(m0, 28);
      const candidate = ledgerOn(row.day) - held;
      const eligible = suspended || candidate < 1000_00n ? 0n : candidate;
      return { day: row.day, eligible: text(eligible), rate: row.day >= addDays(m0, 15) ? '8' : '5' };
    });
    for (const [index, row] of days.entries()) {
      assert.equal(cents(row.eligible), cents(expected[index]!.eligible), `elegible del ${row.day}`);
    }
    const gross = (await sql(calc.f, 'SELECT customer_account_interest_gross_173($1,$2,$3::date,$4::date)::text AS g',
      [calc.f.tenantId, account.id, m0, monthEnd(m0)])).rows[0].g as string;
    // El devengo real del worker usa el mismo cálculo y la guarda lo recalcula.
    await run(calc);
    const [first] = await accruals(calc, account.id);
    assert.equal(first.gross, gross);
    assert.equal(cents(first.amount), expectedCents(expected));
    assert.equal(first.created_by, INTEREST_EXECUTOR_ID);
    assert.equal(first.kind, 'REGULAR');
    // Redondeo una sola vez: 1,000.00 al 5% durante un mes da menos que redondear cada día.
    const small = await customer(calc.f), smallAccount = await activeAccount(calc, small, product);
    await activatedOn(calc, smallAccount.id, m1);
    await synthetic(calc, smallAccount.id, 'CREDIT', '1000.00', m1);
    const smallDays = await daily(calc, smallAccount.id, m1, monthEnd(m1));
    const once = expectedCents(smallDays.map(row => ({ eligible: row.eligible, rate: row.rate })));
    const perDay = smallDays.reduce((sum, row) => sum + expectedCents([{ eligible: row.eligible, rate: row.rate }]), 0n);
    assert.notEqual(once, perDay, 'el redondeo diario daría otro importe');
    await run(calc);
    const smallAccrual = (await accruals(calc, smallAccount.id))[0];
    assert.equal(cents(smallAccrual.amount), once);
  });

  await t.test('03 cálculo: base 360, año bisiesto, cambio de año y zona horaria de la empresa', async () => {
    const calc = await world('calendario');
    const product = (await call(calc.f, () => accounts.createProduct(req(calc.f, calc.f.ownerId, { code: 'AHO-360', productType: 'SAVINGS_DEMAND',
      version: { name: 'Ahorro 360', changeReason: 'Prueba', requiresIdentityDocument: false } }))) as any).id;
    await pastTerms(calc, product, '2023-12-01', { annualRate: '10', dayCount: 'ACT_360' });
    const holder = await customer(calc.f), account = await activeAccount(calc, holder, product);
    await activatedOn(calc, account.id, '2023-12-01');
    await synthetic(calc, account.id, 'CREDIT', '36000.00', '2023-12-01');
    // 36,000 × 10% / 360 = 10.00 por día: febrero de 2024 (bisiesto) suma 29 días; diciembre→enero no se mezcla.
    const feb = await daily(calc, account.id, '2024-02-01', '2024-02-29');
    assert.equal(feb.length, 29);
    const gross = async (from: string, to: string) => (await sql(calc.f, 'SELECT customer_account_interest_gross_173($1,$2,$3::date,$4::date)::text AS g',
      [calc.f.tenantId, account.id, from, to])).rows[0].g as string;
    assert.equal(await gross('2024-02-01', '2024-02-29'), '290.000000000000');
    assert.equal(await gross('2023-12-01', '2023-12-31'), '310.000000000000');
    assert.equal(await gross('2024-01-01', '2024-01-31'), '310.000000000000');
    // Base 365: 36,500 al 10% da 10.00 por día también en el bisiesto (sin día 366 especial).
    const product365 = (await call(calc.f, () => accounts.createProduct(req(calc.f, calc.f.ownerId, { code: 'AHO-365', productType: 'SAVINGS_DEMAND',
      version: { name: 'Ahorro 365', changeReason: 'Prueba', requiresIdentityDocument: false } }))) as any).id;
    await pastTerms(calc, product365, '2024-02-01', { annualRate: '10' });
    const other = await customer(calc.f), account365 = await activeAccount(calc, other, product365);
    await activatedOn(calc, account365.id, '2024-02-01');
    await synthetic(calc, account365.id, 'CREDIT', '36500.00', '2024-02-01');
    assert.equal((await sql(calc.f, 'SELECT customer_account_interest_gross_173($1,$2,$3::date,$4::date)::text AS g',
      [calc.f.tenantId, account365.id, '2024-02-01', '2024-02-29'])).rows[0].g, '290.000000000000');
    // Zona horaria: una retención creada a las 20:00 UTC cuenta el mismo día en UTC-12 y el día siguiente en UTC+14.
    const hold = await call(calc.f, () => ledger.placeHold(req(calc.f, calc.manager, { amount: '1000.00', reason: 'Retención de prueba',
      idempotencyKey: randomUUID() }, { accountId: account.id }))) as any;
    await history(calc, client => client.query(`UPDATE customer_account_holds SET created_at='2024-03-10T20:00:00Z' WHERE tenant_id=$1 AND id=$2`,
      [calc.f.tenantId, hold.id]).then(() => undefined), ['customer_account_holds']);
    const heldOn = async (zone: string) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.branch_all', 'true', true)`, [calc.f.tenantId]);
        await client.query('UPDATE organizations SET timezone=$2 WHERE id=$1', [calc.f.tenantId, zone]);
        return (await client.query(`SELECT day::text, held_balance::text AS held FROM customer_account_interest_daily_173($1,$2,'2024-03-10','2024-03-11')`,
          [calc.f.tenantId, account.id])).rows.map(row => row.held);
      } finally { await client.query('ROLLBACK'); client.release(); }
    };
    assert.deepEqual(await heldOn('Etc/GMT+12'), ['1000.00', '1000.00']);
    assert.deepEqual(await heldOn('Etc/GMT-14'), ['0.00', '1000.00']);
  });

  // ---------------------------------------------------------------- flujo completo
  const holderA = await customer(f), accountA = await activeAccount(w, holderA);
  const m0 = monthStart(w.day, -2), m1 = monthStart(w.day, -1);
  await pastTerms(w, w.products.monthly.id, m0, { annualRate: '6' });
  const depositA = await deposit(w, accountA, '50000.00');
  await activatedOn(w, accountA.id, m0);
  await movedTo(w, depositA.body?.accountMovementId ?? depositA.accountMovementId ?? (await sql(f, `SELECT id FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2`,
    [f.tenantId, accountA.id])).rows[0].id, m0);

  await t.test('04 worker: devenga los meses cerrados y acredita con MOV, sin Caja, partida doble y conciliación', async () => {
    const before = await balance(w, accountA.id);
    assert.equal(before.ledgerBalance, '50000.00');
    const view = await summary(w, accountA.id);
    assert.equal(view.remunerated, true);
    assert.equal(view.creditedTotal, '0.00');
    assert.ok(cents(view.estimatedSinceLastAccrual) > 0n, 'interés estimado del período');
    const cashBefore = (await sql(f, `SELECT (SELECT count(*)::int FROM cash_movements WHERE tenant_id=$1) AS cash,
        (SELECT count(*)::int FROM commercial_numbering_issues WHERE tenant_id=$1 AND module IN ('CASH_INCOME','CASH_EGRESS')) AS series`,
    [f.tenantId])).rows[0];
    const result = await run(w);
    assert.equal(result.skipped, undefined);
    const rows = await accruals(w, accountA.id);
    assert.deepEqual(rows.map(row => [row.start, row.end, row.status]), [[m0, monthEnd(m0), 'CREDITED'], [m1, monthEnd(m1), 'CREDITED']]);
    for (const row of rows) {
      const days = Number(row.end.slice(8));
      assert.equal(cents(row.amount), expectedCents(Array.from({ length: days }, () => ({ eligible: '50000.00', rate: '6' }))));
    }
    const posted = await postings(w, accountA.id);
    assert.equal(posted.length, 2);
    assert.ok(posted.every(row => row.status === 'CREDITED' && row.date === w.day && /^MOV/.test(row.voucher_number)));
    assert.equal(new Set(posted.map(row => row.voucher_number)).size, 2);
    const total = rows.reduce((sum, row) => sum + cents(row.amount), 0n);
    const after = await balance(w, accountA.id);
    assert.equal(cents(after.ledgerBalance), 50000_00n + total);
    // Movimiento INTEREST_CREDIT con su hecho, su MOV y el período; nunca Caja, CJ ni EG.
    const movements = (await sql(f, `SELECT m.amount::text AS amount, m.direction, m.document_references AS refs, e.operation_type
        FROM customer_account_movements m JOIN accounting_events e ON e.tenant_id=m.tenant_id AND e.id=m.accounting_event_id
       WHERE m.tenant_id=$1 AND m.account_id=$2 AND m.movement_type='INTEREST_CREDIT' ORDER BY m.sequence`, [f.tenantId, accountA.id])).rows;
    assert.equal(movements.length, 2);
    assert.ok(movements.every(m => m.direction === 'CREDIT' && m.operation_type === 'ACCOUNT_INTEREST_CREDIT'
      && m.refs.some((r: any) => r.kind === 'INTEREST_PERIOD')));
    const cashAfter = (await sql(f, `SELECT (SELECT count(*)::int FROM cash_movements WHERE tenant_id=$1) AS cash,
        (SELECT count(*)::int FROM commercial_numbering_issues WHERE tenant_id=$1 AND module IN ('CASH_INCOME','CASH_EGRESS')) AS series`,
    [f.tenantId])).rows[0];
    assert.deepEqual(cashAfter, cashBefore);
    // Gasto reconocido una vez; intereses por pagar en cero tras acreditar; pasivo y subledger conciliados.
    assert.equal(cents(await roleBalance(w, 'CUSTOMER_SAVINGS_INTEREST_EXPENSE')), -total);
    assert.equal(await roleBalance(w, 'CUSTOMER_SAVINGS_INTEREST_PAYABLE'), '0.00');
    const recon = await reconciliation(w);
    assert.equal(recon.status, 'RECONCILED', JSON.stringify(recon));
    assert.equal(recon.interest.byCurrency[0].status, 'RECONCILED');
    assert.equal(recon.interest.incompletePostings, 0);
    assert.equal(recon.interest.accrualsWithLaterChanges, 0);
    const entries = (await sql(f, `SELECT e.id, sum(CASE WHEN l.direction='DEBIT' THEN l.amount ELSE 0 END)::text AS debit,
        sum(CASE WHEN l.direction='CREDIT' THEN l.amount ELSE 0 END)::text AS credit
       FROM accounting_journal_entries e JOIN accounting_journal_lines l ON l.tenant_id=e.tenant_id AND l.entry_id=e.id
      WHERE e.tenant_id=$1 AND e.source_type LIKE 'customer_account_interest%' GROUP BY e.id`, [f.tenantId])).rows;
    assert.equal(entries.length, 4);
    assert.ok(entries.every(row => row.debit === row.credit));
    const logged = await lastRun(w);
    assert.equal(logged.status, 'COMPLETED');
    assert.equal(logged.accruals, 2);
    assert.equal(logged.postings, 2);
    assert.equal(cents(logged.credited), total);
    // Consulta: acreditado, sin pendiente, historial con MOV.
    const viewAfter = await summary(w, accountA.id);
    assert.equal(cents(viewAfter.creditedTotal), total);
    assert.equal(viewAfter.accruedPending, '0.00');
    assert.equal(viewAfter.history.length, 2);
    assert.equal(viewAfter.nextCreditDate, monthStart(w.day, 1));
    const voucher = await call(f, () => interest.interestVoucher(req(f, f.ownerId, {}, { postingId: posted[0]!.id }))) as any;
    assert.equal(voucher.snapshot.amount, posted[0]!.amount);
    assert.equal(voucher.snapshot.operator.automatic, true);
    // Estado de cuenta: los créditos de intereses aparecen con su concepto y período.
    const statement = await call(f, () => statements.accountStatement(req(f, f.ownerId, {}, { accountId: accountA.id }, {},
      { from: m0, to: w.day }))) as any;
    const credits = statement.items.filter((item: any) => item.kind === 'INTEREST_CREDIT');
    assert.equal(credits.length, 2);
    assert.ok(credits.every((item: any) => item.concept === 'Intereses acreditados' && item.interestPeriod && /^MOV/.test(item.voucher)));
  });

  await t.test('05 idempotencia: otra pasada, dos workers a la vez y reinicio no duplican', async () => {
    await run(w);
    assert.equal((await accruals(w, accountA.id)).length, 2);
    const holder = await customer(f), account = await activeAccount(w, holder);
    const moved = await deposit(w, account, '20000.00');
    await activatedOn(w, account.id, m0);
    await movedTo(w, moved.accountMovementId ?? (await sql(f, `SELECT id FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2`,
      [f.tenantId, account.id])).rows[0].id, m0);
    await Promise.all([run(w), run(w), run(w)]);
    assert.equal((await accruals(w, account.id)).length, 2);
    assert.equal((await postings(w, account.id)).filter(row => row.status === 'CREDITED').length, 2);
    assert.equal((await sql(f, `SELECT count(*)::int AS n FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2
      AND movement_type='INTEREST_CREDIT'`, [f.tenantId, account.id])).rows[0].n, 2);
    // La base impide insertar un tramo repetido o no contiguo aunque se salte el servicio.
    await rejects(sql(f, `INSERT INTO customer_account_interest_accruals(tenant_id,account_id,product_id,branch_id,currency,kind,period_start,
        period_end,days,gross_interest,amount,status,created_by) VALUES($1,$2,$3,$4,'DOP','REGULAR',$5::date,$6::date,1,0,0,'ACCRUED',$7)`,
    [f.tenantId, account.id, w.products.monthly.id, f.branchId, m0, m0, INTEREST_EXECUTOR_ID]), 'ACCOUNT_INTEREST_PERIOD_NOT_CONTIGUOUS');
  });

  await t.test('06 fallo a mitad de la acreditación: ROLLBACK completo, se registra y la siguiente pasada continúa', async () => {
    const holder = await customer(f), account = await activeAccount(w, holder);
    const moved = await deposit(w, account, '10000.00');
    await activatedOn(w, account.id, m1);
    await movedTo(w, moved.accountMovementId ?? (await sql(f, `SELECT id FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2`,
      [f.tenantId, account.id])).rows[0].id, m1);
    await pool.query(`CREATE OR REPLACE FUNCTION zz_test_fail_173() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.account_id = '${account.id}' THEN RAISE EXCEPTION 'TEST_INDUCED_FAILURE_173'; END IF; RETURN NEW; END $$`);
    await pool.query(`CREATE TRIGGER zz_test_fail_173 BEFORE INSERT ON customer_account_movements FOR EACH ROW EXECUTE FUNCTION zz_test_fail_173()`);
    try { await run(w); } finally { await pool.query('DROP TRIGGER zz_test_fail_173 ON customer_account_movements'); }
    const rows = await accruals(w, account.id);
    assert.equal(rows.length, 1, 'el devengo es su propia transacción');
    assert.equal(rows[0].status, 'ACCRUED');
    assert.equal((await postings(w, account.id)).length, 0, 'sin acreditación parcial');
    assert.equal((await balance(w, account.id)).ledgerBalance, '10000.00');
    const logged = await lastRun(w);
    assert.ok(logged.details.some((d: any) => d.accountId === account.id && d.reason === 'ERROR' && d.code === 'TEST_INDUCED_FAILURE_173'));
    // El interés devengado no es disponible hasta acreditarse.
    const view = await summary(w, account.id);
    assert.equal(cents(view.accruedPending), cents(rows[0].amount));
    assert.equal((await balance(w, account.id)).availableBalance, '10000.00');
    await run(w);
    assert.equal((await postings(w, account.id))[0].status, 'CREDITED');
    assert.equal(cents((await balance(w, account.id)).ledgerBalance), 10000_00n + cents(rows[0].amount));
  });

  for (const firstTag of ['withdraw','transfer']) await t.test(`3A-01: barreras reales, llega primero ${firstTag}`, async () => {
    const holder=await customer(f), a=await activeAccount(w,holder), b=await activeAccount(w,holder);
    await deposit(w,a,'8000.00');
    const operations = {
      withdraw: { run: () => call(f,()=>withdrawals.createWithdrawal(req(f,w.teller,{holderClientId:holder,
        amount:'1000.00',idempotencyKey:randomUUID(),deliveredLines:[note(f,'1000.00',1)]},{accountId:a.id}))), afterLock: movReservation },
      transfer: { run: () => call(f,()=>transfers.createTransfer(req(f,w.teller,{holderClientId:holder,
        destinationAccountId:b.id,amount:'1000.00',concept:'Concurrencia controlada',idempotencyKey:randomUUID()},{accountId:a.id}))),
        afterLock: accountLock(a.id) }
    };
    const results=await financialLockPair(pool,operations[firstTag as keyof typeof operations],operations[firstTag==='withdraw'?'transfer':'withdraw']);
    assert.ok(results.every(x=>x.status==='fulfilled'),JSON.stringify(results));
    assert.equal((await balance(w,a.id)).ledgerBalance,'6000.00');
    assert.equal((await balance(w,b.id)).ledgerBalance,'1000.00');
  });

  // 3A-01: same real accounting/ledger fixture; each arrival gets fresh accounts and a fresh loan.
  const concurrentProduct = (await call(f, () => accounts.createProduct(req(f, f.ownerId, {
    code: 'LOCK-3A01', productType: 'SAVINGS_DEMAND', version: { name: 'Concurrencia', changeReason: 'Prueba 3A-01',
      requiresIdentityDocument: false, loanPaymentsEnabled: true, transfersEnabled: true } }))) as any).id;
  await pastTerms(w, concurrentProduct, m1, { annualRate: '6' });
  async function concurrentLoan(holder: string) {
    const id = randomUUID();
    await sql(f, `INSERT INTO loans(id,tenant_id,client_id,loan_number,principal,currency,annual_interest_rate,installment_count,
      frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,approved_by,approved_at,
      policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES($1,$2,$3,$4,12000,'DOP',0,2,'MONTHLY',$5::date,0,12000,'READY_FOR_DISBURSEMENT',$6,$6,now(),$7,'{}',$8,$8)`,
    [id,f.tenantId,holder,`LOCK-${id.slice(0,12)}`,addDays(w.day,30),f.ownerId,f.policyVersionId,f.branchId]);
    let error: unknown; let status=200;
    const request=req(f,f.ownerId,{expectedLoanId:id,method:'TRANSFER',reason:'Concurrencia 3A-01'},{id});
    const key=randomUUID(); request.get=((name:string)=>name.toLowerCase()==='idempotency-key'?key:undefined) as Request['get'];
    await call(f,()=>postLoanDisbursement(request,{status(value:number){status=value;return this;},json(){return this;}} as Response,
      value=>{error=value;}));
    if(error)throw error; assert.ok([200,201].includes(status));
    return id;
  }
  for (const pair of ['crossed-transfers','payment-withdraw','payment-transfer','interest-withdraw','interest-transfer',
    'interest-payment','reversal-transfer'] as const) for (const arrival of [0,1]) {
    await t.test(`3A-01 ${pair}, arrival ${arrival}`, async () => {
      const holder=await customer(f), a=await activeAccount(w,holder,concurrentProduct), b=await activeAccount(w,holder,concurrentProduct);
      const funded=await deposit(w,a,'20000.00');
      if(pair==='crossed-transfers')await deposit(w,b,'20000.00');
      const interestPair=pair.startsWith('interest-') || pair==='reversal-transfer';
      if(interestPair){
        await activatedOn(w,a.id,m1);
        await movedTo(w,funded.accountMovementId ?? (await sql(f,'SELECT id FROM customer_account_movements WHERE account_id=$1',[a.id])).rows[0].id,m1);
        // Prepare a real accrued month, so both arrival orders test CREDIT, not an earlier SKIP LOCKED accrual.
        await call(f,()=>withTenant(f.tenantId,async client=>{
          await interest.lockAccountingDate(client,f.tenantId,monthEnd(m1));
          const account=(await interest.interestAccount(client,f.tenantId,a.id,'UPDATE'))!;
          const roles=(await interest.interestRoles(client,f.tenantId,account.branch_id,account.currency))!;
          await interest.accrueSegment(client,{tenantId:f.tenantId,account,start:m1,end:monthEnd(m1),kind:'REGULAR',
            actorId:INTEREST_EXECUTOR_ID,roles});
        }));
        assert.equal((await postings(w,a.id)).length,0,'credit is still pending before the controlled overlap');
      }
      const transfer=(origin=a,destination=b)=>({run:()=>call(f,()=>transfers.createTransfer(req(f,w.teller,{holderClientId:holder,
        destinationAccountId:destination.id,amount:'1000.00',concept:'Cruce 3A-01',idempotencyKey:randomUUID()},{accountId:origin.id}))),
        afterLock:accountLock(origin.id)});
      const withdraw={run:()=>call(f,()=>withdrawals.createWithdrawal(req(f,w.teller,{holderClientId:holder,amount:'1000.00',
        idempotencyKey:randomUUID(),deliveredLines:[note(f,'1000.00',1)]},{accountId:a.id}))),afterLock:movReservation};
      let payment: { run: () => Promise<unknown>; afterLock: ReturnType<typeof accountLock> } | undefined;
      let loanId: string | undefined;
      if(pair.includes('payment')){
        loanId=await concurrentLoan(holder);
        const intent=(await call(f,()=>previewPayment(req(f,w.teller,{loanId,amount:1000,paymentType:'INSTALLMENT'}))) as any).intentToken;
        const key=randomUUID();
        payment={run:()=>call(f,()=>loanPayments.createLoanPayment(req(f,w.teller,{loanId,amount:'1000.00',paymentType:'INSTALLMENT',
          idempotencyKey:key,expectedIntent:intent,authorization:{identityVerified:true,method:'SIGNED_FORM',reference:'Prueba concurrencia'}},
        {accountId:a.id}))),afterLock:accountLock(a.id)};
      }
      const credit={run:()=>run(w),afterLock:movReservation};
      let reversal: typeof credit | undefined;
      if(pair==='reversal-transfer'){
        await run(w);
        const [posting]=await postings(w,a.id);
        const request=await call(f,()=>interest.requestInterestReversal(req(f,w.manager,{reason:'Corrección de prueba',
          idempotencyKey:randomUUID()},{postingId:posting!.id}))) as any;
        const item=(await call(f,()=>interest.pendingInterestReversals(req(f,w.approver))) as any).items.find((x:any)=>x.id===request.id);
        reversal={run:()=>call(f,()=>interest.decideInterestReversal(req(f,w.approver,{version:item.version},{reversalId:request.id}),'APPROVE')),
          afterLock:movReservation};
      }
      const operations=pair==='crossed-transfers'?[transfer(),transfer(b,a)]
        : pair==='payment-withdraw'?[payment!,withdraw] : pair==='payment-transfer'?[payment!,transfer()]
        : pair==='interest-withdraw'?[credit,withdraw] : pair==='interest-transfer'?[credit,transfer()]
        : pair==='interest-payment'?[credit,payment!] : [reversal!,transfer()];
      const results=await financialLockPair(pool,operations[arrival]!,operations[1-arrival]!);
      assert.ok(results.every(x=>x.status==='fulfilled'),JSON.stringify(results));
      if(interestPair)await run(w);
      const credited=(await postings(w,a.id)).filter(x=>x.status==='CREDITED').reduce((sum,x)=>sum+cents(x.amount),0n);
      const spent=pair==='crossed-transfers'?0n:pair.startsWith('payment-')?2000_00n:1000_00n;
      assert.equal(cents((await balance(w,a.id)).ledgerBalance),20000_00n-spent+credited);
      assert.equal((await balance(w,b.id)).ledgerBalance,pair==='crossed-transfers'?'20000.00':pair.endsWith('transfer')?'1000.00':'0.00');
      if(pair.startsWith('interest-'))assert.ok(credited>0n,'worker must credit once even after legitimate lock waiting');
      if(loanId)assert.equal((await sql(f,'SELECT count(*)::int AS n FROM payments WHERE tenant_id=$1 AND loan_id=$2',[f.tenantId,loanId])).rows[0].n,1);
      if(pair==='reversal-transfer')assert.equal((await postings(w,a.id))[0].status,'REVERSED');
      assert.equal((await reconciliation(w)).status,'RECONCILED');
    });
  }

  await t.test('07 concurrencia: retiro, transferencia y reverso mientras corre el worker; nunca saldo negativo', async () => {
    const holder = await customer(f), account = await activeAccount(w, holder), other = await activeAccount(w, holder);
    const moved = await deposit(w, account, '8000.00');
    await activatedOn(w, account.id, m1);
    await movedTo(w, moved.accountMovementId ?? (await sql(f, `SELECT id FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2`,
      [f.tenantId, account.id])).rows[0].id, m1);
    // Cada operación también se combina con el worker; la pareja retiro/transferencia
    // se exige por separado con barreras deterministas en la regresión 3A-01.
    const withdrawal = () => call(f, () => withdrawals.createWithdrawal(req(f, w.teller, { holderClientId: holder, amount: '3000.00',
      idempotencyKey: randomUUID(), deliveredLines: [note(f, '1000.00', 3)] }, { accountId: account.id }))).then(() => 'OK', error => error.code);
    const transfer = () => call(f, () => transfers.createTransfer(req(f, w.teller, { holderClientId: holder, destinationAccountId: other.id,
      amount: '2000.00', concept: 'Ahorro', idempotencyKey: randomUUID() }, { accountId: account.id }))).then(() => 'OK', error => error.code);
    const [, withdrawn] = await Promise.all([run(w), withdrawal()]);
    assert.equal(withdrawn, 'OK');
    const [, transferred] = await Promise.all([run(w), transfer()]);
    assert.equal(transferred, 'OK');
    await run(w);
    const credited = (await postings(w, account.id)).reduce((sum, row) => sum + cents(row.amount), 0n);
    assert.ok(credited > 0n);
    assert.equal(cents((await balance(w, account.id)).ledgerBalance), 3000_00n + credited);
    // Reverso solicitado mientras corre otra pasada: una sola compensación.
    const [posting] = await postings(w, account.id);
    const requested = await call(f, () => interest.requestInterestReversal(req(f, w.manager, { reason: 'Tasa mal configurada',
      idempotencyKey: randomUUID() }, { postingId: posting!.id }))) as any;
    const pending = (await call(f, () => interest.pendingInterestReversals(req(f, w.approver))) as any).items
      .find((item: any) => item.id === requested.id);
    const [decided] = await Promise.all([
      call(f, () => interest.decideInterestReversal(req(f, w.approver, { version: pending.version }, { reversalId: requested.id }), 'APPROVE')),
      run(w)]);
    assert.equal((decided as any).status, 'EXECUTED');
    assert.equal(cents((await balance(w, account.id)).ledgerBalance), 3000_00n);
  });

  await t.test('07b concurrencia: pago de préstamo desde la cuenta, cierre y cambio de tasa mientras corre el worker', async () => {
    const invoke = async (handler: RequestHandler, request: Request) => {
      let status = 200; let body: any; let error: unknown;
      await handler(request, { status(value: number) { status = value; return this; },
        json(value: unknown) { body = value; return this; } } as Response, value => { error = value; });
      if (error) throw error;
      return { status, body };
    };
    const payable = (await call(f, () => accounts.createProduct(req(f, f.ownerId, { code: 'AHO-INT-LP', productType: 'SAVINGS_DEMAND',
      version: { name: 'Ahorro con pagos', changeReason: 'Prueba', requiresIdentityDocument: false, loanPaymentsEnabled: true } }))) as any).id;
    await pastTerms(w, payable, m1, { annualRate: '6' });
    const holder = await customer(f), account = await activeAccount(w, holder, payable);
    const moved = await deposit(w, account, '20000.00');
    await activatedOn(w, account.id, m1);
    await movedTo(w, moved.accountMovementId ?? (await sql(f, `SELECT id FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2`,
      [f.tenantId, account.id])).rows[0].id, m1);
    // Préstamo desembolsado por los servicios reales; su cuota se paga desde la cuenta mientras se acreditan los intereses.
    const loanId = randomUUID();
    await sql(f, `INSERT INTO loans (id,tenant_id,client_id,loan_number,principal,currency,annual_interest_rate,installment_count,
        frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,approved_by,approved_at,
        policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES ($1,$2,$3,$4,12000,'DOP',0,2,'MONTHLY',$5::date,0,12000,'READY_FOR_DISBURSEMENT',$6,$6,now(),$7,'{}',$8,$8)`,
    [loanId, f.tenantId, holder, `INT-${loanId.slice(0, 12)}`, addDays(w.day, 30), f.ownerId, f.policyVersionId, f.branchId]);
    const schedule = generateSchedule({ principal: 12000, annualRate: 0, installments: 2, frequency: 'MONTHLY', firstPaymentDate: addDays(w.day, 30) });
    await sql(f, 'UPDATE loans SET total_payable=$2 WHERE id=$1',
      [loanId, minorToMoneyText(schedule.reduce((sum, item) => sum + moneyToMinor(item.totalAmount), 0n))]);
    const disbursement = req(f, f.ownerId, { expectedLoanId: loanId, method: 'TRANSFER', reason: 'Desembolso de prueba 3A' }, { id: loanId });
    const key = randomUUID();
    disbursement.get = ((name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined) as Request['get'];
    const disbursed = await call(f, () => invoke(postLoanDisbursement, disbursement));
    assert.ok([200, 201].includes(disbursed.status), JSON.stringify(disbursed.body));
    const intent = (await call(f, () => previewPayment(req(f, w.teller, { loanId, amount: 6000, paymentType: 'INSTALLMENT' }))) as any).intentToken;
    const payment = call(f, () => loanPayments.createLoanPayment(req(f, w.teller, { loanId, amount: '6000.00', paymentType: 'INSTALLMENT',
      idempotencyKey: randomUUID(), expectedIntent: intent,
      authorization: { identityVerified: true, method: 'SIGNED_FORM', reference: `AUT-${randomUUID().slice(0, 12)}` } }, { accountId: account.id })))
      .then(() => 'OK', error => error.code);
    // Cambio de tasa (vigencia futura) solicitado y aprobado a la vez: no altera lo ya devengado.
    const terms = (async () => {
      const created = await call(f, () => interest.requestInterestTerms(req(f, w.manager, { remunerated: true, annualRate: '9',
        dayCount: 'ACT_365F', balanceBasis: 'LEDGER', minBalance: '0', postingFrequency: 'MONTHLY', suspendedPolicy: 'ACCRUE',
        taxTreatment: 'NO_WITHHOLDING_DECLARED', taxBasis: 'Dictamen fiscal de prueba', effectiveFrom: monthStart(w.day, 1),
        reason: 'Nueva tasa', idempotencyKey: randomUUID() }, { productId: payable }))) as any;
      const view = (await call(f, () => interest.productInterestTerms(req(f, w.approver, {}, { productId: payable }))) as any).pending[0];
      return call(f, () => interest.decideInterestTerms(req(f, w.approver, { version: view.version }, { termsId: created.id }), 'APPROVED'));
    })().then(() => 'OK', error => error.code);
    const [, paid, changed] = await Promise.all([run(w), payment, terms]);
    assert.equal(paid, 'OK');
    assert.equal(changed, 'OK');
    await run(w);
    const [accrual] = await accruals(w, account.id);
    assert.equal(cents(accrual.amount), expectedCents(Array.from({ length: Number(monthEnd(m1).slice(8)) }, () => ({ eligible: '20000.00', rate: '6' }))));
    const [posting] = await postings(w, account.id);
    assert.equal(posting!.status, 'CREDITED');
    assert.equal(cents((await balance(w, account.id)).ledgerBalance), 20000_00n - 6000_00n + cents(posting!.amount));
    // Cierre a la vez que una liquidación: la base no deja cerrar con saldo o intereses pendientes.
    const detail = await call(f, () => accounts.accountDetail(req(f, f.ownerId, {}, { accountId: account.id }))) as any;
    const [closing] = await Promise.all([
      call(f, () => accounts.closeAccount(req(f, f.ownerId, { version: detail.version, reason: 'Cierre de prueba' }, { accountId: account.id })))
        .then(() => 'CLOSED', error => error.code ?? error.message),
      run(w)]);
    assert.notEqual(closing, 'CLOSED');
    assert.equal((await reconciliation(w)).status, 'RECONCILED');
  });

  await t.test('08 reversos: solicitud y decisión de personas distintas, asientos inversos, compensación y MOV; sin fondos, incidencia', async () => {
    const [first] = await postings(w, accountA.id);
    await assert.rejects(call(f, () => interest.requestInterestReversal(req(f, w.manager, { reason: 'x', idempotencyKey: randomUUID() },
      { postingId: first!.id }))));
    const requested = await call(f, () => interest.requestInterestReversal(req(f, w.manager, { reason: 'Error de condiciones',
      idempotencyKey: randomUUID() }, { postingId: first!.id }))) as any;
    const item = (await call(f, () => interest.pendingInterestReversals(req(f, w.manager))) as any).items.find((x: any) => x.id === requested.id);
    assert.equal(item.capabilities.canDecide, false);
    // Cartera asignada: fuera de ella el reverso no aparece en la bandeja ni se puede decidir; dentro, sí.
    const { accountWriteScope } = await import('../src/modules/accounts/account-portfolio-scope.js');
    const limited = { role: 'CUSTOM', permissions: ['accounts.interest.approve', 'portfolio.assigned'] } as Access;
    const limitedQueue = async () => ((await call(f, () => interest.pendingInterestReversals(req(f, f.officerId, {}, {}, limited))) as any).items as any[])
      .some((x: any) => x.id === requested.id);
    const passesScope = async () => {
      const request = req(f, f.officerId, {}, { reversalId: requested.id }, limited);
      (request as unknown as { auth: Record<string, unknown> }).auth.roleCode = 'CUSTOM';
      let status = 0, passed = false;
      const response = { status: (code: number) => { status = code; return { json: () => undefined }; } };
      await call(f, () => accountWriteScope('interestReversal')(request, response as never, () => { passed = true; }) as Promise<void>);
      assert.equal(passed, status === 0);
      return passed;
    };
    const assignHolder = (user: string | null) => sql(f, `UPDATE clients SET assigned_to=$3 WHERE tenant_id=$1 AND id IN
      (SELECT client_id FROM customer_account_parties WHERE tenant_id=$1 AND account_id=$2 AND valid_until IS NULL)`, [f.tenantId, accountA.id, user]);
    assert.equal(await limitedQueue(), false);
    assert.equal(await passesScope(), false);
    const { insertAssignment } = await import('../src/modules/business-officers/business-officers.repository.js');
    await withBranch(f, () => withTenant(f.tenantId, c => insertAssignment(c, { tenantId: f.tenantId, officerUserId: f.officerId,
      reason: 'Prueba de cartera', effectiveFrom: null, effectiveUntil: null, assignedBy: f.ownerId })));
    await assignHolder(f.officerId);
    assert.equal(await limitedQueue(), true);
    assert.equal(await passesScope(), true);
    await assignHolder(null);
    await rejects(call(f, () => interest.decideInterestReversal(req(f, w.manager, { version: item.version }, { reversalId: requested.id }), 'APPROVE')),
      'ACCOUNT_INTEREST_SELF_DECISION', 403);
    // Una segunda solicitud viva para la misma acreditación no existe.
    await assert.rejects(call(f, () => interest.requestInterestReversal(req(f, w.approver, { reason: 'Duplicada', idempotencyKey: randomUUID() },
      { postingId: first!.id }))));
    const before = cents((await balance(w, accountA.id)).ledgerBalance);
    const expenseBefore = cents(await roleBalance(w, 'CUSTOMER_SAVINGS_INTEREST_EXPENSE'));
    const payableBefore = await roleBalance(w, 'CUSTOMER_SAVINGS_INTEREST_PAYABLE');
    const executed = await call(f, () => interest.decideInterestReversal(req(f, w.approver, { version: item.version },
      { reversalId: requested.id }), 'APPROVE')) as any;
    assert.equal(executed.status, 'EXECUTED');
    assert.equal(before - cents((await balance(w, accountA.id)).ledgerBalance), cents(first!.amount));
    assert.equal(cents(await roleBalance(w, 'CUSTOMER_SAVINGS_INTEREST_EXPENSE')) - expenseBefore, cents(first!.amount), 'el gasto se revierte');
    assert.equal(await roleBalance(w, 'CUSTOMER_SAVINGS_INTEREST_PAYABLE'), payableBefore, 'intereses por pagar sin cambio neto');
    const [reversedPosting] = await postings(w, accountA.id);
    assert.equal(reversedPosting!.status, 'REVERSED');
    assert.equal((await accruals(w, accountA.id))[0].status, 'REVERSED');
    const voucher = await call(f, () => interest.interestVoucher(req(f, f.ownerId, {}, { postingId: first!.id }))) as any;
    assert.equal(voucher.documentType, 'ACCOUNT_INTEREST_CREDIT');
    const reversal = await call(f, () => interest.interestVoucher(req(f, f.ownerId, {}, { postingId: first!.id }, {}, { type: 'reversal' }))) as any;
    assert.equal(reversal.snapshot.originalVoucherNumber, first!.voucher_number);
    assert.equal((await reconciliation(w)).status, 'RECONCILED');
    // El período revertido no se vuelve a acreditar solo.
    await run(w);
    assert.equal((await postings(w, accountA.id)).filter(row => row.start === first!.start).length, 1);
    // Sin disponible: incidencia REVIEW_REQUIRED, sin dinero; se cancela.
    const holder = await customer(f), poor = await activeAccount(w, holder), sink = await activeAccount(w, holder);
    const moved = await deposit(w, poor, '9000.00');
    await activatedOn(w, poor.id, m1);
    await movedTo(w, moved.accountMovementId ?? (await sql(f, `SELECT id FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2`,
      [f.tenantId, poor.id])).rows[0].id, m1);
    await run(w);
    const [poorPosting] = await postings(w, poor.id);
    const all = (await balance(w, poor.id)).availableBalance;
    await call(f, () => transfers.createTransfer(req(f, w.teller, { holderClientId: holder, destinationAccountId: sink.id, amount: all,
      concept: 'Vacía la cuenta', idempotencyKey: randomUUID() }, { accountId: poor.id })));
    const poorRequest = await call(f, () => interest.requestInterestReversal(req(f, w.manager, { reason: 'Sin fondos de prueba',
      idempotencyKey: randomUUID() }, { postingId: poorPosting!.id }))) as any;
    const poorItem = (await call(f, () => interest.pendingInterestReversals(req(f, w.approver))) as any).items.find((x: any) => x.id === poorRequest.id);
    const review = await call(f, () => interest.decideInterestReversal(req(f, w.approver, { version: poorItem.version },
      { reversalId: poorRequest.id }), 'APPROVE')) as any;
    assert.equal(review.status, 'REVIEW_REQUIRED');
    assert.equal((await balance(w, poor.id)).ledgerBalance, '0.00');
    assert.equal((await postings(w, poor.id))[0].status, 'CREDITED');
    const reviewItem = (await call(f, () => interest.pendingInterestReversals(req(f, w.approver))) as any).items.find((x: any) => x.id === poorRequest.id);
    await call(f, () => interest.cancelInterestReversal(req(f, w.approver, { version: reviewItem.version, reason: 'Se regulariza aparte' },
      { reversalId: poorRequest.id })));
  });

  await t.test('09 cierre: con interés pendiente no se cierra; la liquidación anticipada (persona) acredita hasta ayer', async () => {
    const holder = await customer(f), account = await activeAccount(w, holder), destination = await activeAccount(w, holder, w.products.plain.id);
    const moved = await deposit(w, account, '15000.00');
    await activatedOn(w, account.id, m1);
    await movedTo(w, moved.accountMovementId ?? (await sql(f, `SELECT id FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2`,
      [f.tenantId, account.id])).rows[0].id, m1);
    // Vacía la cuenta hoy: el saldo es cero, pero el interés de los días pasados sigue pendiente.
    await call(f, () => transfers.createTransfer(req(f, w.teller, { holderClientId: holder, destinationAccountId: destination.id,
      amount: '15000.00', concept: 'Traslado', idempotencyKey: randomUUID() }, { accountId: account.id })));
    const detail = await call(f, () => accounts.accountDetail(req(f, f.ownerId, {}, { accountId: account.id }))) as any;
    await rejects(call(f, () => accounts.closeAccount(req(f, f.ownerId, { version: detail.version, reason: 'Cierre de prueba' },
      { accountId: account.id }))), 'ACCOUNT_INTEREST_PENDING');
    const view = await summary(w, account.id);
    assert.equal(view.capabilities.canSettle, true);
    const key = randomUUID();
    const settled = await call(f, () => interest.settleAccountInterest(req(f, w.manager, { reason: 'Cierre solicitado por el titular',
      idempotencyKey: key }, { accountId: account.id }))) as any;
    const replay = await call(f, () => interest.settleAccountInterest(req(f, w.manager, { reason: 'Cierre solicitado por el titular',
      idempotencyKey: key }, { accountId: account.id }))) as any;
    assert.equal(replay.replayed, true);
    assert.equal(replay.postingId, settled.postingId);
    const early = await postings(w, account.id);
    assert.equal(early.at(-1)!.kind, 'EARLY');
    assert.equal(early.at(-1)!.end, addDays(w.day, -1));
    assert.ok((await accruals(w, account.id)).every(row => row.kind === 'EARLY' && row.created_by === w.manager));
    const interestBalance = (await balance(w, account.id)).availableBalance;
    await call(f, () => transfers.createTransfer(req(f, w.teller, { holderClientId: holder, destinationAccountId: destination.id,
      amount: interestBalance, concept: 'Intereses', idempotencyKey: randomUUID() }, { accountId: account.id })));
    const fresh = await call(f, () => accounts.accountDetail(req(f, f.ownerId, {}, { accountId: account.id }))) as any;
    const closed = await call(f, () => accounts.closeAccount(req(f, f.ownerId, { version: fresh.version, reason: 'Cierre de prueba' },
      { accountId: account.id }))) as any;
    assert.equal(closed.status, 'CLOSED');
    // El ejecutor técnico no hace liquidaciones anticipadas ni una persona devengos periódicos.
    await rejects(sql(f, `INSERT INTO customer_account_interest_accruals(tenant_id,account_id,product_id,branch_id,currency,kind,period_start,
        period_end,days,gross_interest,amount,status,created_by) VALUES($1,$2,$3,$4,'DOP','REGULAR',$5::date,$6::date,1,0,0,'ACCRUED',$7)`,
    [f.tenantId, accountA.id, w.products.monthly.id, f.branchId, monthStart(w.day), monthStart(w.day), w.manager]), 'ACCOUNT_INTEREST_EXECUTOR_INVALID');
  });

  await t.test('10 cuenta suspendida: sigue devengando (política) pero no acredita hasta reactivarse; queda registrado', async () => {
    const holder = await customer(f), account = await activeAccount(w, holder);
    const moved = await deposit(w, account, '12000.00');
    await activatedOn(w, account.id, m1);
    await movedTo(w, moved.accountMovementId ?? (await sql(f, `SELECT id FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2`,
      [f.tenantId, account.id])).rows[0].id, m1);
    const detail = await call(f, () => accounts.accountDetail(req(f, f.ownerId, {}, { accountId: account.id }))) as any;
    await call(f, () => accounts.suspendAccount(req(f, f.ownerId, { version: detail.version, reason: 'Suspensión de prueba' }, { accountId: account.id })));
    await run(w);
    assert.equal((await accruals(w, account.id))[0].status, 'ACCRUED');
    assert.equal((await postings(w, account.id)).length, 0);
    assert.equal((await balance(w, account.id)).ledgerBalance, '12000.00');
    assert.ok((await lastRun(w)).details.some((d: any) => d.accountId === account.id && d.reason === 'ACCOUNT_NOT_CREDITABLE'));
    const view = await summary(w, account.id);
    assert.equal(view.blocked.reason, 'ACCOUNT_NOT_CREDITABLE');
    const suspended = await call(f, () => accounts.accountDetail(req(f, f.ownerId, {}, { accountId: account.id }))) as any;
    await call(f, () => accounts.reactivateAccount(req(f, w.approver, { version: suspended.version, reason: 'Reactivación' }, { accountId: account.id })));
    await run(w);
    assert.equal((await postings(w, account.id))[0].status, 'CREDITED');
  });

  await t.test('11 sin remuneración, tasa 0% y préstamos/depósitos/retiros intactos', async () => {
    const holder = await customer(f), plain = await activeAccount(w, holder, w.products.plain.id);
    await deposit(w, plain, '5000.00');
    await activatedOn(w, plain.id, m0);
    // El producto sin condiciones remuneradas vigentes antes de hoy no devenga.
    const view = await summary(w, plain.id);
    assert.equal(view.currentTerms?.remunerated ?? false, true, 'condiciones aprobadas en 01 rigen desde hoy');
    await run(w);
    assert.equal((await accruals(w, plain.id)).length, 0);
    // Tasa 0% remunerada: tramos en cero y acreditación sin dinero, sin movimiento.
    const zeroProduct = (await call(f, () => accounts.createProduct(req(f, f.ownerId, { code: 'AHO-CERO', productType: 'SAVINGS_DEMAND',
      version: { name: 'Ahorro cero', changeReason: 'Prueba', requiresIdentityDocument: false } }))) as any).id;
    await pastTerms(w, zeroProduct, m1, { annualRate: '0' });
    const zeroAccount = await activeAccount(w, holder, zeroProduct);
    await deposit(w, zeroAccount, '5000.00');
    await activatedOn(w, zeroAccount.id, m1);
    await run(w);
    assert.deepEqual((await accruals(w, zeroAccount.id)).map(row => row.amount), ['0.00']);
    assert.deepEqual((await postings(w, zeroAccount.id)).map(row => [row.status, row.voucher_number]), [['NO_INTEREST', null]]);
    assert.equal((await balance(w, zeroAccount.id)).ledgerBalance, '5000.00');
  });

  await t.test('12 seguridad: inmutabilidad, origen de los movimientos, RLS, permisos y ejecutor oculto', async () => {
    const [accrual] = await accruals(w, accountA.id);
    await rejects(sql(f, 'UPDATE customer_account_interest_accruals SET amount=amount+1 WHERE id=$1', [accrual.id]), 'ACCOUNT_INTEREST_IMMUTABLE');
    await rejects(sql(f, 'DELETE FROM customer_account_interest_postings WHERE account_id=$1', [accountA.id]), 'ACCOUNT_INTEREST_IMMUTABLE');
    await assert.rejects(sql(f, 'TRUNCATE customer_account_interest_vouchers'));
    await rejects(withBranch(f, () => withTenant(f.tenantId, client => ledger.postMovement(client, { tenantId: f.tenantId, accountId: accountA.id,
      movementType: 'INTEREST_CREDIT', direction: 'CREDIT', amount: '10.00', currency: 'DOP', operationalDate: w.day, actorId: f.ownerId,
      sourceModule: 'accounts', sourceType: 'customer_account_interest_posting', sourceId: randomUUID(), idempotencyKey: randomUUID(),
      accountingEventId: null }))), 'ACCOUNT_');
    // Otra empresa no ve nada de esta.
    const other = await world('otra', { interestRoles: false });
    const leaked = (await sql(other.f, `SELECT (SELECT count(*)::int FROM customer_account_interest_accruals) AS a,
        (SELECT count(*)::int FROM customer_account_interest_postings) AS p, (SELECT count(*)::int FROM account_product_interest_terms) AS t`)).rows[0];
    assert.deepEqual(leaked, { a: 0, p: 0, t: 0 });
    await rejects(call(other.f, () => interest.accountInterest(req(other.f, other.f.ownerId, {}, { accountId: accountA.id }))), 'ACCOUNT_NOT_FOUND', 404);
    // Sin cuentas contables de intereses no hay devengo: queda registrado como bloqueo.
    const product = (await call(other.f, () => accounts.createProduct(req(other.f, other.f.ownerId, { code: 'AHO-X', productType: 'SAVINGS_DEMAND',
      version: { name: 'Ahorro', changeReason: 'Prueba', requiresIdentityDocument: false } }))) as any).id;
    await pastTerms(other, product, m1);
    const holder = await customer(other.f), account = await activeAccount(other, holder, product);
    await synthetic(other, account.id, 'CREDIT', '1000.00', m1);
    await activatedOn(other, account.id, m1);
    await runner.runInterest({ tenantId: other.f.tenantId });
    assert.equal((await accruals(other, account.id)).length, 0);
    assert.ok((await lastRun(other)).details.some((d: any) => d.reason === 'ACCOUNTING_NOT_CONFIGURED'));
    // Permisos nuevos, solo del propietario al conceder; el ejecutor no aparece en Usuarios ni su rol en Roles.
    for (const permission of ['accounts.interest.manage', 'accounts.interest.approve', 'accounts.interest.reverse']) {
      assert.equal(OWNER_ONLY_GRANT_PERMISSIONS.includes(permission as never), true, permission);
    }
    const membership = (await sql(f, `SELECT m.is_active, r.permissions, r.code FROM memberships m JOIN roles r ON r.id=m.role_id
      WHERE m.tenant_id=$1 AND m.user_id=$2`, [f.tenantId, INTEREST_EXECUTOR_ID])).rows[0];
    assert.equal(membership.is_active, false);
    assert.deepEqual(membership.permissions, []);
    const respond = async (handler: (...args: any[]) => unknown) => {
      let body: unknown; let failure: unknown;
      await call(f, async () => handler(req(f, f.ownerId), { json(value: unknown) { body = value; return this; }, status() { return this; } },
        (error: unknown) => { failure = error; }));
      if (failure) throw failure;
      return body;
    };
    assert.ok(!JSON.stringify(await respond(getUsers)).includes(INTEREST_EXECUTOR_ID));
    assert.ok(!JSON.stringify(await respond(getRoles)).includes('SYSTEM_INTEREST'));
    // Sin declaración de conflictos vigente no se decide un reverso.
    const undeclared = await member(f, 'sin-declaracion');
    const [posting] = (await postings(w, accountA.id)).filter(row => row.status === 'CREDITED');
    const request = await call(f, () => interest.requestInterestReversal(req(f, w.manager, { reason: 'Prueba de declaración',
      idempotencyKey: randomUUID() }, { postingId: posting!.id }))) as any;
    await rejects(call(f, () => interest.decideInterestReversal(req(f, undeclared, { version: 1 }, { reversalId: request.id }), 'APPROVE')),
      'CONFLICT_DECLARATION_REQUIRED', 409);
    await call(f, () => interest.cancelInterestReversal(req(f, w.manager, { version: 1, reason: 'Fin de la prueba' }, { reversalId: request.id })));
  });

  await t.test('13 licencia comercial y autorización regulatoria: sin ellas no hay devengo; al volver, retoma sin perder días', async () => {
    const lic = await world('licencia');
    const product = (await call(lic.f, () => accounts.createProduct(req(lic.f, lic.f.ownerId, { code: 'AHO-L', productType: 'SAVINGS_DEMAND',
      version: { name: 'Ahorro', changeReason: 'Prueba', requiresIdentityDocument: false } }))) as any).id;
    await pastTerms(lic, product, m0);
    const holder = await customer(lic.f), account = await activeAccount(lic, holder, product);
    await synthetic(lic, account.id, 'CREDIT', '20000.00', m0);
    await activatedOn(lic, account.id, m0);
    const restoreSubscription=await expiredAccountSubscription((text,values)=>sql(lic.f,text,values),lic.f.tenantId);
    clearSimulation(lic.f.tenantId);
    await runner.runInterest({ tenantId: lic.f.tenantId });
    assert.equal((await accruals(lic, account.id)).length, 0);
    assert.ok((await lastRun(lic)).details.some((d: any) => d.reason === 'COMMERCIAL_UNAVAILABLE'));
    await restoreSubscription(); await simulate(lic.f);
    await authorizeTenant(lic.f, 'REVOKED');
    await runner.runInterest({ tenantId: lic.f.tenantId });
    assert.equal((await accruals(lic, account.id)).length, 0);
    assert.ok((await lastRun(lic)).details.some((d: any) => d.reason === 'AUTHORIZATION_REQUIRED'));
    await authorizeTenant(lic.f, 'GRANTED');
    await runner.runInterest({ tenantId: lic.f.tenantId });
    const rows = await accruals(lic, account.id);
    assert.deepEqual(rows.map(row => row.start), [m0, m1], 'retoma desde el cursor, sin perder meses');
  });

  await t.test('14 período contable cerrado: el devengo de ese mes espera y se registra', async () => {
    const closed = await world('periodo');
    const product = (await call(closed.f, () => accounts.createProduct(req(closed.f, closed.f.ownerId, { code: 'AHO-P', productType: 'SAVINGS_DEMAND',
      version: { name: 'Ahorro', changeReason: 'Prueba', requiresIdentityDocument: false } }))) as any).id;
    await pastTerms(closed, product, m1);
    const holder = await customer(closed.f), account = await activeAccount(closed, holder, product);
    await synthetic(closed, account.id, 'CREDIT', '20000.00', m1);
    await activatedOn(closed, account.id, m1);
    const period = (await sql(closed.f, 'SELECT period_id AS id FROM accounting_period_for_date_124($1,$2::date)', [closed.f.tenantId, monthEnd(m1)])).rows[0].id;
    await history(closed, client => client.query(`UPDATE accounting_periods SET status='CLOSED', closed_by=$3, closed_at=now(),
        closed_reason='Cierre de prueba' WHERE tenant_id=$1 AND id=$2`, [closed.f.tenantId, period, closed.f.ownerId]).then(() => undefined),
    ['accounting_periods']);
    await runner.runInterest({ tenantId: closed.f.tenantId });
    assert.equal((await accruals(closed, account.id)).length, 0);
    assert.ok((await lastRun(closed)).details.some((d: any) => d.reason === 'ACCOUNTING_PERIOD_CLOSED'));
    await history(closed, client => client.query(`UPDATE accounting_periods SET status='OPEN', closed_by=NULL, closed_at=NULL,
        closed_reason=NULL WHERE tenant_id=$1 AND id=$2`, [closed.f.tenantId, period]).then(() => undefined), ['accounting_periods']);
    await runner.runInterest({ tenantId: closed.f.tenantId });
    assert.equal((await accruals(closed, account.id)).length, 1);
  });

  await t.test('15 schema confirmado y consulta diaria acotada', async () => {
    assert.equal(await runner.interestSchemaState(), 'READY');
    const detailDays = await call(f, () => interest.accountInterestDaily(req(f, f.ownerId, {}, { accountId: accountA.id }, {},
      { from: m0, to: monthEnd(m0) }))) as any;
    assert.equal(detailDays.items.length, Number(monthEnd(m0).slice(8)));
    await rejects(call(f, () => interest.accountInterestDaily(req(f, f.ownerId, {}, { accountId: accountA.id }, {},
      { from: '2020-01-01', to: '2022-01-01' }))), 'ACCOUNT_INTEREST_RANGE_TOO_LONG', 400);
  });

  await t.test('226 · de devengo a pago retenido y restitución, con stock y exclusión', {
    skip: process.env.EXTERNAL_INTEREST_226_TEST !== '1'
  }, async () => {
    const { externalCashInterest } = await import('../src/modules/accounts/external-cash-interest.service.js');
    const { externalInterestPreparation } = await import('../src/modules/accounts/external-interest-preparation.js');
    const fixture = await world('EFECTIVO 226');
    const x = fixture.f;
    const productId = fixture.products.monthly.id as string;
    const a = await activeAccount(fixture,await customer(x));
    const start = monthStart(fixture.day,-1);
    const end = monthEnd(start);
    await pastTerms(fixture,productId,start,{ annualRate:'7.3' });
    const put = await deposit(fixture,a,'50000.00');
    await activatedOn(fixture,a.id,start);
    await movedTo(fixture,put.body?.accountMovementId ?? put.accountMovementId ?? (await sql(x,
      'SELECT id FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2',[x.tenantId,a.id])).rows[0].id,start);
    const invoke = (handler: ReturnType<typeof externalCashInterest>,actor: string,body: object,params: Record<string,string>) =>
      call(x,() => new Promise<any>((resolve,reject) => {
        const response = { setHeader() {}, json:resolve } as unknown as Response;
        void handler(req(x,actor,body,params),response,reject);
      }));
    const cmd = (action: Parameters<typeof externalCashInterest>[0],actor: string,body: object,params: Record<string,string>) =>
      invoke(externalCashInterest(action),actor,body,params);
    const accrued = await call(x,() => withTenant(x.tenantId,async client => {
      await ensureInterestExecutor(client);
      await ensureInterestExecutorMembership(client,x.tenantId);
      await interest.lockAccountingDate(client,x.tenantId,end);
      const account = await interest.interestAccount(client,x.tenantId,a.id,'UPDATE');
      const roles = await interest.interestRoles(client,x.tenantId,x.branchId,'DOP');
      assert.ok(account && roles);
      return interest.accrueSegment(client,{ tenantId:x.tenantId,account,start,end,kind:'REGULAR',
        actorId:INTEREST_EXECUTOR_ID,roles });
    }));
    const policyId = randomUUID(), modeId = randomUUID(), preparation = randomUUID();
    const identities = { productId,accountId:a.id };
    for (const [id,kind,data] of [
      [policyId,'POLICY',{enabled:true}],
      [modeId,'PRODUCT',{parentId:policyId,mode:'CASH',accountingReference:'Contable sintético',fiscalReference:'Fiscal sintético'}],
      [preparation,'REQUEST',{parentId:modeId,startsOn:start,endsOn:end,evidenceReference:'Titular sintético aprobado'}]
    ] as const) {
      await invoke(externalInterestPreparation(kind,'propose'),fixture.manager,{ id,reason:'Preparación sintética',...data },identities);
      await invoke(externalInterestPreparation(kind,'decide'),fixture.approver,
        {status:'APPROVED',reason:'Decisión sintética'},{...identities,preparationId:id});
    }
    const ruleId = randomUUID();
    const reserved = {accountId:a.id,operationId:preparation};
    const expires = {expiresAt:new Date(Date.now()+3600000).toISOString()};
    await rejects(cmd('reserve',fixture.approver,expires,reserved),'EXTERNAL_INTEREST_RULE_INVALID_226');
    const accounts = (await sql(x,"SELECT role_code,account_id FROM accounting_account_roles WHERE tenant_id=$1 AND status='ACTIVE' AND currency='DOP'",
      [x.tenantId])).rows;
    const taxAccountId = (await sql(x,"INSERT INTO accounting_chart_of_accounts (tenant_id,parent_id,code,name,account_type,normal_balance,allows_posting,created_by)"
      +" SELECT $1,id,'2981','Retención sintética','LIABILITY','CREDIT',true,$2 FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='29' RETURNING id",
      [x.tenantId,x.ownerId])).rows[0].id;
    await cmd('propose',fixture.manager,{
      id:ruleId,currency:'DOP',effectiveFrom:fixture.day,effectiveUntil:null,enabled:true,
      payableAccountId:accounts.find(row => row.role_code==='CUSTOMER_SAVINGS_INTEREST_PAYABLE')?.account_id,
      cashAccountId:accounts.find(row => row.role_code==='CASHIER_CASH_CONTROL')?.account_id,
      taxAccountId,taxMode:'WITHHOLD',rateBps:1000,exemptThrough:'0.00',evidence:'Dictamen sintético'
    },{productId});
    await rejects(cmd('decide',fixture.manager,{decision:'APPROVED'},{productId,operationId:ruleId}),'EXTERNAL_INTEREST_FORBIDDEN_226');
    await cmd('decide',fixture.approver,{decision:'APPROVED'},{productId,operationId:ruleId});
    assert.equal((await cmd('reserve',fixture.approver,expires,reserved)).state,'RESERVED');
    assert.equal((await cmd('reserve',fixture.approver,expires,reserved)).state,'REPLAY');
    await rejects(sql(x,"INSERT INTO external_interest_cash_postings_226 (tenant_id,id,kind,actor_id) VALUES ($1,$2,'PAYMENT',$3)",
      [x.tenantId,randomUUID(),fixture.approver]),'EXTERNAL_INTEREST_FORBIDDEN_226');
    await run(fixture);
    assert.equal((await postings(fixture,a.id)).length,0);

    const cashSessionId = (await sql(x,"SELECT id FROM cash_sessions WHERE tenant_id=$1 AND status='OPEN'",[x.tenantId])).rows[0].id;
    const net = cents(accrued.amount)*9n/10n;
    assert.equal(net%100n,0n);
    const coins = note(x,'1.00',Number(net/100n));
    const paymentId = randomUUID();
    const tender = {id:paymentId,ruleId,cashSessionId,evidence:'Constancia sintética de entrega',lines:[coins]};
    await rejects(cmd('pay',fixture.teller,tender,reserved),'CASH_DENOMINATION_INSUFFICIENT_INVENTORY');
    assert.equal((await sql(x,'SELECT id FROM external_interest_cash_postings_226 WHERE tenant_id=$1',[x.tenantId])).rowCount,0);
    await call(x,() => withTenant(x.tenantId,client => denominations.recordDenominationMovements(client,{
      tenantId:x.tenantId,branchId:x.branchId,cashRegisterId:x.registerId,cashSessionId,cashierUserId:fixture.teller,
      currency:'DOP',direction:'IN',sourceType:'FUND_DELIVERY',sourceId:randomUUID(),operationalDate:fixture.day,
      actorId:x.ownerId,lines:[coins]
    })));
    const before = await balance(fixture,a.id);
    const payments = await Promise.all([cmd('pay',fixture.teller,tender,reserved),cmd('pay',fixture.teller,tender,reserved)]);
    assert.deepEqual(payments.map(result => result.replayed).sort(),[false,true]);
    assert.equal(cents(payments[0].withheld),cents(accrued.amount)-net);
    assert.equal(cents(payments[0].net),net);
    assert.equal((await balance(fixture,a.id)).ledgerBalance,before.ledgerBalance);
    assert.equal(await roleBalance(fixture,'CUSTOMER_SAVINGS_INTEREST_PAYABLE'),'0.00');

    const original = {accountId:a.id,operationId:paymentId};
    await cmd('request-return',fixture.manager,{reason:'Restitución sintética',evidence:'Efectivo reintegrado de prueba'},original);
    await cmd('approve-return',fixture.approver,{withholdingUnremitted:true},original);
    const returned = await cmd('return',fixture.teller,{id:randomUUID(),cashSessionId,evidence:'Confirmación sintética',lines:[coins]},original);
    assert.equal(returned.kind,'RETURN');
    assert.equal(await roleBalance(fixture,'CUSTOMER_SAVINGS_INTEREST_PAYABLE'),accrued.amount);
    assert.equal((await balance(fixture,a.id)).ledgerBalance,before.ledgerBalance);
  });

  await t.test('227 · orden simulada incierta, evidencia repetida, confirmación y devolución', {
    skip: process.env.EXTERNAL_INTEREST_227_TEST !== '1'
  }, async () => {
    const { bankInterest } = await import('../src/modules/accounts/interest-bank.service.js');
    const { externalCashInterest } = await import('../src/modules/accounts/external-cash-interest.service.js');
    const { externalInterestPreparation } = await import('../src/modules/accounts/external-interest-preparation.js');
    const fixture = await world('BANCO 227');
    const x = fixture.f;
    const productId = fixture.products.monthly.id as string;
    const a = await activeAccount(fixture,await customer(x));
    const start = monthStart(fixture.day,-1);
    const end = monthEnd(start);
    await pastTerms(fixture,productId,start,{ annualRate:'7.3' });
    const put = await deposit(fixture,a,'50000.00');
    await activatedOn(fixture,a.id,start);
    await movedTo(fixture,put.body?.accountMovementId ?? put.accountMovementId ?? (await sql(x,
      'SELECT id FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2',[x.tenantId,a.id])).rows[0].id,start);
    const invoke = (handler: ReturnType<typeof externalCashInterest>,actor: string,body: object,params: Record<string,string>) =>
      call(x,() => new Promise<any>((resolve,reject) => {
        const response = { setHeader() {}, json:resolve } as unknown as Response;
        void handler(req(x,actor,body,params),response,reject);
      }));
    const cmd = (action: Parameters<typeof bankInterest>[0],actor: string,body: object,params: Record<string,string>) =>
      invoke(bankInterest(action),actor,body,params);
    const accrued = await call(x,() => withTenant(x.tenantId,async client => {
      await ensureInterestExecutor(client);
      await ensureInterestExecutorMembership(client,x.tenantId);
      await interest.lockAccountingDate(client,x.tenantId,end);
      const account = await interest.interestAccount(client,x.tenantId,a.id,'UPDATE');
      const roles = await interest.interestRoles(client,x.tenantId,x.branchId,'DOP');
      assert.ok(account && roles);
      return interest.accrueSegment(client,{ tenantId:x.tenantId,account,start,end,kind:'REGULAR',
        actorId:INTEREST_EXECUTOR_ID,roles });
    }));
    const policyId = randomUUID(), modeId = randomUUID(), preparation = randomUUID();
    const identities = { productId,accountId:a.id };
    for (const [id,kind,data] of [
      [policyId,'POLICY',{enabled:true}],
      [modeId,'PRODUCT',{parentId:policyId,mode:'BANK_TRANSFER',accountingReference:'Contable sintético',fiscalReference:'Fiscal sintético'}],
      [preparation,'REQUEST',{parentId:modeId,startsOn:start,endsOn:end,evidenceReference:'Titular sintético aprobado'}]
    ] as const) {
      await invoke(externalInterestPreparation(kind,'propose'),fixture.manager,{ id,reason:'Preparación sintética',...data },identities);
      await invoke(externalInterestPreparation(kind,'decide'),fixture.approver,
        {status:'APPROVED',reason:'Decisión sintética'},{...identities,preparationId:id});
    }
    const bank = await sql(x,"INSERT INTO accounting_chart_of_accounts (tenant_id,parent_id,code,name,account_type,normal_balance,allows_posting,controlled_by,created_by)"
      +" SELECT $1,id,'1191','Banco sintético 227','ASSET','DEBIT',true,'BANK',$2 FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='11' RETURNING id",
      [x.tenantId,x.ownerId]);
    const bankGl=bank.rows[0].id;
    const bankId=(await sql(x,"INSERT INTO accounting_bank_accounts (tenant_id,branch_id,name,currency,gl_account_id,created_by)"
      +" VALUES($1,$2,'Banco de simulación','DOP',$3,$4) RETURNING id",[x.tenantId,x.branchId,bankGl,x.ownerId])).rows[0].id;
    await sql(x,"INSERT INTO interest_bank_sandbox_227 (tenant_id,bank_account_id) VALUES($1,$2)",[x.tenantId,bankId]);
    const payable=(await sql(x,"SELECT account_id FROM accounting_account_roles WHERE tenant_id=$1 AND role_code='CUSTOMER_SAVINGS_INTEREST_PAYABLE' AND status='ACTIVE'",
      [x.tenantId])).rows[0].account_id;
    const ruleId=randomUUID();
    await invoke(externalCashInterest('propose','BANK_TRANSFER'),fixture.manager,{
      id:ruleId,currency:'DOP',effectiveFrom:fixture.day,effectiveUntil:null,enabled:true,
      payableAccountId:payable,cashAccountId:bankGl,taxAccountId:null,taxMode:'EXEMPT',rateBps:0,
      exemptThrough:'0.00',evidence:'Exención sintética de la prueba'
    },{productId});
    await invoke(externalCashInterest('decide','BANK_TRANSFER'),fixture.approver,{decision:'APPROVED'},{productId,operationId:ruleId});
    const beneficiaryId=randomUUID(), orderId=randomUUID();
    await cmd('beneficiary',fixture.manager,{id:beneficiaryId,destination:randomUUID()},identities);
    await rejects(cmd('approve-beneficiary',fixture.manager,{}, {...identities,operationId:beneficiaryId}),'BANK_INTEREST_FORBIDDEN_227');
    await cmd('approve-beneficiary',fixture.approver,{}, {...identities,operationId:beneficiaryId});
    const input={id:orderId,requestId:preparation,beneficiaryId,ruleId};
    const order={...identities,operationId:orderId};
    const initial=await balance(fixture,a.id);
    const created=await Promise.all([cmd('prepare',fixture.approver,input,order),cmd('prepare',fixture.approver,input,order)]);
    assert.deepEqual(created,[{id:orderId},{id:orderId}]);
    await rejects(cmd('command',fixture.approver,{action:'approve'},order),'BANK_INTEREST_FORBIDDEN_227');
    await cmd('command',fixture.manager,{action:'approve'},order);
    await cmd('command',fixture.teller,{action:'send'},order);
    const uncertain={eventId:randomUUID(),result:'UNCERTAIN'};
    await cmd('observe',fixture.teller,uncertain,order);
    await cmd('apply',fixture.teller,{eventId:uncertain.eventId},order);
    await rejects(cmd('command',fixture.manager,{action:'cancel'},order),'BANK_INTEREST_FORBIDDEN_227');
    await run(fixture);
    assert.equal((await postings(fixture,a.id)).length,0);
    assert.equal(await roleBalance(fixture,'CUSTOMER_SAVINGS_INTEREST_PAYABLE'),accrued.amount);
    const confirmed={eventId:randomUUID(),result:'CONFIRMED'};
    await cmd('observe',fixture.teller,confirmed,order);
    await cmd('observe',fixture.teller,confirmed,order);
    await rejects(cmd('observe',fixture.teller,{eventId:randomUUID(),result:'REJECTED'},order),'BANK_INTEREST_CONFLICT_227');
    await Promise.all([cmd('apply',fixture.teller,{eventId:confirmed.eventId},order),cmd('apply',fixture.teller,{eventId:confirmed.eventId},order)]);
    assert.equal(await roleBalance(fixture,'CUSTOMER_SAVINGS_INTEREST_PAYABLE'),'0.00');
    assert.equal((await balance(fixture,a.id)).ledgerBalance,initial.ledgerBalance);
    await cmd('command',fixture.manager,{action:'request-return'},order);
    await cmd('command',fixture.approver,{action:'approve-return',withholdingUnremitted:true},order);
    const reversal={eventId:randomUUID(),result:'REVERSED'};
    await cmd('observe',fixture.teller,reversal,order);
    await cmd('apply',fixture.teller,{eventId:reversal.eventId},order);
    assert.equal(await roleBalance(fixture,'CUSTOMER_SAVINGS_INTEREST_PAYABLE'),accrued.amount);
    const facts=await sql(x,'SELECT kind FROM interest_bank_facts_227 WHERE (tenant_id,id)=($1,$2) ORDER BY kind',[x.tenantId,orderId]);
    assert.deepEqual(facts.rows.map(row=>row.kind),['PAYMENT','RETURN']);
  });
});

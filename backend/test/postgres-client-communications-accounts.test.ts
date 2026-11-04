import assert from 'node:assert/strict';
import { grantPlatformEligibility } from './helpers/platform-eligibility.js';
import test from 'node:test';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request, RequestHandler, Response } from 'express';
import { authorizationDocument, signEnvelope, testSigner, trustFor } from './helpers/regulatory-signing.js';

/**
 * Cuentas de Clientes fase 2H: validación funcional integral sobre PostgreSQL
 * desechable. Una institución sintética atiende presencialmente a sus clientes con
 * cajero, supervisor, aprobador y propietario, y recorre en orden apertura,
 * depósito, retiro con aprobación y reverso, transferencia con aprobación y
 * reverso, pago de cuota y abono a capital desde la cuenta con su anulación,
 * débito automático por mandato (fondos insuficientes, reintentos, suspensión y
 * revocación) y estados de cuenta. Después de cada paso concilia todo: saldo y
 * disponible por cuenta contra lo esperado, subledger contra el pasivo del mayor,
 * partida doble, Caja física contra Caja contable, cobros contra allocations y
 * cuotas, comprobantes únicos. Ninguna diferencia se ajusta a mano.
 *
 * Además: préstamos sin Cuentas (cliente sin cuenta y empresa sin el módulo),
 * matriz de permisos y aislamiento, concurrencia en el mundo integrado y
 * revisión del worker. Licencia comercial (simulador de desarrollo) y
 * autorización regulatoria (firma efímera) son sintéticas y solo existen aquí.
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const trustDir = mkdtempSync(join(tmpdir(), 'accounts2h-trust-'));
const trustFile = join(trustDir, 'trust.json');
const signer = testSigner('regauth-integration-2h');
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

test('PostgreSQL 186: correos al cliente desde operaciones reales de ahorro', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { fakeRequest, seedCashTenant, withBranch, note } = await import('./helpers/cash-fixture.js');
  const { purgeTenant } = await import('./helpers/purge-tenant.js');
  const { useCashRecognition } = await import('./helpers/accounting-policy.js');
  const { currentTenantPolicy, recordTenantPolicyVersion } = await import('../src/core/policies/tenant-policy.service.js');
  const { postLoans, postLoanReview, postLoanDisbursement, getLoansById } = await import('../src/modules/loans/loans.controller.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { postPaymentVoid } = await import('../src/modules/payments/payment-void.service.js');
  const { previewPayment } = await import('../src/modules/payments/payment-preview.service.js');
  const { paymentDueContext } = await import('../src/modules/payments/payment-due-context.service.js');
  const { postLateFeeWaiver } = await import('../src/modules/collections/late-fee-waiver.service.js');
  const { postgresTestClock } = await import('./helpers/postgres-test-clock.js');
  const { generateSchedule } = await import('../src/modules/loans/amortization.service.js');
  const { moneyToMinor, minorToMoneyText } = await import('../src/shared/money.js');
  const accounts = await import('../src/modules/accounts/accounts.service.js');
  const deposits = await import('../src/modules/accounts/account-deposit.service.js');
  const withdrawals = await import('../src/modules/accounts/account-withdrawal.service.js');
  const operations = await import('../src/modules/accounts/account-operation.service.js');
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
  const { selectSimulation } = await import('../src/modules/subscriptions/dev-subscription.service.js');
  type Fixture = Awaited<ReturnType<typeof seedCashTenant>>;
  type Access = { role?: 'OWNER' | 'CUSTOM'; permissions?: string[] };

  const fixtures: Fixture[] = [];
  /** Hallazgos observados (no defectos de la prueba): se imprimen al final para el informe. */
  const findings: string[] = [];
  const users: string[] = [];
  t.after(async () => {
    const client = await pool.connect();
    try {
      for (const f of fixtures) await purgeTenant(client, f.tenantId);
      await client.query('DELETE FROM users WHERE id=ANY($1::uuid[])',
        [[...fixtures.flatMap(f => [f.ownerId, f.officerId, f.cashierId]), ...users]]);
    } finally { client.release(); await closeRegulatoryPool(); await pool.end(); }
    if (findings.length) console.log(`HALLAZGOS 2H: ${findings.join(' | ')}`);
  });

  // ---------------------------------------------------------------- utilidades
  const sql = (f: Fixture, text: string, values: unknown[] = []) =>
    withBranch(f, () => withTenant(f.tenantId, c => c.query(text, values)));
  const req = (f: Fixture, actor: string, body: unknown = {}, params: Record<string, string> = {}, access: Access = {},
    query: Record<string, unknown> = {}, branchContext = f.branchContext) => {
    const value = fakeRequest(f, actor, { role: access.role ?? 'OWNER', permissions: access.permissions ?? ['*'], body, params }) as Request;
    value.query = query as Request['query'];
    value.headers = {};
    (value as unknown as { branchContext: unknown }).branchContext = branchContext;
    (value as unknown as { auth: Record<string, unknown> }).auth.roleCode = access.role ?? 'OWNER';
    value.get = (() => undefined) as Request['get'];
    if (!value.path) Object.defineProperty(value, 'path', { value: '/', configurable: true });
    return value;
  };
  const call = <T>(f: Fixture, work: () => Promise<T>) => withBranch(f, work);
  async function invoke(handler: RequestHandler, request: Request) {
    let status = 200; let body: any; let error: unknown;
    await handler(request, { status(value: number) { status = value; return this; }, setHeader() { return this; },
      json(value: unknown) { body = value; return this; } } as unknown as Response, value => { error = value; });
    if (error) throw error;
    return { status, body };
  }
  async function rejects(work: Promise<unknown>, code: string, status?: number) {
    await assert.rejects(work, (error: { code?: string; status?: number; message?: string }) => {
      assert.equal(String(error.code ?? '').includes(code) || String(error.message).includes(code), true,
        `${error.code} ${error.message} ≠ ${code}`);
      if (status) assert.equal(error.status, status);
      return true;
    });
  }
  const minor = (value: string | number) => moneyToMinor(typeof value === 'number' ? value.toFixed(2) : value);
  const text = (value: bigint) => minorToMoneyText(value);
  const simulate = (f: Fixture) => withTenant(f.tenantId, c => selectSimulation(c, f.tenantId, { plan: 'ESSENTIAL', cycle: 'MONTHLY',
    status: 'ACTIVE', usage: { users: 0, clients: 0, loans: 0, branches: 0, loanProducts: 0 } }));
  async function authorizeTenant(f: Fixture) {
    const installationId = (await pool.query<{ id: string }>('SELECT platform_installation_id_161() AS id')).rows[0]!.id;
    const document = authorizationDocument({ tenantId: f.tenantId, installationId, signer, legalId: { type: 'RNC', number: TEST_RNC },
      sequence: 1, previousAuthorizationId: null, action: 'GRANTED' });
    await importVerifiedAuthorization({ tenantId: f.tenantId, verified: verifyEnvelope(signEnvelope(document, signer)),
      via: 'ON_PREMISES_IMPORT', importedBy: 'operator:test-2h', url: process.env.DATABASE_URL });
    await grantPlatformEligibility(f.tenantId);
  }
  async function member(f: Fixture, label: string, membershipRole: 'ADMIN' | 'CUSTOM' = 'ADMIN') {
    const id = randomUUID();
    users.push(id);
    await pool.query(`INSERT INTO users(id,name,username,email,password_hash) VALUES($1,$2,$3,$4,'x')`,
      [id, label, `${label}-${id.slice(0, 8)}`, `${id}@example.test`]);
    await sql(f, `INSERT INTO memberships(tenant_id,user_id,role,role_id)
      SELECT $1,$2,$3,id FROM roles WHERE tenant_id=$1 ORDER BY is_owner DESC LIMIT 1`, [f.tenantId, id, membershipRole]);
    return id;
  }
  async function customer(f: Fixture, firstName: string, withIdentityDocument = true) {
    const id = randomUUID();
    const document = `0${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}2`;
    await sql(f, `INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
        approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,document_type,document_number)
      VALUES ($1,$2,$3,'Sintético 2H','8095550200',$4,$4,now(),'APPROVED','ACTIVE',$5,'{}',$6,$6,'CEDULA',$7)`,
    [id, f.tenantId, firstName, f.ownerId, f.policyVersionId, f.branchId, document]);
    if (withIdentityDocument) {
      const fileId = randomUUID();
      await sql(f, `INSERT INTO stored_files (id,tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,
          malware_scan_status,created_by) VALUES ($1,$2,$3,'cedula-sintetica.pdf','application/pdf','pdf',100,repeat('b',64),'CLEAN',$4)`,
      [fileId, f.tenantId, `fixture-2h-${fileId}`, f.ownerId]);
      await sql(f, `INSERT INTO client_identity_documents (tenant_id,client_id,file_id,document_type,side,version,created_by)
        VALUES ($1,$2,$3,'CEDULA','FRONT',1,$4)`, [f.tenantId, id, fileId, f.ownerId]);
    }
    return id;
  }
  const declare = (f: Fixture, actor: string, body: Record<string, unknown> = { statement: 'NO_RELEVANT_RELATIONSHIPS' }) =>
    call(f, () => identity.submitDeclaration(req(f, actor, body)));
  async function liabilityRole(f: Fixture) {
    await sql(f, `WITH parent AS (SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='29'),
        created AS (INSERT INTO accounting_chart_of_accounts(tenant_id,parent_id,code,name,account_type,normal_balance,allows_posting,created_by)
          SELECT $1,parent.id,'2920','Depósitos de clientes a la vista','LIABILITY','CREDIT',true,$2 FROM parent RETURNING id)
      INSERT INTO accounting_account_roles(tenant_id,branch_id,role_code,currency,account_id,change_reason,created_by)
        SELECT $1,NULL,'CUSTOMER_DEPOSITS_LIABILITY','DOP',id,'Pasivo de depósitos de prueba 2H',$2 FROM created`, [f.tenantId, f.ownerId]);
  }
  const today = async (f: Fixture) =>
    (await sql(f, `SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`, [f.tenantId])).rows[0].d as string;
  const FUND: Array<[string, number]> = [['2000.00', 40], ['1000.00', 40], ['500.00', 40], ['100.00', 50]];
  const FUND_TOTAL = FUND.reduce((sum, [face, quantity]) => sum + minor(face) * BigInt(quantity), 0n);
  async function openSession(f: Fixture, responsible: string) {
    const date = await today(f);
    return withBranch(f, () => withTenant(f.tenantId, async client => {
      const session = await cashRepository.openSession(client, {
        tenantId: f.tenantId, branchId: f.branchId, registerId: f.registerId, actorId: f.ownerId, responsibleUserId: responsible,
        currency: f.currency, operationalDate: date, openingAmount: Number(text(FUND_TOTAL)), idempotencyKey: randomUUID(),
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
  const lines = (f: Fixture, items: Array<[string, number]>) => items.map(([face, quantity]) => note(f, face, quantity));
  const THRESHOLD = minor('2500.00');

  // ------------------------------------------------------------- la institución
  const client0 = await pool.connect();
  let f: Fixture;
  try {
    f = await seedCashTenant(client0, { label: 'Financiera 2H' });
    fixtures.push(f);
    await client0.query('UPDATE organizations SET timezone=$2 WHERE id=$1', [f.tenantId, zoneAtLocalHour(12)]);
    await useCashRecognition(client0, f.tenantId, f.ownerId);
    await currentTenantPolicy(client0, f.tenantId);
    await client0.query(`UPDATE organizations SET tax_id_type='RNC', tax_id=$2, require_identity_document_for_disbursement=false,
      require_signed_contract_for_disbursement=false, require_signed_contract_copy_for_disbursement=false WHERE id=$1`,
    [f.tenantId, TEST_RNC]);
    await client0.query(`INSERT INTO subscriptions (tenant_id,plan_id,status,trial_ends_at)
      SELECT $1,id,'TRIALING',now()+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [f.tenantId]);
  } finally { client0.release(); }
  await simulate(f);
  await authorizeTenant(f);
  await liabilityRole(f);
  const admin = f.ownerId;
  const teller = await member(f, 'cajero-2h');
  const supervisor = await member(f, 'supervisor-2h');
  const approver = await member(f, 'aprobador-2h');
  for (const actor of [admin, teller, supervisor, approver]) await declare(f, actor);
  const sessionId = await openSession(f, teller);
  const day = await today(f);

  /** Saldos esperados por cuenta, en centavos: la verdad independiente contra la que se concilia. */
  const expected = new Map<string, bigint>();
  const tracked = new Map<string, string>();
  const credit = (accountId: string, amount: string) => expected.set(accountId, (expected.get(accountId) ?? 0n) + minor(amount));
  const debit = (accountId: string, amount: string) => expected.set(accountId, (expected.get(accountId) ?? 0n) - minor(amount));
  /**
   * Efectivo que entrega el titular. Desde el umbral de doble control del producto el
   * depósito es una solicitud que otra persona aprueba antes de recibir el efectivo (2C.1).
   */
  async function cashIn(accountId: string, clientId: string, amount: string, received: Array<[string, number]>) {
    if (minor(amount) < THRESHOLD) {
      const direct = await call(f, () => deposits.createDeposit(req(f, teller, { depositorClientId: clientId, amount,
        idempotencyKey: randomUUID(), receivedLines: lines(f, received) }, { accountId }))) as any;
      credit(accountId, amount);
      return { ...direct, viaApproval: false };
    }
    const requested = await call(f, () => operations.requestOperation(req(f, teller, { kind: 'DEPOSIT_APPROVAL', amount, holderClientId: clientId,
      reason: 'Depósito sobre el umbral de doble control', evidence: 'Titular presente con documento verificado', idempotencyKey: randomUUID() },
    { accountId }))) as any;
    assert.equal(requested.status, 'PENDING');
    await rejects(call(f, () => operations.decideOperation(req(f, teller, { version: requested.version, reason: 'Propia' },
      { operationId: requested.id }), 'approve')), 'ACCOUNT_OPERATION_SELF_APPROVAL', 403);
    const approved = await call(f, () => operations.decideOperation(req(f, approver, { version: requested.version,
      reason: 'Origen de fondos verificado' }, { operationId: requested.id }), 'approve')) as any;
    const executed = await call(f, () => operations.executeOperation(req(f, teller, { version: approved.version, idempotencyKey: randomUUID(),
      lines: lines(f, received), cashConfirmed: true, evidence: 'Efectivo contado frente al titular' }, { operationId: requested.id }))) as any;
    assert.equal(executed.status, 'EXECUTED');
    credit(accountId, amount);
    const deposit = (await sql(f, `SELECT d.id, d.amount::text AS amount, d.journal_entry_id AS "journalEntryId",
        v.voucher_number AS "voucherNumber", d.cash_sequence_code AS "cashOperationCode"
      FROM customer_account_operations o JOIN customer_account_deposits d ON d.tenant_id=o.tenant_id AND d.id=o.deposit_id
      JOIN customer_account_vouchers v ON v.tenant_id=d.tenant_id AND v.deposit_id=d.id
      WHERE o.tenant_id=$1 AND o.id=$2`, [f.tenantId, requested.id])).rows[0];
    assert.ok(deposit, 'la operación aprobada produjo su depósito');
    return { ...deposit, viaApproval: true };
  }
  const balance = async (accountId: string, target = f, actor = admin) =>
    await call(target, () => ledger.accountBalance(req(target, actor, {}, { accountId }))) as any;

  const cashControl = async () => minor((await sql(f, `SELECT coalesce(sum(CASE WHEN l.direction='DEBIT' THEN l.amount ELSE -l.amount END),0)::numeric(18,2)::text AS v
      FROM accounting_journal_lines l JOIN accounting_journal_entries e ON e.tenant_id=l.tenant_id AND e.id=l.entry_id
     WHERE l.tenant_id=$1 AND e.status IN ('POSTED','REVERSED') AND EXISTS (SELECT 1 FROM accounting_account_roles r
       WHERE r.tenant_id=l.tenant_id AND r.account_id=l.account_id AND r.status='ACTIVE' AND r.role_code='CASHIER_CASH_CONTROL')`,
  [f.tenantId])).rows[0].v);
  const physical = async () => {
    const stock = await withBranch(f, () => withTenant(f.tenantId, c => denominations.expectedInventoryBySession(c, f.tenantId, sessionId)));
    return stock.reduce((sum, row) => sum + minor(row.faceValue) * BigInt(row.expectedQuantity), 0n);
  };
  const cashBaseline = { physical: await physical(), control: await cashControl() };
  assert.equal(cashBaseline.physical, FUND_TOTAL, 'el fondo inicial de la jornada está contado por denominación');

  /**
   * Conciliación de toda la empresa. Se ejecuta tras cada paso; ninguna diferencia se
   * corrige: si algo no cuadra, la prueba falla con el detalle.
   */
  async function reconcileAll(step: string) {
    // 1. Cada cuenta: saldo contable = esperado = Σ créditos − Σ débitos; disponible = contable − retenido − mínimo.
    for (const [accountId, label] of tracked) {
      const value = await balance(accountId);
      assert.equal(value.ledgerBalance, text(expected.get(accountId) ?? 0n), `${step}: saldo de ${label}`);
      const derived = (await sql(f, `SELECT coalesce(sum(CASE WHEN direction='CREDIT' THEN amount ELSE -amount END),0)::numeric(18,2)::text AS v
        FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2`, [f.tenantId, accountId])).rows[0].v;
      assert.equal(derived, value.ledgerBalance, `${step}: subledger de ${label}`);
      const held = (await sql(f, `SELECT coalesce(sum(amount),0)::numeric(18,2)::text AS v FROM customer_account_holds WHERE tenant_id=$1
        AND account_id=$2 AND status='ACTIVE' AND (expires_at IS NULL OR expires_at > now())`, [f.tenantId, accountId])).rows[0].v;
      assert.equal(value.heldBalance, held, `${step}: retenido de ${label}`);
      assert.equal(value.availableBalance, text(minor(value.ledgerBalance) - minor(held) - minor(value.minimumBalance ?? '0.00')),
        `${step}: disponible de ${label}`);
    }
    // 2. Subledger ↔ pasivo de depósitos del mayor, sin operaciones huérfanas.
    const report = await call(f, () => ledger.ledgerReconciliation(req(f, admin))) as any;
    assert.equal(report.status, 'RECONCILED', `${step}: ${JSON.stringify(report)}`);
    for (const key of ['unlinkedDeposits', 'unlinkedWithdrawals', 'unlinkedReversals', 'unlinkedTransfers', 'unlinkedLoanPayments']) {
      assert.equal(report[key], 0, `${step}: ${key}`);
    }
    const liability = (await sql(f, `SELECT coalesce(sum(CASE WHEN l.direction='CREDIT' THEN l.amount ELSE -l.amount END),0)::numeric(18,2)::text AS v
        FROM accounting_journal_lines l JOIN accounting_journal_entries e ON e.tenant_id=l.tenant_id AND e.id=l.entry_id
       WHERE l.tenant_id=$1 AND e.status IN ('POSTED','REVERSED') AND EXISTS (SELECT 1 FROM accounting_account_roles r
         WHERE r.tenant_id=l.tenant_id AND r.account_id=l.account_id AND r.status='ACTIVE' AND r.role_code='CUSTOMER_DEPOSITS_LIABILITY')`,
    [f.tenantId])).rows[0].v;
    const subledger = (await sql(f, `SELECT coalesce(sum(CASE WHEN direction='CREDIT' THEN amount ELSE -amount END),0)::numeric(18,2)::text AS v
      FROM customer_account_movements WHERE tenant_id=$1`, [f.tenantId])).rows[0].v;
    assert.equal(liability, subledger, `${step}: pasivo del mayor = Σ subledger`);
    // 3. Partida doble en cada asiento de la empresa.
    const unbalanced = (await sql(f, `SELECT e.id FROM accounting_journal_entries e JOIN accounting_journal_lines l
        ON l.tenant_id=e.tenant_id AND l.entry_id=e.id WHERE e.tenant_id=$1 GROUP BY e.id
      HAVING sum(CASE WHEN l.direction='DEBIT' THEN l.amount ELSE 0 END) <> sum(CASE WHEN l.direction='CREDIT' THEN l.amount ELSE 0 END)`,
    [f.tenantId])).rows;
    assert.deepEqual(unbalanced, [], `${step}: asientos descuadrados`);
    // 4. Caja física (denominaciones) ↔ Caja contable (rol de control del cajero): mismas variaciones.
    assert.equal((await physical()) - cashBaseline.physical, (await cashControl()) - cashBaseline.control,
      `${step}: variación de Caja física = variación de Caja contable`);
    // 5. Préstamos: cada cobro confirmado tiene allocations que suman su importe; cada cuota pagada, sus allocations vivas.
    const payments = (await sql(f, `SELECT p.id, p.amount::text AS amount, p.status::text AS status,
        coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.tenant_id=p.tenant_id AND a.payment_id=p.id),0)::numeric(18,2)::text AS allocated,
        coalesce((SELECT sum(a.principal_amount+a.interest_amount+a.late_fee_amount+a.charges_amount+a.other_amount)
          FROM payment_allocations a WHERE a.tenant_id=p.tenant_id AND a.payment_id=p.id),0)::numeric(18,2)::text AS components
      FROM payments p WHERE p.tenant_id=$1`, [f.tenantId])).rows;
    for (const payment of payments) {
      assert.equal(payment.allocated, payment.amount, `${step}: allocations del cobro ${payment.id}`);
      assert.equal(payment.components, payment.amount, `${step}: componentes del cobro ${payment.id}`);
    }
    const installments = (await sql(f, `SELECT i.id, i.paid_amount::text AS paid,
        coalesce((SELECT sum(a.amount - a.late_fee_amount) FROM payment_allocations a JOIN payments p ON p.tenant_id=a.tenant_id
          AND p.id=a.payment_id WHERE a.tenant_id=i.tenant_id AND a.installment_id=i.id AND p.status='CONFIRMED'),0)::numeric(18,2)::text AS allocated
      FROM installments i WHERE i.tenant_id=$1 AND i.is_active`, [f.tenantId])).rows;
    for (const row of installments) assert.equal(row.paid, row.allocated, `${step}: pagado de la cuota ${row.id}`);
    // 6. Comprobantes: cada movimiento tiene su MOV y ningún MOV se repite entre las tablas de comprobantes.
    const unvouched = (await sql(f, `SELECT count(*)::int AS n FROM customer_account_movements m WHERE m.tenant_id=$1
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(m.document_references) r WHERE r->>'kind'='ACCOUNT_VOUCHER')`,
    [f.tenantId])).rows[0].n;
    assert.equal(unvouched, 0, `${step}: movimientos sin MOV`);
    const repeated = (await sql(f, `SELECT r->>'reference' AS mov, count(DISTINCT m.source_id) AS n FROM customer_account_movements m,
        jsonb_array_elements(m.document_references) r WHERE m.tenant_id=$1 AND r->>'kind'='ACCOUNT_VOUCHER'
       GROUP BY 1 HAVING count(DISTINCT m.source_type || ':' || m.source_id) > 1`, [f.tenantId])).rows;
    assert.deepEqual(repeated, [], `${step}: MOV repetido entre operaciones`);
  }
  const counters = async () => (await sql(f, `SELECT
      (SELECT count(*)::int FROM cash_movements WHERE tenant_id=$1) AS cash,
      (SELECT count(*)::int FROM commercial_numbering_issues WHERE tenant_id=$1 AND module='CASH_INCOME') AS cj,
      (SELECT count(*)::int FROM commercial_numbering_issues WHERE tenant_id=$1 AND module='CASH_EGRESS') AS eg,
      (SELECT count(*)::int FROM commercial_numbering_issues WHERE tenant_id=$1 AND module='ACCOUNT_VOUCHER') AS mov,
      (SELECT count(*)::int FROM payments WHERE tenant_id=$1) AS payments,
      (SELECT count(*)::int FROM payment_receipts WHERE tenant_id=$1) AS receipts,
      (SELECT count(*)::int FROM cash_denomination_movements WHERE tenant_id=$1) AS notes`, [f.tenantId])).rows[0] as Record<string, number>;
  const delta = (before: Record<string, number>, after: Record<string, number>) =>
    Object.fromEntries(Object.keys(before).map(key => [key, after[key]! - before[key]!]));
  const entryLines = async (entryId: string) => (await sql(f, `SELECT l.direction, l.amount::text AS amount,
      (SELECT r.role_code FROM accounting_account_roles r WHERE r.tenant_id=l.tenant_id AND r.account_id=l.account_id AND r.status='ACTIVE'
        AND r.role_code IN ('CUSTOMER_DEPOSITS_LIABILITY','CASHIER_CASH_CONTROL') LIMIT 1) AS role, c.account_type AS type
    FROM accounting_journal_lines l JOIN accounting_chart_of_accounts c ON c.tenant_id=l.tenant_id AND c.id=l.account_id
    WHERE l.tenant_id=$1 AND l.entry_id=$2 ORDER BY l.direction DESC, l.amount DESC`, [f.tenantId, entryId])).rows;
  const paymentEvent = async (paymentId: string) => (await sql(f, `SELECT id, status, operation_type, journal_entry_id FROM accounting_events
    WHERE tenant_id=$1 AND source_type='payment' AND source_id=$2 ORDER BY created_at LIMIT 1`, [f.tenantId, paymentId])).rows[0];

  // ------------------------------------------------------------------ actores
  const clientA = await customer(f, 'Ana');
  const clientB = await customer(f, 'Bruno');
  const clientC = await customer(f, 'Carla', false);
  const noPermission = await member(f, 'sin-permisos-2h', 'CUSTOM');
  await declare(f, noPermission);

  let product: any;
  let accountA: { id: string; number: string; clientId: string };
  let accountB: { id: string; number: string; clientId: string };

  // =========================================================== PASO A — APERTURA
  await t.test('A apertura: producto, solicitud, identidad, conflictos, aprobación independiente, número único y saldo cero', async () => {
    product = await call(f, () => accounts.createProduct(req(f, admin, { code: 'AHO-2H', productType: 'SAVINGS_DEMAND',
      version: { name: 'Ahorro a la vista 2H', changeReason: 'Producto de la validación integral', requiresIdentityDocument: true,
        dualControlThreshold: '2500.00', transfersEnabled: true, transferApprovalThreshold: '4000.00',
        loanPaymentsEnabled: true, loanAutodebitEnabled: true } }))) as any;
    // Identidad: el producto exige documento vigente; un cliente sin él no abre cuenta.
    await rejects(call(f, () => accounts.requestAccount(req(f, supervisor, { productId: product.id, clientId: clientC,
      idempotencyKey: randomUUID() }))), 'ACCOUNT_IDENTITY_DOCUMENT_REQUIRED', 422);
    const open = async (clientId: string) => {
      const requested = (await call(f, () => accounts.requestAccount(req(f, supervisor, { productId: product.id, clientId,
        idempotencyKey: randomUUID() }))) as any).body;
      assert.equal(requested.status, 'PENDING_APPROVAL');
      assert.equal(requested.accountNumber ?? null, null, 'el número se asigna al activar, no al solicitar');
      // Quien solicita no decide (también OWNER, que aquí es otra persona: el supervisor solicitó).
      await rejects(call(f, () => accounts.approveAccount(req(f, supervisor, { version: requested.version, reason: 'Propia' },
        { accountId: requested.id }))), 'ACCOUNT_SELF_APPROVAL_FORBIDDEN', 403);
      const active = await call(f, () => accounts.approveAccount(req(f, approver, { version: requested.version,
        reason: 'Identidad y expediente verificados' }, { accountId: requested.id }))) as any;
      assert.equal(active.status, 'ACTIVE');
      assert.match(active.accountNumber, /^AHO-/);
      return { id: active.id as string, number: active.accountNumber as string, clientId };
    };
    accountA = await open(clientA);
    accountB = await open(clientB);
    assert.notEqual(accountA.number, accountB.number);
    tracked.set(accountA.id, 'cuenta A'); tracked.set(accountB.id, 'cuenta B');
    expected.set(accountA.id, 0n); expected.set(accountB.id, 0n);
    for (const id of [accountA.id, accountB.id]) {
      const value = await balance(id);
      assert.deepEqual([value.ledgerBalance, value.availableBalance, value.heldBalance], ['0.00', '0.00', '0.00']);
    }
    // El número queda sellado y no se reutiliza.
    await rejects(sql(f, `UPDATE customer_accounts SET account_number='AHO-REPETIDO', version=version+1 WHERE id=$1`, [accountA.id]), '');
    const audits = (await sql(f, `SELECT action FROM audit_logs WHERE tenant_id=$1 AND entity_id=$2 ORDER BY created_at`,
      [f.tenantId, accountA.id])).rows.map((r: any) => r.action);
    assert.ok(audits.includes('ACCOUNT_REQUESTED') || audits.some((a: string) => /REQUEST/.test(a)), JSON.stringify(audits));
    assert.ok(audits.some((a: string) => /APPROV|ACTIVAT/.test(a)), JSON.stringify(audits));
    // Commercial capacity is exhausted; the existing financial path must remain fully operable.
    const { devSimulation } = await import('../src/modules/subscriptions/dev-subscription.service.js');
    devSimulation(f.tenantId)!.limits.clients = 2;
    const availability = await call(f, () => accounts.availability(req(f, admin))) as any;
    assert.deepEqual(availability.capacity, {used:2,limit:2,remaining:0,canRequest:false});
    await reconcileAll('A');
  });

  // ===================================================== COMUNICACIONES DE AHORRO
  // Fixture copiada de la suite 2H hasta la apertura: operaciones con sus servicios reales.
  const service = await import('../src/modules/communications/communications.service.js');
  const worker = await import('../src/modules/communications/communications.worker.js');
  const sent: any[] = [];
  const transport = { send: async (_c: unknown, message: any) => { sent.push(message); } };
  const enable = async (eventCode: string) => call(f, () => service.saveRule(req(f, admin, { enabled: true, expectedVersion: 0 }, { eventCode })));
  const rows = async (eventCode: string) => (await sql(f, `SELECT status, dedup_key AS key, payload, client_id AS "clientId", last_error AS reason
    FROM client_communications WHERE tenant_id=$1 AND event_code=$2 ORDER BY created_at, id`, [f.tenantId, eventCode])).rows;

  await t.test('1 activar no reenvía lo anterior y la apertura posterior avisa al titular', async () => {
    await sql(f, `UPDATE organizations SET email_enabled=true WHERE id=$1`, [f.tenantId]);
    await sql(f, `INSERT INTO tenant_email_settings (tenant_id,host,port,secure,from_name,from_email,updated_by)
      VALUES ($1,'127.0.0.1',1,false,'Empresa','avisos@example.test',$2)`, [f.tenantId, f.ownerId]);
    await sql(f, `UPDATE clients SET email='ana@cliente.test' WHERE tenant_id=$1 AND id=$2`, [f.tenantId, clientA]);
    await sql(f, `UPDATE clients SET email='bruno@cliente.test' WHERE tenant_id=$1 AND id=$2`, [f.tenantId, clientB]);
    for (const code of ['ACCOUNT_ACTIVATED', 'ACCOUNT_DEPOSIT', 'ACCOUNT_WITHDRAWAL', 'ACCOUNT_TRANSFER']) await enable(code);
    await worker.processClientCommunications(transport);
    assert.equal((await rows('ACCOUNT_ACTIVATED')).length, 0, 'las cuentas abiertas antes de activar no generan correo');
  });

  await t.test('2 depósito, retiro y transferencia: un correo por hecho, sin Caja ni dinero tocados', async () => {
    const before = await counters();
    const deposit = await cashIn(accountA.id, clientA, '2000.00', [['2000.00', 1]]);
    const withdrawal = await call(f, () => withdrawals.createWithdrawal(req(f, teller, { holderClientId: clientA, amount: '500.00',
      idempotencyKey: randomUUID(), deliveredLines: lines(f, [['500.00', 1]]) }, { accountId: accountA.id }))) as any;
    assert.equal(withdrawal.status, 'EXECUTED', JSON.stringify(withdrawal));
    const transfer = await call(f, () => transfers.createTransfer(req(f, teller, { holderClientId: clientA, destinationAccountId: accountB.id,
      amount: '300.00', concept: 'Entre cuentas', idempotencyKey: randomUUID() }, { accountId: accountA.id }))) as any;
    assert.equal(transfer.status, 'EXECUTED');
    const afterOps = await counters();
    await worker.processClientCommunications(transport);
    await worker.processClientCommunications(transport);
    assert.deepEqual(await counters(), afterOps, 'enviar correos no mueve Caja, recibos ni comprobantes');
    assert.notDeepEqual(before, afterOps);

    const depositRow = (await rows('ACCOUNT_DEPOSIT'))[0];
    assert.equal(depositRow.status, 'ACCEPTED');
    assert.equal(depositRow.payload.reference, deposit.voucherNumber);
    assert.equal(JSON.stringify(depositRow).includes('ana@cliente.test'), false);
    assert.equal((await rows('ACCOUNT_WITHDRAWAL')).length, 1);
    const transferRows = await rows('ACCOUNT_TRANSFER');
    assert.equal(transferRows.length, 2, 'avisa a quien envía y a quien recibe');
    assert.deepEqual(transferRows.map((row: any) => row.clientId).sort(), [clientA, clientB].sort());
    const toAna = sent.filter((message) => message.to === 'ana@cliente.test').map((message) => message.subject);
    assert.ok(toAna.some((subject) => /depósito/.test(subject)) && toAna.some((subject) => /retiro/.test(subject)) && toAna.some((subject) => /transferencia/.test(subject)), JSON.stringify(toAna));
    const body = sent.find((message) => /depósito/.test(message.subject)).text;
    assert.match(body, /DOP 2,000\.00/);
    assert.match(body, new RegExp(`\\*\\*\\*\\*${accountA.number.slice(-4)}`));
    assert.equal(body.includes(accountA.number), false, 'la cuenta viaja enmascarada');
  });

  await t.test('3 misma persona en ambas cuentas: un solo correo', async () => {
    // Dos cuentas del mismo titular, con su servicio de apertura.
    const { devSimulation } = await import('../src/modules/subscriptions/dev-subscription.service.js');
    devSimulation(f.tenantId)!.limits.clients = 10;
    const opened = (await call(f, () => accounts.requestAccount(req(f, supervisor, { productId: product.id, clientId: clientA,
      idempotencyKey: randomUUID() }))) as any).body;
    const second = await call(f, () => accounts.approveAccount(req(f, approver, { version: opened.version,
      reason: 'Segunda cuenta' }, { accountId: opened.id }))) as any;
    const before = sent.length;
    await cashIn(accountA.id, clientA, '100.00', [['100.00', 1]]);
    await call(f, () => transfers.createTransfer(req(f, teller, { holderClientId: clientA, destinationAccountId: second.id,
      amount: '50.00', concept: 'Propia', idempotencyKey: randomUUID() }, { accountId: accountA.id })));
    await worker.processClientCommunications(transport);
    const own = sent.slice(before).filter((message) => /transferencia/.test(message.subject));
    assert.equal(own.length, 1, 'dos cuentas de la misma persona: un correo');
    assert.equal((await rows('ACCOUNT_ACTIVATED')).length, 1, 'la cuenta activada después de encender avisa');
  });

  await t.test('4 débito automático: agotado avisa una vez; un reintento no avisa', async () => {
    await enable('AUTODEBIT_FAILED');
    const executionId = randomUUID();
    const log = (status: string, attemptNo: number) => withTenant(f.tenantId, (client) => client.query(
      `INSERT INTO audit_logs (tenant_id,user_id,action,entity_type,entity_id,metadata)
       VALUES ($1,$2,'ACCOUNT_AUTODEBIT_ATTEMPT_FAILED','customer-account',$3,$4::jsonb)`,
      [f.tenantId, admin, accountA.id, JSON.stringify({ executionId, status, attemptNo, obligationDueDate: day })]));
    await log('WAITING_RETRY', 1);
    await worker.processClientCommunications(transport);
    assert.equal((await rows('AUTODEBIT_FAILED')).length, 0);
    const before = sent.length;
    await log('FAILED', 3);
    await log('FAILED', 3);
    await worker.processClientCommunications(transport);
    assert.equal((await rows('AUTODEBIT_FAILED')).length, 1);
    assert.equal(sent.length, before + 1);
    assert.match(sent.at(-1).subject, /no pudimos debitar/);
  });
});

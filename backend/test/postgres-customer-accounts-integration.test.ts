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

test('PostgreSQL 2H: recorrido integral presencial de Cuentas con Préstamos, Caja y Contabilidad', { skip: !enabled }, async (t) => {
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

  // ============================================================ PASO B — DEPÓSITO
  await t.test('B depósito de RD$20,000 en efectivo: billetes, CJ, MOV, Caja, subledger, contabilidad y auditoría', async () => {
    const before = await counters();
    const deposit = await cashIn(accountA.id, clientA, '20000.00', [['2000.00', 10]]);
    assert.equal(deposit.viaApproval, true, 'RD$20,000 supera el umbral: depósito con aprobación independiente');
    assert.equal(deposit.amount, '20000.00');
    assert.match(deposit.cashOperationCode, /^CJ-\d{6}$/);
    assert.match(deposit.voucherNumber, /^MOV-\d{4}-\d{6}$/);
    const change = delta(before, await counters());
    assert.deepEqual([change.cash, change.cj, change.eg, change.mov, change.payments], [1, 1, 0, 1, 0]);
    assert.deepEqual((await entryLines(deposit.journalEntryId)).map((l: any) => [l.direction, l.amount, l.role]),
      [['DEBIT', '20000.00', 'CASHIER_CASH_CONTROL'], ['CREDIT', '20000.00', 'CUSTOMER_DEPOSITS_LIABILITY']]);
    const voucher = await call(f, () => deposits.depositVoucher(req(f, admin, {}, { depositId: deposit.id }))) as any;
    assert.equal(JSON.stringify(voucher).includes(deposit.voucherNumber), true, 'el comprobante reimpreso es el emitido');
    const audit = (await sql(f, `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND action LIKE 'ACCOUNT_DEPOSIT%'
      AND metadata::text LIKE '%' || $2 || '%'`, [f.tenantId, deposit.voucherNumber])).rows[0].n;
    assert.ok(audit >= 1, 'el depósito queda en la auditoría con su comprobante');
    assert.equal((await physical()) - cashBaseline.physical, minor('20000.00'), 'la gaveta tiene RD$20,000 más');
    await reconcileAll('B');
  });

  // ============================================================== PASO C — RETIRO
  await t.test('C retiro de RD$3,000: disponibilidad, aprobación con reserva, entrega, EG/MOV, contabilidad y reverso controlado', async () => {
    const withdraw = async () => {
      const requested = await call(f, () => withdrawals.createWithdrawal(req(f, teller, { holderClientId: clientA, amount: '3000.00',
        idempotencyKey: randomUUID(), deliveredLines: [] }, { accountId: accountA.id }))) as any;
      assert.equal(requested.status, 'PENDING_APPROVAL', 'desde el umbral del producto es una solicitud');
      assert.equal(requested.requiresApproval, true);
      const reserved = await balance(accountA.id);
      assert.deepEqual([reserved.ledgerBalance, reserved.heldBalance],
        [text(expected.get(accountA.id)!), '3000.00'], 'la reserva protege los fondos sin mover el contable');
      // Ni quien solicita ni el propietario sin ser otra persona aprueban lo propio; quien aprueba no entrega.
      await rejects(call(f, () => withdrawals.approveWithdrawal(req(f, teller, { version: requested.version },
        { withdrawalId: requested.id }))), 'SELF', 403);
      const approved = await call(f, () => withdrawals.approveWithdrawal(req(f, approver, { version: requested.version },
        { withdrawalId: requested.id }))) as any;
      assert.equal(approved.status, 'APPROVED');
      await rejects(call(f, () => withdrawals.executeWithdrawal(req(f, approver, { version: approved.version, idempotencyKey: randomUUID(),
        deliveredLines: lines(f, [['1000.00', 3]]) }, { withdrawalId: requested.id }))), 'ACCOUNT_WITHDRAWAL', 403);
      const before = await counters();
      const executed = await call(f, () => withdrawals.executeWithdrawal(req(f, teller, { version: approved.version,
        idempotencyKey: randomUUID(), deliveredLines: lines(f, [['1000.00', 3]]) }, { withdrawalId: requested.id }))) as any;
      debit(accountA.id, '3000.00');
      assert.equal(executed.status, 'EXECUTED');
      assert.match(executed.cashOperationCode, /^EG-\d{6}$/);
      assert.match(executed.voucherNumber, /^MOV-\d{4}-\d{6}$/);
      const change = delta(before, await counters());
      assert.deepEqual([change.cash, change.cj, change.eg, change.mov], [1, 0, 1, 1]);
      assert.deepEqual((await entryLines(executed.journalEntryId)).map((l: any) => [l.direction, l.amount, l.role]),
        [['DEBIT', '3000.00', 'CUSTOMER_DEPOSITS_LIABILITY'], ['CREDIT', '3000.00', 'CASHIER_CASH_CONTROL']]);
      assert.equal((await balance(accountA.id)).heldBalance, '0.00', 'la reserva se consumió una sola vez');
      return executed;
    };
    const first = await withdraw();
    await reconcileAll('C retiro');
    // Más de lo disponible: rechazado sin rastro.
    const before = await counters();
    await rejects(call(f, () => withdrawals.createWithdrawal(req(f, teller, { holderClientId: clientB, amount: '100.00',
      idempotencyKey: randomUUID(), deliveredLines: lines(f, [['100.00', 1]]) }, { accountId: accountB.id }))),
    'ACCOUNT_INSUFFICIENT_FUNDS', 422);
    assert.deepEqual(delta(before, await counters()), { cash: 0, cj: 0, eg: 0, mov: 0, payments: 0, receipts: 0, notes: 0 });
    // Reverso controlado: el cliente devuelve el efectivo; otra persona aprueba; el cajero recibe con billetes reales.
    const requested = await call(f, () => operations.requestOperation(req(f, teller, { kind: 'WITHDRAWAL_REVERSAL', originalId: first.id,
      amount: '3000.00', holderClientId: clientA, reason: 'Retiro registrado por error del cajero',
      evidence: 'Acta firmada por el titular y efectivo devuelto contado', idempotencyKey: randomUUID() }, { accountId: accountA.id }))) as any;
    await rejects(call(f, () => operations.decideOperation(req(f, teller, { version: requested.version, reason: 'Propia' },
      { operationId: requested.id }), 'approve')), 'ACCOUNT_OPERATION', 403);
    const approved = await call(f, () => operations.decideOperation(req(f, approver, { version: requested.version,
      reason: 'Evidencia verificada' }, { operationId: requested.id }), 'approve')) as any;
    const reversed = await call(f, () => operations.executeOperation(req(f, teller, { version: approved.version, idempotencyKey: randomUUID(),
      lines: lines(f, [['1000.00', 3]]), cashConfirmed: true, evidence: 'Devolución física contada y firmada' },
    { operationId: requested.id }))) as any;
    credit(accountA.id, '3000.00');
    assert.ok(['EXECUTED', 'COMPLETED'].includes(reversed.status), JSON.stringify(reversed));
    const original = (await sql(f, 'SELECT status FROM customer_account_withdrawals WHERE tenant_id=$1 AND id=$2',
      [f.tenantId, first.id])).rows[0].status;
    assert.equal(original, 'EXECUTED', 'el original conserva su historia; el reverso es una compensación');
    await reconcileAll('C reverso');
    await withdraw();
    await reconcileAll('C');
  });

  // ======================================================= PASO D — TRANSFERENCIA
  await t.test('D transferencia de RD$5,000 A→B: un hecho, dos movimientos, sin Caja, aprobación, reverso y nueva ejecución', async () => {
    const transfer = async () => {
      const before = await counters();
      const requested = await call(f, () => transfers.createTransfer(req(f, teller, { holderClientId: clientA,
        destinationAccountId: accountB.id, amount: '5000.00', concept: 'Pago entre cuentas', idempotencyKey: randomUUID() },
      { accountId: accountA.id }))) as any;
      assert.equal(requested.status, 'PENDING', 'desde el umbral de transferencias es una solicitud con reserva');
      assert.equal((await balance(accountA.id)).heldBalance, '5000.00');
      await rejects(call(f, () => transfers.approveTransfer(req(f, teller, { version: requested.version, reason: 'Propia' },
        { transferId: requested.id }))), 'SELF', 403);
      const executed = await call(f, () => transfers.approveTransfer(req(f, approver, { version: requested.version, reason: 'Verificada' },
        { transferId: requested.id }))) as any;
      assert.equal(executed.status, 'EXECUTED');
      debit(accountA.id, '5000.00'); credit(accountB.id, '5000.00');
      const change = delta(before, await counters());
      assert.deepEqual([change.cash, change.cj, change.eg, change.notes, change.mov], [0, 0, 0, 0, 1], 'sin Caja, CJ ni EG; un MOV');
      const movements = (await sql(f, `SELECT account_id, movement_type, direction, amount::text AS amount, accounting_event_id
        FROM customer_account_movements WHERE tenant_id=$1 AND source_id=$2 AND reversal_of IS NULL ORDER BY direction`,
      [f.tenantId, requested.id])).rows;
      assert.deepEqual(movements.map((m: any) => [m.account_id, m.movement_type, m.direction, m.amount]), [
        [accountB.id, 'TRANSFER_IN', 'CREDIT', '5000.00'], [accountA.id, 'TRANSFER_OUT', 'DEBIT', '5000.00']]);
      assert.equal(movements[0].accounting_event_id, movements[1].accounting_event_id, 'una sola operación económica');
      const entry = (await sql(f, 'SELECT journal_entry_id FROM accounting_events WHERE tenant_id=$1 AND id=$2',
        [f.tenantId, movements[0].accounting_event_id])).rows[0].journal_entry_id;
      assert.deepEqual((await entryLines(entry)).map((l: any) => [l.direction, l.amount, l.role]), [
        ['DEBIT', '5000.00', 'CUSTOMER_DEPOSITS_LIABILITY'], ['CREDIT', '5000.00', 'CUSTOMER_DEPOSITS_LIABILITY']],
      'pasivo a pasivo: el pasivo global se conserva');
      assert.match(executed.voucherNumber, /^MOV-\d{4}-\d{6}$/);
      return executed;
    };
    const liabilityBefore = (await sql(f, `SELECT coalesce(sum(CASE WHEN direction='CREDIT' THEN amount ELSE -amount END),0)::numeric(18,2)::text AS v
      FROM customer_account_movements WHERE tenant_id=$1`, [f.tenantId])).rows[0].v;
    const first = await transfer();
    const liabilityAfter = (await sql(f, `SELECT coalesce(sum(CASE WHEN direction='CREDIT' THEN amount ELSE -amount END),0)::numeric(18,2)::text AS v
      FROM customer_account_movements WHERE tenant_id=$1`, [f.tenantId])).rows[0].v;
    assert.equal(liabilityAfter, liabilityBefore, 'una transferencia no cambia el pasivo total');
    await reconcileAll('D transferencia');
    // Destino: el operador ve solo lo necesario del beneficiario.
    const destination = await call(f, () => transfers.transferDestination(req(f, teller, {}, { accountId: accountA.id }, {},
      { accountNumber: accountB.number }))) as any;
    assert.ok(!JSON.stringify(destination).includes((await sql(f, 'SELECT document_number FROM clients WHERE id=$1', [clientB])).rows[0].document_number),
      'el documento completo del beneficiario no se expone');
    // Reverso: lo pide el supervisor, lo aprueba otra persona; compensa ambos movimientos con el asiento inverso.
    const reversal = await call(f, () => transfers.requestTransferReversal(req(f, supervisor, { reason: 'Transferencia por error del operador',
      evidence: 'Solicitud firmada del titular y verificación del error', idempotencyKey: randomUUID() }, { transferId: first.id }))) as any;
    await rejects(call(f, () => transfers.approveTransferReversal(req(f, supervisor, { version: reversal.version, reason: 'Propio' },
      { reversalId: reversal.id }))), 'SELF', 403);
    const done = await call(f, () => transfers.approveTransferReversal(req(f, approver, { version: reversal.version, reason: 'Procede' },
      { reversalId: reversal.id }))) as any;
    assert.equal(done.status, 'EXECUTED');
    credit(accountA.id, '5000.00'); debit(accountB.id, '5000.00');
    const compensations = (await sql(f, `SELECT count(*)::int AS n FROM customer_account_movements WHERE tenant_id=$1
      AND reversal_of IN (SELECT id FROM customer_account_movements WHERE tenant_id=$1 AND source_id=$2)`, [f.tenantId, first.id])).rows[0].n;
    assert.equal(compensations, 2);
    await reconcileAll('D reverso');
    await transfer();
    await reconcileAll('D');
  });

  // =================================================== PASO E — PAGO DE PRÉSTAMO
  /** Préstamo desembolsado por el servicio real con la primera cuota venciendo hoy (fecha local de la empresa). */
  async function loan(clientId: string, principal: number, rate: number, installments: number, target = f, targetDay = day) {
    const id = randomUUID();
    await sql(target, `INSERT INTO loans (id,tenant_id,client_id,loan_number,principal,currency,annual_interest_rate,installment_count,
        frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,approved_by,approved_at,
        policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES ($1,$2,$3,$4,$5,'DOP',$6,$7,'MONTHLY',$8::date,0,$5,'READY_FOR_DISBURSEMENT',$9,$9,now(),$10,'{}',$11,$11)`,
    [id, target.tenantId, clientId, `INT-${id.slice(0, 12)}`, principal, rate, installments, targetDay, target.ownerId,
      target.policyVersionId, target.branchId]);
    const schedule = generateSchedule({ principal, annualRate: rate, installments, frequency: 'MONTHLY', firstPaymentDate: targetDay });
    const interest = schedule.reduce((sum, item) => sum + moneyToMinor(item.interestAmount), 0n);
    const total = schedule.reduce((sum, item) => sum + moneyToMinor(item.totalAmount), 0n);
    await sql(target, 'UPDATE loans SET total_interest=$2,total_payable=$3 WHERE id=$1', [id, text(interest), text(total)]);
    const request = req(target, target.ownerId, { expectedLoanId: id, method: 'TRANSFER', reason: 'Desembolso de prueba 2H' }, { id });
    const key = randomUUID();
    request.get = ((name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined) as Request['get'];
    const result = await call(target, () => invoke(postLoanDisbursement, request));
    assert.ok([200, 201].includes(result.status), JSON.stringify(result.body));
    return id;
  }
  const firstOpen = async (loanId: string) => (await sql(f, `SELECT id, total_amount::text AS total, principal_amount::text AS principal,
      interest_amount::text AS interest, paid_amount::text AS paid, status::text AS status FROM installments
     WHERE tenant_id=$1 AND loan_id=$2 AND is_active AND status <> 'PAID' ORDER BY installment_number LIMIT 1`, [f.tenantId, loanId])).rows[0];
  const authorization = () => ({ identityVerified: true, method: 'SIGNED_FORM', reference: `AUT-${randomUUID().slice(0, 12)}` });
  /** Lo que vio quien cobra: la previsualización del servidor (cierre 2H), con su huella de intención. */
  const preview = (loanId: string, amount: string | number, paymentType: 'INSTALLMENT' | 'PRINCIPAL' = 'INSTALLMENT',
    actor: string = teller, target: Fixture = f) => call(target, () => previewPayment(req(target, actor, { loanId, amount: Number(amount), paymentType }))) as Promise<any>;
  /** El cuerpo confirmado lleva la huella de la previsualización (sin ella, el código anterior la ignora: RED). */
  const confirmed = async (body: Record<string, unknown>, target = f) => {
    const token = (await preview(String(body.loanId), String(body.amount), (body.paymentType as 'INSTALLMENT' | 'PRINCIPAL') ?? 'INSTALLMENT',
      teller, target)).intentToken as string | undefined;
    return token ? { ...body, expectedIntent: token } : body;
  };
  const voidPayment = (paymentId: string) =>
    call(f, () => invoke(postPaymentVoid, req(f, admin, { reason: 'Pago registrado por error' }, { id: paymentId })));
  let loanA: string;

  await t.test('E pago de cuota y abono a capital desde la cuenta: titularidad, autorización, allocations, REC/MOV, sin Caja y anulación', async () => {
    loanA = await loan(clientA, 24000, 24, 4);
    const installment = await firstOpen(loanA);
    assert.notEqual(installment.interest, '0.00');
    // Contexto del servidor para el cajero: solo cuentas del prestatario y con fondos.
    const context = await call(f, () => loanPayments.loanPaymentContext(req(f, teller, {}, {}, {}, { loanId: loanA }))) as any;
    assert.deepEqual(context.accounts.map((a: any) => a.accountId), [accountA.id], 'solo la cuenta del titular');
    // Titularidad: la cuenta de B no paga el préstamo de A, ni con autorización.
    await rejects(call(f, async () => loanPayments.createLoanPayment(req(f, teller, await confirmed({ loanId: loanA, amount: installment.total,
      paymentType: 'INSTALLMENT', idempotencyKey: randomUUID(), authorization: authorization() }), { accountId: accountB.id }))),
    'ACCOUNT_LOAN_PAYMENT_NOT_HOLDER', 422);
    // Sin identidad verificada no hay pago.
    await rejects(call(f, async () => loanPayments.createLoanPayment(req(f, teller, await confirmed({ loanId: loanA, amount: installment.total,
      paymentType: 'INSTALLMENT', idempotencyKey: randomUUID(), authorization: { ...authorization(), identityVerified: false } }),
    { accountId: accountA.id }))), 'identidad');
    const pay = async (body: Record<string, unknown>) => {
      const before = await counters();
      const result = await call(f, async () => loanPayments.createLoanPayment(req(f, teller, await confirmed({ idempotencyKey: randomUUID(),
        authorization: authorization(), ...body }), { accountId: accountA.id }))) as any;
      assert.equal(result.status, 'EXECUTED');
      assert.match(result.receiptNumber, /^REC-\d{4}-\d{6}$/);
      assert.match(result.voucherNumber, /^MOV-\d{4}-\d{6}$/);
      const change = delta(before, await counters());
      assert.deepEqual([change.cash, change.cj, change.eg, change.notes, change.payments, change.receipts, change.mov],
        [0, 0, 0, 0, 1, 1, 1], 'un cobro, un REC y un MOV, sin Caja, CJ ni EG');
      const payment = (await sql(f, `SELECT method::text AS method, cash_link_status, cash_session_id, status::text AS status
        FROM payments WHERE tenant_id=$1 AND id=$2`, [f.tenantId, result.paymentId])).rows[0];
      assert.deepEqual(payment, { method: 'CUSTOMER_ACCOUNT', cash_link_status: 'ACCOUNT_DEBIT', cash_session_id: null, status: 'CONFIRMED' });
      const event = await paymentEvent(result.paymentId);
      assert.deepEqual([event.status, event.operation_type], ['POSTED', 'LOAN_PAYMENT_ACCOUNT']);
      const entry = await entryLines(event.journal_entry_id);
      assert.deepEqual(entry.filter((l: any) => l.direction === 'DEBIT').map((l: any) => [l.amount, l.role]),
        [[body.amount, 'CUSTOMER_DEPOSITS_LIABILITY']], 'se debita el pasivo de depósitos, nunca la Caja');
      return result;
    };
    // Cuota exigible: interés y capital como el motor canónico; mora cero porque no hay atraso.
    const paid = await pay({ loanId: loanA, amount: installment.total, paymentType: 'INSTALLMENT' });
    debit(accountA.id, installment.total);
    const allocation = (await sql(f, `SELECT sum(principal_amount)::text AS principal, sum(interest_amount)::text AS interest,
        sum(late_fee_amount)::text AS late_fee FROM payment_allocations WHERE tenant_id=$1 AND payment_id=$2`,
    [f.tenantId, paid.paymentId])).rows[0];
    assert.deepEqual(allocation, { principal: installment.principal, interest: installment.interest, late_fee: '0.00' });
    assert.equal((await sql(f, 'SELECT status::text AS s FROM installments WHERE id=$1', [installment.id])).rows[0].s, 'PAID');
    await reconcileAll('E cuota');
    // Anulación integral: el préstamo, la contabilidad y la cuenta vuelven atrás en una transacción.
    const voided = await voidPayment(paid.paymentId);
    assert.equal(voided.status, 200, JSON.stringify(voided.body));
    credit(accountA.id, installment.total);
    assert.equal((await sql(f, 'SELECT status::text AS s FROM installments WHERE id=$1', [installment.id])).rows[0].s, 'PENDING');
    const request = (await sql(f, 'SELECT status FROM customer_account_loan_payments WHERE tenant_id=$1 AND id=$2',
      [f.tenantId, paid.id])).rows[0].status;
    assert.equal(request, 'REVERSED');
    const reversedEvent = (await sql(f, `SELECT count(*)::int AS n FROM accounting_events WHERE tenant_id=$1 AND reversal_of_event_id=$2`,
      [f.tenantId, (await paymentEvent(paid.paymentId)).id])).rows[0].n;
    assert.equal(reversedEvent, 1, 'la contabilidad del cobro se compensa con su hecho inverso');
    await reconcileAll('E anulación de cuota');
    // Se vuelve a pagar la cuota (sigue el recorrido).
    await pay({ loanId: loanA, amount: installment.total, paymentType: 'INSTALLMENT' });
    debit(accountA.id, installment.total);
    await reconcileAll('E cuota otra vez');
    // Abono a capital desde la cuenta, su anulación y el cronograma restituido.
    const scheduleBefore = (await sql(f, `SELECT installment_number, principal_amount::text, total_amount::text FROM installments
      WHERE tenant_id=$1 AND loan_id=$2 AND is_active ORDER BY installment_number`, [f.tenantId, loanA])).rows;
    const principal = await pay({ loanId: loanA, amount: '2000.00', paymentType: 'PRINCIPAL', principalStrategy: 'REDUCE_TERM' });
    debit(accountA.id, '2000.00');
    assert.equal((await sql(f, `SELECT movement_type FROM customer_account_movements WHERE tenant_id=$1 AND source_id=$2 AND reversal_of IS NULL`,
      [f.tenantId, principal.paymentId])).rows[0].movement_type, 'LOAN_PRINCIPAL_PAYMENT');
    await reconcileAll('E abono');
    const voidedPrincipal = await voidPayment(principal.paymentId);
    assert.equal(voidedPrincipal.status, 200, JSON.stringify(voidedPrincipal.body));
    credit(accountA.id, '2000.00');
    const scheduleAfter = (await sql(f, `SELECT installment_number, principal_amount::text, total_amount::text FROM installments
      WHERE tenant_id=$1 AND loan_id=$2 AND is_active ORDER BY installment_number`, [f.tenantId, loanA])).rows;
    assert.deepEqual(scheduleAfter, scheduleBefore, 'anular el abono restituye el cronograma');
    await reconcileAll('E');
  });

  // ================================================ PASO F — DÉBITO AUTOMÁTICO
  await t.test('F débito automático: mandato presencial, aprobación, cobro con reloj controlado, fondos insuficientes, reintentos, suspensión y revocación', async () => {
    const { canConfigure: _c, configured: _k, updatedAt: _u, ...current } =
      await call(f, () => autodebit.getAutoDebitSettings(req(f, admin))) as any;
    await call(f, () => autodebit.saveAutoDebitSettings(req(f, admin, { ...current, enabled: true, windowStart: '08:00', windowEnd: '17:00',
      retryIntervalMinutes: 15, maxAttempts: 3, weekendPolicy: 'SAME_DAY', includeOverdue: true, maxCatchUpDays: 3,
      mandateApprovalRequired: true, version: current.version, reason: 'Configuración de la validación integral' })));
    const mandateFor = async (loanId: string, accountId: string, maxAmount: string | null = null) => {
      const pending = await call(f, () => autodebit.createAutoDebitMandate(req(f, supervisor, { loanId, accountId, startDate: day,
        idempotencyKey: randomUUID(), ...(maxAmount ? { maxAmount } : {}),
        consent: { identityVerified: true, informed: true, method: 'SIGNED_FORM_ARCHIVED', reference: `AUT-2H-${randomUUID().slice(0, 8)}`,
          archiveLocation: 'Archivo físico sucursal principal, carpeta débitos 2H' } }))) as any;
      assert.equal(pending.status, 'PENDING_APPROVAL');
      await rejects(call(f, () => autodebit.transitionAutoDebitMandate(req(f, supervisor, { version: pending.version, reason: 'Propio' },
        { mandateId: pending.id }), 'approve')), 'ACCOUNT_AUTODEBIT_SELF_APPROVAL', 403);
      const active = await call(f, () => autodebit.transitionAutoDebitMandate(req(f, approver, { version: pending.version,
        reason: 'Formulario firmado verificado' }, { mandateId: pending.id }), 'approve')) as any;
      assert.equal(active.status, 'ACTIVE');
      return active;
    };
    const executions = async (mandateId: string) => (await sql(f, `SELECT id, status, attempts, last_outcome, payment_id, receipt_number,
        voucher_number, amount::text AS amount FROM customer_account_autodebit_executions WHERE tenant_id=$1 AND mandate_id=$2
      ORDER BY obligation_due_date`, [f.tenantId, mandateId])).rows;
    const run = (asOf: Date = new Date()) => runner.runAutoDebits({ tenantId: f.tenantId, asOf });

    // Cliente A: préstamo cuya cuota vence hoy, pagado por mandato.
    const loanAuto = await loan(clientA, 6000, 0, 2);
    const due = await firstOpen(loanAuto);
    const mandate = await mandateFor(loanAuto, accountA.id, '5000.00');
    const before = await counters();
    const summary = await run();
    assert.equal(summary.skipped, undefined);
    const [execution] = await executions(mandate.id);
    assert.deepEqual([execution.status, execution.attempts, execution.amount], ['SUCCEEDED', 1, due.total]);
    debit(accountA.id, due.total);
    assert.match(execution.receipt_number, /^REC-\d{4}-\d{6}$/);
    assert.match(execution.voucher_number, /^MOV-\d{4}-\d{6}$/);
    const change = delta(before, await counters());
    assert.deepEqual([change.cash, change.cj, change.eg, change.payments], [0, 0, 0, 1]);
    // Otra pasada no vuelve a cobrar la misma obligación.
    await run(minutesLater(30));
    assert.equal((await executions(mandate.id)).length, 1);
    assert.equal(delta(before, await counters()).payments, 1, 'sin doble cobro');
    await reconcileAll('F cobro');
    // Historial del mandato, suspensión, reactivación y revocación.
    let state = await call(f, () => autodebit.autoDebitMandateDetail(req(f, admin, {}, { mandateId: mandate.id }))) as any;
    state = await call(f, () => autodebit.transitionAutoDebitMandate(req(f, supervisor, { version: state.version, reason: 'Cliente lo pidió' },
      { mandateId: mandate.id }), 'suspend'));
    assert.equal(state.status, 'SUSPENDED');
    state = await call(f, () => autodebit.transitionAutoDebitMandate(req(f, approver, { version: state.version, reason: 'Retoma' },
      { mandateId: mandate.id }), 'reactivate'));
    assert.equal(state.status, 'ACTIVE');
    state = await call(f, () => autodebit.transitionAutoDebitMandate(req(f, supervisor, { version: state.version, reason: 'Cliente revoca' },
      { mandateId: mandate.id }), 'revoke'));
    assert.equal(state.status, 'REVOKED');
    const detail = await call(f, () => autodebit.autoDebitMandateDetail(req(f, admin, {}, { mandateId: mandate.id }))) as any;
    assert.deepEqual(detail.events.map((e: any) => e.toStatus), ['PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'ACTIVE', 'REVOKED']);
    // Revocado: aunque venza la cuota siguiente (reloj adelantado un mes), no se planifica ni se cobra.
    const nextMonth = new Date(Date.now() + 32 * 86_400_000);
    await run(nextMonth);
    assert.equal((await executions(mandate.id)).length, 1, 'un mandato revocado no genera obligaciones');
    await reconcileAll('F revocación');

    // Cliente B: fondos insuficientes, reintentos acotados sin duplicar y cobro al recibir fondos.
    const loanB = await loan(clientB, 16000, 0, 2);
    const dueB = await firstOpen(loanB);
    const mandateB = await mandateFor(loanB, accountB.id);
    assert.ok(minor(dueB.total) > expected.get(accountB.id)!, 'la cuota supera el saldo de B');
    await run();
    let [executionB] = await executions(mandateB.id);
    assert.deepEqual([executionB.status, executionB.attempts, executionB.last_outcome], ['RETRY_PENDING', 1, 'INSUFFICIENT_FUNDS']);
    await run(minutesLater(5));
    assert.equal((await executions(mandateB.id))[0].attempts, 1, 'antes del intervalo no se reintenta');
    await run(minutesLater(16));
    [executionB] = await executions(mandateB.id);
    assert.deepEqual([executionB.status, executionB.attempts], ['RETRY_PENDING', 2]);
    await cashIn(accountB.id, clientB, '4000.00', [['2000.00', 2]]);
    await run(minutesLater(32));
    [executionB] = await executions(mandateB.id);
    assert.deepEqual([executionB.status, executionB.attempts], ['SUCCEEDED', 3]);
    debit(accountB.id, dueB.total);
    const paymentsB = (await sql(f, `SELECT count(*)::int AS n FROM payments WHERE tenant_id=$1 AND loan_id=$2`, [f.tenantId, loanB])).rows[0].n;
    assert.equal(paymentsB, 1, 'tres intentos, un solo cobro');
    const attempts = (await sql(f, `SELECT outcome FROM customer_account_autodebit_attempts WHERE tenant_id=$1 AND execution_id=$2
      ORDER BY attempt_no`, [f.tenantId, executionB.id])).rows.map((r: any) => r.outcome);
    assert.deepEqual(attempts, ['INSUFFICIENT_FUNDS', 'INSUFFICIENT_FUNDS', 'SUCCEEDED']);
    await reconcileAll('F');
  });

  // ================================================= PASO G — ESTADOS DE CUENTA
  await t.test('G estados de cuenta: todo el día de A con depósitos, retiros, transferencias, pagos, débitos y reversos', async () => {
    const view = await call(f, () => statements.accountStatement(Object.assign(req(f, admin, {}, { accountId: accountA.id }),
      { query: { from: day, to: day } }))) as any;
    const movements = (await sql(f, `SELECT movement_type, direction, amount::text AS amount, reversal_of IS NOT NULL AS compensation
      FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2`, [f.tenantId, accountA.id])).rows;
    const types = new Set(movements.map((m: any) => m.movement_type));
    for (const type of ['CASH_DEPOSIT', 'CASH_WITHDRAWAL', 'TRANSFER_OUT', 'LOAN_PAYMENT', 'LOAN_PRINCIPAL_PAYMENT']) {
      assert.ok(types.has(type), `el estado incluye ${type}`);
    }
    assert.ok(movements.some((m: any) => m.compensation), 'incluye reversos');
    const credits = movements.filter((m: any) => m.direction === 'CREDIT').reduce((sum: bigint, m: any) => sum + minor(m.amount), 0n);
    const debits = movements.filter((m: any) => m.direction === 'DEBIT').reduce((sum: bigint, m: any) => sum + minor(m.amount), 0n);
    const summary = view.summary ?? view;
    assert.equal(summary.openingBalance, '0.00');
    assert.equal(summary.totalCredits ?? summary.credits, text(credits));
    assert.equal(summary.totalDebits ?? summary.debits, text(debits));
    assert.equal(summary.closingBalance, text(expected.get(accountA.id)!));
    const issued = await call(f, () => statements.issueStatement(Object.assign(req(f, admin, { from: day, to: day,
      idempotencyKey: randomUUID() }, { accountId: accountA.id })))) as any;
    const statement = issued.body ?? issued;
    assert.match(statement.statementNumber ?? statement.number, /^EDC-/);
    const download = async () => {
      const headers: Record<string, string> = {}; let body: Buffer | undefined;
      const res = { setHeader: (name: string, value: unknown) => { headers[name] = String(value); }, send: (data: Buffer) => { body = data; } };
      await call(f, () => statements.statementPdf(Object.assign(req(f, admin, {}, { statementId: statement.id }), { query: {} }),
        res as unknown as Response));
      return body!;
    };
    const original = await download();
    assert.equal(original.subarray(0, 5).toString(), '%PDF-');
    // Un movimiento posterior no cambia la reimpresión: el snapshot es inmutable y su huella se verifica.
    await cashIn(accountA.id, clientA, '100.00', [['100.00', 1]]);
    const reprint = await download();
    assert.equal(createHash('sha256').update(reprint).digest('hex'), createHash('sha256').update(original).digest('hex'));
    await rejects(sql(f, `UPDATE customer_account_statements SET closing_balance=closing_balance+1 WHERE id=$1`, [statement.id]), '');
    await reconcileAll('G');
    // Subsequent security/concurrency cases create additional accounts; restore their normal plan capacity.
    (await import('../src/modules/subscriptions/dev-subscription.service.js')).devSimulation(f.tenantId)!.limits.clients=500;
  });

  // ============================================ REGRESIÓN — PRÉSTAMOS SIN CUENTAS
  await t.test('Regresión: cliente C sin cuenta solicita, recibe, paga cuotas, abona, liquida y consulta, sin Cuentas', async () => {
    const lifecycle = async (target: Fixture, clientId: string, officer: string) => {
      const productId = randomUUID();
      await sql(target, `INSERT INTO loan_products (id,tenant_id,name,minimum_amount,maximum_amount,annual_interest_rate,
          calculation_method,minimum_installments,maximum_installments,allowed_frequencies,created_by,updated_by)
        VALUES ($1,$2,'Personal 2H',100,1000000,24,'FLAT_INTEREST',1,24,ARRAY['MONTHLY']::text[],$3,$3)`,
      [productId, target.tenantId, target.ownerId]);
      // Política vigente sin requisitos documentales para desembolsar (los préstamos la congelan al crearse).
      await withBranch(target, () => withTenant(target.tenantId, c => recordTenantPolicyVersion(c, target.tenantId, target.ownerId,
        'Política de la validación 2H sin requisitos documentales')));
      const firstPaymentDate = (await sql(target, `SELECT ((now() AT TIME ZONE timezone)::date + interval '1 month')::date::text AS d
        FROM organizations WHERE id=$1`, [target.tenantId])).rows[0].d;
      const created = await call(target, () => invoke(postLoans, req(target, officer, { clientId, productId, principal: 6000,
        annualInterestRate: 24, installmentCount: 3, frequency: 'MONTHLY', firstPaymentDate, purpose: 'Regresión 2H' }, {},
      { role: 'CUSTOM', permissions: ['*'] })));
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const loanId = created.body.id as string;
      // Otra persona aprueba (el oficial que creó no revisa lo suyo).
      const reviewed = await call(target, () => invoke(postLoanReview, req(target, target.ownerId, { action: 'APPROVE',
        reason: 'Capacidad de pago verificada' }, { id: loanId })));
      assert.ok([200, 201].includes(reviewed.status), JSON.stringify(reviewed.body));
      const status = (await sql(target, 'SELECT status::text AS s FROM loans WHERE id=$1', [loanId])).rows[0].s;
      assert.equal(status, 'READY_FOR_DISBURSEMENT', 'sin requisitos de Cuentas para desembolsar');
      const disbursement = req(target, target.ownerId, { expectedLoanId: loanId, method: 'TRANSFER', reason: 'Desembolso regresión' }, { id: loanId });
      const key = randomUUID();
      disbursement.get = ((name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined) as Request['get'];
      const disbursed = await call(target, () => invoke(postLoanDisbursement, disbursement));
      assert.ok([200, 201].includes(disbursed.status), JSON.stringify(disbursed.body));
      const pay = (amount: string, extra: Record<string, unknown> = {}) => call(target, () => invoke(postPayments, req(target, target.ownerId,
        { loanId, amount: Number(amount), method: 'TRANSFER', reference: 'BANCO-2H', paymentType: 'INSTALLMENT', collectorIsRecorder: true,
          idempotencyKey: randomUUID(), ...extra })));
      const open = async () => (await sql(target, `SELECT total_amount::text AS total, paid_amount::text AS paid FROM installments
        WHERE tenant_id=$1 AND loan_id=$2 AND is_active AND status<>'PAID' ORDER BY installment_number`, [target.tenantId, loanId])).rows;
      const first = (await open())[0];
      // Cierre 2H: también sin Cuentas el cobro confirmado lleva su intención; repetirla tras el cobro ya no vale.
      const reviewedPayment = await preview(loanId, first.total, 'INSTALLMENT', target.ownerId, target);
      const installmentPaid = await pay(first.total, reviewedPayment.intentToken ? { expectedIntent: reviewedPayment.intentToken } : {});
      assert.equal(installmentPaid.status, 201, JSON.stringify(installmentPaid.body));
      assert.match(installmentPaid.body.receiptNumber, /^REC-/);
      if (reviewedPayment.intentToken) {
        const stale = await pay(first.total, { expectedIntent: reviewedPayment.intentToken });
        assert.deepEqual([stale.status, stale.body.code], [409, 'PAYMENT_INTENT_STALE'], 'la misma intención no cobra la cuota siguiente');
      }
      const principal = await pay('1000.00', { paymentType: 'PRINCIPAL', principalStrategy: 'REDUCE_TERM' });
      assert.equal(principal.status, 201, JSON.stringify(principal.body));
      const remaining = (await open()).reduce((sum: bigint, row: any) => sum + minor(row.total) - minor(row.paid), 0n);
      const payoff = await pay(text(remaining));
      assert.equal(payoff.status, 201, JSON.stringify(payoff.body));
      assert.equal((await sql(target, 'SELECT status::text AS s FROM loans WHERE id=$1', [loanId])).rows[0].s, 'PAID');
      const history = await call(target, () => invoke(getLoansById, req(target, target.ownerId, {}, { id: loanId })));
      assert.equal(history.status, 200);
      const receipts = (await sql(target, `SELECT count(*)::int AS n FROM payment_receipts r JOIN payments p ON p.tenant_id=r.tenant_id
        AND p.id=r.payment_id WHERE r.tenant_id=$1 AND p.loan_id=$2`, [target.tenantId, loanId])).rows[0].n;
      assert.equal(receipts, 3, 'un recibo por cobro');
      const methods = (await sql(target, `SELECT DISTINCT method::text AS m FROM payments WHERE tenant_id=$1 AND loan_id=$2`,
        [target.tenantId, loanId])).rows.map((r: any) => r.m);
      assert.deepEqual(methods, ['TRANSFER']);
      return loanId;
    };
    // Cliente C en la empresa con Cuentas habilitadas, sin ninguna cuenta propia.
    const loanC = await lifecycle(f, clientC, supervisor);
    assert.equal((await sql(f, `SELECT count(*)::int AS n FROM customer_account_parties WHERE tenant_id=$1 AND client_id=$2`,
      [f.tenantId, clientC])).rows[0].n, 0);
    assert.equal((await sql(f, `SELECT count(*)::int AS n FROM customer_account_loan_payments WHERE tenant_id=$1 AND loan_id=$2`,
      [f.tenantId, loanC])).rows[0].n, 0);
    // Empresa sin Cuentas: sin simulador comercial, sin autorización regulatoria y sin pasivo de depósitos.
    const client1 = await pool.connect();
    let plain: Fixture;
    try {
      plain = await seedCashTenant(client1, { label: 'Prestamista sin cuentas 2H' });
      fixtures.push(plain);
      await useCashRecognition(client1, plain.tenantId, plain.ownerId);
      await currentTenantPolicy(client1, plain.tenantId);
      await client1.query(`UPDATE organizations SET require_identity_document_for_disbursement=false,
        require_signed_contract_for_disbursement=false, require_signed_contract_copy_for_disbursement=false WHERE id=$1`, [plain.tenantId]);
      await client1.query(`INSERT INTO subscriptions (tenant_id,plan_id,status,trial_ends_at)
        SELECT $1,id,'TRIALING',now()+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [plain.tenantId]);
    } finally { client1.release(); }
    const availability = await call(plain, () => accounts.availability(req(plain, plain.ownerId))) as any;
    assert.equal(availability.commercial.available, true, 'el plan válido incluye Cuentas');
    assert.equal(availability.types.some((type:any)=>type.isAvailable&&type.canConfigure), false, 'sin autorización regulatoria no hay producto operable');
    const officer = await member(plain, 'oficial-sin-cuentas');
    const plainClient = await customer(plain, 'Diego', false);
    await lifecycle(plain, plainClient, officer);
    const residue = (await sql(plain, `SELECT
        (SELECT count(*) FROM customer_accounts WHERE tenant_id=$1) + (SELECT count(*) FROM customer_account_movements WHERE tenant_id=$1)
        + (SELECT count(*) FROM customer_account_loan_payments WHERE tenant_id=$1) AS n`, [plain.tenantId])).rows[0].n;
    assert.equal(Number(residue), 0);
    const columns = (await pool.query(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema='public'
      AND table_name IN ('loans','installments','payments','payment_allocations','loan_disbursements') AND column_name ~ '(account|mandate)'`)).rows[0].n;
    assert.equal(columns, 0, 'Préstamos no referencia Cuentas');
    await reconcileAll('Regresión');
  });

  // ========================================================= PERMISOS Y SEGURIDAD
  await t.test('Seguridad: RBAC por servicio, OWNER sin atajos, conflictos, otra empresa, otra sucursal, cuentas ajenas y RLS', async () => {
    // OWNER registra una solicitud de retiro: no puede aprobarla aunque tenga todos los permisos.
    const ownRequest = await call(f, () => withdrawals.createWithdrawal(req(f, admin, { holderClientId: clientA, amount: '2600.00',
      idempotencyKey: randomUUID(), deliveredLines: [] }, { accountId: accountA.id }))) as any;
    assert.equal(ownRequest.status, 'PENDING_APPROVAL');
    await rejects(call(f, () => withdrawals.approveWithdrawal(req(f, admin, { version: ownRequest.version },
      { withdrawalId: ownRequest.id }))), 'SELF', 403);
    await call(f, () => withdrawals.cancelWithdrawal(req(f, admin, { version: ownRequest.version, reason: 'Prueba de segregación' },
      { withdrawalId: ownRequest.id })));
    // Un aprobador con relación declarada con B no decide sobre B; la denegación queda auditada.
    const related = await member(f, 'aprobador-relacionado-2h');
    await declare(f, related, { statement: 'HAS_RELATIONSHIPS', relations: [{ clientId: clientB, relationship: 'SPOUSE_PARTNER' }] });
    const requested = (await call(f, () => accounts.requestAccount(req(f, supervisor, { productId: product.id, clientId: clientB,
      idempotencyKey: randomUUID() }))) as any).body;
    await rejects(call(f, () => accounts.approveAccount(req(f, related, { version: requested.version, reason: 'Relacionado' },
      { accountId: requested.id }))), 'ACCOUNT_CONFLICT_OF_INTEREST', 403);
    const blocked = (await sql(f, `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND action='ACCOUNT_CONFLICT_BLOCKED'
      AND user_id=$2`, [f.tenantId, related])).rows[0].n;
    assert.ok(blocked >= 1, 'la denegación por conflicto se audita');
    await call(f, () => accounts.rejectAccount(req(f, approver, { version: requested.version, reason: 'No procede' }, { accountId: requested.id })));
    // Otra empresa: no ve ni opera cuentas de esta, y RLS oculta sus filas.
    const client2 = await pool.connect();
    let foreign: Fixture;
    try {
      foreign = await seedCashTenant(client2, { label: 'Otra financiera 2H' }); fixtures.push(foreign);
      await client2.query(`INSERT INTO subscriptions (tenant_id,plan_id,status,trial_ends_at)
        SELECT $1,id,'TRIALING',now()+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [foreign.tenantId]);
    } finally { client2.release(); }
    await simulate(foreign);
    await declare(foreign, foreign.ownerId);
    await rejects(call(foreign, () => ledger.accountBalance(req(foreign, foreign.ownerId, {}, { accountId: accountA.id }))), 'ACCOUNT_NOT_FOUND', 404);
    await rejects(call(foreign, () => deposits.createDeposit(req(foreign, foreign.ownerId, { depositorClientId: clientA, amount: '10.00',
      idempotencyKey: randomUUID(), receivedLines: lines(foreign, [['10.00', 1]]) }, { accountId: accountA.id }))), 'NOT_FOUND', 404);
    assert.equal((await sql(foreign, 'SELECT count(*)::int AS n FROM customer_accounts WHERE id=$1', [accountA.id])).rows[0].n, 0);
    // Otra sucursal: un usuario limitado a otra sucursal no ve la cuenta.
    const north = (await sql(f, `INSERT INTO branches (tenant_id,code,name,status,is_main,timezone,created_by,currency)
      VALUES ($1,'NORTE2H','Norte 2H','ACTIVE',false,'America/Santo_Domingo',$2,'DOP') RETURNING id, code, name`, [f.tenantId, admin])).rows[0];
    const northOnly = { mode: 'BRANCH' as const, branchId: north.id, canViewAll: false, allowedBranchIds: [north.id],
      branches: [{ id: north.id, code: north.code, name: north.name, isMain: false, isPrimary: true }] };
    const northUser = await member(f, 'usuario-norte-2h');
    await rejects(withBranch({ ...f, branchContext: northOnly }, () => ledger.accountBalance(req(f, northUser, {}, { accountId: accountA.id },
      { role: 'CUSTOM', permissions: ['accounts.view'] }, {}, northOnly))), 'ACCOUNT_NOT_FOUND', 404);
    // Sin contexto de empresa la base no devuelve nada (FORCE RLS).
    const raw = await pool.connect();
    try {
      const visible = (await raw.query("SELECT set_config('app.tenant_id','',false); SELECT count(*)::int AS n FROM customer_accounts")) as any;
      assert.equal(visible[1].rows[0].n, 0);
    } finally { raw.release(); }
    await reconcileAll('Seguridad');
  });

  // ======================================================= CONCURRENCIA INTEGRADA
  await t.test('Concurrencia: retiros, retiro+transferencia, transferencia+pago, pago manual+débito, dos workers, revocación y reverso', async () => {
    const fresh = async (label: string, amount: string) => {
      const clientId = await customer(f, label);
      const requested = (await call(f, () => accounts.requestAccount(req(f, supervisor, { productId: product.id, clientId,
        idempotencyKey: randomUUID() }))) as any).body;
      const active = await call(f, () => accounts.approveAccount(req(f, approver, { version: requested.version, reason: 'Aprobada' },
        { accountId: requested.id }))) as any;
      tracked.set(active.id, label); expected.set(active.id, 0n);
      await cashIn(active.id, clientId, amount, [['1000.00', Number(amount) / 1000]]);
      return { id: active.id as string, clientId, number: active.accountNumber as string };
    };
    const settle = async (works: Array<Promise<unknown>>) => {
      const results = await Promise.allSettled(works);
      for (const result of results) if (result.status === 'rejected') {
        const message = String((result.reason as Error).message);
        assert.doesNotMatch(message, /deadlock/i, 'sin deadlocks no controlados');
      }
      return results;
    };
    // Dos retiros de 2,000 sobre 3,000: uno pasa, sin sobregiro.
    const d1 = await fresh('Dora', '3000.00');
    const twin = () => call(f, () => withdrawals.createWithdrawal(req(f, teller, { holderClientId: d1.clientId, amount: '2000.00',
      idempotencyKey: randomUUID(), deliveredLines: lines(f, [['2000.00', 1]]) }, { accountId: d1.id })));
    let results = await settle([twin(), twin()]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    debit(d1.id, '2000.00');
    await reconcileAll('Concurrencia retiros');
    // Retiro y transferencia a la vez sobre 3,000 (2,000 cada uno): uno pasa.
    const d2 = await fresh('Elisa', '3000.00');
    results = await settle([
      call(f, () => withdrawals.createWithdrawal(req(f, teller, { holderClientId: d2.clientId, amount: '2000.00', idempotencyKey: randomUUID(),
        deliveredLines: lines(f, [['2000.00', 1]]) }, { accountId: d2.id }))),
      call(f, () => transfers.createTransfer(req(f, teller, { holderClientId: d2.clientId, destinationAccountId: accountB.id, amount: '2000.00',
        concept: 'Concurrente', idempotencyKey: randomUUID() }, { accountId: d2.id })))
    ]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    debit(d2.id, '2000.00');
    if (results[1]!.status === 'fulfilled') credit(accountB.id, '2000.00');
    await reconcileAll('Concurrencia retiro+transferencia');
    // Transferencia y pago de préstamo a la vez: los fondos alcanzan para uno.
    const d3Client = await customer(f, 'Fabio');
    const requestedD3 = (await call(f, () => accounts.requestAccount(req(f, supervisor, { productId: product.id, clientId: d3Client,
      idempotencyKey: randomUUID() }))) as any).body;
    const d3 = await call(f, () => accounts.approveAccount(req(f, approver, { version: requestedD3.version, reason: 'Aprobada' },
      { accountId: requestedD3.id }))) as any;
    tracked.set(d3.id, 'Fabio'); expected.set(d3.id, 0n);
    const loanD3 = await loan(d3Client, 6000, 0, 2);
    const dueD3 = await firstOpen(loanD3);
    await cashIn(d3.id, d3Client, '4000.00', [['1000.00', 4]]);
    results = await settle([
      call(f, () => transfers.createTransfer(req(f, teller, { holderClientId: d3Client, destinationAccountId: accountB.id, amount: '3500.00',
        concept: 'Concurrente', idempotencyKey: randomUUID() }, { accountId: d3.id }))),
      call(f, async () => loanPayments.createLoanPayment(req(f, teller, await confirmed({ loanId: loanD3, amount: dueD3.total,
        paymentType: 'INSTALLMENT', idempotencyKey: randomUUID(), authorization: authorization() }), { accountId: d3.id })))
    ]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    if (results[0]!.status === 'fulfilled') { debit(d3.id, '3500.00'); credit(accountB.id, '3500.00'); } else debit(d3.id, dueD3.total);
    await reconcileAll('Concurrencia transferencia+pago');
    // Pago manual y débito automático de la misma cuota a la vez; luego dos workers: un solo cobro.
    const d4 = await fresh('Gema', '9000.00');
    const loanD4 = await loan(d4.clientId, 6000, 0, 2);
    const dueD4 = await firstOpen(loanD4);
    const pendingD4 = await call(f, () => autodebit.createAutoDebitMandate(req(f, supervisor, { loanId: loanD4, accountId: d4.id, startDate: day,
      idempotencyKey: randomUUID(), consent: { identityVerified: true, informed: true, method: 'SIGNED_FORM_ARCHIVED',
        reference: `AUT-2H-${randomUUID().slice(0, 8)}`, archiveLocation: 'Archivo físico 2H' } }))) as any;
    const mandateD4 = await call(f, () => autodebit.transitionAutoDebitMandate(req(f, approver, { version: pendingD4.version, reason: 'Verificado' },
      { mandateId: pendingD4.id }), 'approve')) as any;
    const manualD4 = await confirmed({ loanId: loanD4, amount: dueD4.total, paymentType: 'INSTALLMENT',
      idempotencyKey: randomUUID(), authorization: authorization() });
    const raced = await settle([
      call(f, () => loanPayments.createLoanPayment(req(f, teller, manualD4, { accountId: d4.id }))),
      runner.runAutoDebits({ tenantId: f.tenantId }),
      runner.runAutoDebits({ tenantId: f.tenantId })
    ]);
    // Invariante: cada cuota se cobra a lo sumo una vez y la ejecución automática es una sola. Cierre 2H (2H-01): el pago
    // manual se confirmó para la cuota 1; si el débito automático la cobró primero, el manual recibe 409 y nunca se
    // aplica como adelanto de la cuota 2.
    if (raced[0]!.status === 'rejected') {
      assert.equal((raced[0] as PromiseRejectedResult).reason?.code, 'PAYMENT_INTENT_STALE', String((raced[0] as PromiseRejectedResult).reason?.message));
    }
    const allocD4 = (await sql(f, `SELECT p.payment_channel AS channel, a.installment_number_snapshot AS n, a.amount::text AS amount
      FROM payments p JOIN payment_allocations a ON a.tenant_id=p.tenant_id AND a.payment_id=p.id
      WHERE p.tenant_id=$1 AND p.loan_id=$2 AND p.status='CONFIRMED' ORDER BY a.installment_number_snapshot`, [f.tenantId, loanD4])).rows;
    const perInstallment = new Map<number, bigint>();
    for (const row of allocD4) perInstallment.set(row.n, (perInstallment.get(row.n) ?? 0n) + minor(row.amount));
    for (const [, amount] of perInstallment) assert.ok(amount <= minor(dueD4.total), `ninguna cuota se cobra dos veces: ${JSON.stringify(allocD4)}`);
    assert.equal(allocD4.length, 1, `un solo cobro de la cuota 1, sin adelanto involuntario: ${JSON.stringify(allocD4)}`);
    assert.equal(allocD4[0].n, 1, 'el cobro es de la cuota que se confirmó');
    const automaticD4 = (await sql(f, `SELECT count(*)::int AS n FROM customer_account_autodebit_executions WHERE tenant_id=$1
      AND mandate_id=$2 AND status='SUCCEEDED'`, [f.tenantId, mandateD4.id])).rows[0].n;
    assert.ok(automaticD4 <= 1, 'una sola ejecución automática aunque corran dos workers');
    for (const row of allocD4) debit(d4.id, row.amount);
    await reconcileAll('Concurrencia pago+débito');
    // Revocación concurrente con una ejecución: nunca un cobro después de revocado.
    const d5 = await fresh('Hugo', '9000.00');
    const loanD5 = await loan(d5.clientId, 6000, 0, 2);
    const dueD5 = await firstOpen(loanD5);
    const pendingD5 = await call(f, () => autodebit.createAutoDebitMandate(req(f, supervisor, { loanId: loanD5, accountId: d5.id, startDate: day,
      idempotencyKey: randomUUID(), consent: { identityVerified: true, informed: true, method: 'SIGNED_FORM_ARCHIVED',
        reference: `AUT-2H-${randomUUID().slice(0, 8)}`, archiveLocation: 'Archivo físico 2H' } }))) as any;
    const mandateD5 = await call(f, () => autodebit.transitionAutoDebitMandate(req(f, approver, { version: pendingD5.version, reason: 'Verificado' },
      { mandateId: pendingD5.id }), 'approve')) as any;
    await settle([
      runner.runAutoDebits({ tenantId: f.tenantId }),
      call(f, () => autodebit.transitionAutoDebitMandate(req(f, supervisor, { version: mandateD5.version, reason: 'Revoca' },
        { mandateId: mandateD5.id }), 'revoke'))
    ]);
    const paidD5 = (await sql(f, `SELECT count(*)::int AS n FROM payments WHERE tenant_id=$1 AND loan_id=$2 AND status='CONFIRMED'`,
      [f.tenantId, loanD5])).rows[0].n;
    assert.ok(paidD5 <= 1, 'a lo sumo el cobro que ganó el bloqueo del mandato');
    if (paidD5) debit(d5.id, dueD5.total);
    const statusD5 = (await sql(f, 'SELECT status FROM customer_account_autodebit_mandates WHERE tenant_id=$1 AND id=$2',
      [f.tenantId, mandateD5.id])).rows[0].status;
    assert.equal(statusD5, 'REVOKED', 'la revocación siempre se aplica (espera el bloqueo, no se pierde)');
    // Después de revocado, ninguna pasada vuelve a cobrar, ni con el reloj un mes adelante.
    await runner.runAutoDebits({ tenantId: f.tenantId, asOf: new Date(Date.now() + 32 * 86_400_000) });
    assert.equal((await sql(f, `SELECT count(*)::int AS n FROM payments WHERE tenant_id=$1 AND loan_id=$2 AND status='CONFIRMED'`,
      [f.tenantId, loanD5])).rows[0].n, paidD5);
    await reconcileAll('Concurrencia revocación');
    // Reverso y nuevo cobro: anular el cobro automático de D4 mientras corre el worker no provoca un cobro nuevo.
    // Un cobro anterior no se anula con otro posterior vivo (P0-1): primero se anula el adelanto del hallazgo 2H-01.
    const confirmedD4 = async () => (await sql(f, `SELECT p.id, p.payment_channel AS channel, p.amount::text AS amount FROM payments p
      WHERE p.tenant_id=$1 AND p.loan_id=$2 AND p.status='CONFIRMED' ORDER BY p.created_at`, [f.tenantId, loanD4])).rows;
    let live = await confirmedD4();
    while (live.length > 1) {
      const latest = live.at(-1)!;
      const voided = await voidPayment(latest.id);
      assert.equal(voided.status, 200, JSON.stringify(voided.body));
      credit(d4.id, latest.amount);
      live = await confirmedD4();
    }
    await reconcileAll('Concurrencia anulación del adelanto');
    const [target] = live;
    const executionD4 = (await sql(f, `SELECT id, status FROM customer_account_autodebit_executions
      WHERE tenant_id=$1 AND mandate_id=$2 AND payment_id=$3`, [f.tenantId, mandateD4.id, target!.id])).rows[0];
    const [voidResult] = await settle([voidPayment(target!.id), runner.runAutoDebits({ tenantId: f.tenantId, asOf: minutesLater(20) })]);
    assert.equal(voidResult!.status, 'fulfilled', String((voidResult as PromiseRejectedResult).reason?.message));
    credit(d4.id, target!.amount);
    const after = await confirmedD4();
    assert.deepEqual(after, [], 'el cobro anulado no se reemplaza por otro automático');
    if (target!.channel === 'AUTO_DEBIT') {
      assert.ok(executionD4, 'la ejecución consultada corresponde al pago automático que se anula');
      const status = (await sql(f, 'SELECT status FROM customer_account_autodebit_executions WHERE tenant_id=$1 AND id=$2',
        [f.tenantId, executionD4.id])).rows[0].status;
      assert.equal(status, 'REVERSED', 'la ejecución revertida queda cerrada y no se vuelve a cobrar sola');
    }
    await runner.runAutoDebits({ tenantId: f.tenantId, asOf: minutesLater(40) });
    assert.deepEqual(await confirmedD4(), []);
    await reconcileAll('Concurrencia final');
  });

  // ======================================================= CIERRE 2H — 2H-01 Y 2H-02
  await t.test('Cierre 2H: intención confirmada del pago manual frente al débito automático, con el orden controlado', async (tt) => {
    const openFunded = async (label: string, amount: string, productId = product.id) => {
      const clientId = await customer(f, label);
      const requested = (await call(f, () => accounts.requestAccount(req(f, supervisor, { productId, clientId,
        idempotencyKey: randomUUID() }))) as any).body;
      const active = await call(f, () => accounts.approveAccount(req(f, approver, { version: requested.version, reason: 'Aprobada' },
        { accountId: requested.id }))) as any;
      tracked.set(active.id, label); expected.set(active.id, 0n);
      await cashIn(active.id, clientId, amount, [['1000.00', Number(amount) / 1000]]);
      return { id: active.id as string, clientId };
    };
    const activeMandate = async (loanId: string, accountId: string) => {
      const pending = await call(f, () => autodebit.createAutoDebitMandate(req(f, supervisor, { loanId, accountId, startDate: day,
        idempotencyKey: randomUUID(), consent: { identityVerified: true, informed: true, method: 'SIGNED_FORM_ARCHIVED',
          reference: `AUT-2H01-${randomUUID().slice(0, 8)}`, archiveLocation: 'Archivo físico cierre 2H' } }))) as any;
      return call(f, () => autodebit.transitionAutoDebitMandate(req(f, approver, { version: pending.version, reason: 'Verificado' },
        { mandateId: pending.id }), 'approve')) as Promise<any>;
    };
    const manual = (accountId: string, body: Record<string, unknown>, actor = teller) =>
      call(f, () => loanPayments.createLoanPayment(req(f, actor, body, { accountId }))) as Promise<any>;
    const body = (loanId: string, amount: string, token: string, extra: Record<string, unknown> = {}) => ({
      loanId, amount, paymentType: 'INSTALLMENT', idempotencyKey: randomUUID(), authorization: authorization(), expectedIntent: token, ...extra });
    /** El 409 de intención: código, estado y lo que haría ahora el mismo importe. */
    async function stale(work: Promise<unknown>) {
      let caught: any;
      await assert.rejects(work, (error: any) => { caught = error; return true; });
      assert.deepEqual([caught.code, caught.status], ['PAYMENT_INTENT_STALE', 409], String(caught.message));
      assert.match(caught.message, /cambió/);
      return caught.details?.current as { operationalDate: string; balance: string; targets: Array<{ installmentNumber: number; newStatus: string }> };
    }
    const installmentsOf = async (loanId: string) => (await sql(f, `SELECT installment_number AS n, paid_amount::text AS paid,
        status::text AS status FROM installments WHERE tenant_id=$1 AND loan_id=$2 AND is_active ORDER BY installment_number`,
    [f.tenantId, loanId])).rows;
    const dueContext = (loanId: string, actor = teller) =>
      call(f, () => paymentDueContext(req(f, actor, {}, { loanId }))) as Promise<any>;
    const cashTransfer = (loanId: string, amount: string, extra: Record<string, unknown> = {}) =>
      call(f, () => invoke(postPayments, req(f, admin, { loanId, amount: Number(amount), method: 'TRANSFER', reference: 'BANCO-2H01',
        paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID(), ...extra })));

    // 1. El hallazgo, en orden fijo: el cajero revisa la cuota 1, el worker la cobra, el cajero confirma lo que vio.
    const iris = await openFunded('Iris', '9000.00');
    const loanIris = await loan(iris.clientId, 6000, 0, 2);
    const dueIris = await firstOpen(loanIris);
    const mandateIris = await activeMandate(loanIris, iris.id);
    // 2H-02: la pantalla de cobro sabe que hay un débito automático activo (sin datos de la cuenta).
    const notice = (await dueContext(loanIris)).autoDebit;
    assert.deepEqual(notice, { active: true, pendingExecution: false, lastChargedOn: null });
    const reviewed = await preview(loanIris, dueIris.total);
    assert.deepEqual(reviewed.intentTargets, [{ installmentNumber: 1, amount: dueIris.total, newStatus: 'PAID' }]);
    const stalledBody = body(loanIris, dueIris.total, reviewed.intentToken);
    const before = await counters();
    await runner.runAutoDebits({ tenantId: f.tenantId });
    const [executionIris] = (await sql(f, `SELECT status FROM customer_account_autodebit_executions WHERE tenant_id=$1 AND mandate_id=$2`,
      [f.tenantId, mandateIris.id])).rows;
    assert.equal(executionIris.status, 'SUCCEEDED', 'el débito automático cobró la cuota 1');
    debit(iris.id, dueIris.total);
    assert.equal((await dueContext(loanIris)).autoDebit.lastChargedOn, day);
    const current = await stale(manual(iris.id, stalledBody));
    assert.deepEqual(current.targets.map(item => [item.installmentNumber, item.newStatus]), [[2, 'PAID']],
      'el mismo importe ahora iría a la cuota 2: se informa, no se aplica');
    // Un reintento con la misma intención (misma clave, tras perder la respuesta) sigue rechazado y sin escribir nada.
    await stale(manual(iris.id, stalledBody));
    const change = delta(before, await counters());
    assert.deepEqual([change.payments, change.receipts, change.mov, change.cash, change.cj, change.eg], [1, 1, 1, 0, 0, 0],
      'solo el cobro automático: ningún débito, REC, MOV ni Caja del manual');
    assert.equal((await sql(f, 'SELECT count(*)::int AS n FROM customer_account_loan_payments WHERE tenant_id=$1 AND idempotency_key=$2',
      [f.tenantId, stalledBody.idempotencyKey])).rows[0].n, 0, 'sin operación del pago rechazado');
    assert.equal((await sql(f, `SELECT count(*)::int AS n FROM customer_account_holds WHERE tenant_id=$1 AND account_id=$2 AND status='ACTIVE'`,
      [f.tenantId, iris.id])).rows[0].n, 0, 'sin reservas');
    assert.deepEqual((await installmentsOf(loanIris)).map((row: any) => [row.n, row.status]), [[1, 'PAID'], [2, 'PENDING']],
      'la cuota 2 no recibió un adelanto involuntario');
    await reconcileAll('2H-01 débito automático primero');
    // Anticipo expresamente autorizado: se revisa de nuevo, el titular acepta pagar la cuota 2 y se confirma.
    const advance = await preview(loanIris, dueIris.total);
    assert.deepEqual(advance.intentTargets.map((item: any) => item.installmentNumber), [2]);
    const advanced = await manual(iris.id, body(loanIris, dueIris.total, advance.intentToken));
    assert.equal(advanced.status, 'EXECUTED');
    debit(iris.id, dueIris.total);
    const allocated = (await sql(f, `SELECT installment_number_snapshot AS n FROM payment_allocations WHERE tenant_id=$1 AND payment_id=$2`,
      [f.tenantId, advanced.paymentId])).rows.map((row: any) => row.n);
    assert.deepEqual(allocated, [2], 'el anticipo va exactamente a la cuota confirmada');
    await reconcileAll('2H-01 anticipo confirmado');

    // 2. Confirmación manual antes del worker: el débito automático ya no encuentra nada que cobrar.
    const julia = await openFunded('Julia', '9000.00');
    const loanJulia = await loan(julia.clientId, 6000, 0, 2);
    const dueJulia = await firstOpen(loanJulia);
    const mandateJulia = await activeMandate(loanJulia, julia.id);
    const first = await manual(julia.id, body(loanJulia, dueJulia.total, (await preview(loanJulia, dueJulia.total)).intentToken));
    assert.equal(first.status, 'EXECUTED');
    debit(julia.id, dueJulia.total);
    await runner.runAutoDebits({ tenantId: f.tenantId });
    const executionsJulia = (await sql(f, `SELECT status FROM customer_account_autodebit_executions WHERE tenant_id=$1 AND mandate_id=$2`,
      [f.tenantId, mandateJulia.id])).rows.map((row: any) => row.status);
    assert.ok(executionsJulia.every((status: string) => status !== 'SUCCEEDED'), `sin cobro automático: ${executionsJulia}`);
    assert.deepEqual((await installmentsOf(loanJulia)).map((row: any) => row.status), ['PAID', 'PENDING']);
    // Revocación del mandato entre la revisión y la confirmación: no cambia el préstamo, la intención sigue vigente.
    const reviewJulia = await preview(loanJulia, dueJulia.total);
    const mandateState = await call(f, () => autodebit.autoDebitMandateDetail(req(f, admin, {}, { mandateId: mandateJulia.id }))) as any;
    await call(f, () => autodebit.transitionAutoDebitMandate(req(f, supervisor, { version: mandateState.version, reason: 'Cliente revoca' },
      { mandateId: mandateJulia.id }), 'revoke'));
    assert.equal((await dueContext(loanJulia)).autoDebit.active, false, 'revocado: ya no se avisa');
    assert.equal((await manual(julia.id, body(loanJulia, dueJulia.total, reviewJulia.intentToken))).status, 'EXECUTED');
    debit(julia.id, dueJulia.total);
    await reconcileAll('2H-01 manual primero y revocación');

    // 3. Dos cajeros confirman la misma revisión a la vez: uno cobra la cuota 1; el otro recibe 409, no un adelanto.
    const kevin = await openFunded('Kevin', '9000.00');
    const loanKevin = await loan(kevin.clientId, 6000, 0, 2);
    const dueKevin = await firstOpen(loanKevin);
    const shared = (await preview(loanKevin, dueKevin.total)).intentToken;
    const twins = await Promise.allSettled([manual(kevin.id, body(loanKevin, dueKevin.total, shared)),
      manual(kevin.id, body(loanKevin, dueKevin.total, shared), supervisor)]);
    assert.equal(twins.filter(item => item.status === 'fulfilled').length, 1, JSON.stringify(twins.map(item => item.status)));
    const loser = twins.find(item => item.status === 'rejected') as PromiseRejectedResult;
    assert.equal(loser.reason?.code, 'PAYMENT_INTENT_STALE', String(loser.reason?.message));
    debit(kevin.id, dueKevin.total);
    assert.deepEqual((await installmentsOf(loanKevin)).map((row: any) => row.status), ['PAID', 'PENDING']);
    await reconcileAll('2H-01 dos cajeros');
    // Reverso entre la revisión y la confirmación: anular el cobro cambia a dónde iría el importe.
    const reviewKevin = await preview(loanKevin, dueKevin.total);
    const kevinPaid = (twins.find(item => item.status === 'fulfilled') as PromiseFulfilledResult<any>).value;
    const voided = await voidPayment(kevinPaid.paymentId);
    assert.equal(voided.status, 200, JSON.stringify(voided.body));
    credit(kevin.id, dueKevin.total);
    assert.deepEqual((await stale(manual(kevin.id, body(loanKevin, dueKevin.total, reviewKevin.intentToken)))).targets
      .map(item => item.installmentNumber), [1]);
    await reconcileAll('2H-01 reverso');

    // 4. Pago parcial y abono a capital: válidos con su intención; otro cobro en medio los vuelve obsoletos.
    const lucia = await openFunded('Lucía', '9000.00');
    const loanLucia = await loan(lucia.clientId, 6000, 0, 2);
    const partialReview = await preview(loanLucia, '1000.00');
    assert.deepEqual(partialReview.intentTargets.map((item: any) => [item.installmentNumber, item.newStatus]), [[1, 'PARTIAL']]);
    const cashAside = await cashTransfer(loanLucia, '500.00');
    assert.equal(cashAside.status, 201, JSON.stringify(cashAside.body));
    await stale(manual(lucia.id, body(loanLucia, '1000.00', partialReview.intentToken)));
    const partial = await manual(lucia.id, body(loanLucia, '1000.00', (await preview(loanLucia, '1000.00')).intentToken));
    assert.equal(partial.status, 'EXECUTED');
    debit(lucia.id, '1000.00');
    assert.deepEqual((await installmentsOf(loanLucia)).map((row: any) => [row.paid, row.status]), [['1500.00', 'PARTIAL'], ['0.00', 'PENDING']]);
    await reconcileAll('2H-01 parcial');
    const mario = await openFunded('Mario', '9000.00');
    const loanMario = await loan(mario.clientId, 12000, 24, 4);
    const principalReview = await preview(loanMario, '1000.00', 'PRINCIPAL');
    assert.deepEqual(principalReview.intentTargets, [], 'un abono reprograma: no apunta a una cuota');
    const otherPrincipal = await cashTransfer(loanMario, '500.00', { paymentType: 'PRINCIPAL', principalStrategy: 'REDUCE_TERM' });
    assert.equal(otherPrincipal.status, 201, JSON.stringify(otherPrincipal.body));
    await stale(manual(mario.id, body(loanMario, '1000.00', principalReview.intentToken,
      { paymentType: 'PRINCIPAL', principalStrategy: 'REDUCE_TERM' })));
    const principal = await manual(mario.id, body(loanMario, '1000.00', (await preview(loanMario, '1000.00', 'PRINCIPAL')).intentToken,
      { paymentType: 'PRINCIPAL', principalStrategy: 'REDUCE_TERM' }));
    assert.equal(principal.status, 'EXECUTED');
    debit(mario.id, '1000.00');
    await reconcileAll('2H-01 abono a capital');

    // 5. Mora: una condonación entre la revisión y la confirmación cambia el reparto de la cuota vencida.
    const nora = await openFunded('Nora', '9000.00');
    const loanNora = await loan(nora.clientId, 6000, 0, 2);
    await sql(f, `UPDATE loans SET product_snapshot = coalesce(product_snapshot,'{}'::jsonb) || '{"lateFeeMode":"DAILY","lateFeePercent":36,
      "gracePeriodDays":0,"fixedPenalty":0}'::jsonb WHERE tenant_id=$1 AND id=$2`, [f.tenantId, loanNora]);
    await sql(f, `UPDATE installments SET due_date = due_date - 10 WHERE tenant_id=$1 AND loan_id=$2 AND installment_number=1`,
      [f.tenantId, loanNora]);
    const overdue = (await dueContext(loanNora)).installments[0];
    assert.ok(minor(String(overdue.lateFeeAmount)) > 0n, 'la cuota vencida tiene mora');
    const settlement = Number(overdue.settlementAmount).toFixed(2);
    const moraReview = await preview(loanNora, settlement);
    const waived = await call(f, () => invoke(postLateFeeWaiver, req(f, admin, { installmentId: overdue.id,
      amount: Number(overdue.lateFeeAmount), reason: 'Acuerdo comercial verificado con el cliente.', idempotencyKey: randomUUID() },
    { loanId: loanNora })));
    assert.equal(waived.status, 201, JSON.stringify(waived.body));
    await stale(manual(nora.id, body(loanNora, settlement, moraReview.intentToken)));
    await reconcileAll('2H-01 mora');

    // 6. Cambio de día (reloj controlado): el mismo importe ya no es la misma intención. Sin escribir nada.
    await tt.test('cambio de día entre la revisión y la confirmación', async (clock) => {
      const start = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString().replace('.000Z', 'Z');
      const controlled = postgresTestClock(clock, start);
      const olga = await openFunded('Olga', '9000.00');
      const loanOlga = await loan(olga.clientId, 6000, 0, 2);
      const dueOlga = await firstOpen(loanOlga);
      const dayReview = await preview(loanOlga, dueOlga.total, 'INSTALLMENT', admin);
      const beforeDay = await counters();
      controlled.set(new Date(Date.parse(start) + 86_400_000).toISOString().replace('.000Z', 'Z'));
      const nextDay = await cashTransfer(loanOlga, dueOlga.total, { expectedIntent: dayReview.intentToken });
      assert.deepEqual([nextDay.status, nextDay.body.code], [409, 'PAYMENT_INTENT_STALE'], JSON.stringify(nextDay.body));
      assert.notEqual(nextDay.body.details.current.operationalDate, dayReview.operationalDate);
      assert.deepEqual(delta(beforeDay, await counters()), Object.fromEntries(Object.keys(beforeDay).map(key => [key, 0])));
    });
    await reconcileAll('2H-01 cambio de día');

    // 7. Solicitud con aprobación: la intención queda en su huella; si el préstamo cambió, la aprobación da 409 sin cobrar.
    const gated = await call(f, () => accounts.createProduct(req(f, admin, { code: 'AHO-2H01', productType: 'SAVINGS_DEMAND',
      version: { name: 'Ahorro con aprobación de pagos 2H', changeReason: 'Cierre 2H', requiresIdentityDocument: true,
        dualControlThreshold: '2500.00', loanPaymentsEnabled: true, loanPaymentApprovalThreshold: '2000.00' } }))) as any;
    const pablo = await openFunded('Pablo', '9000.00', gated.id);
    const loanPablo = await loan(pablo.clientId, 6000, 0, 2);
    const duePablo = await firstOpen(loanPablo);
    const requested = await manual(pablo.id, body(loanPablo, duePablo.total, (await preview(loanPablo, duePablo.total)).intentToken));
    assert.equal(requested.status, 'PENDING', 'desde el umbral es una solicitud con reserva');
    const cashMeanwhile = await cashTransfer(loanPablo, '100.00');
    assert.equal(cashMeanwhile.status, 201, JSON.stringify(cashMeanwhile.body));
    await stale(call(f, () => loanPayments.approveLoanPayment(req(f, approver, { version: requested.version, reason: 'Revisada' },
      { loanPaymentId: requested.id }))));
    const still = (await sql(f, `SELECT r.status, h.status AS hold FROM customer_account_loan_payments r JOIN customer_account_holds h
      ON h.tenant_id=r.tenant_id AND h.id=r.hold_id WHERE r.tenant_id=$1 AND r.id=$2`, [f.tenantId, requested.id])).rows[0];
    assert.deepEqual(still, { status: 'PENDING', hold: 'ACTIVE' }, 'nada se cobró; la solicitud espera su rechazo');
    await call(f, () => loanPayments.rejectLoanPayment(req(f, approver, { version: requested.version,
      reason: 'El préstamo cambió; se registra una solicitud nueva con el titular' }, { loanPaymentId: requested.id })));
    const renewed = await manual(pablo.id, body(loanPablo, '2900.00', (await preview(loanPablo, '2900.00')).intentToken));
    assert.equal(renewed.status, 'PENDING');
    const executed = await call(f, () => loanPayments.approveLoanPayment(req(f, approver, { version: renewed.version, reason: 'Revisada' },
      { loanPaymentId: renewed.id }))) as any;
    assert.equal(executed.status, 'EXECUTED');
    debit(pablo.id, '2900.00');
    assert.deepEqual((await installmentsOf(loanPablo)).map((row: any) => row.status), ['PAID', 'PENDING']);
    await reconcileAll('2H-01 aprobación');

    // 8. Sin intención no hay pago presencial desde cuenta; otra empresa no ve el aviso del mandato.
    await assert.rejects(manual(iris.id, { loanId: loanIris, amount: '100.00', paymentType: 'INSTALLMENT', idempotencyKey: randomUUID(),
      authorization: authorization() }), (error: any) => /expectedIntent|Required|requerid|resumen/i.test(JSON.stringify(error.issues ?? error.message)));
  });

  // ============================================================ REVISIÓN DEL WORKER
  await t.test('Worker: schema confirmado antes de escribir, ejecutor técnico mínimo y auditoría de intentos', async () => {
    assert.equal(await runner.autoDebitSchemaState(), 'READY');
    const executor = (await pool.query(`SELECT is_active, password_hash='!autodebit-no-login' AS sentinel FROM users WHERE id=$1`,
      [loanPayments.AUTODEBIT_EXECUTOR_ID])).rows[0];
    assert.deepEqual(executor, { is_active: false, sentinel: true });
    const membership = (await sql(f, `SELECT m.is_active, r.permissions, r.is_system FROM memberships m JOIN roles r ON r.tenant_id=m.tenant_id
      AND r.id=m.role_id WHERE m.tenant_id=$1 AND m.user_id=$2`, [f.tenantId, loanPayments.AUTODEBIT_EXECUTOR_ID])).rows[0];
    assert.deepEqual(membership, { is_active: false, permissions: [], is_system: true });
    const humanAuto = (await sql(f, `SELECT count(*)::int AS n FROM payments WHERE tenant_id=$1 AND payment_channel='AUTO_DEBIT'
      AND recorded_by <> $2`, [f.tenantId, loanPayments.AUTODEBIT_EXECUTOR_ID])).rows[0].n;
    assert.equal(humanAuto, 0, 'solo el ejecutor técnico registra cobros automáticos');
    const stuck = (await sql(f, `SELECT count(*)::int AS n FROM customer_account_autodebit_executions WHERE tenant_id=$1
      AND status IN ('SCHEDULED','RETRY_PENDING') AND attempts >= (SELECT max_attempts FROM customer_account_autodebit_settings WHERE tenant_id=$1)`,
    [f.tenantId])).rows[0].n;
    assert.equal(stuck, 0, 'ninguna ejecución abierta supera el máximo de intentos');
    await reconcileAll('Worker');
  });
});

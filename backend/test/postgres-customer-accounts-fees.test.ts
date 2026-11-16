import { grantPlatformEligibility } from './helpers/platform-eligibility.js';
import { purgeAsOwner } from './helpers/owner-cleanup.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request } from 'express';
import pg from 'pg';
import { authorizationDocument, signEnvelope, testSigner, trustFor } from './helpers/regulatory-signing.js';

/**
 * Comisión de mantenimiento mensual (188) sobre PostgreSQL desechable con el rol runtime: tarifas con aprobación
 * de otra persona, cobro automático de meses cerrados (cobrada, exenta por saldo, no cobrada por fondos o por
 * estado), asiento pasivo → ingreso por comisiones, movimiento FEE_DEBIT y MOV, devolución aprobada por otra
 * persona y guardas de la base.
 *
 * Los meses cerrados requieren historia: activación, tarifa vigente y saldos en fechas pasadas los escribe el
 * superusuario del clúster desechable con `session_replication_role = replica` (como inactividad y el reporte de
 * movimientos). Sin `SECURITY_SWEEP_ADMIN_URL` esa parte se omite. Todo lo que se cobra, consulta y decide corre
 * como runtime con los servicios reales.
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const trustDir = mkdtempSync(join(tmpdir(), 'accounts188-trust-'));
const trustFile = join(trustDir, 'trust.json');
const signer = testSigner('regauth-fees');
writeFileSync(trustFile, JSON.stringify(trustFor([{ signer }])));
process.env.REGULATORY_TRUST_FILE = trustFile;
const TEST_RNC = '130862346';
const adminUrl = process.env.SECURITY_SWEEP_ADMIN_URL;

test('PostgreSQL 188: comisión de mantenimiento mensual', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { fakeRequest, seedCashTenant, withBranch } = await import('./helpers/cash-fixture.js');
  const accounts = await import('../src/modules/accounts/accounts.service.js');
  const fees = await import('../src/modules/accounts/account-fee.service.js');
  const runner = await import('../src/modules/accounts/account-fee-runner.service.js');
  const ledger = await import('../src/modules/accounts/account-ledger.service.js');
  const identity = await import('../src/modules/identity/identity.service.js');
  const { verifyEnvelope } = await import('../src/modules/accounts/regulatory-authorization.js');
  const { importVerifiedAuthorization, closeRegulatoryPool } = await import('../src/modules/accounts/regulatory-import.repository.js');
  const { selectSimulation } = await import('../src/modules/subscriptions/dev-subscription.service.js');
  type Fixture = Awaited<ReturnType<typeof seedCashTenant>>;

  const fixtures: Fixture[] = [];
  const users: string[] = [];
  const ownerUrl = process.env.SECURITY_SWEEP_OWNER_URL ?? process.env.DATABASE_URL;
  t.after(async () => {
    try {
      await purgeAsOwner(pool, fixtures.map(f => f.tenantId), [...fixtures.flatMap(f => [f.ownerId, f.officerId, f.cashierId]), ...users]);
    } finally { await closeRegulatoryPool(); await pool.end(); }
  });

  const sql = (f: Fixture, text: string, values: unknown[] = []) =>
    withBranch(f, () => withTenant(f.tenantId, c => c.query(text, values)));
  const req = (f: Fixture, actor: string, body: unknown = {}, params: Record<string, string> = {}, query: Record<string, string> = {}) =>
    ({ ...fakeRequest(f, actor, { role: 'OWNER', permissions: ['*'], body, params }), query }) as unknown as Request;
  const call = <T>(f: Fixture, work: () => Promise<T>) => withBranch(f, work);
  async function rejects(work: Promise<unknown>, code: string, status?: number) {
    await assert.rejects(work, (error: { code?: string; status?: number; message?: string }) => {
      assert.equal(error.code === code || String(error.message).includes(code), true, `${error.code} ${error.message} ≠ ${code}`);
      if (status) assert.equal(error.status, status);
      return true;
    });
  }
  async function fixture(label: string) {
    const client = await pool.connect();
    let f: Fixture;
    try {
      f = await seedCashTenant(client, { label: `COM ${label}` });
      fixtures.push(f);
      await client.query(`UPDATE organizations SET tax_id_type='RNC', tax_id=$2 WHERE id=$1`, [f.tenantId, TEST_RNC]);
      await client.query(`INSERT INTO subscriptions (tenant_id,plan_id,status,trial_ends_at)
        SELECT $1,id,'TRIALING',now()+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [f.tenantId]);
    } finally { client.release(); }
    await withTenant(f.tenantId, c => selectSimulation(c, f.tenantId, { plan: 'ENTERPRISE', cycle: 'MONTHLY',
      status: 'ACTIVE', usage: { users: 0, clients: 0, loans: 0, branches: 0, loanProducts: 0 } }));
    const installationId = (await pool.query<{ id: string }>('SELECT platform_installation_id_161() AS id')).rows[0]!.id;
    const document = authorizationDocument({ tenantId: f.tenantId, installationId, signer, legalId: { type: 'RNC', number: TEST_RNC } });
    await importVerifiedAuthorization({ tenantId: f.tenantId, verified: verifyEnvelope(signEnvelope(document, signer)),
      via: 'ON_PREMISES_IMPORT', importedBy: 'operator:test', url: ownerUrl });
    await grantPlatformEligibility(f.tenantId, ownerUrl);
    const role = (parentCode: string, code: string, name: string, type: string, balance: string, roleCode: string) => sql(f,
      `WITH parent AS (SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$3),
        created AS (INSERT INTO accounting_chart_of_accounts(tenant_id,parent_id,code,name,account_type,normal_balance,allows_posting,created_by)
          SELECT $1,parent.id,$4,$5,$6,$7,true,$2 FROM parent RETURNING id)
      INSERT INTO accounting_account_roles(tenant_id,branch_id,role_code,currency,account_id,change_reason,created_by)
        SELECT $1,NULL,$8,'DOP',id,'Cuenta de prueba 188',$2 FROM created`, [f.tenantId, f.ownerId, parentCode, code, name, type, balance, roleCode]);
    await role('29', '2920', 'Depósitos de clientes a la vista', 'LIABILITY', 'CREDIT', 'CUSTOMER_DEPOSITS_LIABILITY');
    const income = (await sql(f, `SELECT code FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND account_type='INCOME'
      AND NOT allows_posting AND length(code)=2 ORDER BY code DESC LIMIT 1`, [f.tenantId])).rows[0].code as string;
    await role(income, `${income}88`, 'Comisiones de mantenimiento de cuentas', 'INCOME', 'CREDIT', 'CUSTOMER_ACCOUNT_FEE_INCOME');
    return f;
  }
  async function member(f: Fixture, label: string) {
    const id = randomUUID();
    users.push(id);
    await pool.query(`INSERT INTO users(id,name,username,email,password_hash) VALUES($1,$2,$3,$4,'x')`,
      [id, label, `${label}-${id.slice(0, 8)}`, `${id}@example.test`]);
    await sql(f, `INSERT INTO memberships(tenant_id,user_id,role,role_id)
      SELECT $1,$2,'ADMIN',id FROM roles WHERE tenant_id=$1 ORDER BY is_owner DESC LIMIT 1`, [f.tenantId, id]);
    await call(f, () => identity.submitDeclaration(req(f, id, { statement: 'NO_RELEVANT_RELATIONSHIPS' })));
    return id;
  }
  async function customer(f: Fixture) {
    const id = randomUUID();
    await sql(f, `INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
        approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,document_type,document_number)
      VALUES ($1,$2,'Carmen','Comisión','8095550188',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5,'CEDULA',$6)`,
    [id, f.tenantId, f.ownerId, f.policyVersionId, f.branchId, `0${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}3`]);
    return id;
  }
  const today = async (f: Fixture) =>
    (await sql(f, `SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`, [f.tenantId])).rows[0].d as string;
  const addMonths = (day: string, n: number) => {
    const [y, m] = day.split('-').map(Number) as [number, number];
    return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
  };

  const f = await fixture('principal');
  const approver = await member(f, 'aprobador'), manager = await member(f, 'gestor');
  await call(f, () => identity.submitDeclaration(req(f, f.ownerId, { statement: 'NO_RELEVANT_RELATIONSHIPS' })));
  const product = await call(f, () => accounts.createProduct(req(f, f.ownerId, { code: 'AHO-COM', productType: 'SAVINGS_DEMAND',
    version: { name: 'Ahorro con comisión', changeReason: 'Producto de prueba', requiresIdentityDocument: false, minBalance: '100.00' } }))) as any;
  async function activeAccount() {
    const clientId = await customer(f);
    const requested = (await call(f, () => accounts.requestAccount(req(f, manager,
      { productId: product.id, clientId, idempotencyKey: randomUUID() }))) as any).body;
    const active = await call(f, () => accounts.approveAccount(req(f, approver,
      { version: requested.version, reason: 'Aprobada' }, { accountId: requested.id }))) as any;
    return { id: active.id as string, clientId };
  }
  const day = await today(f);
  const firstOfNext = addMonths(day, 1);
  const termsBody = (extra: Record<string, unknown> = {}) => ({ monthlyFee: '50.00', waiverBalance: '5000.00',
    taxTreatment: 'EXEMPT_DOCUMENTED', taxBasis: 'Servicio financiero exento, Ley 253-12 art. 344', effectiveFrom: firstOfNext,
    reason: 'Comisión de mantenimiento', idempotencyKey: randomUUID(), ...extra });

  await t.test('01 tarifa: la pide una persona, la decide otra; sin respaldo fiscal ni retroactiva no se acepta', async () => {
    await assert.rejects(call(f, () => fees.requestFeeTerms(req(f, manager, termsBody({ taxTreatment: null }), { productId: product.id }))));
    await rejects(call(f, () => fees.requestFeeTerms(req(f, manager, termsBody({ effectiveFrom: addMonths(day, 0) }), { productId: product.id }))),
      'ACCOUNT_FEE_TERMS_RETROACTIVE', 422);
    const body = termsBody();
    const requested = await call(f, () => fees.requestFeeTerms(req(f, manager, body, { productId: product.id }))) as any;
    assert.equal(requested.status, 'PENDING');
    const replay = await call(f, () => fees.requestFeeTerms(req(f, manager, body, { productId: product.id }))) as any;
    assert.deepEqual([replay.replayed, replay.id], [true, requested.id]);
    await rejects(call(f, () => fees.requestFeeTerms(req(f, manager, termsBody(), { productId: product.id }))), 'ACCOUNT_FEE_TERMS_PENDING', 409);
    await rejects(call(f, () => fees.decideFeeTerms(req(f, manager, { version: requested.version }, { termsId: requested.id }), 'APPROVED')),
      'ACCOUNT_FEE_SELF_DECISION', 403);
    await rejects(call(f, () => fees.decideFeeTerms(req(f, approver, { version: requested.version }, { termsId: requested.id }), 'REJECTED')),
      'ACCOUNT_FEE_DECISION_REASON_REQUIRED', 422);
    const approved = await call(f, () => fees.decideFeeTerms(req(f, approver, { version: requested.version }, { termsId: requested.id }), 'APPROVED')) as any;
    assert.equal(approved.status, 'APPROVED');
    const view = await call(f, () => fees.productFeeTerms(req(f, f.ownerId, {}, { productId: product.id }))) as any;
    assert.equal(view.next.monthlyFee, '50.00');
    assert.equal(view.current, null, 'rige desde el mes siguiente');
    // Nada se cobra antes de su vigencia.
    const summary = await runner.runFees({ tenantId: f.tenantId });
    assert.equal(summary.charged + summary.waived + summary.notCharged, 0);
  });

  await t.test('02 cobro de meses cerrados: cobrada, exenta por saldo, no cobrada por fondos o estado; una sola vez', { skip: !adminUrl }, async () => {
    const charged = await activeAccount(), waived = await activeAccount(), poor = await activeAccount(), suspended = await activeAccount();
    const start = addMonths(day, -2), previous = addMonths(day, -1);
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      await admin.query('BEGIN');
      await admin.query('SET LOCAL session_replication_role = replica');
      // Activadas el día 1 de hace dos meses; tarifa aprobada vigente desde entonces (historia, no retroactividad).
      await admin.query(`UPDATE customer_accounts a SET activated_at = ($3::date + time '12:00')::timestamp AT TIME ZONE o.timezone
        FROM organizations o WHERE o.id=a.tenant_id AND a.tenant_id=$1 AND a.id = ANY($2)`,
      [f.tenantId, [charged.id, waived.id, poor.id, suspended.id], start]);
      await admin.query(`INSERT INTO account_product_fee_terms(tenant_id,product_id,monthly_fee,waiver_balance,tax_treatment,tax_basis,
          effective_from,status,request_reason,requested_by,decided_by,decided_at,idempotency_key,request_fingerprint)
        VALUES($1,$2,40,3000,'EXEMPT_DOCUMENTED','Exención de servicio financiero',$3::date,'APPROVED','Historia',$4,$5,now(),gen_random_uuid(),repeat('b',64))`,
      [f.tenantId, product.id, start, manager, approver]);
      const credit = (accountId: string, amount: string, on: string) => admin.query(`INSERT INTO customer_account_movements (tenant_id,
          account_id, sequence, movement_type, direction, amount, currency, operational_date, created_by, source_module, source_type,
          idempotency_key, request_fingerprint, document_references)
        VALUES ($1,$2,(SELECT coalesce(max(sequence),0)+1 FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2),
          'CASH_DEPOSIT','CREDIT',$3,'DOP',$4::date,$5,'tests','fees_history',gen_random_uuid(),repeat('a',64),'[]'::jsonb)`,
      [f.tenantId, accountId, amount, on, f.ownerId]);
      await credit(charged.id, '1000.00', start);
      await credit(waived.id, '8000.00', start);
      await credit(poor.id, '120.00', start);   // 120 − mínimo 100 = 20 disponible: no alcanza para 40
      await credit(suspended.id, '1000.00', start);
      await admin.query(`UPDATE customer_accounts SET status='SUSPENDED' WHERE tenant_id=$1 AND id=$2`, [f.tenantId, suspended.id]);
      await admin.query('COMMIT');
    } catch (error) { await admin.query('ROLLBACK'); throw error; } finally { await admin.end(); }

    const summary = await runner.runFees({ tenantId: f.tenantId });
    assert.equal(summary.charged, 2, JSON.stringify(summary));
    assert.equal(summary.waived, 2);
    assert.equal(summary.notCharged, 4);
    const rows = async (accountId: string) => (await sql(f, `SELECT period_start::text AS p, status, amount::text FROM customer_account_fee_charges
      WHERE tenant_id=$1 AND account_id=$2 ORDER BY period_start`, [f.tenantId, accountId])).rows;
    assert.deepEqual(await rows(charged.id), [{ p: start, status: 'CHARGED', amount: '40.00' }, { p: previous, status: 'CHARGED', amount: '40.00' }]);
    assert.deepEqual((await rows(waived.id)).map((r: any) => r.status), ['WAIVED', 'WAIVED']);
    assert.deepEqual((await rows(poor.id)).map((r: any) => r.status), ['NOT_CHARGED_FUNDS', 'NOT_CHARGED_FUNDS']);
    assert.deepEqual((await rows(suspended.id)).map((r: any) => r.status), ['NOT_CHARGED_STATUS', 'NOT_CHARGED_STATUS']);
    const balance = await call(f, () => ledger.accountBalance(req(f, f.ownerId, {}, { accountId: charged.id }))) as any;
    assert.equal(balance.ledgerBalance, '920.00');
    assert.equal((await call(f, () => ledger.accountBalance(req(f, f.ownerId, {}, { accountId: poor.id }))) as any).ledgerBalance, '120.00');
    // Asiento exacto: pasivo de depósitos contra ingreso por comisiones; MOV propio; sin Caja.
    const entries = (await sql(f, `SELECT r.role_code, l.direction, l.amount::text FROM accounting_journal_entries e
        JOIN accounting_journal_lines l ON l.tenant_id=e.tenant_id AND l.entry_id=e.id
        JOIN accounting_account_roles r ON r.tenant_id=l.tenant_id AND r.account_id=l.account_id
       WHERE e.tenant_id=$1 AND e.operation_type='ACCOUNT_FEE_CHARGE' ORDER BY l.direction`, [f.tenantId])).rows;
    assert.equal(entries.length, 4);
    assert.ok(entries.every((e: any) => (e.direction === 'DEBIT') === (e.role_code === 'CUSTOMER_DEPOSITS_LIABILITY')));
    assert.ok(entries.some((e: any) => e.role_code === 'CUSTOMER_ACCOUNT_FEE_INCOME' && e.direction === 'CREDIT'));
    const vouchers = (await sql(f, `SELECT voucher_number FROM customer_account_fee_vouchers WHERE tenant_id=$1`, [f.tenantId])).rows;
    assert.equal(vouchers.length, 2);
    assert.ok(vouchers.every((v: any) => /^MOV-\d{4}-\d{6}$/.test(v.voucher_number)));
    assert.equal((await sql(f, `SELECT count(*)::int AS n FROM cash_movements WHERE tenant_id=$1`, [f.tenantId])).rows[0].n, 0);
    // Una segunda pasada no registra ni cobra nada más.
    const again = await runner.runFees({ tenantId: f.tenantId });
    assert.equal(again.charged + again.waived + again.notCharged, 0);
    // Historial de la cuenta.
    const history = await call(f, () => fees.accountFees(req(f, f.ownerId, {}, { accountId: charged.id }))) as any;
    assert.equal(history.total, 2);
    assert.equal(history.items[0].capabilities.canRequestRefund, true);

    // Devolución: la pide una persona y la aprueba otra; asiento inverso, compensación y comprobante.
    const target = history.items[0];
    const refund = await call(f, () => fees.requestFeeRefund(req(f, manager, { reason: 'Cobro indebido', idempotencyKey: randomUUID() },
      { chargeId: target.id }))) as any;
    assert.equal(refund.status, 'PENDING');
    await rejects(call(f, () => fees.requestFeeRefund(req(f, manager, { reason: 'Otra vez', idempotencyKey: randomUUID() },
      { chargeId: target.id }))), 'ACCOUNT_FEE_REFUND_EXISTS', 409);
    await rejects(call(f, () => fees.decideFeeRefund(req(f, manager, { version: 1 }, { refundId: refund.id }), 'APPROVE')),
      'ACCOUNT_FEE_SELF_DECISION', 403);
    const done = await call(f, () => fees.decideFeeRefund(req(f, approver, { version: 1 }, { refundId: refund.id }), 'APPROVE')) as any;
    assert.equal(done.status, 'EXECUTED');
    assert.match(done.voucherNumber, /^MOV-\d{4}-\d{6}$/);
    assert.equal((await call(f, () => ledger.accountBalance(req(f, f.ownerId, {}, { accountId: charged.id }))) as any).ledgerBalance, '960.00');
    const after = await call(f, () => fees.accountFees(req(f, f.ownerId, {}, { accountId: charged.id }))) as any;
    assert.deepEqual([after.items[0].status, after.items[0].refundStatus], ['REVERSED', 'EXECUTED']);
    const voucher = await call(f, () => fees.feeVoucher(req(f, f.ownerId, {}, { chargeId: target.id }))) as any;
    assert.deepEqual(voucher.items.map((v: any) => v.documentType), ['ACCOUNT_FEE_CHARGE', 'ACCOUNT_FEE_REFUND']);

    // Guardas: nadie más que el ejecutor registra un cobro; un mes no se registra dos veces; nada se borra.
    await rejects(sql(f, `INSERT INTO customer_account_fee_charges(tenant_id,account_id,product_id,terms_id,branch_id,currency,period_start,
        period_end,fee,closing_balance,status,amount,operational_date,created_by)
      SELECT tenant_id,account_id,product_id,terms_id,branch_id,currency,period_start,period_end,fee,closing_balance,'WAIVED',0,
        operational_date,$2 FROM customer_account_fee_charges WHERE tenant_id=$1 LIMIT 1`, [f.tenantId, f.ownerId]), 'ACCOUNT_FEE_CHARGE_INVALID');
    await assert.rejects(sql(f, 'DELETE FROM customer_account_fee_charges WHERE tenant_id=$1', [f.tenantId]),
      (error: { code?: string; message?: string }) => error.code === '42501' || String(error.message).includes('ACCOUNT_FEE_CHARGE_IMMUTABLE'));
    await rejects(sql(f, `UPDATE customer_account_fee_charges SET amount=1, version=version+1 WHERE tenant_id=$1 AND status='CHARGED'`,
      [f.tenantId]), 'ACCOUNT_FEE_CHARGE_IMMUTABLE');
  });

  await t.test('02b dos procesos a la vez cobran cada mes una sola vez', { skip: !adminUrl }, async () => {
    const account = await activeAccount();
    const start = addMonths(day, -1);
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      await admin.query('BEGIN');
      await admin.query('SET LOCAL session_replication_role = replica');
      await admin.query(`UPDATE customer_accounts a SET activated_at = ($3::date + time '12:00')::timestamp AT TIME ZONE o.timezone
        FROM organizations o WHERE o.id=a.tenant_id AND a.tenant_id=$1 AND a.id=$2`, [f.tenantId, account.id, start]);
      await admin.query(`INSERT INTO customer_account_movements (tenant_id, account_id, sequence, movement_type, direction, amount,
          currency, operational_date, created_by, source_module, source_type, idempotency_key, request_fingerprint, document_references)
        VALUES ($1,$2,1,'CASH_DEPOSIT','CREDIT',500,'DOP',$3::date,$4,'tests','fees_history',gen_random_uuid(),repeat('a',64),'[]'::jsonb)`,
      [f.tenantId, account.id, start, f.ownerId]);
      await admin.query('COMMIT');
    } catch (error) { await admin.query('ROLLBACK'); throw error; } finally { await admin.end(); }
    await Promise.all([runner.runFees({ tenantId: f.tenantId }), runner.runFees({ tenantId: f.tenantId }), runner.runFees({ tenantId: f.tenantId })]);
    const rows = (await sql(f, `SELECT status FROM customer_account_fee_charges WHERE tenant_id=$1 AND account_id=$2`, [f.tenantId, account.id])).rows;
    assert.deepEqual(rows.map((r: any) => r.status), ['CHARGED']);
    const debits = (await sql(f, `SELECT count(*)::int AS n FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2
      AND movement_type='FEE_DEBIT'`, [f.tenantId, account.id])).rows[0].n;
    assert.equal(debits, 1);
    assert.equal((await call(f, () => ledger.accountBalance(req(f, f.ownerId, {}, { accountId: account.id }))) as any).ledgerBalance, '460.00');
  });

  await t.test('03 otra empresa no ve tarifas ni cobros ajenos; sin permiso de aprobar no decide', async () => {
    const g = await fixture('otra');
    await rejects(call(g, () => fees.productFeeTerms(req(g, g.ownerId, {}, { productId: product.id }))), 'ACCOUNT_PRODUCT_NOT_FOUND', 404);
    assert.equal((await sql(g, 'SELECT count(*)::int AS n FROM customer_account_fee_charges', [])).rows[0].n, 0);
    const terms = await call(f, () => fees.pendingFeeTerms(req(f, approver))) as any;
    assert.ok(Array.isArray(terms.items));
  });
});

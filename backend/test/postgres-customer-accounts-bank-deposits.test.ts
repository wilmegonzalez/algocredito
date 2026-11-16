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
 * Depósitos por transferencia bancaria y cheque (189) sobre PostgreSQL desechable con el rol runtime: registro sin
 * efecto financiero, duplicados, confirmación de otra persona con su asiento banco → pasivo, movimiento y MOV,
 * devolución y nueva presentación de un cheque, reverso posterior con reserva o incidencia sin fondos, fecha bancaria
 * conciliada, concurrencia, conciliación bancaria y guardas de la base.
 *
 * El vencimiento necesita un `expires_at` pasado, que la guarda no deja escribir: lo pone el superusuario del clúster
 * desechable con `session_replication_role = replica`. Sin `SECURITY_SWEEP_ADMIN_URL` esa parte se omite.
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const trustDir = mkdtempSync(join(tmpdir(), 'accounts189-trust-'));
const trustFile = join(trustDir, 'trust.json');
const signer = testSigner('regauth-bank');
writeFileSync(trustFile, JSON.stringify(trustFor([{ signer }])));
process.env.REGULATORY_TRUST_FILE = trustFile;
const TEST_RNC = '130862346';
const adminUrl = process.env.SECURITY_SWEEP_ADMIN_URL;

test('PostgreSQL 189: depósitos por transferencia bancaria y cheque', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { fakeRequest, seedCashTenant, withBranch } = await import('./helpers/cash-fixture.js');
  const accounts = await import('../src/modules/accounts/accounts.service.js');
  const bank = await import('../src/modules/accounts/account-bank-deposit.service.js');
  const ledger = await import('../src/modules/accounts/account-ledger.service.js');
  const report = await import('../src/modules/accounts/account-movements-report.service.js');
  const operations = await import('../src/modules/accounting/operational-accounting.service.js');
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
  const req = (f: Fixture, actor: string, body: unknown = {}, params: Record<string, string> = {}, query: Record<string, string> = {},
    permissions: string[] = ['*']) =>
    ({ ...fakeRequest(f, actor, { role: 'OWNER', permissions, body, params }), query }) as unknown as Request;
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
      f = await seedCashTenant(client, { label: `BAN ${label}` });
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
    await sql(f, `WITH parent AS (SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='29'),
        created AS (INSERT INTO accounting_chart_of_accounts(tenant_id,parent_id,code,name,account_type,normal_balance,allows_posting,created_by)
          SELECT $1,parent.id,'2920','Depósitos de clientes a la vista','LIABILITY','CREDIT',true,$2 FROM parent RETURNING id)
      INSERT INTO accounting_account_roles(tenant_id,branch_id,role_code,currency,account_id,change_reason,created_by)
        SELECT $1,NULL,'CUSTOMER_DEPOSITS_LIABILITY','DOP',id,'Cuenta de prueba 189',$2 FROM created`, [f.tenantId, f.ownerId]);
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
  async function customer(f: Fixture, name = 'Banca') {
    const id = randomUUID();
    await sql(f, `INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
        approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,document_type,document_number)
      VALUES ($1,$2,'Lucía',$7,'8095550189',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5,'CEDULA',$6)`,
    [id, f.tenantId, f.ownerId, f.policyVersionId, f.branchId, `0${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}9`, name]);
    return id;
  }
  async function glLeaf(f: Fixture, code: string, name: string) {
    const parent = (await sql(f, `SELECT parent_id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='1120'`, [f.tenantId])).rows[0];
    return (await sql(f, `INSERT INTO accounting_chart_of_accounts(tenant_id,parent_id,code,name,account_type,normal_balance,allows_posting,created_by)
      VALUES($1,$2,$3,$4,'ASSET','DEBIT',true,$5) RETURNING id`, [f.tenantId, parent.parent_id, code, name, f.ownerId])).rows[0].id as string;
  }
  const snapshot = async (f: Fixture, accountId: string) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.tenant_id',$1,true)`, [f.tenantId]);
      const value = await ledger.balanceSnapshot(client, f.tenantId, accountId);
      await client.query('COMMIT');
      return value;
    } finally { client.release(); }
  };
  const counts = async (f: Fixture) => (await sql(f, `SELECT
      (SELECT count(*) FROM customer_account_movements WHERE tenant_id=$1)::int AS movements,
      (SELECT count(*) FROM accounting_journal_entries WHERE tenant_id=$1)::int AS entries,
      (SELECT count(*) FROM accounting_events WHERE tenant_id=$1)::int AS events,
      (SELECT count(*) FROM customer_account_holds WHERE tenant_id=$1)::int AS holds`, [f.tenantId])).rows[0];

  const f = await fixture('principal');
  const approver = await member(f, 'aprobador'), clerk = await member(f, 'registro');
  await call(f, () => identity.submitDeclaration(req(f, f.ownerId, { statement: 'NO_RELEVANT_RELATIONSHIPS' })));
  const product = await call(f, () => accounts.createProduct(req(f, f.ownerId, { code: 'AHO-BAN', productType: 'SAVINGS_DEMAND',
    version: { name: 'Ahorro bancario', changeReason: 'Producto de prueba', requiresIdentityDocument: false } }))) as any;
  async function activeAccount(name?: string) {
    const clientId = await customer(f, name);
    const requested = (await call(f, () => accounts.requestAccount(req(f, clerk,
      { productId: product.id, clientId, idempotencyKey: randomUUID() }))) as any).body;
    const active = await call(f, () => accounts.approveAccount(req(f, approver,
      { version: requested.version, reason: 'Aprobada' }, { accountId: requested.id }))) as any;
    return { id: active.id as string, clientId, number: active.accountNumber as string };
  }
  const gl1120 = (await sql(f, `SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='1120'`, [f.tenantId])).rows[0].id as string;
  const mainBank = await call(f, () => operations.createBankAccount(req(f, f.ownerId, { branchId: f.branchId, name: 'Banco Principal',
    currency: 'DOP', glAccountId: gl1120 }))) as any;
  const today = (await sql(f, `SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`, [f.tenantId])).rows[0].d as string;
  const transferBody = (extra: Record<string, unknown> = {}) => ({ channel: 'TRANSFER', bankAccountId: mainBank.id, amount: '2500.00',
    bankReference: 'ab-1234 56', valueDate: today, payerName: 'Lucía Banca', payerDocument: '00112345678', idempotencyKey: randomUUID(), ...extra });

  await t.test('190 extractos: importación sin dinero, deduplicación, conflicto, SoD y consumo único con confirmación', async () => {
    const statements=await import('../src/modules/accounts/bank-statement.service.js');
    const statementGl=await glLeaf(f,'1139','Banco de extractos190');
    const mainBank=await call(f,()=>operations.createBankAccount(req(f,f.ownerId,{branchId:f.branchId,name:'Banco de extractos190',currency:'DOP',glAccountId:statementGl}))) as any;
    const account=await activeAccount();
    const body=transferBody({bankAccountId:mainBank.id,bankReference:'STAT190',amount:'100.00'});
    const deposit=await call(f,()=>bank.registerBankDeposit(req(f,clerk,body,{accountId:account.id}))) as any;
    const csv=`transaction_id,date,currency,amount,reference\nTX190,${today},DOP,100.00,STAT190`;
    const before=await counts(f);
    const imports=await Promise.all([1,2].map(()=>call(f,()=>statements.importStatement(req(f,approver,{bankAccountId:mainBank.id,csv})))));
    assert.equal(imports[0].id,imports[1].id);
    assert.deepEqual(await counts(f),before,'importar no mueve dinero');
    await rejects(call(f,()=>statements.importStatement(req(f,approver,{bankAccountId:mainBank.id,csv:csv.replace('100.00','101.00')}))),'STATEMENT_TRANSACTION_CHANGED',409);
    await rejects(call(f,()=>statements.importStatement(req(f,approver,{bankAccountId:mainBank.id,csv},{},{},['accounts.deposits.approve']))),'STATEMENT_PERMISSION',403);
    const review=await call(f,()=>statements.statementReview(req(f,approver,{}, {statementId:imports[0].id})));
    assert.equal(review.credits[0].classification,'EXACT');
    const creditId=review.credits[0].id;
    const previousAccount=await activeAccount();
    const previousDeposit=await call(f,()=>bank.registerBankDeposit(req(f,clerk,transferBody({bankAccountId:mainBank.id,bankReference:'STAT190-OLD',amount:'100.00'}),{accountId:previousAccount.id}))) as any;
    await call(f,()=>bank.confirmBankDeposit(req(f,approver,{version:1,bankConfirmation:'Ingreso anterior confirmado'},{bankDepositId:previousDeposit.body.id})));
    const oldLine=(await sql(f,`SELECT l.id FROM accounting_journal_lines l JOIN accounting_journal_entries e ON e.tenant_id=l.tenant_id AND e.id=l.entry_id WHERE l.tenant_id=$1 AND e.source_id=$2 AND l.debit=100`,[f.tenantId,previousDeposit.body.id])).rows[0].id;
    const bankRec=await call(f,()=>operations.createBankReconciliation(req(f,approver,{bankAccountId:mainBank.id,statementDate:today,statementBalance:'100.00'}))) as any;
    await call(f,()=>operations.matchBankMovement(req(f,approver,{journalLineId:oldLine,bankDate:today,bankReference:'STAT190'},{reconciliationId:bankRec.id})));
    assert.equal((await call(f,()=>statements.statementReview(req(f,approver,{}, {statementId:imports[0].id})))).credits[0].classification,'DUPLICATE');
    await rejects(call(f,()=>bank.confirmBankDeposit(req(f,approver,{version:1,bankConfirmation:'Ya conciliado, no acreditar',statementCreditId:creditId},{bankDepositId:deposit.body.id}))),'STATEMENT_ALREADY_RECONCILED',409);
    assert.equal((await snapshot(f,account.id)).ledgerBalance,'0.00');
    await call(f,()=>operations.unmatchBankMovement(req(f,approver,{}, {reconciliationId:bankRec.id,journalLineId:oldLine})));

    const foreign=await fixture('extracto-ajeno');
    await rejects(call(foreign,()=>statements.statementReview(req(foreign,foreign.ownerId,{}, {statementId:imports[0].id}))),'STATEMENT_NOT_FOUND',404);
    assert.equal((await sql(foreign,'SELECT count(*)::int n FROM bank_statement_imports WHERE tenant_id=$1',[f.tenantId])).rows[0].n,0,'RLS no revela extractos de otra empresa');
    const canUpdateEvidence=(await sql(f,"SELECT has_table_privilege(current_user,'bank_statement_credits','UPDATE') AS allowed")).rows[0].allowed;
    // Runtime ACL rejects before SQL; the owner harness reaches the immutable trigger.
    await assert.rejects(sql(f,'UPDATE bank_statement_credits SET amount=amount+1 WHERE tenant_id=$1',[f.tenantId]),
      canUpdateEvidence ? {code:'23514',message:'STATEMENT_EVIDENCE_IMMUTABLE'} : {code:'42501'});
    const branchDenied=await call(f,()=>withTenant(f.tenantId,async c=>{
      await c.query("SELECT set_config('app.branch_scope_enabled','true',true),set_config('app.branch_all','false',true),set_config('app.branch_ids',$1,true)",[randomUUID()]);
      return c.query('SELECT count(*)::int n FROM bank_statement_imports WHERE tenant_id=$1',[f.tenantId]);
    }));
    assert.equal(branchDenied.rows[0].n,0,'RLS restringe también la sucursal del extracto');

    await rejects(call(f,()=>statements.importStatement(req(f,approver,{bankAccountId:mainBank.id,csv:csv.replace('DOP','USD')}))),'STATEMENT_CURRENCY',400);
    const noMatch=await call(f,()=>statements.importStatement(req(f,approver,{bankAccountId:mainBank.id,csv:csv.replace('TX190','TX190NO').replace('STAT190','UNKNOWN')})));
    assert.equal((await call(f,()=>statements.statementReview(req(f,approver,{}, {statementId:noMatch.id})))).credits[0].classification,'UNMATCHED');
    const ambiguous=await call(f,()=>statements.importStatement(req(f,approver,{bankAccountId:mainBank.id,csv:csv.replace('TX190','TX190AMB').replace('100.00','99.00')})));
    assert.equal((await call(f,()=>statements.statementReview(req(f,approver,{}, {statementId:ambiguous.id})))).credits[0].classification,'AMBIGUOUS');
    const ambiguousCreditId=(await call(f,()=>statements.statementReview(req(f,approver,{}, {statementId:ambiguous.id})))).credits[0].id;
    await rejects(call(f,()=>bank.confirmBankDeposit(req(f,approver,{version:1,bankConfirmation:'Verificación válida',statementCreditId:ambiguousCreditId},{bankDepositId:deposit.body.id}))),'STATEMENT_MISMATCH',409);

    await rejects(call(f,()=>bank.confirmBankDeposit(req(f,clerk,{version:1,bankConfirmation:'Banco confirmado',statementCreditId:creditId},{bankDepositId:deposit.body.id}))),'ACCOUNT_BANK_DEPOSIT_SELF_CONFIRMATION',403);
    if(adminUrl){
      const admin=new pg.Client({connectionString:adminUrl});await admin.connect();
      try{
        await admin.query(`CREATE FUNCTION statement_audit_test_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='BANK_STATEMENT_MATCHED' THEN RAISE EXCEPTION 'SYNTHETIC_STATEMENT_AUDIT_FAILURE'; END IF; RETURN NEW; END $$; CREATE TRIGGER statement_audit_test_failure BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION statement_audit_test_failure()`);
        await assert.rejects(call(f,()=>bank.confirmBankDeposit(req(f,approver,{version:1,bankConfirmation:'Verificación válida',statementCreditId:creditId},{bankDepositId:deposit.body.id}))),/SYNTHETIC_STATEMENT_AUDIT_FAILURE/);
        assert.equal((await sql(f,'SELECT status FROM customer_account_bank_deposits WHERE tenant_id=$1 AND id=$2',[f.tenantId,deposit.body.id])).rows[0].status,'RECEIVED');
        assert.equal((await snapshot(f,account.id)).ledgerBalance,'0.00');
      }finally{await admin.query('DROP TRIGGER IF EXISTS statement_audit_test_failure ON audit_logs;DROP FUNCTION IF EXISTS statement_audit_test_failure()');await admin.end();}
    }
    const result=await Promise.all([1,2].map(()=>call(f,()=>bank.confirmBankDeposit(req(f,approver,{version:1,bankConfirmation:'Banco confirmado',statementCreditId:creditId},{bankDepositId:deposit.body.id})))));
    assert.equal((result[0] as any).body.status,'CREDITED');
    assert.equal((await sql(f,'SELECT count(*)::int n FROM bank_statement_deposit_matches WHERE tenant_id=$1',[f.tenantId])).rows[0].n,1);
    assert.equal((await snapshot(f,account.id)).ledgerBalance,'100.00');
    assert.equal((await call(f,()=>statements.statementReview(req(f,approver,{}, {statementId:imports[0].id})))).credits[0].classification,'DUPLICATE');
    const checkDeposit=await call(f,()=>bank.registerBankDeposit(req(f,clerk,{channel:'CHECK',bankAccountId:mainBank.id,amount:'75.00',bankReference:'CHECK190',valueDate:today,payerName:'Lucía Banca',payerBank:'Banco emisor',checkAccount:'000555',checkNumber:'CHK190',idempotencyKey:randomUUID()},{accountId:account.id}))) as any;
    const checkImport=await call(f,()=>statements.importStatement(req(f,approver,{bankAccountId:mainBank.id,csv:`transaction_id,date,currency,amount,reference\nCHECKTX190,${today},DOP,75.00,CHECK190`})));
    const checkView=await call(f,()=>statements.statementReview(req(f,approver,{}, {statementId:checkImport.id})));
    assert.equal(checkView.credits[0].classification,'EXACT');
    await call(f,()=>bank.confirmBankDeposit(req(f,approver,{version:1,bankConfirmation:'Cheque compensado definitivamente en el banco',statementCreditId:checkView.credits[0].id},{bankDepositId:checkDeposit.body.id})));
    assert.equal((await snapshot(f,account.id)).ledgerBalance,'175.00');

  });

  await t.test('transferencia: registrar no acredita; duplicados; quien registra no confirma; otra persona acredita', async () => {
    const account = await activeAccount();
    const before = await counts(f);
    const body = transferBody();
    const created = await call(f, () => bank.registerBankDeposit(req(f, clerk, body, { accountId: account.id }))) as any;
    assert.equal(created.status, 201);
    assert.equal(created.body.status, 'RECEIVED');
    assert.equal(created.body.capabilities.selfConfirmationBlocked, true);
    assert.deepEqual(await counts(f), before, 'registrar no mueve dinero, asientos ni retenciones');
    const balance = await snapshot(f, account.id);
    assert.equal(balance.ledgerBalance, '0.00');
    assert.equal(balance.availableBalance, '0.00');
    const inTransit = await call(f, () => bank.accountBankDeposits(req(f, approver, {}, { accountId: account.id }))) as any;
    assert.deepEqual(inTransit.inTransit, { count: 1, amount: '2500.00' });
    // Reintento: misma clave y contenido devuelve lo mismo; otra cosa con la misma clave es conflicto.
    const replay = await call(f, () => bank.registerBankDeposit(req(f, clerk, body, { accountId: account.id }))) as any;
    assert.equal(replay.body.replayed, true);
    assert.equal(replay.body.id, created.body.id);
    await rejects(call(f, () => bank.registerBankDeposit(req(f, clerk, { ...body, amount: '1.00' }, { accountId: account.id }))),
      'IDEMPOTENCY_CONFLICT', 409);
    // La misma referencia normalizada (sin guiones ni espacios) en el mismo banco es un duplicado.
    await rejects(call(f, () => bank.registerBankDeposit(req(f, clerk, transferBody({ bankReference: 'AB123456' }), { accountId: account.id }))),
      'ACCOUNT_BANK_DEPOSIT_DUPLICATE', 409);
    await rejects(call(f, () => bank.confirmBankDeposit(req(f, clerk, { version: 1, bankConfirmation: 'Extracto BP línea 3' },
      { bankDepositId: created.body.id }))), 'ACCOUNT_BANK_DEPOSIT_SELF_CONFIRMATION', 403);
    const confirmed = await call(f, () => bank.confirmBankDeposit(req(f, approver, { version: 1, bankConfirmation: 'Extracto BP línea 3' },
      { bankDepositId: created.body.id }))) as any;
    assert.equal(confirmed.body.status, 'CREDITED');
    assert.match(confirmed.body.voucherNumber, /MOV/);
    const after = await snapshot(f, account.id);
    assert.equal(after.ledgerBalance, '2500.00');
    assert.equal(after.availableBalance, '2500.00');
    const retry = await call(f, () => bank.confirmBankDeposit(req(f, approver, { version: 1, bankConfirmation: 'Extracto BP línea 3' },
      { bankDepositId: created.body.id }))) as any;
    assert.equal(retry.body.replayed, true);
    const movement = (await sql(f, `SELECT movement_type, direction, amount::text FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2`,
      [f.tenantId, account.id])).rows;
    assert.deepEqual(movement, [{ movement_type: 'BANK_TRANSFER_IN', direction: 'CREDIT', amount: '2500.00' }]);
    const lines = (await sql(f, `SELECT a.code, l.direction, l.amount::text FROM customer_account_bank_deposits d
        JOIN accounting_journal_lines l ON l.tenant_id=d.tenant_id AND l.entry_id=d.journal_entry_id
        JOIN accounting_chart_of_accounts a ON a.tenant_id=l.tenant_id AND a.id=l.account_id
       WHERE d.tenant_id=$1 AND d.id=$2 ORDER BY l.direction DESC`, [f.tenantId, created.body.id])).rows;
    assert.deepEqual(lines, [{ code: '1120', direction: 'DEBIT', amount: '2500.00' }, { code: '2920', direction: 'CREDIT', amount: '2500.00' }]);
    // La línea del banco entra en la conciliación bancaria existente y se concilia con la referencia del depósito.
    const recon = await call(f, () => operations.createBankReconciliation(req(f, f.ownerId,
      { bankAccountId: mainBank.id, statementDate: today, statementBalance: '2500.00' }))) as any;
    const line = recon.movements.find((m: any) => m.sourceId === created.body.id);
    assert.ok(line, 'la línea del depósito aparece en la conciliación');
    await call(f, () => operations.matchBankMovement(req(f, f.ownerId, { journalLineId: line.journalLineId, bankDate: today,
      bankReference: 'AB-1234 56' }, { reconciliationId: recon.id })));
    // El reporte y el estado de cuenta lo nombran como transferencia bancaria recibida.
    const detail = await call(f, () => report.accountMovementsDetail(req(f, approver, {}, {}, { from: today, to: today, account: account.number }))) as any;
    assert.equal(detail.items[0].concept, 'Transferencia bancaria recibida');
    const audits = (await sql(f, `SELECT action FROM audit_logs WHERE tenant_id=$1 AND entity_id=$2 AND action LIKE 'ACCOUNT_BANK_DEPOSIT_%' ORDER BY created_at`,
      [f.tenantId, account.id])).rows.map(r => r.action);
    assert.deepEqual(audits, ['ACCOUNT_BANK_DEPOSIT_REGISTERED', 'ACCOUNT_BANK_DEPOSIT_CREDITED']);
  });

  await t.test('cheque: devuelto sin efecto, nueva presentación enlazada, acreditación como depósito de cheque', async () => {
    const account = await activeAccount();
    const check = (extra: Record<string, unknown> = {}) => ({ channel: 'CHECK', bankAccountId: mainBank.id, amount: '900.00', valueDate: today,
      payerName: 'Comercial Librador SRL', payerBank: 'Banco Popular', checkAccount: '7001-55', checkNumber: '000123',
      idempotencyKey: randomUUID(), ...extra });
    const first = await call(f, () => bank.registerBankDeposit(req(f, clerk, check(), { accountId: account.id }))) as any;
    const before = await counts(f);
    const returned = await call(f, () => bank.closeBankDeposit(req(f, approver, { version: 1, reason: 'Fondos insuficientes del librador' },
      { bankDepositId: first.body.id }), 'RETURNED')) as any;
    assert.equal(returned.status, 'RETURNED');
    assert.deepEqual(await counts(f), before, 'una devolución antes de acreditar no mueve nada');
    await rejects(call(f, () => bank.registerBankDeposit(req(f, clerk, check({ checkNumber: '000 123', payerBank: 'banco popular', checkAccount: '700155' }),
      { accountId: account.id }))), 'ACCOUNT_BANK_CHECK_REPRESENTATION_REQUIRED');
    const again = await call(f, () => bank.registerBankDeposit(req(f, clerk, check({ representedOf: first.body.id }),
      { accountId: account.id }))) as any;
    assert.equal(again.body.representedOf, first.body.id);
    await rejects(call(f, () => bank.registerBankDeposit(req(f, clerk, check({ representedOf: first.body.id }), { accountId: account.id }))),
      'ACCOUNT_BANK_DEPOSIT_DUPLICATE');
    const confirmed = await call(f, () => bank.confirmBankDeposit(req(f, approver, { version: 1, bankConfirmation: 'Cheque cobrado, aviso 55' },
      { bankDepositId: again.body.id }))) as any;
    assert.equal(confirmed.body.status, 'CREDITED');
    const movement = (await sql(f, `SELECT movement_type FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2`,
      [f.tenantId, account.id])).rows[0];
    assert.equal(movement.movement_type, 'CHECK_DEPOSIT');
    // Sin clients.view, la cuenta del cheque y el documento del ordenante salen enmascarados.
    const masked = await call(f, () => bank.bankDepositDetail(req(f, approver, {}, { bankDepositId: again.body.id }, {}, ['accounts.view']))) as any;
    assert.match(masked.checkAccount, /^•+1-55$/);
    assert.equal(masked.holderName, null);
  });

  await t.test('rechazo por quien registró libera la referencia; otro no puede rechazar sin permiso', async () => {
    const account = await activeAccount();
    const body = transferBody({ bankReference: 'REF-RECHAZO-1', amount: '50.00' });
    const created = await call(f, () => bank.registerBankDeposit(req(f, clerk, body, { accountId: account.id }))) as any;
    const other = await member(f, 'otro');
    await rejects(call(f, () => bank.closeBankDeposit(req(f, other, { version: 1, reason: 'Error' }, { bankDepositId: created.body.id }, {},
      ['accounts.deposits.create', 'accounts.view']), 'REJECTED')), 'ACCOUNT_BANK_DEPOSIT_CLOSE_FORBIDDEN', 403);
    const rejected = await call(f, () => bank.closeBankDeposit(req(f, clerk, { version: 1, reason: 'Importe mal escrito' },
      { bankDepositId: created.body.id }, {}, ['accounts.deposits.create', 'accounts.view']), 'REJECTED')) as any;
    assert.equal(rejected.status, 'REJECTED');
    const again = await call(f, () => bank.registerBankDeposit(req(f, clerk, { ...body, idempotencyKey: randomUUID() },
      { accountId: account.id }))) as any;
    assert.equal(again.status, 201);
  });

  await t.test('reverso posterior: con fondos reserva y lo aprueba otra persona; sin fondos nace incidencia sin dinero', async () => {
    const account = await activeAccount();
    const created = await call(f, () => bank.registerBankDeposit(req(f, clerk, transferBody({ bankReference: 'REV-1', amount: '700.00' }),
      { accountId: account.id }))) as any;
    await call(f, () => bank.confirmBankDeposit(req(f, approver, { version: 1, bankConfirmation: 'Extracto BP línea 9' },
      { bankDepositId: created.body.id })));
    const requested = await call(f, () => bank.requestBankDepositReversal(req(f, clerk, { reason: 'El banco retiró la transferencia',
      evidence: 'Aviso de débito BP 77', idempotencyKey: randomUUID() }, { bankDepositId: created.body.id }))) as any;
    assert.equal(requested.body.status, 'PENDING');
    const reserved = await snapshot(f, account.id);
    assert.equal(reserved.ledgerBalance, '700.00');
    assert.equal(reserved.availableBalance, '0.00', 'la reserva compromete el disponible');
    const pending = await call(f, () => bank.pendingBankDepositReversals(req(f, clerk))) as any;
    const mine = pending.items.find((item: any) => item.id === requested.body.id);
    assert.equal(mine.capabilities.selfDecisionBlocked, true);
    await rejects(call(f, () => bank.decideBankDepositReversal(req(f, clerk, { version: 1, reason: null },
      { bankReversalId: requested.body.id }), 'APPROVE')), 'ACCOUNT_BANK_DEPOSIT_REVERSAL_SELF_DECISION', 403);
    const executed = await call(f, () => bank.decideBankDepositReversal(req(f, approver, { version: 1, reason: 'Aviso verificado' },
      { bankReversalId: requested.body.id }), 'APPROVE')) as any;
    assert.equal(executed.status, 'EXECUTED');
    const after = await snapshot(f, account.id);
    assert.equal(after.ledgerBalance, '0.00');
    const deposit = await call(f, () => bank.bankDepositDetail(req(f, approver, {}, { bankDepositId: created.body.id }))) as any;
    assert.equal(deposit.status, 'REVERSED');
    const kinds = (await sql(f, `SELECT movement_type, direction, reversal_of IS NOT NULL AS reversal FROM customer_account_movements
      WHERE tenant_id=$1 AND account_id=$2 ORDER BY sequence`, [f.tenantId, account.id])).rows;
    assert.deepEqual(kinds, [{ movement_type: 'BANK_TRANSFER_IN', direction: 'CREDIT', reversal: false },
      { movement_type: 'BANK_TRANSFER_IN', direction: 'DEBIT', reversal: true }]);
    const vouchers = await call(f, () => bank.bankDepositVoucher(req(f, approver, {}, { bankDepositId: created.body.id }))) as any;
    assert.deepEqual(vouchers.items.map((v: any) => v.documentType), ['ACCOUNT_BANK_DEPOSIT', 'ACCOUNT_BANK_DEPOSIT_REVERSAL']);

    // Sin fondos: una retención administrativa deja el disponible por debajo; el reverso nace como incidencia.
    const second = await activeAccount();
    const deposit2 = await call(f, () => bank.registerBankDeposit(req(f, clerk, transferBody({ bankReference: 'REV-2', amount: '400.00' }),
      { accountId: second.id }))) as any;
    await call(f, () => bank.confirmBankDeposit(req(f, approver, { version: 1, bankConfirmation: 'Extracto BP línea 10' },
      { bankDepositId: deposit2.body.id })));
    await call(f, () => ledger.placeHold(req(f, f.ownerId, { amount: '300.00', reason: 'Embargo judicial', idempotencyKey: randomUUID() },
      { accountId: second.id })));
    const before = await counts(f);
    const review = await call(f, () => bank.requestBankDepositReversal(req(f, clerk, { reason: 'Cheque devuelto tarde',
      evidence: 'Aviso BP 78', idempotencyKey: randomUUID() }, { bankDepositId: deposit2.body.id }))) as any;
    assert.equal(review.body.status, 'REVIEW_REQUIRED');
    assert.match(review.body.reviewReason, /disponible/);
    assert.deepEqual(await counts(f), before, 'una incidencia no mueve dinero ni reserva');
    await rejects(call(f, () => bank.requestBankDepositReversal(req(f, clerk, { reason: 'Otra', evidence: 'Aviso BP 79',
      idempotencyKey: randomUUID() }, { bankDepositId: deposit2.body.id }))), 'ACCOUNT_BANK_DEPOSIT_REVERSAL_EXISTS', 409);
    const cancelled = await call(f, () => bank.cancelBankDepositReversal(req(f, approver, { version: 1, reason: 'Se gestiona con el cliente' },
      { bankReversalId: review.body.id }))) as any;
    assert.equal(cancelled.status, 'CANCELLED');
    assert.equal((await snapshot(f, second.id)).ledgerBalance, '400.00');
  });

  await t.test('una fecha bancaria ya conciliada rechaza la acreditación y el depósito sigue pendiente', async () => {
    const leaf = await glLeaf(f, '1129', 'Banco conciliado');
    const closedBank = await call(f, () => operations.createBankAccount(req(f, f.ownerId, { branchId: f.branchId, name: 'Banco Conciliado',
      currency: 'DOP', glAccountId: leaf }))) as any;
    const recon = await call(f, () => operations.createBankReconciliation(req(f, f.ownerId,
      { bankAccountId: closedBank.id, statementDate: today, statementBalance: '0.00' }))) as any;
    await call(f, () => operations.closeBankReconciliation(req(f, f.ownerId, {}, { reconciliationId: recon.id })));
    const account = await activeAccount();
    const created = await call(f, () => bank.registerBankDeposit(req(f, clerk, transferBody({ bankAccountId: closedBank.id,
      bankReference: 'CONC-1', amount: '10.00' }), { accountId: account.id }))) as any;
    await rejects(call(f, () => bank.confirmBankDeposit(req(f, approver, { version: 1, bankConfirmation: 'Extracto conciliado' },
      { bankDepositId: created.body.id }))), 'ACCOUNTING_BANK_DATE_RECONCILED');
    const detail = await call(f, () => bank.bankDepositDetail(req(f, approver, {}, { bankDepositId: created.body.id }))) as any;
    assert.equal(detail.status, 'RECEIVED');
    assert.equal((await snapshot(f, account.id)).ledgerBalance, '0.00');
  });

  await t.test('concurrencia: dos confirmaciones acreditan una vez; dos registros de la misma referencia, uno', async () => {
    const account = await activeAccount();
    const third = await member(f, 'tercero');
    const created = await call(f, () => bank.registerBankDeposit(req(f, clerk, transferBody({ bankReference: 'CONC-DOS', amount: '120.00' }),
      { accountId: account.id }))) as any;
    const results = await Promise.allSettled([approver, third].map(actor => call(f, () => bank.confirmBankDeposit(req(f, actor,
      { version: 1, bankConfirmation: 'Extracto línea 20' }, { bankDepositId: created.body.id })))));
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal((results.find(r => r.status === 'rejected') as PromiseRejectedResult).reason.code, 'ACCOUNT_BANK_DEPOSIT_CHANGED');
    assert.equal((await snapshot(f, account.id)).ledgerBalance, '120.00');
    const other = await activeAccount();
    const both = await Promise.allSettled([1, 2].map(() => call(f, () => bank.registerBankDeposit(req(f, clerk,
      transferBody({ bankReference: 'MISMA-REF', amount: '15.00' }), { accountId: other.id })))));
    assert.equal(both.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal((both.find(r => r.status === 'rejected') as PromiseRejectedResult).reason.code, 'ACCOUNT_BANK_DEPOSIT_DUPLICATE');
  });

  await t.test('guardas de la base: sin depósito no hay crédito; sin transición no hay acreditación; quien registra no confirma', async () => {
    const account = await activeAccount();
    const created = await call(f, () => bank.registerBankDeposit(req(f, clerk, transferBody({ bankReference: 'GUARD-1', amount: '30.00' }),
      { accountId: account.id }))) as any;
    const forged = (text: string, values: unknown[] = []) => sql(f, text, values);
    await rejects(forged(`INSERT INTO customer_account_movements(tenant_id,account_id,sequence,movement_type,direction,amount,currency,
        operational_date,created_by,source_module,source_type,source_id,idempotency_key,request_fingerprint,document_references)
      VALUES($1,$2,1,'BANK_TRANSFER_IN','CREDIT',30,'DOP',$3::date,$4,'accounts','customer_account_bank_deposit',$5,gen_random_uuid(),repeat('a',64),'[]')`,
    [f.tenantId, account.id, today, approver, created.body.id]), 'ACCOUNT_BANK_DEPOSIT_MOVEMENT_INVALID');
    await rejects(forged(`UPDATE customer_account_bank_deposits SET status='CREDITED', version=version+1 WHERE tenant_id=$1 AND id=$2`,
      [f.tenantId, created.body.id]), 'ACCOUNT_BANK_DEPOSIT_TRANSITION_INVALID');
    await rejects(forged(`UPDATE customer_account_bank_deposits SET status='PROCESSING', confirmed_by=registered_by, bank_confirmation='forjado',
        version=version+1 WHERE tenant_id=$1 AND id=$2`, [f.tenantId, created.body.id]), 'check');
    await rejects(forged(`UPDATE customer_account_bank_deposits SET status='PROCESSING', confirmed_by=$3, bank_confirmation='Sin asiento',
        version=version+1 WHERE tenant_id=$1 AND id=$2`, [f.tenantId, created.body.id, approver]), 'ACCOUNT_BANK_DEPOSIT_INCOMPLETE');
    await rejects(forged(`UPDATE customer_account_bank_deposits SET amount=1, version=version+1 WHERE tenant_id=$1 AND id=$2`,
      [f.tenantId, created.body.id]), 'ACCOUNT_BANK_DEPOSIT_IMMUTABLE');
    await assert.rejects(forged(`DELETE FROM customer_account_bank_deposits WHERE tenant_id=$1 AND id=$2`, [f.tenantId, created.body.id]),
      /permission denied|ACCOUNT_BANK_DEPOSIT_IMMUTABLE/);
    // Un banco de otra moneda no es receptor válido para una cuenta en DOP.
    const usdLeaf = await glLeaf(f, '1128', 'Banco en dólares');
    const usdBank = await call(f, () => operations.createBankAccount(req(f, f.ownerId, { branchId: f.branchId, name: 'Banco USD',
      currency: 'USD', glAccountId: usdLeaf }))) as any;
    await rejects(call(f, () => bank.registerBankDeposit(req(f, clerk, transferBody({ bankAccountId: usdBank.id, bankReference: 'USD-1' }),
      { accountId: account.id }))), 'ACCOUNT_BANK_DEPOSIT_BANK_INVALID', 422);
  });

  await t.test('otra empresa no ve ni decide; sin empresa en la sesión no hay filas', async () => {
    const g = await fixture('otra');
    const gMember = await member(g, 'ajeno');
    const mine = (await sql(f, `SELECT id FROM customer_account_bank_deposits WHERE tenant_id=$1 LIMIT 1`, [f.tenantId])).rows[0].id;
    await rejects(call(g, () => bank.bankDepositDetail(req(g, gMember, {}, { bankDepositId: mine }))), 'ACCOUNT_BANK_DEPOSIT_NOT_FOUND', 404);
    await rejects(call(g, () => bank.confirmBankDeposit(req(g, gMember, { version: 1, bankConfirmation: 'Extracto ajeno' },
      { bankDepositId: mine }))), 'ACCOUNT_BANK_DEPOSIT_NOT_FOUND', 404);
    const runtime = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await runtime.connect();
    try {
      assert.equal((await runtime.query('SELECT count(*)::int AS n FROM customer_account_bank_deposits')).rows[0].n, 0);
    } finally { await runtime.end(); }
  });

  await t.test('vencimiento: lo pendiente vence sin efecto y ya no se confirma', { skip: !adminUrl }, async () => {
    const account = await activeAccount();
    const created = await call(f, () => bank.registerBankDeposit(req(f, clerk, transferBody({ bankReference: 'VENCE-1', amount: '20.00' }),
      { accountId: account.id }))) as any;
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      await admin.query('BEGIN');
      await admin.query(`SET LOCAL session_replication_role = replica`);
      await admin.query(`UPDATE customer_account_bank_deposits SET expires_at = now() - interval '1 minute' WHERE id=$1`, [created.body.id]);
      await admin.query('COMMIT');
    } finally { await admin.end(); }
    await rejects(call(f, () => bank.confirmBankDeposit(req(f, approver, { version: 1, bankConfirmation: 'Extracto tarde' },
      { bankDepositId: created.body.id }))), 'ACCOUNT_BANK_DEPOSIT_EXPIRED', 409);
    const before = await counts(f);
    assert.ok(await bank.expireAccountBankDeposits(f.tenantId) >= 1);
    assert.deepEqual(await counts(f), before);
    const detail = await call(f, () => bank.bankDepositDetail(req(f, approver, {}, { bankDepositId: created.body.id }))) as any;
    assert.equal(detail.status, 'EXPIRED');
    // La referencia vencida queda libre.
    const again = await call(f, () => bank.registerBankDeposit(req(f, clerk, transferBody({ bankReference: 'VENCE-1', amount: '20.00' }),
      { accountId: account.id }))) as any;
    assert.equal(again.status, 201);
  });
  await t.test('192 documents: upload/replay/content/archive, target isolation, audit and financial integrity',async()=>{
    const docs=await import('../src/modules/accounts/bank-document.service.js');
    const statements=await import('../src/modules/accounts/bank-statement.service.js');
    const account=await activeAccount();
    const created=await call(f,()=>bank.registerBankDeposit(req(f,clerk,transferBody({bankReference:'DOC192',amount:'100.00'}),{accountId:account.id}))) as any;
    const parent={targetType:'DEPOSIT',targetId:created.body.id};
    const bytes=Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF');
    const upload=(params:Record<string,string>,key:string,actor=clerk,permissions=['*'],file=bytes)=>{
      const r=req(f,actor,file,params,{},permissions);const h:Record<string,string>={'x-document-title':'Evidencia bancaria sintética','x-document-type':'RECEIPT','x-original-file-name':'recibo.pdf','content-type':'application/pdf','idempotency-key':key};r.get=((name:string)=>h[name.toLowerCase()]) as Request['get'];return r;
    };
    const before=await counts(f),beforeBalance=await snapshot(f,account.id),key=randomUUID();
    await rejects(call(f,()=>docs.uploadBankDocument(upload({...parent,targetId:randomUUID()},randomUUID()))),'BANK_DOCUMENT_TARGET_NOT_FOUND',404);
    const results=await Promise.all([call(f,()=>docs.uploadBankDocument(upload(parent,key))),call(f,()=>docs.uploadBankDocument(upload(parent,key)))]);
    assert.equal(results[0].id,results[1].id);assert.equal(results.filter(r=>!r.replayed).length,1);
    const id=results[0].id;
    const listed=await call(f,()=>docs.listBankDocuments(req(f,clerk,{},parent)));assert.equal(listed.items.length,1);assert.equal(listed.items[0].operationStatusAtUpload,'RECEIVED');assert.equal(listed.items[0].uploadedBy,clerk);
    await rejects(call(f,()=>docs.uploadBankDocument(upload(parent,randomUUID(),clerk,['accounts.view']))),'BANK_DOCUMENT_FORBIDDEN',403);
    await rejects(call(f,()=>docs.listBankDocuments(req(f,clerk,{},parent,{},[]))),'BANK_DOCUMENT_FORBIDDEN',403);
    let sent:Buffer|undefined;let headers:Record<string,string>={};let error:unknown;
    await call(f,()=>docs.bankDocumentContent(req(f,clerk,{}, {...parent,documentId:id}),{set(value:Record<string,string>){headers=value;return this;},send(value:Buffer){sent=value;}} as any,e=>{error=e;}));
    assert.equal(error,undefined);assert.deepEqual(sent,bytes);
    const scopedClient=await pool.connect();try{await scopedClient.query('BEGIN');await scopedClient.query("SELECT set_config('app.tenant_id',$1,true),set_config('app.branch_scope_enabled','true',true),set_config('app.branch_all','false',true),set_config('app.branch_ids',$2,true)",[f.tenantId,randomUUID()]);assert.equal((await scopedClient.query('SELECT count(*)::int n FROM bank_operation_documents')).rows[0].n,0,'branch RLS hides evidence');await scopedClient.query('COMMIT');}finally{await scopedClient.query('ROLLBACK');scopedClient.release();}
    const fs=await import('node:fs/promises');const {config}=await import('../src/core/config/environment.js');
    const stored=(await sql(f,'SELECT f.storage_key FROM stored_files f JOIN bank_operation_documents d ON d.file_id=f.id AND d.tenant_id=f.tenant_id WHERE d.id=$1',[id])).rows[0].storage_key;
    const fullPath=join(config.FILE_STORAGE_ROOT,stored);await fs.writeFile(fullPath,Buffer.from('altered'));
    let integrityError:any;await call(f,()=>docs.bankDocumentContent(req(f,clerk,{}, {...parent,documentId:id}),{} as any,e=>{integrityError=e;}));assert.equal(integrityError?.code,'BANK_DOCUMENT_INTEGRITY');await fs.writeFile(fullPath,bytes);
    await pool.query("CREATE FUNCTION zz_fail_bank_doc192() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='BANK_DOCUMENT_ATTACHED' THEN RAISE EXCEPTION 'SYNTHETIC_DOCUMENT_AUDIT_FAILURE';END IF;RETURN NEW;END $$");
    await pool.query('CREATE TRIGGER zz_fail_bank_doc192 BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION zz_fail_bank_doc192()');
    const countFiles=(await sql(f,'SELECT count(*)::int n FROM stored_files WHERE tenant_id=$1',[f.tenantId])).rows[0].n;
    try{await assert.rejects(call(f,()=>docs.uploadBankDocument(upload(parent,randomUUID(),clerk,['*'],Buffer.from('%PDF-1.4\nOther synthetic evidence\n%%EOF')))),/SYNTHETIC_DOCUMENT_AUDIT_FAILURE/);}finally{await pool.query('DROP TRIGGER zz_fail_bank_doc192 ON audit_logs');await pool.query('DROP FUNCTION zz_fail_bank_doc192()');}
    assert.equal((await sql(f,'SELECT count(*)::int n FROM stored_files WHERE tenant_id=$1',[f.tenantId])).rows[0].n,countFiles);
    assert.equal(headers['Cache-Control'],'no-store');assert.match(headers['Content-Security-Policy'],/sandbox/);
    await rejects(call(f,()=>docs.archiveBankDocument(req(f,approver,{reason:'Evidencia ajena'},{...parent,documentId:id},{},['accounts.view','accounts.deposits.create']))),'BANK_DOCUMENT_FORBIDDEN',403);
    await call(f,()=>docs.archiveBankDocument(req(f,approver,{reason:'Comprobante reemplazado; conservar original'},{...parent,documentId:id},{},['accounts.view','accounts.deposits.approve'])));

    const archived=await call(f,()=>docs.listBankDocuments(req(f,clerk,{},parent)));assert.ok(archived.items[0].archivedAt);
    assert.equal((await call(f,()=>docs.uploadBankDocument(upload(parent,randomUUID())))).id,id,'same bytes never create duplicate evidence even after archive');
    await assert.rejects(sql(f,'UPDATE bank_operation_documents SET title=$2 WHERE id=$1',[id,'Cambio retroactivo']),/BANK_DOCUMENT_IMMUTABLE/);
    await assert.rejects(sql(f,'DELETE FROM bank_operation_documents WHERE id=$1',[id]),/BANK_DOCUMENT_IMMUTABLE/);
    const sibling=await call(f,()=>bank.registerBankDeposit(req(f,clerk,transferBody({bankReference:'DOC192-OTHER',amount:'1.00'}),{accountId:account.id}))) as any;
    let idorError:any;await call(f,()=>docs.bankDocumentContent(req(f,clerk,{}, {targetType:'DEPOSIT',targetId:sibling.body.id,documentId:id}),{} as any,e=>{idorError=e;}));assert.equal(idorError?.status,404);
    const other=await fixture('documentos-ajenos');await rejects(call(other,()=>docs.listBankDocuments(req(other,other.ownerId,{},parent))),'BANK_DOCUMENT_TARGET_NOT_FOUND',404);
    assert.equal((await sql(other,'SELECT count(*)::int n FROM bank_operation_documents')).rows[0].n,0);
    // Real existing statement and reconciliation contracts, without creating another reconciliation engine.
    const csv=`transaction_id,date,currency,amount,reference\nDOC192,${today},DOP,100.00,DOC192`;
    const imported=await call(f,()=>statements.importStatement(req(f,approver,{bankAccountId:mainBank.id,csv})));
    const statement={targetType:'STATEMENT',targetId:imported.id};await call(f,()=>docs.uploadBankDocument(upload(statement,randomUUID(),approver)));
    const recon=await call(f,()=>operations.createBankReconciliation(req(f,approver,{bankAccountId:mainBank.id,statementDate:'2026-01-01',statementBalance:'0.00'}))) as any;
    await call(f,()=>docs.uploadBankDocument(upload({targetType:'RECONCILIATION',targetId:recon.id},randomUUID(),approver)));
    assert.deepEqual(await counts(f),before);assert.deepEqual(await snapshot(f,account.id),beforeBalance);
    const current=await call(f,()=>bank.bankDepositDetail(req(f,clerk,{}, {bankDepositId:created.body.id}))) as any;assert.equal(current.status,'RECEIVED');assert.equal(current.version,1);
    assert.equal((await sql(f,"SELECT count(*)::int n FROM audit_logs WHERE tenant_id=$1 AND action='BANK_DOCUMENT_ATTACHED'",[f.tenantId])).rows[0].n,3);
  });

});

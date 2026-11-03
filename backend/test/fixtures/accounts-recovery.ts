/** Real services + official backup/restore in synthetic loopback clusters only. */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Request } from 'express';
import pg from 'pg';
const work = process.env.ONBOARDING_E2E_WORK!;
assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
assert.ok(work.startsWith('/tmp/algocredito-onboarding-e2e.recovery.'));
for (const value of [process.env.DATABASE_URL!, process.env.ACCOUNTS_E2E_ADMIN_DATABASE_URL!]) {
  const url = new URL(value); assert.equal(url.hostname, '127.0.0.1'); assert.equal(url.pathname, '/onboarding_e2e_test');
}
Object.assign(process.env, { SUBSCRIPTION_BILLING_AUTHORITY: 'LOCAL', DEV_SUBSCRIPTION_SIMULATOR: 'true',
  BILLING_PROVIDER: 'NONE', REGULATORY_TRUST_FILE: resolve(work, 'regulatory-trust.json') });
const { pool, withTenant, assertDatabaseMigrations, assertDatabaseSecurity } = await import('../../src/core/database/database.js');
const { runWithBranchContext } = await import('../../src/core/database/branch-request-context.js');
const { depositsReconciliation } = await import('../../src/modules/accounts/account-deposit-reconciliation.js');
const { observeAccountOperations } = await import('../../src/operations/accounts-operational-snapshot.js');
const { runAutoDebits } = await import('../../src/modules/accounts/account-autodebit-runner.service.js');
const { runInterest } = await import('../../src/modules/accounts/account-interest-runner.service.js');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8'));
const admin = new pg.Client({ connectionString: process.env.ACCOUNTS_E2E_ADMIN_DATABASE_URL }); await admin.connect();
const all = { mode: 'ALL' as const, branchId: null, canViewAll: true, allowedBranchIds: [] as string[], branches: [] as Array<{id:string;code:string;name:string;isMain:boolean;isPrimary:boolean}> };
const run = <T>(job: () => Promise<T>) => runWithBranchContext(all, job);
const names = async () => (await admin.query<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`)).rows.map(x => x.tablename);
const quote = (s: string) => '"' + s.replaceAll('"', '""') + '"';
async function fingerprint(tables: string[]) {
  const result: Record<string, unknown> = {};
  for (const table of tables) {
    const rows = (await admin.query(`SELECT row_to_json(t)::text AS row FROM public.${quote(table)} t ORDER BY row_to_json(t)::text`)).rows;
    result[table] = { count: rows.length, sha256: createHash('sha256').update(rows.map(x => x.row).join('\n')).digest('hex') };
  }
  return result;
}
async function sequences() {
  const rows = (await admin.query<{ sequencename: string }>(`SELECT sequencename FROM pg_sequences WHERE schemaname='public' ORDER BY sequencename`)).rows;
  const result: Record<string, unknown> = {};
  for (const { sequencename } of rows) result[sequencename] = (await admin.query(`SELECT last_value::text,is_called FROM public.${quote(sequencename)}`)).rows[0];
  return result;
}
async function reconcile() {
  for (const t of Object.values(ready.accounts) as any[]) {
    const result = await run(() => withTenant(t.tenantId, client => depositsReconciliation(client, t.tenantId), { readOnlySnapshot: true }));
    assert.ok(result.lines.every(x => x.status !== 'DIFFERENCE'));
    for (const k of ['unlinkedDeposits','unlinkedWithdrawals','unlinkedReversals','unlinkedTransfers','unlinkedLoanPayments'] as const) assert.equal(result[k],0,k);
    assert.equal(result.interest?.incompletePostings ?? 0,0);
    const observation = await observeAccountOperations(t.tenantId); assert.equal(observation.reconciliationFailed,false);
  }
}
try {
  await assertDatabaseMigrations(); await assertDatabaseSecurity();
  assert.equal((await pool.query(`SELECT rolsuper OR rolbypassrls OR EXISTS(SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace AND relowner=current_user::regrole) AS unsafe FROM pg_roles WHERE rolname=current_user`)).rows[0].unsafe,false);
  const mode = process.argv[2];
  if (mode === 'prepare') {
    const t = ready.accounts.desktop, seed = t.accounts160, a = seed.integration;
    const owner = (await admin.query('SELECT id FROM users WHERE username=$1',[t.username])).rows[0].id;
    const approver = (await admin.query('SELECT id FROM users WHERE username=$1',[seed.approver.username])).rows[0].id;
    const mainBranch = (await admin.query('SELECT id,code,name FROM branches WHERE tenant_id=$1 AND is_main',[t.tenantId])).rows[0];
    const main = mainBranch.id; all.allowedBranchIds=[main];all.branches=[{...mainBranch,isMain:true,isPrimary:true}];
    const req = (body: unknown, params: Record<string,string> = {}, actor = owner) => ({ auth: { tenantId:t.tenantId,userId:actor,role:'OWNER',roleCode:'OWNER',permissions:['*'] },
      branchContext:all,body,params,query:{},headers:{},get:()=>undefined }) as unknown as Request;
    const note = (await admin.query(`SELECT id FROM currency_denominations WHERE currency='DOP' AND face_value=100`)).rows[0].id;
    const deposit = await import('../../src/modules/accounts/account-deposit.service.js');
    const withdrawal = await import('../../src/modules/accounts/account-withdrawal.service.js');
    const transfer = await import('../../src/modules/accounts/account-transfer.service.js');
    const payments = await import('../../src/modules/accounts/account-loan-payment.service.js');
    const { previewPayment } = await import('../../src/modules/payments/payments.service.js');
    const key = randomUUID();
    const body = { amount:'100.00',depositorClientId:seed.clientId,receivedLines:[{denominationId:note,quantity:1}],idempotencyKey:key };
    await run(()=>deposit.createDeposit(req(body,{accountId:a.accountId})));
    await run(()=>withdrawal.createWithdrawal(req({amount:'100.00',holderClientId:seed.clientId,deliveredLines:[{denominationId:note,quantity:1}],idempotencyKey:randomUUID()},{accountId:a.accountId})));
    await run(()=>transfer.createTransfer(req({amount:'100.00',holderClientId:seed.clientId,destinationAccountId:a.alertAccount.id,concept:'Recuperación sintética',idempotencyKey:randomUUID()},{accountId:a.accountId})));
    const preview = await run(()=>previewPayment(req({loanId:seed.loan.loanId,amount:100,paymentType:'INSTALLMENT'}))) as {intentToken:string};
    await run(()=>payments.createLoanPayment(req({loanId:seed.loan.loanId,amount:'100.00',paymentType:'INSTALLMENT',expectedIntent:preview.intentToken,
      idempotencyKey:randomUUID(),authorization:{identityVerified:true,method:'IN_PERSON_CONFIRMATION',reference:'RECOVERY-SYNTHETIC'}},{accountId:a.accountId})));
    const { seedAccountsUiLoan } = await import('./accounts-e2e-seed.js');
    const dueLoan = await run(()=>seedAccountsUiLoan(t.tenantId,owner,seed.clientId,'TODAY'));
    const autodebit = await import('../../src/modules/accounts/account-autodebit.service.js');
    const today = (await admin.query(`SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`,[t.tenantId])).rows[0].d;
    const mandate = await run(()=>autodebit.createAutoDebitMandate(req({loanId:dueLoan.loanId,accountId:a.accountId,startDate:today,idempotencyKey:randomUUID(),
      consent:{identityVerified:true,informed:true,method:'SIGNED_FORM_ARCHIVED',reference:'RESTORE-SYNTHETIC',archiveLocation:'Archivo sintético'}}))) as any;
    await run(()=>autodebit.transitionAutoDebitMandate(req({version:mandate.version,reason:'Verificación independiente sintética'},{mandateId:mandate.id},approver),'approve'));
    const planned = await runAutoDebits({tenantId:t.tenantId,batchSize:0});assert.ok(planned.planned>=1);
    const pending = (await admin.query(`SELECT count(*)::int AS n FROM customer_account_autodebit_executions WHERE tenant_id=$1 AND mandate_id=$2 AND status='SCHEDULED'`,[t.tenantId,mandate.id])).rows[0].n;
    assert.equal(pending,1);
    const pendingInterest = (await admin.query(`SELECT count(*)::int AS n FROM customer_account_interest_postings WHERE tenant_id=$1 AND account_id=$2`,[t.tenantId,a.interest.accountId])).rows[0].n;
    assert.equal(pendingInterest,0);
    await reconcile();
    //3D: el respaldo debe incluir una declaración real y sus archivos privados,
    // además de los hechos financieros anteriores. No cambiar sus aserciones.
    const enablement=await import('../../src/modules/accounts/account-enablement.service.js');
    const {ENABLEMENT_TERMS_VERSION}=await import('../../src/modules/accounts/account-enablement.rules.js');
    const view=await run(()=>enablement.enablementOverview(req({})));
    const evidence:string[]=[];
    for(const kind of ['LEGAL_BASIS','TAX_BASIS']){
      const r=req(Buffer.from('%PDF-1.4\n%%EOF'));
      const headers:Record<string,string>={'X-Document-Kind':kind,'X-Document-Reference':'Synthetic recovery '+kind,'X-Upload-Key':randomUUID(),'X-File-Name':'recovery.pdf','Content-Type':'application/pdf'};
      r.get=((key:string)=>headers[key]) as Request['get'];
      evidence.push((await run(()=>enablement.uploadEnablementDocument(r))).id);
    }
    await run(()=>enablement.saveEnablement(req({identityFingerprint:view.identityFingerprint,action:'ENABLED',expectedVersion:0,institutionKind:'SUPERVISED_DEPOSIT',country:'DO',legalReference:'Synthetic recovery scope',authority:'Synthetic recovery authority',fiscalMode:'NO_WITHHOLDING_DOCUMENTED',validFrom:today,validUntil:null,documentIds:evidence,termsVersion:ENABLEMENT_TERMS_VERSION,accepted:true,identityConfirmed:true,reason:'Synthetic recovery declaration',idempotencyKey:randomUUID(),password:t.password},{productType:'SAVINGS_DEMAND'})));
    // 180: la nueva declaración vuelve a revisión (RENEWAL_REVIEW); Admin la revisa en este clúster desechable.
    const {grantPlatformEligibility}=await import('../helpers/platform-eligibility.js');
    assert.ok(await grantPlatformEligibility(t.tenantId,process.env.ACCOUNTS_E2E_PLATFORM_DATABASE_URL),'La declaración renovada exige y recibe la decisión de Admin');
    writeFileSync(resolve(work,'retry.json'),JSON.stringify({body,accountId:a.accountId,owner,main}),{mode:0o600});
    writeFileSync(resolve(work,'fingerprint.json'),JSON.stringify({tables:await fingerprint(await names()),sequences:await sequences()}),{mode:0o600});
    console.log('PASS source: real deposits/withdrawal/transfer/payment, credited interest, due planned debit + deferred interest, canonical reconciliation, non-owner runtime');
  } else if (mode === 'restore') {
    const expected = JSON.parse(readFileSync(resolve(work,'fingerprint.json'),'utf8'));
    assert.deepEqual(await fingerprint(await names()),expected.tables,'Every restored public table must match exactly');
    assert.deepEqual(await sequences(),expected.sequences,'Restored sequence values/is_called must match');
    const documents=(await admin.query('SELECT f.storage_key,d.sha256 FROM account_enablement_documents d JOIN stored_files f ON f.tenant_id=d.tenant_id AND f.id=d.file_id')).rows;
    assert.equal(documents.length,2,'Legal and fiscal evidence restored');
    for(const d of documents)assert.equal(createHash('sha256').update(readFileSync(resolve(process.env.FILE_STORAGE_ROOT!,d.storage_key))).digest('hex'),d.sha256,'Restored private evidence integrity');
    await reconcile();
    const t = ready.accounts.desktop, retry=JSON.parse(readFileSync(resolve(work,'retry.json'),'utf8'));
    const mainBranch=(await admin.query('SELECT id,code,name FROM branches WHERE tenant_id=$1 AND is_main',[t.tenantId])).rows[0];
    all.allowedBranchIds=[mainBranch.id];all.branches=[{...mainBranch,isMain:true,isPrimary:true}];
    const deposit = await import('../../src/modules/accounts/account-deposit.service.js');
    const req = {auth:{tenantId:t.tenantId,userId:retry.owner,role:'OWNER',roleCode:'OWNER',permissions:['*']},branchContext:all,body:retry.body,params:{accountId:retry.accountId},query:{},headers:{},get:()=>undefined} as unknown as Request;
    const beforeReplay = await fingerprint(['customer_account_movements','accounting_events','accounting_journal_entries','payments']);
    await run(()=>deposit.createDeposit(req));
    assert.deepEqual(await fingerprint(Object.keys(beforeReplay)),beforeReplay,'Timeout replay after restore cannot create money twice');
    const firstDebit = await runAutoDebits({tenantId:t.tenantId});assert.equal(firstDebit.succeeded,1);
    const firstInterest = await runInterest({tenantId:t.tenantId});assert.ok(firstInterest.postings>=2);
    await reconcile();
    const financial = (await names()).filter(n=> /^(payments|payment_allocations|installments|cash_transactions|cash_movement|accounting_events|accounting_event_components|accounting_journal_entries|accounting_journal_lines|customer_account_movements|customer_account_interest_(postings|accruals|vouchers)|customer_account_.*vouchers|document_sequence)/.test(n));
    const stable=await fingerprint(financial);
    const secondDebit=await runAutoDebits({tenantId:t.tenantId});assert.equal(secondDebit.succeeded,0);
    const secondInterest=await runInterest({tenantId:t.tenantId});assert.equal(secondInterest.postings,0);assert.equal(secondInterest.accruals,0);
    assert.deepEqual(await fingerprint(financial),stable,'Repeated workers cannot change financial facts twice');
    await reconcile();
    console.log(`PASS restored: ${Object.keys(expected.tables).length} tables + all SQL sequences identical; OWNER declaration and2 private evidence SHA256 intact; idempotent timeout replay; pending debit executed exactly once; ${firstInterest.postings} deferred interest postings exactly once; canonical reconciliation after both passes`);
  } else throw new Error('Unknown recovery phase');
} finally { await admin.end();await pool.end(); }

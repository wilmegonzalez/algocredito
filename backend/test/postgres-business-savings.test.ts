import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import type { CashFixture } from './helpers/cash-fixture.js';

test('K5-A: esquema 210, preparación, segregación, poderes, RLS y guardas existentes', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1'
}, async t => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { seedCashTenant } = await import('./helpers/cash-fixture.js');
  const { closeDatabase } = await import('../src/core/database/connection.js');
  const host = new pg.Client({ connectionString:process.env.COMPLIANCE_TEST_SUPER_URL });
  const runtime = new pg.Pool({ connectionString:process.env.ACCOUNTS_RUNTIME_DATABASE_URL });
  await host.connect();
  t.after(async () => { await host.end(); await runtime.end(); await closeDatabase(); });

  const a = await seedCashTenant(host,{label:'Empresa K5'});
  const b = await seedCashTenant(host,{label:'Otra empresa K5'});
  const company = randomUUID();
  const file = randomUUID();
  const evidence = randomUUID();
  const product = randomUUID();
  const productVersion = randomUUID();
  const loan = randomUUID();
  const mandate = randomUUID();
  const first = randomUUID();
  const second = randomUUID();
  const expired = randomUUID();
  await host.query('BEGIN');
  try {
    // Synthetic data only: no regulatory approval, signature or financed balance is simulated in the application.
    await host.query("SET LOCAL session_replication_role=replica");
    await host.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,party_type,legal_name,document_type,document_number,
      phone,created_by,approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES($1,$2,'Comercial Demo','', 'COMPANY','Comercial Demo, S.R.L.','RNC','101000104',
      '8095550110',$3,'APPROVED','ACTIVE',$4,'{}',$5,$5)`,[company,a.tenantId,a.ownerId,a.policyVersionId,a.branchId]);
    await host.query(`INSERT INTO stored_files(id,tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,malware_scan_status,created_by)
      VALUES($1,$2,$3,'acta.pdf','application/pdf','pdf',17,repeat('a',64),'CLEAN',$4)`,[file,a.tenantId,'test/'+file,a.ownerId]);
    await host.query(`INSERT INTO client_company_documents(id,tenant_id,client_id,file_id,category,title,sha256,uploaded_by,idempotency_key)
       VALUES($1,$2,$3,$4,'OTHER','Acta sintética de firma',repeat('a',64),$5,gen_random_uuid())`,[evidence,a.tenantId,company,file,a.ownerId]);
    await host.query(`INSERT INTO account_products(id,tenant_id,code,product_type,created_by,current_version)
      VALUES($1,$2,'TEST-K5','SAVINGS_DEMAND',$3,1)`,[product,a.tenantId,a.ownerId]);
    await host.query(`INSERT INTO account_product_versions(id,tenant_id,product_id,version,name,currency,change_reason,created_by)
      VALUES($1,$2,$3,1,'Ahorro de prueba','DOP','Autoridad sintética',$4)`,[productVersion,a.tenantId,product,a.ownerId]);
    await host.query(`INSERT INTO loans(id,tenant_id,client_id,loan_number,principal,currency,annual_interest_rate,
      installment_count,frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,
      approved_by,approved_at,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES($1,$2,$3,'K5-SYNTHETIC',1000,'DOP',0,1,'MONTHLY',current_date,0,1000,'DISBURSED',
        $4,$5,now(),$6,'{}',$7,$7)`,[loan,a.tenantId,company,a.ownerId,a.officerId,a.policyVersionId,a.branchId]);
    const id = randomUUID();
    const permissions=['accounts.view','accounts.approve','clients.view','clients.compliance.view','clients.company.review'];
    await host.query(`INSERT INTO roles(id,tenant_id,code,name,permissions) VALUES($1,$2,'K5_REVIEW','Revisión K5',$3)`,[id,a.tenantId,permissions]);
    await host.query(`INSERT INTO membership_roles(tenant_id,membership_id,user_id,role_id,is_primary)
      SELECT tenant_id,id,user_id,$3,false FROM memberships WHERE tenant_id=$1 AND user_id=$2`,
    [a.tenantId,a.officerId,id]);
    for (const [index,power] of [first,second,expired].entries()) {
      const person = randomUUID(), link = randomUUID();
      await host.query(`INSERT INTO client_related_persons(id,tenant_id,full_name,document_type,document_country,document_number,
        normalized_document,nationality,created_by)
        VALUES($1,$2,$3,'CEDULA','DO',$4,$4,'DO',$5)`,[person,a.tenantId,'Firmante '+index,
        ['40233344455','40233344463','40233344471'][index],a.ownerId]);
      await host.query(`INSERT INTO client_company_relationships(id,tenant_id,company_client_id,relationship_type,counterpart_person_id,
        status,created_by,idempotency_key)
        VALUES($1,$2,$3,'LEGAL_REPRESENTATIVE',$4,'ACTIVE',$5,gen_random_uuid())`,[link,a.tenantId,company,person,a.ownerId]);
      await host.query(`INSERT INTO client_representation_powers(id,tenant_id,company_client_id,relationship_id,document_id,acts,
        signature_mode,required_signatures,valid_from,valid_until,status,prepared_by,reviewed_by,reviewed_at,idempotency_key)
        VALUES($1,$2,$3,$4,$5,ARRAY['ACCOUNT_OPEN','CONTRACT_SIGN','ACCOUNT_WITHDRAW','AUTODEBIT_AUTHORIZE'],
          'JOINT',2,current_date-10,CASE WHEN $8 THEN current_date-1 ELSE current_date+100 END,
          'APPROVED',$6,$7,now(),gen_random_uuid())`,[power,a.tenantId,company,link,evidence,a.ownerId,a.officerId,power===expired]);
      await host.query(`INSERT INTO client_representation_power_limits(tenant_id,power_id,company_client_id,version,acts,currency,
        max_amount,status,prepared_by,reviewed_by,reviewed_at,idempotency_key)
        VALUES($1,$2,$3,1,ARRAY['ACCOUNT_WITHDRAW','AUTODEBIT_AUTHORIZE'],'DOP',100,'APPROVED',$4,$5,now(),gen_random_uuid())`,
        [a.tenantId,power,company,a.ownerId,a.officerId]);
    }
    await host.query('COMMIT');
  } catch (err) { await host.query('ROLLBACK'); throw err; }

  async function as(who: string, sql: string, args: unknown[] = [], fixture: CashFixture = a) {
    const db = await runtime.connect();
    try {
      await db.query('BEGIN');
      await db.query("SELECT set_config('app.tenant_id',$1,true),set_config('app.compliance_actor',$2,true)",[fixture.tenantId,who]);
      const result = await db.query(sql,args);
      await db.query('COMMIT');
      return result;
    } catch (err) { await db.query('ROLLBACK'); throw err; }
    finally { db.release(); }
  }
  const create = (id: string, instrumentKind = 'CONTRACT', power: string|null = null, max: string|null = null) =>
    as(a.ownerId,`INSERT INTO business_savings_instruments(tenant_id,id,client_id,product_version_id,kind,series_id,revision,title,
      evidence_id,power_id,acts,max_amount,currency,valid_from,prepared_by)
      VALUES($1,$2,$3,$4,$5,$2,1,'Instrumento de prueba',$6,$7,
        CASE WHEN $5='SIGNER' THEN ARRAY['ACCOUNT_WITHDRAW'] ELSE ARRAY[]::text[] END,$8,'DOP',current_date,$9)`,
    [a.tenantId,id,company,productVersion,instrumentKind,evidence,power,max,a.ownerId]);
  const sign = (target: string, power: string) => as(a.ownerId,`INSERT INTO business_savings_signatures
      (tenant_id,client_id,instrument_id,power_id,evidence_id,captured_by) VALUES($1,$2,$3,$4,$5,$6)`,
    [a.tenantId,company,target,power,evidence,a.ownerId]);
  const approve = (target: string, reviewer = a.officerId) => as(reviewer,`UPDATE business_savings_instruments
      SET status='APPROVED',decided_by=$2,decided_at=now(),decision_reason='Revisión sintética' WHERE id=$1`,[target,reviewer]);

  const contract = randomUUID();
  await t.test('la preparación inicia cerrada y la versión de producto exige autorización',async () => {
    await assert.rejects(create(contract),/BUSINESS_SAVINGS_POLICY_REQUIRED/);
    await assert.rejects(as(a.officerId,`INSERT INTO business_savings_product_eligibility(tenant_id,product_version_id,revision,party_types,actor_id,reason)
      VALUES($1,$2,1,ARRAY['PERSON','COMPANY'],$3,'Prueba')`,[a.tenantId,productVersion,a.officerId]),/BUSINESS_SAVINGS_SCOPE/);
  });
  const policyId = randomUUID();
  const content = JSON.stringify({schema:'business-savings-v1',preparationEnabled:true,requiredDocumentCategories:[]});
  await host.query('BEGIN');
  await host.query('SET LOCAL session_replication_role=replica');
  await host.query(`INSERT INTO compliance_policies(id,tenant_id,code,category,created_by)
    VALUES($1,$2,'K5-BUSINESS-SAVINGS','GOVERNANCE',$3)`,[policyId,a.tenantId,a.ownerId]);
  await host.query(`INSERT INTO compliance_policy_versions(tenant_id,policy_id,version,status,title,summary,content,
    effective_from,prepared_by,decided_by,decided_at,decision_reason,idempotency_key,request_hash)
    VALUES($1,$2,1,'APPROVED','Ahorro de prueba','Solo fixture',$3,
      current_date-4,$4,$5,now(),'Revisión sintética',gen_random_uuid(),repeat('b',64))`,[a.tenantId,policyId,content,a.ownerId,a.officerId]);
  await host.query('COMMIT');

  await t.test('firma mancomunada requiere dos personas vigentes; SoD y duplicados',async () => {
    await create(contract);
    await assert.rejects(sign(contract,expired),/BUSINESS_SAVINGS_POWER/);
    await sign(contract,first);
    await assert.rejects(sign(contract,first),{code:'23505'});
    await assert.rejects(approve(contract),/BUSINESS_SAVINGS_POWER/);
    await sign(contract,second);
    await assert.rejects(approve(contract,a.ownerId),/BUSINESS_SAVINGS_SOD/);
    assert.equal((await approve(contract)).rowCount,1);
    assert.equal((await as(b.ownerId,'SELECT id FROM business_savings_instruments WHERE id=$1',[contract],b)).rowCount,0);
  });
  await t.test('mandato preparatorio: préstamo de la empresa, firmas y ninguna autorización de débito ejecutable', async () => {
    const insert = (targetLoan: string) => as(a.ownerId,`INSERT INTO business_savings_instruments
      (tenant_id,id,client_id,product_version_id,kind,series_id,revision,title,evidence_id,loan_id,acts,max_amount,currency,
       valid_from,valid_until,prepared_by)
      VALUES($1,$2,$3,$4,'MANDATE',$2,1,'Mandato sintético',$5,$6,ARRAY['AUTODEBIT_AUTHORIZE'],100,'DOP',
        current_date,current_date+30,$7)`, [a.tenantId,mandate,company,productVersion,evidence,targetLoan,a.ownerId]);
    await assert.rejects(insert(randomUUID()), /BUSINESS_SAVINGS_MANDATE/);
    await insert(loan);
    await sign(mandate,first);
    await assert.rejects(approve(mandate), /BUSINESS_SAVINGS_POWER/);
    await sign(mandate,second);
    assert.equal((await approve(mandate)).rowCount,1);
    assert.equal((await as(a.ownerId,'SELECT count(*)::int AS total FROM customer_account_autodebit_mandates')).rows[0].total,0);
  });
  await t.test('límites exactos de K4 y suspensión tras revocación del poder',async () => {
    await assert.rejects(create(randomUUID(),'SIGNER',first,'100.01'),/BUSINESS_SAVINGS_POWER/);
    const id = randomUUID();
    await create(id,'SIGNER',first,'100.00');
    await approve(id);
    await host.query("UPDATE client_representation_powers SET status='REVOKED',revoked_by=$2,revoked_at=now(),revoke_reason='Revocación sintética' WHERE id=$1",
      [first,a.officerId]);
    const current = (await as(a.ownerId,`SELECT business_savings_signer_valid_210(i) AS valid FROM business_savings_instruments i WHERE id=$1`,[id])).rows[0];
    assert.equal(current.valid,false);
    const ready = await as(a.ownerId,`SELECT business_savings_signatures_ready_210(i) AS valid
      FROM business_savings_instruments i WHERE id=$1`,[mandate]);
    assert.equal(ready.rows[0]?.valid,false);
  });
  await t.test('cambios concurrentes del producto producen una sola revisión', async () => {
    const add = () => as(a.ownerId,`INSERT INTO business_savings_product_eligibility
      (tenant_id,product_version_id,revision,party_types,actor_id,reason)
      VALUES($1,$2,1,ARRAY['PERSON','COMPANY'],$3,'Elegibilidad sintética')`,[a.tenantId,productVersion,a.ownerId]);
    const results = await Promise.allSettled([add(),add()]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length,1);
    const denied = results.find(result => result.status === 'rejected');
    assert.ok(denied && (denied.reason.code === '23505' || denied.reason.message === 'BUSINESS_SAVINGS_STALE'));
    assert.equal((await as(a.ownerId,`SELECT revision FROM business_savings_product_eligibility
      WHERE product_version_id=$1`,[productVersion])).rowCount,1);
  });
  await t.test('los bloqueos de ahorro y afiliación se conservan',async () => {
    await assert.rejects(as(a.ownerId,`INSERT INTO customer_account_parties(tenant_id,account_id,client_id,role,created_by)
      VALUES($1,gen_random_uuid(),$2,'PRIMARY_HOLDER',$3)`,[a.tenantId,company,a.ownerId]),/CLIENT_COMPANY_FINANCIAL_NOT_ENABLED/);
    await assert.rejects(as(a.ownerId,`INSERT INTO party_affiliations(tenant_id,client_id,affiliation_type,created_by)
      VALUES($1,$2,'MEMBER',$3)`,[a.tenantId,company,a.ownerId]),/CLIENT_COMPANY_FINANCIAL_NOT_ENABLED/);
  });
});

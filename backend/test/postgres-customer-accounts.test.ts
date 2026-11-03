import assert from 'node:assert/strict';
import { grantPlatformEligibility } from './helpers/platform-eligibility.js';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authorizationDocument, signEnvelope, testSigner, trustFor } from './helpers/regulatory-signing.js';
import type { Request } from 'express';

/**
 * Cuentas de Clientes, fase 1 (schema 160), sobre PostgreSQL desechable.
 *
 * La llave comercial usa el simulador de desarrollo (prohibido en
 * producción): el contrato de AlgoBack todavía no publica el módulo y no se
 * inventan respuestas del proveedor. Las autorizaciones legales se registran
 * por el servicio del plano interno de la plataforma, como en producción.
 * Ninguna prueba mueve dinero: no existe ninguna operación monetaria.
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
// 161: las autorizaciones son documentos firmados. Clave efímera solo de prueba.
const trustDir = mkdtempSync(join(tmpdir(), 'accounts160-trust-'));
const signer = testSigner('regauth-test-160');
writeFileSync(join(trustDir, 'trust.json'), JSON.stringify(trustFor([{ signer }])));
process.env.REGULATORY_TRUST_FILE = join(trustDir, 'trust.json');
const TEST_RNC = '130862346';

test('PostgreSQL 160: Cuentas de Clientes, infraestructura sin dinero', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { fakeRequest, seedCashTenant, withBranch } = await import('./helpers/cash-fixture.js');
  const { purgeTenant } = await import('./helpers/purge-tenant.js');
  const accounts = await import('../src/modules/accounts/accounts.service.js');
  const compliance = await import('../src/modules/customers/client-compliance.service.js');
  const lifecycle = await import('../src/modules/customers/client-lifecycle.service.js');
  const { verifyEnvelope } = await import('../src/modules/accounts/regulatory-authorization.js');
  const { importVerifiedAuthorization, closeRegulatoryPool } = await import('../src/modules/accounts/regulatory-import.repository.js');
  const identity = await import('../src/modules/identity/identity.service.js');
  const numbering = await import('../src/modules/numbering/numbering.service.js');
  const engine = await import('../src/modules/numbering/numbering.engine.js');
  const { selectSimulation } = await import('../src/modules/subscriptions/dev-subscription.service.js');
  type Fixture = Awaited<ReturnType<typeof seedCashTenant>>;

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
  function req(f: Fixture, actor: string, body: unknown = {}, params: Record<string, string> = {},
    query: Record<string, string> = {}, permissions = ['*'], role: 'OWNER' | 'CUSTOM' = 'OWNER') {
    const value = fakeRequest(f, actor, { role, permissions, body, params }) as Request;
    value.query = query as Request['query'];
    return value;
  }
  const call = <T>(f: Fixture, work: () => Promise<T>) => withBranch(f, work);
  async function rejects(work: Promise<unknown>, code: string, status?: number) {
    await assert.rejects(work, (error: { code?: string; status?: number; message?: string }) => {
      assert.equal(error.code === code || error.message === code, true, `${error.code} ${error.message} ≠ ${code}`);
      if (status) assert.equal(error.status, status);
      return true;
    });
  }
  async function fixture(label: string, simulated = true) {
    const client = await pool.connect();
    try {
      const f = await seedCashTenant(client, { label: `ACC ${label}` });
      fixtures.push(f);
      await client.query(`UPDATE organizations SET tax_id_type='RNC', tax_id=$2 WHERE id=$1`, [f.tenantId, TEST_RNC]);
      await client.query(`INSERT INTO subscriptions (tenant_id,plan_id,status,trial_ends_at)
        SELECT $1,id,'TRIALING',now()+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [f.tenantId]);
      if (simulated) {
        await withTenant(f.tenantId, c => selectSimulation(c, f.tenantId, {
          plan: 'ESSENTIAL', cycle: 'MONTHLY', status: 'ACTIVE',
          usage: { users: 0, clients: 0, loans: 0, branches: 0, loanProducts: 0 } }));
      }
      return f;
    } finally { client.release(); }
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
  async function customer(f: Fixture, overrides: { status?: string; archived?: boolean } = {}) {
    const id = randomUUID();
    await sql(f, `INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
        approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,is_archived,
        archived_at,archived_by,archive_reason)
      VALUES ($1,$2,'Juan','Pérez','8095550100',$3,$3,now(),$4::client_approval_status,
        CASE WHEN $4='APPROVED' THEN 'ACTIVE' ELSE 'INACTIVE' END::client_status,$5,'{}',$6,$6,$7,
        CASE WHEN $7 THEN now() END, CASE WHEN $7 THEN $3::uuid END, CASE WHEN $7 THEN 'Archivo sintético' END)`,
    [id, f.tenantId, f.ownerId, overrides.status ?? 'APPROVED', f.policyVersionId, f.branchId, overrides.archived ?? false]);
    return id;
  }
  const installationId = (await pool.query<{ id: string }>('SELECT platform_installation_id_161() AS id')).rows[0]!.id;
  const chain = new Map<string, { sequence: number; last: string | null }>();
  async function authorize(f: Fixture, action: 'GRANTED' | 'SUSPENDED' | 'REINSTATED' | 'REVOKED',
    regulatoryClass: 'DEPOSIT_TAKING' | 'CUSTOMER_BALANCE' = 'DEPOSIT_TAKING') {
    const key = `${f.tenantId}:${regulatoryClass}`, state = chain.get(key) ?? { sequence: 0, last: null };
    const document = authorizationDocument({ tenantId: f.tenantId, installationId, signer,
      legalId: { type: 'RNC', number: TEST_RNC }, action, regulatoryClass,
      sequence: state.sequence + 1, previousAuthorizationId: state.last });
    const id = await importVerifiedAuthorization({ tenantId: f.tenantId, verified: verifyEnvelope(signEnvelope(document, signer)),
      via: 'PLATFORM_API', importedBy: 'platform:test', url: process.env.DATABASE_URL });
    await grantPlatformEligibility(f.tenantId, process.env.DATABASE_URL, { regulatoryClass });
    chain.set(key, { sequence: state.sequence + 1, last: String(document.authorizationId) });
    return id;
  }
  /** 161: quien decide sobre cuentas necesita una declaración de conflictos vigente. */
  async function declare(f: Fixture, actor: string) {
    await call(f, () => identity.submitDeclaration(req(f, actor, { statement: 'NO_RELEVANT_RELATIONSHIPS' })));
  }
  const productBody = (code: string, overrides: Record<string, unknown> = {}, productType = 'SAVINGS_DEMAND') => ({
    code, productType, version: { name: `Ahorro ${code}`, changeReason: 'Configuración sintética',
      requiresIdentityDocument: false, ...overrides }
  });
  async function product(f: Fixture, code: string, overrides: Record<string, unknown> = {}) {
    return call(f, () => accounts.createProduct(req(f, f.ownerId, productBody(code, overrides))));
  }
  async function open(f: Fixture, productId: string, clientId: string, actor = f.ownerId, key = randomUUID()) {
    const result = await call(f, () => accounts.requestAccount(req(f, actor, { productId, clientId, idempotencyKey: key })));
    return result as { status: number; body: Record<string, any> };
  }
  const decide = (f: Fixture, action: 'approveAccount' | 'rejectAccount' | 'suspendAccount' | 'reactivateAccount' | 'closeAccount',
    accountId: string, actor: string, version: number) =>
    call(f, () => accounts[action](req(f, actor, { version, reason: 'Decisión sintética' }, { accountId }))) as Promise<Record<string, any>>;
  const year = async (f: Fixture) => (await sql(f, `SELECT to_char(CURRENT_TIMESTAMP AT TIME ZONE timezone,'YYYY') AS y
    FROM organizations WHERE id=$1`, [f.tenantId])).rows[0].y as string;

  await t.test('catálogos de plataforma exactos, inmutables y solo SAVINGS_DEMAND disponible', async () => {
    const types = await pool.query(`SELECT code, regulatory_class, family, numbering_module, is_available
      FROM account_product_types ORDER BY code`);
    assert.deepEqual(types.rows.map(r => `${r.code}:${r.regulatory_class}:${r.family}:${r.numbering_module}:${r.is_available}`), [
      'CURRENT_ACCOUNT:DEPOSIT_TAKING:CTE:ACCOUNT_CURRENT:false', 'CUSTOMER_BALANCE:CUSTOMER_BALANCE:SAF:ACCOUNT_BALANCE:false',
      'INTERNAL_ACCOUNT:INTERNAL_ONLY:INT:ACCOUNT_INTERNAL:false', 'SAVINGS_DEMAND:DEPOSIT_TAKING:AHO:ACCOUNT_SAVINGS:true',
      'TERM_DEPOSIT:DEPOSIT_TAKING:DPF:ACCOUNT_TERM:false']);
    await assert.rejects(pool.query(`UPDATE account_product_types SET is_available=true WHERE code='TERM_DEPOSIT'`), /ACCOUNT_CATALOG_IMMUTABLE/);
    await assert.rejects(pool.query(`UPDATE account_regulatory_classes SET requires_authorization=false WHERE code='DEPOSIT_TAKING'`), /ACCOUNT_CATALOG_IMMUTABLE/);
    const columns = await pool.query(`SELECT column_name FROM information_schema.columns
      WHERE table_name='customer_accounts' AND column_name ~ 'balance|amount'`);
    assert.equal(columns.rowCount, 0, 'la fase 1 no guarda saldos');
    assert.equal((await pool.query(`SELECT to_regclass('public.customer_account_transactions') AS t`)).rows[0].t, null);
  });

  await t.test('llave comercial: derechos reales y autorización legal independientes', async () => {
    const plain = await fixture('comercial', false);
    const availability = await call(plain, () => accounts.availability(req(plain, plain.ownerId))) as any;
    assert.notEqual(availability.commercial.reason, 'PROVIDER_CONTRACT_PENDING');
    assert.equal(availability.monetaryOperations, 'CASH_DEPOSITS_WITHDRAWALS_TRANSFERS_AND_LOAN_PAYMENTS');
    await rejects(product(plain, 'AHO-BASE'), availability.commercial.available ? 'ACCOUNT_AUTHORIZATION_REQUIRED' : 'ACCOUNTS_MODULE_UNAVAILABLE', availability.commercial.available ? 409 : 403);
    const simulated = await fixture('simulada');
    const ok = await call(simulated, () => accounts.availability(req(simulated, simulated.ownerId))) as any;
    assert.equal(ok.commercial.available, true);
    const savings = ok.types.find((type: any) => type.code === 'SAVINGS_DEMAND');
    assert.equal(savings.authorized, false, 'la capacidad técnica no implica autorización');
    assert.equal(savings.canConfigure, false);
  });

  const f = await fixture('principal');
  const approver = await member(f, 'aprobador');
  const preparer = await member(f, 'preparador');
  for (const actor of [f.ownerId, approver, preparer]) await declare(f, actor);

  await t.test('autorización legal: solo la plataforma la registra; sin ella no hay producto ni apertura', async () => {
    await rejects(product(f, 'AHO-SIN'), 'ACCOUNT_AUTHORIZATION_REQUIRED', 409);
    // La base también la exige: una inserción directa de versión falla.
    const direct = await sql(f, `INSERT INTO account_products(tenant_id,code,product_type,created_by)
      VALUES($1,'AHO-DIRECTO','SAVINGS_DEMAND',$2) RETURNING id`, [f.tenantId, f.ownerId]);
    await assert.rejects(sql(f, `INSERT INTO account_product_versions(tenant_id,product_id,version,name,currency,change_reason,created_by)
      VALUES($1,$2,1,'Directo','DOP','Prueba directa',$3)`, [f.tenantId, direct.rows[0].id, f.ownerId]), /ACCOUNT_AUTHORIZATION_REQUIRED/);
    await rejects(authorize(f, 'REINSTATED'), 'ACCOUNT_AUTHORIZATION_NOT_GRANTED');
    const granted = await authorize(f, 'GRANTED');
    assert.match(granted, /^[0-9a-f-]{36}$/);
    await rejects(authorize(f, 'REINSTATED'), 'ACCOUNT_AUTHORIZATION_TRANSITION_INVALID');
    await assert.rejects(sql(f, 'UPDATE account_signed_authorizations SET authority=$2 WHERE tenant_id=$1', [f.tenantId, 'Otra']),
      /ACCOUNT_HISTORY_IMMUTABLE/);
    // 161: el registro sin firma de la 160 queda retirado, también para su dueño.
    await assert.rejects(sql(f, `SELECT account_authorization_record_160($1,'DEPOSIT_TAKING','GRANTED','X','Y',NULL,
      '2026-01-01',NULL,$2,NULL,'c','a','motivo',NULL)`, [f.tenantId, 'b'.repeat(64)]), /ACCOUNT_AUTHORIZATION_UNSIGNED_RETIRED/);
    const availability = await call(f, () => accounts.availability(req(f, f.ownerId))) as any;
    assert.equal(availability.types.find((x: any) => x.code === 'SAVINGS_DEMAND').canConfigure, true);
  });

  await t.test('productos: tipos reservados, restricciones del tipo, captación con aprobación, versiones inmutables', async () => {
    await authorize(f, 'GRANTED', 'CUSTOMER_BALANCE');
    await rejects(call(f, () => accounts.createProduct(req(f, f.ownerId, productBody('SAF-1', {}, 'CUSTOMER_BALANCE')))),
      'ACCOUNT_PRODUCT_TYPE_UNAVAILABLE', 409);
    await rejects(call(f, () => accounts.createProduct(req(f, f.ownerId, productBody('DPF-1', {}, 'TERM_DEPOSIT')))),
      'ACCOUNT_PRODUCT_TYPE_UNAVAILABLE', 409);
    await rejects(product(f, 'AHO-AUTO', { requiresOpeningApproval: false }), 'ACCOUNT_PRODUCT_APPROVAL_REQUIRED', 422);
    await assert.rejects(accounts.createProduct(req(f, f.ownerId, productBody('AHO-INT', { interestRate: '5.00' }))), /interestRate|Unrecognized/);
    const created = await product(f, 'AHO-01') as any;
    assert.equal(created.currentVersion, 1);
    assert.equal(created.currency, 'DOP');
    await rejects(product(f, 'AHO-01'), 'ACCOUNT_PRODUCT_CODE_TAKEN', 409);
    await assert.rejects(sql(f, `INSERT INTO account_product_versions(tenant_id,product_id,version,name,currency,overdraft_limit,change_reason,created_by)
      VALUES($1,$2,9,'Sobregiro','DOP',500,'x y z',$3)`, [f.tenantId, created.id, f.ownerId]), /overdraft_limit|ACCOUNT_PRODUCT_EXCEEDS_TYPE/);
    const v2 = await call(f, () => accounts.publishProductVersion(req(f, f.ownerId,
      { name: 'Ahorro AHO-01 v2', changeReason: 'Nueva versión', requiresIdentityDocument: false }, { productId: created.id }))) as any;
    assert.equal(v2.currentVersion, 2);
    await assert.rejects(sql(f, 'UPDATE account_product_versions SET name=$2 WHERE product_id=$1', [created.id, 'X']), /ACCOUNT_HISTORY_IMMUTABLE/);
    await assert.rejects(sql(f, `UPDATE account_products SET product_type='TERM_DEPOSIT' WHERE id=$1`, [created.id]), /ACCOUNT_PRODUCT_IDENTITY_IMMUTABLE/);
  });

  const savings = await product(f, 'AHO-MAIN') as any;
  const year4 = await year(f);

  await t.test('3B: orientación del titular reutiliza requisitos, respeta tenant y no crea hechos financieros', async () => {
    const f3 = await fixture('presencial'); await authorize(f3, 'GRANTED');
    const c = await customer(f3); const p = await product(f3, 'PRESENCIAL', {maxAccountsPerClient:1}) as any;
    const protectedProduct = await product(f3, 'DOCUMENTO', {requiresIdentityDocument:true}) as any;
    const context = () => call(f3, () => accounts.openingContext(req(f3, f3.ownerId, {}, {}, {clientId:c}))) as Promise<any>;
    const before = (await sql(f3, `SELECT (SELECT count(*) FROM customer_accounts WHERE tenant_id=$1) AS accounts,
      (SELECT count(*) FROM customer_account_movements WHERE tenant_id=$1) AS movements`, [f3.tenantId])).rows[0];
    const preview = await context();
    assert.ok(preview.branchName);assert.equal(preview.clientId,c);assert.equal(preview.clientName,'Juan Pérez');
    assert.equal(preview.items.find((i:any)=>i.productId===p.id).eligible,true);
    assert.equal(preview.items.find((i:any)=>i.productId===protectedProduct.id).code,'ACCOUNT_IDENTITY_DOCUMENT_REQUIRED');
    const after = (await sql(f3, `SELECT (SELECT count(*) FROM customer_accounts WHERE tenant_id=$1) AS accounts,
      (SELECT count(*) FROM customer_account_movements WHERE tenant_id=$1) AS movements`, [f3.tenantId])).rows[0];
    assert.deepEqual(after,before);assert.equal(preview.capacity.used,0);
    await rejects(call(f, () => accounts.openingContext(req(f, f.ownerId, {}, {}, {clientId:c}))), 'CLIENT_NOT_FOUND',404);
    const pending = await open(f3, p.id, c);
    const search = await call(f3, () => accounts.listAccounts(req(f3, f3.ownerId, {}, {}, {status:'PENDING_APPROVAL',search:'PRESENCIAL'}))) as any;
    assert.equal(search.total,1);assert.equal(search.items[0].id,pending.body.id);assert.ok(search.items[0].requestedByName);
    const used = await context(); assert.equal(used.capacity.used,1);
    assert.equal(used.items.find((i:any)=>i.productId===p.id).code,'ACCOUNT_LIMIT_PER_CLIENT');
    await rejects(open(f3,p.id,c),'ACCOUNT_LIMIT_PER_CLIENT',409);
    await authorize(f3,'SUSPENDED');assert.deepEqual((await context()).items,[]);
  });

  await t.test('ciclo cliente/socio: alta independiente, comprobación previa, afiliación activa/finalizada y duplicados concurrentes', async () => {
    const f=await fixture('ciclo-independiente');await authorize(f,'GRANTED');const preparer=f.ownerId;await declare(f,preparer);const savings=await product(f,'CICLO-LIBRE') as any;
    const holder=await customer(f);
    assert.equal((await sql(f,'SELECT count(*)::int AS n FROM party_affiliations WHERE tenant_id=$1 AND client_id=$2',[f.tenantId,holder])).rows[0].n,0,'el alta del cliente no lo afilia');
    const memberProduct=await product(f,'CICLO-SOCIO',{requiresAffiliation:true,affiliationType:'MEMBER'}) as any;
    const context=()=>call(f,()=>accounts.openingContext(req(f,f.ownerId,{},{},{clientId:holder}))) as Promise<any>;
    const missing=await context();assert.equal(missing.items.find((i:any)=>i.productId===memberProduct.id).code,'ACCOUNT_AFFILIATION_REQUIRED');
    assert.equal(missing.items.find((i:any)=>i.productId===savings.id).eligible,true,'otros productos no inventan membresía');
    await rejects(open(f,memberProduct.id,holder,preparer),'ACCOUNT_AFFILIATION_REQUIRED',422);
    const first=await call(f,()=>accounts.createAffiliation(req(f,f.ownerId,{startedOn:'2026-01-01'},{clientId:holder}))) as any;
    assert.equal((await context()).items.find((i:any)=>i.productId===memberProduct.id).eligible,true);
    await call(f,()=>accounts.endAffiliation(req(f,f.ownerId,{endedOn:'2026-02-01',reason:'Baja sintética'},{clientId:holder,affiliationId:first.id})));
    assert.equal((await context()).items.find((i:any)=>i.productId===memberProduct.id).eligible,false);
    await rejects(open(f,memberProduct.id,holder,preparer),'ACCOUNT_AFFILIATION_REQUIRED',422);
    // El contrato no tiene PENDING/EXPIRED; no se inventan estados ni aprobaciones.
    await assert.rejects(sql(f,`INSERT INTO party_affiliations(tenant_id,client_id,affiliation_type,status,started_on,created_by) VALUES($1,$2,'MEMBER','PENDING','2026-03-01',$3)`,[f.tenantId,holder,f.ownerId]),/check constraint/);
    const race=await Promise.allSettled([1,2].map(()=>call(f,()=>accounts.createAffiliation(req(f,f.ownerId,{startedOn:'2026-03-01'},{clientId:holder})))));
    assert.equal(race.filter(r=>r.status==='fulfilled').length,1);assert.equal(race.filter(r=>r.status==='rejected').length,1);
    const rejected=race.find(r=>r.status==='rejected') as PromiseRejectedResult;assert.equal(rejected.reason.code,'ACCOUNT_AFFILIATION_ACTIVE');
    assert.equal((await sql(f,"SELECT count(*)::int AS n FROM party_affiliations WHERE tenant_id=$1 AND client_id=$2 AND status='ACTIVE'",[f.tenantId,holder])).rows[0].n,1);
    assert.equal((await sql(f,'SELECT count(*)::int AS n FROM customer_account_parties WHERE tenant_id=$1 AND client_id=$2',[f.tenantId,holder])).rows[0].n,0,'la afiliación nunca abre cuenta');
    const key=randomUUID();const requests=await Promise.all([1,2,3].map(()=>open(f,memberProduct.id,holder,preparer,key)));
    assert.equal(new Set(requests.map(r=>r.body.id)).size,1);assert.ok(requests.every(r=>r.body.accountNumber===null));
    await rejects(decide(f,'approveAccount',requests[0].body.id,preparer,requests[0].body.version),'ACCOUNT_SELF_APPROVAL_FORBIDDEN',403);
  });

  await t.test('numeración canónica compartida por productos, sucursales y actores sin crear series nuevas',async()=>{
    const f=await fixture('numeracion-independiente');await authorize(f,'GRANTED');const preparer=f.ownerId,approver=await member(f,'ciclo-aprobador');for(const actor of [preparer,approver])await declare(f,actor);const savings=await product(f,'SERIE-A') as any;
    const productB=await product(f,'SECUENCIA-COMPARTIDA') as any,holderA=await customer(f),holderB=await customer(f);
    const branch=randomUUID();await sql(f,`INSERT INTO branches(id,tenant_id,code,name,status,is_main,timezone,created_by,currency) VALUES($1,$2,'SEQ2','Sucursal secuencia','ACTIVE',false,'America/Santo_Domingo',$3,'DOP')`,[branch,f.tenantId,f.ownerId]);
    await sql(f,'UPDATE clients SET servicing_branch_id=$2 WHERE id=$1',[holderB,branch]);
    const contextB={...f,branchId:branch,branchContext:{...f.branchContext,branchId:branch}};
    const a=(await open(f,savings.id,holderA,preparer)).body;
    const b=(await open(contextB,productB.id,holderB,f.ownerId)).body;
    const result=await Promise.all([decide(f,'approveAccount',a.id,approver,a.version),decide(contextB,'approveAccount',b.id,approver,b.version)]);
    assert.equal(new Set(result.map(r=>r.accountNumber)).size,2);
    const issues=await sql(f,`SELECT module,count(*)::int AS n FROM commercial_numbering_issues WHERE tenant_id=$1 AND number=ANY($2::text[]) GROUP BY module`,[f.tenantId,result.map(r=>r.accountNumber)]);
    assert.equal(issues.rows.length,1);assert.equal(issues.rows[0].module,'ACCOUNT_SAVINGS');assert.equal(issues.rows[0].n,2);
    assert.equal(result[0].branchId===result[1].branchId,false);
  });

  await t.test('apertura: solicitud idempotente, titular elegible, aprobación independiente y número AHO', async () => {
    const holder = await customer(f);
    const key = randomUUID();
    const first = await open(f, savings.id, holder, preparer, key);
    assert.equal(first.status, 201);
    assert.equal(first.body.status, 'PENDING_APPROVAL');
    assert.equal(first.body.accountNumber, null);
    assert.equal(first.body.ledgerBalance, '0.00');
    assert.equal(first.body.monetaryOperations, 'CASH_DEPOSITS_WITHDRAWALS_TRANSFERS_AND_LOAN_PAYMENTS');
    const replay = await open(f, savings.id, holder, preparer, key);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.id, first.body.id);
    await rejects(call(f, () => accounts.requestAccount(req(f, preparer, { productId: savings.id, clientId: holder,
      reason: 'otra intención', idempotencyKey: key }))), 'IDEMPOTENCY_CONFLICT', 409);
    // Quien solicitó no decide, aunque sea OWNER; tampoco por la base.
    const own = await open(f, savings.id, holder, f.ownerId);
    await rejects(decide(f, 'approveAccount', own.body.id, f.ownerId, own.body.version), 'ACCOUNT_SELF_APPROVAL_FORBIDDEN', 403);
    await assert.rejects(sql(f, `UPDATE customer_accounts SET status='REJECTED', decided_by=requested_by, decided_at=now(),
      version=version+1 WHERE id=$1`, [own.body.id]), /ACCOUNT_SELF_APPROVAL_FORBIDDEN/);
    const approved = await decide(f, 'approveAccount', first.body.id, approver, first.body.version);
    assert.equal(approved.status, 'ACTIVE');
    assert.equal(approved.accountNumber, `AHO-${year4}-000001`);
    assert.deepEqual(approved.events.map((e: any) => e.eventType), ['REQUESTED', 'APPROVED']);
    await rejects(decide(f, 'approveAccount', first.body.id, approver, approved.version), 'ACCOUNT_NOT_PENDING', 409);
    // Rechazo: sin número ni consumo; la siguiente aprobación continúa en 000002.
    const rejected = await decide(f, 'rejectAccount', own.body.id, approver, own.body.version);
    assert.equal(rejected.status, 'REJECTED');
    assert.equal(rejected.accountNumber, null);
    const third = await open(f, savings.id, holder, preparer);
    assert.equal((await decide(f, 'approveAccount', third.body.id, approver, third.body.version)).accountNumber, `AHO-${year4}-000002`);
  });

  await t.test('titular: aprobado, vigente, del tenant y de la sucursal visible', async () => {
    const pending = await customer(f, { status: 'PENDING_APPROVAL' });
    await rejects(open(f, savings.id, pending), 'ACCOUNT_HOLDER_NOT_ELIGIBLE', 422);
    const archived = await customer(f, { status: 'REJECTED', archived: true });
    await rejects(open(f, savings.id, archived), 'ACCOUNT_HOLDER_NOT_ELIGIBLE', 422);
    const other = await fixture('otro-titular');
    const foreign = await customer(other);
    await rejects(open(f, savings.id, foreign), 'CLIENT_NOT_FOUND', 404);
    await assert.rejects(sql(f, `INSERT INTO customer_account_parties(tenant_id,account_id,client_id,role,created_by)
      SELECT tenant_id,id,$2,'AUTHORIZED_SIGNER',$3 FROM customer_accounts WHERE tenant_id=$1 LIMIT 1`,
    [f.tenantId, await customer(f), f.ownerId]), /customer_account_parties_role_check|ACCOUNT_HOLDER_LOCKED/);
  });

  await t.test('requisitos del producto: afiliación y perfil de cumplimiento revisado por otra persona', async () => {
    const member = await product(f, 'AHO-SOCIOS', { requiresAffiliation: true, affiliationType: 'MEMBER',
      minDueDiligenceLevel: 'STANDARD' }) as any;
    const holder = await customer(f);
    await rejects(open(f, member.id, holder), 'ACCOUNT_AFFILIATION_REQUIRED', 422);
    const affiliation = await call(f, () => accounts.createAffiliation(req(f, f.ownerId,
      { memberReference: 'SOCIO-77', startedOn: '2026-01-01' }, { clientId: holder }))) as any;
    await rejects(call(f, () => accounts.createAffiliation(req(f, f.ownerId, { startedOn: '2026-02-01' }, { clientId: holder }))),
      'ACCOUNT_AFFILIATION_ACTIVE', 409);
    await rejects(open(f, member.id, holder), 'ACCOUNT_COMPLIANCE_REQUIRED', 422);
    const profileBody = { nationality: 'DO', residenceCountry: 'DO', pepStatus: 'NOT_PEP', economicActivity: 'Comercio',
      sourceOfFunds: 'BUSINESS', expectedMonthlyBand: 'UP_TO_100K', riskRating: 'LOW', dueDiligenceLevel: 'STANDARD',
      nextReviewOn: '2030-01-01' };
    const prepared = await call(f, () => compliance.prepareComplianceProfile(req(f, preparer, profileBody, { clientId: holder }))) as any;
    assert.equal(prepared.state, 'PENDING_REVIEW');
    await rejects(call(f, () => compliance.reviewComplianceProfile(req(f, preparer, { decision: 'APPROVED', reason: 'Revisión propia' },
      { clientId: holder, profileId: prepared.current.id }))), 'CLIENT_COMPLIANCE_SELF_REVIEW', 403);
    await assert.rejects(sql(f, `INSERT INTO client_compliance_reviews(tenant_id,profile_id,decision,reason,reviewed_by)
      VALUES($1,$2,'APPROVED','Directo',$3)`, [f.tenantId, prepared.current.id, preparer]), /CLIENT_COMPLIANCE_SELF_REVIEW/);
    await rejects(open(f, member.id, holder), 'ACCOUNT_COMPLIANCE_REQUIRED', 422);
    const reviewed = await call(f, () => compliance.reviewComplianceProfile(req(f, approver, { decision: 'APPROVED', reason: 'Revisado' },
      { clientId: holder, profileId: prepared.current.id }))) as any;
    assert.equal(reviewed.state, 'CURRENT');
    const opened = await open(f, member.id, holder, preparer);
    assert.equal(opened.status, 201);
    await assert.rejects(sql(f, 'UPDATE client_compliance_profiles SET risk_rating=$2 WHERE id=$1', [prepared.current.id, 'HIGH']),
      /ACCOUNT_HISTORY_IMMUTABLE/);
    // Un nivel inferior al mínimo o un perfil vencido no cumplen.
    const weak = await customer(f);
    await call(f, () => accounts.createAffiliation(req(f, f.ownerId, { startedOn: '2026-01-01' }, { clientId: weak })));
    const low = await call(f, () => compliance.prepareComplianceProfile(req(f, preparer,
      { ...profileBody, dueDiligenceLevel: 'SIMPLIFIED' }, { clientId: weak }))) as any;
    await call(f, () => compliance.reviewComplianceProfile(req(f, approver, { decision: 'APPROVED', reason: 'Revisado sin observaciones' },
      { clientId: weak, profileId: low.current.id })));
    await rejects(open(f, member.id, weak), 'ACCOUNT_COMPLIANCE_REQUIRED', 422);
    await assert.rejects(compliance.prepareComplianceProfile(req(f, preparer, { ...profileBody, pepStatus: 'PEP' }, { clientId: weak })),
      /debida diligencia reforzada/);
    const ended = await call(f, () => accounts.endAffiliation(req(f, f.ownerId, { endedOn: '2026-06-01', reason: 'Salida' },
      { clientId: holder, affiliationId: affiliation.id }))) as any;
    assert.equal(ended.status, 'ENDED');
    await assert.rejects(sql(f, `UPDATE party_affiliations SET status='ACTIVE' WHERE id=$1`, [affiliation.id]), /ACCOUNT_HISTORY_IMMUTABLE/);
  });

  await t.test('documento de identidad exigido por el producto', async () => {
    const strict = await product(f, 'AHO-DOC', { requiresIdentityDocument: true }) as any;
    await rejects(open(f, strict.id, await customer(f)), 'ACCOUNT_IDENTITY_DOCUMENT_REQUIRED', 422);
  });

  await t.test('numeración: concurrencia sin duplicados, rollback sin consumo, número sellado y familias independientes', async () => {
    const holder = await customer(f);
    const others = new Map<string, string>((await call(f, () => numbering.list(req(f, f.ownerId))) as any).items
      .map((item: any) => [item.module, item.nextNumber]));
    const pending = [];
    for (let i = 0; i < 20; i++) pending.push((await open(f, savings.id, holder, preparer)).body);
    const before = (await sql(f, `SELECT count(*)::int AS n FROM commercial_numbering_issues WHERE tenant_id=$1 AND module='ACCOUNT_SAVINGS'`,
      [f.tenantId])).rows[0].n;
    const results = await Promise.all(pending.map(account => decide(f, 'approveAccount', account.id, approver, account.version)));
    const numbers = results.map(r => r.accountNumber).sort();
    assert.equal(new Set(numbers).size, 20);
    const ordinals = numbers.map(n => Number(n.slice(-6))).sort((a, b) => a - b);
    assert.deepEqual(ordinals, Array.from({ length: 20 }, (_, i) => ordinals[0] + i), 'consecutivos sin huecos');
    const after = (await sql(f, `SELECT count(*)::int AS n FROM commercial_numbering_issues WHERE tenant_id=$1 AND module='ACCOUNT_SAVINGS'`,
      [f.tenantId])).rows[0].n;
    assert.equal(after - before, 20);
    // Rollback: una reserva dentro de una transacción revertida no consume número.
    const preview = async () => (await call(f, () => numbering.list(req(f, f.ownerId))) as any).items
      .find((item: any) => item.module === 'ACCOUNT_SAVINGS').nextNumber;
    const expected = await preview();
    await assert.rejects(call(f, () => withTenant(f.tenantId, async c => {
      assert.match(await engine.allocateCommercialNumber(c, f.tenantId, 'ACCOUNT_SAVINGS', `${year4}-06-01`), /^AHO-/);
      throw new Error('ROLLBACK_SINTETICO');
    })), /ROLLBACK_SINTETICO/);
    assert.equal(await preview(), expected);
    assert.equal(await preview(), expected, 'la vista previa no consume');
    await assert.rejects(sql(f, 'UPDATE customer_accounts SET account_number=$2, version=version+1 WHERE id=$1',
      [results[0].id, 'AHO-OTRO']), /ACCOUNT_NUMBER_SEALED/);
    await assert.rejects(sql(f, 'DELETE FROM customer_accounts WHERE id=$1', [results[0].id]), /ACCOUNT_HISTORY_IMMUTABLE/);
    await assert.rejects(sql(f, 'TRUNCATE customer_account_status_events'), /ACCOUNT_HISTORY_IMMUTABLE/);
    // Otras series no se tocan: CJ, EG, PRE, REC siguen igual y las familias reservadas en su inicio.
    const items = (await call(f, () => numbering.list(req(f, f.ownerId))) as any).items;
    for (const module of ['CASH_INCOME', 'CASH_EGRESS', 'LOANS', 'RECEIPTS']) {
      assert.equal(items.find((item: any) => item.module === module).nextNumber, others.get(module), module);
    }
    for (const module of ['ACCOUNT_BALANCE', 'ACCOUNT_TERM']) {
      assert.match(items.find((item: any) => item.module === module).nextNumber, /-000001$/);
    }
    assert.equal(items.find((item: any) => item.module === 'ACCOUNT_CURRENT').nextNumber, 'CTE-00000001');
    assert.equal(items.find((item: any) => item.module === 'ACCOUNT_INTERNAL').nextNumber, 'INT-000001');
  });

  await t.test('formato configurable en Numeraciones afecta solo emisiones futuras', async () => {
    const config = (await call(f, () => numbering.list(req(f, f.ownerId))) as any).items.find((i: any) => i.module === 'ACCOUNT_SAVINGS');
    await call(f, () => numbering.update(req(f, f.ownerId, { module: 'ACCOUNT_SAVINGS', template: 'CTA-{SEQ:5}', reset: 'NONE',
      revision: config.revision })));
    const holder = await customer(f);
    const account = (await open(f, savings.id, holder, preparer)).body;
    const active = await decide(f, 'approveAccount', account.id, approver, account.version);
    assert.equal(active.accountNumber, 'CTA-00001');
    const older = await sql(f, `SELECT count(*)::int AS n FROM customer_accounts WHERE tenant_id=$1 AND account_number LIKE 'AHO-%'`, [f.tenantId]);
    assert.ok(older.rows[0].n >= 22, 'los números anteriores no se renumeran');
  });

  await t.test('estados, restricciones, versión optimista y estado terminal', async () => {
    const holder = await customer(f);
    const requested = (await open(f, savings.id, holder, preparer)).body;
    let account = await decide(f, 'approveAccount', requested.id, approver, requested.version);
    await rejects(decide(f, 'reactivateAccount', account.id, f.ownerId, account.version), 'ACCOUNT_STATUS_TRANSITION_INVALID', 409);
    await rejects(decide(f, 'suspendAccount', account.id, f.ownerId, account.version - 1), 'ACCOUNT_VERSION_CONFLICT', 409);
    account = await decide(f, 'suspendAccount', account.id, f.ownerId, account.version);
    assert.equal(account.status, 'SUSPENDED');
    account = await call(f, () => accounts.restrictAccount(req(f, f.ownerId, { version: account.version, restriction: 'NO_DEBITS',
      reason: 'Orden sintética' }, { accountId: account.id }))) as any;
    assert.equal(account.restriction, 'NO_DEBITS');
    account = await decide(f, 'reactivateAccount', account.id, f.ownerId, account.version);
    account = await decide(f, 'closeAccount', account.id, f.ownerId, account.version);
    assert.equal(account.status, 'CLOSED');
    assert.equal(account.ledgerBalance, '0.00');
    await rejects(decide(f, 'suspendAccount', account.id, f.ownerId, account.version), 'ACCOUNT_STATUS_TRANSITION_INVALID', 409);
    await assert.rejects(sql(f, `UPDATE customer_accounts SET status='ACTIVE', version=version+1 WHERE id=$1`, [account.id]), /ACCOUNT_STATUS_TERMINAL/);
    assert.deepEqual(account.events.map((e: any) => e.eventType), ['REQUESTED', 'APPROVED', 'SUSPENDED', 'RESTRICTED', 'REACTIVATED', 'CLOSED']);
  });

  await t.test('límite de cuentas por cliente; un rechazo libera el cupo', async () => {
    const single = await product(f, 'AHO-UNA', { maxAccountsPerClient: 1 }) as any;
    const holder = await customer(f);
    const first = (await open(f, single.id, holder, preparer)).body;
    await rejects(open(f, single.id, holder, preparer), 'ACCOUNT_LIMIT_PER_CLIENT', 409);
    await decide(f, 'rejectAccount', first.id, approver, first.version);
    assert.equal((await open(f, single.id, holder, preparer)).status, 201);
  });

  await t.test('suspender o revocar la autorización bloquea aperturas; las cuentas existentes siguen legibles', async () => {
    const holder = await customer(f);
    const pending = (await open(f, savings.id, holder, preparer)).body;
    await authorize(f, 'SUSPENDED');
    await rejects(decide(f, 'approveAccount', pending.id, approver, pending.version), 'ACCOUNT_AUTHORIZATION_REQUIRED', 409);
    await rejects(open(f, savings.id, holder, preparer), 'ACCOUNT_AUTHORIZATION_REQUIRED', 409);
    const list = await call(f, () => accounts.listAccounts(req(f, f.ownerId))) as any;
    assert.ok(list.total > 0);
    await authorize(f, 'REINSTATED');
    assert.equal((await decide(f, 'approveAccount', pending.id, approver, pending.version)).status, 'ACTIVE');
  });

  await t.test('aislamiento entre empresas y alcance de sucursal', async () => {
    const other = await fixture('aislada');
    const list = await call(other, () => accounts.listAccounts(req(other, other.ownerId))) as any;
    assert.equal(list.total, 0);
    const mine = (await sql(f, 'SELECT id FROM customer_accounts WHERE tenant_id=$1 LIMIT 1', [f.tenantId])).rows[0].id;
    await rejects(call(other, () => accounts.accountDetail(req(other, other.ownerId, {}, { accountId: mine }))), 'ACCOUNT_NOT_FOUND', 404);
    const branch = randomUUID();
    await sql(f, `INSERT INTO branches(id,tenant_id,code,name,status,is_main,timezone,created_by,currency)
      VALUES($1,$2,'NORTE','Norte','ACTIVE',false,'America/Santo_Domingo',$3,'DOP')`, [branch, f.tenantId, f.ownerId]);
    const scoped = { ...f, branchContext: { ...f.branchContext, mode: 'BRANCH' as const, branchId: branch, canViewAll: false,
      allowedBranchIds: [branch] } };
    const visible = await withBranch(scoped, () => accounts.listAccounts(req(scoped, f.ownerId))) as any;
    assert.equal(visible.total, 0, 'una sucursal no ve las cuentas de otra');
  });

  await t.test('ciclo de vida del cliente: cuentas, afiliaciones y perfiles impiden anonimizar o purgar', async () => {
    const holder = (await sql(f, `SELECT client_id FROM customer_account_parties WHERE tenant_id=$1 LIMIT 1`, [f.tenantId])).rows[0].client_id;
    let payload: any;
    const res = { status() { return this; }, json(body: unknown) { payload = body; } } as never;
    await call(f, () => lifecycle.getClientLifecycle(req(f, f.ownerId, {}, { id: holder }), res, (error?: unknown) => { if (error) throw error; }));
    assert.ok(payload.dependencies.customerAccounts > 0, JSON.stringify(payload.dependencies));
    assert.ok(payload.destructiveReasons.includes('Tiene cuentas de clientes o solicitudes de apertura.'));
    assert.equal(payload.canAnonymize, false);
    const { evaluateClientLifecycle } = await import('../src/modules/customers/client-lifecycle.rules.js');
    const evaluation = evaluateClientLifecycle({ approvalStatus: 'REJECTED', isArchived: true, isAnonymized: false,
      retentionElapsed: true, retentionUntil: '2020-01-01', dependencies: { loans: 0, payments: 0, contracts: 0,
        identityDocuments: 0, collectionActions: 0, paymentPromises: 0, paymentAgreements: 0, guarantors: 0,
        collateralAssets: 0, customerAccounts: 1, affiliations: 0, complianceProfiles: 0 } });
    assert.equal(evaluation.canAnonymize, false);
    assert.equal(evaluation.canPurge, false);
  });

  await t.test('nomenclatura por empresa sin efecto en códigos ni auditoría', async () => {
    const updated = await call(f, () => accounts.updateTerminology(req(f, f.ownerId,
      { labels: { 'client.singular': 'Socio', 'holder.singular': 'Asociado' } }))) as any;
    assert.equal(updated.labels['client.singular'], 'Socio');
    assert.equal(updated.labels['account.singular'], 'Cuenta');
    await assert.rejects(accounts.updateTerminology(req(f, f.ownerId, { labels: { 'client.singular': '<b>x</b>' } })), /marcado/);
    const other = await fixture('terminologia');
    const defaults = await call(other, () => accounts.terminology(req(other, other.ownerId))) as any;
    assert.equal(defaults.labels['client.singular'], 'Cliente');
    const events = await sql(f, `SELECT action FROM audit_logs WHERE tenant_id=$1 AND entity_type='customer-account' LIMIT 1`, [f.tenantId]);
    assert.match(events.rows[0].action, /^ACCOUNT_/, 'la auditoría conserva códigos técnicos');
  });

  await t.test('retención: la purga de 24 meses conserva la auditoría de cuentas y cumplimiento', async () => {
    const old = `now() - interval '30 months'`;
    await sql(f, `INSERT INTO audit_logs(tenant_id,user_id,action,entity_type,entity_id,metadata,created_at) VALUES
      ($1,$2,'ACCOUNT_OPENING_APPROVED','customer-account',$3,'{}',${old}),
      ($1,$2,'CLIENT_COMPLIANCE_PROFILE_PREPARED','client-compliance',$3,'{}',${old}),
      ($1,$2,'ACCOUNT_PRODUCT_CREATED','account-product',$3,'{}',${old}),
      ($1,$2,'CLIENT_UPDATED','client',$3,'{}',${old})`, [f.tenantId, f.ownerId, randomUUID()]);
    await sql(f, 'SELECT audit_purge_expired_147($1)', [f.tenantId]);
    const kept = await sql(f, `SELECT action FROM audit_logs WHERE tenant_id=$1 AND created_at < now() - interval '29 months'
      ORDER BY action`, [f.tenantId]);
    assert.deepEqual(kept.rows.map(r => r.action), ['ACCOUNT_OPENING_APPROVED', 'ACCOUNT_PRODUCT_CREATED', 'CLIENT_COMPLIANCE_PROFILE_PREPARED']);
  });
  await t.test('185 socios: serie canónica global, formato con sucursal, recibo concurrente e historia no reutilizable',async()=>{
    const f=await fixture('socios185'), one=await customer(f),two=await customer(f),three=await customer(f);
    const branch=randomUUID();
    await sql(f,`INSERT INTO branches(id,tenant_id,code,name,status,is_main,timezone,created_by,currency) VALUES($1,$2,'NORTE','Norte','ACTIVE',false,'America/Santo_Domingo',$3,'DOP')`,[branch,f.tenantId,f.ownerId]);
    await sql(f,'UPDATE clients SET servicing_branch_id=$3 WHERE tenant_id=$1 AND id=$2',[f.tenantId,two,branch]);
    await call(f,()=>numbering.update(req(f,f.ownerId,{module:'MEMBERS',template:'SOC-{YYYY}-{BRANCH}-{SEQ:6}',reset:'NONE',revision:0})));
    const key=randomUUID(),body={startedOn:'2026-01-01',idempotencyKey:key};
    const registration=await Promise.all([call(f,()=>accounts.createAffiliation(req(f,f.ownerId,body,{clientId:one}))),call(f,()=>accounts.createAffiliation(req(f,f.ownerId,body,{clientId:one})))]);
    assert.equal(registration[0].id,registration[1].id);assert.match(registration[0].memberReference,/^SOC-[0-9]{4}-[A-Z0-9_-]+-000001$/);
    await rejects(call(f,()=>accounts.createAffiliation(req(f,f.ownerId,{...body,startedOn:'2026-02-01'},{clientId:one}))),'MEMBER_REGISTRATION_KEY_REUSED',409);
    const next=await call(f,()=>accounts.createAffiliation(req(f,f.ownerId,{startedOn:'2026-01-01'},{clientId:two})));
    assert.match(next.memberReference,/-NORTE-000002$/);
    assert.equal((await sql(f,`SELECT count(*)::int AS n FROM commercial_numbering_issues WHERE tenant_id=$1 AND module='MEMBERS'`,[f.tenantId])).rows[0].n,2);
    assert.equal((await sql(f,`SELECT count(*)::int AS n FROM commercial_numbering_issues WHERE tenant_id=$1 AND module='ACCOUNT_SAVINGS'`,[f.tenantId])).rows[0].n,0);
    await call(f,()=>accounts.endAffiliation(req(f,f.ownerId,{endedOn:'2026-02-01',reason:'Baja documentada'},{clientId:one,affiliationId:registration[0].id})));
    assert.equal((await call(f,()=>accounts.createAffiliation(req(f,f.ownerId,body,{clientId:one})))).id,registration[0].id,'replay no reactiva una afiliación finalizada');
    await assert.rejects(call(f,()=>accounts.createAffiliation(req(f,f.ownerId,{startedOn:'2026-01-01',memberReference:registration[0].memberReference},{clientId:three}))),/MEMBER_REFERENCE_USED/);
    await rejects(call(f,()=>accounts.createAffiliation(req(f,f.officerId,{startedOn:'2026-01-01',memberReference:'MANUAL'},{clientId:three},{},['accounts.manage','clients.view'],'CUSTOM'))),'MEMBER_REFERENCE_MANAGED',403);
    const parallelClients=await Promise.all([customer(f),customer(f),customer(f)]);
    const parallelActor=await member(f,'registrador-socios');
    const concurrentMembers=await Promise.all(parallelClients.map((id,index)=>call(f,()=>accounts.createAffiliation(req(f,index%2?parallelActor:f.ownerId,{startedOn:'2026-01-01',idempotencyKey:randomUUID()},{clientId:id})))));
    assert.equal(new Set(concurrentMembers.map(row=>row.memberReference)).size,3);
    assert.deepEqual(concurrentMembers.map(row=>row.memberReference.slice(-6)).sort(),['000003','000004','000005']);
    const catalog=await call(f,()=>numbering.list(req(f,f.ownerId))) as any;
    const entry=catalog.items.find((item:any)=>item.module==='MEMBERS');
    await call(f,()=>numbering.update(req(f,f.ownerId,{module:'MEMBERS',template:'NUEVO-{YYYY}-{SEQ:5}',reset:'YEARLY',revision:entry.revision})));
    const firstYear=await call(f,()=>withTenant(f.tenantId,c=>engine.allocateCommercialNumber(c,f.tenantId,'MEMBERS','2040-01-01')));
    const secondYear=await call(f,()=>withTenant(f.tenantId,c=>engine.allocateCommercialNumber(c,f.tenantId,'MEMBERS','2041-01-01')));
    assert.equal(firstYear,'NUEVO-2040-00001');assert.equal(secondYear,'NUEVO-2041-00001');
    assert.equal((await sql(f,'SELECT member_reference FROM party_affiliations WHERE id=$1',[registration[0].id])).rows[0].member_reference,registration[0].memberReference);
    assert.equal((await sql(f,`SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND action='ACCOUNT_AFFILIATION_CREATED'`,[f.tenantId])).rows[0].n,5);
  });
  await t.test('bandeja de cumplimiento: OWNER ve preparación ajena, revisores reales, aislamiento y desaparición tras decisión',async()=>{
    const f=await fixture('bandeja'),holder=await customer(f),preparer=await member(f,'preparador-bandeja');
    await declare(f,f.ownerId);
    const prepared=await call(f,()=>compliance.prepareComplianceProfile(req(f,preparer,{nationality:'DO',residenceCountry:'DO',pepStatus:'NOT_PEP',economicActivity:'Comercio',sourceOfFunds:'BUSINESS',expectedMonthlyBand:'UP_TO_100K',riskRating:'MEDIUM',dueDiligenceLevel:'STANDARD',notes:'Evaluación sintética documentada de origen y condición PEP.',nextReviewOn:'2030-01-01'},{clientId:holder}))) as any;
    const queue=await call(f,()=>compliance.complianceReviewQueue(req(f,f.ownerId,{}, {},{search:'Juan'})));
    assert.equal(queue.total,1);assert.equal(queue.items[0].preparedByMe,false);
    const view=await call(f,()=>compliance.complianceProfile(req(f,f.ownerId,{}, {clientId:holder}))) as any;
    assert.equal(view.clientName,'Juan Pérez');assert.equal(view.canReviewLatest,true);assert.ok(view.reviewers.some((r:any)=>r.id===f.ownerId));assert.ok(!view.reviewers.some((r:any)=>r.id===preparer));
    const self=await call(f,()=>compliance.complianceProfile(req(f,preparer,{}, {clientId:holder}))) as any;assert.equal(self.canReviewLatest,false);assert.equal(self.reviewBlockReason,'PREPARER');
    const other=await fixture('bandeja-aislada');assert.equal((await call(other,()=>compliance.complianceReviewQueue(req(other,other.ownerId)))).total,0);
    await call(f,()=>compliance.reviewComplianceProfile(req(f,f.ownerId,{decision:'APPROVED',reason:'Revisión independiente documentada'},{clientId:holder,profileId:prepared.current.id})));
    assert.equal((await call(f,()=>compliance.complianceReviewQueue(req(f,f.ownerId)))).total,0);
  });

  await t.test('cupo tenant: reservas, múltiples cuentas por cliente, concurrencia, rechazo, cierre y downgrade', async () => {
    const {devSimulation}=await import('../src/modules/subscriptions/dev-subscription.service.js');
    const cap=await fixture('cupo');
    await authorize(cap, 'GRANTED');
    const maker=await member(cap,'maker-cap'), checker=await member(cap,'checker-cap');
    for(const actor of [cap.ownerId,maker,checker])await declare(cap,actor);
    const prod=await product(cap,'CAP',{maxAccountsPerClient:null}) as any;
    const holder=await customer(cap);
    const simulation=devSimulation(cap.tenantId)!;
    simulation.limits.clients=2;
    const first=await open(cap,prod.id,holder,maker);
    const results=await Promise.allSettled([open(cap,prod.id,holder,maker),open(cap,prod.id,holder,maker)]);
    assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
    assert.equal((results.find(x=>x.status==='rejected') as PromiseRejectedResult).reason.code,'ACCOUNT_CAPACITY_REACHED');
    let view=await call(cap,()=>accounts.availability(req(cap,cap.ownerId))) as any;
    assert.deepEqual(view.capacity,{used:2,limit:2,remaining:0,canRequest:false});
    // An already reserved slot can be activated at the exact limit.
    const active=await decide(cap,'approveAccount',first.body.id,checker,first.body.version);
    simulation.limits.clients=1;
    const pending=(results.find(x=>x.status==='fulfilled') as PromiseFulfilledResult<any>).value.body;
    await rejects(decide(cap,'approveAccount',pending.id,checker,pending.version),'ACCOUNT_CAPACITY_REACHED',409);
    await decide(cap,'rejectAccount',pending.id,checker,pending.version);
    await call(cap,()=>accounts.closeAccount(req(cap,cap.ownerId,{version:active.version,reason:'Cierre definitivo sin fondos'}, {accountId:active.id})));
    view=await call(cap,()=>accounts.availability(req(cap,cap.ownerId))) as any;
    assert.deepEqual(view.capacity,{used:0,limit:1,remaining:1,canRequest:true});
    await open(cap,prod.id,holder,maker);
    simulation.limits.clients=3;
    await open(cap,prod.id,holder,maker);
    assert.equal((await call(cap,()=>accounts.availability(req(cap,cap.ownerId))) as any).capacity.used,2);
  });

});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import type { Request, RequestHandler, Response } from 'express';
import { closeDatabase } from '../src/core/database/database.js';
import { getClients, getClientById, getClientDocumentAvailability, getClientsByIdApprovalHistory } from '../src/modules/customers/customers.service.js';
import { getClientDocuments, getClientDocumentContent } from '../src/modules/documents/documents.service.js';
import { entityTimeline } from '../src/modules/timeline/timeline.service.js';
import { download } from '../src/modules/exports/exports.service.js';
import { insertAssignment } from '../src/modules/business-officers/business-officers.repository.js';
import { seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { runWithClientActor } from '../src/core/security/client-access.js';
import type { AuthenticatedRequest } from '../src/shared/types.js';

// PostgreSQL real; fixtures sintéticos. No se simulan las consultas ni RLS.
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
function request(f: CashFixture, permissions = ['*'], query = {}, params = {}): Request {
  return { auth: { tenantId: f.tenantId, userId: permissions.includes('*') ? f.ownerId : f.officerId,
    role: permissions.includes('*') ? 'OWNER' : 'CUSTOM', roleCode: 'CUSTOM',
    isTenantOwner: permissions.includes('*'), permissions },
    branchContext: f.branchContext, query, params } as unknown as Request;
}
async function call<T>(handler: RequestHandler, req: Request): Promise<T> {
  return new Promise((resolve, reject) => {
    const res = { json: resolve, status: () => res } as unknown as Response;
    void runWithClientActor((req as AuthenticatedRequest).auth, () => handler(req, res, reject));
  });
}
async function responseOf(handler: RequestHandler, req: Request) {
  return new Promise<{status:number;body:unknown}>((resolve,reject)=>{
    let status=200;
    const res={status:(code:number)=>{status=code;return res;},json:(body:unknown)=>resolve({status,body})} as unknown as Response;
    void runWithClientActor((req as AuthenticatedRequest).auth, () => handler(req,res,reject));
  });
}
type Page = { items: { id: string; loanCount: number; activeCreditByCurrency: { amount: number }[] }[];
  pagination: { total: number; totalPages: number } };
const assigned = ['clients.view', 'clients.create', 'loans.view', 'portfolio.assigned', 'clients.scope.portfolio'];

test('expediente crediticio: búsqueda, privacidad y duplicados en PostgreSQL', { skip: !enabled }, async (t) => {
  const pool = new pg.Pool({ connectionString: process.env.APP_TEST_DATABASE_URL ?? process.env.DATABASE_URL });
  const db = await pool.connect();
  const fixtures: CashFixture[] = [];
  try {
    const f = await seedCashTenant(db, { label: 'customer-credit-file' }); fixtures.push(f);
    for (const userId of [f.officerId,f.cashierId]) {
      await insertAssignment(db,{tenantId:f.tenantId,officerUserId:userId,reason:'Fixture de cartera',
        effectiveFrom:null,effectiveUntil:null,assignedBy:f.ownerId});
    }
    const customer = randomUUID(); const hidden = randomUUID();
    const insertClient = async (id: string, doc: string, country: string | null, officer: string, code: string) => {
      await db.query(`INSERT INTO clients (id,tenant_id,client_code,first_name,last_name,phone,
        document_type,document_number,issuing_country,created_by,status,approval_status,assigned_to,
        policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
        VALUES ($1,$2,$3,'Sintético','Cliente','8095550101',$4,$5,$6,$7,'ACTIVE','APPROVED',$8,$9,'{}',$10,$10)`,
      [id,f.tenantId,code,country ? 'PASSPORT' : 'CEDULA',doc,country,f.ownerId,officer,f.policyVersionId,f.branchId]);
    };
    await insertClient(customer, '40200000001', null, f.officerId, 'CLI-CREDIT-001');
    await insertClient(hidden, '40200000002', null, f.cashierId, 'CLI-HIDDEN-002');
    const fileId = randomUUID();
    await db.query(`INSERT INTO stored_files (id,tenant_id,storage_key,original_name,mime_type,extension,
      byte_size,sha256,malware_scan_status,created_by)
      VALUES ($1,$2,$3,'synthetic.pdf','application/pdf','pdf',100,repeat('a',64),'CLEAN',$4)`,
      [fileId,f.tenantId,`fixture-${fileId}`,f.ownerId]);
    await db.query(`INSERT INTO client_identity_documents (tenant_id,client_id,file_id,document_type,side,version,created_by)
      VALUES ($1,$2,$3,'CEDULA','FRONT',1,$4)`,[f.tenantId,customer,fileId,f.ownerId]);
    const loans: string[] = [];
    for (const [number, officer, amount] of [['CREDIT-VISIBLE',f.officerId,100],['CREDIT-HIDDEN',f.cashierId,900]] as const) {
      const loan = randomUUID(); loans.push(loan);
      await db.query(`INSERT INTO loans (id,tenant_id,client_id,loan_number,currency,principal,
        annual_interest_rate,installment_count,frequency,planned_first_payment_date,total_interest,total_payable,
        status,created_by,assigned_to,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,disbursement_date)
        VALUES ($1,$2,$3,$4,'DOP',$5,0,1,'MONTHLY',CURRENT_DATE+30,0,$5,'ACTIVE',$6,$7,$8,'{}',$9,$9,CURRENT_DATE)`,
      [loan,f.tenantId,customer,number,amount,f.ownerId,officer,f.policyVersionId,f.branchId]);
      await db.query(`INSERT INTO audit_logs (tenant_id,user_id,action,entity_type,entity_id,metadata)
        VALUES ($1,$2,'LOAN_CREATED','loan',$3,'{}')`,[f.tenantId,f.ownerId,loan]);
    }
    const list = (permissions: string[], q = '') => withBranch(f, () => call<Page>(getClients, request(f,permissions,{q})));
    await t.test('código del cliente: página y conteo coinciden', async () => {
      const page = await list(['*'], 'CLI-CREDIT-001');
      assert.equal(page.items.length,1); assert.equal(page.pagination.total,1);
    });
    await t.test('referencia de préstamo: página y conteo coinciden', async () => {
      const page = await list(assigned,'CREDIT-VISIBLE');
      assert.equal(page.items.length,1); assert.equal(page.pagination.total,1);
    });
    await t.test('saldo y conteo del directorio respetan cartera asignada', async () => {
      const page = await list(assigned); assert.equal(page.items.length,1);
      assert.equal(page.items[0]!.loanCount,1); assert.equal(page.items[0]!.activeCreditByCurrency[0]!.amount,100);
      const detail = await withBranch(f, () => call<Page['items'][number]>(getClientById, request(f,assigned,{}, {id:customer})));
      assert.equal(page.items[0]!.loanCount,detail.loanCount);
    });
    await t.test('owner conserva ambos préstamos y saldo sin cambiar cálculo', async () => {
      const page = await list(['*'],'CLI-CREDIT-001');
      assert.equal(page.items[0]!.loanCount,2); assert.equal(page.items[0]!.activeCreditByCurrency[0]!.amount,1000);
    });
    await t.test('referencia de préstamo ajeno no descubre al cliente compartido', async () => {
      const page = await list(assigned,'CREDIT-HIDDEN');
      assert.equal(page.items.length,0); assert.equal(page.pagination.total,0);
    });
    const lookup = (permissions: string[], doc: string, country?: string, excludeClientId?: string) => withBranch(f,
      () => call<{ available: boolean; existing: { id: string } | null }>(getClientDocumentAvailability,
        request(f,[...permissions, 'clients.sensitive.view'],{documentType: country ? 'PASSPORT' : 'CEDULA', documentNumber:doc, issuingCountry:country, excludeClientId})));
    await t.test('duplicado fuera de cartera bloquea sin revelar identidad', async () => {
      const result = await lookup(assigned,'402-0000000-2');
      assert.equal(result.available,false); assert.equal(result.existing,null);
    });
    await t.test('duplicado visible devuelve metadata mínima; editar excluye el propio ID', async () => {
      assert.equal((await lookup(assigned,'40200000001')).existing?.id,customer);
      assert.equal((await lookup(assigned,'40200000001',undefined,customer)).available,true);
    });
    const passport = randomUUID(); await insertClient(passport,'P123456','US',f.officerId,'CLI-PASSPORT');
    await t.test('pasaporte distingue país emisor igual que el índice único', async () => {
      assert.equal((await lookup(assigned,'P123456','DO')).available,true);
      assert.equal((await lookup(assigned,'P123456','US')).available,false);
    });
    await t.test('índices rechazan documento y email normalizados duplicados', async () => {
      await assert.rejects(insertClient(randomUUID(),'402-0000000-1',null,f.officerId,'CLI-DUPLICATE'), { code:'23505' });
      await db.query('UPDATE clients SET email=$2 WHERE id=$1',[customer,'synthetic@example.test']);
      await assert.rejects(db.query('UPDATE clients SET email=$2 WHERE id=$1',[hidden,' SYNTHETIC@EXAMPLE.TEST ']), {code:'23505'});
    });
    await t.test('historial del cliente filtra cada préstamo, no solo el cliente', async () => {
      const data = await withBranch(f, () => entityTimeline(request(f,assigned,{}, {entityKind:'CLIENT',entityId:customer})));
      assert.deepEqual(data.entries.filter(e=>e.kind==='AUDIT_CHANGE').map(e=>e.route),[`/prestamos/${loans[0]}`]);
    });
    await t.test('clients.view solo no concede historial detallado de préstamos', async () => {
      const data = await withBranch(f, () => entityTimeline(request(f,['clients.view'],{}, {entityKind:'CLIENT',entityId:customer})));
      assert.equal(data.entries.filter(e=>e.route?.startsWith('/prestamos/')).length,0);
      await assert.rejects(withBranch(f, () => entityTimeline(request(f,['clients.view'],{}, {entityKind:'LOAN',entityId:loans[0]}))), {status:403});
    });
    await t.test('el historial exige permiso documental y conserva documentos cuando está concedido', async () => {
      const restricted = await withBranch(f,()=>entityTimeline(request(f,assigned,{}, {entityKind:'CLIENT',entityId:customer})));
      assert.equal(restricted.entries.filter(e=>e.kind==='DOCUMENT').length,0);
      const allowed = await withBranch(f,()=>entityTimeline(request(f,[...assigned,'clients.documents.view'],{}, {entityKind:'CLIENT',entityId:customer})));
      assert.equal(allowed.entries.filter(e=>e.kind==='DOCUMENT').length,1);
    });
    await t.test('loans.view solo no concede acceso directo al expediente CLIENT', async () => {
      await assert.rejects(withBranch(f, () => entityTimeline(request(f,['loans.view'],{}, {entityKind:'CLIENT',entityId:customer}))), {status:403});
    });
    await t.test('export CLIENTS respeta cartera asignada y conserva enmascarado', async () => {
      let csv = '';
      const res = {setHeader:()=>{},send:(value:string)=>{csv=value;}} as unknown as Response;
      const req = request(f,[...assigned,'clients.export'],{}, {code:'CLIENTS'}) as AuthenticatedRequest;
      await withBranch(f, () => runWithClientActor(req.auth, () => download(req,res)));
      assert.match(csv,/CLI-CREDIT-001/); assert.doesNotMatch(csv,/CLI-HIDDEN-002/);
      assert.doesNotMatch(csv,/40200000001|synthetic@example.test/);
    });
    await db.query(`UPDATE clients SET is_archived=true,status='INACTIVE',approval_status='REJECTED',
      reviewed_by=$2,reviewed_at=CURRENT_TIMESTAMP,review_notes='Fixture de rechazo',archived_at=CURRENT_TIMESTAMP,
      archived_by=$2,archive_reason='Fixture de privacidad' WHERE id=$1`,[passport,f.ownerId]);
    await db.query(`INSERT INTO client_approval_events (tenant_id,client_id,new_status,action,reason,actor_id)
      VALUES ($1,$2,'REJECTED','REJECTED','Fixture de rechazo',$3)`,[f.tenantId,passport,f.ownerId]);
    const archivedDocument = randomUUID();
    await db.query(`INSERT INTO client_identity_documents (id,tenant_id,client_id,file_id,document_type,issuing_country,side,version,created_by)
      VALUES ($1,$2,$3,$4,'PASSPORT','US','FRONT',1,$5)`,[archivedDocument,f.tenantId,passport,fileId,f.ownerId]);
    await t.test('clients.view no habilita historial de clientes archivados', async () => {
      await assert.rejects(withBranch(f,()=>entityTimeline(request(f,assigned,{}, {entityKind:'CLIENT',entityId:passport}))), {status:404});
      const owner = await withBranch(f,()=>entityTimeline(request(f,['*'],{}, {entityKind:'CLIENT',entityId:passport})));
      assert.equal(owner.entityId,passport);
    });
    await t.test('clients.view no habilita exportación de clientes archivados', async () => {
      let csv=''; const res={setHeader:()=>{},send:(value:string)=>{csv=value;}} as unknown as Response;
      const req = request(f,[...assigned,'clients.export'],{}, {code:'CLIENTS'}) as AuthenticatedRequest;
      await withBranch(f, () => runWithClientActor(req.auth, () => download(req,res)));
      assert.doesNotMatch(csv,/CLI-PASSPORT/);
    });
    await t.test('duplicado archivado conserva bloqueo sin revelar expediente restringido', async () => {
      const result=await lookup(assigned,'P123456','US');
      assert.equal(result.available,false); assert.equal(result.existing,null);
      assert.equal((await lookup(['*'],'P123456','US')).existing?.id,passport);
    });
    await t.test('historial de aprobación archivado exige el mismo acceso que la ficha', async () => {
      const result = await withBranch(f,()=>responseOf(getClientsByIdApprovalHistory,request(f,assigned,{}, {id:passport})));
      assert.equal(result.status,404);
      const owner = await withBranch(f,()=>responseOf(getClientsByIdApprovalHistory,request(f,['*'],{}, {id:passport})));
      assert.equal(owner.status,200); assert.equal((owner.body as unknown[]).length,1);
    });
    await t.test('listado documental archivado exige el mismo acceso que la ficha', async () => {
      const result = await withBranch(f,()=>responseOf(getClientDocuments,request(f,[...assigned,'clients.documents.view'],{}, {clientId:passport})));
      assert.equal(result.status,404);
      const owner = await withBranch(f,()=>responseOf(getClientDocuments,request(f,['*'],{}, {clientId:passport})));
      assert.equal(owner.status,200); assert.equal((owner.body as unknown[]).length,1);
    });
    await t.test('contenido documental archivado se rechaza antes de lectura y audit de acceso', async () => {
      const before = await db.query(`SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND action='CLIENT_DOCUMENT_VIEWED'`,[f.tenantId]);
      const result = await withBranch(f,()=>responseOf(getClientDocumentContent,request(f,[...assigned,'clients.documents.view'],{}, {documentId:archivedDocument})));
      assert.equal(result.status,404);
      const after = await db.query(`SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND action='CLIENT_DOCUMENT_VIEWED'`,[f.tenantId]);
      assert.equal(after.rows[0].n,before.rows[0].n);
    });
    const other = await seedCashTenant(db, {label:'customer-credit-other'}); fixtures.push(other);
    await t.test('otro tenant no obtiene cliente, búsqueda, documento ni timeline', async () => {
      const page = await withBranch(other,()=>call<Page>(getClients,request(other,['*'],{q:'CLI-CREDIT-001'})));
      assert.equal(page.items.length,0); assert.equal(page.pagination.total,0);
      const doc = await withBranch(other,()=>call<{available:boolean}>(getClientDocumentAvailability,request(other,['*'],{documentType:'CEDULA',documentNumber:'40200000001'})));
      assert.equal(doc.available,true);
      await assert.rejects(withBranch(other,()=>entityTimeline(request(other,['*'],{}, {entityKind:'CLIENT',entityId:customer}))), {status:404});
    });
  } finally {
    for (const f of fixtures.reverse()) {
      await purgeTenant(db,f.tenantId);
      await db.query('DELETE FROM users WHERE id=ANY($1::uuid[])',[[f.ownerId,f.officerId,f.cashierId]]);
    }
    db.release(); await pool.end(); await closeDatabase();
  }
});

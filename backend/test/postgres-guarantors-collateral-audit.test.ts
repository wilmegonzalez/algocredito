import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import type { Request, RequestHandler, Response } from 'express';
import { runWithBranchContext } from '../src/core/database/branch-request-context.js';
import { closeDatabase } from '../src/core/database/database.js';
import * as service from '../src/modules/guarantees/guarantees.service.js';
import { evaluateLoanReadiness } from '../src/modules/loans/loan-readiness.service.js';
import { insertAssignment } from '../src/modules/business-officers/business-officers.repository.js';
import { removeStoredFile } from '../src/shared/secure-file-storage.js';
import { seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { purgeAsOwner } from './helpers/owner-cleanup.js';

const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const scoped = ['guarantees.view','guarantees.create','guarantees.validate','guarantees.archive','portfolio.assigned'];
function req(f: CashFixture, permissions: string[], params = {}, body: unknown = {}, headers: Record<string,string> = {}): Request {
  return {auth:{tenantId:f.tenantId,userId:permissions.includes('*') ? f.ownerId : f.officerId,
    role:'CUSTOM',roleCode:'CUSTOM',permissions},branchContext:f.branchContext,params,body,query:{},
    get:(name:string)=>headers[name.toLowerCase()]} as unknown as Request;
}
async function call(handler: RequestHandler, request: Request) {
  return new Promise<{status:number;body:any;headers:Record<string,string>}>((resolve,reject)=>{
    let status=200; const headers:Record<string,string>={};
    const res={status:(code:number)=>{status=code;return res;},
      setHeader:(key:string,value:string)=>{headers[key.toLowerCase()]=value;},
      json:(body:unknown)=>resolve({status,body,headers}),send:(body:unknown)=>resolve({status,body,headers})} as unknown as Response;
    void handler(request,res,reject);
  });
}

test('garantes/garantías: privacidad, integridad y lifecycle existente en PostgreSQL real', {skip:!enabled}, async t=>{
  const pool=new pg.Pool({connectionString:process.env.APP_TEST_DATABASE_URL ?? process.env.DATABASE_URL});
  const db=await pool.connect(); const fixtures:CashFixture[]=[];
  try {
    const f=await seedCashTenant(db,{label:'guarantees-audit'});fixtures.push(f);
    for(const user of [f.officerId,f.cashierId]) await insertAssignment(db,{tenantId:f.tenantId,
      officerUserId:user,reason:'Fixture de cartera',effectiveFrom:null,effectiveUntil:null,assignedBy:f.ownerId});
    const visible=randomUUID(), hidden=randomUUID();
    for(const [id,officer,doc] of [[visible,f.officerId,'40200000011'],[hidden,f.cashierId,'40200000012']]) {
      await db.query(`INSERT INTO clients (id,tenant_id,client_code,first_name,last_name,phone,document_type,
        document_number,created_by,status,approval_status,assigned_to,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
        VALUES ($1,$2,$3,'Cliente','Sintético','8095550101','CEDULA',$4,$5,'ACTIVE','APPROVED',$6,$7,'{}',$8,$8)`,
      [id,f.tenantId,`CLI-${id.slice(0, 8)}`,doc,f.ownerId,officer,f.policyVersionId,f.branchId]);
    }
    const loanVisible=randomUUID(),loanHidden=randomUUID(),loanShared=randomUUID();
    for(const [id,customer,officer] of [[loanVisible,visible,f.officerId],[loanHidden,hidden,f.cashierId],[loanShared,visible,f.cashierId]]) {
      await db.query(`INSERT INTO loans (id,tenant_id,client_id,loan_number,currency,principal,annual_interest_rate,
        installment_count,frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,assigned_to,
        policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
        VALUES ($1,$2,$3,$4,'DOP',100,0,1,'MONTHLY',CURRENT_DATE+30,0,100,'DRAFT',$5,$6,$7,'{}',$8,$8)`,
      [id,f.tenantId,customer,`PRE-${id.slice(0, 8)}`,f.ownerId,officer,f.policyVersionId,f.branchId]);
    }
    const invoke=(handler:RequestHandler,permissions:string[],params={},body:unknown={},headers:Record<string,string>={})=>
      withBranch(f,()=>call(handler,req(f,permissions,params,body,headers)));
    const guaBody=(documentNumber:string)=>({firstName:'Garante',lastName:'Sintético',documentType:'CEDULA',documentNumber,phone:'8095550102'});
    const colBody={assetType:'VEHICLE',description:'Bien sintético para pruebas',estimatedValue:100,ownerName:'Propietario sintético'};
    const gVisible=(await invoke(service.postGuarantor,['*'],{clientId:visible},guaBody('40200000111'))).body.id;
    const gHidden=(await invoke(service.postGuarantor,['*'],{clientId:hidden},guaBody('40200000112'))).body.id;
    const cVisible=(await invoke(service.postCollateral,['*'],{clientId:visible},colBody)).body.id;
    const cHidden=(await invoke(service.postCollateral,['*'],{clientId:hidden},colBody)).body.id;
    const linkBody={relationshipToClient:'Familiar',conditions:{evidence:'fixture'},requiredByProduct:true};
    const lg=(await invoke(service.postLoanGuarantor,['*'],{loanId:loanVisible,guarantorId:gVisible},linkBody)).body.id;
    await invoke(service.postLoanGuarantor,['*'],{loanId:loanHidden,guarantorId:gHidden},linkBody);
    const lc=(await invoke(service.postLoanCollateral,['*'],{loanId:loanVisible,collateralId:cVisible},{})).body.id;
    await invoke(service.postLoanCollateral,['*'],{loanId:loanHidden,collateralId:cHidden},{});
    const uploadHeaders=(target:string,type='GUARANTOR')=>({'x-guarantee-target-type':type,'x-guarantee-target-id':target,
      'x-document-type':'IDENTITY','x-document-title':'Evidencia sintética','x-original-file-name':'synthetic.pdf','content-type':'application/pdf'});
    const pdf=Buffer.from('%PDF-1.4\n% synthetic fixture\n%%EOF');
    const dVisible=(await invoke(service.postGuaranteeDocument,['*'],{},pdf,uploadHeaders(gVisible))).body.id;
    const dHidden=(await invoke(service.postGuaranteeDocument,['*'],{},pdf,uploadHeaders(gHidden))).body.id;
    const validation={status:'VALIDATED',notes:'Validación sintética explícita'};
    await t.test('garantías del expediente: devuelve bienes y garantes vinculados dentro de cartera', async () => {
      const own = await invoke(service.getClientGuarantees, scoped, { clientId: visible });
      assert.equal(own.status, 200);
      assert.deepEqual(new Set(own.body.items.map((item: { kind: string }) => item.kind)), new Set(['GUARANTOR', 'COLLATERAL']));
      assert.ok(own.body.items.every((item: { loanId: string }) => item.loanId === loanVisible));
      assert.equal((await invoke(service.getClientGuarantees, scoped, { clientId: hidden })).status, 404);
    });

    await t.test('lista permitida contiene el garante, el bien y su documento',async()=>{
      const result=await invoke(service.getLoanGuarantees,scoped,{loanId:loanVisible});
      assert.equal(result.status,200); assert.equal(result.body.guarantors[0].id,gVisible);
      assert.equal(result.body.collateral[0].id,cVisible);assert.equal(result.body.documents[0].id,dVisible);
    });
    await t.test('lista de préstamo fuera de cartera devuelve 404',async()=>{
      assert.equal((await invoke(service.getLoanGuarantees,scoped,{loanId:loanHidden})).status,404);
    });
    await t.test('selector, contacto y obligaciones respetan cliente, cartera y vigencia del vínculo', async () => {
      const created = await invoke(service.postGuarantor, scoped, { clientId: visible }, {
        ...guaBody('PASS-VISIBLE'), firstName: 'Recuperable', documentType: 'PASSPORT', issuingCountry: 'DO'
      });
      const id = created.body.id;
      assert.equal(created.status, 201);
      const read = (handler: RequestHandler, loanId: string, query: Request['query'], permissions = scoped) =>
        withBranch(f, () => call(handler, Object.assign(req(f, permissions, { loanId }), { query })));
      const options = () => read(service.getGuaranteeOptions, loanVisible, { kind: 'GUARANTOR', search: 'recuperable' });
      assert.deepEqual((await options()).body.items.map((row: { id: string }) => row.id), [id]);
      assert.equal((await read(service.getGuaranteeOptions, loanHidden, { kind: 'GUARANTOR' })).status, 404);
      assert.deepEqual((await read(service.getGuaranteeOptions, loanHidden, { kind: 'GUARANTOR', search: 'recuperable' }, ['*'])).body.items, []);
      assert.equal((await read(service.getGuaranteeObligations, loanVisible, { kind: 'GUARANTOR', targetId: id })).status, 404);
      const link = await invoke(service.postLoanGuarantor, scoped, { loanId: loanVisible, guarantorId: id }, linkBody);
      assert.equal(link.status, 201);
      assert.deepEqual((await options()).body.items, []);
      const contact = { phone: '8095550171', email: 'sintetico@example.test', address: 'Dirección sintética', occupation: 'Analista' };
      assert.equal((await invoke(service.patchGuarantorContact, scoped, { id }, contact)).status, 200);
      const persisted = (await invoke(service.getLoanGuarantees, scoped, { loanId: loanVisible })).body.guarantors
        .find((row: { id: string }) => row.id === id);
      assert.equal(persisted.email, contact.email);
      assert.equal(persisted.issuingCountry, 'DO');
      assert.equal(persisted.validationStatus, 'PENDING');
      assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE entity_id=$1 AND action='GUARANTOR_CONTACT_UPDATED' AND metadata='{}'", [id])).rows[0].n, 1);
      await invoke(service.postLoanGuarantor, ['*'], { loanId: loanShared, guarantorId: id }, linkBody);
      const obligations = { kind: 'GUARANTOR', targetId: id };
      assert.deepEqual((await read(service.getGuaranteeObligations, loanVisible, obligations)).body.items.map((row: { id: string }) => row.id), [loanVisible]);
      assert.equal((await read(service.getGuaranteeObligations, loanVisible, obligations, ['*'])).body.items.length, 2);
      assert.equal((await invoke(service.patchGuarantorContact, scoped, { id }, contact)).status, 404);
      for (const loanId of [loanVisible, loanShared]) {
        const row = (await invoke(service.getLoanGuarantees, ['*'], { loanId })).body.guarantors
          .find((row: { id: string }) => row.id === id);
        assert.equal((await invoke(service.postLoanGuarantorArchive, ['*'], { id: row.linkId }, { reason: 'Sustitución sintética' })).status, 200);
      }
      const history = (await read(service.getGuaranteeObligations, loanVisible, obligations)).body.items[0];
      assert.equal(history.isActive, false);
      assert.ok(history.archivedAt);
      assert.deepEqual((await options()).body.items, []);
    });
    for(const [name,handler,id] of [['garante',service.postGuarantorValidation,gHidden],['bien',service.postCollateralValidation,cHidden]] as const) {
      await t.test(`validar ${name} fuera de cartera se rechaza sin cambiar estado`,async()=>{
        assert.equal((await invoke(handler,scoped,{id},validation)).status,404);
        const table=name==='garante'?'guarantors':'collateral_assets';
        assert.equal((await db.query(`SELECT validation_status FROM ${table} WHERE id=$1`,[id])).rows[0].validation_status,'PENDING');
      });
    }
    await t.test('documento ajeno: no lectura ni auditoría de acceso exitosa',async()=>{
      const before=await db.query(`SELECT count(*)::int n FROM audit_logs WHERE tenant_id=$1 AND action='GUARANTEE_DOCUMENT_VIEWED'`,[f.tenantId]);
      assert.equal((await invoke(service.getGuaranteeDocumentContent,scoped,{id:dHidden})).status,404);
      const after=await db.query(`SELECT count(*)::int n FROM audit_logs WHERE tenant_id=$1 AND action='GUARANTEE_DOCUMENT_VIEWED'`,[f.tenantId]);
      assert.equal(after.rows[0].n,before.rows[0].n);
    });
    await t.test('documento ajeno: archivado bloqueado',async()=>{
      assert.equal((await invoke(service.postGuaranteeDocumentArchive,scoped,{id:dHidden},{reason:'Archivo sintético'})).status,404);
      assert.equal((await db.query('SELECT is_active FROM guarantee_documents WHERE id=$1',[dHidden])).rows[0].is_active,true);
    });
    await t.test('documento ajeno: carga bloqueada antes de crear metadata',async()=>{
      const before=await db.query('SELECT count(*)::int n FROM guarantee_documents WHERE guarantor_id=$1',[gHidden]);
      assert.equal((await invoke(service.postGuaranteeDocument,scoped,{},pdf,uploadHeaders(gHidden))).status,404);
      const after=await db.query('SELECT count(*)::int n FROM guarantee_documents WHERE guarantor_id=$1',[gHidden]);
      assert.equal(before.rows[0].n,after.rows[0].n);
    });
    await t.test('sucursal no autorizada no permite lista, contenido ni validación directa',async()=>{
      const branchContext={...f.branchContext,mode:'BRANCH' as const,branchId:randomUUID(),canViewAll:false,allowedBranchIds:[]};
      for(const [handler,params,body] of [[service.getLoanGuarantees,{loanId:loanVisible},{}],
        [service.getGuaranteeDocumentContent,{id:dVisible},{}],[service.postGuarantorValidation,{id:gVisible},validation]] as const) {
        const request=req(f,['*'],params,body);Object.assign(request,{branchContext});
        assert.equal((await runWithBranchContext(branchContext,()=>call(handler,request))).status,404);
      }
      const inaccessible = req(f, ['*'], { loanId: loanVisible });
      Object.assign(inaccessible, { branchContext, query: { kind: 'GUARANTOR', targetId: gVisible } });
      assert.equal((await runWithBranchContext(branchContext, () => call(service.getGuaranteeObligations, inaccessible))).status, 404);
      Object.assign(inaccessible, { query: { kind: 'GUARANTOR' } });
      assert.equal((await runWithBranchContext(branchContext, () => call(service.getGuaranteeOptions, inaccessible))).status, 404);
    });
    await t.test('documento permitido devuelve bytes y evita almacenamiento en caché',async()=>{
      const result=await invoke(service.getGuaranteeDocumentContent,scoped,{id:dVisible});
      assert.deepEqual(result.body,pdf);assert.equal(result.headers['cache-control'],'private, no-store');
      assert.equal(result.headers['x-content-type-options'],'nosniff');
    });
    await t.test('validación permitida propaga status a vínculo y registra actor',async()=>{
      assert.equal((await invoke(service.postGuarantorValidation,scoped,{id:gVisible},validation)).status,200);
      assert.equal((await db.query('SELECT validation_status FROM loan_guarantors WHERE id=$1',[lg])).rows[0].validation_status,'VALIDATED');
    });
    await t.test('crear desde préstamo asignado funciona aunque el cliente tenga otro oficial',async()=>{
      await db.query('UPDATE clients SET assigned_to=$2 WHERE id=$1',[visible,f.cashierId]);
      const own = await invoke(service.postGuarantor, scoped, { clientId: visible }, guaBody('40200000113'));
      assert.equal(own.status, 201);
      const another = await invoke(service.postGuarantor, ['*'], { clientId: visible }, guaBody('40200000382'));
      assert.equal(another.status, 201);
      const request = Object.assign(req(f, scoped, { loanId: loanVisible }), { query: { kind: 'GUARANTOR' } });
      const options = await withBranch(f, () => call(service.getGuaranteeOptions, request));
      assert.deepEqual(options.body.items.map((item: { id: string }) => item.id), [own.body.id]);
      assert.equal((await invoke(service.postCollateral,scoped,{clientId:visible},colBody)).status,201);
      await db.query('UPDATE clients SET assigned_to=$2 WHERE id=$1',[visible,f.officerId]);
    });
    await t.test('cliente fuera de cartera no permite alta de personas/bienes',async()=>{
      assert.equal((await invoke(service.postGuarantor,scoped,{clientId:hidden},guaBody('40200000114'))).status,404);
      assert.equal((await invoke(service.postCollateral,scoped,{clientId:hidden},colBody)).status,404);
    });
    await t.test('duplicado normalizado mantiene índice existente sin revelar otro cliente',async()=>{
      await assert.rejects(invoke(service.postGuarantor,['*'],{clientId:visible},guaBody('402-0000011-2')),{code:'23505'});
    });
    await t.test('dos altas concurrentes de igual identidad conservan una sola persona',async()=>{
      const results=await Promise.allSettled([1,2].map(()=>invoke(service.postGuarantor,['*'],{clientId:visible},guaBody('40200000115'))));
      assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
      const rejected=results.find(r=>r.status==='rejected');assert.ok(rejected && rejected.status==='rejected');
      assert.equal(rejected.reason.code,'23505');
      assert.equal((await db.query("SELECT count(*)::int n FROM guarantors WHERE tenant_id=$1 AND document_number='40200000115'",[f.tenantId])).rows[0].n,1);
    });
    await t.test('pasaporte con igual número distingue país emisor',async()=>{
      for(const issuingCountry of ['DO','US']) assert.equal((await invoke(service.postGuarantor,['*'],{clientId:visible},
        {...guaBody('PASSPORT01'),documentType:'PASSPORT',issuingCountry})).status,201);
    });
    await t.test('vincular a otra cartera durante validación no invalida silenciosamente su scope',async()=>{
      const holder=await pool.connect();let released=false;
      try {
        await holder.query('BEGIN');await holder.query("SELECT set_config('app.tenant_id',$1,true)",[f.tenantId]);
        await holder.query('SELECT id FROM guarantors WHERE id=$1 FOR UPDATE',[gVisible]);
        const validating=invoke(service.postGuarantorValidation,scoped,{id:gVisible},{...validation,status:'REJECTED'});
        let blocked=false;
        for(let i=0;i<100;i++) {
          const activity=await db.query(`SELECT 1 FROM pg_stat_activity WHERE pid<>pg_backend_pid()
            AND wait_event_type='Lock' AND query LIKE '%FROM guarantors entity%'`);
          if(activity.rowCount){blocked=true;break;}
          await new Promise(resolve=>setTimeout(resolve,10));
        }
        assert.equal(blocked,true,'la petición debe estar esperando el lock real');
        let linkedBeforeRelease=false;
        const linking=invoke(service.postLoanGuarantor,['*'],{loanId:loanShared,guarantorId:gVisible},linkBody)
          .then(result=>{linkedBeforeRelease=!released;return result;});
        await new Promise(resolve=>setTimeout(resolve,100));
        released=true;await holder.query('COMMIT');
        const [validated,linked]=await Promise.all([validating,linking]);assert.equal(linked.status,201);
        // Si el vínculo precede a la validación, el nuevo préstamo ajeno exige rechazo.
        // Si se serializa detrás, la validación actúa antes sobre su cartera legítima.
        if(linkedBeforeRelease) assert.equal(validated.status,404);
        else assert.ok([200,404].includes(validated.status));
        const statuses=(await db.query(`SELECT link.validation_status AS linked, guarantor.validation_status AS current
          FROM loan_guarantors link JOIN guarantors guarantor ON guarantor.tenant_id=link.tenant_id AND guarantor.id=link.guarantor_id
          WHERE link.loan_id=$1 AND link.guarantor_id=$2`,[loanShared,gVisible])).rows[0];
        assert.equal(statuses.linked,statuses.current,'el vínculo nuevo debe copiar la validación vigente tras esperar');
      } finally {
        await holder.query('ROLLBACK');holder.release();
        const link=(await db.query('SELECT id FROM loan_guarantors WHERE loan_id=$1 AND guarantor_id=$2',[loanShared,gVisible])).rows[0];
        if(link) await invoke(service.postLoanGuarantorArchive,['*'],{id:link.id},{reason:'Limpieza de escenario concurrente'});
        await invoke(service.postGuarantorValidation,['*'],{id:gVisible},validation);
      }
    });
    await t.test('mismo garante respalda varios préstamos del mismo cliente sin duplicar persona',async()=>{
      assert.equal((await invoke(service.postLoanGuarantor,['*'],{loanId:loanShared,guarantorId:gVisible},linkBody)).status,201);
      assert.equal((await db.query('SELECT count(*)::int n FROM loan_guarantors WHERE guarantor_id=$1 AND is_active=true',[gVisible])).rows[0].n,2);
    });
    await t.test('validación global no modifica préstamo de otra cartera por relación compartida',async()=>{
      assert.equal((await invoke(service.postGuarantorValidation,scoped,{id:gVisible},{...validation,status:'REJECTED'})).status,404);
      assert.equal((await db.query('SELECT validation_status FROM guarantors WHERE id=$1',[gVisible])).rows[0].validation_status,'VALIDATED');
      assert.equal((await invoke(service.postGuarantorValidation,['*'],{id:gVisible},validation)).status,200);
    });
    await t.test('validación global respeta sucursales aun sin portfolio.assigned',async()=>{
      const branchId=randomUUID();
      await db.query(`INSERT INTO branches (id,tenant_id,code,name,currency,timezone,created_by) VALUES ($1,$2,'AUDIT-OTHER','Sucursal sintética','DOP','America/Santo_Domingo',$3)`,[branchId,f.tenantId,f.ownerId]);
      await db.query('UPDATE loans SET servicing_branch_id=$2 WHERE id=$1',[loanShared,branchId]);
      const branchContext={...f.branchContext,mode:'BRANCH' as const,branchId:f.branchId,canViewAll:false,allowedBranchIds:[f.branchId]};
      const request=req(f,['*'],{id:gVisible},validation);Object.assign(request,{branchContext});
      try { assert.equal((await runWithBranchContext(branchContext,()=>call(service.postGuarantorValidation,request))).status,404); }
      finally { await db.query('UPDATE loans SET servicing_branch_id=$2 WHERE id=$1',[loanShared,f.branchId]); }
    });
    await t.test('dos vínculos concurrentes conservan una sola relación',async()=>{
      const results=await Promise.all([1,2].map(()=>invoke(service.postLoanGuarantor,['*'],{loanId:loanVisible,guarantorId:gVisible},linkBody)));
      assert.equal(results[0].body.id,results[1].body.id);
      assert.equal((await db.query('SELECT count(*)::int n FROM loan_guarantors WHERE loan_id=$1 AND guarantor_id=$2',[loanVisible,gVisible])).rows[0].n,1);
    });
    await t.test('cargas concurrentes del mismo destino asignan versiones diferentes',async()=>{
      const results=await Promise.all([1,2].map(()=>invoke(service.postGuaranteeDocument,['*'],{},pdf,uploadHeaders(gVisible))));
      assert.equal(new Set(results.map(r=>r.body.version)).size,2);
    });
    await t.test('garante/bien de cliente distinto no se vincula por API',async()=>{
      assert.equal((await invoke(service.postLoanGuarantor,['*'],{loanId:loanVisible,guarantorId:gHidden},linkBody)).status,404);
      assert.equal((await invoke(service.postLoanCollateral,['*'],{loanId:loanVisible,collateralId:cHidden},{})).status,404);
    });
    await t.test('archivado conserva relación, razón, actor e historia; segundo archivado devuelve 404',async()=>{
      assert.equal((await invoke(service.postLoanCollateralArchive,scoped,{id:lc},{reason:'Archivo sintético'})).status,200);
      assert.equal((await invoke(service.postLoanCollateralArchive,scoped,{id:lc},{reason:'Archivo sintético'})).status,404);
      const row=(await db.query('SELECT is_active,archived_by,archive_reason FROM loan_collateral WHERE id=$1',[lc])).rows[0];
      assert.equal(row.is_active,false);assert.equal(row.archived_by,f.officerId);assert.equal(row.archive_reason,'Archivo sintético');
    });
    await t.test('readiness usa garante VALIDATED activo y pierde requisito al archivar vínculo',async()=>{
      await db.query(`UPDATE loans SET product_snapshot='{"requiredGuarantees":[{"code":"PERSONAL_GUARANTOR","minimum":1}]}' WHERE id=$1`,[loanVisible]);
      assert.equal((await evaluateLoanReadiness(db,f.tenantId,loanVisible))?.productGuaranteesComplete,true);
      await invoke(service.postLoanGuarantorArchive,['*'],{id:lg},{reason:'Archivo sintético'});
      assert.equal((await evaluateLoanReadiness(db,f.tenantId,loanVisible))?.productGuaranteesComplete,false);
    });
    await t.test('caracterización actual: vínculo en PAID permanece editable y no libera automáticamente',async()=>{
      await db.query("UPDATE loans SET status='PAID' WHERE id=$1",[loanVisible]);
      assert.equal((await invoke(service.postLoanGuarantor,['*'],{loanId:loanVisible,guarantorId:gVisible},linkBody)).status,201);
      assert.equal((await db.query('SELECT status::text FROM loans WHERE id=$1',[loanVisible])).rows[0].status,'PAID');
    });
    await t.test('distingue al garante que coincide por documento del expediente del prestatario', async () => {
      const declared = await invoke(service.postGuarantor, ['*'], { clientId: visible }, guaBody('40200000012'));
      assert.equal(declared.status, 201);
      assert.equal((await invoke(service.postLoanGuarantor, ['*'], { loanId: loanVisible, guarantorId: declared.body.id }, linkBody)).status, 201);
      const result = await invoke(service.getClientGuarantees, ['*'], { clientId: hidden });
      assert.ok(result.body.items.some((row: { loanId: string; matchesHolder: boolean }) =>
        row.loanId === loanVisible && row.matchesHolder));
      assert.equal((await invoke(service.getClientGuarantees, scoped, { clientId: hidden })).status, 404);
    });

    await t.test('cliente archivado no se descubre por la ruta de garantías sin permiso de lifecycle',async()=>{
      await db.query(`UPDATE clients SET is_archived=true,status='INACTIVE',approval_status='REJECTED',reviewed_by=$2,
        reviewed_at=CURRENT_TIMESTAMP,review_notes='Rechazo sintético',archived_at=CURRENT_TIMESTAMP,archived_by=$2,archive_reason='Archivo sintético' WHERE id=$1`,[visible,f.ownerId]);
      assert.equal((await invoke(service.getLoanGuarantees,scoped,{loanId:loanVisible})).status,404);
      assert.equal((await invoke(service.getGuaranteeDocumentContent,scoped,{id:dVisible})).status,404);
      assert.equal((await invoke(service.getLoanGuarantees,['*'],{loanId:loanVisible})).status,200);
    });
    const other=await seedCashTenant(db,{label:'guarantees-other'});fixtures.push(other);
    await t.test('garantías del expediente: 404 para el cliente de otra empresa', async () => {
      assert.equal((await withBranch(other, () => call(service.getClientGuarantees,
        req(other, ['*'], { clientId: visible })))).status, 404);
    });

    await t.test('otro tenant no consulta, valida, archiva ni vincula recursos',async()=>{
      for(const [handler,params,body] of [[service.getLoanGuarantees,{loanId:loanVisible},{}],
        [service.postGuarantorValidation,{id:gVisible},validation],[service.postCollateralValidation,{id:cVisible},validation],
        [service.getGuaranteeDocumentContent,{id:dVisible},{}],[service.postGuaranteeDocumentArchive,{id:dVisible},{reason:'Archivo sintético'}]] as const) {
        assert.equal((await withBranch(other,()=>call(handler,req(other,['*'],params,body)))).status,404);
      }
    });
    await db.query("SELECT set_config('app.tenant_id',$1,false)",[f.tenantId]);
    await t.test('FKs impiden relaciones cross-tenant y huérfanas',async()=>{
      await assert.rejects(db.query('INSERT INTO loan_guarantors (tenant_id,loan_id,guarantor_id,relationship_to_client,linked_by) VALUES ($1,$2,$3,\'Familiar\',$4)',
        [f.tenantId,loanVisible,randomUUID(),f.ownerId]),{code:'23503'});
      await assert.rejects(db.query('INSERT INTO loan_collateral (tenant_id,loan_id,collateral_id,linked_by) VALUES ($1,$2,$3,$4)',
        [f.tenantId,randomUUID(),cVisible,f.ownerId]),{code:'23503'});
      await assert.rejects(db.query('INSERT INTO loan_collateral (tenant_id,loan_id,collateral_id,linked_by) VALUES ($1,$2,$3,$4)',
        [other.tenantId,loanVisible,cVisible,other.ownerId]),{code:'42501'});
    });
  } finally {
    try {
      for (const f of fixtures.reverse()) {
        await db.query("SELECT set_config('app.tenant_id',$1,false)", [f.tenantId]);
        const files = await db.query('SELECT storage_key FROM stored_files WHERE tenant_id=$1', [f.tenantId]);
        for (const file of files.rows) await removeStoredFile(file.storage_key);
      }
    } finally {
      db.release();
      try {
        await purgeAsOwner(pool, fixtures.map(f => f.tenantId), fixtures.flatMap(f => [f.ownerId, f.officerId, f.cashierId]));
      } finally {
        await pool.end();
        await closeDatabase();
      }
    }
  }
});

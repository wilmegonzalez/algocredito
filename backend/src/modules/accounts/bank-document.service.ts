import type {Request,RequestHandler} from 'express';
import type {PoolClient} from 'pg';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {authOf,assignedPortfolioOnly} from '../../shared/http/request-helpers.js';
import {hasPermission} from '../../core/security/auth.middleware.js';
import {assertAuthorizedBranch} from '../branches/branch-access.service.js';
import {repository} from '../../core/database/repository.js';
import {audit} from '../../shared/utils.js';
import {validateSecureUpload,storeSecureFile,removeStoredFile,readStoredFile} from '../../shared/secure-file-storage.js';
import {ACCOUNT_IN_PORTFOLIO_SQL} from './account-portfolio-scope.js';
import {statementAuthority} from './bank-statement.service.js';
import {assertCommercialAccess,fail} from './account-gates.js';

const targetTypes=z.enum(['DEPOSIT','STATEMENT','RECONCILIATION']);
const meta=z.object({title:z.string().trim().min(3).max(180),purpose:z.enum(['RECEIPT','CHECK_IMAGE','CONFIRMATION','REJECTION','STATEMENT','RECONCILIATION','OTHER']),key:z.string().uuid()}).strict();
const columns='d.id,d.title,d.purpose,d.created_at AS "createdAt",d.uploaded_by AS "uploadedBy",u.name AS "uploaderName",d.archived_at AS "archivedAt",d.archive_reason AS "archiveReason",d.operation_status_at_upload AS "operationStatusAtUpload",f.original_name AS "fileName",f.mime_type AS "mimeType",f.byte_size::text AS "byteSize"';
function decode(value:string){try{return decodeURIComponent(value);}catch{fail(400,'BANK_DOCUMENT_METADATA','Los datos del archivo no son válidos.');}}
export function validateBankDocument(body:unknown,name:string,mime:string){
 const file=validateSecureUpload(body,name,mime);
 if(file.extension==='pdf'){
  const text=file.buffer.toString('latin1').replace(/#([a-f0-9]{2})/gi,(_,hex:string)=>String.fromCharCode(parseInt(hex,16)));
  // Reject active/encrypted/compressed object containers rather than try to execute or sanitize them.
  if(!text.includes('%%EOF')||/\/(JavaScript|JS|OpenAction|AA|Launch|EmbeddedFile|RichMedia|XFA|ObjStm|Encrypt)\b/i.test(text))
   fail(415,'BANK_DOCUMENT_ACTIVE_CONTENT','Usa un PDF sencillo sin acciones, formularios activos, adjuntos ni cifrado; también puedes adjuntar una imagen PNG o JPEG.');
 }
 return file;
}
async function target(c:PoolClient,req:Request,write=false){
 const auth=authOf(req),type=targetTypes.parse(req.params.targetType),id=z.string().uuid().parse(req.params.targetId);
 let row:{branch_id:string}|undefined;
 if(type==='DEPOSIT'){
  if(!hasPermission(auth,'accounts.view')||(write&&!hasPermission(auth,'accounts.deposits.create')&&!hasPermission(auth,'accounts.deposits.approve')))fail(403,'BANK_DOCUMENT_FORBIDDEN','No tienes permiso para gestionar estas evidencias.');
  row=(await c.query(`SELECT d.branch_id FROM customer_account_bank_deposits d JOIN customer_accounts a ON a.tenant_id=d.tenant_id AND a.id=d.account_id WHERE d.tenant_id=$1 AND d.id=$2 AND ($3::uuid IS NULL OR ${ACCOUNT_IN_PORTFOLIO_SQL('a','$3')})`,[auth.tenantId,id,assignedPortfolioOnly(req)?auth.userId:null])).rows[0];
 }else if(type==='STATEMENT'){
  statementAuthority(req);
  row=(await c.query('SELECT branch_id FROM bank_statement_imports WHERE tenant_id=$1 AND id=$2',[auth.tenantId,id])).rows[0];
 }else{
  if(!hasPermission(auth,'accounting.view')||assignedPortfolioOnly(req)||(write&&!hasPermission(auth,'accounting.journal.create')&&!hasPermission(auth,'accounting.journal.post')))fail(403,'BANK_DOCUMENT_FORBIDDEN','No tienes permiso para gestionar estas evidencias.');
  row=(await c.query('SELECT b.branch_id FROM accounting_bank_reconciliations r JOIN accounting_bank_accounts b ON b.tenant_id=r.tenant_id AND b.id=r.bank_account_id WHERE r.tenant_id=$1 AND r.id=$2',[auth.tenantId,id])).rows[0];
 }
 if(!row)fail(404,'BANK_DOCUMENT_TARGET_NOT_FOUND','Operación no encontrada.');
 assertAuthorizedBranch(req,row.branch_id);
 return {auth,type,id,branch:row.branch_id,column:type==='DEPOSIT'?'deposit_id':type==='STATEMENT'?'statement_import_id':'reconciliation_id'};
}
const canWrite=(req:Request,type:string)=>type==='STATEMENT'||(type==='DEPOSIT'?(hasPermission(authOf(req),'accounts.deposits.create')||hasPermission(authOf(req),'accounts.deposits.approve')):(hasPermission(authOf(req),'accounting.journal.create')||hasPermission(authOf(req),'accounting.journal.post')));
export async function listBankDocuments(req:Request){return repository.withTenant(authOf(req).tenantId,async c=>{
 const t=await target(c,req);
 const items=(await c.query(`SELECT ${columns} FROM bank_operation_documents d JOIN stored_files f ON f.tenant_id=d.tenant_id AND f.id=d.file_id JOIN users u ON u.id=d.uploaded_by WHERE d.tenant_id=$1 AND d.${t.column}=$2 ORDER BY d.created_at DESC,d.id`,[t.auth.tenantId,t.id])).rows;
 return {items:items.map(d=>({...d,canArchive:canWrite(req,t.type)&&(d.uploadedBy===t.auth.userId||hasPermission(t.auth,t.type==='RECONCILIATION'?'accounting.journal.post':'accounts.deposits.approve'))&&!d.archivedAt})),canUpload:canWrite(req,t.type)};
});}
export async function uploadBankDocument(req:Request){
 const data=meta.parse({title:decode(req.get('X-Document-Title')??''),purpose:req.get('X-Document-Type'),key:req.get('Idempotency-Key')});
 const file=validateBankDocument(req.body,decode(req.get('X-Original-File-Name')??''),req.get('content-type')??'');
 // Authorize before writing/scanning bytes, then recheck in the insert transaction.
 await repository.withTenant(authOf(req).tenantId,c=>target(c,req,true));
 const stored=await storeSecureFile(authOf(req).tenantId,file);let retained=false;
 try{return await repository.withTenant(authOf(req).tenantId,async c=>{
  const t=await target(c,req,true);
  await assertCommercialAccess(c,t.auth.tenantId,'DOCUMENT');
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,192))',[`${t.auth.tenantId}:${data.key}`]);
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,192))',[`${t.auth.tenantId}:${t.type}:${t.id}:${file.sha256}`]);
  const old=(await c.query(`SELECT * FROM bank_operation_documents WHERE tenant_id=$1 AND (idempotency_key=$2 OR (${t.column}=$3 AND sha256=$4))`,[t.auth.tenantId,data.key,t.id,file.sha256])).rows[0];
  if(old){if(old.idempotency_key===data.key&&(old[t.column]!==t.id||old.sha256!==file.sha256||old.title!==data.title||old.purpose!==data.purpose||old.uploaded_by!==t.auth.userId))fail(409,'BANK_DOCUMENT_KEY_REUSED','La solicitud corresponde a otra evidencia.');return {id:old.id,replayed:true};}
  const f=(await c.query(`INSERT INTO stored_files(tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,malware_scan_status,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,[t.auth.tenantId,stored.storageKey,file.originalName,file.mimeType,file.extension,file.byteSize,file.sha256,stored.malwareScanStatus,t.auth.userId])).rows[0];
  const doc=(await c.query(`INSERT INTO bank_operation_documents(tenant_id,branch_id,${t.column},file_id,sha256,purpose,title,uploaded_by,idempotency_key,operation_status_at_upload) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'') RETURNING id`,[t.auth.tenantId,t.branch,t.id,f.id,file.sha256,data.purpose,data.title,t.auth.userId,data.key])).rows[0];
  await audit(c,t.auth.tenantId,t.auth.userId,'BANK_DOCUMENT_ATTACHED','bank-evidence',doc.id,{targetType:t.type,targetId:t.id,purpose:data.purpose});
  return {id:doc.id,replayed:false};
 }).then(result=>{retained=!result.replayed;return result;});}
 finally{if(!retained)await removeStoredFile(stored.storageKey);}
}
export async function archiveBankDocument(req:Request){
 const data=z.object({reason:z.string().trim().min(3).max(1000)}).strict().parse(req.body),id=z.string().uuid().parse(req.params.documentId);
 return repository.withTenant(authOf(req).tenantId,async c=>{
  const t=await target(c,req,true);
  await assertCommercialAccess(c,t.auth.tenantId,'DOCUMENT');
  const d=(await c.query(`SELECT * FROM bank_operation_documents WHERE tenant_id=$1 AND ${t.column}=$2 AND id=$3 FOR UPDATE`,[t.auth.tenantId,t.id,id])).rows[0];
  if(!d)fail(404,'BANK_DOCUMENT_NOT_FOUND','Evidencia no encontrada.');
  if(d.uploaded_by!==t.auth.userId&&!hasPermission(t.auth,t.type==='RECONCILIATION'?'accounting.journal.post':'accounts.deposits.approve'))fail(403,'BANK_DOCUMENT_FORBIDDEN','Para archivar una evidencia ajena necesitas permiso de revisión de la operación; el archivo y su historial se conservan.');
  if(d.archived_at)return {id,replayed:true};
  await c.query('UPDATE bank_operation_documents SET archived_at=now(),archived_by=$3,archive_reason=$4 WHERE tenant_id=$1 AND id=$2',[t.auth.tenantId,id,t.auth.userId,data.reason]);
  await audit(c,t.auth.tenantId,t.auth.userId,'BANK_DOCUMENT_ARCHIVED','bank-evidence',id,{reason:data.reason});return {id};
 });
}
export const bankDocumentContent:RequestHandler=async(req,res,next)=>{try{
 const result=await repository.withTenant(authOf(req).tenantId,async c=>{
  const t=await target(c,req),id=z.string().uuid().parse(req.params.documentId);
  const row=(await c.query(`SELECT d.sha256,f.storage_key,f.original_name,f.mime_type FROM bank_operation_documents d JOIN stored_files f ON f.tenant_id=d.tenant_id AND f.id=d.file_id WHERE d.tenant_id=$1 AND d.${t.column}=$2 AND d.id=$3`,[t.auth.tenantId,t.id,id])).rows[0];
  if(!row)fail(404,'BANK_DOCUMENT_NOT_FOUND','Evidencia no encontrada.');
  const bytes=await readStoredFile(row.storage_key);
  if(createHash('sha256').update(bytes).digest('hex')!==row.sha256)fail(409,'BANK_DOCUMENT_INTEGRITY','La evidencia no supera la comprobación de integridad.');
  await audit(c,t.auth.tenantId,t.auth.userId,req.query.download==='1'?'BANK_DOCUMENT_DOWNLOADED':'BANK_DOCUMENT_VIEWED','bank-evidence',id,{targetType:t.type,targetId:t.id});return {...row,bytes};
 });
 res.set({'Content-Type':result.mime_type,'Content-Disposition':`${req.query.download==='1'?'attachment':'inline'}; filename="evidencia.${result.mime_type==='application/pdf'?'pdf':result.mime_type==='image/png'?'png':'jpg'}"; filename*=UTF-8''${encodeURIComponent(result.original_name)}`,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'"});res.send(result.bytes);
 }catch(e){next(e);}};

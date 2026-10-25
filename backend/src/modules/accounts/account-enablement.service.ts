import type {Request,Response} from 'express';
import {createHash} from 'node:crypto';
import {accountsRepository as repository} from './accounts.repository.js';
import {authOf,uuid} from '../../shared/http/request-helpers.js';
import {hasPermission} from '../../core/security/auth.middleware.js';
import {confirmSensitiveAction} from '../mfa/mfa.service.js';
import {audit} from '../../shared/utils.js';
import {readStoredFile,removeStoredFile,storeSecureFile,validateSecureUpload} from '../../shared/secure-file-storage.js';
import {ENABLEMENT_TERMS,ENABLEMENT_TERMS_VERSION,enablementSchema,documentMetadata,declarationState} from './account-enablement.rules.js';
import {assertCommercialAccess,classAuthorizationStatus,fail} from './account-gates.js';
import type {PoolClient} from 'pg';
async function owner(client:PoolClient,req:Request){const a=authOf(req);return Boolean((await client.query('SELECT account_declaration_owner_174($1,$2) AS owner',[a.tenantId,a.userId])).rows[0]?.owner);}
async function assertOwner(req:Request){const a=authOf(req);if(!await repository.withTenant(a.tenantId,c=>owner(c,req)))fail(403,'ACCOUNT_DECLARATION_OWNER_REQUIRED','Solo el propietario vigente puede gestionar esta declaración.');}
async function auditAccess(req:Request){const a=authOf(req);if(!hasPermission(a,'audit.view'))await assertOwner(req);}
export async function enablementOverview(req:Request){const a=authOf(req);return repository.withTenant(a.tenantId,async c=>{
 const canManage=await owner(c,req);const canReadEvidence=canManage||hasPermission(a,'audit.view');
 const institution=(await c.query(`SELECT legal_name AS "legalName",tax_id AS "taxId",entity_type AS "entityType",(now() AT TIME ZONE timezone)::date::text AS today FROM organizations WHERE id=$1`,[a.tenantId])).rows[0];
 const types=(await c.query('SELECT code,label,is_available AS "isAvailable",regulatory_class AS "regulatoryClass" FROM account_product_types ORDER BY is_available DESC,code')).rows;
 const result=[];
 for(const type of types){
  const all=(await c.query(`SELECT d.*,d.actor_name AS "actorName",valid_from::text AS valid_from,valid_until::text AS valid_until FROM account_type_declarations d WHERE d.tenant_id=$1 AND product_type=$2 ORDER BY version DESC`,[a.tenantId,type.code])).rows;
  const current=all.find(x=>x.action!=='DRAFT')??null;
  const prohibited=(await c.query('SELECT account_platform_prohibited_174($1,$2) AS blocked',[a.tenantId,type.regulatoryClass])).rows[0].blocked;
  const legacy=await classAuthorizationStatus(c,a.tenantId,type.regulatoryClass);
  result.push({...type,legacy:canReadEvidence&&(legacy.latest||legacy.legacyUnsignedRecords)?{trusted:legacy.signatureVerified,action:legacy.latest?.action??null,authority:legacy.latest?.authority??null,reference:legacy.latest?.licenseReference??null,validUntil:legacy.latest?.validUntil??null,unsignedRecords:legacy.legacyUnsignedRecords}:null,state:prohibited?'PLATFORM_BLOCKED':current?declarationState(current,institution.today):legacy.authorized&&type.isAvailable?'SIGNED_ENABLED':all.length?'INCOMPLETE':'NOT_ENABLED',
   version:all[0]?.version??0,current:canReadEvidence?current:null,hasDraft:all[0]?.action==='DRAFT',
   canDeclare:canManage&&type.isAvailable&&type.code==='SAVINGS_DEMAND'&&!prohibited,
   history:canReadEvidence?all:[]});
 }
 const documents=canReadEvidence?(await c.query(`SELECT d.id,d.kind,d.reference,d.sha256,d.created_at AS "createdAt",f.original_name AS "originalName" FROM account_enablement_documents d JOIN stored_files f ON f.tenant_id=d.tenant_id AND f.id=d.file_id WHERE d.tenant_id=$1 ORDER BY d.created_at DESC`,[a.tenantId])).rows:[];
 return {institution,identityFingerprint:createHash('sha256').update(JSON.stringify([institution.legalName,institution.taxId,institution.entityType])).digest('hex'),types:result,documents,canManage,canReadEvidence,termsVersion:ENABLEMENT_TERMS_VERSION,terms:ENABLEMENT_TERMS};
 });}
export async function saveEnablement(req:Request){
 await assertOwner(req);const a=authOf(req);const type=String(req.params.productType);const data=enablementSchema.parse(req.body);
 if(data.action!=='DRAFT')await confirmSensitiveAction(a,data.password,data.totpCode);
 const {password:_p,totpCode:_t,...safe}=data;const fingerprint=createHash('sha256').update(JSON.stringify({productType:type,...safe,documentIds:[...safe.documentIds].sort()})).digest('hex');
 return repository.withTenant(a.tenantId,async c=>{
  if(!await owner(c,req))fail(403,'ACCOUNT_DECLARATION_OWNER_REQUIRED','El propietario cambió.');
  if(data.action==='ENABLED')await assertCommercialAccess(c,a.tenantId);
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('account-enablement:'||$1::text||':'||$2,174))",[a.tenantId,type]);
  const existing=(await c.query('SELECT id,fingerprint,version FROM account_type_declarations WHERE tenant_id=$1 AND idempotency_key=$2',[a.tenantId,data.idempotencyKey])).rows[0];
  if(existing){if(existing.fingerprint!==fingerprint)fail(409,'IDEMPOTENCY_CONFLICT','Esta solicitud ya se utilizó con otros datos.');return {...existing,replayed:true};}
  const version=Number((await c.query('SELECT coalesce(max(version),0) AS v FROM account_type_declarations WHERE tenant_id=$1 AND product_type=$2',[a.tenantId,type])).rows[0].v);
  if(version!==data.expectedVersion)fail(409,'ACCOUNT_DECLARATION_STALE','La configuración cambió. Actualiza antes de confirmar.');
  if(data.action==='ENABLED'&&(await c.query('SELECT account_platform_prohibited_174($1,$2) AS blocked',[a.tenantId,'DEPOSIT_TAKING'])).rows[0].blocked)fail(409,'ACCOUNT_PLATFORM_PROHIBITION','Hay una suspensión o revocación explícita que debe revisar la plataforma.');
  if(data.action==='ENABLED'){
   const files=(await c.query(`SELECT d.sha256,f.storage_key FROM account_enablement_documents d JOIN stored_files f ON f.tenant_id=d.tenant_id AND f.id=d.file_id WHERE d.tenant_id=$1 AND d.id=ANY($2::uuid[])`,[a.tenantId,data.documentIds])).rows;
   if(files.length!==data.documentIds.length)fail(422,'ACCOUNT_DECLARATION_DOCUMENT_INVALID','Selecciona documentos de esta institución.');
   for(const file of files){const bytes=await readStoredFile(file.storage_key);if(createHash('sha256').update(bytes).digest('hex')!==file.sha256)fail(409,'DOCUMENT_INTEGRITY_FAILED','No se pudo confirmar la integridad del respaldo.');}
  }
  const identity=(await c.query('SELECT legal_name,tax_id,entity_type FROM organizations WHERE id=$1 FOR SHARE',[a.tenantId])).rows[0];
  if(createHash('sha256').update(JSON.stringify([identity.legal_name,identity.tax_id,identity.entity_type])).digest('hex')!==data.identityFingerprint)fail(409,'ACCOUNT_INSTITUTION_IDENTITY_CHANGED','Los datos institucionales cambiaron. Revisa y confirma nuevamente.');
  const result=(await c.query(`INSERT INTO account_type_declarations(tenant_id,product_type,version,action,institution_kind,country,legal_name,tax_id,legal_reference,authority,fiscal_mode,valid_from,valid_until,document_ids,terms_version,accepted,identity_confirmed,reason,actor_id,idempotency_key,fingerprint)
   SELECT $1,$2,$3,$4,$5,$6,o.legal_name,o.tax_id,$7,$8,$9,$10::date,$11::date,$12::uuid[],$13,$14,$15,$16,$17,$18,$19 FROM organizations o WHERE o.id=$1 RETURNING id,version,action`,
   [a.tenantId,type,version+1,data.action,data.institutionKind,data.country,data.legalReference,data.authority,data.fiscalMode,data.validFrom,data.validUntil,data.documentIds,data.termsVersion,data.accepted,data.identityConfirmed,data.reason,a.userId,data.idempotencyKey,fingerprint])).rows[0];
  await audit(c,a.tenantId,a.userId,'ACCOUNT_TYPE_DECLARATION_'+data.action,'account-type-declaration',result.id,{version:result.version,productType:type,termsVersion:data.termsVersion,documentCount:data.documentIds.length});return result;
 });}
export async function uploadEnablementDocument(req:Request){
 await assertOwner(req);const a=authOf(req);const meta=documentMetadata.parse({kind:req.get('X-Document-Kind'),reference:decodeURIComponent(req.get('X-Document-Reference')??''),uploadKey:req.get('X-Upload-Key')});
 const file=validateSecureUpload(req.body,decodeURIComponent(req.get('X-File-Name')??''),req.get('Content-Type')??'');
 const stored=await storeSecureFile(a.tenantId,file);let keep=false;
 try{return await repository.withTenant(a.tenantId,async c=>{
  if(!await owner(c,req))fail(403,'ACCOUNT_DECLARATION_OWNER_REQUIRED','Solo el propietario puede aportar documentos.');
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('enablement-upload:'||$1::text||':'||$2,174))",[a.tenantId,meta.uploadKey]);
  const known=(await c.query('SELECT id,sha256,kind,reference FROM account_enablement_documents WHERE tenant_id=$1 AND upload_key=$2',[a.tenantId,meta.uploadKey])).rows[0];
  if(known){if(known.sha256!==file.sha256||known.kind!==meta.kind||known.reference!==meta.reference)fail(409,'IDEMPOTENCY_CONFLICT','El documento ya fue enviado con otro contenido.');return known;}
  const f=(await c.query(`INSERT INTO stored_files(tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,malware_scan_status,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,[a.tenantId,stored.storageKey,file.originalName,file.mimeType,file.extension,file.byteSize,file.sha256,stored.malwareScanStatus,a.userId])).rows[0];
  const row=(await c.query(`INSERT INTO account_enablement_documents(tenant_id,file_id,kind,reference,sha256,created_by,upload_key) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[a.tenantId,f.id,meta.kind,meta.reference,file.sha256,a.userId,meta.uploadKey])).rows[0];
  await audit(c,a.tenantId,a.userId,'ACCOUNT_ENABLEMENT_DOCUMENT_ADDED','account-enablement-document',row.id,{kind:meta.kind,sha256:file.sha256});keep=true;return row;
 });}catch(e){keep=false;throw e;}finally{if(!keep)await removeStoredFile(stored.storageKey).catch(()=>{});}
}
export async function enablementDocumentContent(req:Request,res:Response){await auditAccess(req);const a=authOf(req);const id=uuid.parse(req.params.documentId);
 const f=await repository.withTenant(a.tenantId,async c=>{
  const row=(await c.query(`SELECT f.storage_key,f.mime_type,f.original_name,d.sha256 FROM account_enablement_documents d JOIN stored_files f ON f.id=d.file_id AND f.tenant_id=d.tenant_id WHERE d.tenant_id=$1 AND d.id=$2`,[a.tenantId,id])).rows[0];
  if(!row)fail(404,'DOCUMENT_NOT_FOUND','Documento no encontrado.');await audit(c,a.tenantId,a.userId,'ACCOUNT_ENABLEMENT_DOCUMENT_READ','account-enablement-document',id,{});return row;
 });const bytes=await readStoredFile(f.storage_key);if(createHash('sha256').update(bytes).digest('hex')!==f.sha256)fail(409,'DOCUMENT_INTEGRITY_FAILED','No se pudo confirmar la integridad del archivo.');
 res.setHeader('Content-Type',f.mime_type);res.setHeader('Content-Disposition',`attachment; filename="documento.${f.mime_type==='application/pdf'?'pdf':f.mime_type==='image/png'?'png':'jpg'}"`);res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.send(bytes);
}

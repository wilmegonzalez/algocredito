import type {Request} from 'express';
import type {PoolClient} from 'pg';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {adminTx,adminQuery,adminWithTenant} from '../db.js';
import {lockAdminAuthority} from '../integration.js';
import {AdminError,principal,writeAudit} from '../http.js';
import {hasPermission} from '../rbac.js';
import {canonicalFingerprint} from '../crypto.js';
import {evidenceCapability,evidenceChannelConfig,requestEvidence} from '../../institution-evidence/channel.js';
const uuid=z.string().uuid();
export const evidenceVersionSchema=z.object({expectedVersion:z.number().int().positive()}).strict();
export const evidenceReviewSchema=evidenceVersionSchema.extend({observations:z.string().trim().min(10).max(500),outcome:z.enum(['ACCEPTED','NEEDS_CORRECTION'])});
export const unavailable=()=>new AdminError(503,'INSTITUTION_DOCUMENT_REVIEW_UNAVAILABLE','El custodio documental no está disponible o no pudo verificar la evidencia. No se puede aprobar.');
export async function evidenceAuthority(local:PoolClient,req:Request,decide=false){
 const roles=await lockAdminAuthority(local,req);
 if(!hasPermission(roles,decide?'institutions.decide':'institutions.view'))throw new AdminError(403,'ADMIN_PERMISSION_DENIED','Tu rol no permite revisar esta institución.');
 const row=(await local.query('SELECT reauthenticated_at,mfa_verified_at FROM platform_admin_sessions WHERE id=$1',[principal(req).sessionId])).rows[0];
 if(!row?.mfa_verified_at||!row.reauthenticated_at||Date.now()-row.reauthenticated_at.getTime()>Number(process.env.ADMIN_REAUTH_MINUTES??5)*60000)
  throw new AdminError(428,'ADMIN_REAUTH_REQUIRED','Confirma tu identidad para revisar documentos jurídicos.');
 return roles;
}
export async function evidenceConflict(client:PoolClient,req:Request,tenantId:string){
 const p=principal(req);
 const conflict=await client.query(`SELECT 1 FROM users u JOIN memberships m ON m.user_id=u.id WHERE m.tenant_id=$1 AND lower(btrim(u.email))=lower(btrim($2))`,[tenantId,p.email]);
 if(conflict.rowCount)throw new AdminError(409,'ADMIN_TENANT_CONFLICT','Tu identidad pertenece a la empresa. Otra persona debe revisarla.');
}
export async function evidenceManifest(client:PoolClient,req:Request,tenantId:string,linkId:string,expectedVersion:number){
 await evidenceConflict(client,req,tenantId);
 const link=(await client.query(`SELECT id,version,status,legal_name,tax_id,document_snapshot FROM account_institution_links WHERE tenant_id=$1 AND id=$2`,[tenantId,linkId])).rows[0];
 if(!link||link.status!=='PENDING_REVIEW'||link.version!==expectedVersion)throw new AdminError(409,'INSTITUTION_REVIEW_STALE','La solicitud cambió o ya no está pendiente. Actualízala antes de continuar.');
 const docs=link.document_snapshot as Array<{id:string;fileId:string;sha256:string;kind:string;reference:string}>;
 if(!Array.isArray(docs)||!docs.length||docs.length>20)throw unavailable();
 const records=(await client.query(`SELECT d.id,d.file_id,d.sha256,d.kind,d.reference,d.created_at,f.mime_type,f.byte_size,f.sha256 AS file_sha
  FROM account_enablement_documents d JOIN stored_files f ON f.tenant_id=d.tenant_id AND f.id=d.file_id WHERE d.tenant_id=$1 AND d.id=ANY($2::uuid[]) ORDER BY d.id`,[tenantId,docs.map(d=>d.id)])).rows;
 if(records.length!==docs.length||new Set(docs.map(d=>d.id)).size!==docs.length)throw unavailable();
 const documents=records.map(r=>{
  const snapshot=docs.find(d=>d.id===r.id);
  if(!snapshot||snapshot.fileId!==r.file_id||snapshot.sha256!==r.sha256||r.sha256!==r.file_sha||snapshot.kind!==r.kind)throw unavailable();
  return {id:r.id as string,sha256:r.sha256 as string,byteSize:Number(r.byte_size),mimeType:r.mime_type as string,createdAt:new Date(r.created_at).toISOString(),kind:r.kind as string,reference:r.reference as string};
 });
 return {documents,fingerprint:canonicalFingerprint({tenantId,linkId,expectedVersion,legalName:link.legal_name,taxId:link.tax_id,documents})};
}
export type EvidenceManifest=Awaited<ReturnType<typeof evidenceManifest>>;
export async function fetchEvidence(req:Request,tenantId:string,linkId:string,document:EvidenceManifest['documents'][number],expectedVersion:number){
 const settings=evidenceChannelConfig();if(!settings)throw unavailable();
 let reply;try{reply=await requestEvidence(settings,{tenantId,linkId,documentId:document.id,actorId:principal(req).adminId,sessionId:principal(req).sessionId,expectedVersion,purpose:'LEGAL_REVIEW'});}catch{throw unavailable();}
 if(typeof reply.bytes!=='string'||reply.bytes.length>14*1024*1024)throw unavailable();
 const bytes=Buffer.from(reply.bytes,'base64');
 if(reply.documentId!==document.id||reply.sha256!==document.sha256||reply.byteSize!==document.byteSize||reply.mimeType!==document.mimeType||bytes.length!==document.byteSize||createHash('sha256').update(bytes).digest('hex')!==document.sha256)throw unavailable();
 return bytes;
}
async function failure(req:Request,tenantId:string,linkId:string){await writeAudit(req,{action:'INSTITUTION_EVIDENCE_DENIED',outcome:'DENIED',tenantId,targetType:'institution_link',targetId:linkId});}
async function lockAttestation(local:PoolClient,tenantId:string,linkId:string){
 await local.query('SELECT pg_advisory_xact_lock(hashtextextended($1,179))',[`institution-review:${tenantId}:${linkId}`]);
}
/** Persist invalidation even when verification fails, before releasing the review lock.
 * Principal effects have already rolled back; no cross-database commit is claimed. */
export async function institutionEvidenceTx<T>(req:Request,tenantId:string,linkId:string,work:(local:PoolClient)=>Promise<T>):Promise<T>{
 const result=await adminTx(async local=>{
  await lockAttestation(local,tenantId,linkId);
  try{return {ok:true as const,value:await work(local)};}
  catch(error){
   if(!(error instanceof AdminError)||error.code!=='INSTITUTION_DOCUMENT_REVIEW_UNAVAILABLE')throw error;
   await writeAudit(req,{action:'INSTITUTION_EVIDENCE_INVALIDATED',outcome:'DENIED',tenantId,targetType:'institution_link',targetId:linkId,reason:'Verificación documental fallida; se exige nueva descarga y revisión.'},local);
   return {ok:false as const,error};
  }
 });
 if(!result.ok)throw result.error;
 return result.value;
}
export async function downloadInstitutionEvidence(req:Request,tenantRaw:string,linkRaw:string,docRaw:string,version:number){
 const tenantId=uuid.parse(tenantRaw),linkId=uuid.parse(linkRaw),documentId=uuid.parse(docRaw);
 await writeAudit(req,{action:'INSTITUTION_EVIDENCE_REQUESTED',outcome:'SUCCESS',tenantId,targetType:'institution_link',targetId:linkId,metadata:{documentId,version}});
 try{return await institutionEvidenceTx(req,tenantId,linkId,async local=>{
  await evidenceAuthority(local,req);
  const manifest=await adminWithTenant(tenantId,c=>evidenceManifest(c,req,tenantId,linkId,version));
  const document=manifest.documents.find(d=>d.id===documentId);if(!document)throw new AdminError(404,'INSTITUTION_DOCUMENT_NOT_IN_LINK','La evidencia no pertenece a esta solicitud.');
  const bytes=await fetchEvidence(req,tenantId,linkId,document,version);
  // Mandatory durable audit commits before any bytes reach the browser.
  await writeAudit(req,{action:'INSTITUTION_EVIDENCE_DOWNLOADED',outcome:'SUCCESS',tenantId,targetType:'institution_link',targetId:linkId,metadata:{documentId,version,fingerprint:manifest.fingerprint,sha256:document.sha256,byteSize:bytes.length}},local);
  return {bytes,mimeType:document.mimeType,extension:document.mimeType==='application/pdf'?'pdf':document.mimeType==='image/png'?'png':'jpg'};
 });}catch(e){await failure(req,tenantId,linkId);throw e;}
}
export async function reviewInstitutionEvidence(req:Request,tenantRaw:string,linkRaw:string,data:z.infer<typeof evidenceReviewSchema>){
 const tenantId=uuid.parse(tenantRaw),linkId=uuid.parse(linkRaw),p=principal(req);
 try{return await institutionEvidenceTx(req,tenantId,linkId,async local=>{
  await evidenceAuthority(local,req,true);
  await lockAttestation(local,tenantId,linkId);
  const manifest=await adminWithTenant(tenantId,c=>evidenceManifest(c,req,tenantId,linkId,data.expectedVersion));
  const accesses:string[]=[];
  for(const d of manifest.documents){
   const row=(await local.query(`SELECT id::text FROM platform_admin_audit_log WHERE admin_user_id=$1 AND session_id=$2 AND subject_tenant_id=$3 AND target_id=$4
    AND action='INSTITUTION_EVIDENCE_DOWNLOADED' AND outcome='SUCCESS' AND metadata->>'documentId'=$5 AND metadata->>'fingerprint'=$6
    AND id>coalesce((SELECT max(id) FROM platform_admin_audit_log WHERE subject_tenant_id=$3 AND target_id=$4 AND action='INSTITUTION_EVIDENCE_INVALIDATED'),0)
    ORDER BY id DESC LIMIT 1`,[p.adminId,p.sessionId,tenantId,linkId,d.id,manifest.fingerprint])).rows[0];
   if(!row)throw new AdminError(409,'INSTITUTION_DOCUMENT_NOT_READ','Descarga y examina cada evidencia desde esta sesión antes de registrar tu revisión.');
   await fetchEvidence(req,tenantId,linkId,d,data.expectedVersion);accesses.push(row.id);
  }
  const reviewId=await writeAudit(req,{action:'INSTITUTION_EVIDENCE_REVIEWED',outcome:'SUCCESS',tenantId,targetType:'institution_link',targetId:linkId,reason:data.observations,
   metadata:{version:data.expectedVersion,fingerprint:manifest.fingerprint,documents:manifest.documents,accesses,result:data.outcome,attestation:'HUMAN_LEGAL_REVIEW_NOT_HASH_AUTHENTICITY'}},local);
  return {reviewId,result:data.outcome};
 });}catch(e){await failure(req,tenantId,linkId);throw e;}
}
export async function approvalEvidence(local:PoolClient,client:PoolClient,req:Request,tenantId:string,linkId:string,version:number,reviewId:string|undefined){
 if(!reviewId)throw new AdminError(409,'INSTITUTION_REVIEW_REQUIRED','Registra primero tu revisión documental.');
 await evidenceAuthority(local,req,true);
 await lockAttestation(local,tenantId,linkId);
 const p=principal(req),manifest=await evidenceManifest(client,req,tenantId,linkId,version);
 const row=(await local.query(`SELECT r.metadata FROM platform_admin_audit_log r WHERE r.id=$1 AND r.admin_user_id=$2 AND r.session_id=$3 AND r.subject_tenant_id=$4 AND r.target_id=$5
  AND r.action='INSTITUTION_EVIDENCE_REVIEWED' AND r.outcome='SUCCESS'
  AND NOT EXISTS(SELECT 1 FROM platform_admin_audit_log newer WHERE newer.subject_tenant_id=r.subject_tenant_id AND newer.target_id=r.target_id AND newer.id>r.id
    AND (newer.action='INSTITUTION_EVIDENCE_INVALIDATED' OR newer.action=r.action AND newer.admin_user_id=r.admin_user_id AND newer.session_id=r.session_id))`,[reviewId,p.adminId,p.sessionId,tenantId,linkId])).rows[0];
 if(!row||row.metadata.result!=='ACCEPTED'||row.metadata.fingerprint!==manifest.fingerprint||row.metadata.version!==version)throw new AdminError(409,'INSTITUTION_REVIEW_STALE','La revisión no corresponde a esta sesión o evidencia vigente. Debes revisarla de nuevo.');
 for(const d of manifest.documents)await fetchEvidence(req,tenantId,linkId,d,version);
 // A large bundle must not outlive the recent-auth window before the transition.
 await evidenceAuthority(local,req,true);
 await evidenceConflict(client,req,tenantId);
 return {reviewId,fingerprint:manifest.fingerprint,documents:manifest.documents};
}
export async function institutionEvidenceAvailability(){return evidenceCapability();}

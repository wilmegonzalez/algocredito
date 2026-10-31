import { randomUUID } from 'node:crypto';
import { lstat,realpath } from 'node:fs/promises';
import { config } from '../core/config/environment.js';
import { pool,withTenant } from '../core/database/connection.js';
import { internalPlatformRepository as repository } from '../modules/internal-platform/internal-platform.repository.js';
import { readConfinedEvidence } from './confined-reader.js';
import { startEvidenceSocket,evidenceChannelConfig,nonceUuid } from './channel.js';
import { EVIDENCE_PROTOCOL,type EvidenceClaims } from './protocol.js';
async function audit(claims:EvidenceClaims|null,action:string,outcome:'SUCCESS'|'DENIED',client?:Parameters<typeof repository.recordInternalAudit>[1]){
 await repository.recordInternalAudit({tenantId:claims?.purpose==='LEGAL_REVIEW'?claims.tenantId:null,clientId:EVIDENCE_PROTOCOL,keyId:'dedicated-document-key',actorId:claims?.actorId??null,action,outcome,requestId:randomUUID(),metadata:{...(claims?{linkId:claims.linkId,documentId:claims.documentId,version:claims.expectedVersion,purpose:claims.purpose}:{}),integrity:action==='INSTITUTION_EVIDENCE_DELIVERED'?'VERIFIED':action==='INSTITUTION_EVIDENCE_DENIED'?'NOT_VERIFIED':'PENDING'}},client);
}
export async function startPublicEvidenceCustodian(){
 const settings=evidenceChannelConfig();if(!settings)return null;
 return startEvidenceSocket(settings,{
  async capability(){
   const st=await lstat(config.FILE_STORAGE_ROOT);
   if(process.platform!=='linux'||!st.isDirectory()||st.uid!==process.geteuid!()||(st.mode&0o077)!==0||await realpath(config.FILE_STORAGE_ROOT)!==config.FILE_STORAGE_ROOT)throw Error('EVIDENCE_STORAGE_UNSAFE');
   const row=(await pool.query('SELECT max(version)::int AS version FROM schema_migrations')).rows[0];if(row.version<179)throw Error('EVIDENCE_SCHEMA_INCOMPATIBLE');
  },
  async admit(claims,nonce){
   // Retention uses the same DB clock as expiry cleanup, independent of host/DB skew.
   const expiresAt=(await pool.query("SELECT clock_timestamp()+interval '61 seconds' AS expires")).rows[0].expires as Date;
   const consumed=await repository.consumeNonce({clientId:EVIDENCE_PROTOCOL,keyId:'dedicated-document-key',nonce:nonceUuid(nonce),requestId:randomUUID(),expiresAt});
   if(!consumed)throw Error('EVIDENCE_REPLAY');
   await audit(claims,'INSTITUTION_EVIDENCE_REQUESTED','SUCCESS');
  },
  async read(claims){
   return withTenant(claims.tenantId,async client=>{
    const link=(await client.query(`SELECT version,status,document_snapshot FROM account_institution_links WHERE tenant_id=$1 AND id=$2`,[claims.tenantId,claims.linkId])).rows[0];
    if(!link||link.version!==claims.expectedVersion||link.status!=='PENDING_REVIEW')throw Error('EVIDENCE_LINK_STALE');
    const snapshot=link.document_snapshot.find((d:{id:string})=>d.id===claims.documentId);
    if(!snapshot)throw Error('EVIDENCE_NOT_IN_LINK');
    const row=(await client.query(`SELECT d.file_id,d.sha256,d.kind,d.created_at,f.storage_key,f.mime_type,f.byte_size,f.sha256 AS file_sha
      FROM account_enablement_documents d JOIN stored_files f ON f.tenant_id=d.tenant_id AND f.id=d.file_id WHERE d.tenant_id=$1 AND d.id=$2`,[claims.tenantId,claims.documentId])).rows[0];
    if(!row||row.file_id!==snapshot.fileId||row.sha256!==snapshot.sha256||row.file_sha!==snapshot.sha256||row.kind!==snapshot.kind)throw Error('EVIDENCE_METADATA_CHANGED');
    const bytes=await readConfinedEvidence(config.FILE_STORAGE_ROOT,{tenantId:claims.tenantId,storageKey:row.storage_key,sha256:row.sha256,byteSize:Number(row.byte_size),mimeType:row.mime_type});
    await audit(claims,'INSTITUTION_EVIDENCE_DELIVERED','SUCCESS',client);
    return {documentId:claims.documentId,sha256:row.sha256,byteSize:bytes.length,mimeType:row.mime_type,createdAt:row.created_at,bytes:bytes.toString('base64')};
   });
  },
  denied:claims=>audit(claims,'INSTITUTION_EVIDENCE_DENIED','DENIED')
 });
}

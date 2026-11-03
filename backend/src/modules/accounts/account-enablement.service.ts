import {financialOperatorOverview} from '../../core/policies/financial-operator.js';
import type {Request,Response} from 'express';
import {createHash} from 'node:crypto';
import {accountsRepository as repository} from './accounts.repository.js';
import {authOf,uuid} from '../../shared/http/request-helpers.js';
import {hasPermission} from '../../core/security/auth.middleware.js';
import {confirmSensitiveAction} from '../mfa/mfa.service.js';
import {audit} from '../../shared/utils.js';
import {readStoredFile,removeStoredFile,storeSecureFile,validateSecureUpload} from '../../shared/secure-file-storage.js';
import {ENABLEMENT_TERMS,ENABLEMENT_TERMS_VERSION,INSTITUTION_LINK_TERMS,INSTITUTION_LINK_TERMS_VERSION,enablementSchema,documentMetadata,declarationState,institutionIdentityProblems,institutionLinkSchema,institutionEndSchema,operatorNameSchema} from './account-enablement.rules.js';
import {assertCommercialAccess,classAuthorizationStatus,fail,type PlatformEligibility} from './account-gates.js';
import type {PoolClient} from 'pg';
async function owner(client:PoolClient,req:Request){const a=authOf(req);return Boolean((await client.query('SELECT account_declaration_owner_174($1,$2) AS owner',[a.tenantId,a.userId])).rows[0]?.owner);}
async function assertOwner(req:Request){const a=authOf(req);if(!await repository.withTenant(a.tenantId,c=>owner(c,req)))fail(403,'ACCOUNT_DECLARATION_OWNER_REQUIRED','Solo el propietario vigente puede gestionar esta declaración.');}
async function auditAccess(req:Request){const a=authOf(req);if(!hasPermission(a,'audit.view'))await assertOwner(req);}
export async function enablementOverview(req:Request){const a=authOf(req);return repository.withTenant(a.tenantId,async c=>{
 const canManage=await owner(c,req);const canReadEvidence=canManage||hasPermission(a,'audit.view');
 const row=(await c.query(`SELECT legal_name AS "legalName",tax_id AS "taxId",entity_type AS "entityType",tax_id_type AS "taxIdType",
 coalesce(is_valid_dominican_rnc_064(tax_id),false) AS "rncValid",
 -- Misma regla que Empresa y políticas: una identidad declarada no se sustituye.
 identity_declared_at IS NOT NULL AS "identityLocked",
 (now() AT TIME ZONE timezone)::date::text AS today,timezone FROM organizations WHERE id=$1`,[a.tenantId])).rows[0];
 const effective=await effectiveInstitution(c,a.tenantId);
 const financialOperator=await financialOperatorOverview(c,a.tenantId,canReadEvidence);
 const links=(await c.query(`SELECT id,legal_name AS "legalName",tax_id AS "taxId",representative_role AS "representativeRole",status,version,
   terms_version AS "termsVersion",document_ids AS "documentIds",requested_by_name AS "requestedByName",requested_at AS "requestedAt",reviewed_at AS "reviewedAt",review_reason AS "reviewReason",
   representation_valid_until::text AS "representationValidUntil",ended_at AS "endedAt",end_reason AS "endReason",terms_text AS "termsText"
   FROM account_institution_links WHERE tenant_id=$1 ORDER BY requested_at DESC`,[a.tenantId])).rows;
 const live=links.find(l=>l.status==='PENDING_REVIEW'||l.status==='APPROVED')??null;
 const operatorReviewRequired=Boolean(live&&live.termsVersion!==INSTITUTION_LINK_TERMS_VERSION);
 const identityProblems=institutionIdentityProblems({...row,effective:Boolean(effective),linkPending:live?.status==='PENDING_REVIEW'});
 if(operatorReviewRequired&&!financialOperator.current){identityProblems.splice(0,identityProblems.length,{code:'OPERATOR_REVIEW_REQUIRED',field:'institution',editable:false,message:'La aprobación anterior correspondía a Cuentas. Confirma y solicita la revisión de la institución como única operadora de préstamos, cuentas, Caja y Contabilidad antes de iniciar operaciones. El propietario debe retirar la solicitud o revocar la vinculación anterior y registrar la solicitud actualizada.'});}
 if(financialOperator.current&&!effective){
  const incomplete=financialOperator.current.source==='DIRECT'&&financialOperator.current.entityType==='COMPANY'&&(!financialOperator.current.taxId||!financialOperator.current.taxIdType);
  identityProblems.splice(0,identityProblems.length,{code:incomplete?'OPERATOR_IDENTITY_INCOMPLETE':financialOperator.current.source==='DIRECT'?'OPERATOR_FIXED':'REPRESENTATION_REQUIRED',field:'institution',editable:false,
   message:incomplete?'La identidad histórica de esta empresa quedó incompleta. Contacta al administrador para revisar su documentación y completar el registro de la misma entidad. No cambies la identificación de facturación.':financialOperator.current.source==='DIRECT'?'La identidad de la operadora ya está fijada. Los préstamos propios siguen disponibles; otra institución requiere una empresa distinta en AlgoCrédito. No cambies la identidad de facturación para habilitar ahorro.':'Renueva la representación de la misma institución. Su identidad, las obligaciones y las devoluciones autorizadas se conservan.'});
 }
 const billing={legalName:row.legalName,taxId:row.taxId,entityType:row.entityType};
 const institution={legalName:financialOperator.current?.legalName??effective?.legalName??row.legalName,taxId:financialOperator.current?.taxId??effective?.taxId??row.taxId,entityType:financialOperator.current?.entityType??(effective?'COMPANY':row.entityType),taxIdType:financialOperator.current?.taxIdType??(effective?'RNC':row.taxIdType),identityLocked:row.identityLocked,today:row.today,timezone:row.timezone,
  identityIssues:identityProblems.map(p=>p.message),identityStatus:identityProblems[0]?.code??'VALID',identityProblems,billing,
  financialOperator,operator:effective?{source:effective.source,legalName:effective.legalName,taxId:effective.taxId,linkId:effective.linkId}:null};

 const institutionLinks={current:live?{...live,operatorReviewRequired,operatorCompatible:!financialOperator.current||financialOperator.current.taxId===live.taxId,canWithdraw:canManage&&live.status==='PENDING_REVIEW',canRevoke:canManage&&live.status==='APPROVED'}:null,
  history:(canManage||hasPermission(a,'audit.view'))?links:[],canRequest:canManage&&!live&&financialOperator.current?.source!=='DIRECT',termsVersion:INSTITUTION_LINK_TERMS_VERSION,terms:INSTITUTION_LINK_TERMS};
 const types=(await c.query('SELECT code,label,is_available AS "isAvailable",regulatory_class AS "regulatoryClass" FROM account_product_types ORDER BY is_available DESC,code')).rows;
 const result=[];
 for(const type of types){
  const all=(await c.query(`SELECT d.*,d.actor_name AS "actorName",valid_from::text AS valid_from,valid_until::text AS valid_until FROM account_type_declarations d WHERE d.tenant_id=$1 AND product_type=$2 ORDER BY version DESC`,[a.tenantId,type.code])).rows;
  const current=all.find(x=>x.action!=='DRAFT')??null;
  const prohibited=(await c.query('SELECT account_platform_prohibited_174($1,$2) AS blocked',[a.tenantId,type.regulatoryClass])).rows[0].blocked;
  const legacy=await classAuthorizationStatus(c,a.tenantId,type.regulatoryClass);
  const reviewRecords=canReadEvidence?(await c.query(`SELECT e.declaration_id AS "declarationId",d.version AS "declarationVersion",e.state,e.public_note AS note,e.created_at AS "createdAt"
    FROM account_savings_review_events e JOIN account_type_declarations d ON d.tenant_id=e.tenant_id AND d.id=e.declaration_id
    WHERE e.tenant_id=$1 AND d.product_type=$2 ORDER BY e.created_at DESC,e.id DESC LIMIT 40`,[a.tenantId,type.code])).rows:[];
  const publicReview=(record:any)=>{if(!record)return null;const {declarationId:_id,...view}=record;return view;};
  const reviewHistory=reviewRecords.map(publicReview);const review=publicReview(reviewRecords.find(record=>record.declarationId===current?.id));
  const canDeclare=canManage&&type.isAvailable&&type.code==='SAVINGS_DEMAND'&&!prohibited;
  const awaitingReview=underPlatformReview(current,legacy.platformEligibility?.state,review?.state,institution.today);
  result.push({...type,legacy:canReadEvidence&&(legacy.latest||legacy.legacyUnsignedRecords)?{trusted:legacy.signatureVerified,action:legacy.latest?.action??null,authority:legacy.latest?.authority??null,reference:legacy.latest?.licenseReference??null,validUntil:legacy.latest?.validUntil??null,unsignedRecords:legacy.legacyUnsignedRecords}:null,state:platformState(prohibited?'PLATFORM_BLOCKED':current?(current.action==='ENABLED'&&financialOperator.current?.source==='REPRESENTED'&&!financialOperator.current.active?'REPRESENTATION_REQUIRED':current.action==='ENABLED'&&effective?.source==='REPRESENTED'&&!financialOperator.current?.accountsReady?'FISCAL_PROFILE_REQUIRED':current.action==='ENABLED'&&!sameInstitution(current,effective)?(current.tax_id===effective?.taxId?'DECLARATION_RENEWAL_REQUIRED':'INSTITUTION_CHANGED'):declarationState(current,institution.today)):legacy.signatureVerified===true&&legacy.platformEligibility?.legalBasisValid&&type.isAvailable?'SIGNED_ENABLED':all.length?'INCOMPLETE':'NOT_ENABLED',legacy.platformEligibility),
   eligibility:legacy.platformEligibility??null,review,reviewHistory,
   version:all[0]?.version??0,current:canReadEvidence?current:null,hasDraft:all[0]?.action==='DRAFT',
   canDeclare,
   // Una declaración presentada y en manos de AlgoCrédito no se edita ni se reenvía; solo se consulta.
   request:{underReview:awaitingReview,submittedAt:current?.action==='ENABLED'?current.created_at:null,submittedVersion:current?.action==='ENABLED'?current.version:null,canEdit:canDeclare&&!awaitingReview},
   history:canReadEvidence?all:[]});
 }
 const documents=canReadEvidence?(await c.query(`SELECT d.id,d.kind,d.reference,d.sha256,d.created_at AS "createdAt",f.original_name AS "originalName" FROM account_enablement_documents d JOIN stored_files f ON f.tenant_id=d.tenant_id AND f.id=d.file_id WHERE d.tenant_id=$1 ORDER BY d.created_at DESC`,[a.tenantId])).rows:[];
 return {institution,institutionLinks,canReviewFiscal:hasPermission(a,'accounting.view')&&hasPermission(a,'fiscal.view'),identityFingerprint:identityFingerprint(row,effective),types:result,documents,canManage,canReadEvidence,termsVersion:ENABLEMENT_TERMS_VERSION,terms:ENABLEMENT_TERMS};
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
  // Con la solicitud presentada en revisión no se guardan borradores ni se reenvía: solo la subsanación
  // que pide AlgoCrédito (información adicional o rechazo) admite una versión nueva. La suspensión sigue disponible.
  if(data.action!=='SUSPENDED'&&await declarationUnderReview(c,a.tenantId,type))fail(409,'ACCOUNT_DECLARATION_UNDER_REVIEW','Tu solicitud está en revisión. No puede modificarse ni enviarse de nuevo hasta que AlgoCrédito responda.');
  if(data.action==='ENABLED'&&(await c.query('SELECT account_platform_prohibited_174($1,$2) AS blocked',[a.tenantId,'DEPOSIT_TAKING'])).rows[0].blocked)fail(409,'ACCOUNT_PLATFORM_PROHIBITION','Hay una suspensión o revocación explícita que debe revisar la plataforma.');
  if(data.action==='ENABLED'){
   const files=(await c.query(`SELECT d.sha256,f.storage_key FROM account_enablement_documents d JOIN stored_files f ON f.tenant_id=d.tenant_id AND f.id=d.file_id WHERE d.tenant_id=$1 AND d.id=ANY($2::uuid[])`,[a.tenantId,data.documentIds])).rows;
   if(files.length!==data.documentIds.length)fail(422,'ACCOUNT_DECLARATION_DOCUMENT_INVALID','Selecciona documentos de esta institución.');
   for(const file of files){const bytes=await readStoredFile(file.storage_key);if(createHash('sha256').update(bytes).digest('hex')!==file.sha256)fail(409,'DOCUMENT_INTEGRITY_FAILED','No se pudo confirmar la integridad del respaldo.');}
  }
  const identity=(await c.query('SELECT legal_name AS "legalName",tax_id AS "taxId",entity_type AS "entityType" FROM organizations WHERE id=$1 FOR SHARE',[a.tenantId])).rows[0];
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('account-institution:'||$1::text,176))",[a.tenantId]);
  const effective=await effectiveInstitution(c,a.tenantId);
  if(identityFingerprint(identity,effective)!==data.identityFingerprint)fail(409,'ACCOUNT_INSTITUTION_IDENTITY_CHANGED','Los datos institucionales cambiaron. Revisa y confirma nuevamente.');
  //177 fija una única responsable de Caja/Mayor antes de habilitar; no reasigna historia.
  let issuer=effective?{legalName:effective.legalName,taxId:effective.taxId}:null;
  if(data.action==='SUSPENDED'){
   // La suspensión se registra a nombre de la institución de la declaración vigente si ya no es la efectiva.
   const last=(await c.query(`SELECT legal_name,tax_id,institution_link_id FROM account_type_declarations WHERE tenant_id=$1 AND product_type=$2 AND action<>'DRAFT' ORDER BY version DESC LIMIT 1`,[a.tenantId,type])).rows[0];
   if(last&&!sameInstitution(last,effective))issuer={legalName:last.legal_name,taxId:last.tax_id};
  }
  if(!issuer)fail(422,'ACCOUNT_INSTITUTION_IDENTITY_REQUIRED','Registra primero la institución que ofrece las cuentas.');
  if(data.action==='ENABLED'){
   await c.query('SELECT financial_operator_pin_177($1)',[a.tenantId]);
   if(effective?.source==='REPRESENTED'){
    if(data.fiscalMode==='WITHHOLDING_REQUIRED')fail(409,'ACCOUNT_OPERATOR_FISCAL_MODE_UNSUPPORTED','El tratamiento con retención todavía no está soportado. Conserva el borrador; no habilites cuentas con esa condición.');
    const representation=(await c.query(`SELECT d.sha256,f.storage_key FROM account_institution_links l
     JOIN account_enablement_documents d ON d.tenant_id=l.tenant_id AND d.id=ANY(l.document_ids)
     JOIN stored_files f ON f.tenant_id=d.tenant_id AND f.id=d.file_id AND f.sha256=d.sha256
     WHERE l.tenant_id=$1 AND l.id=$2`,[a.tenantId,effective.linkId])).rows;
    if(!representation.length)fail(409,'ACCOUNT_INSTITUTION_REPRESENTATION_EVIDENCE_REQUIRED','Revisa el respaldo de la representación.');
    for(const file of representation){if(createHash('sha256').update(await readStoredFile(file.storage_key)).digest('hex')!==file.sha256)fail(409,'DOCUMENT_INTEGRITY_FAILED','No se pudo confirmar la integridad del respaldo de representación.');}
    const fiscal=(await c.query(`SELECT EXISTS(SELECT 1 FROM fiscal_tax_profiles WHERE tenant_id=$1 AND status='ACTIVE'
     AND taxpayer_kind='COMPANY' AND taxpayer_id_type='RNC' AND taxpayer_id=$2 AND legal_name=$3) AS ready`,[a.tenantId,effective.taxId,effective.legalName])).rows[0].ready;
    if(!fiscal)fail(409,'ACCOUNT_OPERATOR_FISCAL_PROFILE_REQUIRED','Configura el perfil tributario de la institución operadora en Fiscalidad antes de habilitar cuentas.');
   }
  }
  const result=(await c.query(`INSERT INTO account_type_declarations(tenant_id,product_type,version,action,institution_kind,country,legal_name,tax_id,legal_reference,authority,fiscal_mode,valid_from,valid_until,document_ids,terms_version,accepted,identity_confirmed,reason,actor_id,idempotency_key,fingerprint)
   VALUES($1,$2,$3,$4,$5,$6,$20,$21,$7,$8,$9,$10::date,$11::date,$12::uuid[],$13,$14,$15,$16,$17,$18,$19) RETURNING id,version,action`,
   [a.tenantId,type,version+1,data.action,data.institutionKind,data.country,data.legalReference,data.authority,data.fiscalMode,data.validFrom,data.validUntil,data.documentIds,data.termsVersion,data.accepted,data.identityConfirmed,data.reason,a.userId,data.idempotencyKey,fingerprint,issuer.legalName,issuer.taxId])).rows[0];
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

/**
 * La declaración o la firma solo solicitan: sin la elegibilidad que decide AlgoCrédito
 * Admin (180) el tipo no está habilitado, aunque el expediente jurídico esté completo.
 */
function platformState(state:string,eligibility:PlatformEligibility|undefined){
 if(!eligibility||(state!=='DECLARED_ENABLED'&&state!=='SIGNED_ENABLED'))return state;
 if(eligibility.eligible)return eligibility.state==='LEGACY_TRANSITION'?'LEGACY_TRANSITION':state;
 return ({SUSPENDED:'PLATFORM_SUSPENDED',REVOKED:'PLATFORM_REVOKED',EXPIRED:'PLATFORM_EXPIRED'} as Record<string,string>)[eligibility.state]??'PLATFORM_REVIEW_PENDING';
}
/** Revisión abierta: declaración presentada, elegibilidad todavía sin decidir y sin pedido de subsanación. */
/**
 * Solicitud inicial abierta: enviada, sin concesión previa (PENDING_REVIEW) y vigente, y AlgoCrédito no
 * pidió cambios, ni la rechazó o canceló. Una renovación (RENEWAL_REVIEW) conserva el contrato 174:
 * la concesión anterior sigue vigente y el propietario puede actualizar su declaración.
 */
export function underPlatformReview(current:{action:string;valid_until?:string|null}|null|undefined,eligibilityState:string|null|undefined,reviewState:string|null|undefined,today?:string|null){
 if(current?.action!=='ENABLED'||eligibilityState!=='PENDING_REVIEW')return false;
 if(current.valid_until&&today&&current.valid_until<today)return false;
 return !['NEEDS_INFO','REJECTED','CANCELED'].includes(reviewState??'');
}
async function declarationUnderReview(c:PoolClient,tenantId:string,type:string){
 const row=(await c.query(`SELECT d.id,d.action,d.valid_until::text AS valid_until,t.regulatory_class AS "regulatoryClass",
   (SELECT (now() AT TIME ZONE o.timezone)::date::text FROM organizations o WHERE o.id=$1) AS today FROM account_product_types t
  LEFT JOIN LATERAL (SELECT id,action,valid_until FROM account_type_declarations WHERE tenant_id=$1 AND product_type=t.code AND action<>'DRAFT' ORDER BY version DESC LIMIT 1) d ON true
  WHERE t.code=$2`,[tenantId,type])).rows[0];
 if(!row?.id)return false;
 const state=(await c.query('SELECT account_platform_eligibility_state_180($1,$2) AS state',[tenantId,row.regulatoryClass])).rows[0]?.state;
 const review=(await c.query('SELECT state FROM account_savings_review_events WHERE tenant_id=$1 AND declaration_id=$2 ORDER BY created_at DESC,id DESC LIMIT 1',[tenantId,row.id])).rows[0]?.state;
 return underPlatformReview(row,state,review,row.today);
}
type Effective={source:'DIRECT'|'REPRESENTED';legalName:string;taxId:string;linkId:string|null};
async function effectiveInstitution(c:PoolClient,tenantId:string):Promise<Effective|null>{
 const row=(await c.query(`SELECT source,legal_name AS "legalName",tax_id AS "taxId",link_id AS "linkId" FROM account_effective_institution_176($1)`,[tenantId])).rows[0];
 return row??null;
}
/** Huella de la identidad que respalda una declaración: la institución efectiva o, sin ella, la de facturación. */
function identityFingerprint(billing:{legalName:string|null;taxId:string|null;entityType:string|null},effective:Effective|null){
 const parts=effective?[effective.source,effective.legalName,effective.taxId,effective.linkId]:[billing.legalName,billing.taxId,billing.entityType];
 return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
function sameInstitution(d:{tax_id:string;institution_link_id:string|null},e:Effective|null){return Boolean(e)&&d.tax_id===e!.taxId&&(d.institution_link_id??null)===e!.linkId;}
async function lockedLink(c:PoolClient,tenantId:string,id:string){
 const row=(await c.query('SELECT id,status,version FROM account_institution_links WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[tenantId,id])).rows[0];
 if(!row)fail(404,'ACCOUNT_INSTITUTION_LINK_NOT_FOUND','Vinculación no encontrada.');return row;
}
/**
 * El propietario registra la institución que representa (176): identidad jurídica, cargo y
 * documento de representación. Nace en revisión; solo la plataforma la aprueba o rechaza.
 * Un RNC tecleado no prueba nada: sin aprobación no hay institución operadora.
 */
export async function requestInstitutionLink(req:Request){
 await assertOwner(req);const a=authOf(req);const data=institutionLinkSchema.parse(req.body);
 await confirmSensitiveAction(a,data.password,data.totpCode);
 const {password:_p,totpCode:_t,...safe}=data;
 const intent:{[key:string]:unknown}={...safe,documentIds:[...safe.documentIds].sort()};
 if(data.representationValidUntil===null)delete intent['representationValidUntil'];
 const fingerprint=createHash('sha256').update(JSON.stringify(intent)).digest('hex');
 return repository.withTenant(a.tenantId,async c=>{
  if(!await owner(c,req))fail(403,'ACCOUNT_DECLARATION_OWNER_REQUIRED','El propietario cambió.');
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('account-institution:'||$1::text,176))",[a.tenantId]);
  const existing=(await c.query('SELECT id,status,version,fingerprint FROM account_institution_links WHERE tenant_id=$1 AND idempotency_key=$2',[a.tenantId,data.idempotencyKey])).rows[0];
  if(existing){if(existing.fingerprint!==fingerprint)fail(409,'IDEMPOTENCY_CONFLICT','Esta solicitud ya se utilizó con otros datos.');return {id:existing.id,status:existing.status,version:existing.version,replayed:true};}
  if(data.termsVersion!==INSTITUTION_LINK_TERMS_VERSION)fail(409,'ACCOUNT_INSTITUTION_TERMS_CHANGED','Actualiza y confirma la declaración de operadora única antes de enviar una nueva solicitud.');
  if((await c.query("SELECT 1 FROM account_institution_links WHERE tenant_id=$1 AND status IN ('PENDING_REVIEW','APPROVED')",[a.tenantId])).rowCount)
   fail(409,'ACCOUNT_INSTITUTION_LINK_EXISTS','Ya hay una institución vinculada o en revisión.');
  const row=(await c.query(`INSERT INTO account_institution_links(tenant_id,legal_name,tax_id,representative_role,document_ids,terms_version,owner_confirmed,requested_by,idempotency_key,fingerprint,representation_valid_until)
   VALUES($1,$2,$3,$4,$5::uuid[],$6,$7,$8,$9,$10,$11::date) RETURNING id,status,version`,
   [a.tenantId,data.legalName,data.taxId,data.representativeRole,data.documentIds,data.termsVersion,data.ownerConfirmed,a.userId,data.idempotencyKey,fingerprint,data.representationValidUntil])).rows[0];
  await audit(c,a.tenantId,a.userId,'ACCOUNT_INSTITUTION_LINK_REQUESTED','account-institution-link',row.id,{documentCount:data.documentIds.length,termsVersion:data.termsVersion});
  return row;
 });
}
/** El propietario retira una solicitud en revisión o revoca una vinculación aprobada; la historia se conserva. */
export async function endInstitutionLink(req:Request,kind:'WITHDRAWN'|'REVOKED'){
 await assertOwner(req);const a=authOf(req);const id=uuid.parse(req.params.linkId);const data=institutionEndSchema.parse(req.body);
 await confirmSensitiveAction(a,data.password,data.totpCode);
 return repository.withTenant(a.tenantId,async c=>{
  if(!await owner(c,req))fail(403,'ACCOUNT_DECLARATION_OWNER_REQUIRED','El propietario cambió.');
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('account-institution:'||$1::text,176))",[a.tenantId]);
  const link=await lockedLink(c,a.tenantId,id);
  if(link.version!==data.expectedVersion)fail(409,'ACCOUNT_INSTITUTION_LINK_STALE','La vinculación cambió. Actualiza antes de continuar.');
  if(link.status!==(kind==='WITHDRAWN'?'PENDING_REVIEW':'APPROVED'))fail(409,'ACCOUNT_INSTITUTION_LINK_TRANSITION_INVALID','La vinculación no está en un estado que permita esta acción.');
  const row=(await c.query(`UPDATE account_institution_links SET status=$3,ended_by=$4,end_reason=$5,version=version+1 WHERE tenant_id=$1 AND id=$2 RETURNING id,status,version`,
   [a.tenantId,id,kind,a.userId,data.reason])).rows[0];
  await audit(c,a.tenantId,a.userId,'ACCOUNT_INSTITUTION_LINK_'+kind,'account-institution-link',id,{version:row.version});
  return row;
 });
}

/** Same legal person, documented new name. Representation renewals use independent review176. */
export async function updateOperatorName(req:Request){
 await assertOwner(req);const a=authOf(req);const data=operatorNameSchema.parse(req.body);
 await confirmSensitiveAction(a,data.password,data.totpCode);
 const {password:_p,totpCode:_t,...safe}=data;
 const fingerprint=createHash('sha256').update(JSON.stringify({...safe,documentIds:[...safe.documentIds].sort()})).digest('hex');
 return repository.withTenant(a.tenantId,async c=>{
  if(!await owner(c,req))fail(403,'ACCOUNT_DECLARATION_OWNER_REQUIRED','El propietario cambió.');
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('financial-operator:'||$1::text,177))",[a.tenantId]);
  const known=(await c.query('SELECT version,fingerprint FROM tenant_operator_versions WHERE tenant_id=$1 AND idempotency_key=$2',[a.tenantId,data.idempotencyKey])).rows[0];
  if(known){if(known.fingerprint!==fingerprint)fail(409,'IDEMPOTENCY_CONFLICT','La solicitud ya se utilizó con otros datos.');return {version:known.version,replayed:true};}
  const current=(await c.query('SELECT * FROM financial_operator_current_177($1)',[a.tenantId])).rows[0];
  if(!current||current.source!=='DIRECT')fail(409,'FINANCIAL_OPERATOR_NAME_REVIEW_REQUIRED','La institución representada debe actualizar su razón social mediante una nueva revisión de representación de la misma entidad.');
  if(current.version!==data.expectedVersion)fail(409,'FINANCIAL_OPERATOR_STALE','La identidad operadora cambió. Actualiza antes de continuar.');
  const files=(await c.query(`SELECT d.sha256,f.storage_key FROM account_enablement_documents d JOIN stored_files f
   ON f.tenant_id=d.tenant_id AND f.id=d.file_id WHERE d.tenant_id=$1 AND d.id=ANY($2::uuid[]) AND d.kind='LEGAL_BASIS'`,[a.tenantId,data.documentIds])).rows;
  if(files.length!==data.documentIds.length)fail(422,'FINANCIAL_OPERATOR_NAME_EVIDENCE_REQUIRED','Selecciona respaldo legal del cambio de nombre de la misma entidad.');
  for(const file of files){if(createHash('sha256').update(await readStoredFile(file.storage_key)).digest('hex')!==file.sha256)fail(409,'DOCUMENT_INTEGRITY_FAILED','No se pudo confirmar la integridad del respaldo.');}
  const row=(await c.query(`INSERT INTO tenant_operator_versions(tenant_id,version,source,entity_type,tax_id_type,tax_id,legal_name,origin,reason,actor_id,document_ids,idempotency_key,fingerprint)
   VALUES($1,$2,'DIRECT',$3,$4,$5,$6,'NAME_UPDATE',$7,$8,$9::uuid[],$10,$11) RETURNING version`,
   [a.tenantId,current.version+1,current.entity_type,current.tax_id_type,current.tax_id,data.legalName,data.reason,a.userId,data.documentIds,data.idempotencyKey,fingerprint])).rows[0];
  await audit(c,a.tenantId,a.userId,'FINANCIAL_OPERATOR_NAME_UPDATED','organization',a.tenantId,{version:row.version,documentCount:data.documentIds.length});return row;
 });
}

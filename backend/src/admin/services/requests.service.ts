import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {sendPlatformMail} from '../../shared/platform-mail.js';
import { internalPlatformRepository as platform } from '../../modules/internal-platform/internal-platform.repository.js';
import type { InternalMutationContext } from '../../modules/internal-platform/internal-platform.types.js';
import type { AdminConfig } from '../config.js';
import { canonicalFingerprint } from '../crypto.js';
import { adminQuery, adminTx, integrationQuery, integrationTx } from '../db.js';
import { AdminError, ctx, principal, writeAudit } from '../http.js';
import {cancelCommand,claimCommand,deliverCommand,lockAdminAuthority,type IntegrationCommand} from '../integration.js';
import { requireRecentReauth } from '../auth.js';
import {
  CRITICAL_REQUEST_TYPES,
  PERMISSIONS,
  REQUEST_POLICY,
  REQUEST_TYPES,
  requestCapability,
  type AdminRequestType
} from '../rbac.js';
import { assertDecisionStillValid, assertIdentityStable, assertIndependentGrant, assertNotSelfTarget } from '../safeguards.js';
import { pageSchema } from './tenants.service.js';
import { executeSavingsDecision, isSavingsRequest, savingsPayloadSchemas, validateSavingsRequest } from './savings.service.js';
import { TAKEOVER_WINDOW_HOURS } from './users.service.js';

const idempotencyKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{11,79}$/);
const reason = z.string().trim().min(10).max(1000);

const payloadSchemas: Record<AdminRequestType, z.ZodTypeAny> = {
  USER_MFA_RESET: z.object({ tenantId: z.string().guid('Invalid uuid').optional(), revokePasskeys: z.boolean().default(true) }).strict(),
  USER_ACCESS_UNLOCK: z.object({ tenantId: z.string().guid('Invalid uuid').optional() }).strict(),
  TENANT_SUSPEND: z.object({}).strict(),
  TENANT_REACTIVATE: z.object({}).strict(),
  TRIAL_EXTEND: z.object({ days: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(90) }).strict(),
  TRIAL_GRANT_14_DAYS: z.object({}).strict(),
  ...savingsPayloadSchemas
};

export const createRequestSchema = z.object({
  type: z.enum(REQUEST_TYPES),
  tenantId: z.string().guid('Invalid uuid').optional(),
  targetUserId: z.string().guid('Invalid uuid').optional(),
  payload: z.record(z.string(), z.unknown()).default({}),
  reason,
  idempotencyKey
}).strict();

export const listRequestsSchema = pageSchema.extend({
  status: z.enum(['PENDING', 'IN_REVIEW', 'NEEDS_INFO', 'APPROVED', 'REJECTED', 'EXECUTED', 'CANCELED', 'OPEN']).optional(),
  type: z.enum(REQUEST_TYPES).optional(),
  mine: z.enum(['true', 'false']).optional()
}).strict();

export const transitionSchema = z.object({
  action: z.enum(['START_REVIEW', 'REQUEST_INFO', 'PROVIDE_INFO', 'APPROVE', 'REJECT', 'CANCEL', 'VERIFY_IDENTITY']),
  expectedVersion: z.number().refine(Number.isInteger, 'Expected integer, received float').positive(),
  note: z.string().trim().min(3).max(1000).optional(),
  identityVerification: z.object({
    method: z.enum(['VIDEO_CALL_WITH_ID', 'IN_PERSON_ID', 'CALLBACK_REGISTERED_PHONE', 'TENANT_OWNER_CONFIRMATION']),
    reference: z.string().trim().min(3).max(200)
  }).strict().optional()
}).strict();

export const executeSchema = z.object({ expectedVersion: z.number().refine(Number.isInteger, 'Expected integer, received float').positive() }).strict();

const COLUMNS = `r.id,r.request_type AS type,r.status,r.subject_tenant_id AS "tenantId",r.target_user_id AS "targetUserId",
  r.payload,r.reason,r.identity_verification AS "identityVerification",
  r.requested_by AS "requestedBy",rq.display_name AS "requestedByName",r.requested_at AS "requestedAt",
  r.reviewer_id AS "reviewerId",rv.display_name AS "reviewerName",r.reviewed_at AS "reviewedAt",r.review_note AS "reviewNote",
  r.executed_by AS "executedBy",ex.display_name AS "executedByName",r.executed_at AS "executedAt",r.execution_result AS "executionResult",
  r.last_error AS "lastError",r.version,r.updated_at AS "updatedAt",(SELECT actor_id FROM platform_admin_integration_commands c WHERE c.admin_request_id=r.id) AS "executionActorId"`;
const FROM = `FROM platform_admin_requests r
  JOIN platform_admin_users rq ON rq.id=r.requested_by LEFT JOIN platform_admin_users rv ON rv.id=r.reviewer_id
  LEFT JOIN platform_admin_users ex ON ex.id=r.executed_by`;

type CapabilityRow = { type: AdminRequestType; requestedBy: string; status: string; executionActorId?:string|null };
function capabilities(req: Request, raw: unknown) {
  const row = raw as CapabilityRow;
  const admin = principal(req);
  const mine = row.requestedBy === admin.adminId;
  const approve = requestCapability(admin.roles, row.type, 'approve') && !mine;
  return {
    canReview: approve && ['PENDING', 'IN_REVIEW'].includes(row.status),
    canVerifyIdentity: row.type === 'USER_MFA_RESET' && !mine && admin.permissions.includes('requests.identity.verify')
      && ['PENDING', 'IN_REVIEW'].includes(row.status),
    canProvideInfo: mine && row.status === 'NEEDS_INFO',
    canCancel: (mine && ['PENDING', 'IN_REVIEW', 'NEEDS_INFO'].includes(row.status)) || (approve && row.status === 'APPROVED' && (!row.executionActorId || row.executionActorId===admin.adminId)),
    canExecute: !mine && requestCapability(admin.roles, row.type, 'execute') && row.status === 'APPROVED' && (!row.executionActorId || row.executionActorId===admin.adminId)
  };
}

async function hydrateTargets(rows:Array<Record<string,any>>){
 const tenants=[...new Set(rows.map(r=>r.tenantId).filter(Boolean))],users=[...new Set(rows.map(r=>r.targetUserId).filter(Boolean))];
 const [orgs,people]=await Promise.all([integrationQuery('SELECT id,name FROM organizations WHERE id=ANY($1::uuid[])',[tenants]),integrationQuery('SELECT id,name,email FROM users WHERE id=ANY($1::uuid[])',[users])]);
 return rows.map(row=>({...row,tenantName:orgs.rows.find(o=>o.id===row.tenantId)?.name??null,targetName:people.rows.find(u=>u.id===row.targetUserId)?.name??null,targetEmail:people.rows.find(u=>u.id===row.targetUserId)?.email??null}));
}

export async function listRequests(req: Request, input: z.infer<typeof listRequestsSchema>) {
  const admin = principal(req);
  const conditions = [`($1::text IS NULL OR r.status=$1 OR ($1='OPEN' AND r.status IN ('PENDING','IN_REVIEW','NEEDS_INFO','APPROVED')))`,
    '($2::text IS NULL OR r.request_type=$2)', '($3::uuid IS NULL OR r.requested_by=$3)'];
  const values = [input.status ?? null, input.type ?? null, input.mine === 'true' ? admin.adminId : null];
  const [rows, total] = await Promise.all([
    adminQuery(`SELECT ${COLUMNS} ${FROM} WHERE ${conditions.join(' AND ')} ORDER BY r.requested_at DESC,r.id DESC LIMIT $4 OFFSET $5`,
      [...values, input.limit, input.offset]),
    adminQuery(`SELECT count(*)::int AS total FROM platform_admin_requests r WHERE ${conditions.join(' AND ')}`, values)
  ]);
  return { items: (await hydrateTargets(rows.rows)).map((row) => ({ ...row, capabilities: capabilities(req, row) })),
    total: total.rows[0]?.total ?? 0, limit: input.limit, offset: input.offset };
}

export async function requestDetail(req: Request, id: string) {
  const row = (await adminQuery(`SELECT ${COLUMNS} ${FROM} WHERE r.id=$1`, [z.string().guid('Invalid uuid').parse(id)])).rows[0];
  if (!row) throw new AdminError(404, 'REQUEST_NOT_FOUND', 'Solicitud no encontrada.');
  const events = (await adminQuery(`SELECT e.version,e.from_status AS "fromStatus",e.to_status AS "toStatus",e.note,
      e.created_at AS "createdAt",a.display_name AS "actorName" FROM platform_admin_request_events e
      JOIN platform_admin_users a ON a.id=e.actor_id WHERE e.request_id=$1 ORDER BY e.version`, [row.id])).rows;
  return { ...(await hydrateTargets([row]))[0], events, capabilities: capabilities(req, row) };
}

async function recoveryParticipation(client: Pick<PoolClient, 'query'>, userId: string, adminIds: string[]) {
  const result = await client.query(`SELECT 1 FROM password_recovery_tokens WHERE user_id=$1 AND admin_user_id=ANY($2::uuid[])
    AND created_at>now()-make_interval(hours=>$3::int) LIMIT 1`, [userId, adminIds, TAKEOVER_WINDOW_HOURS]);
  return Boolean(result.rowCount);
}

export async function createRequest(req: Request, config: AdminConfig, input: z.infer<typeof createRequestSchema>) {
  const admin = principal(req);
  if (!requestCapability(admin.roles, input.type, 'request')) {
    throw new AdminError(403, 'ADMIN_PERMISSION_DENIED', 'Tu rol no permite solicitar esta operación.');
  }
  const payload = payloadSchemas[input.type].parse(input.payload) as Record<string, unknown>;
  const userType = input.type === 'USER_MFA_RESET' || input.type === 'USER_ACCESS_UNLOCK';
  if (userType ? !input.targetUserId : !input.tenantId) {
    throw new AdminError(400, 'REQUEST_TARGET_REQUIRED', userType ? 'Indica el usuario.' : 'Indica la empresa.');
  }
  if (input.type === 'TRIAL_EXTEND' && Number(payload.days) > config.ADMIN_TRIAL_MAX_EXTENSION_DAYS) {
    throw new AdminError(422, 'TRIAL_EXTENSION_LIMIT', `La extensión máxima es de ${config.ADMIN_TRIAL_MAX_EXTENSION_DAYS} días.`);
  }
  const tenantId = userType ? (payload.tenantId as string | undefined) ?? null : input.tenantId!;
  const fingerprint = canonicalFingerprint({ type: input.type, tenantId, targetUserId: input.targetUserId ?? null, payload, reason: input.reason });
  return adminTx(async (client) => {
    await lockAdminAuthority(client,req);
    const prior = (await client.query(`SELECT id,request_fingerprint FROM platform_admin_requests WHERE requested_by=$1 AND idempotency_key=$2`,
      [admin.adminId, input.idempotencyKey])).rows[0];
    if (prior) {
      if (prior.request_fingerprint !== fingerprint) throw new AdminError(409, 'IDEMPOTENCY_KEY_REUSED', 'La clave ya se usó con otra solicitud.');
      return { id: prior.id, replayed: true };
    }
    if (userType) {
      const user = (await integrationQuery('SELECT id,email FROM users WHERE id=$1', [input.targetUserId])).rows[0];
      if (!user) throw new AdminError(404, 'USER_NOT_FOUND', 'Usuario no encontrado.');
      assertNotSelfTarget(req, user.email);
      if (input.type === 'USER_MFA_RESET') await assertIdentityStable(input.targetUserId!, config.ADMIN_IDENTITY_CHANGE_COOLDOWN_HOURS);
      if (tenantId && !(await integrationQuery('SELECT 1 FROM admin_integration_memberships_179() WHERE user_id=$1 AND tenant_id=$2', [input.targetUserId, tenantId])).rowCount) {
        throw new AdminError(404, 'MEMBERSHIP_NOT_FOUND', 'El usuario no pertenece a esa empresa.');
      }
      if (input.type === 'USER_MFA_RESET' && await recoveryParticipation({query:integrationQuery} as Pick<PoolClient,'query'>, input.targetUserId!, [admin.adminId])) {
        throw new AdminError(409, 'TAKEOVER_SEGREGATION', 'Iniciaste una recuperación de contraseña de este usuario: otra persona debe solicitar el reset de MFA.');
      }
    } else if (!(await integrationQuery('SELECT 1 FROM organizations WHERE id=$1', [tenantId])).rowCount) {
      throw new AdminError(404, 'TENANT_NOT_FOUND', 'Empresa no encontrada.');
    } else if (isSavingsRequest(input.type)) {
      await validateSavingsRequest(req, input.type, tenantId!, payload);
    }
    const inserted = (await client.query(`INSERT INTO platform_admin_requests(request_type,subject_tenant_id,target_user_id,payload,reason,
        requested_by,last_actor_id,idempotency_key,request_fingerprint) VALUES($1,$2,$3,$4,$5,$6,$6,$7,$8) RETURNING id`,
      [input.type, tenantId, userType ? input.targetUserId : null, payload, input.reason, admin.adminId, input.idempotencyKey, fingerprint])).rows[0];
    if(input.type==='USER_MFA_RESET')await integrationTx(main=>registerInterlocks(main,input.targetUserId!,[admin.adminId],inserted.id));
    await writeAudit(req, { action: 'ADMIN_REQUEST_CREATED', outcome: 'SUCCESS', targetType: 'admin_request', targetId: inserted.id,
      tenantId, reason: input.reason, metadata: { type: input.type } }, client);
    return { id: inserted.id as string, replayed: false };
  });
}

export async function transitionRequest(req: Request, id: string, input: z.infer<typeof transitionSchema>) {
  const admin = principal(req);
  const requestId = z.string().guid('Invalid uuid').parse(id);
  return adminTx(async (client) => {
    await lockAdminAuthority(client,req);
    const row = (await client.query(`SELECT id,request_type AS type,status,version,requested_by AS "requestedBy",subject_tenant_id AS "tenantId",
        target_user_id AS "targetUserId",identity_verification AS "identityVerification"
      FROM platform_admin_requests WHERE id=$1 FOR UPDATE`, [requestId])).rows[0];
    if (!row) throw new AdminError(404, 'REQUEST_NOT_FOUND', 'Solicitud no encontrada.');
    if (row.version !== input.expectedVersion) throw new AdminError(409, 'REQUEST_STALE', 'La solicitud cambió. Vuelve a consultarla.');
    const can = capabilities(req, row);
    if (row.targetUserId && ['APPROVE', 'VERIFY_IDENTITY'].includes(input.action)) {
      assertNotSelfTarget(req, (await integrationQuery('SELECT email FROM users WHERE id=$1', [row.targetUserId])).rows[0]?.email);
    }
    const set: string[] = [];
    const values: unknown[] = [row.id, admin.adminId, input.note ?? null];
    let nextStatus = row.status as string;
    switch (input.action) {
      case 'START_REVIEW':
        if (!can.canReview || row.status !== 'PENDING') throw denied();
        nextStatus = 'IN_REVIEW'; break;
      case 'REQUEST_INFO':
        if (!can.canReview) throw denied();
        requireNote(input.note); nextStatus = 'NEEDS_INFO'; break;
      case 'PROVIDE_INFO':
        if (!can.canProvideInfo) throw denied();
        requireNote(input.note); nextStatus = 'PENDING'; break;
      case 'APPROVE':
      case 'REJECT':
        if (!can.canReview) throw denied();
        requireNote(input.note);
        if (input.action === 'APPROVE' && row.type === 'USER_MFA_RESET' && row.targetUserId
          && await recoveryParticipation({query:integrationQuery} as Pick<PoolClient,'query'>, row.targetUserId, [admin.adminId, row.requestedBy])) {
          throw new AdminError(409, 'TAKEOVER_SEGREGATION', 'Quien solicitó o aprueba inició una recuperación de contraseña de este usuario.');
        }
        if (input.action === 'APPROVE') {
          await assertIndependentGrant(client, admin.adminId, REQUEST_POLICY[row.type as AdminRequestType].approve,
            [row.requestedBy, row.identityVerification?.verifiedBy]);
        }
        nextStatus = input.action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
        set.push('reviewer_id=$2', 'review_note=$3');
        break;
      case 'CANCEL':
        if (!can.canCancel) throw denied();
        requireNote(input.note); nextStatus = 'CANCELED'; break;
      case 'VERIFY_IDENTITY':
        if (!can.canVerifyIdentity || !input.identityVerification) throw denied();
        if (row.identityVerification) throw new AdminError(409, 'IDENTITY_ALREADY_VERIFIED', 'La identidad ya fue verificada.');
        await assertIndependentGrant(client, admin.adminId, PERMISSIONS['requests.identity.verify'], [row.requestedBy]);
        values.push({ ...input.identityVerification, verifiedBy: admin.adminId, verifiedAt: new Date().toISOString() });
        set.push(`identity_verification=$${values.length}`);
        break;
    }
    if(nextStatus==='CANCELED'){
      const command=(await client.query<IntegrationCommand>('SELECT * FROM platform_admin_integration_commands WHERE admin_request_id=$1',[row.id])).rows[0];
      if(command){await cancelCommand(req,command);await client.query('INSERT INTO platform_admin_command_cancellations(command_id,actor_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[command.id,admin.adminId]);}
    }
    if(row.type==='USER_MFA_RESET'&&['APPROVE','VERIFY_IDENTITY'].includes(input.action))await integrationTx(main=>registerInterlocks(main,row.targetUserId,[admin.adminId,row.requestedBy],row.id));
    values.push(nextStatus);
    await client.query(`UPDATE platform_admin_requests SET status=$${values.length},last_actor_id=$2,last_note=$3,version=version+1
      ${set.length ? ',' + set.join(',') : ''} WHERE id=$1`, values);
    await writeAudit(req, { action: `ADMIN_REQUEST_${input.action}`, outcome: 'SUCCESS', targetType: 'admin_request', targetId: row.id,
      tenantId: row.tenantId, reason: input.note ?? null, metadata: { type: row.type, from: row.status, to: nextStatus } }, client);
    return { id: row.id, status: nextStatus, version: row.version + 1 };
  });
}

function denied() {
  return new AdminError(403, 'REQUEST_ACTION_FORBIDDEN', 'Tu rol o tu participación en la solicitud no permiten esta acción.');
}

function requireNote(note: string | undefined) {
  if (!note) throw new AdminError(400, 'NOTE_REQUIRED', 'Escribe el motivo.');
}

function internalContext(req: Request, requestId: string, adminId: string, fingerprint: string): InternalMutationContext {
  const context = ctx(req);
  return { clientId: 'algocredito-admin', keyId: 'admin-session', correlationId: context.requestId, actorId: adminId,
    idempotencyKey: `admreq:${requestId}`, bodyHash: fingerprint, requestId: context.requestId,
    ipAddress: context.ip, userAgent: context.userAgent };
}

/** Entrega recuperable entre dos bases; nunca se presume un COMMIT distribuido. */
export async function executeRequest(req:Request,config:AdminConfig,id:string,expectedVersion:number){
 const admin=principal(req),requestId=z.string().guid('Invalid uuid').parse(id);
 const command=await adminTx(async client=>{
  const row=(await client.query(`SELECT id,request_type AS type,status,version,payload,reason,subject_tenant_id AS "tenantId",target_user_id AS "targetUserId",requested_by AS "requestedBy",reviewer_id AS "reviewerId",reviewed_at AS "reviewedAt",identity_verification AS "identityVerification",request_fingerprint AS fingerprint,execution_result FROM platform_admin_requests WHERE id=$1 FOR UPDATE`,[requestId])).rows[0];
  if(!row)throw new AdminError(404,'REQUEST_NOT_FOUND','Solicitud no encontrada.');
  if(!capabilities(req,row).canExecute)throw denied();
  if(row.version!==expectedVersion)throw new AdminError(409,'REQUEST_STALE','La solicitud cambió. Vuelve a consultarla.');
  if(CRITICAL_REQUEST_TYPES.has(row.type))requireRecentReauth(config,req);
  // Sin efecto todavía: aprobación vigente, aprobadores activos, autoridad independiente y titular ajeno.
  if(row.status==='APPROVED'){
   const verifier=row.identityVerification?.verifiedBy as string|undefined;
   if(CRITICAL_REQUEST_TYPES.has(row.type))await assertDecisionStillValid(client,{reviewerId:row.reviewerId,reviewedAt:row.reviewedAt,verifierId:verifier,
    verifiedAt:row.identityVerification?.verifiedAt,approveRoles:REQUEST_POLICY[row.type as AdminRequestType].approve,
    verifyRoles:row.type==='USER_MFA_RESET'?PERMISSIONS['requests.identity.verify']:undefined,ttlHours:config.ADMIN_APPROVAL_TTL_HOURS});
   await assertIndependentGrant(client,admin.adminId,REQUEST_POLICY[row.type as AdminRequestType].execute,[row.requestedBy,row.reviewerId,verifier]);
   if(row.targetUserId){
    assertNotSelfTarget(req,(await integrationQuery('SELECT email FROM users WHERE id=$1',[row.targetUserId])).rows[0]?.email);
    if(row.type==='USER_MFA_RESET')await assertIdentityStable(row.targetUserId,config.ADMIN_IDENTITY_CHANGE_COOLDOWN_HOURS);
   }
  }
  return claimCommand(client,req,{key:`admreq:${requestId}`,operation:row.type,fingerprint:row.fingerprint,requestId});
 });
 let completedUserId:string|null=null;
 try{
  const effect=await adminTx(async client=>{
   const row=(await client.query(`SELECT id,request_type AS type,status,version,payload,reason,subject_tenant_id AS "tenantId",target_user_id AS "targetUserId",requested_by AS "requestedBy",reviewer_id AS "reviewerId",request_fingerprint AS fingerprint,execution_result FROM platform_admin_requests WHERE id=$1 FOR UPDATE`,[requestId])).rows[0];
   if(row.status==='EXECUTED')return row.execution_result;
   if(row.status!=='APPROVED')throw new AdminError(409,'REQUEST_NOT_APPROVED','La solicitud ya no está aprobada.');
   const roles=await lockAdminAuthority(client,req);
   if(row.type==='USER_MFA_RESET')completedUserId=row.targetUserId;
   const result=await deliverCommand(req,command,roles,{tenantId:row.tenantId,targetUserId:row.targetUserId,requestedBy:row.requestedBy,reviewerId:row.reviewerId},async main=>{
    if(row.type==='USER_MFA_RESET'){
     await registerInterlocks(main,row.targetUserId,[admin.adminId,row.requestedBy,row.reviewerId],row.id);
     return resetUserMfa(main,row.targetUserId,row.payload,admin.adminId);
    }
    if(row.type==='USER_ACCESS_UNLOCK')return unlockUser(main,row.targetUserId,row.payload);
    if(isSavingsRequest(row.type))return executeSavingsDecision(req,main,row);
    const tenantId=row.tenantId as string,context=internalContext(req,row.id,admin.adminId,row.fingerprint);
    const effect=await platform.executeIdempotent(main,tenantId,row.type,context,async()=>{
     switch(row.type as AdminRequestType){
      case 'TENANT_SUSPEND':await platform.suspendTenant(main,tenantId,admin.adminId,row.reason);break;
      case 'TENANT_REACTIVATE':await platform.reactivateTenant(main,tenantId);break;
      case 'TRIAL_EXTEND':{
       const days=Number(row.payload.days);if(days>config.ADMIN_TRIAL_MAX_EXTENSION_DAYS)throw new AdminError(422,'TRIAL_EXTENSION_LIMIT','Extensión fuera del límite.');
       await platform.closeExpiredTrialPeriod(main,tenantId);await platform.extendTrial(main,tenantId,days);break;
      }
      case 'TRIAL_GRANT_14_DAYS':{
       const grants=Number((await main.query('SELECT count(*) FROM subscription_trial_periods WHERE tenant_id=$1',[tenantId])).rows[0].count);
       if(grants>=config.ADMIN_TRIAL_MAX_GRANTS)throw new AdminError(409,'TRIAL_GRANT_LIMIT',`La empresa ya tuvo ${grants} períodos de prueba.`);
       await platform.grantTrial14Days(main,tenantId,admin.adminId,row.reason);break;
      }
      default:throw new AdminError(400,'REQUEST_TYPE_UNSUPPORTED','Tipo no admitido.');
     }
     const snapshot=await platform.tenantSnapshot(main,tenantId);return {tenantStatus:snapshot.status,trialEndsAt:snapshot.trial?.endsAt??null,suspendedAt:snapshot.suspendedAt};
    });
    await platform.recordInternalAudit({tenantId,clientId:context.clientId,keyId:context.keyId,actorId:admin.adminId,action:`PLATFORM_${row.type}`,outcome:'SUCCESS',reason:row.reason,idempotencyKey:context.idempotencyKey,requestId:context.requestId,correlationId:context.correlationId,ipAddress:context.ipAddress,userAgent:context.userAgent,metadata:{adminRequestId:row.id}},main);
    return effect.body as Record<string,unknown>;
   });
   await client.query(`UPDATE platform_admin_requests SET status='EXECUTED',executed_by=$2,last_actor_id=$2,last_note=NULL,execution_result=$3,last_error=NULL,version=version+1 WHERE id=$1`,[row.id,admin.adminId,result]);
   await writeAudit(req,{action:'ADMIN_REQUEST_EXECUTED',outcome:'SUCCESS',targetType:'admin_request',targetId:row.id,tenantId:row.tenantId,metadata:{type:row.type,result}},client);
   return result;
  });
  if(completedUserId){const user=(await integrationQuery('SELECT email,name FROM users WHERE id=$1',[completedUserId])).rows[0];if(user)void sendPlatformMail({to:user.email,subject:'AlgoCrédito: tu autenticación multifactor fue restablecida',text:`Hola ${user.name}: la plataforma restableció tu MFA tras verificar tu identidad. Se cerraron tus sesiones y debes configurar el factor cuando tu empresa lo requiera. Si no lo solicitaste, contacta a su responsable.`});}
  return {id:requestId,status:'EXECUTED',result:effect};
 }catch(error){
  const code=String((error as {code?:string}).code??'ADMIN_EFFECT_RECONCILIATION_REQUIRED').slice(0,120);
  await adminQuery(`UPDATE platform_admin_requests SET last_error=$2,last_actor_id=$3,version=version+1 WHERE id=$1 AND status='APPROVED'`,[requestId,code,admin.adminId]).catch(()=>{});
  await writeAudit(req,{action:'ADMIN_REQUEST_EXECUTED',outcome:'FAILURE',targetType:'admin_request',targetId:requestId,reason:code}).catch(()=>{});throw error;
 }
}

async function registerInterlocks(client:PoolClient,userId:string,actors:string[],requestId:string){
 await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[userId]);
 if(await recoveryParticipation(client,userId,actors))throw new AdminError(409,'TAKEOVER_SEGREGATION','Un participante inició una recuperación de contraseña del mismo usuario.');
 for(const actor of [...new Set(actors)])await client.query('INSERT INTO admin_security_interlocks(user_id,admin_actor_id,request_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[userId,actor,requestId]);
}

/** Anula los factores de la identidad: TOTP por empresa, códigos de recuperación y (por omisión) passkeys. */
async function resetUserMfa(client: PoolClient, userId: string, payload: { tenantId?: string; revokePasskeys?: boolean }, adminId: string) {
  const memberships = (await client.query(`SELECT m.id,m.tenant_id FROM admin_integration_memberships_179() m WHERE m.user_id=$1 AND ($2::uuid IS NULL OR m.tenant_id=$2)
`, [userId, payload.tenantId ?? null])).rows;
  if (!memberships.length) throw new AdminError(404, 'MEMBERSHIP_NOT_FOUND', 'El usuario no tiene accesos que restablecer.');
  let sessions = 0;
  for (const membership of memberships) {
    await client.query("SELECT set_config('app.tenant_id',$1,true)", [membership.tenant_id]);
    const policy = (await client.query('SELECT require_mfa_for_all_users AS required FROM organizations WHERE id=$1', [membership.tenant_id])).rows[0];
    await client.query(`UPDATE memberships SET mfa_enabled=false,mfa_enrollment_pending=$3,mfa_secret_ciphertext=NULL,mfa_secret_iv=NULL,
        mfa_secret_auth_tag=NULL,mfa_key_version=NULL,mfa_pending_secret_ciphertext=NULL,mfa_pending_secret_iv=NULL,
        mfa_pending_secret_auth_tag=NULL,mfa_pending_key_version=NULL,mfa_enabled_at=NULL,mfa_last_totp_counter=NULL,
        mfa_failed_attempts=0,mfa_locked_until=NULL,mfa_last_reset_at=now(),mfa_last_reset_by=$4
      WHERE tenant_id=$1 AND id=$2`, [membership.tenant_id, membership.id, Boolean(policy?.required), adminId]);
    await client.query('DELETE FROM mfa_recovery_codes WHERE tenant_id=$1 AND membership_id=$2', [membership.tenant_id, membership.id]);
    sessions += (await client.query(`UPDATE auth_sessions SET revoked_at=now(),revoked_reason='MFA_PLATFORM_RESET'
      WHERE tenant_id=$1 AND user_id=$2 AND revoked_at IS NULL`, [membership.tenant_id, userId])).rowCount ?? 0;
    await client.query(`INSERT INTO security_notifications(tenant_id,user_id,type,message) VALUES($1,$2,'MFA_RESET',$3)`,
      [membership.tenant_id, userId, 'La plataforma restableció tu autenticación multifactor tras verificar tu identidad. Configúrala de nuevo al ingresar.']);
  }
  await client.query("SELECT set_config('app.tenant_id','',true)");
  const passkeys = payload.revokePasskeys === false ? 0 : (await client.query(`UPDATE user_passkeys SET revoked_at=now(),updated_at=now()
    WHERE user_id=$1 AND revoked_at IS NULL`, [userId])).rowCount ?? 0;
  await client.query('UPDATE users SET auth_version=auth_version+1 WHERE id=$1', [userId]);
  // Un enlace de recuperación anterior no sobrevive al restablecimiento: pudo emitirse a un correo comprometido.
  const recoveryLinks = (await client.query(`UPDATE password_recovery_tokens SET invalidated_at=now(),invalidated_reason='MFA_PLATFORM_RESET'
    WHERE user_id=$1 AND used_at IS NULL AND invalidated_at IS NULL`, [userId])).rowCount ?? 0;
  return { memberships: memberships.length, sessionsRevoked: sessions, passkeysRevoked: passkeys, recoveryLinksInvalidated: recoveryLinks,
    reenrollment: 'REQUIRED_BY_TENANT_POLICY' };
}

/** Desbloqueo según la causa real: solo el bloqueo temporal por intentos MFA. */
async function unlockUser(client: PoolClient, userId: string, payload: { tenantId?: string }) {
  const user = (await client.query('SELECT is_active FROM users WHERE id=$1', [userId])).rows[0];
  if (!user?.is_active) {
    throw new AdminError(409, 'UNLOCK_CAUSE_NOT_LOCKOUT', 'La cuenta está desactivada, no bloqueada; la reactiva su empresa.');
  }
  const locked = (await client.query(`SELECT id,tenant_id FROM admin_integration_memberships_179() WHERE user_id=$1 AND ($2::uuid IS NULL OR tenant_id=$2)
    AND mfa_locked_until>now()`, [userId, payload.tenantId ?? null])).rows;
  if (!locked.length) throw new AdminError(409, 'UNLOCK_NOT_LOCKED', 'No hay un bloqueo por intentos fallidos que levantar.');
  for (const membership of locked) {
    await client.query("SELECT set_config('app.tenant_id',$1,true)",[membership.tenant_id]);
    await client.query('UPDATE memberships SET mfa_failed_attempts=0,mfa_locked_until=NULL WHERE tenant_id=$1 AND id=$2',
      [membership.tenant_id, membership.id]);
  }
  return { membershipsUnlocked: locked.length, cause: 'MFA_FAILED_ATTEMPTS' };
}

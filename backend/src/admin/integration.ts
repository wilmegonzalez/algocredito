import type {Request} from 'express';
import type {PoolClient} from 'pg';
import {adminTx,integrationTx} from './db.js';
import {AdminError,principal,writeAudit} from './http.js';
import type {AdminRole} from './rbac.js';

export interface IntegrationCommand {id:string;command_key:string;operation:string;actor_id:string;request_fingerprint:string;admin_request_id:string|null}
/** Mantener bloqueadas la sesión y la identidad mientras se admite el efecto. */
export async function lockAdminAuthority(client:PoolClient,req:Request):Promise<AdminRole[]>{
 const p=principal(req);
 const active=await client.query(`SELECT u.id FROM platform_admin_users u JOIN platform_admin_sessions s ON s.admin_user_id=u.id
  WHERE u.id=$1 AND s.id=$2 AND u.status='ACTIVE' AND s.stage='ACTIVE' AND s.auth_version=u.auth_version
   AND s.revoked_at IS NULL AND s.idle_expires_at>now() AND s.absolute_expires_at>now()
   AND s.created_at>=(SELECT sessions_valid_from FROM admin_database_identity)
  FOR SHARE OF u,s`,[p.adminId,p.sessionId]);
 if(!active.rowCount)throw new AdminError(401,'ADMIN_SESSION_EXPIRED','Tu sesión terminó. Inicia sesión de nuevo.');
 return (await client.query<{role:AdminRole}>('SELECT role FROM platform_admin_role_grants WHERE admin_user_id=$1 AND revoked_at IS NULL',[p.adminId])).rows.map(r=>r.role);
}
export async function claimCommand(client:PoolClient,req:Request,input:{key:string;operation:string;fingerprint:string;requestId?:string}):Promise<IntegrationCommand>{
 const p=principal(req);await lockAdminAuthority(client,req);
 await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,1))',[input.key]);
 const prior=(await client.query<IntegrationCommand>('SELECT * FROM platform_admin_integration_commands WHERE command_key=$1',[input.key])).rows[0];
 if(prior){if(prior.request_fingerprint!==input.fingerprint||prior.actor_id!==p.adminId||prior.operation!==input.operation)
  throw new AdminError(409,'ADMIN_COMMAND_CONFLICT','Existe una ejecución con otra intención o responsable. Requiere conciliación.');return prior;}
 const command=(await client.query<IntegrationCommand>(`INSERT INTO platform_admin_integration_commands(command_key,operation,actor_id,admin_request_id,request_fingerprint)
  VALUES($1,$2,$3,$4,$5) RETURNING *`,[input.key,input.operation,p.adminId,input.requestId??null,input.fingerprint])).rows[0]!;
 await writeAudit(req,{action:'ADMIN_INTEGRATION_SUBMITTED',outcome:'SUCCESS',targetType:'integration_command',targetId:command.id,metadata:{operation:input.operation}},client);
 return command;
}
export function prepareCommand(req:Request,input:{key:string;operation:string;fingerprint:string;requestId?:string}){return adminTx(client=>claimCommand(client,req,input));}
/** Commit principal + recibo en una sola transacción. La confirmación administrativa es posterior y recuperable. */
export async function deliverCommand<T extends Record<string,unknown>>(req:Request,command:IntegrationCommand,roles:AdminRole[],
 input:{tenantId?:string|null;targetUserId?:string|null;requestedBy?:string|null;reviewerId?:string|null},work:(client:PoolClient)=>Promise<T>):Promise<T>{
 const p=principal(req);if(command.actor_id!==p.adminId)throw new AdminError(409,'ADMIN_COMMAND_ACTOR_CHANGED','Otra persona inició esta ejecución. Requiere conciliación.');
 return integrationTx(async client=>{
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,179))',[command.command_key]);
  const prior=(await client.query('SELECT request_fingerprint,actor_id,operation,result FROM admin_integration_receipts WHERE command_key=$1',[command.command_key])).rows[0];
  if(prior){if(prior.request_fingerprint!==command.request_fingerprint||prior.actor_id!==command.actor_id)throw new AdminError(409,'ADMIN_COMMAND_CONFLICT','La intención no coincide con el recibo de integración.');
   if(prior.operation==='CANCELED')throw new AdminError(409,'ADMIN_COMMAND_CANCELED','La ejecución fue cancelada antes de producir efecto.');return prior.result as T;}
  await client.query("SELECT set_config('app.tenant_id',$1,true),set_config('app.admin_actor_id',$2,true),set_config('app.admin_actor_roles',$3,true)",[input.tenantId??'',p.adminId,JSON.stringify(roles)]);
  const result=await work(client);
  await client.query(`INSERT INTO admin_integration_receipts(command_key,operation,request_fingerprint,actor_id,requested_by,reviewer_id,target_user_id,subject_tenant_id,result)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[command.command_key,command.operation,command.request_fingerprint,command.actor_id,input.requestedBy??null,input.reviewerId??null,input.targetUserId??null,input.tenantId??null,result]);
  return result;
 });
}
/** La cancelación reserva una intención sin efecto bajo el mismo lock de entrega. */
export async function cancelCommand(req:Request,command:IntegrationCommand){
 return integrationTx(async client=>{
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,179))',[command.command_key]);
  const prior=(await client.query('SELECT operation,result FROM admin_integration_receipts WHERE command_key=$1',[command.command_key])).rows[0];
  if(prior&&prior.operation!=='CANCELED')throw new AdminError(409,'ADMIN_EFFECT_RECONCILIATION_REQUIRED','La operación ya produjo efecto. Reintenta su confirmación; no puede cancelarse.');
  if(!prior)await client.query(`INSERT INTO admin_integration_receipts(command_key,operation,request_fingerprint,actor_id,result)
   VALUES($1,'CANCELED',$2,$3,$4)`,[command.command_key,command.request_fingerprint,command.actor_id,{canceled:true,canceledBy:principal(req).adminId}]);
  return {canceled:true};
 });
}

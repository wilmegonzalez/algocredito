import type {Request} from 'express';
import {z} from 'zod';
import {accountsRepository as repository} from './accounts.repository.js';
import {authOf,assignedPortfolioOnly} from '../../shared/http/request-helpers.js';
import {hasPermission} from '../../core/security/auth.middleware.js';
import {assertAuthorizedBranch} from '../branches/branch-access.service.js';
import {assertDecisionAllowed} from './accounts.service.js';
import {fail,resolveCommercialAccess} from './account-gates.js';
import {executeManualAutoDebit} from './account-autodebit-runner.service.js';

const input=z.object({reason:z.string().trim().min(3).max(500),idempotencyKey:z.string().uuid(),expectedVersion:z.number().int().positive()}).strict();
export const manualRetryPermission=(req:Request)=>hasPermission(authOf(req),'accounts.autodebit.approve')&&hasPermission(authOf(req),'accounts.loan-payments.create');
async function scoped(req:Request){
 const auth=authOf(req);const executionId=z.string().guid().parse(req.params.executionId);
 return repository.withTenant(auth.tenantId,async c=>{
  const x=(await c.query(`SELECT x.id,x.account_id,x.version,m.branch_id FROM customer_account_autodebit_executions x
   JOIN customer_account_autodebit_mandates m ON m.tenant_id=x.tenant_id AND m.id=x.mandate_id
   JOIN loans l ON l.tenant_id=x.tenant_id AND l.id=x.loan_id
   WHERE x.tenant_id=$1 AND x.id=$2 AND ($3::uuid IS NULL OR l.assigned_to=$3)`,[auth.tenantId,executionId,assignedPortfolioOnly(req)?auth.userId:null])).rows[0];
  if(!x)fail(404,'ACCOUNT_AUTODEBIT_EXECUTION_NOT_FOUND','Débito no encontrado.');assertAuthorizedBranch(req,x.branch_id);return x;
 });
}
export async function manualRetryAvailability(req:Request){
 const auth=authOf(req);if(!manualRetryPermission(req))return false;
 const x=await scoped(req);
 return repository.withTenant(auth.tenantId,async c=>{
  if(!(await resolveCommercialAccess(c,auth.tenantId)).available)return false;
  const row=(await c.query(`SELECT EXISTS(SELECT 1 FROM customer_account_autodebit_executions x
   JOIN customer_account_autodebit_mandates m ON m.tenant_id=x.tenant_id AND m.id=x.mandate_id
   JOIN customer_accounts a ON a.tenant_id=x.tenant_id AND a.id=x.account_id
   JOIN account_product_types kind ON kind.code=a.product_type
   JOIN account_product_versions v ON v.tenant_id=a.tenant_id AND v.id=a.product_version_id
   JOIN loans l ON l.tenant_id=x.tenant_id AND l.id=x.loan_id
   JOIN customer_account_autodebit_settings s ON s.tenant_id=x.tenant_id JOIN organizations o ON o.id=x.tenant_id
   WHERE x.tenant_id=$1 AND x.id=$2 AND x.status='FAILED' AND NOT x.manual_retry_used
    AND (x.last_outcome='INSUFFICIENT_FUNDS' OR(x.last_outcome='TECHNICAL_ERROR' AND x.last_detail IN ('55P03','40P01')))
    AND m.status='ACTIVE' AND m.start_date<=customer_account_autodebit_today_171(x.tenant_id)
    AND(m.end_date IS NULL OR m.end_date>=customer_account_autodebit_today_171(x.tenant_id))
    AND v.loan_payments_enabled AND v.loan_autodebit_enabled AND account_class_authorized_161(x.tenant_id,kind.regulatory_class)
    AND a.status='ACTIVE' AND a.restriction NOT IN ('NO_DEBITS','TOTAL') AND l.status::text IN('DISBURSED','ACTIVE','DEFAULTED')
    AND s.enabled AND (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::time>=s.window_start AND (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::time<s.window_end
    AND user_conflict_declaration_current_161(x.tenant_id,$3) AND NOT account_actor_conflicted_161(x.tenant_id,x.account_id,$3)
    AND EXISTS(SELECT 1 FROM customer_account_autodebit_attempts t WHERE t.tenant_id=x.tenant_id AND t.execution_id=x.id AND t.attempt_no=x.attempts
      AND t.attempted_at+make_interval(mins=>x.retry_interval_minutes)<=CURRENT_TIMESTAMP)
    AND EXISTS(SELECT 1 FROM installments i WHERE i.tenant_id=x.tenant_id AND i.loan_id=x.loan_id AND i.is_active AND i.due_date=x.obligation_due_date AND i.status<>'PAID')
    AND NOT EXISTS(SELECT 1 FROM customer_account_autodebit_manual_retries r WHERE r.tenant_id=x.tenant_id AND r.execution_id=x.id)) AS allowed`,[auth.tenantId,x.id,auth.userId])).rows[0];
  return row.allowed===true;
 });
}
export async function retryAutoDebit(req:Request){
 const auth=authOf(req),data=input.parse(req.body);
 if(!manualRetryPermission(req))fail(403,'AUTODEBIT_MANUAL_FORBIDDEN','Se requieren permisos para aprobar débitos y crear pagos desde cuentas.');
 const x=await scoped(req);await assertDecisionAllowed(req,x.account_id,'AUTODEBIT_MANUAL_RETRY');
 return repository.withTenant(auth.tenantId,async c=>{
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,191))',[`manual-key:${auth.tenantId}:${data.idempotencyKey}`]);
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,191))',[`manual-execution:${auth.tenantId}:${x.id}`]);
  const previous=(await c.query(`SELECT r.*,t.outcome FROM customer_account_autodebit_manual_retries r
    JOIN customer_account_autodebit_attempts t ON t.tenant_id=r.tenant_id AND t.execution_id=r.execution_id AND t.attempt_no=r.attempt_no
    WHERE r.tenant_id=$1 AND (r.idempotency_key=$2 OR r.execution_id=$3)`,[auth.tenantId,data.idempotencyKey,x.id])).rows[0];
  if(previous){
   if(previous.execution_id!==x.id||previous.idempotency_key!==data.idempotencyKey||previous.requested_by!==auth.userId||previous.reason!==data.reason||previous.expected_version!==data.expectedVersion)
    fail(409,'AUTODEBIT_MANUAL_ALREADY_REQUESTED','La ejecución ya tiene su reintento manual o la clave corresponde a otra solicitud.');
   const live=(await c.query(`SELECT membership_effective_permissions_058(m.tenant_id,m.id) AS permissions FROM memberships m JOIN users u ON u.id=m.user_id
    WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.is_active AND u.is_active FOR SHARE OF m,u`,[auth.tenantId,auth.userId])).rows[0];
   if(!live||!hasPermission({...auth,permissions:live.permissions},'accounts.autodebit.approve')||!hasPermission({...auth,permissions:live.permissions},'accounts.loan-payments.create'))
    fail(403,'AUTODEBIT_MANUAL_FORBIDDEN','La autorización del actor ya no está vigente.');
   // A replay reads the original result; account eligibility cannot turn it into a new charge.
   await c.query('SELECT customer_account_loan_payment_actor_check_170($1,$2,$3,false)',[auth.tenantId,x.account_id,auth.userId]);
   return {executionId:x.id,attemptNo:previous.attempt_no,outcome:previous.outcome,replayed:true};
  }
  try{return await executeManualAutoDebit(c,auth.tenantId,x.id,auth.userId,data.reason,data.idempotencyKey,data.expectedVersion);}
  catch(e){const error=e as {message?:string;code?:string};if(error.message?.startsWith('AUTODEBIT_MANUAL_'))fail(error.code==='42501'?403:409,error.message,'El débito cambió, no es elegible o ya utilizó su reintento. Actualiza el detalle.');throw e;}
 });
}

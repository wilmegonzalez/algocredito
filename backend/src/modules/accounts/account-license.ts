import { z } from 'zod';
import { operationRequestSchema } from './account-operation.rules.js';
import type { Request, RequestHandler } from 'express';
import { repository } from '../../core/database/repository.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { commercialAccess } from './account-gates.js';
import type { PoolClient } from 'pg';
import { getEffectiveEntitlements } from '../subscriptions/effective-entitlements.service.js';

/** Fail closed for new activity; existing contracts retain their exit operations.
 * This never replaces RBAC, branch scope, legal authorization or financial guards. */
export function isAccountExitRequest(method:string,path:string):boolean {
  if (['GET','HEAD','OPTIONS'].includes(method)) return true;
  if(method!=='POST')return false;
  return [
    /^\/(?:me\/)?accounts\/[^/]+\/statements$/,
    /^\/accounts\/bank-documents\/[^/]+\/[^/]+(?:\/[^/]+\/archive)?$/,
    /^\/accounts\/[^/]+\/(?:withdrawals|closings|close|suspend|restriction)$/,
    /^\/accounts\/closings\/[^/]+\/(?:complete|cancel)$/,
    /^\/accounts\/withdrawals\/[^/]+\/(?:approve|reject|cancel|execute)$/,
    /^\/accounts\/(?:transfers|loan-payments)\/[^/]+\/(?:reject|cancel|reversals)$/,
    /^\/accounts\/(?:transfer-reversals|loan-payment-reversals|bank-deposit-reversals|interest-reversals|fee-refunds)\/[^/]+\/(?:approve|reject|cancel|execute)$/,
    /^\/accounts\/(?:bank-deposits|interest-postings)\/[^/]+\/reversals$/,
    /^\/accounts\/bank-deposits\/[^/]+\/(?:reject|return)$/,
    /^\/accounts\/fee-charges\/[^/]+\/refunds$/,
    /^\/accounts\/autodebit\/mandates\/[^/]+\/(?:reject|suspend|revoke)$/,
    /^\/accounts\/autodebit\/(?:alerts\/[^/]+\/(?:acknowledge|resolve)|exceptions\/[^/]+\/notes)$/,
    /^\/accounts\/[^/]+\/holds\/[^/]+\/release$/,
    /^\/accounts\/operations\/[^/]+\/(?:reject|cancel)$/,
    /^\/accounts\/[^/]+\/interest\/settle$/,
    /^\/accounts\/(?:interest-terms|fee-terms)\/[^/]+\/(?:reject|cancel)$/,
    /^\/accounts\/[^/]+\/reject$/
  ].some(pattern=>pattern.test(path));
}
/** Same API classification for expiry and plan downgrade. The resource must exist in
 * the authenticated tenant; each service revalidates type, state, permissions and money. */
export async function accountExitRequestAllowed(c:PoolClient, tenantId:string, req:Pick<Request,'method'|'path'|'body'>):Promise<boolean> {
  if(req.method!=='POST')return false;
  const parts=req.path.split('/').slice(1);
  const part=(index:number)=>parts[index]??'';
  const exists=async(table:string,id:string,extra='')=>z.string().guid().safeParse(id).success &&
    (await c.query(`SELECT 1 FROM ${table} WHERE tenant_id=$1 AND id=$2 ${extra}`,[tenantId,id])).rowCount===1;
  // A payment funded from savings is reversed by the existing canonical payment endpoint.
  if(/^\/payments\/[^/]+\/void$/.test(req.path))return exists('payments',part(1),
    "AND EXISTS (SELECT 1 FROM customer_account_loan_payments f WHERE f.tenant_id=payments.tenant_id AND f.payment_id=payments.id AND f.status='EXECUTED')");
  if(part(0)==='me')return isAccountExitRequest(req.method,req.path)&&exists('customer_accounts',part(2));
  if(part(0)!=='accounts')return false;
  if(part(1)==='operations' && ['approve','execute'].includes(part(3)))
    return exists('customer_account_operations',part(2),"AND kind IN ('DEPOSIT_REVERSAL','WITHDRAWAL_REVERSAL')");
  if(part(3)===''  && part(2)==='operations') {
    const parsed=operationRequestSchema.safeParse(req.body);
    return parsed.success&&parsed.data.kind!=='DEPOSIT_APPROVAL'&&exists('customer_accounts',part(1));
  }
  if(!isAccountExitRequest(req.method,req.path))return false;
  if(part(1)==='bank-documents') {
    const table={DEPOSIT:'customer_account_bank_deposits',STATEMENT:'bank_statement_imports',RECONCILIATION:'accounting_bank_reconciliations'}[part(2)];
    return Boolean(table)&&exists(table!,part(3));
  }
  if(part(1)==='autodebit') {
    const table={mandates:'customer_account_autodebit_mandates',alerts:'customer_account_autodebit_alerts',exceptions:'customer_account_autodebit_executions'}[part(2)];
    return Boolean(table)&&exists(table!,part(3));
  }
  const tables:Record<string,string>={
    closings:'customer_account_closings',withdrawals:'customer_account_withdrawals',transfers:'customer_account_transfers',
    'transfer-reversals':'customer_account_transfer_reversals','loan-payments':'customer_account_loan_payments',
    'bank-deposits':'customer_account_bank_deposits','bank-deposit-reversals':'customer_account_bank_deposit_reversals',
    'interest-postings':'customer_account_interest_postings','interest-reversals':'customer_account_interest_reversals',
    'fee-charges':'customer_account_fee_charges','fee-refunds':'customer_account_fee_refunds',
    'interest-terms':'account_product_interest_terms','fee-terms':'account_product_fee_terms',operations:'customer_account_operations'
  };
  if(tables[part(1)])return exists(tables[part(1)]!,part(2));
  return exists('customer_accounts',part(1));
}
export const requireAccountLicense:RequestHandler=async(req,res,next)=>{
  if(!/^\/(?:me\/)?accounts(?:\/|$)/.test(req.path)){next();return;}
  try {
    const auth=authOf(req);
    const allowed=await repository.withTenant(auth.tenantId,async c=>{
      const e=res.locals.effectiveEntitlements ?? await getEffectiveEntitlements(c,auth.tenantId);
      return commercialAccess(e).available || (commercialAccess(e,'RETURN').available && await accountExitRequestAllowed(c,auth.tenantId,req));
    });
    if(allowed){next();return;}
    res.status(403).json({code:'ACCOUNTS_ENTERPRISE_REQUIRED',message:'Cuentas de clientes requiere Empresarial vigente. Solo están disponibles la consulta y las operaciones autorizadas para finalizar obligaciones existentes.'});
  }catch(error){next(error);}
};

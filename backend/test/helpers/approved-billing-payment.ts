import { config } from '../../src/core/config/environment.js';
import { randomUUID } from 'node:crypto';
import { AlgoBackClient } from '../../src/modules/subscriptions/algoback/algoback.client.js';
import { AlgoBackBillingService } from '../../src/modules/subscriptions/algoback/algoback.service.js';
import { upsertPaymentMirrors } from '../../src/modules/subscriptions/algoback/algoback-provisioning.repository.js';
import { withTenant } from '../../src/core/database/database.js';

/** Paid SaaS fixtures need actual durable APPROVED + official #8-shaped
 * evidence, not just a snapshot that says activa. This is a test-only provider. */
export async function approvedBillingPayment(tenantId:string,subscriptionLinkId:string,paymentId:number,amount=12) {
  const client=new AlgoBackClient({baseUrl:'https://never-contact.invalid',apiKey:'synthetic_paid_fixture_key_0001',
    secret:'synthetic-paid-fixture-hmac-never-production-0001',timeoutMs:100,maxRetries:0,backoffMs:1},
    {log:()=>{},fetch:async()=>Response.json({success:true,data:{pago_id:paymentId,resultado:'aprobado'}})});
  const billing=new AlgoBackBillingService(client),operationId=randomUUID();
  const previous=config.SUBSCRIPTION_BILLING_AUTHORITY;config.SUBSCRIPTION_BILLING_AUTHORITY='ALGOBACK';
  try {
  await billing.prepare({tenantId,subscriptionLinkId,operationId,command:'CHARGE_SUBSCRIPTION',correlationId:randomUUID()});
  await billing.execute(tenantId,operationId);
  } finally {config.SUBSCRIPTION_BILLING_AUTHORITY=previous;}
  await withTenant(tenantId,sql=>upsertPaymentMirrors(sql,{tenantId,subscriptionLinkId,
    payments:[{pago_id:paymentId,fecha:'2026-10-13T12:00:00Z',monto:amount,moneda:'USD',estado:'completado'}]}));
}

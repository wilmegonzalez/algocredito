import type { RequestHandler } from 'express';
import { z } from 'zod';
import { config } from '../../core/config/environment.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { AlgoBackProvisioningService } from './algoback/algoback-provisioning.service.js';
import { withTenant } from '../../core/database/database.js';
import { devSimulation, simulatorEnabled, simulationSchema, selectSimulation, resetSimulation, requireSimulator } from './dev-subscription.service.js';

export const postDevSimulation: RequestHandler = async (req, res, next) => {
  try {
    requireSimulator();
    const tenantId = authOf(req).tenantId;
    if (req.body?.reset === true) {
      z.object({ reset: z.literal(true) }).strict().parse(req.body);
      await withTenant(tenantId, client => resetSimulation(client, tenantId));
    }
    else { const data = simulationSchema.parse(req.body); await withTenant(tenantId, client => selectSimulation(client, tenantId, data)); }
    res.json({ simulation: devSimulation(tenantId) });
  } catch (error) { next(error); }
};

const subscribeSchema = z.object({
  planId: z.string().guid('Invalid uuid'),
  billingCycle: z.enum(['MONTHLY', 'YEARLY']),
  apply: z.enum(['inmediato', 'proximo_ciclo']).default('inmediato'),
  expectedSelection:z.object({baseAmount:z.number().finite().nonnegative(),
    firstChargeOn:z.null(),methodId:z.number().refine(Number.isInteger, 'Expected integer, received float').positive().safe()}).strict()
}).strict();

const lifecycleSchema = z.object({
  reason: z.string().trim().min(3).max(500).optional()
}).strict();

const paymentHistoryDate=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
  const time=Date.parse(value+'T00:00:00Z');return Number.isFinite(time)&&new Date(time).toISOString().slice(0,10)===value;
},'Fecha inválida');
const paymentsQuerySchema = z.object({
  q:z.string().trim().max(100).optional(),
  status:z.enum(['completado','anulado','fallido','pendiente']).optional(),
  method:z.string().trim().max(40).optional(),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(10_000).default(1),
  desde: paymentHistoryDate.optional(),
  hasta: paymentHistoryDate.optional()
}).strict().refine(value=>!value.desde||!value.hasta||value.desde<=value.hasta,'Rango de fechas inválido');

const paymentSessionSchema = z.object({
  purpose: z.enum(['agregar_tarjeta', 'elegir_tarjeta', 'eliminar_tarjeta'])
}).strict();

function requireAlgoBackBilling(): void {
  if (!config.DEPLOYMENT.subscriptionsEnabled || config.SUBSCRIPTION_BILLING_AUTHORITY !== 'ALGOBACK') {
    throw Object.assign(new Error('La facturación web no está disponible en esta instalación.'), {
      status: 404,
      code: 'WEB_BILLING_DISABLED'
    });
  }
}

export const getBilling: RequestHandler = async (req, res, next) => {
  try {
    if (!config.DEPLOYMENT.subscriptionsEnabled || config.SUBSCRIPTION_BILLING_AUTHORITY === 'LOCAL') {
      const enabled = simulatorEnabled();
      res.json({ authority: 'LOCAL', state: !config.DEPLOYMENT.subscriptionsEnabled
        ? 'ON_PREMISES_DISABLED' : enabled ? 'LOCAL_DEV_SIMULATION' : 'LOCAL_DISABLED',
        simulation: devSimulation(authOf(req).tenantId) });
      return;
    }
    requireAlgoBackBilling();
    const query=z.object({checkPaymentMethod:z.literal('true').optional(),
      previewPlanId:z.string().guid('Invalid uuid').optional(),previewCycle:z.enum(['MONTHLY','YEARLY']).optional(),previewApply:z.enum(['inmediato','proximo_ciclo']).optional()
    }).strict().refine(value=>Boolean(value.previewPlanId)===Boolean(value.previewCycle)).parse(req.query);
    const service=new AlgoBackProvisioningService();
    if(query.previewPlanId && !hasPermission(authOf(req),'subscription.manage')) {
      res.status(403).json({code:'PERMISSION_DENIED',message:'No tienes permiso para administrar la suscripción.'});return;
    }
    const result=await service.billing(authOf(req).tenantId,undefined,true,query.checkPaymentMethod==='true');
    res.json(query.previewPlanId?{...result,selectionPreview:await service.previewPlanSelection({
      tenantId:authOf(req).tenantId,localPlanId:query.previewPlanId,cycle:query.previewCycle!,apply:query.previewApply})}:result);
  } catch (error) { next(error); }
};

export const postPlanSubscription: RequestHandler = async (req, res, next) => {
  try {
    requireAlgoBackBilling();
    const auth = authOf(req);
    const data = subscribeSchema.parse(req.body);
    res.status(201).json(await new AlgoBackProvisioningService().confirmPlanSelection({
      tenantId: auth.tenantId,
      localPlanId: data.planId,
      cycle: data.billingCycle,apply:data.apply,
      expectedSelection:data.expectedSelection
    }));
  } catch (error) { next(error); }
};

export const postFirstAlgoBackCharge: RequestHandler = async (req,res,next) => {
  try {
    requireAlgoBackBilling();
    const data=z.object({operationId:z.string().guid('Invalid uuid')}).strict().parse(req.body);
    res.json(await new AlgoBackProvisioningService().chargeFirstSubscription({
      tenantId:authOf(req).tenantId,operationId:data.operationId
    }));
  } catch (error) { next(error); }
};

export const postPlanCancellation: RequestHandler = async (req, res, next) => {
  try {
    requireAlgoBackBilling();
    const auth = authOf(req);
    const data = lifecycleSchema.parse(req.body ?? {});
    res.json(await new AlgoBackProvisioningService().changeState({
      tenantId: auth.tenantId,
      action: 'cancelar',
      reason: data.reason ?? 'Cancelación solicitada por el propietario.'
    }));
  } catch (error) { next(error); }
};

export const postPlanResumption: RequestHandler = async (req, res, next) => {
  try {
    requireAlgoBackBilling();
    const auth = authOf(req);
    const data = lifecycleSchema.parse(req.body ?? {});
    res.json(await new AlgoBackProvisioningService().changeState({
      tenantId: auth.tenantId,
      action: 'activar',
      reason: data.reason ?? 'Reactivación solicitada por el propietario.'
    }));
  } catch (error) { next(error); }
};

export const getAlgoBackPayments: RequestHandler = async (req, res, next) => {
  try {
    requireAlgoBackBilling();
    const auth = authOf(req);
    res.json(await new AlgoBackProvisioningService().payments(
      auth.tenantId,
      paymentsQuerySchema.parse(req.query)
    ));
  } catch (error) { next(error); }
};

export const getIntegrationStatus: RequestHandler = async (req, res, next) => {
  try {
    requireAlgoBackBilling();
    res.json(await new AlgoBackProvisioningService().integrationStatus(authOf(req).tenantId));
  } catch (error) { next(error); }
};

export const postAlgoBackPaymentSession: RequestHandler = async (req, res, next) => {
  try {
    requireAlgoBackBilling();
    const auth = authOf(req);
    const data = paymentSessionSchema.parse(req.body);
    res.status(201).json(await new AlgoBackProvisioningService().createPaymentSession({
      tenantId: auth.tenantId,
      purpose: data.purpose
    }));
  } catch (error) { next(error); }
};

export const postAlgoBackReconciliation: RequestHandler = async (req, res, next) => {
  try {
    requireAlgoBackBilling();
    const auth = authOf(req);
    const provisioning = new AlgoBackProvisioningService();
    await provisioning.syncSubscription(auth.tenantId);
    res.json(await provisioning.billing(auth.tenantId, undefined, false));
  } catch (error) { next(error); }
};

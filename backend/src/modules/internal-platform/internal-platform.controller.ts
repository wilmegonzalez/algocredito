import type { RequestHandler } from 'express';
import {
  accountAuthorizationSchema,
  changePlanSchema,
  cancellationRecoverySchema,
  linkAlgoBackSubscriptionSchema,
  extensionSchema,
  listTenantsSchema,
  operationalComponentSchema,
  reasonSchema,
  tenantIdSchema
} from './internal-platform.schemas.js';
import { internalPrincipal } from './internal-platform.middleware.js';
import type { InternalPlatformRequest } from './internal-platform.types.js';
import * as service from './internal-platform.service.js';

function requestMetadata(req: InternalPlatformRequest, requestId: string) {
  return {
    requestId,
    ipAddress: req.ip || null,
    userAgent: req.get('user-agent') ?? null
  };
}

function tenantId(req: InternalPlatformRequest): string {
  return tenantIdSchema.parse(req.params.tenantId);
}

function sendMutation(
  res: Parameters<RequestHandler>[1],
  result: { status: number; body: unknown; replayed: boolean }
): void {
  if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
  res.status(result.status).json(result.body);
}

export const getTenants: RequestHandler = async (request, res, next) => {
  try {
    const req = request as InternalPlatformRequest;
    const query = listTenantsSchema.parse(req.query);
    res.json(await service.listTenants(
      query,
      internalPrincipal(req),
      requestMetadata(req, String(res.locals.requestId))
    ));
  } catch (error) {
    next(error);
  }
};

export const getOperationalHealth: RequestHandler = async (request, res, next) => {
  try {
    const req = request as InternalPlatformRequest;
    res.json(await service.getOperationalHealth(
      internalPrincipal(req),
      requestMetadata(req, String(res.locals.requestId))
    ));
  } catch (error) {
    next(error);
  }
};

export const getOperationalComponentHealth: RequestHandler = async (request, res, next) => {
  try {
    const req = request as InternalPlatformRequest;
    res.json(await service.getOperationalComponentHealth(
      operationalComponentSchema.parse(req.params.component),
      internalPrincipal(req),
      requestMetadata(req, String(res.locals.requestId))
    ));
  } catch (error) {
    next(error);
  }
};

export const getTenant: RequestHandler = async (request, res, next) => {
  try {
    const req = request as InternalPlatformRequest;
    res.json(await service.getTenant(
      tenantId(req),
      internalPrincipal(req),
      requestMetadata(req, String(res.locals.requestId))
    ));
  } catch (error) {
    next(error);
  }
};

export const getSubscription: RequestHandler = async (request, res, next) => {
  try {
    const req = request as InternalPlatformRequest;
    res.json(await service.getTenantSubscription(
      tenantId(req),
      internalPrincipal(req),
      requestMetadata(req, String(res.locals.requestId))
    ));
  } catch (error) {
    next(error);
  }
};

export const getTenantOverview: RequestHandler = async (request, res, next) => {
  try {
    const req = request as InternalPlatformRequest;
    res.json(await service.getTenantOverview(
      tenantId(req),
      internalPrincipal(req),
      requestMetadata(req, String(res.locals.requestId))
    ));
  } catch (error) {
    next(error);
  }
};

function mutationInput(
  req: InternalPlatformRequest,
  requestId: string,
  reason: string
) {
  return {
    tenantId: tenantId(req),
    principal: internalPrincipal(req),
    reason,
    ...requestMetadata(req, requestId)
  };
}

export const postSuspend: RequestHandler = async (request, res, next) => {
  try {
    const req = request as InternalPlatformRequest;
    const data = reasonSchema.parse(req.body);
    sendMutation(res, await service.suspend(
      mutationInput(req, String(res.locals.requestId), data.reason)
    ));
  } catch (error) {
    next(error);
  }
};

export const postReactivate: RequestHandler = async (request, res, next) => {
  try {
    const req = request as InternalPlatformRequest;
    const data = reasonSchema.parse(req.body);
    sendMutation(res, await service.reactivate(
      mutationInput(req, String(res.locals.requestId), data.reason)
    ));
  } catch (error) {
    next(error);
  }
};

export const postExtendTrial: RequestHandler = async (request, res, next) => {
  try {
    const req = request as InternalPlatformRequest;
    const data = extensionSchema.parse(req.body);
    sendMutation(res, await service.extendTrial({
      ...mutationInput(req, String(res.locals.requestId), data.reason),
      days: data.days,
      metadata: { days: data.days }
    }));
  } catch (error) {
    next(error);
  }
};

export const postGrantTrial14Days: RequestHandler = async (request, res, next) => {
  try {
    const req = request as InternalPlatformRequest;
    const data = reasonSchema.parse(req.body);
    sendMutation(res, await service.grantTrial14Days(
      mutationInput(req, String(res.locals.requestId), data.reason)
    ));
  } catch (error) {
    next(error);
  }
};

export const postExtendSubscription: RequestHandler = async (request, res, next) => {
  try {
    const req = request as InternalPlatformRequest;
    const data = extensionSchema.parse(req.body);
    sendMutation(res, await service.extendSubscription({
      ...mutationInput(req, String(res.locals.requestId), data.reason),
      days: data.days,
      metadata: { days: data.days }
    }));
  } catch (error) {
    next(error);
  }
};

export const postChangeSubscriptionPlan: RequestHandler = async (request, res, next) => {
  try {
    const req = request as InternalPlatformRequest;
    const data = changePlanSchema.parse(req.body);
    sendMutation(res, await service.changeSubscriptionPlan({
      ...mutationInput(req, String(res.locals.requestId), data.reason),
      planCode: data.planCode,
      metadata: { planCode: data.planCode }
    }));
  } catch (error) {
    next(error);
  }
};

export const postLinkAlgoBackSubscription: RequestHandler = async (request,res,next) => {
  try {
    const req=request as InternalPlatformRequest;
    const data=linkAlgoBackSubscriptionSchema.parse(req.body);
    sendMutation(res,await service.linkAlgoBackSubscription({
      ...mutationInput(req,String(res.locals.requestId),data.reason),
      externalSubscriptionId:data.externalSubscriptionId,
      metadata:{externalSubscriptionId:data.externalSubscriptionId}
    }));
  } catch(error) { next(error); }
};

export const postCancellationRecovery:RequestHandler=async(request,res,next)=>{
  try {
    const req=request as InternalPlatformRequest;
    const data=cancellationRecoverySchema.parse(req.body);
    sendMutation(res,await service.recoverAlgoBackCancellation({
      ...mutationInput(req,String(res.locals.requestId),data.reason),data
    }));
  } catch(error) {next(error);}
};

export const getCancellationRecovery:RequestHandler=async(request,res,next)=>{
  try {res.json(await service.inspectAlgoBackCancellationRecovery(tenantId(request as InternalPlatformRequest)));}
  catch(error) {next(error);}
};

export const postAccountAuthorization: RequestHandler = async (request, res, next) => {
  try {
    const req = request as InternalPlatformRequest;
    const data = accountAuthorizationSchema.parse(req.body);
    sendMutation(res, await service.recordAccountAuthorization({
      ...mutationInput(req, String(res.locals.requestId), data.reason), data,
      metadata: { documentKeyId: data.envelope.keyId }
    }));
  } catch (error) { next(error); }
};

export const getAccountAuthorizations: RequestHandler = async (request, res, next) => {
  try { res.json(await service.getAccountAuthorizations(tenantId(request as InternalPlatformRequest))); }
  catch (error) { next(error); }
};

export const getInstitutionLinks: RequestHandler = async (request, res, next) => {
  try { res.json(await service.getInstitutionLinks(tenantId(request as InternalPlatformRequest))); }
  catch (error) { next(error); }
};

/**
 * Auditoría de seguridad 2026-10-31: revisar evidencia y decidir representaciones es
 * exclusivo de AlgoCrédito Admin (sesión, RBAC, reautenticación, constancia de revisión
 * y contrato definer179). Un secreto HMAC del proceso público no es una autoridad
 * administrativa: estas rutas se conservan solo para informar su retiro.
 */
const retiredInstitutionReview: RequestHandler = (_request, res) => {
  res.status(410).json({ code: 'INTERNAL_INSTITUTION_REVIEW_RETIRED',
    message: 'La revisión de representaciones solo se realiza en AlgoCrédito Admin.' });
};
export const getInstitutionLinkDocument = retiredInstitutionReview;
export const postInstitutionLinkDecision = retiredInstitutionReview;

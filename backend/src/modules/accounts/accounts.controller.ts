import type { Request, RequestHandler } from 'express';
import * as service from './accounts.service.js';
import * as compliance from '../customers/client-compliance.service.js';

type Result = unknown | { status: number; body: unknown };
function isStatusResult(value: unknown): value is { status: number; body: unknown } {
  return typeof value === 'object' && value !== null && 'status' in value && 'body' in value
    && typeof (value as { status: unknown }).status === 'number' && Object.keys(value).length === 2;
}
/** Una base sin la migración 160 responde 503 explícito, no un 500. */
const handle = (action: (req: Request) => Promise<Result>): RequestHandler => async (req, res, next) => {
  try {
    const result = await action(req);
    if (isStatusResult(result)) res.status(result.status).json(result.body);
    else res.json(result);
  } catch (error) {
    const e = error as { code?: string; message?: string };
    if (['42P01', '42883'].includes(e.code ?? '')
        && /customer_account|account_product|account_regulatory|tenant_terminology|client_compliance|party_affiliation|account_class_authorized/.test(e.message ?? '')) {
      next(Object.assign(new Error('Cuentas de Clientes requiere actualizar la base de datos. Solicita al administrador aplicar los upgrades pendientes.'),
        { status: 503, code: 'ACCOUNTS_UPGRADE_REQUIRED' }));
    } else next(error);
  }
};

export const availability = handle(service.availability);
export const terminology = handle(service.terminology);
export const updateTerminology = handle(service.updateTerminology);
export const listProducts = handle(service.listProducts);
export const productDetail = handle(service.productDetail);
export const createProduct = handle(async req => ({ status: 201, body: await service.createProduct(req) }));
export const publishProductVersion = handle(async req => ({ status: 201, body: await service.publishProductVersion(req) }));
export const changeProductStatus = handle(service.changeProductStatus);
export const listAccounts = handle(service.listAccounts);
export const accountDetail = handle(service.accountDetail);
export const myAccounts = handle(service.myAccounts);
export const requestAccount = handle(service.requestAccount);
export const approveAccount = handle(service.approveAccount);
export const rejectAccount = handle(service.rejectAccount);
export const suspendAccount = handle(service.suspendAccount);
export const reactivateAccount = handle(service.reactivateAccount);
export const restrictAccount = handle(service.restrictAccount);
export const closeAccount = handle(service.closeAccount);
export const clientAccounts = handle(service.clientAccounts);
export const clientAffiliations = handle(service.clientAffiliations);
export const createAffiliation = handle(async req => ({ status: 201, body: await service.createAffiliation(req) }));
export const endAffiliation = handle(service.endAffiliation);
export const complianceProfile = handle(compliance.complianceProfile);
export const prepareComplianceProfile = handle(async req => ({ status: 201, body: await compliance.prepareComplianceProfile(req) }));
export const reviewComplianceProfile = handle(compliance.reviewComplianceProfile);

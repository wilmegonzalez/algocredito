import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import { requireSensitiveReauthentication } from '../mfa/sensitive-action.middleware.js';
import * as controller from './financial-operations.controller.js';

export const financialOperationsRouter = Router();

/*
 * Revertir un desembolso exige permiso propio y reautenticación (catálogo de
 * transiciones y manual operativo). El servicio conserva su contrato: solo
 * recibe el motivo.
 */
financialOperationsRouter.post(
  '/disbursements/:id/reverse',
  allowPermission('financial.disbursements.reverse'),
  requireSensitiveReauthentication(),
  controller.postDisbursementReversal
);

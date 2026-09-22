import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './payments.controller.js';

export const paymentsRouter = Router();

paymentsRouter.get('/payments', allowPermission('payments.view'), controller.getPayments);
paymentsRouter.get(
  '/payments/collectors',
  allowPermission('payments.create'),
  controller.getPaymentCollectors
);
paymentsRouter.get(
  '/payments/loans/:loanId/due-context',
  allowPermission('payments.create'),
  controller.getPaymentDueContext
);
// Previsualizar no cobra: no escribe nada y puede repetirse mientras se
// teclea el monto. Exige el mismo permiso que cobrar porque muestra saldos.
paymentsRouter.post(
  '/payments/preview',
  allowPermission('payments.create'),
  controller.postPaymentPreview
);
paymentsRouter.post('/payments', allowPermission('payments.create'), controller.postPayments);
paymentsRouter.post(
  '/payments/:id/void',
  allowPermission('payments.void'),
  controller.postPaymentVoid
);

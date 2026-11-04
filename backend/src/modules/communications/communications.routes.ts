import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './communications.controller.js';

export const communicationsRouter = Router();
const manage = allowPermission('notifications.manage');

communicationsRouter.get('/communications/settings', manage, controller.getSettings);
communicationsRouter.put('/communications/rules/:eventCode', manage, controller.putRule);
communicationsRouter.post('/communications/rules/:eventCode/preview', manage, controller.postPreview);
communicationsRouter.get('/communications/history', manage, controller.getHistory);
communicationsRouter.post('/communications/:id/resend', manage, controller.postResend);
communicationsRouter.get('/payments/:id/receipt-email', allowPermission('payments.view'), controller.getReceiptEmail);
communicationsRouter.post('/payments/:id/receipt-email', allowPermission('payments.create'), controller.postReceiptEmail);
communicationsRouter.get('/clients/:clientId/communication-preference', allowPermission('clients.view'), controller.getClientPreference);
communicationsRouter.put('/clients/:clientId/communication-preference', allowPermission('clients.edit'), controller.putClientPreference);

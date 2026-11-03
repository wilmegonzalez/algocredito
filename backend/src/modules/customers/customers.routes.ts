import { complianceReviewQueue } from '../accounts/accounts.controller.js';
import { Router } from 'express';
import {
  allowAnyPermission,
  allowPermission
} from '../../core/security/auth.middleware.js';
import * as controller from './customers.controller.js';

export const customersRouter = Router();

customersRouter.get('/clients', allowPermission('clients.view'), controller.getClients);
// Antes de `/clients/:id`. Express resuelve por orden de declaración: si la
// ruta con parámetro va primero, se queda con la palabra
// `document-availability` como identificador y responde 400 sin llegar
// nunca aquí.
customersRouter.get(
  '/clients/document-availability',
  allowAnyPermission('clients.create', 'clients.edit'),
  controller.getClientDocumentAvailability
);
// Keep this static collection route before the UUID detail route regardless of router mount order.
customersRouter.get('/clients/compliance-reviews', allowPermission('clients.compliance.view'), complianceReviewQueue);
customersRouter.get('/clients/:id', allowPermission('clients.view'), controller.getClientById);
customersRouter.post('/clients', allowPermission('clients.create'), controller.postClients);
customersRouter.patch('/clients/:id', allowPermission('clients.edit'), controller.patchClientsById);
customersRouter.post('/clients/:id/review', allowPermission('clients.approve'), controller.postClientsByIdReview);
customersRouter.post('/clients/:id/reopen', allowPermission('clients.reopen'), controller.postClientsByIdReopen);
customersRouter.get('/clients/:id/approval-history', allowPermission('clients.view'), controller.getClientsByIdApprovalHistory);
customersRouter.get('/client-assignees', allowPermission('clients.assign'), controller.getClientAssignees);
customersRouter.patch('/clients/:id/assignment', allowPermission('clients.assign'), controller.patchClientsByIdAssignment);
customersRouter.get(
  '/clients/:id/lifecycle',
  allowAnyPermission('clients.archive', 'clients.anonymize', 'clients.purge'),
  controller.getClientLifecycle
);
customersRouter.post(
  '/clients/:id/archive',
  allowPermission('clients.archive'),
  controller.postClientArchive
);
customersRouter.post(
  '/clients/:id/restore',
  allowPermission('clients.archive'),
  controller.postClientRestore
);
customersRouter.post(
  '/clients/:id/anonymize',
  allowPermission('clients.anonymize'),
  controller.postClientAnonymize
);
customersRouter.post(
  '/clients/:id/purge',
  allowPermission('clients.purge'),
  controller.postClientPurge
);

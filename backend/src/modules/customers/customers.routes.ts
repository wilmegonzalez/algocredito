import { complianceReviewQueue } from '../accounts/accounts.controller.js';
import { Router } from 'express';
import {
  allowAnyPermission,
  allowPermission
} from '../../core/security/auth.middleware.js';
import express from 'express';
import { config } from '../../core/config/environment.js';
import * as controller from './customers.controller.js';
import { getClientIncome, postClientIncome } from './client-income.service.js';
import * as company from './client-company.service.js';
import * as groups from './economic-groups.service.js';
import * as structure from './client-company-structure.service.js';

export const customersRouter = Router();

customersRouter.get('/economic-groups', allowPermission('clients.compliance.view'), groups.getEconomicGroups);
customersRouter.post('/economic-groups', allowPermission('clients.company.manage'), groups.proposeEconomicGroup);
customersRouter.post('/economic-groups/:versionId/review', allowPermission('clients.company.review'), groups.reviewEconomicGroup);
customersRouter.get('/economic-groups/evidence', allowPermission('clients.compliance.view'), groups.getEconomicGroupEvidence);
customersRouter.post('/economic-groups/evidence', allowPermission('clients.company.manage'),
  express.raw({ type: ['application/pdf', 'image/jpeg', 'image/png'], limit: config.MAX_UPLOAD_BYTES }),
  groups.uploadEconomicGroupEvidence);
customersRouter.get('/economic-groups/evidence/:evidenceId', allowPermission('clients.compliance.view'), groups.downloadEconomicGroupEvidence);

customersRouter.get('/clients', allowPermission('clients.view'), controller.getClients);
// Antes de `/clients/:id`. Express resuelve por orden de declaración: si la
// ruta con parámetro va primero, se queda con la palabra
// `document-availability` como identificador y responde 400 sin llegar
// nunca aquí.
customersRouter.get(
  '/clients/document-availability',
  allowAnyPermission('clients.create', 'clients.edit'),
  allowPermission('clients.sensitive.view'),
  controller.getClientDocumentAvailability
);
// Keep this static collection route before the UUID detail route regardless of router mount order.
customersRouter.get('/clients/compliance-reviews', allowPermission('clients.compliance.view'), complianceReviewQueue);
customersRouter.get('/clients/:id', allowPermission('clients.view'), controller.getClientById);
customersRouter.get('/clients/:id/income',
  allowAnyPermission('clients.income.view', 'loans.view', 'loans.create'), getClientIncome);
customersRouter.post('/clients/:id/income', allowPermission('clients.income.edit'), postClientIncome);
customersRouter.post('/clients', allowPermission('clients.create'), controller.postClients);
customersRouter.patch('/clients/:id', allowPermission('clients.edit'), controller.patchClientsById);
customersRouter.post('/clients/:id/review', allowPermission('clients.approve'), controller.postClientsByIdReview);
customersRouter.post('/clients/:id/reopen', allowPermission('clients.reopen'), controller.postClientsByIdReopen);
customersRouter.get('/clients/:id/approval-history', allowPermission('clients.view'), controller.getClientsByIdApprovalHistory);
// K1: expediente de clientes empresa.
customersRouter.get('/clients/:id/company-profile', allowPermission('clients.view'), allowPermission('clients.sensitive.view'), company.getCompanyProfile);
customersRouter.post('/clients/:id/company-profile', allowPermission('clients.company.manage'), company.postCompanyProfile);
customersRouter.post('/clients/:id/company-profile/:versionId/review', allowPermission('clients.company.review'), company.postCompanyProfileReview);
customersRouter.get('/clients/:id/company-documents', allowPermission('clients.view'), allowPermission('clients.sensitive.view'), company.getCompanyDocuments);
customersRouter.post('/clients/:id/company-documents', allowPermission('clients.company.manage'),
  express.raw({ type: ['application/pdf', 'image/jpeg', 'image/png'], limit: config.MAX_UPLOAD_BYTES }),
  company.postCompanyDocument);
customersRouter.get('/clients/:id/company-documents/:documentId/content', allowPermission('clients.view'), allowPermission('clients.sensitive.view'), company.getCompanyDocumentContent);
// K2: estructura societaria, representación y beneficiarios finales.
customersRouter.get('/clients/:id/company-structure', allowPermission('clients.view'), allowPermission('clients.sensitive.view'), structure.getCompanyStructure);
customersRouter.get('/clients/:id/company-structure/lookup', allowPermission('clients.company.manage'), structure.getCompanyPartyLookup);
customersRouter.post('/clients/:id/company-structure/relationships', allowPermission('clients.company.manage'), structure.postCompanyRelationship);
customersRouter.post('/clients/:id/company-structure/relationships/:relationshipId/end', allowPermission('clients.company.manage'), structure.postCompanyRelationshipEnd);
customersRouter.get('/clients/:id/representation-powers', allowPermission('clients.view'), allowPermission('clients.sensitive.view'), structure.getRepresentationPowers);
customersRouter.post('/clients/:id/representation-powers', allowPermission('clients.company.manage'), structure.postRepresentationPower);
customersRouter.post('/clients/:id/representation-powers/:powerId/review', allowPermission('clients.company.review'), structure.postRepresentationPowerReview);
customersRouter.post('/clients/:id/representation-powers/:powerId/revoke', allowPermission('clients.company.manage'), structure.postRepresentationPowerRevoke);
customersRouter.get('/clients/:id/representation/check', allowPermission('clients.view'), allowPermission('clients.sensitive.view'), structure.getRepresentationCheck);
customersRouter.get('/clients/:id/beneficial-owners', allowPermission('clients.view'), allowPermission('clients.sensitive.view'), structure.getBeneficialOwners);
customersRouter.post('/clients/:id/beneficial-owners/determinations', allowPermission('clients.company.manage'), structure.postBeneficialOwnerDetermination);
customersRouter.post('/clients/:id/beneficial-owners/determinations/:determinationId/review', allowPermission('clients.company.review'), structure.postBeneficialOwnerReview);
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

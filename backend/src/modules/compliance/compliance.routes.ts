import { respondWithReportFile } from '../reports/report-export.http.js';
import * as files from './compliance-report-exports.service.js';
import * as program from './program.service.js';
import * as reporting from './regulatory-reporting.service.js';
import * as investigations from './investigations.service.js';
import * as aml from './aml.service.js';
import express, { Router } from 'express';
import { config } from '../../core/config/environment.js';
import { allowAnyPermission, allowPermission } from '../../core/security/auth.middleware.js';
import * as screening from './screening.service.js';
import * as kyb from './kyb.service.js';
import * as controller from './compliance.controller.js';

/**
 * Cumplimiento (197). No depende del plan comercial: los controles regulatorios
 * obligatorios no se condicionan a la suscripción contratada. El área
 * confidencial no usa permisos: la habilita solo la designación de oficial.
 */
export const complianceRouter = Router();
const view = allowPermission('compliance.view');

complianceRouter.get('/compliance/overview', view, controller.getOverview);
complianceRouter.get('/compliance/catalog', view, controller.getCatalog);

complianceRouter.get('/compliance/profiles', view, controller.getProfiles);
complianceRouter.post('/compliance/profiles', allowPermission('compliance.profile.manage'), controller.postProfile);
complianceRouter.post('/compliance/profiles/:profileId/approve', allowPermission('compliance.profile.approve'), controller.approveProfile);
complianceRouter.post('/compliance/profiles/:profileId/reject', allowPermission('compliance.profile.approve'), controller.rejectProfile);
complianceRouter.post('/compliance/profiles/:profileId/withdraw', allowPermission('compliance.profile.manage'), controller.withdrawProfile);

complianceRouter.get('/compliance/designations', view, controller.getDesignations);
complianceRouter.post('/compliance/designations', allowPermission('compliance.officer.manage'), controller.postDesignation);
complianceRouter.post('/compliance/designations/:designationId/confirm', allowAnyPermission('compliance.officer.confirm', 'compliance.officer.manage'), controller.confirmDesignation);
// Rechazar: quien confirma o la persona designada (declinar). Revocar: quien
// gestiona o la persona designada (renuncia). El servicio comprueba cuál aplica.
complianceRouter.post('/compliance/designations/:designationId/reject', view, controller.rejectDesignation);
complianceRouter.post('/compliance/designations/:designationId/withdraw', allowPermission('compliance.officer.manage'), controller.withdrawDesignation);
complianceRouter.post('/compliance/designations/:designationId/revoke', view, controller.revokeDesignation);

complianceRouter.get('/compliance/confidential/status', view, controller.getConfidentialStatus);
complianceRouter.get('/compliance/confidential/workspace', view, controller.getConfidentialWorkspace);

complianceRouter.get('/compliance/policies', view, controller.getPolicies);
complianceRouter.post('/compliance/policies', allowPermission('compliance.policies.manage'), controller.postPolicy);
complianceRouter.post('/compliance/policies/:policyId/versions', allowPermission('compliance.policies.manage'), controller.postPolicyVersion);
complianceRouter.post('/compliance/policy-versions/:versionId/approve', allowPermission('compliance.policies.approve'), controller.approvePolicyVersion);
complianceRouter.post('/compliance/policy-versions/:versionId/reject', allowPermission('compliance.policies.approve'), controller.rejectPolicyVersion);
complianceRouter.post('/compliance/policy-versions/:versionId/withdraw', allowPermission('compliance.policies.manage'), controller.withdrawPolicyVersion);
complianceRouter.post('/compliance/policy-versions/:versionId/revoke', allowPermission('compliance.policies.approve'), controller.revokePolicyVersion);

complianceRouter.get('/compliance/evidence/:targetType/:targetId', allowAnyPermission('compliance.view', 'clients.compliance.view', 'compliance.investigations.view'), controller.getEvidence);
complianceRouter.post('/compliance/evidence/:targetType/:targetId',
  allowAnyPermission('compliance.profile.manage', 'compliance.profile.approve', 'compliance.officer.manage',
    'compliance.officer.confirm', 'compliance.policies.manage', 'compliance.policies.approve', 'clients.compliance.edit', 'compliance.investigations.manage', 'compliance.program.manage'),
  express.raw({ type: ['application/pdf', 'image/jpeg', 'image/png'], limit: config.MAX_UPLOAD_BYTES }),
  controller.postEvidence);
complianceRouter.get('/compliance/evidence/:targetType/:targetId/:evidenceId/content', allowAnyPermission('compliance.view', 'clients.compliance.view', 'compliance.investigations.view'), controller.getEvidenceContent);

complianceRouter.get('/compliance/retention', view, controller.getRetention);
complianceRouter.get('/compliance/events', view, controller.getEvents);

complianceRouter.get('/compliance/risk-follow-up', view, allowPermission('clients.compliance.view'), controller.getRiskFollowUp);
complianceRouter.get('/clients/:clientId/compliance/risk', allowPermission('clients.compliance.view'), controller.getRiskDossier);
complianceRouter.post('/clients/:clientId/compliance/risk', allowPermission('clients.compliance.edit'), controller.postRiskAssessment);
complianceRouter.post('/clients/:clientId/compliance/risk/:assessmentId/review', allowPermission('clients.compliance.review'), controller.postRiskReview);

const screeningView = [allowPermission('compliance.screening.view'), allowPermission('clients.compliance.view')];
complianceRouter.get('/compliance/screening', ...screeningView, screening.respond(screening.dashboard));
complianceRouter.get('/compliance/screening/coverage/export', ...screeningView, allowPermission('reports.export'), controller.getScreeningCoverageExport);
complianceRouter.post('/compliance/screening/checks', ...screeningView, allowPermission('compliance.screening.run'), screening.respond(screening.runCheck, 201));
complianceRouter.post('/compliance/screening/checks/:checkId/review', ...screeningView,
  allowPermission('compliance.screening.review'), screening.respond(screening.reviewCandidate));
complianceRouter.post('/compliance/screening/pep', ...screeningView, allowPermission('compliance.pep.manage'), screening.respond(screening.addPep, 201));

complianceRouter.post('/compliance/screening/pep/:observationId/review', ...screeningView,
  allowPermission('compliance.pep.approve'), screening.respond(screening.reviewPep));

// K3 · KYB: expediente de clientes empresa. Sin licencia de cuentas; el bloqueo financiero de 201 sigue.
complianceRouter.get('/compliance/kyb', allowPermission('clients.compliance.view'), screening.respond(kyb.list));
complianceRouter.get('/compliance/kyb/:clientId', allowPermission('clients.compliance.view'), screening.respond(kyb.dossier));
complianceRouter.post('/compliance/kyb/:clientId/screening', ...screeningView, allowPermission('compliance.screening.run'), screening.respond(kyb.screen, 201));
complianceRouter.get('/compliance/kyb/:clientId/profile', allowPermission('clients.compliance.view'), screening.respond(kyb.profile));
complianceRouter.post('/compliance/kyb/:clientId/profile', allowPermission('clients.compliance.edit'), screening.respond(kyb.prepareProfile, 201));
complianceRouter.post('/compliance/kyb/:clientId/profile/:profileId/review', allowPermission('clients.compliance.review'), screening.respond(kyb.reviewProfile));


complianceRouter.get('/compliance/monitoring', view, screening.respond(aml.dashboard));
complianceRouter.get('/compliance/monitoring/findings/:findingId', view, screening.respond(aml.findingDetails));
complianceRouter.post('/compliance/monitoring/rules', allowPermission('compliance.policies.manage'), screening.respond(aml.propose,201));
complianceRouter.post('/compliance/monitoring/rules/:ruleId/decision', allowPermission('compliance.policies.approve'), screening.respond(aml.transition));
complianceRouter.post('/compliance/monitoring/runs', allowPermission('compliance.policies.manage'), screening.respond(aml.schedule,201));
complianceRouter.post('/compliance/monitoring/findings/:findingId/review', allowPermission('compliance.policies.approve'), screening.respond(aml.reviewFinding));

complianceRouter.use('/compliance/investigations', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
complianceRouter.get('/compliance/investigations', screening.respond(investigations.overview));
complianceRouter.get('/compliance/investigations/alerts', screening.respond(investigations.alerts));
complianceRouter.get('/compliance/investigations/sources/:source/:sourceId/:candidate', screening.respond(investigations.sourceDetail));
complianceRouter.post('/compliance/investigations/alerts', screening.respond(investigations.updateAlert,201));
complianceRouter.get('/compliance/investigations/cases', screening.respond(investigations.cases));
complianceRouter.post('/compliance/investigations/cases', screening.respond(investigations.openCase,201));
complianceRouter.get('/compliance/investigations/cases/:investigationId', screening.respond(investigations.details));
complianceRouter.get('/compliance/investigations/cases/:investigationId/history', screening.respond(investigations.history));
complianceRouter.post('/compliance/investigations/cases/:investigationId/history', screening.respond(investigations.addEvent,201));

complianceRouter.use('/compliance/regulatory-reports', (_req, res, next) => { res.set('Cache-Control','no-store'); next(); });
complianceRouter.get('/compliance/regulatory-reports', screening.respond(reporting.list));
complianceRouter.get('/compliance/regulatory-reports/origins', screening.respond(reporting.origins));
complianceRouter.post('/compliance/regulatory-reports', screening.respond(reporting.create,201));
complianceRouter.get('/compliance/regulatory-reports/:reportId', screening.respond(reporting.details));
complianceRouter.post('/compliance/regulatory-reports/:reportId/events', screening.respond(reporting.transition,201));

complianceRouter.use('/compliance/program',(_req,res,next)=>{res.set('Cache-Control','no-store');next();});
complianceRouter.post('/compliance/due-diligence/report-file', respondWithReportFile(files.dueDiligenceFile));
complianceRouter.post('/compliance/screening/report-file', respondWithReportFile(files.screeningFile));
complianceRouter.post('/compliance/monitoring/report-file', respondWithReportFile(files.monitoringFile));
complianceRouter.post('/compliance/investigations/queue-file', respondWithReportFile(files.investigationQueueFile));
complianceRouter.post('/compliance/investigations/report-file', respondWithReportFile(files.investigationFile));
complianceRouter.post('/compliance/regulatory-reports/release-file', respondWithReportFile(reporting.releasedReportFile));

complianceRouter.get('/compliance/program',screening.respond(program.list));
complianceRouter.post('/compliance/program',screening.respond(program.create,201));
complianceRouter.get('/compliance/program/options',screening.respond(program.options));
complianceRouter.get('/compliance/program/report',screening.respond(program.managementReport));
complianceRouter.get('/compliance/program/report/export', allowPermission('reports.export'), controller.getProgramExport);
complianceRouter.get('/compliance/program/:itemId',screening.respond(program.detail));
complianceRouter.post('/compliance/program/:itemId/events',screening.respond(program.transition,201));

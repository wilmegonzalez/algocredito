import type { Request, RequestHandler } from 'express';
import { respondWithReportFile } from '../reports/report-export.http.js';
import { exportManagementReport } from './program.service.js';
import { exportCoverage } from './screening.service.js';
import * as service from './compliance.service.js';
import * as governance from './compliance-governance.service.js';
import * as policies from './compliance-policies.service.js';
import * as risk from './compliance-risk.service.js';
import * as evidence from './compliance-evidence.service.js';

const handle = (work: (req: Request) => Promise<unknown>, status = 200): RequestHandler => async (req, res, next) => {
  try { res.status(status).json(await work(req)); } catch (error) { next(error); }
};

export const getOverview = handle(service.overview);
export const getCatalog = handle(service.catalog);
export const getProfiles = handle(service.listProfiles);
export const postProfile = handle(service.proposeProfile, 201);
export const approveProfile = handle((req) => service.decideProfile(req, 'APPROVED'));
export const rejectProfile = handle((req) => service.decideProfile(req, 'REJECTED'));
export const withdrawProfile = handle((req) => service.decideProfile(req, 'WITHDRAWN'));

export const getDesignations = handle(governance.listDesignations);
export const postDesignation = handle(governance.proposeDesignation, 201);
export const confirmDesignation = handle((req) => governance.transitionDesignation(req, 'CONFIRM'));
export const rejectDesignation = handle((req) => governance.transitionDesignation(req, 'REJECT'));
export const withdrawDesignation = handle((req) => governance.transitionDesignation(req, 'WITHDRAW'));
export const revokeDesignation = handle((req) => governance.transitionDesignation(req, 'REVOKE'));
export const getConfidentialStatus = handle(governance.confidentialStatus);
export const getConfidentialWorkspace = handle(governance.confidentialWorkspace);

export const getPolicies = handle(policies.listPolicies);
export const postPolicy = handle(policies.createPolicy, 201);
export const postPolicyVersion = handle(policies.draftPolicyVersion, 201);
export const approvePolicyVersion = handle((req) => policies.transitionPolicyVersion(req, 'APPROVE'));
export const rejectPolicyVersion = handle((req) => policies.transitionPolicyVersion(req, 'REJECT'));
export const withdrawPolicyVersion = handle((req) => policies.transitionPolicyVersion(req, 'WITHDRAW'));
export const revokePolicyVersion = handle((req) => policies.transitionPolicyVersion(req, 'REVOKE'));

export const getEvidence = handle(evidence.listEvidence);
export const postEvidence = handle(evidence.uploadEvidence, 201);
export const getEvidenceContent = evidence.evidenceContent;

export const getRetention = handle(service.retention);
export const getEvents = handle(service.events);

export const getRiskDossier = handle(risk.riskDossier);
export const postRiskAssessment = handle(risk.prepareRisk, 201);
export const postRiskReview = handle(risk.reviewRisk, 201);
export const getRiskFollowUp = handle(risk.riskFollowUp);

export const getProgramExport = respondWithReportFile(exportManagementReport);
export const getScreeningCoverageExport = respondWithReportFile(exportCoverage);

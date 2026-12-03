import { respond } from './business-lending.service.js';
import * as service from './business-lending.service.js';
import * as signatures from './business-signatures.service.js';

export const getProductEligibility = respond(service.getProductEligibility);
export const postProductEligibility = respond(service.postProductEligibility, 201);
export const getAnalyses = respond(service.listAnalyses);
export const postAnalysis = respond(service.prepareAnalysis, 201);
export const getPowerLimits = respond(service.listPowerLimits);
export const postPowerLimit = respond(service.preparePowerLimit, 201);
export const postPowerLimitReview = respond(service.reviewPowerLimit);
export const postPowerLimitRevoke = respond(service.revokePowerLimit);
export const getReadiness = respond(service.readiness);
export const getContractSignatures = respond(signatures.listContractSignatures);
export const putContractSignature = respond(signatures.recordContractSignature, 201);

import type { RequestHandler } from 'express';
import * as service from './cash.service.js';
import * as evidenceService from './cash-evidence.service.js';
import * as cashiersService from './cash-cashiers.service.js';
import * as officersService from './cash-officers.service.js';
import * as limitsService from './cash-limits.service.js';
import * as transfersService from './cash-transfers.service.js';
import * as auditsService from './cash-audits.service.js';
import * as differencesService from './cash-differences.service.js';
import * as vaultService from './cash-vault.service.js';
import * as vaultDayService from './cash-vault-day.service.js';
import * as deliveryService from './cash-fund-delivery.service.js';
import * as legacyService from './cash-legacy.service.js';

const handler = (
  callback: (req: Parameters<RequestHandler>[0]) => Promise<unknown>,
  status = 200
): RequestHandler => async (req, res, next) => {
  try {
    res.status(status).json(await callback(req));
  } catch (error) {
    next(error);
  }
};

export const getSettings = handler(service.getSettings);
export const patchSettings = handler(service.patchSettings);
export const getPaymentMethods = handler(service.getPaymentMethods);
export const patchPaymentMethod = handler(service.patchPaymentMethod);
export const patchConfiguration = handler(service.patchConfiguration);
export const getRegisters = handler(service.listRegisters);
export const postRegister = handler(service.createRegister, 201);
export const patchRegister = handler(service.updateRegister);
export const postRegisterStatus = handler(service.changeRegisterStatus);
export const getSessions = handler(service.listSessions);
export const postSession = handler(service.openSession, 201);
export const getEligibleSessions = handler(service.eligibleSessions);
export const getSession = handler(service.detail);
export const postMovement = handler(service.addMovement, 201);
export const postMovementReverse = handler(service.reverseMovement);
export const postSubmit = handler(service.submit);
export const postReview = handler(service.review);
export const postDecision = handler(service.decide);
export const postClose = handler(service.close);
export const postReopen = handler(service.reopen);
export const getDailySummary = handler(service.dailySummary);
export const getDailyReportCsv: RequestHandler = async (req, res, next) => {
  try {
    const report = await service.dailySummary(req);
    res
      .status(200)
      .type('text/csv; charset=utf-8')
      .setHeader(
        'Content-Disposition',
        `attachment; filename="caja-${report.operationalDate}.csv"`
      )
      .send(service.dailySummaryCsv(report));
  } catch (error) {
    next(error);
  }
};
export const putEvidence: RequestHandler = async (req, res, next) => {
  try {
    res.status(201).json(await evidenceService.upload(req));
  } catch (error) {
    next(error);
  }
};
export const getEvidenceContent: RequestHandler = async (req, res, next) => {
  try {
    await evidenceService.content(req, res);
  } catch (error) {
    next(error);
  }
};

export const getDenominations = handler(service.listDenominations);

export const getCashiers = handler(cashiersService.listAssignments);
export const postCashier = handler(cashiersService.assignCashier, 201);
export const postCashierStatus = handler(cashiersService.changeAssignmentStatus);
export const postCashierTransfer = handler(cashiersService.transferCashier, 201);
export const getCashierProfile = handler(cashiersService.cashierProfile);
export const patchCashierSequence = handler(cashiersService.retiredCashierSequence);
export const patchCashierCode = handler(cashiersService.updateCashierCode);
export const getOfficers = handler(officersService.listAssignments);
export const postOfficer = handler(officersService.assignOfficer, 201);
export const postOfficerStatus = handler(officersService.changeAssignmentStatus);
export const getOfficerProfile = handler(officersService.officerProfile);
export const getLimitPolicies = handler(limitsService.listPolicies);
export const postLimitPolicy = handler(limitsService.savePolicy, 201);
export const postLimitPolicyRetire = handler(limitsService.retirePolicy);
export const getLimitsEffective = handler(limitsService.effectiveLimitsForContext);
export const getLimitExceptions = handler(limitsService.listExceptionRequests);
export const postLimitException = handler(limitsService.requestException, 201);
export const postLimitExceptionDecision = handler(limitsService.decideExceptionRequest);
export const postLimitExceptionCancel = handler(limitsService.cancelExceptionRequest);
export const getTransfers = handler(transfersService.listTransfers);
export const getTransfer = handler(transfersService.getTransfer);
export const postTransfer = handler(transfersService.requestTransfer, 201);
export const postTransferDecision = handler(transfersService.approveTransfer);
export const postTransferDispatch = handler(transfersService.dispatchTransfer);
export const postTransferReceive = handler(transfersService.receiveTransfer);
export const postTransferReconcile = handler(transfersService.reconcileTransfer);
export const postTransferCancel = handler(transfersService.cancelTransfer);
export const postTransferReverse = handler(transfersService.reverseTransfer);
export const getCashAudits = handler(auditsService.listAudits);
export const getCashAudit = handler(auditsService.getAudit);
export const postCashAudit = handler(auditsService.requestAudit, 201);
export const postCashAuditDeclaration = handler(auditsService.declareAudit);
export const postCashAuditSignature = handler(auditsService.signAudit);
export const postCashAuditResolution = handler(auditsService.resolveAudit);
export const postCashAuditCancel = handler(auditsService.cancelAudit);

export const getCashDifferences = handler(differencesService.listDifferences);
export const getCashDifference = handler(differencesService.getDifference);
export const postCashDifferenceExplanation = handler(differencesService.explainDifference);
export const postCashDifferenceDecision = handler(differencesService.decideDifference);
export const postCashDifferenceApproval = handler(differencesService.approveAdditionally);
export const postCashDifferenceClosure = handler(differencesService.closeDifference);
export const getCashDifferenceReport = handler(differencesService.differenceReport);
export const getCashDifferenceTolerancePolicies = handler(differencesService.listTolerancePolicies);
export const putCashDifferenceTolerancePolicy = handler(
  differencesService.saveTolerancePolicy,
  201
);

export const getCustodyPolicy = handler(vaultService.getPolicy);
export const getCustodyPolicyHistory = handler(vaultService.getPolicyHistory);
export const patchCustodyPolicy = handler(vaultService.updatePolicy);
export const getVaults = handler(vaultService.listVaults);
export const getVault = handler(vaultService.vaultDetail);
export const postVaultFund = handler(vaultService.fundVault, 201);
export const postVaultWithdrawal = handler(vaultService.withdrawVault, 201);
export const postVaultCount = handler(vaultService.countVault, 201);
export const postVaultDayOpen = handler(vaultDayService.openVaultDay, 201);
export const postVaultDayClose = handler(vaultDayService.closeVaultDay, 201);
export const getVaultDay = handler(vaultDayService.vaultDayDetail);
export const getCustodies = handler(vaultService.listCustodies);
export const postCustody = handler(vaultService.openCustody, 201);
export const getCustody = handler(vaultService.custodyDetail);
export const postCustodySubmit = handler(vaultService.submitCustodyClosure);
export const postCustodyReview = handler(vaultService.reviewCustody);
export const postCustodyDecision = handler(vaultService.decideCustody);
export const postCustodyClose = handler(vaultService.closeCustody);
export const postCustodyReopen = handler(vaultService.reopenCustody);

export const getDeliveries = handler(deliveryService.listDeliveries);
export const postDelivery = handler(deliveryService.registerDelivery, 201);
export const postReturn = handler(deliveryService.registerReturn, 201);
export const getDelivery = handler(deliveryService.deliveryDetail);
export const postDeliveryConfirm = handler(deliveryService.confirmDelivery);
export const postDeliveryCancel = handler(deliveryService.cancelDelivery);

/** Efectivo histórico anterior al módulo de Caja (128, M-legacy). */
export const getLegacyCash = handler(legacyService.getLegacyCashPending);
export const postLegacyCashRegularization = handler(
  legacyService.postLegacyCashRegularization, 201
);

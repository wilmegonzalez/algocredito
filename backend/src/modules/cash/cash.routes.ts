import express, { Router } from 'express';
import { config } from '../../core/config/environment.js';
import { allowAnyPermission, allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './cash.controller.js';
import { requireCashModuleEnabled } from './cash-module.middleware.js';

export const cashRouter = Router();

cashRouter.use('/cash', requireCashModuleEnabled);

cashRouter.get('/cash/settings', allowPermission('cash.view'), controller.getSettings);
cashRouter.patch('/cash/settings', allowPermission('cash.registers.manage'), controller.patchSettings);
cashRouter.get('/cash/payment-methods', allowPermission('payments.create'), controller.getPaymentMethods);
cashRouter.patch(
  '/cash/payment-methods/:code',
  allowPermission('cash.registers.manage'),
  controller.patchPaymentMethod
);
cashRouter.patch(
  '/cash/configuration',
  allowPermission('cash.registers.manage'),
  controller.patchConfiguration
);
cashRouter.get('/cash/cashiers', allowPermission('cash.view'), controller.getCashiers);
cashRouter.post('/cash/cashiers', allowPermission('cash.cashiers.manage'), controller.postCashier);
// Traslado a otra caja o sucursal: deshabilita la asignación vigente y crea
// la nueva en una sola transacción, con las mismas exigencias que retirar al
// cajero de Caja.
cashRouter.post(
  '/cash/cashiers/:assignmentId/transfer',
  allowPermission('cash.cashiers.manage'),
  controller.postCashierTransfer
);
cashRouter.post(
  '/cash/cashiers/:assignmentId/status',
  allowPermission('cash.cashiers.manage'),
  controller.postCashierStatus
);
cashRouter.get(
  '/cash/cashiers/:cashierUserId/profile',
  allowAnyPermission('cash.cashiers.manage', 'cash.sessions.operate'),
  controller.getCashierProfile
);
// Retirada en la 158: CJ/EG son series de la empresa (Numeraciones y
// secuencias). Responde 410 sin configurar ni generar números.
cashRouter.patch(
  '/cash/cashiers/:cashierUserId/sequence',
  allowPermission('cash.cashiers.manage'),
  controller.patchCashierSequence
);
cashRouter.patch(
  '/cash/cashiers/:cashierUserId/code',
  allowPermission('cash.cashiers.manage'),
  controller.patchCashierCode
);
cashRouter.get('/cash/officers', allowPermission('cash.view'), controller.getOfficers);
cashRouter.post('/cash/officers', allowPermission('cash.officers.manage'), controller.postOfficer);
cashRouter.post(
  '/cash/officers/:assignmentId/status',
  allowPermission('cash.officers.manage'),
  controller.postOfficerStatus
);
cashRouter.get(
  '/cash/officers/:officerUserId/profile',
  allowAnyPermission('cash.officers.manage', 'cash.vault.manage'),
  controller.getOfficerProfile
);
cashRouter.get('/cash/limits/policies', allowPermission('cash.view'), controller.getLimitPolicies);
cashRouter.post('/cash/limits/policies', allowPermission('cash.limits.manage'), controller.postLimitPolicy);
cashRouter.post(
  '/cash/limits/policies/:policyId/retire',
  allowPermission('cash.limits.manage'),
  controller.postLimitPolicyRetire
);
cashRouter.get('/cash/limits/effective', allowPermission('cash.view'), controller.getLimitsEffective);
cashRouter.get('/cash/limits/exceptions', allowPermission('cash.view'), controller.getLimitExceptions);
// Pedir una excepción es de quien opera efectivo: consultar Caja no basta.
cashRouter.post('/cash/limits/exceptions', allowAnyPermission('cash.sessions.operate', 'cash.movements.create', 'cash.sessions.fund',
  'cash.vault.manage', 'cash.custody.open', 'cash.transfers.request', 'payments.create'), controller.postLimitException);
cashRouter.post(
  '/cash/limits/exceptions/:requestId/decision',
  allowPermission('cash.limits.approve-exception'),
  controller.postLimitExceptionDecision
);
cashRouter.post(
  '/cash/limits/exceptions/:requestId/cancel',
  allowPermission('cash.view'),
  controller.postLimitExceptionCancel
);
// Transferencias formales de efectivo, con doble control de extremo a extremo.
cashRouter.get('/cash/transfers', allowPermission('cash.view'), controller.getTransfers);
cashRouter.post(
  '/cash/transfers',
  allowPermission('cash.transfers.request'),
  controller.postTransfer
);
cashRouter.get('/cash/transfers/:transferId', allowPermission('cash.view'), controller.getTransfer);
cashRouter.post(
  '/cash/transfers/:transferId/decision',
  allowPermission('cash.transfers.approve'),
  controller.postTransferDecision
);
cashRouter.post(
  '/cash/transfers/:transferId/dispatch',
  allowAnyPermission('cash.transfers.request', 'cash.sessions.fund', 'cash.sessions.operate'),
  controller.postTransferDispatch
);
cashRouter.post(
  '/cash/transfers/:transferId/receive',
  allowAnyPermission('cash.transfers.request', 'cash.sessions.operate', 'cash.custody.open'),
  controller.postTransferReceive
);
cashRouter.post(
  '/cash/transfers/:transferId/reconcile',
  allowPermission('cash.transfers.approve'),
  controller.postTransferReconcile
);
cashRouter.post(
  '/cash/transfers/:transferId/cancel',
  allowPermission('cash.transfers.request'),
  controller.postTransferCancel
);
cashRouter.post(
  '/cash/transfers/:transferId/reverse',
  allowPermission('cash.transfers.approve'),
  controller.postTransferReverse
);
// Arqueos sorpresa: el objetivo no los conoce por anticipado.
cashRouter.get('/cash/audits', allowPermission('cash.view'), controller.getCashAudits);
cashRouter.post(
  '/cash/audits',
  allowPermission('cash.audits.request'),
  controller.postCashAudit
);
cashRouter.get('/cash/audits/:auditId', allowPermission('cash.view'), controller.getCashAudit);
cashRouter.post(
  '/cash/audits/:auditId/declaration',
  allowAnyPermission('cash.audits.declare', 'cash.audits.request'),
  controller.postCashAuditDeclaration
);
cashRouter.post(
  '/cash/audits/:auditId/signature',
  allowPermission('cash.view'),
  controller.postCashAuditSignature
);
cashRouter.post(
  '/cash/audits/:auditId/resolution',
  allowPermission('cash.audits.resolve'),
  controller.postCashAuditResolution
);
cashRouter.post(
  '/cash/audits/:auditId/cancel',
  allowPermission('cash.audits.request'),
  controller.postCashAuditCancel
);

cashRouter.get('/cash/differences', allowPermission('cash.view'), controller.getCashDifferences);
cashRouter.get(
  '/cash/differences/report',
  allowAnyPermission('cash.reports.view', 'cash.differences.review'),
  controller.getCashDifferenceReport
);
cashRouter.get(
  '/cash/differences/tolerance-policies',
  allowAnyPermission('cash.differences.tolerance.manage', 'cash.differences.review'),
  controller.getCashDifferenceTolerancePolicies
);
cashRouter.put(
  '/cash/differences/tolerance-policies',
  allowPermission('cash.differences.tolerance.manage'),
  controller.putCashDifferenceTolerancePolicy
);
cashRouter.get(
  '/cash/differences/:differenceId',
  allowPermission('cash.view'),
  controller.getCashDifference
);
cashRouter.post(
  '/cash/differences/:differenceId/explanation',
  allowAnyPermission('cash.view'),
  controller.postCashDifferenceExplanation
);
cashRouter.post(
  '/cash/differences/:differenceId/decision',
  allowPermission('cash.differences.review'),
  controller.postCashDifferenceDecision
);
cashRouter.post(
  '/cash/differences/:differenceId/additional-approval',
  allowPermission('cash.differences.approve'),
  controller.postCashDifferenceApproval
);
cashRouter.post(
  '/cash/differences/:differenceId/closure',
  allowPermission('cash.differences.close'),
  controller.postCashDifferenceClosure
);
cashRouter.get('/cash/registers', allowPermission('cash.view'), controller.getRegisters);
cashRouter.post('/cash/registers', allowPermission('cash.registers.manage'), controller.postRegister);
cashRouter.patch('/cash/registers/:registerId', allowPermission('cash.registers.manage'), controller.patchRegister);
cashRouter.post('/cash/registers/:registerId/status', allowPermission('cash.registers.manage'), controller.postRegisterStatus);
cashRouter.get('/cash/sessions', allowPermission('cash.view'), controller.getSessions);
cashRouter.get('/cash/sessions/eligible', allowPermission('payments.create'), controller.getEligibleSessions);
cashRouter.post('/cash/sessions', allowPermission('cash.sessions.open'), controller.postSession);
cashRouter.get('/cash/sessions/:sessionId', allowPermission('cash.view'), controller.getSession);
cashRouter.post('/cash/sessions/:sessionId/movements', allowPermission('cash.movements.create'), controller.postMovement);
cashRouter.post('/cash/movements/:movementId/reverse', allowPermission('cash.movements.reverse'), controller.postMovementReverse);
cashRouter.post('/cash/sessions/:sessionId/submit', allowPermission('cash.sessions.operate'), controller.postSubmit);
cashRouter.post('/cash/sessions/:sessionId/review', allowPermission('cash.sessions.review'), controller.postReview);
cashRouter.post('/cash/sessions/:sessionId/decision', allowPermission('cash.sessions.approve'), controller.postDecision);
cashRouter.post('/cash/sessions/:sessionId/close', allowPermission('cash.sessions.approve'), controller.postClose);
cashRouter.post('/cash/sessions/:sessionId/reopen', allowPermission('cash.sessions.reopen'), controller.postReopen);
// Resumen operativo de la caja propia. Cajero base tiene `cash.view`; los
// informes consolidados continúan protegidos por `cash.reports.view`.
cashRouter.get('/cash/daily-summary', allowPermission('cash.view'), controller.getDailySummary);
cashRouter.get('/cash/reports', allowPermission('cash.reports.view'), controller.getDailySummary);
cashRouter.get('/cash/reports.csv', allowPermission('cash.reports.view'), controller.getDailyReportCsv);
cashRouter.put(
  '/cash/evidence',
  express.raw({
    type: ['application/pdf', 'image/jpeg', 'image/png'],
    limit: config.MAX_UPLOAD_BYTES
  }),
  controller.putEvidence
);
cashRouter.get(
  '/cash/evidence/:evidenceId/content',
  allowPermission('cash.view'),
  controller.getEvidenceContent
);

cashRouter.get('/cash/denominations', allowPermission('cash.view'), controller.getDenominations);

cashRouter.get('/cash/custody-policy', allowPermission('cash.view'), controller.getCustodyPolicy);
cashRouter.get('/cash/custody-policy/history', allowPermission('cash.vault.manage'), controller.getCustodyPolicyHistory);
cashRouter.patch('/cash/custody-policy', allowPermission('cash.vault.manage'), controller.patchCustodyPolicy);

cashRouter.get('/cash/vaults', allowPermission('cash.view'), controller.getVaults);
cashRouter.get('/cash/vaults/:vaultId', allowPermission('cash.view'), controller.getVault);
cashRouter.post('/cash/vaults/fund', allowPermission('cash.vault.manage'), controller.postVaultFund);
cashRouter.post('/cash/vaults/withdraw', allowPermission('cash.vault.manage'), controller.postVaultWithdrawal);
cashRouter.post(
  '/cash/vaults/:vaultId/count',
  allowAnyPermission('cash.vault.manage', 'cash.audits.declare'),
  controller.postVaultCount
);

// El día de la bóveda: se abre contando y se cierra contando. Quien cuenta no
// envía lo que espera encontrar; eso lo calcula el servidor.
cashRouter.get('/cash/vaults/:vaultId/day', allowPermission('cash.view'), controller.getVaultDay);
cashRouter.post('/cash/vaults/day/open', allowPermission('cash.vault.manage'), controller.postVaultDayOpen);
cashRouter.post('/cash/vaults/day/close', allowPermission('cash.vault.manage'), controller.postVaultDayClose);

cashRouter.get('/cash/custodies', allowPermission('cash.view'), controller.getCustodies);
cashRouter.post('/cash/custodies', allowPermission('cash.custody.open'), controller.postCustody);
cashRouter.get('/cash/custodies/:custodyId', allowPermission('cash.view'), controller.getCustody);
cashRouter.post('/cash/custodies/:custodyId/submit', allowPermission('cash.custody.open'), controller.postCustodySubmit);
cashRouter.post('/cash/custodies/:custodyId/review', allowPermission('cash.custody.review'), controller.postCustodyReview);
cashRouter.post('/cash/custodies/:custodyId/decision', allowPermission('cash.custody.approve'), controller.postCustodyDecision);
cashRouter.post('/cash/custodies/:custodyId/close', allowPermission('cash.custody.approve'), controller.postCustodyClose);
cashRouter.post('/cash/custodies/:custodyId/reopen', allowPermission('cash.custody.reopen'), controller.postCustodyReopen);

cashRouter.get(
  '/cash/fund-deliveries',
  allowAnyPermission('cash.sessions.fund', 'cash.sessions.operate', 'cash.custody.review'),
  controller.getDeliveries
);
cashRouter.post('/cash/fund-deliveries', allowPermission('cash.sessions.fund'), controller.postDelivery);
cashRouter.post('/cash/fund-deliveries/returns', allowPermission('cash.sessions.operate'), controller.postReturn);
cashRouter.get(
  '/cash/fund-deliveries/:deliveryId',
  allowAnyPermission('cash.sessions.fund', 'cash.sessions.operate', 'cash.custody.review'),
  controller.getDelivery
);
cashRouter.post(
  '/cash/fund-deliveries/:deliveryId/confirm',
  allowAnyPermission('cash.sessions.fund', 'cash.sessions.operate'),
  controller.postDeliveryConfirm
);
cashRouter.post('/cash/fund-deliveries/:deliveryId/cancel', allowAnyPermission('cash.sessions.fund', 'cash.sessions.operate'), controller.postDeliveryCancel);

/*
 * Efectivo histórico anterior al módulo de Caja (128, M-legacy). Consultarlo
 * es parte de la vista de caja; reconocerlo es un acto administrativo con su
 * propio permiso, porque cambia de cuenta un saldo contable.
 */
cashRouter.get(
  '/cash/legacy-cash',
  allowPermission('cash.view'),
  controller.getLegacyCash
);
cashRouter.post(
  '/cash/legacy-cash/regularizations',
  allowPermission('cash.legacy.regularize'),
  controller.postLegacyCashRegularization
);

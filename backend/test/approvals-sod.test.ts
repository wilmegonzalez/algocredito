import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTenantPolicy,
  canAutomaticallyApproveLoan,
  loanApprovalRequirement
} from '../src/core/policies/tenant-policy.service.js';
import { selfReviewBlocked, type ApprovalItem } from '../src/modules/operations/approvals.repository.js';

/*
 * Excepción del propietario y segregación de funciones en aprobaciones.
 *
 * `ownerAutoApproveLoans` solo decide si el préstamo que crea el propietario
 * nace aprobado cuando la política exige exactamente una aprobación. No
 * concede autoaprobación a otros roles administrativos.
 */

function policy(overrides: Record<string, unknown> = {}) {
  return buildTenantPolicy({
    requireClientDocument: false,
    requireClientEmail: false,
    requireClientAddress: false,
    requireClientApproval: true,
    ownerAutoApproveClients: true,
    rejectedClientRetentionDays: 30,
    minimumLoanAmount: 100,
    maximumLoanAmount: 1_000_000,
    defaultInterestRate: 24,
    defaultPaymentFrequency: 'MONTHLY',
    allowPrincipalPrepayments: true,
    requireLoanApproval: true,
    ownerAutoApproveLoans: true,
    minimumLoanApprovals: 1,
    doubleApprovalAbove: null,
    requireOwnerApprovalAbove: null,
    requireIdentityDocumentForDisbursement: true,
    requireSignedContractForDisbursement: true,
    requireSignedContractCopyForDisbursement: false,
    maxSessionDurationMinutes: 240,
    passwordMinimumLength: 12,
    passwordRequireLowercase: true,
    passwordRequireUppercase: true,
    passwordRequireNumber: true,
    passwordRequireSpecial: true,
    accessScheduleEnabled: false,
    accessStartTime: '08:00',
    accessEndTime: '18:00',
    accessDays: [1, 2, 3, 4, 5],
    requireMfaForAllUsers: false,
    currency: 'DOP',
    timezone: 'America/Santo_Domingo',
    name: 'Empresa',
    legalName: null,
    taxId: null,
    contactPhone: null,
    address: null,
    ...overrides
  } as Parameters<typeof buildTenantPolicy>[0]);
}

function automatic(isOwner: boolean, overrides: Record<string, unknown> = {}, principal = 1000) {
  const tenantPolicy = policy(overrides);
  return canAutomaticallyApproveLoan({
    policy: tenantPolicy,
    isOwner,
    requirement: loanApprovalRequirement({ policy: tenantPolicy, principal })
  });
}

test('ownerAutoApproveLoans: solo el propietario y solo con una aprobación exigida', () => {
  assert.equal(automatic(true), true);
  assert.equal(automatic(true, { ownerAutoApproveLoans: false }), false);
  assert.equal(automatic(false), false, 'un administrador no hereda la excepción');
  assert.equal(automatic(true, { minimumLoanApprovals: 2 }), false);
  assert.equal(automatic(true, { doubleApprovalAbove: 500 }), false);
});

test('sin aprobación exigida por la empresa, la solicitud nace aprobada para cualquiera', () => {
  assert.equal(automatic(false, { requireLoanApproval: false }), true);
  assert.equal(automatic(true, { requireLoanApproval: false, ownerAutoApproveLoans: false }), true);
});

test('centro de aprobaciones: lo propio no se revisa, salvo el propietario', () => {
  const item = (ownRequest?: boolean) => ({
    id: 'x', kind: 'LOAN', requestedAt: '2026-10-06', total: 1, ownRequest
  }) as ApprovalItem;
  assert.equal(selfReviewBlocked(item(true), false), true);
  assert.equal(selfReviewBlocked(item(true), true), false);
  assert.equal(selfReviewBlocked(item(false), false), false);
  assert.equal(selfReviewBlocked(item(undefined), false), false);
});

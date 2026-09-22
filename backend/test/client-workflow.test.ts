import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canAccessAssignedRecord,
  canReviewClient,
  hasAssignedPortfolioScope,
  initialClientApproval,
  isClientEligibleForLoan,
  nextClientApprovalStatus,
  reopenedClientStatus
} from '../src/modules/customers/client-workflow.service.js';

test('owner-created clients are approved and active immediately', () => {
  assert.deepEqual(initialClientApproval(true), {
    approvalStatus: 'APPROVED',
    operationalStatus: 'ACTIVE',
    auditAction: 'CLIENT_AUTO_APPROVED'
  });
});

test('only a rejected client can be reopened for a new approval', () => {
  assert.deepEqual(reopenedClientStatus('REJECTED'), {
    approvalStatus: 'PENDING_APPROVAL',
    operationalStatus: 'INACTIVE'
  });
  assert.equal(reopenedClientStatus('APPROVED'), null);
  assert.equal(reopenedClientStatus('PENDING_APPROVAL'), null);
});

test('employee-created clients wait for approval and stay inactive', () => {
  assert.deepEqual(initialClientApproval(false), {
    approvalStatus: 'PENDING_APPROVAL',
    operationalStatus: 'INACTIVE',
    auditAction: 'CLIENT_SUBMITTED_FOR_APPROVAL'
  });
});

test('non-owner approvers cannot approve a client they created', () => {
  assert.equal(canReviewClient({
    isOwner: false,
    hasApprovalPermission: true,
    actorUserId: 'employee-a',
    createdByUserId: 'employee-a'
  }), false);
  assert.equal(canReviewClient({
    isOwner: false,
    hasApprovalPermission: true,
    actorUserId: 'supervisor',
    createdByUserId: 'employee-a'
  }), true);
  assert.equal(canReviewClient({
    isOwner: true,
    hasApprovalPermission: true,
    actorUserId: 'owner',
    createdByUserId: 'owner'
  }), true);
});

test('approved clients cannot be reviewed again and only approved active clients get loans', () => {
  assert.equal(nextClientApprovalStatus('PENDING_APPROVAL', 'APPROVE'), 'APPROVED');
  assert.equal(nextClientApprovalStatus('PENDING_APPROVAL', 'RETURN'), 'RETURNED_FOR_CORRECTION');
  assert.equal(nextClientApprovalStatus('APPROVED', 'REJECT'), null);
  assert.equal(nextClientApprovalStatus('REJECTED', 'APPROVE'), null);
  assert.equal(isClientEligibleForLoan('ACTIVE', 'APPROVED'), true);
  assert.equal(isClientEligibleForLoan('ACTIVE', 'PENDING_APPROVAL'), false);
  assert.equal(isClientEligibleForLoan('INACTIVE', 'APPROVED'), false);
});

test('collector scope enforces assignment and tenant isolation', () => {
  assert.equal(hasAssignedPortfolioScope('COLLECTOR', []), true);
  assert.equal(hasAssignedPortfolioScope('CUSTOM', ['portfolio.assigned']), true);
  assert.equal(canAccessAssignedRecord({
    authenticatedTenantId: 'tenant-a',
    recordTenantId: 'tenant-a',
    actorUserId: 'collector-a',
    assignedUserId: 'collector-a',
    assignedOnly: true
  }), true);
  assert.equal(canAccessAssignedRecord({
    authenticatedTenantId: 'tenant-a',
    recordTenantId: 'tenant-b',
    actorUserId: 'collector-a',
    assignedUserId: 'collector-a',
    assignedOnly: false
  }), false);
  assert.equal(canAccessAssignedRecord({
    authenticatedTenantId: 'tenant-a',
    recordTenantId: 'tenant-a',
    actorUserId: 'collector-a',
    assignedUserId: 'collector-b',
    assignedOnly: true
  }), false);
});

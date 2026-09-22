import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  buildTenantPolicy,
  canAutomaticallyApproveLoan,
  clientApprovalDecision,
  loanApprovalRequirement
} from '../src/core/policies/tenant-policy.service.js';

const root = new URL('../', import.meta.url);
const database = new URL('../../algocredito-database/', import.meta.url);

function source(path: string, base = root): string {
  return readFileSync(new URL(path, base), 'utf8');
}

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

test('client approval keeps the owner shortcut but honors tenant configuration', () => {
  assert.equal(clientApprovalDecision(policy(), true).approved, true);
  assert.equal(clientApprovalDecision(policy(), false).approved, false);
  assert.equal(clientApprovalDecision(
    policy({ requireClientApproval: false }),
    false
  ).approved, true);
  assert.equal(clientApprovalDecision(
    policy({ ownerAutoApproveClients: false }),
    true
  ).approved, false);
});

test('loan approval combines tenant and product rules without cross-tenant state', () => {
  const tenantA = policy({
    doubleApprovalAbove: 1000,
    requireOwnerApprovalAbove: 5000
  });
  const tenantB = policy({
    doubleApprovalAbove: null,
    requireOwnerApprovalAbove: null
  });
  const a = loanApprovalRequirement({
    policy: tenantA,
    productApprovalRules: { minimumApprovals: 1 },
    principal: 6000
  });
  const b = loanApprovalRequirement({
    policy: tenantB,
    productApprovalRules: { minimumApprovals: 1 },
    principal: 6000
  });
  assert.deepEqual(a, {
    required: true,
    minimumApprovals: 2,
    ownerApprovalRequired: true
  });
  assert.deepEqual(b, {
    required: true,
    minimumApprovals: 1,
    ownerApprovalRequired: false
  });
  assert.equal(canAutomaticallyApproveLoan({
    policy: tenantA,
    isOwner: true,
    requirement: a
  }), false);
});

test('product approval can only make a tenant policy stricter', () => {
  const requirement = loanApprovalRequirement({
    policy: policy({ minimumLoanApprovals: 2 }),
    productApprovalRules: {
      minimumApprovals: 3,
      requireOwnerAbove: 1000
    },
    principal: 1500
  });
  assert.equal(requirement.minimumApprovals, 3);
  assert.equal(requirement.ownerApprovalRequired, true);
});

test('migration versions policies, snapshots operations and forces tenant RLS', () => {
  const migration = source(
    'algocredito_upgrade_028_central_tenant_policies.sql',
    database
  );
  assert.match(migration, /UNIQUE \(tenant_id, version\)/);
  assert.match(migration, /tenant_policy_versions_one_current/);
  assert.match(migration, /ALTER COLUMN policy_snapshot SET NOT NULL/);
  assert.match(migration, /loan_approval_decisions/);
  assert.match(
    migration,
    /UNIQUE \(tenant_id, loan_id, terms_revision, approver_user_id\)/
  );
  assert.match(migration, /ALTER TABLE %I FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /current_setting\(''app\.tenant_id''/);
});

test('existing loan readiness reads its immutable policy snapshot', () => {
  const readiness = source(
    'src/modules/loans/loan-readiness.service.ts'
  );
  const companies = source(
    'src/modules/companies/companies.service.ts'
  );
  assert.match(
    readiness,
    /loan\.policy_snapshot[\s\S]*requireSignedContractForDisbursement/
  );
  assert.doesNotMatch(
    companies,
    /const pendingLoans = await client\.query/
  );
  assert.match(companies, /recordTenantPolicyVersion/);
});

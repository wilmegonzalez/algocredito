// The catalog describes procedure rules. Administration additionally requires
// an expressly designated authority. Tenant roles and Admin roles cannot
// supply either prerequisite.
export const complianceSelfReviewPolicy = Object.freeze({
  policyVersion: 1,
  status: 'NO_APPROVED_PROCEDURE',
  available: false,
  defaultClassification: 'INDEPENDENT_REVIEW_REQUIRED',
  administration: Object.freeze({
    status: 'BLOCKED',
    blockers: Object.freeze(['NO_FORMAL_PROCEDURE', 'NO_DESIGNATED_AUTHORITY'] as const)
  }),
  procedures: Object.freeze({
    APPROVED: 'INDEPENDENT_REVIEW_REQUIRED',
    RETURNED: 'INDEPENDENT_REVIEW_REQUIRED'
  })
} as const);

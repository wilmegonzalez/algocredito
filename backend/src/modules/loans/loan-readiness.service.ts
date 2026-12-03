import type { PoolClient } from 'pg';
import { audit } from '../../shared/utils.js';
import { approvedPolicy } from '../business-lending/business-lending.service.js';

export interface LoanReadiness {
  ready: boolean;
  missingRequirements: string[];
  identityDocumentComplete: boolean;
  signedContractComplete: boolean;
  signedContractCopyComplete: boolean;
  productGuaranteesComplete: boolean;
  productDocumentsComplete: boolean;
}

export async function evaluateLoanReadiness(
  client: PoolClient,
  tenantId: string,
  loanId: string
): Promise<LoanReadiness | null> {
  const result = await client.query(
    `SELECT loan.id, loan.product_snapshot AS "productSnapshot",
            customer.document_type AS "documentType",
            customer.party_type AS "partyType", loan.client_id AS "clientId",
            COALESCE(
              (
                loan.policy_snapshot
                  ->>'requireIdentityDocumentForDisbursement'
              )::boolean,
              organization.require_identity_document_for_disbursement
            ) AS "requireIdentityDocument",
            COALESCE(
              (
                loan.policy_snapshot
                  ->>'requireSignedContractForDisbursement'
              )::boolean,
              organization.require_signed_contract_for_disbursement
            ) AS "requireSignedContract",
            COALESCE(
              (
                loan.policy_snapshot
                  ->>'requireSignedContractCopyForDisbursement'
              )::boolean,
              organization.require_signed_contract_copy_for_disbursement
            ) AS "requireSignedContractCopy",
            EXISTS (
              SELECT 1
              FROM client_identity_documents document
              WHERE document.tenant_id = loan.tenant_id
                AND document.client_id = loan.client_id
                AND document.document_type = customer.document_type
                AND document.side = 'FRONT'
                AND document.is_active = true
                AND (
                  document.expires_on IS NULL
                  OR document.expires_on >=
                    (
                      CURRENT_TIMESTAMP AT TIME ZONE COALESCE(
                        NULLIF(loan.policy_snapshot->>'timezone', ''),
                        organization.timezone
                      )
                    )::date
                )
            ) AS "hasFront",
            EXISTS (
              SELECT 1
              FROM client_identity_documents document
              WHERE document.tenant_id = loan.tenant_id
                AND document.client_id = loan.client_id
                AND document.document_type = customer.document_type
                AND document.side = 'BACK'
                AND document.is_active = true
                AND (
                  document.expires_on IS NULL
                  OR document.expires_on >=
                    (
                      CURRENT_TIMESTAMP AT TIME ZONE COALESCE(
                        NULLIF(loan.policy_snapshot->>'timezone', ''),
                        organization.timezone
                      )
                    )::date
                )
            ) AS "hasBack",
            EXISTS (
              SELECT 1
              FROM loan_contracts contract
              WHERE contract.tenant_id = loan.tenant_id
                AND contract.loan_id = loan.id
                AND contract.status = 'SIGNED'
                AND contract.is_archived = false
                AND contract.terms_revision = loan.terms_revision
            ) AS "hasSignedContract",
            EXISTS (
              SELECT 1
              FROM loan_contracts contract
              WHERE contract.tenant_id = loan.tenant_id
                AND contract.loan_id = loan.id
                AND contract.status = 'SIGNED'
                AND contract.is_archived = false
                AND contract.terms_revision = loan.terms_revision
                AND contract.signed_file_id IS NOT NULL
            ) AS "hasSignedContractCopy"
     FROM loans loan
     JOIN clients customer
       ON customer.tenant_id = loan.tenant_id
      AND customer.id = loan.client_id
     JOIN organizations organization ON organization.id = loan.tenant_id
     WHERE loan.tenant_id = $1 AND loan.id = $2`,
    [tenantId, loanId]
  );
  if (!result.rowCount) return null;
  const row = result.rows[0];
  const isCompany = row.partyType === 'COMPANY';
  let companyDocumentsMissing: string[] = [];
  if (isCompany) {
    // K4-B (FC-4): una empresa no tiene cédula. Sus documentos son los del expediente societario
    // por categoría, según la política K4 vigente; sin política, no hay requisitos cumplidos.
    const policy = await approvedPolicy(client, tenantId);
    const present = (await client.query<{ category: string }>(
      'SELECT DISTINCT category FROM client_company_documents WHERE tenant_id = $1 AND client_id = $2',
      [tenantId, row.clientId])).rows.map((r) => r.category);
    companyDocumentsMissing = policy ? policy.policy.requiredDocumentCategories.filter((c) => !present.includes(c)) : ['K4_POLICY'];
  }
  const identityDocumentComplete = isCompany
    ? companyDocumentsMissing.length === 0
    : !row.requireIdentityDocument
      || (
        row.hasFront
        && (row.documentType !== 'CEDULA' || row.hasBack)
      );
  // Una empresa siempre necesita su contrato firmado según el modo de firma de sus representantes.
  const signedContractComplete = (!isCompany && !row.requireSignedContract) || row.hasSignedContract;
  const signedContractCopyComplete = !row.requireSignedContractCopy
    || row.hasSignedContractCopy;
  const requiredGuarantees = (
    row.productSnapshot?.requiredGuarantees ?? []
  ) as Array<{ code: string; minimum?: number; required?: boolean }>;
  const guaranteeCounts = await client.query(
    `SELECT
       (
         SELECT COUNT(*)::int
         FROM loan_guarantors link
         WHERE link.tenant_id=$1 AND link.loan_id=$2
           AND link.is_active=true AND link.validation_status='VALIDATED'
       ) AS guarantors,
       (
         SELECT COUNT(*)::int
         FROM loan_collateral link
         JOIN collateral_assets asset
           ON asset.tenant_id=link.tenant_id
          AND asset.id=link.collateral_id
         WHERE link.tenant_id=$1 AND link.loan_id=$2
           AND link.is_active=true AND asset.validation_status='VALIDATED'
       ) AS collateral`,
    [tenantId, loanId]
  );
  const counts = guaranteeCounts.rows[0] ?? { guarantors: 0, collateral: 0 };
  const productGuaranteesComplete = requiredGuarantees
    .filter((item) => item.required !== false)
    .every((item) => {
      const minimum = Number(item.minimum ?? 1);
      if (item.code === 'PERSONAL_GUARANTOR') {
        return Number(counts.guarantors) >= minimum;
      }
      return Number(counts.collateral) >= minimum;
    });
  const requiredDocuments = (
    row.productSnapshot?.requiredDocuments ?? []
  ) as Array<{ code: string; minimum?: number; required?: boolean }>;
  const documentCounts = requiredDocuments.length
    ? await client.query(
      `SELECT requirement_code AS code, COUNT(*)::int AS count
       FROM loan_supporting_documents
       WHERE tenant_id=$1 AND loan_id=$2
         AND is_archived=false
         AND requirement_code = ANY($3::text[])
       GROUP BY requirement_code`,
      [
        tenantId,
        loanId,
        requiredDocuments.map((item) => item.code)
      ]
    )
    : { rows: [] };
  const countByDocument = new Map(
    documentCounts.rows.map((item) => [item.code, Number(item.count)])
  );
  const productDocumentsComplete = requiredDocuments
    .filter((item) => item.required !== false)
    .every((item) =>
      (countByDocument.get(item.code) ?? 0) >= Number(item.minimum ?? 1)
    );
  const missingRequirements = [
    ...(!identityDocumentComplete ? [isCompany ? 'COMPANY_DOCUMENTS' : 'IDENTITY_DOCUMENT'] : []),
    ...(!signedContractComplete ? ['SIGNED_CONTRACT'] : []),
    ...(!signedContractCopyComplete ? ['SIGNED_CONTRACT_COPY'] : []),
    ...(!productGuaranteesComplete ? ['PRODUCT_GUARANTEES'] : []),
    ...(!productDocumentsComplete ? ['PRODUCT_DOCUMENTS'] : [])
  ];
  return {
    ready: missingRequirements.length === 0,
    missingRequirements,
    identityDocumentComplete,
    signedContractComplete,
    signedContractCopyComplete,
    productGuaranteesComplete,
    productDocumentsComplete
  };
}

export async function refreshLoanReadiness(
  client: PoolClient,
  tenantId: string,
  loanId: string,
  actorId: string
): Promise<LoanReadiness | null> {
  const loan = await client.query(
    `SELECT status::text AS status
     FROM loans
     WHERE tenant_id = $1 AND id = $2
     FOR UPDATE`,
    [tenantId, loanId]
  );
  if (!loan.rowCount) return null;
  if (!['APPROVED_PENDING_DOCUMENTS', 'READY_FOR_DISBURSEMENT'].includes(
    loan.rows[0].status
  )) {
    return evaluateLoanReadiness(client, tenantId, loanId);
  }
  const readiness = await evaluateLoanReadiness(client, tenantId, loanId);
  if (!readiness) return null;
  const nextStatus = readiness.ready
    ? 'READY_FOR_DISBURSEMENT'
    : 'APPROVED_PENDING_DOCUMENTS';
  if (nextStatus !== loan.rows[0].status) {
    await client.query(
      `UPDATE loans
       SET status = $3::loan_status,
           status_reason = $4
       WHERE tenant_id = $1 AND id = $2`,
      [
        tenantId,
        loanId,
        nextStatus,
        readiness.ready
          ? 'Requisitos documentales completos.'
          : 'Faltan requisitos documentales.'
      ]
    );
    await audit(
      client,
      tenantId,
      actorId,
      'LOAN_STATUS_CHANGED',
      'loan',
      loanId,
      {
        previousStatus: loan.rows[0].status,
        newStatus: nextStatus,
        missingRequirements: readiness.missingRequirements,
        automatic: true
      }
    );
  }
  return readiness;
}

export async function refreshLoanReadinessForClient(
  client: PoolClient,
  tenantId: string,
  clientId: string,
  actorId: string
): Promise<void> {
  const loans = await client.query(
    `SELECT id
     FROM loans
     WHERE tenant_id = $1
       AND client_id = $2
       AND status::text IN (
         'APPROVED_PENDING_DOCUMENTS',
         'READY_FOR_DISBURSEMENT'
       )
     ORDER BY created_at
     FOR UPDATE`,
    [tenantId, clientId]
  );
  for (const loan of loans.rows) {
    await refreshLoanReadiness(client, tenantId, loan.id, actorId);
  }
}

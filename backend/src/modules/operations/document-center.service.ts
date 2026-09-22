import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import {
  assertAuthorizedBranch,
  branchContextOf
} from '../branches/branch-access.service.js';
import { documentCenterQuerySchema } from './operations.schemas.js';
import { operationsRepository } from './operations.repository.js';
import { operationalDate as tenantOperationalDate } from '../cash/cash.repository.js';

export type DocumentKind =
  | 'CLIENT_DOCUMENT' | 'LOAN_CONTRACT' | 'LOAN_DOCUMENT'
  | 'GUARANTEE_DOCUMENT' | 'PAYMENT_RECEIPT'
  | 'EMPLOYEE_DOCUMENT' | 'PAYSLIP';

type DocumentItem = {
  id: string;
  kind: DocumentKind;
  title: string;
  documentType: string;
  status: string;
  version: number;
  createdAt: string;
  clientId: string | null;
  clientName: string | null;
  loanId: string | null;
  loanNumber: string | null;
  employeeId: string | null;
  employeeName: string | null;
  originalName: string;
  mimeType: string;
  byteSize: number | null;
  integritySha256: string | null;
  createdByName: string | null;
  contentUrl: string;
  canSign: boolean;
  /** Último día para firmar. NULL cuando el documento no lleva plazo. */
  signatureDueOn: string | null;
  rejectedReason: string | null;
  rejectedAt: string | null;
  rejectedByName: string | null;
  total: number;
  search_text?: string;
};

export type DocumentCenterScope = {
  tenantId: string;
  branchId: string | null;
  allowedBranchIds: string[];
  userId: string;
  assignedOnly: boolean;
  q: string;
  status: string;
  fetchLimit: number;
  canSignContracts: boolean;
  /**
   * Fecha operativa de la empresa. Vencido no se guarda en ninguna tabla: se
   * deriva comparando el plazo de firma contra este día. Ver la migración 091.
   */
  operationalDate: string;
};

const params = (scope: DocumentCenterScope) => [
  scope.tenantId, scope.branchId, scope.allowedBranchIds, scope.userId,
  scope.assignedOnly, scope.q, scope.status, scope.fetchLimit,
  scope.canSignContracts, scope.operationalDate
];

const branchScope = (column: string) => `
  AND ($2::uuid IS NULL OR ${column} = $2::uuid)
  AND (cardinality($3::uuid[]) = 0 OR ${column} = ANY($3::uuid[]))`;

const search = `
  AND ($6::text = '' OR source.search_text ILIKE '%' || $6 || '%')
  AND ($7::text = '' OR source.status = $7)`;

async function query(
  client: PoolClient,
  sql: string,
  scope: DocumentCenterScope
): Promise<DocumentItem[]> {
  const values = params(scope);
  // Cada consulta usa los parámetros que necesita y ninguno más: pasar de
  // sobra hace que PostgreSQL rechace la sentencia. Se cuenta el mayor `$n`
  // que aparece en el SQL en vez de enumerar los casos a mano, que es como
  // se rompía al añadir uno nuevo.
  const highest = Math.max(
    0,
    ...[...sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1]))
  );
  const result = await client.query<DocumentItem>(sql, values.slice(0, highest));
  return result.rows;
}

async function clientDocuments(client: PoolClient, scope: DocumentCenterScope) {
  return query(client, `
    SELECT source.*, COUNT(*) OVER()::int AS total FROM (
      SELECT document.id, 'CLIENT_DOCUMENT'::text AS kind,
             file.original_name AS title, document.document_type AS "documentType",
             CASE WHEN document.is_active THEN 'NOT_APPLICABLE' ELSE 'EXPIRED' END AS status,
             document.version, document.created_at AS "createdAt",
             customer.id AS "clientId",
             btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
             NULL::uuid AS "loanId", NULL::text AS "loanNumber",
             NULL::uuid AS "employeeId", NULL::text AS "employeeName",
             file.original_name AS "originalName", file.mime_type AS "mimeType",
             file.byte_size::float AS "byteSize", file.sha256 AS "integritySha256",
             creator.name AS "createdByName",
             '/api/client-documents/' || document.id || '/content' AS "contentUrl",
             NULL::date AS "signatureDueOn",
             NULL::text AS "rejectedReason",
             NULL::timestamptz AS "rejectedAt",
             NULL::text AS "rejectedByName",
             false AS "canSign",
             concat_ws(' ', file.original_name, document.document_type,
               customer.first_name, customer.last_name, customer.document_number,
               customer.phone) AS search_text
        FROM client_identity_documents AS document
        JOIN stored_files AS file ON file.tenant_id=document.tenant_id AND file.id=document.file_id
        JOIN clients AS customer ON customer.tenant_id=document.tenant_id AND customer.id=document.client_id
        LEFT JOIN users AS creator ON creator.id=document.created_by
       WHERE document.tenant_id=$1
         ${branchScope('customer.servicing_branch_id')}
         AND ($5::boolean=false OR customer.assigned_to=$4::uuid)
    ) AS source WHERE true ${search}
    ORDER BY source."createdAt" DESC LIMIT $8`, scope);
}

async function loanContracts(client: PoolClient, scope: DocumentCenterScope) {
  return query(client, `
    SELECT source.*, COUNT(*) OVER()::int AS total FROM (
      SELECT contract.id, 'LOAN_CONTRACT'::text AS kind,
             'Contrato ' || contract.contract_number AS title,
             'CONTRACT'::text AS "documentType",
             CASE contract.status
               WHEN 'SIGNED' THEN 'SIGNED'
               WHEN 'REJECTED' THEN 'REJECTED'
               WHEN 'GENERATED' THEN
                 CASE WHEN contract.signature_due_on IS NOT NULL
                           AND contract.signature_due_on < $10::date
                      THEN 'EXPIRED' ELSE 'PENDING_SIGNATURE' END
               ELSE 'EXPIRED' END AS status,
             contract.contract_version AS version, contract.generated_at AS "createdAt",
             customer.id AS "clientId",
             btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
             loan.id AS "loanId", loan.loan_number AS "loanNumber",
             NULL::uuid AS "employeeId", NULL::text AS "employeeName",
             contract.contract_number || '.pdf' AS "originalName",
             'application/pdf'::text AS "mimeType", NULL::float AS "byteSize",
             contract.pdf_sha256 AS "integritySha256", creator.name AS "createdByName",
             CASE WHEN contract.signed_file_id IS NOT NULL
               THEN '/api/loan-contracts/' || contract.id || '/signed-copy'
               ELSE '/api/loan-contracts/' || contract.id || '/pdf' END AS "contentUrl",
             contract.signature_due_on AS "signatureDueOn",
             contract.rejected_reason AS "rejectedReason",
             contract.rejected_at AS "rejectedAt",
             rejecter.name AS "rejectedByName",
             ($9::boolean AND contract.status='GENERATED'
               AND (contract.signature_due_on IS NULL
                    OR contract.signature_due_on >= $10::date)) AS "canSign",
             concat_ws(' ', contract.contract_number, loan.loan_number,
               customer.first_name, customer.last_name, customer.document_number) AS search_text
        FROM loan_contracts AS contract
        JOIN loans AS loan ON loan.tenant_id=contract.tenant_id AND loan.id=contract.loan_id
        JOIN clients AS customer ON customer.tenant_id=loan.tenant_id AND customer.id=loan.client_id
        LEFT JOIN users AS creator ON creator.id=contract.generated_by
        LEFT JOIN users AS rejecter ON rejecter.id=contract.rejected_by
       WHERE contract.tenant_id=$1
         ${branchScope('loan.servicing_branch_id')}
         AND ($5::boolean=false OR loan.assigned_to=$4::uuid)
    ) AS source WHERE true ${search}
    ORDER BY source."createdAt" DESC LIMIT $8`, scope);
}

async function loanDocuments(client: PoolClient, scope: DocumentCenterScope) {
  return query(client, `
    SELECT source.*, COUNT(*) OVER()::int AS total FROM (
      SELECT document.id, 'LOAN_DOCUMENT'::text AS kind, document.title,
             document.document_type AS "documentType",
             CASE WHEN document.is_archived THEN 'EXPIRED'
               WHEN document.signature_status='SIGNED' THEN 'SIGNED'
               WHEN document.signature_status='REJECTED' THEN 'REJECTED'
               WHEN document.signature_status='PENDING' THEN
                 CASE WHEN document.signature_due_on IS NOT NULL
                           AND document.signature_due_on < $10::date
                      THEN 'EXPIRED' ELSE 'PENDING_SIGNATURE' END
               ELSE 'NOT_APPLICABLE' END AS status,
             document.version, document.created_at AS "createdAt",
             customer.id AS "clientId",
             btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
             loan.id AS "loanId", loan.loan_number AS "loanNumber",
             NULL::uuid AS "employeeId", NULL::text AS "employeeName",
             file.original_name AS "originalName", file.mime_type AS "mimeType",
             file.byte_size::float AS "byteSize", document.integrity_sha256 AS "integritySha256",
             creator.name AS "createdByName",
             '/api/loan-documents/' || document.id || '/content' AS "contentUrl",
             document.signature_due_on AS "signatureDueOn",
             document.signature_rejected_reason AS "rejectedReason",
             document.signature_rejected_at AS "rejectedAt",
             rejecter.name AS "rejectedByName",
             false AS "canSign",
             concat_ws(' ', document.title, document.document_type, file.original_name,
               loan.loan_number, customer.first_name, customer.last_name,
               customer.document_number) AS search_text
        FROM loan_supporting_documents AS document
        JOIN stored_files AS file ON file.tenant_id=document.tenant_id AND file.id=document.file_id
        JOIN loans AS loan ON loan.tenant_id=document.tenant_id AND loan.id=document.loan_id
        JOIN clients AS customer ON customer.tenant_id=loan.tenant_id AND customer.id=loan.client_id
        LEFT JOIN users AS creator ON creator.id=document.uploaded_by
        LEFT JOIN users AS rejecter ON rejecter.id=document.signature_rejected_by
       WHERE document.tenant_id=$1
         -- Esta fuente no decide firma, pero usa $10, y PostgreSQL exige poder
         -- inferir el tipo de todos los parámetros hasta el último: saltarse
         -- $9 hace fallar la sentencia entera. Mismo recurso que en payslips.
         AND $9::boolean IN (true, false)
         ${branchScope('loan.servicing_branch_id')}
         AND ($5::boolean=false OR loan.assigned_to=$4::uuid)
    ) AS source WHERE true ${search}
    ORDER BY source."createdAt" DESC LIMIT $8`, scope);
}

async function guaranteeDocuments(client: PoolClient, scope: DocumentCenterScope) {
  return query(client, `
    SELECT source.*, COUNT(*) OVER()::int AS total FROM (
      SELECT document.id, 'GUARANTEE_DOCUMENT'::text AS kind, document.title,
             document.document_type AS "documentType",
             CASE WHEN document.is_active THEN 'NOT_APPLICABLE' ELSE 'EXPIRED' END AS status,
             document.version, document.created_at AS "createdAt",
             customer.id AS "clientId",
             btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
             loan.id AS "loanId", loan.loan_number AS "loanNumber",
             NULL::uuid AS "employeeId", NULL::text AS "employeeName",
             file.original_name AS "originalName", file.mime_type AS "mimeType",
             file.byte_size::float AS "byteSize", file.sha256 AS "integritySha256",
             creator.name AS "createdByName",
             '/api/guarantee-documents/' || document.id || '/content' AS "contentUrl",
             NULL::date AS "signatureDueOn",
             NULL::text AS "rejectedReason",
             NULL::timestamptz AS "rejectedAt",
             NULL::text AS "rejectedByName",
             false AS "canSign",
             concat_ws(' ', document.title, document.document_type, file.original_name,
               loan.loan_number, customer.first_name, customer.last_name,
               customer.document_number) AS search_text
        FROM guarantee_documents AS document
        JOIN stored_files AS file ON file.tenant_id=document.tenant_id AND file.id=document.file_id
        LEFT JOIN users AS creator ON creator.id=document.created_by
        JOIN LATERAL (
          SELECT linked.loan_id FROM (
            SELECT loan_id, linked_at FROM loan_guarantors
             WHERE tenant_id=document.tenant_id AND guarantor_id=document.guarantor_id AND is_active=true
            UNION ALL
            SELECT loan_id, linked_at FROM loan_collateral
             WHERE tenant_id=document.tenant_id AND collateral_id=document.collateral_id AND is_active=true
          ) AS linked ORDER BY linked.linked_at DESC LIMIT 1
        ) AS link ON true
        JOIN loans AS loan ON loan.tenant_id=document.tenant_id AND loan.id=link.loan_id
        JOIN clients AS customer ON customer.tenant_id=loan.tenant_id AND customer.id=loan.client_id
       WHERE document.tenant_id=$1
         ${branchScope('loan.servicing_branch_id')}
         AND ($5::boolean=false OR loan.assigned_to=$4::uuid)
    ) AS source WHERE true ${search}
    ORDER BY source."createdAt" DESC LIMIT $8`, scope);
}

async function paymentReceipts(client: PoolClient, scope: DocumentCenterScope) {
  return query(client, `
    SELECT source.*, COUNT(*) OVER()::int AS total FROM (
      SELECT receipt.id, 'PAYMENT_RECEIPT'::text AS kind,
             'Recibo ' || receipt.receipt_number AS title,
             'RECEIPT'::text AS "documentType", 'NOT_APPLICABLE'::text AS status,
             1 AS version, receipt.generated_at AS "createdAt",
             customer.id AS "clientId",
             btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
             loan.id AS "loanId", loan.loan_number AS "loanNumber",
             NULL::uuid AS "employeeId", NULL::text AS "employeeName",
             receipt.receipt_number || '.pdf' AS "originalName",
             'application/pdf'::text AS "mimeType", NULL::float AS "byteSize",
             NULL::text AS "integritySha256", receiver.name AS "createdByName",
             '/api/payments/' || payment.id || '/receipt.pdf' AS "contentUrl",
             NULL::date AS "signatureDueOn",
             NULL::text AS "rejectedReason",
             NULL::timestamptz AS "rejectedAt",
             NULL::text AS "rejectedByName",
             false AS "canSign",
             concat_ws(' ', receipt.receipt_number, payment.reference, loan.loan_number,
               customer.first_name, customer.last_name, customer.document_number,
               customer.phone) AS search_text
        FROM payment_receipts AS receipt
        JOIN payments AS payment ON payment.tenant_id=receipt.tenant_id AND payment.id=receipt.payment_id
        JOIN loans AS loan ON loan.tenant_id=payment.tenant_id AND loan.id=payment.loan_id
        JOIN clients AS customer ON customer.tenant_id=loan.tenant_id AND customer.id=loan.client_id
        LEFT JOIN users AS receiver ON receiver.id=payment.received_by
       WHERE receipt.tenant_id=$1
         ${branchScope('loan.servicing_branch_id')}
         AND ($5::boolean=false OR loan.assigned_to=$4::uuid)
    ) AS source WHERE true ${search}
    ORDER BY source."createdAt" DESC LIMIT $8`, scope);
}

async function employeeDocuments(client: PoolClient, scope: DocumentCenterScope) {
  return query(client, `
    SELECT source.*, COUNT(*) OVER()::int AS total FROM (
      SELECT document.id, 'EMPLOYEE_DOCUMENT'::text AS kind, document.title,
             document.document_type AS "documentType",
             CASE WHEN document.is_archived THEN 'EXPIRED' ELSE 'NOT_APPLICABLE' END AS status,
             document.version, document.created_at AS "createdAt",
             NULL::uuid AS "clientId", NULL::text AS "clientName",
             NULL::uuid AS "loanId", NULL::text AS "loanNumber",
             employee.id AS "employeeId",
             btrim(employee.first_name || ' ' || employee.last_name) AS "employeeName",
             file.original_name AS "originalName", file.mime_type AS "mimeType",
             file.byte_size::float AS "byteSize", document.integrity_sha256 AS "integritySha256",
             creator.name AS "createdByName",
             '/api/employees/' || employee.id || '/documents/' || document.id || '/content' AS "contentUrl",
             NULL::date AS "signatureDueOn",
             NULL::text AS "rejectedReason",
             NULL::timestamptz AS "rejectedAt",
             NULL::text AS "rejectedByName",
             false AS "canSign",
             concat_ws(' ', document.title, document.document_type, file.original_name,
               employee.employee_code, employee.first_name, employee.last_name,
               employee.document_number) AS search_text
        FROM employee_documents AS document
        JOIN stored_files AS file ON file.id=document.file_id
        JOIN employees AS employee ON employee.tenant_id=document.tenant_id AND employee.id=document.employee_id
        LEFT JOIN users AS creator ON creator.id=document.uploaded_by
       WHERE document.tenant_id=$1
         ${branchScope('employee.branch_id')}
         AND $4::uuid IS NOT NULL
         AND $5::boolean IN (true, false)
    ) AS source WHERE true ${search}
    ORDER BY source."createdAt" DESC LIMIT $8`, scope);
}

async function payslips(client: PoolClient, scope: DocumentCenterScope) {
  return query(client, `
    SELECT source.*, COUNT(*) OVER()::int AS total FROM (
      SELECT item.id, 'PAYSLIP'::text AS kind,
             'Volante ' || period.code AS title, 'PAYSLIP'::text AS "documentType",
             CASE WHEN period.status='CANCELED' THEN 'EXPIRED'
               ELSE 'NOT_APPLICABLE' END AS status,
             1 AS version, item.created_at AS "createdAt",
             NULL::uuid AS "clientId", NULL::text AS "clientName",
             NULL::uuid AS "loanId", NULL::text AS "loanNumber",
             employee.id AS "employeeId",
             btrim(employee.first_name || ' ' || employee.last_name) AS "employeeName",
             'volante-' || period.code || '-' || employee.employee_code || '.pdf' AS "originalName",
             'application/pdf'::text AS "mimeType", NULL::float AS "byteSize",
             NULL::text AS "integritySha256", creator.name AS "createdByName",
             '/api/payroll/periods/' || period.id || '/payslips/' || item.id || '?format=pdf' AS "contentUrl",
             NULL::date AS "signatureDueOn",
             NULL::text AS "rejectedReason",
             NULL::timestamptz AS "rejectedAt",
             NULL::text AS "rejectedByName",
             false AS "canSign",
             concat_ws(' ', period.code, period.name, employee.employee_code,
               employee.first_name, employee.last_name, employee.document_number) AS search_text
        FROM payroll_items AS item
        JOIN payroll_periods AS period ON period.tenant_id=item.tenant_id AND period.id=item.period_id
        JOIN employees AS employee ON employee.tenant_id=item.tenant_id AND employee.id=item.employee_id
        LEFT JOIN users AS creator ON creator.id=period.created_by
       WHERE item.tenant_id=$1
         AND ($2::uuid IS NULL OR COALESCE(period.branch_id, employee.branch_id)=$2::uuid)
         AND (cardinality($3::uuid[])=0 OR COALESCE(period.branch_id, employee.branch_id)=ANY($3::uuid[]))
         AND $4::uuid IS NOT NULL
         AND $5::boolean IN (true, false)
    ) AS source WHERE true ${search}
    ORDER BY source."createdAt" DESC LIMIT $8`, scope);
}

const loaders: Record<DocumentKind, {
  permission: string;
  load: (client: PoolClient, scope: DocumentCenterScope) => Promise<DocumentItem[]>;
}> = {
  CLIENT_DOCUMENT: { permission: 'clients.documents.view', load: clientDocuments },
  LOAN_CONTRACT: { permission: 'loans.contracts.view', load: loanContracts },
  LOAN_DOCUMENT: { permission: 'loans.contracts.view', load: loanDocuments },
  GUARANTEE_DOCUMENT: { permission: 'guarantees.view', load: guaranteeDocuments },
  PAYMENT_RECEIPT: { permission: 'payments.view', load: paymentReceipts },
  EMPLOYEE_DOCUMENT: { permission: 'employees.documents.view', load: employeeDocuments },
  PAYSLIP: { permission: 'payroll.view', load: payslips }
};

function can(req: Request, permission: string) {
  const auth = authOf(req);
  return auth.role === 'OWNER' || hasPermission(auth, permission);
}

export async function listDocuments(req: Request) {
  const auth = authOf(req);
  const input = documentCenterQuerySchema.parse(req.query);
  if (input.branchId) assertAuthorizedBranch(req, input.branchId);
  const branch = branchContextOf(req);
  const kinds = (input.kind ? [input.kind] : Object.keys(loaders)) as DocumentKind[];
  const allowed = kinds.filter((kind) => can(req, loaders[kind].permission));
  const fetchLimit = Math.min(input.page * input.limit, 500);
  return operationsRepository.withTenant(auth.tenantId, async (client) => {
    const scope: DocumentCenterScope = {
      tenantId: auth.tenantId,
      branchId: input.branchId ?? branch.branchId ?? null,
      allowedBranchIds: branch.canViewAll ? [] : branch.allowedBranchIds,
      userId: auth.userId,
      assignedOnly: assignedPortfolioOnly(req),
      q: input.q,
      status: input.status ?? '',
      fetchLimit,
      canSignContracts: can(req, 'loans.contracts.manage'),
      operationalDate: await tenantOperationalDate(client, auth.tenantId)
    };
    return queryDocumentSources(client, allowed, scope, input.page, input.limit);
  });
}

/** Separado para ejecutar todas las fuentes contra PostgreSQL real bajo RLS. */
export async function queryDocumentSources(
  client: PoolClient,
  kinds: DocumentKind[],
  scope: DocumentCenterScope,
  page: number,
  limit: number
) {
  const groups: DocumentItem[][] = [];
  for (const kind of kinds) groups.push(await loaders[kind].load(client, scope));
  const total = groups.reduce(
    (sum, items) => sum + Number(items[0]?.total ?? 0), 0
  );
  const all = groups.flat().sort((a, b) =>
    new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
  const start = (page - 1) * limit;
  return {
    items: all.slice(start, start + limit).map(({
      total: _total, search_text: _searchText, ...item
    }) => item),
    pagination: {
      page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit))
    },
    availableKinds: kinds
  };
}

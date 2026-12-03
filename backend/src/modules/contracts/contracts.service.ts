import { createHash } from 'node:crypto';
import type { RequestHandler } from 'express';
import { config } from '../../core/config/environment.js';
import { generateSchedule } from '../loans/amortization.service.js';
import {
  assignedPortfolioOnly,
  authOf,
  uuid
} from '../../shared/http/request-helpers.js';
import {
  readStoredFile,
  removeStoredFile,
  storeSecureFile,
  validateSecureUpload
} from '../../shared/secure-file-storage.js';
import { audit } from '../../shared/utils.js';
import { allocateCommercialNumber } from '../numbering/numbering.engine.js';
import {
  refreshLoanReadiness
} from '../loans/loan-readiness.service.js';
import {
  contractFrequencyLabel,
  createLoanContractPdf,
  type ContractSnapshot
} from './contract-pdf.service.js';
import { contractsRepository as repository } from './contracts.repository.js';
import {
  contractArchiveSchema,
  contractRejectionSchema,
  contractSignatureSchema,
  contractTemplateSchema,
  signatureDueSchema,
  supportingDocumentHeadersSchema
} from './contracts.schemas.js';
import { operationalDate as tenantOperationalDate } from '../cash/cash.repository.js';
import { clientNameSql } from '../../shared/client-display-name.js';

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(String(value));
  if (Number.isNaN(parsed.getTime())) {
    throw new Error('La base de datos devolvió una fecha de contrato inválida.');
  }
  return parsed.toISOString();
}

function displayJson(value: unknown): string {
  if (!Array.isArray(value) || value.length === 0) return 'Ninguna';
  return value.map((item) =>
    typeof item === 'string' ? item : JSON.stringify(item)
  ).join('; ');
}

function renderTemplate(
  template: string,
  values: Record<string, string>
): string {
  return template.replace(/\{\{([A-Za-z0-9]+)\}\}/g, (_match, key: string) =>
    values[key] ?? ''
  );
}

function contractDisposition(number: string, download: boolean): string {
  const safe = number.replace(/[^A-Za-z0-9._-]/g, '_');
  return `${download ? 'attachment' : 'inline'}; filename="${safe}.pdf"`;
}

function attachmentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replaceAll('"', '');
  const encoded = encodeURIComponent(name);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function decodeHeaderText(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

async function findContractForActor(
  tenantId: string,
  contractId: string,
  assignedOnly: boolean,
  userId: string
) {
  return repository.withTenant(tenantId, async (client) => {
    const result = await client.query(
      `SELECT contract.id,
              contract.loan_id AS "loanId",
              contract.contract_number AS "contractNumber",
              contract.contract_version AS "contractVersion",
              contract.template_version AS "templateVersion",
              contract.terms_revision AS "termsRevision",
              contract.terms_snapshot AS "termsSnapshot",
              contract.pdf_sha256 AS "pdfSha256",
              contract.status,
              contract.generated_at AS "generatedAt",
              contract.signed_by_name AS "signedByName",
              contract.signed_method AS "signedMethod",
              contract.signed_at AS "signedAt",
              contract.signed_file_id AS "signedFileId",
              generator.name AS "generatedBy",
              signer.name AS "signedRecordedBy"
       FROM loan_contracts contract
       JOIN loans loan
         ON loan.tenant_id = contract.tenant_id
        AND loan.id = contract.loan_id
       JOIN users generator ON generator.id = contract.generated_by
       LEFT JOIN users signer ON signer.id = contract.signed_recorded_by
       WHERE contract.tenant_id = $1
         AND contract.id = $2
         AND ($3::boolean = false OR loan.assigned_to = $4)`,
      [tenantId, contractId, assignedOnly, userId]
    );
    return result.rows[0] ?? null;
  });
}

export const getLoanContracts: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.loanId);
    const assignedOnly = assignedPortfolioOnly(req);
    const contracts = await repository.withTenant(auth.tenantId, async (client) => {
      const loan = await client.query(
        `SELECT id
         FROM loans
         WHERE tenant_id = $1
           AND id = $2
           AND ($3::boolean = false OR assigned_to = $4)`,
        [auth.tenantId, loanId, assignedOnly, auth.userId]
      );
      if (!loan.rowCount) return null;
      const result = await client.query(
        `SELECT contract.id,
                contract.contract_number AS "contractNumber",
                contract.contract_version AS "contractVersion",
                contract.template_version AS "templateVersion",
                contract.terms_revision AS "termsRevision",
                contract.pdf_sha256 AS "pdfSha256",
                contract.status,
                contract.generated_at AS "generatedAt",
                contract.signed_by_name AS "signedByName",
                contract.signed_method AS "signedMethod",
                contract.signed_at AS "signedAt",
                (contract.signed_file_id IS NOT NULL) AS "hasSignedCopy",
                CASE WHEN signed_file.id IS NULL THEN NULL
                  ELSE jsonb_build_object(
                    'originalName', signed_file.original_name,
                    'mimeType', signed_file.mime_type,
                    'byteSize', signed_file.byte_size,
                    'sha256', signed_file.sha256
                  )
                END AS "signedCopy",
                contract.is_archived AS "isArchived",
                contract.archived_at AS "archivedAt",
                archiver.name AS "archivedBy",
                contract.archive_reason AS "archiveReason",
                generator.name AS "generatedBy",
                signer.name AS "signedRecordedBy"
         FROM loan_contracts contract
         JOIN users generator ON generator.id = contract.generated_by
         LEFT JOIN users signer ON signer.id = contract.signed_recorded_by
         LEFT JOIN stored_files signed_file
           ON signed_file.tenant_id = contract.tenant_id
          AND signed_file.id = contract.signed_file_id
         LEFT JOIN users archiver ON archiver.id = contract.archived_by
         WHERE contract.tenant_id = $1
           AND contract.loan_id = $2
         ORDER BY contract.contract_version DESC`,
        [auth.tenantId, loanId]
      );
      return result.rows;
    });
    if (!contracts) {
      res.status(404).json({ message: 'Préstamo no encontrado.' });
      return;
    }
    res.json(contracts);
  } catch (error) {
    next(error);
  }
};

export const postLoanContract: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.loanId);
    const assignedOnly = assignedPortfolioOnly(req);
    const contract = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT loan.id, loan.loan_number AS "loanNumber",
                loan.currency, loan.principal::text,
                loan.annual_interest_rate::text AS "annualInterestRate",
                loan.installment_count AS "installmentCount",
                loan.frequency,
                loan.planned_first_payment_date::text AS "plannedFirstPaymentDate",
                loan.total_interest::text AS "totalInterest",
                loan.total_payable::text AS "totalPayable",
                loan.purpose, loan.guarantees, loan.charges,
                loan.status::text AS status,
                loan.terms_revision AS "termsRevision",
                ${clientNameSql('customer')} AS "clientName",
                customer.document_type AS "clientDocumentType",
                customer.document_number AS "clientDocumentNumber",
                customer.issuing_country AS "clientIssuingCountry",
                coalesce(financial_loan_issuer_177(loan.tenant_id,loan.id)->>'name',organization.name) AS "companyName",
                coalesce(financial_loan_issuer_177(loan.tenant_id,loan.id)->>'legalName',organization.legal_name) AS "companyLegalName",
                financial_loan_issuer_177(loan.tenant_id,loan.id)->>'taxId' AS "companyTaxId",
                organization.address AS "companyAddress",
                organization.timezone,
                CURRENT_TIMESTAMP AS "generatedAt",
                (CURRENT_TIMESTAMP AT TIME ZONE organization.timezone)::date::text
                  AS "operationalDate"
         FROM loans loan
         JOIN clients customer
           ON customer.tenant_id = loan.tenant_id
          AND customer.id = loan.client_id
         JOIN organizations organization ON organization.id = loan.tenant_id
         WHERE loan.tenant_id = $1
           AND loan.id = $2
           AND ($3::boolean = false OR loan.assigned_to = $4)
         FOR UPDATE OF loan`,
        [auth.tenantId, loanId, assignedOnly, auth.userId]
      );
      if (!result.rowCount) return { error: 'NOT_FOUND' } as const;
      const loan = result.rows[0];
      if (![
        'APPROVED_PENDING_DOCUMENTS',
        'READY_FOR_DISBURSEMENT'
      ].includes(loan.status)) {
        return { error: 'STATUS', status: loan.status } as const;
      }
      const templateResult = await client.query(
        `SELECT id, name, version, template_body
         FROM loan_contract_templates
         WHERE tenant_id = $1 AND is_active = true
         ORDER BY created_at DESC, version DESC
         LIMIT 1`,
        [auth.tenantId]
      );
      if (!templateResult.rowCount) return { error: 'TEMPLATE' } as const;
      const template = templateResult.rows[0];
      const versionResult = await client.query(
        `SELECT COALESCE(MAX(contract_version), 0)::int + 1 AS version
         FROM loan_contracts
         WHERE tenant_id = $1 AND loan_id = $2`,
        [auth.tenantId, loanId]
      );
      const contractVersion = Number(versionResult.rows[0].version);
      const contractNumber = await allocateCommercialNumber(client, auth.tenantId, 'CONTRACTS', loan.operationalDate);
      const schedule = generateSchedule({
        principal: Number(loan.principal),
        annualRate: Number(loan.annualInterestRate),
        installments: loan.installmentCount,
        frequency: loan.frequency,
        firstPaymentDate: loan.plannedFirstPaymentDate
      });
      const values = {
        contractNumber,
        companyName: loan.companyLegalName || loan.companyName,
        clientName: loan.clientName,
        clientDocument: loan.clientDocumentNumber || 'No indicado',
        loanNumber: loan.loanNumber,
        currency: loan.currency,
        principal: Number(loan.principal).toFixed(2),
        annualInterestRate: String(loan.annualInterestRate),
        installmentCount: String(loan.installmentCount),
        frequency: contractFrequencyLabel(loan.frequency),
        plannedFirstPaymentDate: loan.plannedFirstPaymentDate,
        totalPayable: Number(loan.totalPayable).toFixed(2),
        purpose: loan.purpose || 'No indicado',
        guarantees: displayJson(loan.guarantees),
        charges: displayJson(loan.charges)
      };
      const snapshot: ContractSnapshot = {
        applicationName: config.APP_DISPLAY_NAME,
        contractNumber,
        contractVersion,
        pdfLayoutVersion: 3,
        generatedAt: iso(loan.generatedAt),
        operationalDate: loan.operationalDate,
        renderedText: renderTemplate(template.template_body, values),
        company: {
          name: loan.companyName,
          legalName: loan.companyLegalName,
          taxId: loan.companyTaxId,
          address: loan.companyAddress,
          timezone: loan.timezone
        },
        client: {
          name: loan.clientName,
          documentType: loan.clientDocumentType,
          documentNumber: loan.clientDocumentNumber,
          issuingCountry: loan.clientIssuingCountry
        },
        loan: {
          id: loan.id,
          number: loan.loanNumber,
          currency: loan.currency,
          principal: loan.principal,
          annualInterestRate: loan.annualInterestRate,
          installmentCount: loan.installmentCount,
          frequency: loan.frequency,
          plannedFirstPaymentDate: loan.plannedFirstPaymentDate,
          totalInterest: loan.totalInterest,
          totalPayable: loan.totalPayable,
          purpose: loan.purpose,
          guarantees: loan.guarantees,
          charges: loan.charges,
          termsRevision: loan.termsRevision
        },
        schedule
      };
      const pdf = createLoanContractPdf(snapshot);
      const pdfSha256 = createHash('sha256').update(pdf).digest('hex');
      await client.query(
        `UPDATE loan_contracts
         SET status = 'SUPERSEDED',
             superseded_at = CURRENT_TIMESTAMP
         WHERE tenant_id = $1
           AND loan_id = $2
           AND status IN ('GENERATED', 'SIGNED')`,
        [auth.tenantId, loanId]
      );
      const inserted = await client.query(
        `INSERT INTO loan_contracts (
           tenant_id, loan_id, contract_number, contract_version,
           template_id, template_version, terms_revision,
           terms_snapshot, pdf_sha256, generated_by, generated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)
         RETURNING id, contract_number AS "contractNumber",
                   contract_version AS "contractVersion",
                   template_version AS "templateVersion",
                   terms_revision AS "termsRevision",
                   pdf_sha256 AS "pdfSha256", status,
                   generated_at AS "generatedAt"`,
        [
          auth.tenantId,
          loanId,
          contractNumber,
          contractVersion,
          template.id,
          template.version,
          loan.termsRevision,
          JSON.stringify(snapshot),
          pdfSha256,
          auth.userId,
          loan.generatedAt
        ]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'LOAN_CONTRACT_GENERATED',
        'loan_contract',
        inserted.rows[0].id,
        {
          loanId,
          contractNumber,
          contractVersion,
          templateId: template.id,
          templateVersion: template.version,
          termsRevision: loan.termsRevision,
          pdfSha256
        }
      );
      await refreshLoanReadiness(client, auth.tenantId, loanId, auth.userId);
      return inserted.rows[0];
    });
    if ('error' in contract) {
      if (contract.error === 'NOT_FOUND') {
        res.status(404).json({ message: 'Préstamo no encontrado.' });
      } else if (contract.error === 'TEMPLATE') {
        res.status(409).json({ message: 'La empresa no tiene una plantilla activa.' });
      } else {
        res.status(409).json({
          message: 'El préstamo debe estar aprobado y pendiente de documentos.'
        });
      }
      return;
    }
    res.status(201).json(contract);
  } catch (error) {
    next(error);
  }
};

export const getLoanContract: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const contractId = uuid.parse(req.params.contractId);
    const contract = await findContractForActor(
      auth.tenantId,
      contractId,
      assignedPortfolioOnly(req),
      auth.userId
    );
    if (!contract) {
      res.status(404).json({ message: 'Contrato no encontrado.' });
      return;
    }
    res.json(contract);
  } catch (error) {
    next(error);
  }
};

export const getLoanContractPdf: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const contractId = uuid.parse(req.params.contractId);
    const assignedOnly = assignedPortfolioOnly(req);
    const contract = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT contract.id, contract.loan_id AS "loanId",
                contract.contract_number AS "contractNumber",
                contract.terms_snapshot AS "termsSnapshot",
                contract.pdf_sha256 AS "pdfSha256"
         FROM loan_contracts contract
         JOIN loans loan
           ON loan.tenant_id = contract.tenant_id
          AND loan.id = contract.loan_id
         WHERE contract.tenant_id = $1
           AND contract.id = $2
           AND ($3::boolean = false OR loan.assigned_to = $4)`,
        [auth.tenantId, contractId, assignedOnly, auth.userId]
      );
      if (!result.rowCount) return null;
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        req.query.download === '1'
          ? 'LOAN_CONTRACT_DOWNLOADED'
          : 'LOAN_CONTRACT_VIEWED',
        'loan_contract',
        contractId,
        { loanId: result.rows[0].loanId }
      );
      return result.rows[0];
    });
    if (!contract) {
      res.status(404).json({ message: 'Contrato no encontrado.' });
      return;
    }
    const pdf = createLoanContractPdf(contract.termsSnapshot as ContractSnapshot);
    const actualHash = createHash('sha256').update(pdf).digest('hex');
    if (actualHash !== contract.pdfSha256) {
      res.status(409).json({
        code: 'CONTRACT_INTEGRITY_FAILURE',
        message: 'El contrato histórico no superó la validación de integridad.'
      });
      return;
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      contractDisposition(contract.contractNumber, req.query.download === '1')
    );
    res.setHeader('Content-Length', pdf.length);
    res.setHeader('X-Contract-SHA256', actualHash);
    res.send(pdf);
  } catch (error) {
    next(error);
  }
};

export const postLoanContractSignature: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const contractId = uuid.parse(req.params.contractId);
    const data = contractSignatureSchema.parse(req.body);
    const assignedOnly = assignedPortfolioOnly(req);
    const signed = await repository.withTenant(auth.tenantId, async (client) => {
      const current = await client.query(
        `SELECT contract.id, contract.loan_id, contract.status,
                contract.signature_due_on,
                contract.terms_revision, loan.terms_revision AS loan_terms_revision,
                customer.party_type AS party_type
         FROM loan_contracts contract
         JOIN loans loan
           ON loan.tenant_id = contract.tenant_id
          AND loan.id = contract.loan_id
         JOIN clients customer ON customer.tenant_id = loan.tenant_id AND customer.id = loan.client_id
         WHERE contract.tenant_id = $1
           AND contract.id = $2
           AND contract.is_archived = false
           AND ($3::boolean = false OR loan.assigned_to = $4)
         FOR UPDATE OF contract, loan`,
        [auth.tenantId, contractId, assignedOnly, auth.userId]
      );
      if (!current.rowCount) return { error: 'NOT_FOUND' } as const;
      const row = current.rows[0];
      // K4-B: el contrato de una empresa lo firman sus representantes, uno a uno, con evidencia.
      if (row.party_type === 'COMPANY') return { error: 'BUSINESS_SIGNATURES_REQUIRED' } as const;
      if (row.status !== 'GENERATED' || row.terms_revision !== row.loan_terms_revision) {
        return { error: 'STALE' } as const;
      }
      // Un contrato pasado de plazo se muestra como vencido en todas partes.
      // Permitir firmarlo dejaría la lista diciendo una cosa y la fila otra.
      if (row.signature_due_on) {
        const today = await tenantOperationalDate(client, auth.tenantId);
        const due = row.signature_due_on instanceof Date
          ? row.signature_due_on.toISOString().slice(0, 10)
          : String(row.signature_due_on).slice(0, 10);
        if (due < today) return { error: 'EXPIRED' } as const;
      }
      const result = await client.query(
        `UPDATE loan_contracts
         SET status = 'SIGNED',
             signed_by_name = $3,
             signed_method = $4,
             signed_at = CURRENT_TIMESTAMP,
             signed_recorded_by = $5
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, loan_id AS "loanId", status,
                   signed_by_name AS "signedByName",
                   signed_method AS "signedMethod",
                   signed_at AS "signedAt"`,
        [
          auth.tenantId,
          contractId,
          data.signedByName,
          data.method,
          auth.userId
        ]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'LOAN_CONTRACT_SIGNED',
        'loan_contract',
        contractId,
        {
          loanId: row.loan_id,
          signedByName: data.signedByName,
          method: data.method,
          reason: data.reason
        }
      );
      await refreshLoanReadiness(
        client,
        auth.tenantId,
        row.loan_id,
        auth.userId
      );
      return result.rows[0];
    });
    if ('error' in signed) {
      const mensaje = signed.error === 'NOT_FOUND'
        ? 'Contrato no encontrado.'
        : signed.error === 'EXPIRED'
          ? 'El plazo para firmar este contrato ya venció.'
          : signed.error === 'BUSINESS_SIGNATURES_REQUIRED'
            ? 'El contrato de una empresa lo firman sus representantes: registra cada firma con su evidencia.'
            : 'El contrato ya fue firmado, reemplazado o sus términos cambiaron.';
      res.status(signed.error === 'NOT_FOUND' ? 404 : 409).json({
        ...(signed.error === 'BUSINESS_SIGNATURES_REQUIRED' ? { code: signed.error } : {}), message: mensaje });
      return;
    }
    res.json(signed);
  } catch (error) {
    next(error);
  }
};

export const putSignedContractCopy: RequestHandler = async (req, res, next) => {
  let storedKey = '';
  try {
    const auth = authOf(req);
    const contractId = uuid.parse(req.params.contractId);
    const assignedOnly = assignedPortfolioOnly(req);
    const file = validateSecureUpload(
      req.body,
      req.get('X-Original-File-Name') ?? '',
      req.get('content-type') ?? ''
    );
    const stored = await storeSecureFile(auth.tenantId, file);
    storedKey = stored.storageKey;
    const attached = await repository.withTenant(auth.tenantId, async (client) => {
      const contract = await client.query(
        `SELECT contract.id, contract.loan_id, contract.status,
                contract.signed_file_id
         FROM loan_contracts contract
         JOIN loans loan
           ON loan.tenant_id = contract.tenant_id
          AND loan.id = contract.loan_id
         WHERE contract.tenant_id = $1
           AND contract.id = $2
           AND contract.is_archived = false
           AND ($3::boolean = false OR loan.assigned_to = $4)
         FOR UPDATE OF contract, loan`,
        [auth.tenantId, contractId, assignedOnly, auth.userId]
      );
      if (!contract.rowCount) return { error: 'NOT_FOUND' } as const;
      const row = contract.rows[0];
      if (row.status !== 'SIGNED') return { error: 'NOT_SIGNED' } as const;
      if (row.signed_file_id) return { error: 'EXISTS' } as const;
      const fileResult = await client.query(
        `INSERT INTO stored_files (
           tenant_id, storage_key, original_name, mime_type, extension,
           byte_size, sha256, malware_scan_status, created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id`,
        [
          auth.tenantId,
          stored.storageKey,
          file.originalName,
          file.mimeType,
          file.extension,
          file.byteSize,
          file.sha256,
          stored.malwareScanStatus,
          auth.userId
        ]
      );
      await client.query(
        `UPDATE loan_contracts
         SET signed_file_id = $3
         WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, contractId, fileResult.rows[0].id]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'LOAN_SIGNED_COPY_UPLOADED',
        'loan_contract',
        contractId,
        {
          loanId: row.loan_id,
          sha256: file.sha256,
          malwareScanStatus: stored.malwareScanStatus
        }
      );
      await refreshLoanReadiness(
        client,
        auth.tenantId,
        row.loan_id,
        auth.userId
      );
      return {
        contractId,
        hasSignedCopy: true,
        originalName: file.originalName,
        mimeType: file.mimeType,
        byteSize: file.byteSize,
        sha256: file.sha256
      };
    });
    if ('error' in attached) {
      await removeStoredFile(storedKey);
      res.status(attached.error === 'NOT_FOUND' ? 404 : 409).json({
        message: attached.error === 'NOT_FOUND'
          ? 'Contrato no encontrado.'
          : attached.error === 'NOT_SIGNED'
            ? 'Registra primero la firma del contrato.'
            : 'Este contrato ya tiene una copia firmada.'
      });
      return;
    }
    res.status(201).json(attached);
  } catch (error) {
    if (storedKey) await removeStoredFile(storedKey).catch(() => undefined);
    next(error);
  }
};

export const getSignedContractCopy: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const contractId = uuid.parse(req.params.contractId);
    const assignedOnly = assignedPortfolioOnly(req);
    const file = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT contract.loan_id AS "loanId",
                file.storage_key AS "storageKey",
                file.original_name AS "originalName",
                file.mime_type AS "mimeType"
         FROM loan_contracts contract
         JOIN loans loan
           ON loan.tenant_id = contract.tenant_id
          AND loan.id = contract.loan_id
         JOIN stored_files file
           ON file.tenant_id = contract.tenant_id
          AND file.id = contract.signed_file_id
         WHERE contract.tenant_id = $1
           AND contract.id = $2
           AND ($3::boolean = false OR loan.assigned_to = $4)`,
        [auth.tenantId, contractId, assignedOnly, auth.userId]
      );
      if (!result.rowCount) return null;
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'LOAN_SIGNED_COPY_DOWNLOADED',
        'loan_contract',
        contractId,
        { loanId: result.rows[0].loanId }
      );
      return result.rows[0];
    });
    if (!file) {
      res.status(404).json({ message: 'Copia firmada no encontrada.' });
      return;
    }
    const content = await readStoredFile(file.storageKey);
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader(
      'Content-Disposition',
      attachmentDisposition(String(file.originalName))
    );
    res.setHeader('Content-Length', content.length);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(content);
  } catch (error) {
    next(error);
  }
};

export const getLoanDocuments: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.loanId);
    const assignedOnly = assignedPortfolioOnly(req);
    const documents = await repository.withTenant(auth.tenantId, async (client) => {
      const loan = await client.query(
        `SELECT 1 FROM loans
         WHERE tenant_id = $1 AND id = $2
           AND ($3::boolean = false OR assigned_to = $4)`,
        [auth.tenantId, loanId, assignedOnly, auth.userId]
      );
      if (!loan.rowCount) return null;
      const contracts = await client.query(
        `SELECT contract.id,
                contract.id AS "contractId",
                contract.contract_number AS "contractNumber",
                contract.contract_number || '.pdf' AS "originalName",
                'GENERATED_CONTRACT'::text AS source,
                'Contrato original generado'::text AS title,
                contract.contract_version AS version,
                contract.generated_at AS "createdAt",
                generator.name AS "createdBy",
                CASE WHEN contract.status = 'SIGNED'
                  THEN 'SIGNED' ELSE 'PENDING' END AS "signatureStatus",
                contract.pdf_sha256 AS "integritySha256",
                'application/pdf'::text AS "mimeType",
                NULL::bigint AS "byteSize",
                contract.is_archived AS "isArchived",
                contract.archived_at AS "archivedAt",
                archiver.name AS "archivedBy",
                contract.archive_reason AS "archiveReason"
         FROM loan_contracts contract
         JOIN users generator ON generator.id = contract.generated_by
         LEFT JOIN users archiver ON archiver.id = contract.archived_by
         WHERE contract.tenant_id = $1 AND contract.loan_id = $2
         ORDER BY contract.contract_version DESC`,
        [auth.tenantId, loanId]
      );
      const signedCopies = await client.query(
        `SELECT contract.id,
                contract.id AS "contractId",
                contract.contract_number AS "contractNumber",
                file.original_name AS "originalName",
                'SIGNED_CONTRACT'::text AS source,
                'Copia del contrato firmado'::text AS title,
                contract.contract_version AS version,
                contract.signed_at AS "createdAt",
                signer.name AS "createdBy",
                'SIGNED'::text AS "signatureStatus",
                file.sha256 AS "integritySha256",
                file.mime_type AS "mimeType",
                file.byte_size AS "byteSize",
                contract.is_archived AS "isArchived",
                contract.archived_at AS "archivedAt",
                archiver.name AS "archivedBy",
                contract.archive_reason AS "archiveReason"
         FROM loan_contracts contract
         JOIN stored_files file
           ON file.tenant_id = contract.tenant_id
          AND file.id = contract.signed_file_id
         LEFT JOIN users signer ON signer.id = contract.signed_recorded_by
         LEFT JOIN users archiver ON archiver.id = contract.archived_by
         WHERE contract.tenant_id = $1 AND contract.loan_id = $2
         ORDER BY contract.contract_version DESC`,
        [auth.tenantId, loanId]
      );
      const supporting = await client.query(
        `SELECT document.id,
                document.contract_id AS "contractId",
                contract.contract_number AS "contractNumber",
                file.original_name AS "originalName",
                document.document_type AS source,
                document.title,
                document.version,
                document.created_at AS "createdAt",
                uploader.name AS "createdBy",
                document.signature_status AS "signatureStatus",
                document.integrity_sha256 AS "integritySha256",
                file.mime_type AS "mimeType",
                file.byte_size AS "byteSize",
                document.is_archived AS "isArchived",
                document.archived_at AS "archivedAt",
                archiver.name AS "archivedBy",
                document.archive_reason AS "archiveReason"
         FROM loan_supporting_documents document
         JOIN stored_files file
           ON file.tenant_id = document.tenant_id
          AND file.id = document.file_id
         JOIN users uploader ON uploader.id = document.uploaded_by
         LEFT JOIN loan_contracts contract
           ON contract.tenant_id = document.tenant_id
          AND contract.id = document.contract_id
         LEFT JOIN users archiver ON archiver.id = document.archived_by
         WHERE document.tenant_id = $1 AND document.loan_id = $2
         ORDER BY document.created_at DESC, document.version DESC`,
        [auth.tenantId, loanId]
      );
      return [...contracts.rows, ...signedCopies.rows, ...supporting.rows]
        .sort((left, right) =>
          new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime()
        );
    });
    if (!documents) {
      res.status(404).json({ message: 'Préstamo no encontrado.' });
      return;
    }
    res.json(documents);
  } catch (error) {
    next(error);
  }
};

export const postLoanSupportingDocument: RequestHandler = async (req, res, next) => {
  let storedKey = '';
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.loanId);
    const assignedOnly = assignedPortfolioOnly(req);
    const encodedTitle = req.get('X-Document-Title') ?? '';
    const metadata = supportingDocumentHeadersSchema.parse({
      documentType: req.get('X-Document-Type'),
      title: decodeHeaderText(encodedTitle),
      requirementCode: req.get('X-Requirement-Code') ?? '',
      signatureStatus: req.get('X-Signature-Status') ?? undefined
    });
    const file = validateSecureUpload(
      req.body,
      req.get('X-Original-File-Name') ?? '',
      req.get('content-type') ?? ''
    );
    const stored = await storeSecureFile(auth.tenantId, file);
    storedKey = stored.storageKey;
    const document = await repository.withTenant(auth.tenantId, async (client) => {
      const loanResult = await client.query(
        `SELECT id, status::text
         FROM loans
         WHERE tenant_id = $1 AND id = $2
           AND ($3::boolean = false OR assigned_to = $4)
         FOR UPDATE`,
        [auth.tenantId, loanId, assignedOnly, auth.userId]
      );
      if (!loanResult.rowCount) return { error: 'NOT_FOUND' } as const;
      const latestContract = await client.query(
        `SELECT id FROM loan_contracts
         WHERE tenant_id = $1 AND loan_id = $2
         ORDER BY contract_version DESC LIMIT 1`,
        [auth.tenantId, loanId]
      );
      const versionResult = await client.query(
        `SELECT COALESCE(MAX(version), 0)::int + 1 AS version
         FROM loan_supporting_documents
         WHERE tenant_id = $1 AND loan_id = $2 AND document_type = $3`,
        [auth.tenantId, loanId, metadata.documentType]
      );
      const fileResult = await client.query(
        `INSERT INTO stored_files (
           tenant_id, storage_key, original_name, mime_type, extension,
           byte_size, sha256, malware_scan_status, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         RETURNING id`,
        [
          auth.tenantId, stored.storageKey, file.originalName, file.mimeType,
          file.extension, file.byteSize, file.sha256,
          stored.malwareScanStatus, auth.userId
        ]
      );
      const inserted = await client.query(
        `INSERT INTO loan_supporting_documents (
           tenant_id, loan_id, contract_id, file_id, document_type,
           title, version, signature_status, integrity_sha256, uploaded_by,
           requirement_code
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULLIF($11,''))
         RETURNING id, loan_id AS "loanId", document_type AS source,
                   title, version, signature_status AS "signatureStatus",
                   integrity_sha256 AS "integritySha256",
                   created_at AS "createdAt"`,
        [
          auth.tenantId, loanId, latestContract.rows[0]?.id ?? null,
          fileResult.rows[0].id, metadata.documentType, metadata.title,
          versionResult.rows[0].version, metadata.signatureStatus,
          file.sha256, auth.userId, metadata.requirementCode ?? ''
        ]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'LOAN_DOCUMENT_UPLOADED',
        'loan',
        loanId,
        {
          documentId: inserted.rows[0].id,
          documentType: metadata.documentType,
          requirementCode: metadata.requirementCode || null,
          version: inserted.rows[0].version,
          sha256: file.sha256
        }
      );
      return inserted.rows[0];
    });
    if ('error' in document) {
      await removeStoredFile(storedKey);
      res.status(404).json({ message: 'Préstamo no encontrado.' });
      return;
    }
    await repository.withTenant(auth.tenantId, async (client) => {
      await refreshLoanReadiness(client, auth.tenantId, loanId, auth.userId);
    });
    res.status(201).json(document);
  } catch (error) {
    if (storedKey) await removeStoredFile(storedKey).catch(() => undefined);
    next(error);
  }
};

export const getLoanSupportingDocumentContent: RequestHandler = async (
  req,
  res,
  next
) => {
  try {
    const auth = authOf(req);
    const documentId = uuid.parse(req.params.documentId);
    const assignedOnly = assignedPortfolioOnly(req);
    const file = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT document.loan_id AS "loanId",
                file.storage_key AS "storageKey",
                file.original_name AS "originalName",
                file.mime_type AS "mimeType"
         FROM loan_supporting_documents document
         JOIN loans loan
           ON loan.tenant_id = document.tenant_id
          AND loan.id = document.loan_id
         JOIN stored_files file
           ON file.tenant_id = document.tenant_id
          AND file.id = document.file_id
         WHERE document.tenant_id = $1 AND document.id = $2
           AND ($3::boolean = false OR loan.assigned_to = $4)`,
        [auth.tenantId, documentId, assignedOnly, auth.userId]
      );
      if (!result.rowCount) return null;
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        req.query.download === '1'
          ? 'LOAN_DOCUMENT_DOWNLOADED'
          : 'LOAN_DOCUMENT_VIEWED',
        'loan_document',
        documentId,
        { loanId: result.rows[0].loanId }
      );
      return result.rows[0];
    });
    if (!file) {
      res.status(404).json({ message: 'Documento no encontrado.' });
      return;
    }
    const content = await readStoredFile(file.storageKey);
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader(
      'Content-Disposition',
      `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${String(file.originalName).replaceAll('"', '')}"`
    );
    res.setHeader('Content-Length', content.length);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(content);
  } catch (error) {
    next(error);
  }
};

export const postLoanContractArchive: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const contractId = uuid.parse(req.params.contractId);
    const { reason } = contractArchiveSchema.parse(req.body);
    const assignedOnly = assignedPortfolioOnly(req);
    const archived = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT contract.id, contract.loan_id, contract.is_archived,
                contract.signed_file_id, loan.status::text AS loan_status
         FROM loan_contracts contract
         JOIN loans loan
           ON loan.tenant_id = contract.tenant_id
          AND loan.id = contract.loan_id
         WHERE contract.tenant_id = $1 AND contract.id = $2
           AND ($3::boolean = false OR loan.assigned_to = $4)
         FOR UPDATE OF contract, loan`,
        [auth.tenantId, contractId, assignedOnly, auth.userId]
      );
      if (!result.rowCount) return { error: 'NOT_FOUND' } as const;
      const current = result.rows[0];
      if (current.is_archived) return { error: 'ARCHIVED' } as const;
      if (
        current.signed_file_id
        && ['DISBURSED', 'ACTIVE', 'PAID', 'DEFAULTED'].includes(
          current.loan_status
        )
      ) {
        const alternatives = await client.query(
          `SELECT count(*)::int AS count
           FROM loan_contracts
           WHERE tenant_id = $1 AND loan_id = $2 AND id <> $3
             AND signed_file_id IS NOT NULL AND is_archived = false`,
          [auth.tenantId, current.loan_id, contractId]
        );
        if (alternatives.rows[0].count === 0) {
          return { error: 'ONLY_SIGNED' } as const;
        }
      }
      await client.query(
        `UPDATE loan_contracts
         SET is_archived = true, archived_at = CURRENT_TIMESTAMP,
             archived_by = $3, archive_reason = $4
         WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, contractId, auth.userId, reason]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'LOAN_CONTRACT_ARCHIVED',
        'loan_contract',
        contractId,
        { loanId: current.loan_id, reason }
      );
      await refreshLoanReadiness(
        client,
        auth.tenantId,
        current.loan_id,
        auth.userId
      );
      return { id: contractId, isArchived: true };
    });
    if ('error' in archived) {
      res.status(archived.error === 'NOT_FOUND' ? 404 : 409).json({
        message: archived.error === 'NOT_FOUND'
          ? 'Contrato no encontrado.'
          : archived.error === 'ONLY_SIGNED'
            ? 'No se puede archivar el único contrato firmado de un préstamo desembolsado.'
            : 'El contrato ya está archivado.'
      });
      return;
    }
    res.json(archived);
  } catch (error) {
    next(error);
  }
};

export const postLoanSupportingDocumentArchive: RequestHandler = async (
  req,
  res,
  next
) => {
  try {
    const auth = authOf(req);
    const documentId = uuid.parse(req.params.documentId);
    const { reason } = contractArchiveSchema.parse(req.body);
    const assignedOnly = assignedPortfolioOnly(req);
    const archived = await repository.withTenant(auth.tenantId, async (client) => {
      const current = await client.query(
        `SELECT document.loan_id AS "loanId"
         FROM loan_supporting_documents document
         JOIN loans loan
           ON loan.tenant_id = document.tenant_id
          AND loan.id = document.loan_id
         WHERE document.tenant_id = $1
           AND document.id = $2
           AND document.is_archived = false
           AND ($3::boolean = false OR loan.assigned_to = $4)
         FOR UPDATE OF document, loan`,
        [auth.tenantId, documentId, assignedOnly, auth.userId]
      );
      if (!current.rowCount) return null;
      await client.query(
        `UPDATE loan_supporting_documents
         SET is_archived = true, archived_at = CURRENT_TIMESTAMP,
             archived_by = $3, archive_reason = $4
         WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, documentId, auth.userId, reason]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'LOAN_DOCUMENT_ARCHIVED',
        'loan_document',
        documentId,
        { loanId: current.rows[0].loanId, reason }
      );
      return { id: documentId, isArchived: true };
    });
    if (!archived) {
      res.status(404).json({ message: 'Documento activo no encontrado.' });
      return;
    }
    res.json(archived);
  } catch (error) {
    next(error);
  }
};

export const getContractTemplate: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const template = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT id, name, version,
                template_body AS "templateBody",
                created_at AS "createdAt"
         FROM loan_contract_templates
         WHERE tenant_id = $1 AND is_active = true
         ORDER BY created_at DESC
         LIMIT 1`,
        [auth.tenantId]
      );
      return result.rows[0] ?? null;
    });
    res.json(template);
  } catch (error) {
    next(error);
  }
};

/**
 * Historial de plantillas publicadas.
 *
 * Las plantillas no se editan: publicar una nueva desactiva la anterior. Ver
 * la lista permite saber con qué texto se firmó cada contrato, que es lo que
 * hace falta cuando alguien discute una cláusula meses después.
 */
export const getContractTemplateHistory: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const history = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT id, name, version,
                template_body AS "templateBody",
                is_active AS "isActive",
                created_at AS "createdAt",
                deactivated_at AS "deactivatedAt"
         FROM loan_contract_templates
         WHERE tenant_id = $1
         ORDER BY created_at DESC
         LIMIT 50`,
        [auth.tenantId]
      );
      return result.rows;
    });
    res.json(history);
  } catch (error) {
    next(error);
  }
};

export const postContractTemplate: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const data = contractTemplateSchema.parse(req.body);
    const template = await repository.withTenant(auth.tenantId, async (client) => {
      const current = await client.query(
        `SELECT id, name, version, template_body
         FROM loan_contract_templates
         WHERE tenant_id = $1 AND is_active = true
         ORDER BY created_at DESC
         FOR UPDATE`,
        [auth.tenantId]
      );
      const versionResult = await client.query(
        `SELECT COALESCE(MAX(version), 0)::int + 1 AS version
         FROM loan_contract_templates
         WHERE tenant_id = $1 AND lower(name) = lower($2)`,
        [auth.tenantId, data.name]
      );
      await client.query(
        `UPDATE loan_contract_templates
         SET is_active = false,
             deactivated_at = CURRENT_TIMESTAMP
         WHERE tenant_id = $1 AND is_active = true`,
        [auth.tenantId]
      );
      const inserted = await client.query(
        `INSERT INTO loan_contract_templates (
           tenant_id, name, version, template_body, created_by
         )
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, name, version,
                   template_body AS "templateBody",
                   created_at AS "createdAt"`,
        [
          auth.tenantId,
          data.name,
          versionResult.rows[0].version,
          data.templateBody,
          auth.userId
        ]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'LOAN_CONTRACT_TEMPLATE_VERSIONED',
        'loan_contract_template',
        inserted.rows[0].id,
        {
          reason: data.reason,
          previous: current.rows[0] ?? null,
          next: {
            id: inserted.rows[0].id,
            name: data.name,
            version: versionResult.rows[0].version
          }
        }
      );
      return inserted.rows[0];
    });
    res.status(201).json(template);
  } catch (error) {
    next(error);
  }
};

/**
 * Rechazo de firma de un contrato.
 *
 * Es un hecho, no un borrado: el contrato sigue existiendo, sigue teniendo su
 * PDF y su hash, y ahora además dice por qué nadie lo firmó, quién lo registró
 * y cuándo. Un contrato rechazado no se puede firmar después; si se quiere
 * intentar de nuevo se genera uno nuevo, que nace con su propia versión.
 */
export const postLoanContractRejection: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const contractId = uuid.parse(req.params.contractId);
    const data = contractRejectionSchema.parse(req.body);
    const assignedOnly = assignedPortfolioOnly(req);
    const rejected = await repository.withTenant(auth.tenantId, async (client) => {
      const current = await client.query(
        `SELECT contract.id, contract.loan_id, contract.status
         FROM loan_contracts contract
         JOIN loans loan
           ON loan.tenant_id = contract.tenant_id
          AND loan.id = contract.loan_id
         WHERE contract.tenant_id = $1
           AND contract.id = $2
           AND contract.is_archived = false
           AND ($3::boolean = false OR loan.assigned_to = $4)
         FOR UPDATE OF contract, loan`,
        [auth.tenantId, contractId, assignedOnly, auth.userId]
      );
      if (!current.rowCount) return { error: 'NOT_FOUND' } as const;
      const row = current.rows[0];
      // Solo se rechaza lo que está esperando. Un contrato ya firmado se
      // deshace anulándolo, no reescribiendo su historia.
      if (row.status !== 'GENERATED') return { error: 'STALE' } as const;
      const result = await client.query(
        `UPDATE loan_contracts
         SET status = 'REJECTED',
             rejected_reason = $3,
             rejected_at = CURRENT_TIMESTAMP,
             rejected_by = $4
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, loan_id AS "loanId", status,
                   rejected_reason AS "rejectedReason",
                   rejected_at AS "rejectedAt"`,
        [auth.tenantId, contractId, data.reason, auth.userId]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'LOAN_CONTRACT_REJECTED',
        'loan_contract',
        contractId,
        { loanId: row.loan_id, reason: data.reason }
      );
      await refreshLoanReadiness(client, auth.tenantId, row.loan_id, auth.userId);
      return result.rows[0];
    });
    if ('error' in rejected) {
      res.status(rejected.error === 'NOT_FOUND' ? 404 : 409).json({
        message: rejected.error === 'NOT_FOUND'
          ? 'Contrato no encontrado.'
          : 'Solo se puede rechazar un contrato pendiente de firma.'
      });
      return;
    }
    res.json(rejected);
  } catch (error) {
    next(error);
  }
};

/**
 * Fecha límite para firmar.
 *
 * Se guarda el plazo, no el estado. Vencido se deriva al consultar, así que
 * corregir un plazo mal puesto devuelve el contrato a pendiente sin tener que
 * deshacer nada. Quitarlo —enviando null— deja el contrato sin vencimiento.
 */
export const putLoanContractSignatureDue: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const contractId = uuid.parse(req.params.contractId);
    const data = signatureDueSchema.parse(req.body);
    const assignedOnly = assignedPortfolioOnly(req);
    const updated = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `UPDATE loan_contracts contract
         SET signature_due_on = $3::date
         FROM loans loan
         WHERE contract.tenant_id = $1
           AND contract.id = $2
           AND contract.status = 'GENERATED'
           AND contract.is_archived = false
           AND loan.tenant_id = contract.tenant_id
           AND loan.id = contract.loan_id
           AND ($4::boolean = false OR loan.assigned_to = $5)
         RETURNING contract.id, contract.loan_id AS "loanId",
                   contract.signature_due_on AS "signatureDueOn"`,
        [auth.tenantId, contractId, data.signatureDueOn, assignedOnly, auth.userId]
      );
      if (!result.rowCount) return { error: 'NOT_FOUND' } as const;
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'LOAN_CONTRACT_SIGNATURE_DUE_SET',
        'loan_contract',
        contractId,
        { signatureDueOn: data.signatureDueOn, reason: data.reason }
      );
      return result.rows[0];
    });
    if ('error' in updated) {
      res.status(404).json({
        message: 'Contrato no encontrado o ya no está pendiente de firma.'
      });
      return;
    }
    res.json(updated);
  } catch (error) {
    next(error);
  }
};

/**
 * Rechazo de firma de un documento de respaldo. Mismo recorrido y mismas
 * razones que el del contrato; aquí el estado vive en `signature_status`.
 */
export const postLoanSupportingDocumentRejection: RequestHandler = async (
  req, res, next
) => {
  try {
    const auth = authOf(req);
    const documentId = uuid.parse(req.params.documentId);
    const data = contractRejectionSchema.parse(req.body);
    const assignedOnly = assignedPortfolioOnly(req);
    const rejected = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `UPDATE loan_supporting_documents document
         SET signature_status = 'REJECTED',
             signature_rejected_reason = $3,
             signature_rejected_at = CURRENT_TIMESTAMP,
             signature_rejected_by = $4
         FROM loans loan
         WHERE document.tenant_id = $1
           AND document.id = $2
           AND document.signature_status = 'PENDING'
           AND document.is_archived = false
           AND loan.tenant_id = document.tenant_id
           AND loan.id = document.loan_id
           AND ($5::boolean = false OR loan.assigned_to = $6)
         RETURNING document.id, document.loan_id AS "loanId",
                   document.signature_status AS "signatureStatus",
                   document.signature_rejected_reason AS "rejectedReason",
                   document.signature_rejected_at AS "rejectedAt"`,
        [auth.tenantId, documentId, data.reason, auth.userId, assignedOnly, auth.userId]
      );
      if (!result.rowCount) return { error: 'NOT_FOUND' } as const;
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'LOAN_DOCUMENT_SIGNATURE_REJECTED',
        'loan_supporting_document',
        documentId,
        { loanId: result.rows[0].loanId, reason: data.reason }
      );
      return result.rows[0];
    });
    if ('error' in rejected) {
      res.status(404).json({
        message: 'Documento no encontrado o no está pendiente de firma.'
      });
      return;
    }
    res.json(rejected);
  } catch (error) {
    next(error);
  }
};

import type { Request } from 'express';
import { z } from 'zod';
import { authOf, assignedPortfolioOnly } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { clientNameSql } from '../../shared/client-display-name.js';
import { removeStoredFile, storeSecureFile, validateSecureUpload } from '../../shared/secure-file-storage.js';
import { refreshLoanReadiness } from '../loans/loan-readiness.service.js';
import { businessLendingRepository as repository } from './business-lending.repository.js';
import { signatureRequirement, type SignaturePower } from './signature-requirements.js';

/**
 * K4-B (FC-3) · firmas de los representantes de una empresa sobre la versión vigente de su contrato.
 * Cada firma se registra con su evidencia; cuando el modo de firma de los poderes se cumple, el contrato
 * pasa a firmado en la misma transacción. Registrar una firma documenta que se presentó: el sistema no
 * acredita su validez jurídica.
 */
const uuid = z.string().uuid();
const signatureQuery = z.object({
  powerId: uuid,
  method: z.enum(['HANDWRITTEN', 'NOTARIZED', 'ELECTRONIC_CERTIFICATE']),
  signedAt: z.string().datetime({ offset: true })
}).strict();
const fail = (status: number, code: string, message: string, details?: Record<string, unknown>): never => {
  throw { status, code, message, ...(details ? { details } : {}) };
};

const SIGNATURE_COLUMNS = `s.id, s.contract_version AS "contractVersion", s.power_id AS "powerId", s.relationship_id AS "relationshipId",
  s.signer_name AS "signerName", s.method, s.signed_at AS "signedAt", s.evidence_sha256 AS "evidenceSha256",
  u.name AS "recordedByName", s.recorded_at AS "recordedAt"`;

async function contractRow(db: Parameters<Parameters<typeof repository.withTenant>[1]>[0], req: Request, contractId: string, lock: boolean) {
  const auth = authOf(req);
  const row = (await db.query(`SELECT c.id, c.loan_id AS "loanId", c.status, c.contract_version AS "contractVersion",
      c.terms_revision AS "termsRevision", l.terms_revision AS "loanTermsRevision", l.client_id AS "clientId",
      l.approved_by AS "approvedBy", customer.party_type AS "partyType", c.is_archived AS "isArchived"
     FROM loan_contracts c JOIN loans l ON (l.tenant_id, l.id) = (c.tenant_id, c.loan_id)
     JOIN clients customer ON (customer.tenant_id, customer.id) = (l.tenant_id, l.client_id)
    WHERE c.tenant_id = $1 AND c.id = $2 AND ($3::boolean = false OR l.assigned_to = $4)
    ${lock ? 'FOR UPDATE OF c, l' : ''}`, [auth.tenantId, contractId, assignedPortfolioOnly(req), auth.userId])).rows[0];
  if (!row) fail(404, 'NOT_FOUND', 'Contrato no encontrado.');
  if (row.partyType !== 'COMPANY') fail(409, 'CLIENT_NOT_COMPANY', 'Las firmas de representantes solo aplican a contratos de empresas.');
  return row as { id: string; loanId: string; status: string; contractVersion: number; termsRevision: number; loanTermsRevision: number;
    clientId: string; approvedBy: string | null; isArchived: boolean };
}

async function requirementFor(db: Parameters<Parameters<typeof repository.withTenant>[1]>[0], tenantId: string,
  contract: { id: string; clientId: string; contractVersion: number }, lock = true) {
  const powers = (await db.query<SignaturePower & { name: string }>(`SELECT w.id AS "powerId", w.relationship_id AS "relationshipId",
      business_power_effective_209(w.tenant_id, w.id, 'CONTRACT_SIGN') AS effective, w.acts, w.signature_mode AS "signatureMode",
      w.required_signatures AS "requiredSignatures", coalesce(${clientNameSql('c')}, p.full_name, 'Representante') AS name
     FROM client_representation_powers w
     JOIN client_company_relationships r ON (r.tenant_id, r.id) = (w.tenant_id, w.relationship_id)
     LEFT JOIN clients c ON (c.tenant_id, c.id) = (r.tenant_id, r.counterpart_client_id)
     LEFT JOIN client_related_persons p ON (p.tenant_id, p.id) = (r.tenant_id, r.counterpart_person_id)
    WHERE w.tenant_id = $1 AND w.company_client_id = $2 AND w.status = 'APPROVED' AND 'CONTRACT_SIGN' = ANY(w.acts)
    ORDER BY w.id ${lock ? 'FOR SHARE OF w' : ''}`, [tenantId, contract.clientId])).rows;
  const signatures = (await db.query(`SELECT ${SIGNATURE_COLUMNS} FROM loan_contract_signatures s JOIN users u ON u.id = s.recorded_by
     WHERE s.tenant_id = $1 AND s.contract_id = $2 ORDER BY s.signed_at, s.id`, [tenantId, contract.id])).rows;
  const requirement = signatureRequirement('CONTRACT_SIGN', contract.contractVersion, powers, signatures);
  return { powers, signatures, requirement };
}

export async function listContractSignatures(req: Request) {
  const auth = authOf(req);
  const contractId = uuid.parse(req.params.contractId);
  return repository.withTenant(auth.tenantId, async (db) => {
    const contract = await contractRow(db, req, contractId, false);
    const { powers, signatures, requirement } = await requirementFor(db, auth.tenantId, contract, false);
    return {
      contractId, contractVersion: contract.contractVersion, status: contract.status, signatures,
      representatives: powers.filter((p) => p.effective).map((p) => ({ powerId: p.powerId, name: p.name,
        signatureMode: p.signatureMode, requiredSignatures: p.requiredSignatures,
        signed: signatures.some((s: { relationshipId: string; contractVersion: number }) => s.relationshipId === p.relationshipId && s.contractVersion === contract.contractVersion) })),
      requirement: { satisfied: requirement.satisfied, signers: requirement.signers, required: requirement.required, mode: requirement.mode },
      canRecord: contract.status === 'GENERATED' && !contract.isArchived && contract.termsRevision === contract.loanTermsRevision
        && contract.approvedBy !== auth.userId,
      legalValidityNotice: 'Registrar una firma documenta que se presentó; su validez jurídica no la acredita el sistema.'
    };
  }, { readOnlySnapshot: true });
}

export async function recordContractSignature(req: Request) {
  const auth = authOf(req);
  const contractId = uuid.parse(req.params.contractId);
  const query = signatureQuery.parse(req.query);
  const idempotencyKey = uuid.parse(req.get('Idempotency-Key'));
  const file = validateSecureUpload(req.body, req.get('X-Original-File-Name') ?? '', req.get('content-type') ?? '');
  const stored = await storeSecureFile(auth.tenantId, file);
  try {
    return await repository.withTenant(auth.tenantId, async (db) => {
      const replay = (await db.query(`SELECT id FROM loan_contract_signatures WHERE tenant_id = $1 AND idempotency_key = $2`,
        [auth.tenantId, idempotencyKey])).rows[0];
      if (replay) fail(409, 'IDEMPOTENCY_CONFLICT', 'Esta firma ya fue registrada.');
      const contract = await contractRow(db, req, contractId, true);
      if (contract.status !== 'GENERATED' || contract.isArchived || contract.termsRevision !== contract.loanTermsRevision) {
        fail(409, 'STALE', 'El contrato ya fue firmado, reemplazado o sus términos cambiaron.');
      }
      // SoD: quien aprobó el préstamo no registra las firmas de su contrato.
      if (contract.approvedBy === auth.userId) {
        fail(409, 'BUSINESS_SIGNATURE_SOD', 'Quien aprobó el préstamo no puede registrar las firmas de su contrato.');
      }
      if (Date.parse(query.signedAt) > Date.now()) fail(422, 'BUSINESS_SIGNATURE_INVALID', 'La fecha de firma no puede ser futura.');
      const before = await requirementFor(db, auth.tenantId, contract);
      const power = before.powers.find((p) => p.powerId === query.powerId);
      if (!power || !power.effective) fail(409, 'BUSINESS_SIGNATURE_INVALID', 'Ese representante no tiene un poder vigente para firmar contratos.');
      if (before.signatures.some((s: { relationshipId: string; contractVersion: number }) => s.relationshipId === power!.relationshipId
        && s.contractVersion === contract.contractVersion)) {
        fail(409, 'BUSINESS_SIGNATURE_DUPLICATE', 'Este representante ya firmó esta versión del contrato.');
      }
      const document = (await db.query<{ document: string | null }>(`SELECT coalesce(p.document_number, c.document_number) AS document
         FROM client_company_relationships r
         LEFT JOIN client_related_persons p ON (p.tenant_id, p.id) = (r.tenant_id, r.counterpart_person_id)
         LEFT JOIN clients c ON (c.tenant_id, c.id) = (r.tenant_id, r.counterpart_client_id)
        WHERE r.tenant_id = $1 AND r.id = $2`, [auth.tenantId, power!.relationshipId])).rows[0]?.document ?? 'SIN DOCUMENTO';
      const fileId = (await db.query<{ id: string }>(`INSERT INTO stored_files (tenant_id, storage_key, original_name, mime_type, extension,
           byte_size, sha256, malware_scan_status, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [auth.tenantId, stored.storageKey, file.originalName, file.mimeType, file.extension, file.byteSize, file.sha256,
          stored.malwareScanStatus, auth.userId])).rows[0]!.id;
      const signatureId = (await db.query<{ id: string }>(`INSERT INTO loan_contract_signatures (tenant_id, contract_id, contract_version,
           company_client_id, power_id, relationship_id, signer_name, signer_document, method, signed_at, evidence_file_id,
           evidence_sha256, recorded_by, idempotency_key) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [auth.tenantId, contractId, contract.contractVersion, contract.clientId, power!.powerId, power!.relationshipId, power!.name,
          document, query.method, query.signedAt, fileId, file.sha256, auth.userId, idempotencyKey])).rows[0]!.id;
      await audit(db, auth.tenantId, auth.userId, 'LOAN_CONTRACT_BUSINESS_SIGNATURE_RECORDED', 'loan_contract', contractId,
        { loanId: contract.loanId, signatureId, powerId: power!.powerId, method: query.method, evidenceSha256: file.sha256 });
      const after = await requirementFor(db, auth.tenantId, contract);
      if (after.requirement.satisfied) {
        const names = after.signatures.filter((s: { contractVersion: number }) => s.contractVersion === contract.contractVersion)
          .map((s: { signerName: string }) => s.signerName).join(', ').slice(0, 180);
        await db.query(`UPDATE loan_contracts SET status = 'SIGNED', signed_by_name = $3, signed_method = 'OTHER',
             signed_at = CURRENT_TIMESTAMP, signed_recorded_by = $4 WHERE tenant_id = $1 AND id = $2`,
          [auth.tenantId, contractId, names, auth.userId]);
        await audit(db, auth.tenantId, auth.userId, 'LOAN_CONTRACT_SIGNED', 'loan_contract', contractId,
          { loanId: contract.loanId, signedByName: names, method: 'BUSINESS_REPRESENTATIVES', signers: after.requirement.signers });
        await refreshLoanReadiness(db, auth.tenantId, contract.loanId, auth.userId);
      }
      return { signatureId, contractSigned: after.requirement.satisfied, signers: after.requirement.signers, required: after.requirement.required };
    });
  } catch (error) {
    await removeStoredFile(stored.storageKey).catch(() => undefined);
    throw error;
  }
}

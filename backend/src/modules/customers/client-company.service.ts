import type { Request, RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { readStoredFile, removeStoredFile, storeSecureFile } from '../../shared/secure-file-storage.js';
import { validateBankDocument } from '../accounts/bank-document.service.js';
import { assertClientInScope } from './client-scope.js';
import { customersRepository as repository } from './customers.repository.js';

/**
 * K1 — expediente de un cliente empresa.
 *
 * El perfil societario es una serie de versiones: cada una la prepara una persona y la aprueba o
 * rechaza otra (también para el propietario); la base impide editar lo declarado. Los documentos
 * constitutivos reutilizan el almacenamiento privado (antivirus y huella SHA-256) y se conservan.
 * Nada de esto habilita operaciones financieras: una empresa sigue sin préstamos ni cuentas.
 */
export type HttpError = { status: number; code: string; message: string };
export const fail = (status: number, code: string, message: string): never => {
  throw { status, code, message } satisfies HttpError;
};

export const text = (min: number, max: number) => z.string().trim().min(min).max(max)
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), 'Contiene caracteres no permitidos.');
export const optionalText = (max: number) => z.union([text(2, max), z.literal(''), z.null()]).optional()
  .transform((value) => (value ? value : null));
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa una fecha con formato AAAA-MM-DD.');
export const optionalDate = z.union([isoDate, z.literal(''), z.null()]).optional()
  .transform((value) => (value ? value : null));

export const companyProfileSchema = z.object({
  legalForm: text(2, 120),
  incorporationDate: optionalDate,
  incorporationCountry: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'Indica el país con su código de dos letras.').default('DO'),
  commercialRegistryNumber: optionalText(60),
  commercialRegistryValidUntil: optionalDate,
  economicActivity: text(3, 300),
  fiscalAddress: text(5, 500),
  mainOfficeAddress: optionalText(500),
  relationshipPurpose: text(5, 1000),
  beneficialOwnersReportedOn: optionalDate,
  // Número de la última versión que vio quien prepara (0 si no hay ninguna): evita pisar otra.
  expectedVersion: z.number().int().min(0),
  idempotencyKey: z.string().uuid()
}).strict();

export const companyProfileReviewSchema = z.object({
  action: z.enum(['APPROVE', 'REJECT']),
  notes: z.union([text(3, 1000), z.literal(''), z.null()]).optional()
}).strict().superRefine((data, context) => {
  if (data.action === 'REJECT' && !data.notes) {
    context.addIssue({ code: 'custom', path: ['notes'], message: 'Explica por qué se rechaza la versión.' });
  }
});

export const COMPANY_DOCUMENT_CATEGORIES = [
  'INCORPORATION', 'BYLAWS', 'COMMERCIAL_REGISTRY', 'TAX_REGISTRATION', 'MINUTES', 'POWER_OF_ATTORNEY', 'OTHER'
] as const;

const PROFILE_COLUMNS = `p.id, p.version, p.status, p.legal_form AS "legalForm",
  p.incorporation_date::text AS "incorporationDate", p.incorporation_country AS "incorporationCountry",
  p.commercial_registry_number AS "commercialRegistryNumber",
  p.commercial_registry_valid_until::text AS "commercialRegistryValidUntil",
  p.economic_activity AS "economicActivity", p.fiscal_address AS "fiscalAddress",
  p.main_office_address AS "mainOfficeAddress", p.relationship_purpose AS "relationshipPurpose",
  p.beneficial_owners_reported_on::text AS "beneficialOwnersReportedOn",
  p.prepared_by AS "preparedById", preparer.name AS "preparedByName", p.prepared_at AS "preparedAt",
  p.reviewed_by AS "reviewedById", reviewer.name AS "reviewedByName", p.reviewed_at AS "reviewedAt",
  p.review_notes AS "reviewNotes"`;

export function clientIdOf(req: Request): string {
  const parsed = z.string().uuid().safeParse(req.params.id);
  if (!parsed.success) fail(404, 'CLIENT_NOT_FOUND', 'Cliente no encontrado.');
  return parsed.data!;
}

/** El cliente debe ser una empresa visible para quien consulta (RLS, sucursal, cartera, archivo). */
export async function companyClient(db: PoolClient, req: Request, clientId: string, lock = false) {
  const auth = authOf(req);
  await assertClientInScope(db, req, clientId, { hideArchived: true });
  const row = (await db.query<{ partyType: string; isArchived: boolean; isAnonymized: boolean }>(
    `SELECT party_type AS "partyType", is_archived AS "isArchived", is_anonymized AS "isAnonymized"
       FROM clients WHERE tenant_id = $1 AND id = $2 ${lock ? 'FOR UPDATE' : ''}`,
    [auth.tenantId, clientId])).rows[0];
  if (!row) fail(404, 'CLIENT_NOT_FOUND', 'Cliente no encontrado.');
  if (row!.partyType !== 'COMPANY') {
    fail(409, 'CLIENT_NOT_COMPANY', 'El expediente societario solo existe para clientes empresa.');
  }
  return row!;
}

export const getCompanyProfile: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = clientIdOf(req);
    const result = await repository.withTenant(auth.tenantId, async (db) => {
      await companyClient(db, req, clientId);
      const versions = (await db.query(
        `SELECT ${PROFILE_COLUMNS}
           FROM client_company_profiles p
           JOIN users preparer ON preparer.id = p.prepared_by
           LEFT JOIN users reviewer ON reviewer.id = p.reviewed_by
          WHERE p.tenant_id = $1 AND p.client_id = $2
          ORDER BY p.version DESC`, [auth.tenantId, clientId])).rows;
      const current = versions.find((version) => version.status === 'APPROVED') ?? null;
      const pending = versions.find((version) => version.status === 'PENDING_REVIEW') ?? null;
      return {
        current,
        pending,
        versions,
        latestVersion: versions[0]?.version ?? 0,
        canPrepare: hasPermission(auth, 'clients.company.manage') && !pending,
        // La revisión nunca es de quien preparó; se dice antes de que lo intente.
        canReview: hasPermission(auth, 'clients.company.review') && !!pending && pending.preparedById !== auth.userId
      };
    }, { readOnlySnapshot: true });
    res.json(result);
  } catch (error) {
    next(error);
  }
};

export const postCompanyProfile: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = clientIdOf(req);
    const data = companyProfileSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (db) => {
      await companyClient(db, req, clientId, true);
      const replay = (await db.query<{ id: string; clientId: string; version: number; preparedBy: string }>(
        `SELECT id, client_id AS "clientId", version, prepared_by AS "preparedBy"
           FROM client_company_profiles WHERE tenant_id = $1 AND idempotency_key = $2`,
        [auth.tenantId, data.idempotencyKey])).rows[0];
      if (replay) {
        if (replay.clientId !== clientId || replay.preparedBy !== auth.userId) {
          fail(409, 'IDEMPOTENCY_CONFLICT', 'La clave de la solicitud ya se usó para otra operación.');
        }
        return { id: replay.id, version: replay.version, replayed: true };
      }
      const latest = (await db.query<{ version: number; status: string }>(
        `SELECT version, status FROM client_company_profiles
          WHERE tenant_id = $1 AND client_id = $2 ORDER BY version DESC LIMIT 1`,
        [auth.tenantId, clientId])).rows[0];
      if ((latest?.version ?? 0) !== data.expectedVersion) {
        fail(409, 'COMPANY_PROFILE_STALE', 'Otra persona actualizó el perfil societario. Revisa la versión vigente.');
      }
      if (latest?.status === 'PENDING_REVIEW') {
        fail(409, 'COMPANY_PROFILE_PENDING', 'Ya hay una versión pendiente de revisión.');
      }
      const created = (await db.query<{ id: string; version: number }>(
        `INSERT INTO client_company_profiles
           (tenant_id, client_id, version, legal_form, incorporation_date, incorporation_country,
            commercial_registry_number, commercial_registry_valid_until, economic_activity,
            fiscal_address, main_office_address, relationship_purpose, beneficial_owners_reported_on,
            prepared_by, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         RETURNING id, version`,
        [auth.tenantId, clientId, (latest?.version ?? 0) + 1, data.legalForm, data.incorporationDate,
          data.incorporationCountry, data.commercialRegistryNumber, data.commercialRegistryValidUntil,
          data.economicActivity, data.fiscalAddress, data.mainOfficeAddress, data.relationshipPurpose,
          data.beneficialOwnersReportedOn, auth.userId, data.idempotencyKey])).rows[0]!;
      await audit(db, auth.tenantId, auth.userId, 'CLIENT_COMPANY_PROFILE_PREPARED', 'client', clientId, {
        profileId: created.id, version: created.version
      });
      return { ...created, replayed: false };
    });
    res.status(result.replayed ? 200 : 201).json(result);
  } catch (error) {
    next(error);
  }
};

export const postCompanyProfileReview: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = clientIdOf(req);
    const versionId = z.string().uuid().safeParse(req.params.versionId);
    if (!versionId.success) fail(404, 'COMPANY_PROFILE_NOT_FOUND', 'Versión no encontrada.');
    const data = companyProfileReviewSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (db) => {
      await companyClient(db, req, clientId, true);
      const version = (await db.query<{ id: string; status: string; preparedBy: string; version: number }>(
        `SELECT id, status, prepared_by AS "preparedBy", version FROM client_company_profiles
          WHERE tenant_id = $1 AND client_id = $2 AND id = $3 FOR UPDATE`,
        [auth.tenantId, clientId, versionId.data])).rows[0];
      if (!version) fail(404, 'COMPANY_PROFILE_NOT_FOUND', 'Versión no encontrada.');
      if (version!.status !== 'PENDING_REVIEW') {
        fail(409, 'COMPANY_PROFILE_ALREADY_DECIDED', 'Esta versión ya fue decidida.');
      }
      if (version!.preparedBy === auth.userId) {
        fail(403, 'COMPANY_PROFILE_SELF_REVIEW', 'Otra persona debe revisar la versión que preparaste.');
      }
      if (data.action === 'APPROVE') {
        await db.query(
          `UPDATE client_company_profiles SET status = 'SUPERSEDED'
            WHERE tenant_id = $1 AND client_id = $2 AND status = 'APPROVED'`, [auth.tenantId, clientId]);
      }
      await db.query(
        `UPDATE client_company_profiles
            SET status = $4, reviewed_by = $5, reviewed_at = CURRENT_TIMESTAMP, review_notes = $6
          WHERE tenant_id = $1 AND client_id = $2 AND id = $3`,
        [auth.tenantId, clientId, version!.id, data.action === 'APPROVE' ? 'APPROVED' : 'REJECTED',
          auth.userId, data.notes || null]);
      await audit(db, auth.tenantId, auth.userId,
        data.action === 'APPROVE' ? 'CLIENT_COMPANY_PROFILE_APPROVED' : 'CLIENT_COMPANY_PROFILE_REJECTED',
        'client', clientId, { profileId: version!.id, version: version!.version });
      return { id: version!.id, status: data.action === 'APPROVE' ? 'APPROVED' : 'REJECTED' };
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
};

export const getCompanyDocuments: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = clientIdOf(req);
    const items = await repository.withTenant(auth.tenantId, async (db) => {
      await companyClient(db, req, clientId);
      return (await db.query(
        `SELECT d.id, d.category, d.title, d.sha256, d.created_at AS "createdAt",
                u.name AS "uploadedByName", f.original_name AS "fileName", f.mime_type AS "mimeType",
                f.byte_size::text AS "byteSize"
           FROM client_company_documents d
           JOIN stored_files f ON f.tenant_id = d.tenant_id AND f.id = d.file_id
           JOIN users u ON u.id = d.uploaded_by
          WHERE d.tenant_id = $1 AND d.client_id = $2
          ORDER BY d.created_at DESC, d.id`, [auth.tenantId, clientId])).rows;
    }, { readOnlySnapshot: true });
    res.json({ items, canUpload: hasPermission(auth, 'clients.company.manage') });
  } catch (error) {
    next(error);
  }
};

function decodeHeader(value: string): string {
  try { return decodeURIComponent(value); } catch { return fail(400, 'COMPANY_DOCUMENT_METADATA', 'Los datos del archivo no son válidos.'); }
}

export const postCompanyDocument: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = clientIdOf(req);
    const meta = z.object({
      title: text(3, 180),
      category: z.enum(COMPANY_DOCUMENT_CATEGORIES),
      key: z.string().uuid()
    }).strict().parse({
      title: decodeHeader(req.get('X-Document-Title') ?? ''),
      category: req.get('X-Document-Category') ?? '',
      key: req.get('Idempotency-Key')
    });
    const file = validateBankDocument(req.body, decodeHeader(req.get('X-Original-File-Name') ?? ''), req.get('content-type') ?? '');
    // Autoriza antes de analizar y guardar los bytes; se revalida al insertar.
    await repository.withTenant(auth.tenantId, (db) => companyClient(db, req, clientId));
    const stored = await storeSecureFile(auth.tenantId, file);
    let retained = false;
    try {
      const result = await repository.withTenant(auth.tenantId, async (db) => {
        await companyClient(db, req, clientId, true);
        const old = (await db.query(
          `SELECT id, client_id, sha256, title, category, uploaded_by FROM client_company_documents
            WHERE tenant_id = $1 AND (idempotency_key = $2 OR (client_id = $3 AND sha256 = $4))`,
          [auth.tenantId, meta.key, clientId, file.sha256])).rows[0];
        if (old) {
          if (old.client_id !== clientId || old.sha256 !== file.sha256 || old.title !== meta.title
            || old.category !== meta.category || old.uploaded_by !== auth.userId) {
            fail(409, 'COMPANY_DOCUMENT_DUPLICATE', 'Ese archivo ya está en el expediente o la solicitud corresponde a otro documento.');
          }
          return { id: old.id as string, replayed: true };
        }
        const storedFile = (await db.query<{ id: string }>(
          `INSERT INTO stored_files (tenant_id, storage_key, original_name, mime_type, extension, byte_size, sha256, malware_scan_status, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
          [auth.tenantId, stored.storageKey, file.originalName, file.mimeType, file.extension, file.byteSize,
            file.sha256, stored.malwareScanStatus, auth.userId])).rows[0]!;
        const document = (await db.query<{ id: string }>(
          `INSERT INTO client_company_documents (tenant_id, client_id, file_id, category, title, sha256, uploaded_by, idempotency_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [auth.tenantId, clientId, storedFile.id, meta.category, meta.title, file.sha256, auth.userId, meta.key])).rows[0]!;
        await audit(db, auth.tenantId, auth.userId, 'CLIENT_COMPANY_DOCUMENT_ATTACHED', 'client', clientId, {
          documentId: document.id, category: meta.category, sha256: file.sha256
        });
        return { id: document.id, replayed: false };
      });
      retained = !result.replayed;
      res.status(result.replayed ? 200 : 201).json(result);
    } finally {
      if (!retained) await removeStoredFile(stored.storageKey);
    }
  } catch (error) {
    next(error);
  }
};

export const getCompanyDocumentContent: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = clientIdOf(req);
    const documentId = z.string().uuid().safeParse(req.params.documentId);
    if (!documentId.success) fail(404, 'COMPANY_DOCUMENT_NOT_FOUND', 'Documento no encontrado.');
    const result = await repository.withTenant(auth.tenantId, async (db) => {
      await companyClient(db, req, clientId);
      const row = (await db.query(
        `SELECT d.sha256, f.storage_key, f.original_name, f.mime_type
           FROM client_company_documents d JOIN stored_files f ON f.tenant_id = d.tenant_id AND f.id = d.file_id
          WHERE d.tenant_id = $1 AND d.client_id = $2 AND d.id = $3`,
        [auth.tenantId, clientId, documentId.data])).rows[0];
      if (!row) fail(404, 'COMPANY_DOCUMENT_NOT_FOUND', 'Documento no encontrado.');
      const bytes = await readStoredFile(row.storage_key);
      if (createHash('sha256').update(bytes).digest('hex') !== row.sha256) {
        fail(409, 'COMPANY_DOCUMENT_INTEGRITY', 'El documento no supera la comprobación de integridad.');
      }
      await audit(db, auth.tenantId, auth.userId,
        req.query.download === '1' ? 'CLIENT_COMPANY_DOCUMENT_DOWNLOADED' : 'CLIENT_COMPANY_DOCUMENT_VIEWED',
        'client', clientId, { documentId: documentId.data });
      return { ...row, bytes };
    });
    const extension = result.mime_type === 'application/pdf' ? 'pdf' : result.mime_type === 'image/png' ? 'png' : 'jpg';
    res.set({
      'Content-Type': result.mime_type,
      'Content-Disposition': `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="documento.${extension}"; filename*=UTF-8''${encodeURIComponent(result.original_name)}`,
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'"
    });
    res.send(result.bytes);
  } catch (error) {
    next(error);
  }
};

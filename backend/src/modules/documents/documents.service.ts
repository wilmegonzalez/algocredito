import type { RequestHandler } from 'express';
import { canReadArchivedClients } from '../customers/client-lifecycle.rules.js';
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
import { refreshLoanReadinessForClient } from '../loans/loan-readiness.service.js';
import { documentsRepository as repository } from './documents.repository.js';
import {
  documentListSchema,
  documentSideSchema,
  documentUploadMetadataSchema
} from './documents.schemas.js';

function contentDisposition(name: string, download: boolean): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replaceAll('"', '');
  const encoded = encodeURIComponent(name);
  return `${download ? 'attachment' : 'inline'}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

async function clientExistsForActor(
  tenantId: string,
  clientId: string,
  assignedOnly: boolean,
  userId: string,
  canReadArchived: boolean
) {
  return repository.withTenant(tenantId, async (client) => {
    const result = await client.query(
      `SELECT id, document_type, issuing_country
       FROM clients
       WHERE tenant_id = $1
         AND id = $2
         AND ($5::boolean OR (is_archived = false AND is_anonymized = false))
         AND (
           $3::boolean = false
           OR assigned_to = $4
           OR EXISTS (
             SELECT 1 FROM loans assigned_loan
             WHERE assigned_loan.tenant_id = clients.tenant_id
               AND assigned_loan.client_id = clients.id
               AND assigned_loan.assigned_to = $4
           )
         )`,
      [tenantId, clientId, assignedOnly, userId, canReadArchived]
    );
    return result.rows[0] ?? null;
  });
}

export const getClientDocuments: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = uuid.parse(req.params.clientId);
    const query = documentListSchema.parse(req.query);
    const assignedOnly = assignedPortfolioOnly(req);
    const response = await repository.withTenant(auth.tenantId, async (client) => {
      const owner = await client.query(
        `SELECT id
         FROM clients
         WHERE tenant_id = $1
           AND id = $2
           AND ($5::boolean OR (is_archived = false AND is_anonymized = false))
           AND (
             $3::boolean = false
             OR assigned_to = $4
             OR EXISTS (
               SELECT 1 FROM loans assigned_loan
               WHERE assigned_loan.tenant_id = clients.tenant_id
                 AND assigned_loan.client_id = clients.id
                 AND assigned_loan.assigned_to = $4
             )
           )`,
        [auth.tenantId, clientId, assignedOnly, auth.userId, canReadArchivedClients(auth.permissions)]
      );
      if (!owner.rowCount) return null;
      const result = await client.query(
        `SELECT document.id,
                document.document_type AS "documentType",
                document.side,
                document.issuing_country AS "issuingCountry",
                document.expires_on::text AS "expiresOn",
                document.version,
                document.is_active AS "isActive",
                document.created_at AS "createdAt",
                document.superseded_at AS "supersededAt",
                file.original_name AS "originalName",
                file.mime_type AS "mimeType",
                file.byte_size AS "byteSize",
                file.sha256,
                file.malware_scan_status AS "malwareScanStatus",
                creator.name AS "createdBy"
         FROM client_identity_documents document
         JOIN stored_files file
           ON file.tenant_id = document.tenant_id
          AND file.id = document.file_id
         JOIN users creator ON creator.id = document.created_by
         WHERE document.tenant_id = $1
           AND document.client_id = $2
           AND ($3::boolean = true OR document.is_active = true)
         ORDER BY document.document_type, document.side, document.version DESC`,
        [auth.tenantId, clientId, query.includeHistory === 'true']
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'CLIENT_DOCUMENTS_VIEWED',
        'client',
        clientId,
        { includeHistory: query.includeHistory === 'true', count: result.rowCount }
      );
      return result.rows;
    });
    if (!response) {
      res.status(404).json({ message: 'Cliente no encontrado.' });
      return;
    }
    res.json(response);
  } catch (error) {
    next(error);
  }
};

export const putClientDocument: RequestHandler = async (req, res, next) => {
  let storedKey = '';
  try {
    const auth = authOf(req);
    const clientId = uuid.parse(req.params.clientId);
    const side = documentSideSchema.parse(String(req.params.side).toUpperCase());
    const metadata = documentUploadMetadataSchema.parse({
      documentType: req.get('X-Document-Type'),
      issuingCountry: req.get('X-Issuing-Country') ?? '',
      expiresOn: req.get('X-Expires-On') ?? ''
    });
    const assignedOnly = assignedPortfolioOnly(req);
    const existingClient = await clientExistsForActor(
      auth.tenantId,
      clientId,
      assignedOnly,
      auth.userId,
      canReadArchivedClients(auth.permissions)
    );
    if (!existingClient) {
      res.status(404).json({ message: 'Cliente no encontrado.' });
      return;
    }
    if (existingClient.document_type !== metadata.documentType) {
      res.status(409).json({
        code: 'DOCUMENT_TYPE_MISMATCH',
        message: 'El archivo debe corresponder al tipo de documento actual del cliente.'
      });
      return;
    }
    if (
      metadata.documentType === 'PASSPORT'
      && existingClient.issuing_country !== metadata.issuingCountry
    ) {
      res.status(409).json({
        code: 'ISSUING_COUNTRY_MISMATCH',
        message: 'El país emisor no coincide con el perfil del cliente.'
      });
      return;
    }
    const file = validateSecureUpload(
      req.body,
      req.get('X-Original-File-Name') ?? '',
      req.get('content-type') ?? ''
    );
    const stored = await storeSecureFile(auth.tenantId, file);
    storedKey = stored.storageKey;
    const created = await repository.withTenant(auth.tenantId, async (client) => {
      const lockedClient = await client.query(
        `SELECT id
         FROM clients
         WHERE tenant_id = $1
           AND id = $2
           AND (
             $3::boolean = false
             OR assigned_to = $4
             OR EXISTS (
               SELECT 1 FROM loans assigned_loan
               WHERE assigned_loan.tenant_id = clients.tenant_id
                 AND assigned_loan.client_id = clients.id
                 AND assigned_loan.assigned_to = $4
             )
           )
         FOR UPDATE`,
        [auth.tenantId, clientId, assignedOnly, auth.userId]
      );
      if (!lockedClient.rowCount) return null;
      const current = await client.query(
        `SELECT id, version
         FROM client_identity_documents
         WHERE tenant_id = $1
           AND client_id = $2
           AND document_type = $3
           AND side = $4
           AND is_active = true
         FOR UPDATE`,
        [auth.tenantId, clientId, metadata.documentType, side]
      );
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
      const nextVersion = Number(current.rows[0]?.version ?? 0) + 1;
      if (current.rowCount) {
        await client.query(
          `UPDATE client_identity_documents
           SET is_active = false,
               superseded_at = CURRENT_TIMESTAMP
           WHERE tenant_id = $1 AND id = $2`,
          [auth.tenantId, current.rows[0].id]
        );
      }
      const inserted = await client.query(
        `INSERT INTO client_identity_documents (
           tenant_id, client_id, file_id, document_type, side,
           issuing_country, expires_on, version, created_by
         )
         VALUES ($1, $2, $3, $4, $5, NULLIF($6, ''), NULLIF($7, '')::date, $8, $9)
         RETURNING id, version, created_at AS "createdAt"`,
        [
          auth.tenantId,
          clientId,
          fileResult.rows[0].id,
          metadata.documentType,
          side,
          metadata.issuingCountry,
          metadata.expiresOn,
          nextVersion,
          auth.userId
        ]
      );
      if (current.rowCount) {
        await client.query(
          `UPDATE client_identity_documents
           SET replaced_by = $3
           WHERE tenant_id = $1 AND id = $2`,
          [auth.tenantId, current.rows[0].id, inserted.rows[0].id]
        );
      }
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        current.rowCount ? 'CLIENT_DOCUMENT_REPLACED' : 'CLIENT_DOCUMENT_UPLOADED',
        'client_document',
        inserted.rows[0].id,
        {
          clientId,
          documentType: metadata.documentType,
          side,
          version: nextVersion,
          previousDocumentId: current.rows[0]?.id ?? null,
          sha256: file.sha256,
          malwareScanStatus: stored.malwareScanStatus
        }
      );
      const relatedLoans = await client.query(
        `SELECT id
         FROM loans
         WHERE tenant_id = $1
           AND client_id = $2
           AND status::text IN (
             'PENDING_APPROVAL',
             'APPROVED_PENDING_DOCUMENTS',
             'READY_FOR_DISBURSEMENT'
           )
         ORDER BY created_at`,
        [auth.tenantId, clientId]
      );
      for (const loan of relatedLoans.rows) {
        await audit(
          client,
          auth.tenantId,
          auth.userId,
          'LOAN_IDENTITY_DOCUMENT_ATTACHED',
          'loan',
          loan.id,
          {
            clientId,
            documentId: inserted.rows[0].id,
            documentType: metadata.documentType,
            side,
            version: nextVersion,
            replacement: Number(current.rowCount ?? 0) > 0
          }
        );
      }
      await refreshLoanReadinessForClient(
        client,
        auth.tenantId,
        clientId,
        auth.userId
      );
      return {
        id: inserted.rows[0].id,
        documentType: metadata.documentType,
        side,
        issuingCountry: metadata.issuingCountry || null,
        expiresOn: metadata.expiresOn || null,
        version: nextVersion,
        isActive: true,
        originalName: file.originalName,
        mimeType: file.mimeType,
        byteSize: file.byteSize,
        sha256: file.sha256,
        malwareScanStatus: stored.malwareScanStatus,
        createdAt: inserted.rows[0].createdAt
      };
    });
    if (!created) {
      await removeStoredFile(storedKey);
      res.status(404).json({ message: 'Cliente no encontrado.' });
      return;
    }
    res.status(201).json(created);
  } catch (error) {
    if (storedKey) await removeStoredFile(storedKey).catch(() => undefined);
    next(error);
  }
};

export const getClientDocumentContent: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const documentId = uuid.parse(req.params.documentId);
    const assignedOnly = assignedPortfolioOnly(req);
    const file = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT document.id, document.client_id AS "clientId",
                file.storage_key AS "storageKey",
                file.original_name AS "originalName",
                file.mime_type AS "mimeType"
         FROM client_identity_documents document
         JOIN stored_files file
           ON file.tenant_id = document.tenant_id
          AND file.id = document.file_id
         JOIN clients customer
           ON customer.tenant_id = document.tenant_id
          AND customer.id = document.client_id
         WHERE document.tenant_id = $1
           AND document.id = $2
           AND ($5::boolean OR (customer.is_archived = false AND customer.is_anonymized = false))
           AND (
             $3::boolean = false
             OR customer.assigned_to = $4
             OR EXISTS (
               SELECT 1 FROM loans assigned_loan
               WHERE assigned_loan.tenant_id = customer.tenant_id
                 AND assigned_loan.client_id = customer.id
                 AND assigned_loan.assigned_to = $4
             )
           )`,
        [auth.tenantId, documentId, assignedOnly, auth.userId, canReadArchivedClients(auth.permissions)]
      );
      if (!result.rowCount) return null;
      const row = result.rows[0];
      const download = req.query.download === '1';
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        download ? 'CLIENT_DOCUMENT_DOWNLOADED' : 'CLIENT_DOCUMENT_VIEWED',
        'client_document',
        documentId,
        { clientId: row.clientId }
      );
      return row;
    });
    if (!file) {
      res.status(404).json({ message: 'Documento no encontrado.' });
      return;
    }
    const content = await readStoredFile(file.storageKey);
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader(
      'Content-Disposition',
      contentDisposition(file.originalName, req.query.download === '1')
    );
    res.setHeader('Content-Length', content.length);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(content);
  } catch (error) {
    next(error);
  }
};

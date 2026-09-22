import type { RequestHandler } from 'express';
import { z } from 'zod';
import { authOf, reasonText, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import {
  readStoredFile,
  removeStoredFile,
  storeSecureFile,
  validateSecureUpload
} from '../../shared/secure-file-storage.js';
import { employeesRepository as repository } from './employees.repository.js';

/**
 * Documentos del expediente laboral.
 *
 * Mismo tratamiento que los documentos de préstamo: se guarda el archivo con
 * su huella SHA-256, se versiona por tipo y **se archiva en lugar de
 * borrarse**. Un contrato firmado que desaparece no se puede reconstruir, y
 * es justo el papel que hace falta cuando alguien reclama una liquidación
 * dos años después.
 */

const documentHeadersSchema = z.object({
  documentType: z.enum([
    'CONTRACT', 'IDENTITY', 'RESUME', 'CERTIFICATE', 'MEDICAL',
    'PERFORMANCE', 'TERMINATION', 'OTHER'
  ]),
  title: z.string().trim().min(3).max(180)
}).strict();

const archiveSchema = z.object({ reason: reasonText(1000) }).strict();

/** Las cabeceras vienen codificadas: un título con tildes no viaja crudo. */
function decodeHeaderText(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export const postEmployeeDocuments: RequestHandler = async (req, res, next) => {
  let storedKey = '';
  try {
    const auth = authOf(req);
    const employeeId = uuid.parse(req.params.id);
    const metadata = documentHeadersSchema.parse({
      documentType: req.get('X-Document-Type'),
      title: decodeHeaderText(req.get('X-Document-Title') ?? '')
    });
    /*
     * El archivo se valida por sus bytes reales, no por la extensión ni por
     * el `content-type` que declara quien sube: los dos se falsifican
     * escribiendo texto.
     */
    const file = validateSecureUpload(
      req.body,
      req.get('X-Original-File-Name') ?? '',
      req.get('content-type') ?? ''
    );
    const stored = await storeSecureFile(auth.tenantId, file);
    storedKey = stored.storageKey;
    const document = await repository.withTenant(auth.tenantId, async (client) => {
      const employee = await client.query(
        `SELECT id FROM employees WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, employeeId]
      );
      if (!employee.rowCount) return { error: 'NOT_FOUND' as const };
      // La versión sube por tipo: subir el contrato otra vez no sustituye al
      // anterior, lo sucede.
      const version = await client.query(
        `SELECT COALESCE(MAX(version), 0)::int + 1 AS version
           FROM employee_documents
          WHERE tenant_id = $1 AND employee_id = $2 AND document_type = $3`,
        [auth.tenantId, employeeId, metadata.documentType]
      );
      const fileRow = await client.query(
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
        `INSERT INTO employee_documents (
           tenant_id, employee_id, file_id, document_type, title, version,
           integrity_sha256, uploaded_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING id, document_type AS "documentType", title, version,
                   integrity_sha256 AS "integritySha256",
                   created_at AS "createdAt"`,
        [
          auth.tenantId, employeeId, fileRow.rows[0].id, metadata.documentType,
          metadata.title, version.rows[0].version, file.sha256, auth.userId
        ]
      );
      await audit(
        client, auth.tenantId, auth.userId,
        'EMPLOYEE_DOCUMENT_UPLOADED', 'employee', employeeId,
        {
          documentType: metadata.documentType,
          title: metadata.title,
          version: version.rows[0].version
        }
      );
      return { document: inserted.rows[0] };
    });
    if ('error' in document) {
      // El archivo ya está en disco y la fila no se creó: se retira, o queda
      // un huérfano que nadie puede alcanzar ni borrar.
      await removeStoredFile(storedKey);
      res.status(404).json({ message: 'Empleado no encontrado.' });
      return;
    }
    res.status(201).json(document.document);
  } catch (error) {
    if (storedKey) await removeStoredFile(storedKey).catch(() => undefined);
    next(error);
  }
};

export const getEmployeeDocuments: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const employeeId = uuid.parse(req.params.id);
    const includeArchived = req.query['includeArchived'] === 'true';
    const documents = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT document.id, document.document_type AS "documentType",
                document.title, document.version,
                document.integrity_sha256 AS "integritySha256",
                document.is_archived AS "isArchived",
                document.archive_reason AS "archiveReason",
                document.created_at AS "createdAt",
                uploader.name AS "uploadedByName",
                file.original_name AS "originalName",
                file.mime_type AS "mimeType",
                file.byte_size AS "byteSize"
           FROM employee_documents AS document
           JOIN stored_files AS file ON file.id = document.file_id
           JOIN users AS uploader ON uploader.id = document.uploaded_by
          WHERE document.tenant_id = $1 AND document.employee_id = $2
            AND ($3::boolean = true OR document.is_archived = false)
          ORDER BY document.created_at DESC`,
        [auth.tenantId, employeeId, includeArchived]
      );
      return result.rows;
    });
    res.json(documents);
  } catch (error) {
    next(error);
  }
};

export const getEmployeeDocumentContent: RequestHandler = async (
  req, res, next
) => {
  try {
    const auth = authOf(req);
    const employeeId = uuid.parse(req.params.id);
    const documentId = uuid.parse(req.params.documentId);
    const file = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT stored.storage_key AS "storageKey",
                stored.original_name AS "originalName",
                stored.mime_type AS "mimeType"
           FROM employee_documents AS document
           JOIN stored_files AS stored ON stored.id = document.file_id
          WHERE document.tenant_id = $1 AND document.employee_id = $2
            AND document.id = $3`,
        [auth.tenantId, employeeId, documentId]
      );
      if (!result.rowCount) return null;
      await audit(
        client, auth.tenantId, auth.userId,
        req.query.download === '1'
          ? 'EMPLOYEE_DOCUMENT_DOWNLOADED'
          : 'EMPLOYEE_DOCUMENT_VIEWED',
        'employee_document', documentId, { employeeId }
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
      `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${
        String(file.originalName).replaceAll('"', '')
      }"`
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(content);
  } catch (error) {
    next(error);
  }
};

/** Archiva, no borra: el papel sigue existiendo con su motivo de retirada. */
export const postEmployeeDocumentArchive: RequestHandler = async (
  req, res, next
) => {
  try {
    const auth = authOf(req);
    const documentId = uuid.parse(req.params.documentId);
    const data = archiveSchema.parse(req.body);
    const archived = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `UPDATE employee_documents
            SET is_archived = true, archived_at = CURRENT_TIMESTAMP,
                archived_by = $3, archive_reason = $4
          WHERE tenant_id = $1 AND id = $2 AND is_archived = false
          RETURNING id, employee_id AS "employeeId"`,
        [auth.tenantId, documentId, auth.userId, data.reason]
      );
      if (!result.rowCount) return { error: 'NOT_FOUND' as const };
      await audit(
        client, auth.tenantId, auth.userId,
        'EMPLOYEE_DOCUMENT_ARCHIVED', 'employee',
        result.rows[0].employeeId, { documentId, reason: data.reason }
      );
      return { id: documentId };
    });
    if ('error' in archived) {
      res.status(404).json({
        message: 'Documento no encontrado o ya archivado.'
      });
      return;
    }
    res.json({ id: archived.id });
  } catch (error) {
    next(error);
  }
};

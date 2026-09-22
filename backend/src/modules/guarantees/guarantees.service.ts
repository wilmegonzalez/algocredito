import type { RequestHandler } from 'express';
import { hasPermission } from '../../core/security/auth.middleware.js';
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
import { refreshLoanReadiness } from '../loans/loan-readiness.service.js';
import { guaranteesRepository as repository } from './guarantees.repository.js';
import {
  captureGeolocationInTransaction,
  GeolocationError
} from '../geolocation/geolocation.service.js';
import { geolocationCaptureSchema } from '../geolocation/geolocation.schemas.js';
import {
  archiveSchema,
  collateralLinkSchema,
  collateralSchema,
  guaranteeDocumentHeadersSchema,
  guarantorLinkSchema,
  guarantorSchema,
  validationSchema
} from './guarantees.schemas.js';

async function loanForActor(
  client: import('pg').PoolClient,
  tenantId: string,
  loanId: string,
  assignedOnly: boolean,
  userId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT id, client_id AS "clientId", status::text AS status
     FROM loans
     WHERE tenant_id=$1 AND id=$2
       AND ($3::boolean=false OR assigned_to=$4)
     ${lock ? 'FOR UPDATE' : ''}`,
    [tenantId, loanId, assignedOnly, userId]
  );
  return result.rows[0] ?? null;
}

export const getLoanGuarantees: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.loanId);
    const assignedOnly = assignedPortfolioOnly(req);
    const response = await repository.withTenant(auth.tenantId, async (client) => {
      const loan = await loanForActor(
        client, auth.tenantId, loanId, assignedOnly, auth.userId
      );
      if (!loan) return null;
      const guarantors = await client.query(
        `SELECT link.id AS "linkId", guarantor.id,
                guarantor.first_name AS "firstName",
                guarantor.last_name AS "lastName",
                guarantor.document_type AS "documentType",
                guarantor.document_number AS "documentNumber",
                guarantor.phone, guarantor.email,
                guarantor.monthly_income::float AS "monthlyIncome",
                link.relationship_to_client AS "relationshipToClient",
                link.conditions_snapshot AS conditions,
                link.required_by_product AS "requiredByProduct",
                link.validation_status AS "validationStatus",
                link.is_active AS "isActive"
         FROM loan_guarantors link
         JOIN guarantors guarantor
           ON guarantor.tenant_id=link.tenant_id
          AND guarantor.id=link.guarantor_id
         WHERE link.tenant_id=$1 AND link.loan_id=$2
         ORDER BY link.is_active DESC, link.linked_at DESC`,
        [auth.tenantId, loanId]
      );
      const collateral = await client.query(
        `SELECT link.id AS "linkId", asset.id,
                asset.asset_type AS "assetType", asset.description,
                asset.estimated_value::float AS "estimatedValue",
                asset.owner_name AS "ownerName",
                asset.ownership_reference AS "ownershipReference",
                asset.validation_status AS "validationStatus",
                link.conditions_snapshot AS conditions,
                link.required_by_product AS "requiredByProduct",
                link.is_active AS "isActive"
         FROM loan_collateral link
         JOIN collateral_assets asset
           ON asset.tenant_id=link.tenant_id
          AND asset.id=link.collateral_id
         WHERE link.tenant_id=$1 AND link.loan_id=$2
         ORDER BY link.is_active DESC, link.linked_at DESC`,
        [auth.tenantId, loanId]
      );
      const documents = await client.query(
        `SELECT document.id,
                CASE WHEN document.guarantor_id IS NOT NULL
                  THEN 'GUARANTOR' ELSE 'COLLATERAL' END AS "targetType",
                COALESCE(document.guarantor_id, document.collateral_id)
                  AS "targetId",
                document.document_type AS "documentType",
                document.title, document.version,
                document.is_active AS "isActive",
                document.created_at AS "createdAt",
                file.original_name AS "originalName",
                file.mime_type AS "mimeType",
                file.byte_size AS "byteSize", file.sha256,
                creator.name AS "createdBy"
         FROM guarantee_documents document
         JOIN stored_files file
           ON file.tenant_id=document.tenant_id AND file.id=document.file_id
         JOIN users creator ON creator.id=document.created_by
         WHERE document.tenant_id=$1
           AND (
             document.guarantor_id IN (
               SELECT guarantor_id FROM loan_guarantors
               WHERE tenant_id=$1 AND loan_id=$2
             )
             OR document.collateral_id IN (
               SELECT collateral_id FROM loan_collateral
               WHERE tenant_id=$1 AND loan_id=$2
             )
           )
         ORDER BY document.created_at DESC`,
        [auth.tenantId, loanId]
      );
      return {
        loanId,
        guarantors: guarantors.rows,
        collateral: collateral.rows,
        documents: documents.rows
      };
    });
    if (!response) {
      res.status(404).json({ message: 'Préstamo no encontrado.' });
      return;
    }
    res.json(response);
  } catch (error) {
    next(error);
  }
};

export const postGuarantor: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = uuid.parse(req.params.clientId);
    const data = guarantorSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const owner = await client.query(
        `SELECT id FROM clients
         WHERE tenant_id=$1 AND id=$2
           AND ($3::boolean=false OR assigned_to=$4)`,
        [auth.tenantId, clientId, assignedPortfolioOnly(req), auth.userId]
      );
      if (!owner.rowCount) return null;
      const inserted = await client.query(
        `INSERT INTO guarantors (
           tenant_id, client_id, first_name, last_name, document_type,
           document_number, issuing_country, phone, email, address,
           occupation, monthly_income, created_by
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13
         )
         RETURNING id, first_name AS "firstName", last_name AS "lastName",
                   validation_status AS "validationStatus"`,
        [
          auth.tenantId, clientId, data.firstName, data.lastName,
          data.documentType, data.documentNumber, data.issuingCountry,
          data.phone, data.email, data.address, data.occupation,
          data.monthlyIncome, auth.userId
        ]
      );
      await audit(
        client, auth.tenantId, auth.userId,
        'GUARANTOR_CREATED', 'guarantor', inserted.rows[0].id,
        { clientId, documentType: data.documentType }
      );
      return inserted.rows[0];
    });
    if (!result) {
      res.status(404).json({ message: 'Cliente no encontrado.' });
      return;
    }
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
};

export const postLoanGuarantor: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.loanId);
    const guarantorId = uuid.parse(req.params.guarantorId);
    const data = guarantorLinkSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const loan = await loanForActor(
        client, auth.tenantId, loanId, assignedPortfolioOnly(req), auth.userId, true
      );
      if (!loan) return null;
      const guarantor = await client.query(
        `SELECT id, validation_status
         FROM guarantors
         WHERE tenant_id=$1 AND id=$2 AND client_id=$3 AND is_active=true`,
        [auth.tenantId, guarantorId, loan.clientId]
      );
      if (!guarantor.rowCount) return null;
      const link = await client.query(
        `INSERT INTO loan_guarantors (
           tenant_id, loan_id, guarantor_id, relationship_to_client,
           conditions_snapshot, required_by_product, validation_status, linked_by
         ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8)
         ON CONFLICT (tenant_id, loan_id, guarantor_id)
         DO UPDATE SET is_active=true, archived_at=NULL, archived_by=NULL,
           archive_reason=NULL, relationship_to_client=EXCLUDED.relationship_to_client,
           conditions_snapshot=EXCLUDED.conditions_snapshot,
           required_by_product=EXCLUDED.required_by_product,
           validation_status=EXCLUDED.validation_status
         RETURNING id`,
        [
          auth.tenantId, loanId, guarantorId, data.relationshipToClient,
          JSON.stringify(data.conditions), data.requiredByProduct,
          guarantor.rows[0].validation_status, auth.userId
        ]
      );
      await audit(
        client, auth.tenantId, auth.userId,
        'LOAN_GUARANTOR_LINKED', 'loan', loanId,
        { guarantorId, linkId: link.rows[0].id, conditions: data.conditions }
      );
      await refreshLoanReadiness(client, auth.tenantId, loanId, auth.userId);
      return { id: link.rows[0].id, loanId, guarantorId };
    });
    if (!result) {
      res.status(404).json({ message: 'Préstamo o garante no encontrado.' });
      return;
    }
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
};

export const postCollateral: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = uuid.parse(req.params.clientId);
    const data = collateralSchema.parse(req.body);
    if (data.location && !hasPermission(auth, 'geolocation.capture')) {
      throw new GeolocationError(
        403,
        'GEOLOCATION_PERMISSION_REQUIRED',
        'No tienes permiso para registrar ubicaciones.'
      );
    }
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const owner = await client.query(
        `SELECT id FROM clients
         WHERE tenant_id=$1 AND id=$2
           AND ($3::boolean=false OR assigned_to=$4)`,
        [auth.tenantId, clientId, assignedPortfolioOnly(req), auth.userId]
      );
      if (!owner.rowCount) return null;
      if (data.guarantorId) {
        const guarantor = await client.query(
          `SELECT 1 FROM guarantors
           WHERE tenant_id=$1 AND id=$2 AND client_id=$3`,
          [auth.tenantId, data.guarantorId, clientId]
        );
        if (!guarantor.rowCount) return null;
      }
      const inserted = await client.query(
        `INSERT INTO collateral_assets (
           tenant_id, client_id, guarantor_id, asset_type, description,
           estimated_value, owner_name, ownership_reference, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         RETURNING id, asset_type AS "assetType",
                   validation_status AS "validationStatus"`,
        [
          auth.tenantId, clientId, data.guarantorId, data.assetType,
          data.description, data.estimatedValue, data.ownerName,
          data.ownershipReference, auth.userId
        ]
      );
      await audit(
        client, auth.tenantId, auth.userId,
        'COLLATERAL_CREATED', 'collateral', inserted.rows[0].id,
        { clientId, estimatedValue: data.estimatedValue }
      );
      if (data.location) {
        const location = geolocationCaptureSchema.parse({
          ...data.location,
          subjectType: 'COLLATERAL',
          clientId,
          collateralId: inserted.rows[0].id,
          collectionActionId: undefined,
          loanId: undefined
        });
        await captureGeolocationInTransaction(client, auth, location, {
          assignedOnly: assignedPortfolioOnly(req)
        });
      }
      return inserted.rows[0];
    });
    if (!result) {
      res.status(404).json({ message: 'Cliente o garante no encontrado.' });
      return;
    }
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
};

export const postLoanCollateral: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.loanId);
    const collateralId = uuid.parse(req.params.collateralId);
    const data = collateralLinkSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const loan = await loanForActor(
        client, auth.tenantId, loanId, assignedPortfolioOnly(req), auth.userId, true
      );
      if (!loan) return null;
      const asset = await client.query(
        `SELECT id FROM collateral_assets
         WHERE tenant_id=$1 AND id=$2 AND client_id=$3 AND is_active=true`,
        [auth.tenantId, collateralId, loan.clientId]
      );
      if (!asset.rowCount) return null;
      const link = await client.query(
        `INSERT INTO loan_collateral (
           tenant_id, loan_id, collateral_id, conditions_snapshot,
           required_by_product, linked_by
         ) VALUES ($1,$2,$3,$4::jsonb,$5,$6)
         ON CONFLICT (tenant_id, loan_id, collateral_id)
         DO UPDATE SET is_active=true, archived_at=NULL, archived_by=NULL,
           archive_reason=NULL, conditions_snapshot=EXCLUDED.conditions_snapshot,
           required_by_product=EXCLUDED.required_by_product
         RETURNING id`,
        [
          auth.tenantId, loanId, collateralId,
          JSON.stringify(data.conditions), data.requiredByProduct, auth.userId
        ]
      );
      await audit(
        client, auth.tenantId, auth.userId,
        'LOAN_COLLATERAL_LINKED', 'loan', loanId,
        { collateralId, linkId: link.rows[0].id, conditions: data.conditions }
      );
      await refreshLoanReadiness(client, auth.tenantId, loanId, auth.userId);
      return { id: link.rows[0].id, loanId, collateralId };
    });
    if (!result) {
      res.status(404).json({ message: 'Préstamo o garantía no encontrada.' });
      return;
    }
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
};

async function validateEntity(
  req: Parameters<RequestHandler>[0],
  entity: 'guarantors' | 'collateral_assets',
  entityType: 'guarantor' | 'collateral'
) {
  const auth = authOf(req);
  const id = uuid.parse(req.params.id);
  const data = validationSchema.parse(req.body);
  return repository.withTenant(auth.tenantId, async (client) => {
    const current = await client.query(
      `SELECT id, validation_status AS "validationStatus"
       FROM ${entity}
       WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
      [auth.tenantId, id]
    );
    if (!current.rowCount) return null;
    await client.query(
      `UPDATE ${entity}
       SET validation_status=$3, validation_notes=$4,
           validated_by=$5, validated_at=CURRENT_TIMESTAMP,
           updated_at=CURRENT_TIMESTAMP
       WHERE tenant_id=$1 AND id=$2`,
      [auth.tenantId, id, data.status, data.notes, auth.userId]
    );
    if (entity === 'guarantors') {
      await client.query(
        `UPDATE loan_guarantors
         SET validation_status=$3
         WHERE tenant_id=$1 AND guarantor_id=$2 AND is_active=true`,
        [auth.tenantId, id, data.status]
      );
    }
    const loanIds = await client.query(
      entity === 'guarantors'
        ? `SELECT loan_id FROM loan_guarantors
           WHERE tenant_id=$1 AND guarantor_id=$2 AND is_active=true`
        : `SELECT loan_id FROM loan_collateral
           WHERE tenant_id=$1 AND collateral_id=$2 AND is_active=true`,
      [auth.tenantId, id]
    );
    await audit(
      client, auth.tenantId, auth.userId,
      `${entityType.toUpperCase()}_VALIDATED`, entityType, id,
      { previousStatus: current.rows[0].validationStatus, ...data }
    );
    for (const loan of loanIds.rows) {
      await refreshLoanReadiness(client, auth.tenantId, loan.loan_id, auth.userId);
    }
    return { id, validationStatus: data.status };
  });
}

export const postGuarantorValidation: RequestHandler = async (req, res, next) => {
  try {
    const result = await validateEntity(req, 'guarantors', 'guarantor');
    if (!result) {
      res.status(404).json({ message: 'Garante no encontrado.' });
      return;
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
};

export const postCollateralValidation: RequestHandler = async (req, res, next) => {
  try {
    const result = await validateEntity(req, 'collateral_assets', 'collateral');
    if (!result) {
      res.status(404).json({ message: 'Garantía no encontrada.' });
      return;
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
};

export const postGuaranteeDocument: RequestHandler = async (req, res, next) => {
  let storageKey = '';
  try {
    const auth = authOf(req);
    const metadata = guaranteeDocumentHeadersSchema.parse({
      targetType: req.get('X-Guarantee-Target-Type'),
      targetId: req.get('X-Guarantee-Target-Id'),
      documentType: req.get('X-Document-Type'),
      title: decodeURIComponent(req.get('X-Document-Title') ?? '')
    });
    const file = validateSecureUpload(
      req.body,
      req.get('X-Original-File-Name') ?? '',
      req.get('content-type') ?? ''
    );
    const stored = await storeSecureFile(auth.tenantId, file);
    storageKey = stored.storageKey;
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const table = metadata.targetType === 'GUARANTOR'
        ? 'guarantors'
        : 'collateral_assets';
      const owner = await client.query(
        `SELECT id FROM ${table} WHERE tenant_id=$1 AND id=$2 AND is_active=true`,
        [auth.tenantId, metadata.targetId]
      );
      if (!owner.rowCount) return null;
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
      const version = await client.query(
        `SELECT COALESCE(MAX(version),0)::int+1 AS version
         FROM guarantee_documents
         WHERE tenant_id=$1
           AND ${
             metadata.targetType === 'GUARANTOR'
               ? 'guarantor_id'
               : 'collateral_id'
           }=$2 AND document_type=$3`,
        [auth.tenantId, metadata.targetId, metadata.documentType]
      );
      const document = await client.query(
        `INSERT INTO guarantee_documents (
           tenant_id, guarantor_id, collateral_id, file_id,
           document_type, title, version, created_by
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8
         )
         RETURNING id, version, created_at AS "createdAt"`,
        [
          auth.tenantId,
          metadata.targetType === 'GUARANTOR' ? metadata.targetId : null,
          metadata.targetType === 'COLLATERAL' ? metadata.targetId : null,
          fileResult.rows[0].id, metadata.documentType, metadata.title,
          version.rows[0].version, auth.userId
        ]
      );
      await audit(
        client, auth.tenantId, auth.userId,
        'GUARANTEE_DOCUMENT_UPLOADED', 'guarantee_document',
        document.rows[0].id,
        {
          ...metadata,
          version: version.rows[0].version,
          sha256: file.sha256
        }
      );
      return { ...document.rows[0], ...metadata, sha256: file.sha256 };
    });
    if (!result) {
      await removeStoredFile(storageKey);
      res.status(404).json({ message: 'Garante o garantía no encontrada.' });
      return;
    }
    res.status(201).json(result);
  } catch (error) {
    if (storageKey) await removeStoredFile(storageKey).catch(() => undefined);
    next(error);
  }
};

export const getGuaranteeDocumentContent: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const documentId = uuid.parse(req.params.id);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const file = await client.query(
        `SELECT stored.storage_key AS "storageKey",
                stored.original_name AS "originalName",
                stored.mime_type AS "mimeType"
         FROM guarantee_documents document
         JOIN stored_files stored
           ON stored.tenant_id=document.tenant_id AND stored.id=document.file_id
         WHERE document.tenant_id=$1 AND document.id=$2`,
        [auth.tenantId, documentId]
      );
      if (!file.rowCount) return null;
      await audit(
        client, auth.tenantId, auth.userId,
        req.query.download === '1'
          ? 'GUARANTEE_DOCUMENT_DOWNLOADED'
          : 'GUARANTEE_DOCUMENT_VIEWED',
        'guarantee_document', documentId
      );
      return file.rows[0];
    });
    if (!result) {
      res.status(404).json({ message: 'Documento no encontrado.' });
      return;
    }
    const content = await readStoredFile(result.storageKey);
    res.setHeader('Content-Type', result.mimeType);
    res.setHeader(
      'Content-Disposition',
      `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${
        String(result.originalName).replaceAll('"', '')
      }"`
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(content);
  } catch (error) {
    next(error);
  }
};

export const postGuaranteeDocumentArchive: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const documentId = uuid.parse(req.params.id);
    const { reason } = archiveSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const current = await client.query(
        `SELECT id FROM guarantee_documents
         WHERE tenant_id=$1 AND id=$2 AND is_active=true FOR UPDATE`,
        [auth.tenantId, documentId]
      );
      if (!current.rowCount) return null;
      await client.query(
        `UPDATE guarantee_documents
         SET is_active=false, archived_at=CURRENT_TIMESTAMP,
             archived_by=$3, archive_reason=$4
         WHERE tenant_id=$1 AND id=$2`,
        [auth.tenantId, documentId, auth.userId, reason]
      );
      await audit(
        client, auth.tenantId, auth.userId,
        'GUARANTEE_DOCUMENT_ARCHIVED', 'guarantee_document', documentId,
        { reason }
      );
      return { id: documentId, isActive: false };
    });
    if (!result) {
      res.status(404).json({ message: 'Documento activo no encontrado.' });
      return;
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
};

async function archiveLoanGuaranteeLink(
  req: Parameters<RequestHandler>[0],
  table: 'loan_guarantors' | 'loan_collateral',
  entityType: 'guarantor' | 'collateral'
) {
  const auth = authOf(req);
  const linkId = uuid.parse(req.params.id);
  const { reason } = archiveSchema.parse(req.body);
  return repository.withTenant(auth.tenantId, async (client) => {
    const current = await client.query(
      `SELECT link.id, link.loan_id AS "loanId"
       FROM ${table} link
       JOIN loans loan
         ON loan.tenant_id=link.tenant_id AND loan.id=link.loan_id
       WHERE link.tenant_id=$1 AND link.id=$2 AND link.is_active=true
         AND ($3::boolean=false OR loan.assigned_to=$4)
       FOR UPDATE OF link, loan`,
      [
        auth.tenantId, linkId, assignedPortfolioOnly(req), auth.userId
      ]
    );
    if (!current.rowCount) return null;
    await client.query(
      `UPDATE ${table}
       SET is_active=false, archived_at=CURRENT_TIMESTAMP,
           archived_by=$3, archive_reason=$4
       WHERE tenant_id=$1 AND id=$2`,
      [auth.tenantId, linkId, auth.userId, reason]
    );
    await audit(
      client, auth.tenantId, auth.userId,
      `LOAN_${entityType.toUpperCase()}_ARCHIVED`,
      'loan', current.rows[0].loanId,
      { linkId, reason }
    );
    await refreshLoanReadiness(
      client, auth.tenantId, current.rows[0].loanId, auth.userId
    );
    return { id: linkId, isActive: false };
  });
}

export const postLoanGuarantorArchive: RequestHandler = async (req, res, next) => {
  try {
    const result = await archiveLoanGuaranteeLink(
      req, 'loan_guarantors', 'guarantor'
    );
    if (!result) {
      res.status(404).json({ message: 'Vinculación activa no encontrada.' });
      return;
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
};

export const postLoanCollateralArchive: RequestHandler = async (req, res, next) => {
  try {
    const result = await archiveLoanGuaranteeLink(
      req, 'loan_collateral', 'collateral'
    );
    if (!result) {
      res.status(404).json({ message: 'Vinculación activa no encontrada.' });
      return;
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
};

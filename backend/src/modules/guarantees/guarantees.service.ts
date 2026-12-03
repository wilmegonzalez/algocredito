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
import { clientNameSql } from '../../shared/client-display-name.js';
import { canReadArchivedClients } from '../customers/client-lifecycle.rules.js';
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
  clientGuaranteesQuery,
  guaranteeDocumentHeadersSchema,
  guaranteeObligationsSchema,
  guaranteeOptionsSchema,
  guarantorContactSchema,
  guarantorLinkSchema,
  guarantorSchema,
  companyGuarantorSchema,
  validationSchema
} from './guarantees.schemas.js';

const guaranteeEntities = {
  GUARANTOR: { table: 'guarantors', links: 'loan_guarantors', key: 'guarantor_id',
    label: "concat_ws(' ', entity.first_name, entity.last_name)", detail: 'NULL::text' },
  COLLATERAL: { table: 'collateral_assets', links: 'loan_collateral', key: 'collateral_id',
    label: 'entity.asset_type', detail: 'entity.owner_name' }
} as const;

function entityReadScope(links: string, key: string, includeOwnUnlinked = false): string {
  return `(EXISTS (
    SELECT 1 FROM ${links} link JOIN loans loan
      ON loan.tenant_id=link.tenant_id AND loan.id=link.loan_id
    WHERE link.tenant_id=entity.tenant_id AND link.${key}=entity.id
      AND ($3::boolean=false OR loan.assigned_to=$4)
  ) OR (($3::boolean=false OR customer.assigned_to=$4 ${includeOwnUnlinked ? 'OR entity.created_by=$4' : ''}) AND NOT EXISTS (
    SELECT 1 FROM ${links} link WHERE link.tenant_id=entity.tenant_id AND link.${key}=entity.id
  )))`;
}

// Reutiliza la autoridad de cartera de préstamos y la privacidad de clientes.
// Un cambio global debe poder operar TODOS los préstamos activos afectados.
async function entityForActor(
  client: import('pg').PoolClient,
  req: Parameters<RequestHandler>[0],
  table: 'guarantors' | 'collateral_assets',
  id: string,
  mutation = false,
  lock = false
) {
  const auth = authOf(req);
  const links = table === 'guarantors' ? 'loan_guarantors' : 'loan_collateral';
  const key = table === 'guarantors' ? 'guarantor_id' : 'collateral_id';
  const result = await client.query(
    `SELECT entity.id, entity.validation_status AS "validationStatus",
            entity.is_active AS "isActive"
     FROM ${table} entity
     JOIN clients customer ON customer.tenant_id=entity.tenant_id AND customer.id=entity.client_id
     WHERE entity.tenant_id=$1 AND entity.id=$2
       AND ($5::boolean OR (customer.is_archived=false AND customer.is_anonymized=false))
       AND ${entityReadScope(links, key)}
       AND ($6::boolean=false OR NOT EXISTS (
         SELECT 1 FROM ${links} link
         WHERE link.tenant_id=entity.tenant_id AND link.${key}=entity.id AND link.is_active=true
           AND NOT EXISTS (SELECT 1 FROM loans loan
             WHERE loan.tenant_id=link.tenant_id AND loan.id=link.loan_id
               AND ($3::boolean=false OR loan.assigned_to=$4))
       ))
     ${lock ? 'FOR UPDATE OF entity' : ''}`,
    [auth.tenantId, id, assignedPortfolioOnly(req), auth.userId, canReadArchivedClients(auth.permissions), mutation]
  );
  return result.rows[0] ?? null;
}

async function clientForActor(client: import('pg').PoolClient, req: Parameters<RequestHandler>[0], clientId: string) {
  const auth = authOf(req);
  const result = await client.query(
    `SELECT id FROM clients customer WHERE tenant_id=$1 AND id=$2
       AND ($5::boolean OR (is_archived=false AND is_anonymized=false))
       AND ($3::boolean=false OR assigned_to=$4 OR EXISTS (
         SELECT 1 FROM loans loan WHERE loan.tenant_id=customer.tenant_id
           AND loan.client_id=customer.id AND loan.assigned_to=$4
       ))`,
    [auth.tenantId, clientId, assignedPortfolioOnly(req), auth.userId, canReadArchivedClients(auth.permissions)]
  );
  return result.rows[0] ?? null;
}

async function loanForActor(
  client: import('pg').PoolClient,
  req: Parameters<RequestHandler>[0],
  loanId: string,
  lock = false
) {
  const auth = authOf(req);
  const result = await client.query(
    `SELECT loan.id, loan.client_id AS "clientId", loan.status::text AS status
     FROM loans loan JOIN clients customer ON customer.tenant_id=loan.tenant_id AND customer.id=loan.client_id
     WHERE loan.tenant_id=$1 AND loan.id=$2
       AND ($3::boolean=false OR loan.assigned_to=$4)
       AND ($5::boolean OR (customer.is_archived=false AND customer.is_anonymized=false))
     ${lock ? 'FOR UPDATE OF loan' : ''}`,
    [auth.tenantId, loanId, assignedPortfolioOnly(req), auth.userId, canReadArchivedClients(auth.permissions)]
  );
  return result.rows[0] ?? null;
}

export const getLoanGuarantees: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.loanId);
    const response = await repository.withTenant(auth.tenantId, async (client) => {
      const loan = await loanForActor(
        client, req, loanId
      );
      if (!loan) return null;
      const guarantors = await client.query(
        `SELECT link.id AS "linkId", guarantor.id,
                guarantor.first_name AS "firstName",
                guarantor.last_name AS "lastName",
                guarantor.document_type AS "documentType",
                guarantor.document_number AS "documentNumber",
                guarantor.phone, guarantor.email,
                guarantor.issuing_country AS "issuingCountry", guarantor.address, guarantor.occupation,
                guarantor.validated_at AS "validatedAt", guarantor.validation_notes AS "validationNotes",
                guarantor.monthly_income::float AS "monthlyIncome",
                link.relationship_to_client AS "relationshipToClient",
                link.conditions_snapshot AS conditions,
                link.required_by_product AS "requiredByProduct",
                link.validation_status AS "validationStatus",
                link.is_active AS "isActive", link.linked_at AS "linkedAt",
                link.archived_at AS "archivedAt", link.archive_reason AS "archiveReason"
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
                asset.guarantor_id AS "guarantorId",
                asset.ownership_reference AS "ownershipReference",
                asset.validation_status AS "validationStatus",
                asset.validated_at AS "validatedAt", asset.validation_notes AS "validationNotes",
                link.conditions_snapshot AS conditions,
                link.required_by_product AS "requiredByProduct",
                link.is_active AS "isActive", link.linked_at AS "linkedAt",
                link.archived_at AS "archivedAt", link.archive_reason AS "archiveReason"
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
                document.archived_at AS "archivedAt", document.archive_reason AS "archiveReason",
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

const relatedPageSize = 25;

export const getGuaranteeOptions: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.loanId);
    const { kind, search, page } = guaranteeOptionsSchema.parse(req.query);
    const { table, links, key, label, detail } = guaranteeEntities[kind];
    const response = await repository.withTenant(auth.tenantId, async client => {
      const loan = await loanForActor(client, req, loanId);
      if (!loan) return null;
      const result = await client.query(
        `SELECT entity.id, ${label} AS label, ${detail} AS detail, entity.validation_status AS "validationStatus"
         FROM ${table} entity JOIN clients customer ON customer.tenant_id=entity.tenant_id AND customer.id=entity.client_id
         WHERE entity.tenant_id=$1 AND entity.client_id=$2 AND entity.is_active
           AND ${entityReadScope(links, key, true)}
           AND NOT EXISTS (SELECT 1 FROM ${links} existing
             WHERE existing.tenant_id=$1 AND existing.loan_id=$5 AND existing.${key}=entity.id)
           AND ($6='' OR strpos(lower(concat_ws(' ', ${label}, ${detail})), lower($6))>0)
         ORDER BY lower(${label}), entity.id LIMIT $7 OFFSET $8`,
        [auth.tenantId, loan.clientId, assignedPortfolioOnly(req), auth.userId, loanId, search,
          relatedPageSize + 1, (page - 1) * relatedPageSize]
      );
      return { items: result.rows.slice(0, relatedPageSize), page, hasMore: result.rows.length > relatedPageSize };
    }, { readOnlySnapshot: true });
    if (!response) { res.status(404).json({ message: 'Préstamo no encontrado.' }); return; }
    res.json(response);
  } catch (error) { next(error); }
};

export const getGuaranteeObligations: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.loanId);
    const { kind, targetId, page } = guaranteeObligationsSchema.parse(req.query);
    const { links, key } = guaranteeEntities[kind];
    const response = await repository.withTenant(auth.tenantId, async client => {
      if (!await loanForActor(client, req, loanId)) return null;
      const known = await client.query(
        `SELECT 1 FROM ${links} WHERE tenant_id=$1 AND loan_id=$2 AND ${key}=$3`,
        [auth.tenantId, loanId, targetId]
      );
      if (!known.rowCount) return null;
      const result = await client.query(
        `SELECT loan.id, loan.loan_number AS "loanNumber", loan.status AS status,
                link.is_active AS "isActive", link.linked_at AS "linkedAt", link.archived_at AS "archivedAt"
         FROM ${links} link
         JOIN loans loan ON loan.tenant_id=link.tenant_id AND loan.id=link.loan_id
         JOIN clients customer ON customer.tenant_id=loan.tenant_id AND customer.id=loan.client_id
         WHERE link.tenant_id=$1 AND link.${key}=$2
           AND ($3::boolean=false OR loan.assigned_to=$4)
           AND ($5::boolean OR (customer.is_archived=false AND customer.is_anonymized=false))
         ORDER BY link.is_active DESC, link.linked_at DESC, loan.id LIMIT $6 OFFSET $7`,
        [auth.tenantId, targetId, assignedPortfolioOnly(req), auth.userId, canReadArchivedClients(auth.permissions),
          relatedPageSize + 1, (page - 1) * relatedPageSize]
      );
      return { items: result.rows.slice(0, relatedPageSize), page, hasMore: result.rows.length > relatedPageSize };
    }, { readOnlySnapshot: true });
    if (!response) { res.status(404).json({ message: 'Vínculo de garantía no encontrado.' }); return; }
    res.json(response);
  } catch (error) { next(error); }
};

export const getClientGuarantees: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = uuid.parse(req.params.clientId);
    const { page } = clientGuaranteesQuery.parse(req.query);
    const result = await repository.withTenant(auth.tenantId, async (db) => {
      if (!await clientForActor(db, req, clientId)) return null;
      // Solo se interpolan dos descriptores de catálogo, nunca datos del solicitante.
      const source = Object.entries(guaranteeEntities).map(([kind, { table, links, key, label }]) => {
        const identityMatch = kind === 'GUARANTOR' ? `
          subject.document_number IS NOT NULL AND subject.document_type = entity.document_type
          AND COALESCE(subject.issuing_country, '--') = COALESCE(entity.issuing_country, '--')
          AND upper(regexp_replace(subject.document_number, '[^A-Za-z0-9]', '', 'g')) =
              upper(regexp_replace(entity.document_number, '[^A-Za-z0-9]', '', 'g'))` : 'false';
        return `SELECT link.id, '${kind}' AS kind, ${label} AS label, (${identityMatch}) AS "matchesHolder",
               loan.id AS "loanId", loan.loan_number AS "loanNumber", loan.status AS status,
               link.linked_at AS "linkedAt", (link.is_active AND entity.is_active) AS "isActive"
        FROM ${table} entity
        JOIN clients subject ON subject.tenant_id=entity.tenant_id AND subject.id=$2
        JOIN ${links} link ON link.tenant_id=entity.tenant_id AND link.${key}=entity.id
        JOIN loans loan ON loan.tenant_id=link.tenant_id AND loan.id=link.loan_id
        JOIN clients borrower ON borrower.tenant_id=loan.tenant_id AND borrower.id=loan.client_id
        WHERE entity.tenant_id=$1 AND (entity.client_id=$2 OR (${identityMatch}))
          AND (NOT $3::boolean OR loan.assigned_to=$4)
          AND ($5::boolean OR (NOT borrower.is_archived AND NOT borrower.is_anonymized))`;
      }).join(' UNION ALL ');
      const rows = await db.query(
        `SELECT * FROM (${source}) related
         ORDER BY "isActive" DESC, "linkedAt" DESC, kind, id LIMIT $6 OFFSET $7`,
        [auth.tenantId, clientId, assignedPortfolioOnly(req), auth.userId,
          canReadArchivedClients(auth.permissions), relatedPageSize + 1, (page - 1) * relatedPageSize]
      );
      return { items: rows.rows.slice(0, relatedPageSize), page, hasMore: rows.rows.length > relatedPageSize };
    }, { readOnlySnapshot: true });
    if (!result) { res.status(404).json({ message: 'Cliente no encontrado.' }); return; }
    res.json(result);
  } catch (error) { next(error); }
};

export const patchGuarantorContact: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const id = uuid.parse(req.params.id);
    const data = guarantorContactSchema.parse(req.body);
    const updated = await repository.withTenant(auth.tenantId, async client => {
      const current = await entityForActor(client, req, 'guarantors', id, true, true);
      if (!current?.isActive || !await entityForActor(client, req, 'guarantors', id, true)) return false;
      const result = await client.query(
        `UPDATE guarantors SET phone=$3, email=$4, address=$5, occupation=$6, updated_at=CURRENT_TIMESTAMP
         WHERE tenant_id=$1 AND id=$2
           AND (phone, email, address, occupation) IS DISTINCT FROM ($3::text,$4::text,$5::text,$6::text)`,
        [auth.tenantId, id, data.phone, data.email ?? null, data.address ?? null, data.occupation ?? null]
      );
      if (result.rowCount) await audit(client, auth.tenantId, auth.userId, 'GUARANTOR_CONTACT_UPDATED', 'guarantor', id, {});
      return true;
    });
    if (!updated) { res.status(404).json({ message: 'Garante no encontrado.' }); return; }
    res.json({ id });
  } catch (error) { next(error); }
};

export const postGuarantor: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = uuid.parse(req.params.clientId);
    const data = guarantorSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      if (!await clientForActor(client, req, clientId)) return null;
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

/**
 * K4-B (FC-5): registra a una empresa cliente como garante. Sus datos salen de su propio expediente; la
 * base exige la política K4 habilitada y, para validarla, KYB aprobado y un poder GUARANTEE_GRANT vigente.
 */
export const postCompanyGuarantor: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = uuid.parse(req.params.clientId);
    const data = companyGuarantorSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      if (!await clientForActor(client, req, clientId)) return null;
      const company = (await client.query(
        `SELECT id, ${clientNameSql('c')} AS name, document_number AS rnc, phone, email, address
           FROM clients c WHERE tenant_id = $1 AND id = $2 AND party_type = 'COMPANY'
            AND status = 'ACTIVE' AND NOT is_archived AND NOT is_anonymized`,
        [auth.tenantId, data.companyClientId])).rows[0];
      if (!company) return null;
      const inserted = await client.query(
        `INSERT INTO guarantors (
           tenant_id, client_id, first_name, last_name, document_type, document_number, phone, email, address,
           created_by, party_type, company_client_id, legal_name
         ) VALUES ($1,$2,left($3,80),'','RNC',$4,coalesce($5,''),$6,$7,$8,'COMPANY',$9,$3)
         RETURNING id, legal_name AS "legalName", validation_status AS "validationStatus"`,
        [auth.tenantId, clientId, company.name, company.rnc, company.phone, company.email, company.address, auth.userId, company.id]
      );
      await audit(client, auth.tenantId, auth.userId, 'GUARANTOR_CREATED', 'guarantor', inserted.rows[0].id,
        { clientId, documentType: 'RNC', partyType: 'COMPANY', companyClientId: company.id });
      return inserted.rows[0];
    });
    if (!result) {
      res.status(404).json({ message: 'Cliente o empresa garante no encontrado.' });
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
        client, req, loanId
      );
      if (!loan) return null;
      const guarantor = await client.query(
        `SELECT id, validation_status
         FROM guarantors
         WHERE tenant_id=$1 AND id=$2 AND client_id=$3 AND is_active=true
         FOR UPDATE`,
        [auth.tenantId, guarantorId, loan.clientId]
      );
      if (!guarantor.rowCount) return null;
      // Validación global bloquea primero la persona y después sus préstamos.
      // Mismo orden: copiar el status vigente y evitar invertir estos locks.
      const lockedLoan = await loanForActor(client, req, loanId, true);
      if (!lockedLoan || lockedLoan.clientId !== loan.clientId) return null;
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
      if (!await clientForActor(client, req, clientId)) return null;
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
           estimated_value, owner_name, ownership_reference, created_by, owner_client_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         RETURNING id, asset_type AS "assetType",
                   validation_status AS "validationStatus"`,
        [
          auth.tenantId, clientId, data.guarantorId, data.assetType,
          data.description, data.estimatedValue, data.ownerName,
          data.ownershipReference, auth.userId, data.ownerClientId ?? null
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
        client, req, loanId, true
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
    const current = await entityForActor(client, req, entity, id, true, true);
    if (!current) return null;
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
      { previousStatus: current.validationStatus, ...data }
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
    const table = metadata.targetType === 'GUARANTOR' ? 'guarantors' : 'collateral_assets';
    const accessible = await repository.withTenant(auth.tenantId,
      client => entityForActor(client, req, table, metadata.targetId, true));
    if (!accessible?.isActive) {
      res.status(404).json({ message: 'Garante o garantía no encontrada.' });
      return;
    }
    const stored = await storeSecureFile(auth.tenantId, file);
    storageKey = stored.storageKey;
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      // El lock del destino serializa MAX(version)+1 sin otro repositorio.
      const owner = await entityForActor(client, req, table, metadata.targetId, true, true);
      if (!owner?.isActive) return null;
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
                stored.mime_type AS "mimeType", document.guarantor_id AS "guarantorId",
                document.collateral_id AS "collateralId"
         FROM guarantee_documents document
         JOIN stored_files stored
           ON stored.tenant_id=document.tenant_id AND stored.id=document.file_id
         WHERE document.tenant_id=$1 AND document.id=$2`,
        [auth.tenantId, documentId]
      );
      if (!file.rowCount) return null;
      const row = file.rows[0];
      if (!await entityForActor(client, req, row.guarantorId ? 'guarantors' : 'collateral_assets',
        row.guarantorId ?? row.collateralId)) return null;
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
    res.setHeader('Cache-Control', 'private, no-store');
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
        `SELECT id, guarantor_id AS "guarantorId", collateral_id AS "collateralId" FROM guarantee_documents
         WHERE tenant_id=$1 AND id=$2 AND is_active=true FOR UPDATE`,
        [auth.tenantId, documentId]
      );
      if (!current.rowCount) return null;
      const row = current.rows[0];
      if (!await entityForActor(client, req, row.guarantorId ? 'guarantors' : 'collateral_assets',
        row.guarantorId ?? row.collateralId, true)) return null;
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
       JOIN clients customer ON customer.tenant_id=loan.tenant_id AND customer.id=loan.client_id
       WHERE link.tenant_id=$1 AND link.id=$2 AND link.is_active=true
         AND ($3::boolean=false OR loan.assigned_to=$4)
         AND ($5::boolean OR (customer.is_archived=false AND customer.is_anonymized=false))
       FOR UPDATE OF link, loan`,
      [
        auth.tenantId, linkId, assignedPortfolioOnly(req), auth.userId, canReadArchivedClients(auth.permissions)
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

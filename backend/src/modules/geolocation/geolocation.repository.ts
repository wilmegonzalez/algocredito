import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import type {
  GeolocationCaptureInput,
  GeolocationListInput
} from './geolocation.schemas.js';
import { clientNameSql } from '../../shared/client-display-name.js';

export const geolocationRepository = repository;

export async function settings(client: PoolClient, tenantId: string) {
  await client.query(
    `INSERT INTO tenant_geolocation_settings (tenant_id)
     VALUES ($1)
     ON CONFLICT (tenant_id) DO NOTHING`,
    [tenantId]
  );
  const result = await client.query(
    `SELECT is_enabled AS "isEnabled", purpose,
            retention_days AS "retentionDays",
            warn_accuracy_meters::float AS "warnAccuracyMeters",
            reject_accuracy_meters::float AS "rejectAccuracyMeters",
            require_consent AS "requireConsent",
            map_provider AS "mapProvider",
            geocoding_provider AS "geocodingProvider",
            configured_at AS "configuredAt",
            updated_at AS "updatedAt"
     FROM tenant_geolocation_settings
     WHERE tenant_id = $1`,
    [tenantId]
  );
  return result.rows[0];
}

export async function subjectExists(
  client: PoolClient,
  tenantId: string,
  actorUserId: string,
  assignedOnly: boolean,
  data: Pick<
    GeolocationCaptureInput,
    'subjectType' | 'clientId' | 'loanId' | 'collateralId' | 'collectionActionId'
  >
) {
  const result = await client.query(
    `SELECT client.id
     FROM clients client
     LEFT JOIN loans loan
       ON loan.tenant_id = client.tenant_id
      AND loan.id = $3::uuid
      AND loan.client_id = client.id
     LEFT JOIN collateral_assets collateral
       ON collateral.tenant_id = client.tenant_id
      AND collateral.id = $4::uuid
      AND collateral.client_id = client.id
     LEFT JOIN collection_actions action
       ON action.tenant_id = client.tenant_id
      AND action.id = $5::uuid
      AND action.client_id = client.id
     WHERE client.tenant_id = $1
       AND client.id = $2
       AND (
         $6::text = 'CLIENT'
         OR ($6::text = 'COLLATERAL' AND collateral.id IS NOT NULL)
         OR ($6::text = 'COLLECTION_ACTION' AND action.id IS NOT NULL)
       )
       AND (
         $7::boolean = false
         OR client.assigned_to = $8::uuid
         OR loan.assigned_to = $8::uuid
         OR EXISTS (
           SELECT 1
           FROM loans assigned_loan
           WHERE assigned_loan.tenant_id = client.tenant_id
             AND assigned_loan.client_id = client.id
             AND assigned_loan.assigned_to = $8::uuid
         )
       )`,
    [
      tenantId,
      data.clientId,
      data.loanId ?? null,
      data.collateralId ?? null,
      data.collectionActionId ?? null,
      data.subjectType,
      assignedOnly,
      actorUserId
    ]
  );
  return Boolean(result.rowCount);
}

export async function cleanEvidenceCount(
  client: PoolClient,
  tenantId: string,
  evidenceIds: string[]
): Promise<number> {
  if (!evidenceIds.length) return 0;
  const result = await client.query(
    `SELECT COUNT(*)::int AS count
     FROM stored_files
     WHERE tenant_id = $1
       AND id = ANY($2::uuid[])
       AND malware_scan_status IN ('CLEAN', 'SKIPPED_DEVELOPMENT')`,
    [tenantId, evidenceIds]
  );
  return Number(result.rows[0].count);
}

export async function latestComparableLocation(
  client: PoolClient,
  tenantId: string,
  clientId: string,
  locationType: string,
  locationLabel: string
) {
  const result = await client.query(
    `SELECT latitude::float AS latitude, longitude::float AS longitude,
            captured_at AS "capturedAt"
     FROM geolocation_records
     WHERE tenant_id = $1
       AND client_id = $2
       AND location_type = $3
       AND lower(location_label) = lower($4)
       AND is_current = true
     ORDER BY captured_at DESC
     LIMIT 1`,
    [tenantId, clientId, locationType, locationLabel]
  );
  return result.rows[0] ?? null;
}

export async function existingCurrent(
  client: PoolClient,
  tenantId: string,
  data: GeolocationCaptureInput
) {
  const result = await client.query(
    `SELECT id
     FROM geolocation_records
     WHERE tenant_id = $1
       AND is_current = true
       AND location_type = $2
       AND (
         ($3::text = 'CLIENT' AND subject_type = 'CLIENT' AND client_id = $4
           AND lower(location_label) = lower($7))
         OR
         ($3::text = 'COLLATERAL' AND subject_type = 'COLLATERAL'
           AND collateral_id = $5::uuid)
         OR
         ($3::text = 'COLLECTION_ACTION' AND subject_type = 'COLLECTION_ACTION'
           AND collection_action_id = $6::uuid)
       )
     LIMIT 1`,
    [
      tenantId,
      data.locationType,
      data.subjectType,
      data.clientId,
      data.collateralId ?? null,
      data.collectionActionId ?? null,
      data.locationLabel ?? 'Ubicación'
    ]
  );
  return result.rows[0] ?? null;
}

export async function recordById(
  client: PoolClient,
  tenantId: string,
  id: string,
  assignedOnly: boolean,
  userId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT location.*
     FROM geolocation_records location
     JOIN clients client
       ON client.tenant_id = location.tenant_id
      AND client.id = location.client_id
     WHERE location.tenant_id = $1
       AND location.id = $2
       AND (
         $3::boolean = false
         OR client.assigned_to = $4::uuid
         OR EXISTS (
           SELECT 1
           FROM loans loan
           WHERE loan.tenant_id = location.tenant_id
             AND loan.client_id = location.client_id
             AND loan.assigned_to = $4::uuid
         )
       )
     ${lock ? 'FOR UPDATE OF location' : ''}`,
    [tenantId, id, assignedOnly, userId]
  );
  return result.rows[0] ?? null;
}

export async function insertRecord(
  client: PoolClient,
  tenantId: string,
  userId: string,
  sessionId: string,
  deviceDescription: string | null,
  data: GeolocationCaptureInput,
  riskFlags: string[],
  status: string,
  supersedesId?: string,
  correctionReason?: string
) {
  const result = await client.query(
    `INSERT INTO geolocation_records (
       tenant_id, client_id, loan_id, collateral_id, collection_action_id,
       subject_type, location_type, latitude, longitude, accuracy_meters,
       captured_at, captured_by, auth_session_id, device_description, source,
       written_address, province, municipality, sector, consent_obtained,
       consent_basis, consent_at, observations, evidence, verification_status,
       risk_flags, supersedes_id, correction_reason, offline_id, location_label
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,
       $16,$17,$18,$19,$20,$21,
       CASE WHEN $20::boolean THEN CURRENT_TIMESTAMP ELSE NULL END,
       $22,$23::jsonb,$24,$25::text[],$26,$27,$28,$29
     )
     ON CONFLICT (tenant_id, captured_by, offline_id) DO NOTHING
     RETURNING id, captured_at AS "capturedAt", received_at AS "receivedAt",
               accuracy_meters::float AS "accuracyMeters",
               verification_status AS "verificationStatus", risk_flags AS "riskFlags"`,
    [
      tenantId,
      data.clientId,
      data.loanId ?? null,
      data.collateralId ?? null,
      data.collectionActionId ?? null,
      data.subjectType,
      data.locationType,
      data.latitude,
      data.longitude,
      data.accuracyMeters,
      data.capturedAt,
      userId,
      sessionId,
      deviceDescription,
      data.source,
      data.writtenAddress ?? null,
      data.province ?? null,
      data.municipality ?? null,
      data.sector ?? null,
      data.consentObtained,
      data.consentBasis ?? null,
      data.observations ?? null,
      JSON.stringify(data.evidenceIds),
      status,
      riskFlags,
      supersedesId ?? null,
      correctionReason ?? null,
      data.offlineId ?? null,
      data.locationLabel ?? 'Ubicación'
    ]
  );
  if (result.rowCount) return { ...result.rows[0], replayed: false };
  const replay = await client.query(
    `SELECT id, captured_at AS "capturedAt", received_at AS "receivedAt",
            accuracy_meters::float AS "accuracyMeters",
            verification_status AS "verificationStatus", risk_flags AS "riskFlags"
     FROM geolocation_records
     WHERE tenant_id = $1 AND captured_by = $2 AND offline_id = $3`,
    [tenantId, userId, data.offlineId]
  );
  return { ...replay.rows[0], replayed: true };
}

export async function listRecords(
  client: PoolClient,
  tenantId: string,
  filters: GeolocationListInput,
  assignedOnly: boolean,
  userId: string
) {
  const offset = (filters.page - 1) * filters.limit;
  const result = await client.query(
    `SELECT location.id, location.client_id AS "clientId",
            location.loan_id AS "loanId",
            location.collateral_id AS "collateralId",
            location.collection_action_id AS "collectionActionId",
            location.subject_type AS "subjectType",
            location.location_type AS "locationType",
            location.location_label AS "locationLabel",
            location.latitude::float AS latitude,
            location.longitude::float AS longitude,
            location.accuracy_meters::float AS "accuracyMeters",
            location.captured_at AS "capturedAt",
            location.received_at AS "receivedAt",
            location.source, location.written_address AS "writtenAddress",
            location.province, location.municipality, location.sector,
            location.consent_obtained AS "consentObtained",
            location.verification_status AS "verificationStatus",
            location.risk_flags AS "riskFlags",
            location.is_current AS "isCurrent",
            location.supersedes_id AS "supersedesId",
            ${clientNameSql('client')} AS "clientName",
            loan.loan_number AS "loanNumber",
            user_account.name AS "capturedBy",
            COUNT(*) OVER()::int AS total
     FROM geolocation_records location
     JOIN clients client
       ON client.tenant_id = location.tenant_id
      AND client.id = location.client_id
     LEFT JOIN loans loan
       ON loan.tenant_id = location.tenant_id
      AND loan.id = location.loan_id
     JOIN users user_account ON user_account.id = location.captured_by
     WHERE location.tenant_id = $1
       AND ($2::uuid IS NULL OR location.client_id = $2)
       AND ($3::uuid IS NULL OR location.loan_id = $3)
       AND ($4::text IS NULL OR location.location_type = $4)
       AND ($5::text IS NULL OR location.verification_status = $5)
       AND ($6::text IS NULL OR location.province ILIKE '%' || $6 || '%')
       AND ($7::text IS NULL OR location.municipality ILIKE '%' || $7 || '%')
       AND ($8::text IS NULL OR location.sector ILIKE '%' || $8 || '%')
       AND ($9::boolean = false OR location.is_current = true)
       AND (
         $10::boolean = false
         OR client.assigned_to = $11::uuid
         OR loan.assigned_to = $11::uuid
         OR EXISTS (
           SELECT 1
           FROM loans assigned_loan
           WHERE assigned_loan.tenant_id = location.tenant_id
             AND assigned_loan.client_id = location.client_id
             AND assigned_loan.assigned_to = $11::uuid
         )
       )
     ORDER BY location.captured_at DESC, location.id DESC
     LIMIT $12 OFFSET $13`,
    [
      tenantId,
      filters.clientId ?? null,
      filters.loanId ?? null,
      filters.locationType ?? null,
      filters.verificationStatus ?? null,
      filters.province ?? null,
      filters.municipality ?? null,
      filters.sector ?? null,
      filters.currentOnly,
      assignedOnly,
      userId,
      filters.limit,
      offset
    ]
  );
  const total = Number(result.rows[0]?.total ?? 0);
  return {
    items: result.rows.map(({ total: _total, ...row }) => row),
    pagination: {
      page: filters.page,
      limit: filters.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / filters.limit))
    }
  };
}

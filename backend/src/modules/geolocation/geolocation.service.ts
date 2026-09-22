import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { currentRequestContext } from '../../core/http/request-context.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import {
  assignedPortfolioOnly,
  authOf
} from '../../shared/http/request-helpers.js';
import type { SessionUser } from '../../shared/types.js';
import { audit } from '../../shared/utils.js';
import {
  existingCurrent,
  geolocationRepository as repository,
  cleanEvidenceCount,
  insertRecord,
  latestComparableLocation,
  listRecords,
  recordById,
  settings,
  subjectExists
} from './geolocation.repository.js';
import {
  geolocationCaptureSchema,
  geolocationCorrectionSchema,
  geolocationListSchema,
  geolocationSettingsSchema,
  geolocationVerificationSchema,
  type GeolocationCaptureInput
} from './geolocation.schemas.js';
import { mapProviderFor } from './geolocation-provider.js';

export class GeolocationError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'GeolocationError';
  }
}

export function haversineKilometers(
  first: { latitude: number; longitude: number },
  second: { latitude: number; longitude: number }
): number {
  const radians = (value: number) => value * Math.PI / 180;
  const earthRadius = 6371;
  const latitudeDistance = radians(second.latitude - first.latitude);
  const longitudeDistance = radians(second.longitude - first.longitude);
  const a = Math.sin(latitudeDistance / 2) ** 2
    + Math.cos(radians(first.latitude))
    * Math.cos(radians(second.latitude))
    * Math.sin(longitudeDistance / 2) ** 2;
  return earthRadius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function geolocationAccuracyDecision(
  accuracyMeters: number,
  warnAccuracyMeters: number,
  rejectAccuracyMeters: number
): 'ACCEPTED' | 'WARNING' | 'REJECTED' {
  if (accuracyMeters > rejectAccuracyMeters) return 'REJECTED';
  if (accuracyMeters > warnAccuracyMeters) return 'WARNING';
  return 'ACCEPTED';
}

export function normalizeCaptureTime(
  capturedAt: string,
  source: GeolocationCaptureInput['source'],
  serverNow = Date.now()
): { capturedAt: string; normalizedByServer: boolean } {
  const parsed = Date.parse(capturedAt);
  const outsideBrowserWindow = !Number.isFinite(parsed)
    || parsed > serverNow + 5 * 60 * 1000
    || serverNow - parsed > 24 * 60 * 60 * 1000;
  if (source === 'BROWSER_GEOLOCATION' && outsideBrowserWindow) {
    return {
      capturedAt: new Date(serverNow).toISOString(),
      normalizedByServer: true
    };
  }
  return { capturedAt, normalizedByServer: false };
}

export function normalizeLocationLabel(
  value: string | undefined,
  locationType: GeolocationCaptureInput['locationType']
): string {
  const defaults: Record<GeolocationCaptureInput['locationType'], string> = {
    PRIMARY_ADDRESS: 'Casa',
    WORK_ADDRESS: 'Trabajo',
    GUARANTEE: 'Garantía',
    VEHICLE: 'Vehículo',
    COLLECTION_VISIT: 'Visita de cobranza',
    DOCUMENT_DELIVERY: 'Entrega de documentos',
    IN_PERSON_VERIFICATION: 'Verificación presencial'
  };
  return (value?.trim().replace(/\s+/g, ' ') || defaults[locationType]);
}

export function redactedRecord(record: Record<string, unknown>, exact: boolean) {
  if (exact) return { ...record, coordinatesRestricted: false };
  const latitude = record.latitude == null ? Number.NaN : Number(record.latitude);
  const longitude = record.longitude == null ? Number.NaN : Number(record.longitude);
  return {
    ...record,
    latitude: Number.isFinite(latitude) ? Number(latitude.toFixed(2)) : null,
    longitude: Number.isFinite(longitude) ? Number(longitude.toFixed(2)) : null,
    accuracyMeters: null,
    coordinatesRestricted: true
  };
}

async function validateCapture(
  client: PoolClient,
  auth: SessionUser,
  data: GeolocationCaptureInput,
  assignedOnly: boolean
) {
  const tenantSettings = await settings(client, auth.tenantId);
  if (!tenantSettings.isEnabled) {
    throw new GeolocationError(
      409,
      'GEOLOCATION_DISABLED',
      'La geolocalización está deshabilitada para esta empresa.'
    );
  }
  if (tenantSettings.requireConsent && !data.consentObtained) {
    throw new GeolocationError(
      400,
      'GEOLOCATION_CONSENT_REQUIRED',
      'Debes registrar el consentimiento antes de guardar esta ubicación.'
    );
  }
  if (
    geolocationAccuracyDecision(
      data.accuracyMeters,
      Number(tenantSettings.warnAccuracyMeters),
      Number(tenantSettings.rejectAccuracyMeters)
    ) === 'REJECTED'
  ) {
    throw new GeolocationError(
      422,
      'GEOLOCATION_ACCURACY_REJECTED',
      'La precisión de la ubicación es insuficiente. Intenta nuevamente en un lugar con mejor señal.',
      {
        reportedAccuracyMeters: data.accuracyMeters,
        maximumAccuracyMeters: Number(tenantSettings.rejectAccuracyMeters)
      }
    );
  }
  const capturedAt = new Date(data.capturedAt);
  const ageMilliseconds = Date.now() - capturedAt.getTime();
  const maximumAge = data.source === 'MOBILE_GPS'
    ? 30 * 24 * 60 * 60 * 1000
    : 24 * 60 * 60 * 1000;
  if (
    !Number.isFinite(capturedAt.getTime())
    || ageMilliseconds < -5 * 60 * 1000
    || ageMilliseconds > maximumAge
  ) {
    throw new GeolocationError(
      400,
      'GEOLOCATION_CAPTURE_TIME_INVALID',
      'La fecha de captura no es válida o está fuera del período permitido.'
    );
  }
  if (!await subjectExists(
    client,
    auth.tenantId,
    auth.userId,
    assignedOnly,
    data
  )) {
    throw new GeolocationError(
      404,
      'GEOLOCATION_SUBJECT_NOT_FOUND',
      'No se encontró el recurso o no tienes acceso a su cartera.'
    );
  }
  if (
    data.evidenceIds.length
    && await cleanEvidenceCount(client, auth.tenantId, data.evidenceIds)
      !== data.evidenceIds.length
  ) {
    throw new GeolocationError(
      400,
      'GEOLOCATION_EVIDENCE_INVALID',
      'Una evidencia no pertenece a la empresa o no pasó la validación de seguridad.'
    );
  }
  return tenantSettings;
}

async function riskFlags(
  client: PoolClient,
  auth: SessionUser,
  data: GeolocationCaptureInput,
  warnAccuracyMeters: number
): Promise<string[]> {
  const flags: string[] = [];
  if (data.accuracyMeters > warnAccuracyMeters) flags.push('LOW_ACCURACY');
  const previous = await latestComparableLocation(
    client,
    auth.tenantId,
    data.clientId,
    data.locationType,
    normalizeLocationLabel(data.locationLabel, data.locationType)
  );
  if (previous) {
    const elapsedHours = Math.abs(
      new Date(data.capturedAt).getTime() - new Date(previous.capturedAt).getTime()
    ) / 3_600_000;
    const distance = haversineKilometers(
      { latitude: previous.latitude, longitude: previous.longitude },
      { latitude: data.latitude, longitude: data.longitude }
    );
    if (elapsedHours <= 1 && distance >= 50) flags.push('EXTREME_MOVEMENT');
  }
  return flags;
}

export async function captureGeolocationInTransaction(
  client: PoolClient,
  auth: SessionUser,
  data: GeolocationCaptureInput,
  options: {
    assignedOnly: boolean;
    allowExisting?: boolean;
    supersedesId?: string;
    correctionReason?: string;
  }
) {
  const captureTime = normalizeCaptureTime(data.capturedAt, data.source);
  const effectiveData: GeolocationCaptureInput = {
    ...data,
    capturedAt: captureTime.capturedAt,
    locationLabel: normalizeLocationLabel(data.locationLabel, data.locationType)
  };
  const tenantSettings = await validateCapture(
    client,
    auth,
    effectiveData,
    options.assignedOnly
  );
  if (!options.allowExisting && await existingCurrent(
    client,
    auth.tenantId,
    effectiveData
  )) {
    throw new GeolocationError(
      409,
      'GEOLOCATION_CURRENT_EXISTS',
      'Ya existe una ubicación vigente. Utiliza la opción de corregir para conservar el historial.'
    );
  }
  const flags = await riskFlags(
    client,
    auth,
    effectiveData,
    Number(tenantSettings.warnAccuracyMeters)
  );
  if (captureTime.normalizedByServer) flags.unshift('CAPTURE_TIME_NORMALIZED');
  const requestContext = currentRequestContext();
  const status = effectiveData.subjectType === 'COLLECTION_ACTION'
    ? 'CAPTURED_DURING_VISIT'
    : flags.length
      ? 'REQUIRES_REVIEW'
      : 'RECORDED_BY_USER';
  const inserted = await insertRecord(
    client,
    auth.tenantId,
    auth.userId,
    auth.sessionId,
    requestContext?.userAgent?.slice(0, 500) ?? null,
    effectiveData,
    flags,
    status,
    options.supersedesId,
    options.correctionReason
  );
  if (!inserted.replayed) {
    await audit(
      client,
      auth.tenantId,
      auth.userId,
      options.supersedesId ? 'GEOLOCATION_CORRECTED' : 'GEOLOCATION_CAPTURED',
      'geolocation',
      inserted.id,
      {
        clientId: effectiveData.clientId,
        loanId: effectiveData.loanId ?? null,
        subjectType: effectiveData.subjectType,
        locationType: effectiveData.locationType,
        locationLabel: effectiveData.locationLabel,
        source: effectiveData.source,
        accuracyMeters: effectiveData.accuracyMeters,
        riskFlags: flags,
        consentObtained: effectiveData.consentObtained,
        captureTimeNormalized: captureTime.normalizedByServer,
        supersedesId: options.supersedesId ?? null
      }
    );
  }
  return {
    ...inserted,
    warning: [
      captureTime.normalizedByServer
        ? 'La fecha reportada por el navegador no era confiable; se utilizó la fecha y hora del servidor.'
        : null,
      flags.includes('LOW_ACCURACY')
        ? 'Ubicación guardada con precisión limitada. Requiere revisión.'
        : null
    ].filter(Boolean).join(' ') || null,
    disclaimer: 'La coordenada indica dónde estaba el dispositivo; no demuestra residencia.'
  };
}

export async function getSettings(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, async (client) => {
    const current = await settings(client, auth.tenantId);
    return {
      ...current,
      map: mapProviderFor(current.mapProvider).publicConfiguration()
    };
  });
}

export async function updateSettings(req: Request) {
  const auth = authOf(req);
  const data = geolocationSettingsSchema.parse(req.body);
  return repository.withTenant(auth.tenantId, async (client) => {
    const previous = await settings(client, auth.tenantId);
    const result = await client.query(
      `UPDATE tenant_geolocation_settings
       SET is_enabled = $2, purpose = $3, retention_days = $4,
           warn_accuracy_meters = $5, reject_accuracy_meters = $6,
           require_consent = $7, map_provider = $8,
           geocoding_provider = $9, configured_by = $10,
           configured_at = CURRENT_TIMESTAMP
       WHERE tenant_id = $1
       RETURNING is_enabled AS "isEnabled", purpose,
                 retention_days AS "retentionDays",
                 warn_accuracy_meters::float AS "warnAccuracyMeters",
                 reject_accuracy_meters::float AS "rejectAccuracyMeters",
                 require_consent AS "requireConsent",
                 map_provider AS "mapProvider",
                 geocoding_provider AS "geocodingProvider",
                 configured_at AS "configuredAt", updated_at AS "updatedAt"`,
      [
        auth.tenantId,
        data.isEnabled,
        data.purpose,
        data.retentionDays,
        data.warnAccuracyMeters,
        data.rejectAccuracyMeters,
        data.requireConsent,
        data.mapProvider,
        data.geocodingProvider,
        auth.userId
      ]
    );
    await audit(
      client,
      auth.tenantId,
      auth.userId,
      'GEOLOCATION_SETTINGS_UPDATED',
      'organization',
      auth.tenantId,
      {
        previousValue: previous,
        newValue: data
      }
    );
    return result.rows[0];
  });
}

export async function capture(req: Request) {
  const auth = authOf(req);
  const data = geolocationCaptureSchema.parse(req.body);
  return repository.withTenant(auth.tenantId, (client) =>
    captureGeolocationInTransaction(client, auth, data, {
      assignedOnly: assignedPortfolioOnly(req)
    })
  );
}

export async function correct(req: Request) {
  const auth = authOf(req);
  const recordId = zUuid(req.params.id);
  const parsed = geolocationCorrectionSchema.parse(req.body);
  const data = {
    ...parsed,
    locationLabel: normalizeLocationLabel(
      parsed.locationLabel,
      parsed.locationType
    )
  };
  return repository.withTenant(auth.tenantId, async (client) => {
    const previous = await recordById(
      client,
      auth.tenantId,
      recordId,
      assignedPortfolioOnly(req),
      auth.userId,
      true
    );
    if (!previous) {
      throw new GeolocationError(
        404,
        'GEOLOCATION_NOT_FOUND',
        'No se encontró la ubicación solicitada.'
      );
    }
    if (!previous.is_current) {
      throw new GeolocationError(
        409,
        'GEOLOCATION_NOT_CURRENT',
        'Solo puede corregirse la versión vigente.'
      );
    }
    if (
      previous.client_id !== data.clientId
      || previous.subject_type !== data.subjectType
      || previous.location_type !== data.locationType
      || previous.location_label.toLowerCase()
        !== data.locationLabel.toLowerCase()
      || (previous.collateral_id ?? undefined) !== data.collateralId
      || (previous.collection_action_id ?? undefined) !== data.collectionActionId
    ) {
      throw new GeolocationError(
        400,
        'GEOLOCATION_SUBJECT_MISMATCH',
        'La corrección debe conservar el recurso y tipo de ubicación original.'
      );
    }
    data.locationLabel = previous.location_label;
    await client.query(
      `UPDATE geolocation_records SET is_current = false
       WHERE tenant_id = $1 AND id = $2`,
      [auth.tenantId, recordId]
    );
    return captureGeolocationInTransaction(client, auth, data, {
      // A correction preserves the original display name and identity even
      // when the client sent different casing.
      assignedOnly: assignedPortfolioOnly(req),
      allowExisting: true,
      supersedesId: recordId,
      correctionReason: data.reason
    });
  });
}

export async function verify(req: Request) {
  const auth = authOf(req);
  const recordId = zUuid(req.params.id);
  const data = geolocationVerificationSchema.parse(req.body);
  return repository.withTenant(auth.tenantId, async (client) => {
    const current = await recordById(
      client,
      auth.tenantId,
      recordId,
      false,
      auth.userId,
      true
    );
    if (!current) {
      throw new GeolocationError(
        404,
        'GEOLOCATION_NOT_FOUND',
        'No se encontró la ubicación solicitada.'
      );
    }
    const result = await client.query(
      `UPDATE geolocation_records
       SET verification_status = $3,
           verification_notes = $4,
           verified_by = $5,
           verified_at = CURRENT_TIMESTAMP
       WHERE tenant_id = $1 AND id = $2
       RETURNING id, verification_status AS "verificationStatus",
                 verified_at AS "verifiedAt"`,
      [auth.tenantId, recordId, data.status, data.notes, auth.userId]
    );
    await audit(
      client,
      auth.tenantId,
      auth.userId,
      'GEOLOCATION_REVIEWED',
      'geolocation',
      recordId,
      {
        previousStatus: current.verification_status,
        newStatus: data.status,
        notes: data.notes
      }
    );
    return {
      ...result.rows[0],
      disclaimer: 'La revisión presencial no convierte la coordenada GPS en prueba de residencia.'
    };
  });
}

export async function list(req: Request) {
  const auth = authOf(req);
  const filters = geolocationListSchema.parse(req.query);
  return repository.withTenant(auth.tenantId, async (client) => {
    const tenantSettings = await settings(client, auth.tenantId);
    const result = await listRecords(
      client,
      auth.tenantId,
      filters,
      assignedPortfolioOnly(req),
      auth.userId
    );
    const exact = hasPermission(auth, 'geolocation.exact.view');
    await audit(
      client,
      auth.tenantId,
      auth.userId,
      'GEOLOCATION_RECORDS_VIEWED',
      'geolocation',
      auth.tenantId,
      {
        exactCoordinates: exact,
        resultCount: result.items.length,
        filteredByClient: Boolean(filters.clientId),
        filteredByLoan: Boolean(filters.loanId),
        filteredByLocationType: Boolean(filters.locationType),
        filteredByVerificationStatus: Boolean(filters.verificationStatus),
        filteredByGeographicArea: Boolean(
          filters.province || filters.municipality || filters.sector
        )
      }
    );
    return {
      enabled: tenantSettings.isEnabled,
      purpose: tenantSettings.purpose,
      map: mapProviderFor(tenantSettings.mapProvider).publicConfiguration(),
      coordinatePrecision: exact ? 'EXACT' : 'APPROXIMATE',
      disclaimer: 'La ubicación representa la posición del dispositivo durante la captura.',
      items: result.items.map((record) => redactedRecord(record, exact)),
      pagination: result.pagination
    };
  });
}

function zUuid(value: unknown): string {
  if (
    typeof value !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  ) {
    throw new GeolocationError(400, 'INVALID_ID', 'El identificador no es válido.');
  }
  return value;
}

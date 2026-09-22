import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_TENANT_ROLES } from '../src/core/security/permissions.js';
import {
  geolocationAccuracyDecision,
  haversineKilometers,
  normalizeCaptureTime,
  normalizeLocationLabel,
  redactedRecord
} from '../src/modules/geolocation/geolocation.service.js';
import { mapProviderFor } from '../src/modules/geolocation/geolocation-provider.js';
import {
  geolocationCaptureSchema,
  geolocationSettingsSchema
} from '../src/modules/geolocation/geolocation.schemas.js';
import { collectionActionSchema } from '../src/modules/collections/collections.schemas.js';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = path.resolve(backendRoot, '..', '..');
const backend = (file: string) => readFileSync(path.join(backendRoot, file), 'utf8');
const frontend = (file: string) => readFileSync(
  path.join(workspaceRoot, 'outputs', 'algocredito-frontend', file),
  'utf8'
);
const database = (file: string) => readFileSync(
  path.join(workspaceRoot, 'outputs', 'algocredito-database', file),
  'utf8'
);

const clientId = '7591df90-3d9d-4e72-a853-78e51a0823d5';
const validCapture = {
  subjectType: 'CLIENT',
  clientId,
  locationType: 'PRIMARY_ADDRESS',
  latitude: 18.4861,
  longitude: -69.9312,
  accuracyMeters: 24,
  capturedAt: '2026-07-30T12:00:00-04:00',
  source: 'BROWSER_GEOLOCATION',
  consentObtained: true,
  consentBasis: 'Consentimiento verbal durante la visita',
  evidenceIds: []
} as const;

test('coordinates, subjects and consent are validated before persistence', () => {
  assert.equal(geolocationCaptureSchema.safeParse(validCapture).success, true);
  assert.equal(geolocationCaptureSchema.safeParse({
    ...validCapture,
    latitude: 91
  }).success, false);
  assert.equal(geolocationCaptureSchema.safeParse({
    ...validCapture,
    subjectType: 'COLLATERAL',
    locationType: 'GUARANTEE'
  }).success, false);
  assert.equal(geolocationCaptureSchema.safeParse({
    ...validCapture,
    consentBasis: undefined
  }).success, false);
});

test('tenant precision policy distinguishes accepted, warning and rejected captures', () => {
  assert.equal(geolocationAccuracyDecision(50, 100, 1000), 'ACCEPTED');
  assert.equal(geolocationAccuracyDecision(250, 100, 1000), 'WARNING');
  assert.equal(geolocationAccuracyDecision(1001, 100, 1000), 'REJECTED');
  assert.equal(geolocationSettingsSchema.safeParse({
    isEnabled: true,
    purpose: 'Verificación presencial autorizada.',
    retentionDays: 365,
    warnAccuracyMeters: 500,
    rejectAccuracyMeters: 100,
    requireConsent: true,
    mapProvider: 'NONE',
    geocodingProvider: 'NONE'
  }).success, false);
});

test('browser timestamps outside the accepted window use authoritative server time', () => {
  const serverNow = Date.parse('2026-07-30T18:00:00.000Z');
  const safariRelativeTimestamp = normalizeCaptureTime(
    '1970-01-02T00:00:00.000Z',
    'BROWSER_GEOLOCATION',
    serverNow
  );
  assert.equal(safariRelativeTimestamp.normalizedByServer, true);
  assert.equal(
    safariRelativeTimestamp.capturedAt,
    '2026-07-30T18:00:00.000Z'
  );

  const recentBrowserTimestamp = normalizeCaptureTime(
    '2026-07-30T17:59:30.000Z',
    'BROWSER_GEOLOCATION',
    serverNow
  );
  assert.equal(recentBrowserTimestamp.normalizedByServer, false);

  const oldMobileTimestamp = normalizeCaptureTime(
    '2026-07-01T12:00:00.000Z',
    'MOBILE_GPS',
    serverNow
  );
  assert.equal(oldMobileTimestamp.normalizedByServer, false);
});

test('clients may keep multiple normalized names without weakening location types', () => {
  assert.equal(normalizeLocationLabel('  Segunda   casa  ', 'PRIMARY_ADDRESS'), 'Segunda casa');
  assert.equal(normalizeLocationLabel(undefined, 'PRIMARY_ADDRESS'), 'Casa');
  assert.equal(normalizeLocationLabel(undefined, 'WORK_ADDRESS'), 'Trabajo');
  assert.equal(geolocationCaptureSchema.safeParse({
    ...validCapture,
    locationLabel: 'Segunda casa'
  }).success, true);
  assert.equal(geolocationCaptureSchema.safeParse({
    ...validCapture,
    locationLabel: ' '
  }).success, true);
});

test('external maps require an explicit tenant provider and user click', () => {
  assert.equal(mapProviderFor('NONE').publicConfiguration().enabled, false);
  const osm = mapProviderFor('OPENSTREETMAP').publicConfiguration();
  assert.equal(osm.enabled, true);
  assert.equal(osm.externalLinksEnabled, true);
  const viewer = frontend(
    'src/app/features/geolocation/components/geolocation-viewer.component.html'
  );
  assert.match(viewer, /target="_blank"/);
  assert.match(viewer, /noopener noreferrer/);
  assert.doesNotMatch(viewer, /<iframe/i);
});

test('extreme movement is a risk signal, not a false-GPS assertion', () => {
  const distance = haversineKilometers(
    { latitude: 18.4861, longitude: -69.9312 },
    { latitude: 19.4517, longitude: -70.6970 }
  );
  assert.ok(distance > 100);
  const service = backend('src/modules/geolocation/geolocation.service.ts');
  assert.match(service, /flags\.push\('EXTREME_MOVEMENT'\)/);
  assert.doesNotMatch(service, /GPS falso/i);
});

test('exact coordinates are hidden unless the effective permission allows them', () => {
  const hidden = redactedRecord({
    latitude: 18.486123,
    longitude: -69.931234,
    accuracyMeters: 12
  }, false);
  assert.equal(hidden.latitude, 18.49);
  assert.equal(hidden.longitude, -69.93);
  assert.equal(hidden.accuracyMeters, null);
  assert.equal(hidden.coordinatesRestricted, true);
  const absent = redactedRecord({
    latitude: null,
    longitude: null,
    accuracyMeters: null
  }, false);
  assert.equal(absent.latitude, null);
  assert.equal(absent.longitude, null);

  const exact = redactedRecord({
    latitude: 18.486123,
    longitude: -69.931234,
    accuracyMeters: 12
  }, true);
  assert.equal(exact.latitude, 18.486123);
  assert.equal(exact.coordinatesRestricted, false);
});

test('default roles limit exact access and keep collectors inside assigned portfolios', () => {
  const collector = DEFAULT_TENANT_ROLES.find((role) => role.code === 'COLLECTOR');
  const administrator = DEFAULT_TENANT_ROLES.find((role) => role.code === 'ADMIN');
  assert.ok(collector?.permissions.includes('geolocation.view'));
  assert.ok(collector?.permissions.includes('geolocation.capture'));
  assert.ok(collector?.permissions.includes('portfolio.assigned'));
  assert.equal(collector?.permissions.includes('geolocation.exact.view'), false);
  assert.equal(administrator?.permissions.includes('geolocation.manage'), false);
});

test('migration is disabled by default, versioned, RLS protected and tenant bound', () => {
  const migration = database(
    'algocredito_upgrade_039_secure_geolocation_foundation.sql'
  );
  assert.match(migration, /is_enabled boolean NOT NULL DEFAULT false/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /FOREIGN KEY \(tenant_id, auth_session_id\)/);
  assert.match(migration, /UNIQUE \(tenant_id, captured_by, offline_id\)/);
  assert.match(migration, /VALUES \(39, 'secure_optional_geolocation_foundation'\)/);
  const retention = backend('src/core/database/retention.service.ts');
  assert.match(retention, /purgeExpiredGeolocationRecords/);
  assert.match(retention, /GEOLOCATION_RETENTION_PURGED/);
  assert.match(retention, /supersedes_id = NULL, correction_reason = NULL/);
  assert.doesNotMatch(retention, /DELETE[\s\S]{0,100}CASCADE/i);
  const namedMigration = database(
    'algocredito_upgrade_040_named_geolocation_records.sql'
  );
  assert.match(namedMigration, /location_label varchar\(120\)/);
  assert.match(namedMigration, /geolocation_current_client_label_key/);
  assert.match(namedMigration, /DROP INDEX IF EXISTS geolocation_current_client_type_key/);
  assert.match(namedMigration, /VALUES \(40, 'named_geolocation_records'\)/);
  const sessionRetention = database(
    'algocredito_upgrade_092_geolocation_session_retention.sql'
  );
  assert.match(sessionRetention, /ALTER COLUMN auth_session_id DROP NOT NULL/);
  assert.match(
    sessionRetention,
    /ON DELETE SET NULL \(auth_session_id\)/
  );
  assert.doesNotMatch(sessionRetention, /ON DELETE CASCADE/);
});

test('Angular requests one explicit capture and never enables continuous tracking', () => {
  const component = frontend('src/app/features/geolocation/components/geolocation-capture.component.ts');
  const template = frontend(
    'src/app/features/geolocation/components/geolocation-capture.component.html'
  );
  assert.match(component, /getCurrentPosition/);
  assert.doesNotMatch(component, /watchPosition/);
  // Los avisos al usuario viven en la plantilla del componente.
  assert.match(template, /No se realiza seguimiento continuo/);
  assert.match(template, /No demuestra por sí sola/);
  assert.match(component, /PERMISSION_DENIED/);
});

test('guarantee and collection flows reuse transactional geolocation capture', () => {
  const guarantees = backend('src/modules/guarantees/guarantees.service.ts');
  const collections = backend('src/modules/collections/collections.service.ts');
  assert.match(guarantees, /captureGeolocationInTransaction/);
  assert.match(collections, /captureGeolocationInTransaction/);
  assert.equal(collectionActionSchema.safeParse({
    actionType: 'CALL',
    outcome: 'Contacto realizado',
    evidenceIds: [],
    location: {
      locationType: 'COLLECTION_VISIT',
      latitude: 18.4861,
      longitude: -69.9312,
      accuracyMeters: 20,
      capturedAt: '2026-07-30T12:00:00-04:00',
      source: 'MOBILE_GPS',
      consentObtained: true,
      consentBasis: 'Consentimiento informado',
      evidenceIds: []
    }
  }).success, false);
  assert.doesNotMatch(collections, /metadata:\s*\{[\s\S]{0,120}latitude/);
});

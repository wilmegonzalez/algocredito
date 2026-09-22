import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const backend = new URL('../', import.meta.url);
const database = new URL('../../algocredito-database/', import.meta.url);
const mobile = new URL('../../algocredito-mobile/', import.meta.url);
const source = (path: string, base = backend) =>
  readFileSync(new URL(path, base), 'utf8');

/**
 * El cliente móvil es un proyecto aparte y no viaja en el paquete que se
 * despliega, que lleva solo backend, frontend y base de datos.
 *
 * La comprobación de abajo confronta el backend con el código Dart, así que
 * sin ese código no hay nada que confrontar. No se omite una prueba que
 * falla: se omite una que no tiene sujeto. En el repositorio completo —donde
 * se desarrolla y donde corre la integración continua— el directorio está y
 * la prueba se ejecuta siempre.
 *
 * Se comprueba el directorio, no el archivo: si el proyecto móvil está pero
 * le falta ese archivo, eso sí es un fallo y tiene que verse.
 */
const HAY_PROYECTO_MOVIL = existsSync(new URL('lib/', mobile));

test('push devices and deliveries are tenant isolated and session bound', () => {
  const migration = source('algocredito_upgrade_079_mobile_push.sql', database);
  assert.match(migration, /auth_session_id uuid NOT NULL REFERENCES auth_sessions/);
  assert.match(migration, /token_ciphertext text NOT NULL/);
  assert.doesNotMatch(migration, /\btoken\s+text NOT NULL/);
  assert.match(migration, /ALTER TABLE %I FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /UNIQUE \(notification_id, device_id\)/);
});

test('push registration is mobile-only and delivery rechecks live session', () => {
  const service = source('src/modules/notifications/mobile-push.service.ts');
  const worker = source('src/modules/notifications/notification-worker.service.ts');
  assert.match(service, /auth\.clientType !== 'mobile'/);
  assert.match(service, /encryptPushToken\(body\.token\)/);
  assert.doesNotMatch(service, /console\.(log|error).*token/i);
  assert.match(worker, /session\.revoked_at IS NULL/);
  assert.match(worker, /session\.client_type = 'mobile'/);
  assert.match(worker, /attempts < 8/);
});

test('notification taps are backend-authorized before native deep linking', {
  skip: HAY_PROYECTO_MOVIL
    ? false
    : 'El cliente móvil no está en esta copia; no hay código Dart que revisar.'
}, () => {
  const coordinator = source(
    'lib/features/notifications/application/push_notification_coordinator.dart',
    mobile
  );
  assert.match(coordinator, /markAsRead\(notificationId\)/);
  assert.match(coordinator, /getInitialMessage\(\)/);
  assert.match(coordinator, /onMessageOpenedApp/);
});

test('timeline uses source tables plus a closed audit allowlist', () => {
  const timeline = source('src/modules/timeline/timeline.repository.ts');
  assert.match(timeline, /FROM client_identity_documents/);
  assert.match(timeline, /FROM audit_logs AS log/);
  assert.match(timeline, /log\.action = ANY\(ARRAY\[/);
  assert.match(timeline, /PAYMENT_VOIDED/);
  assert.doesNotMatch(timeline, /SELECT log\.metadata AS detail/);
});

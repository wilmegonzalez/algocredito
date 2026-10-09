import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  NOTIFICATION_HISTORY_LIMIT
} from '../src/modules/notifications/notification-channel.js';

const backendRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
);
const workspaceRoot = path.resolve(backendRoot, '..');
const read = (file: string) =>
  readFileSync(path.join(backendRoot, file), 'utf8');
const migration = readFileSync(
  path.join(
    workspaceRoot, 'database',
    'algocredito_upgrade_075_notification_retention.sql'
  ),
  'utf8'
);

test('la bandeja conserva 100 avisos por persona', () => {
  assert.equal(NOTIFICATION_HISTORY_LIMIT, 100);
  assert.match(migration, /keep_count integer DEFAULT 100/);
  // La poda es por destinatario, no por empresa: cada persona tiene su
  // propia bandeja.
  assert.match(migration, /recipient_user_id = target_user_id/);
  assert.match(migration, /ORDER BY created_at DESC, id DESC/);
  assert.match(migration, /OFFSET GREATEST\(keep_count, 0\)/);
});

test('el envío mantiene el límite sin depender de una tarea aparte', () => {
  const channel = read('src/modules/notifications/notification-channel.ts');
  // La poda es una sola autoridad: `prune_notifications_075`, corregida en la
  // 151 (auditoría 13.4) para no borrar avisos con entregas push
  // pendientes, en proceso o con reintentos.
  assert.match(channel, /await pruneInbox\(client, event\.tenant_id, recipientId\)/);
  assert.match(channel, /SELECT prune_notifications_075\(\$1, \$2, \$3\)/);
  assert.match(channel, /NOTIFICATION_HISTORY_LIMIT/);
  const safe = readFileSync(path.join(workspaceRoot, 'database',
    'algocredito_upgrade_151_notification_prune_push_safe.sql'), 'utf8');
  assert.match(safe, /ORDER BY ranked\.created_at DESC, ranked\.id DESC/);
  assert.match(safe, /delivery\.status IN \('PENDING', 'PROCESSING'\)/);
  assert.match(safe, /delivery\.status = 'FAILED' AND delivery\.attempts < 8/);
  assert.match(safe, /REVOKE ALL ON FUNCTION prune_notifications_075\(uuid, uuid, integer\) FROM PUBLIC/);
  // Se poda a quien acaba de recibir algo, no a toda la empresa.
  assert.match(channel, /for \(const recipientId of recipients\)/);
});

test('la poda no toca nada que no sea la bandeja de avisos', () => {
  // Un aviso es un recordatorio; los pagos, la auditoría y la caja son
  // historial y viven en otras tablas.
  const pruning = migration.slice(
    migration.indexOf('CREATE OR REPLACE FUNCTION prune_notifications_075'),
    migration.indexOf('COMMENT ON FUNCTION prune_notifications_075')
  );
  assert.ok(pruning.length > 0);
  assert.match(pruning, /DELETE FROM notifications/);
  for (const forbidden of [
    'payments', 'audit_logs', 'cash_', 'loans', 'clients',
    'payment_receipts', 'portfolio_officer_history'
  ]) {
    assert.ok(
      !pruning.includes(forbidden),
      `la poda no puede alcanzar ${forbidden}`
    );
  }
});

test('la poda respeta RLS en vez de aparentar saltárselo', () => {
  // `notifications` fuerza RLS: SECURITY DEFINER no lo evitaría y solo daría
  // una falsa sensación de privilegio. Se comprueba la declaración de la
  // función, no los comentarios que explican por qué no lo lleva.
  const declaration = migration.slice(
    migration.indexOf('CREATE OR REPLACE FUNCTION prune_notifications_075'),
    migration.indexOf('AS $$')
  );
  assert.doesNotMatch(declaration, /SECURITY DEFINER/);
  // El recorte inicial corre empresa por empresa, con su contexto puesto.
  assert.match(migration, /set_config\('app\.tenant_id'/);
  assert.match(migration, /FOR organization_record IN SELECT id FROM organizations/);
});

test('la migración 075 es aditiva salvo la poda que se pide', () => {
  assert.match(migration, /CREATE INDEX IF NOT EXISTS notifications_recipient_recent_075/);
  assert.doesNotMatch(migration, /DROP TABLE|DROP COLUMN|TRUNCATE/);
  // El único DELETE permitido es el de la propia bandeja.
  const deletes = migration.match(/DELETE FROM (\w+)/g) ?? [];
  assert.deepEqual([...new Set(deletes)], ['DELETE FROM notifications']);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { InAppNotificationChannel } from '../src/modules/notifications/notification-channel.js';
import { reportData } from '../src/modules/reports/reports.repository.js';

const root = new URL('../', import.meta.url);
const frontend = new URL('../../frontend/src/app/', import.meta.url);
const database = new URL('../../database/', import.meta.url);

function source(path: string, base = root): string {
  return readFileSync(new URL(path, base), 'utf8');
}

test('in-app channel resolves owner, role, assigned and affected recipients without duplicates', async () => {
  let recipients: string[] = [];
  const client = {
    async query(sql: string, params: unknown[]) {
      if (sql.includes('FROM memberships')) {
        return {
          rows: [
            { userId: '11111111-1111-4111-8111-111111111111', roleIds: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'], adminAudience: false, isOwner: true },
            { userId: '22222222-2222-4222-8222-222222222222', roleIds: ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'], adminAudience: true, isOwner: false },
            { userId: '33333333-3333-4333-8333-333333333333', roleIds: ['cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'], adminAudience: false, isOwner: false }
          ]
        };
      }
      if (sql.includes('FROM notification_user_preferences')) {
        return { rows: [] };
      }
      // Recurso del aviso (sucursal y gestor) para filtrar quién puede verlo.
      if (sql.includes('FROM payments payment')) {
        return { rowCount: 1, rows: [{ branchId: null, assignedTo: '33333333-3333-4333-8333-333333333333' }] };
      }
      // La poda que mantiene la bandeja en 100 no forma parte del reparto.
      if (sql.includes('prune_notifications_075')) {
        return { rowCount: 1, rows: [{ removed: 0 }] };
      }
      recipients = params[9] as string[];
      return { rowCount: recipients.length, rows: [] };
    }
  } as unknown as PoolClient;
  const channel = new InAppNotificationChannel();
  const delivered = await channel.deliver(client, {
    id: '99999999-9999-4999-8999-999999999999',
    tenant_id: '88888888-8888-4888-8888-888888888888',
    event_type: 'PAYMENT_RECEIVED',
    actor_user_id: '33333333-3333-4333-8333-333333333333',
    affected_user_id: '22222222-2222-4222-8222-222222222222',
    assigned_user_id: '33333333-3333-4333-8333-333333333333',
    title: 'Pago recibido',
    body: 'Pago confirmado',
    resource_type: 'payment',
    resource_id: '77777777-7777-4777-8777-777777777777',
    action_url: '/pagos',
    metadata: {}
  }, [
    { type: 'OWNER' },
    { type: 'ADMIN' },
    { type: 'ROLE', roleId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
    { type: 'ASSIGNED_COLLECTOR' },
    { type: 'AFFECTED_USER' },
    { type: 'ACTOR' },
    { type: 'USER', userId: '33333333-3333-4333-8333-333333333333' }
  ]);
  assert.equal(delivered, 3);
  assert.deepEqual(new Set(recipients).size, 3);
});

test('optional user preferences suppress delivery but mandatory events override them', async () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  let mandatory = false;
  let inserts = 0;
  const client = {
    async query(sql: string) {
      if (sql.includes('FROM memberships')) {
        return {
          rows: [{
            userId,
            roleIds: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
            adminAudience: false,
            isOwner: true
          }]
        };
      }
      if (sql.includes('FROM notification_user_preferences')) {
        return { rows: [{ userId, enabled: false, mandatory }] };
      }
      // Recurso del aviso (sucursal y gestor) para filtrar quién puede verlo.
      if (sql.includes('FROM loans WHERE')) {
        return { rowCount: 1, rows: [{ branchId: null, assignedTo: null, clientId: null }] };
      }
      // La poda de la bandeja no es un envío: no debe contarse como tal.
      if (sql.includes('prune_notifications_075')) {
        return { rowCount: 1, rows: [{ removed: 0 }] };
      }
      inserts += 1;
      return { rowCount: 1, rows: [] };
    }
  } as unknown as PoolClient;
  const channel = new InAppNotificationChannel();
  const event = {
    id: '99999999-9999-4999-8999-999999999999',
    tenant_id: '88888888-8888-4888-8888-888888888888',
    event_type: 'INSTALLMENT_DUE_SOON',
    actor_user_id: null,
    affected_user_id: null,
    assigned_user_id: null,
    title: 'Cuota próxima',
    body: 'Vence pronto',
    resource_type: 'loan',
    resource_id: '77777777-7777-4777-8777-777777777777',
    action_url: '/prestamos/77777777-7777-4777-8777-777777777777',
    metadata: {}
  };
  assert.equal(
    await channel.deliver(client, event, [{ type: 'OWNER' }]),
    0
  );
  assert.equal(inserts, 0);
  mandatory = true;
  assert.equal(
    await channel.deliver(client, event, [{ type: 'OWNER' }]),
    1
  );
  assert.equal(inserts, 1);
});

test('notification storage enforces tenant isolation and retry deduplication', () => {
  const migration = source('algocredito_upgrade_027_notifications_reports.sql', database);
  assert.match(migration, /UNIQUE \(tenant_id, deduplication_key\)/);
  assert.match(migration, /UNIQUE \(outbox_id, recipient_user_id\)/);
  assert.match(migration, /ALTER TABLE %I FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /'notification_event_settings', 'notification_outbox', 'notifications'/);
  assert.match(migration, /current_setting\(''app\.tenant_id''/);
  assert.match(migration, /notification_event_settings/);
});

test('notification API protects read/open/settings and validates linked resources', () => {
  const routes = source('src/modules/notifications/notifications.routes.ts');
  const service = source('src/modules/notifications/notifications.service.ts');
  const repository = source('src/modules/notifications/notifications.repository.ts');
  assert.match(routes, /allowPermission\('notifications\.view'\)/);
  assert.match(routes, /allowPermission\('notifications\.manage'\)/);
  assert.match(repository, /recipient_user_id = \$2/);
  assert.match(repository, /resourceExistsForUser/);
  assert.match(repository, /assigned_to = \$4/);
  assert.match(service, /grantsPermission\(auth\.permissions, permission\)/);
  assert.match(service, /validateAudienceReferences/);
});

test('financial reports use confirmed operations and company operational dates', () => {
  const repository = source('src/modules/reports/reports.repository.ts');
  const service = source('src/modules/reports/reports.service.ts');
  assert.match(repository, /payment\.status = 'CONFIRMED'/);
  assert.match(repository, /disbursement\.status = 'CONFIRMED'/);
  assert.match(repository, /payment\.operational_date BETWEEN \$8::date AND \$9::date/);
  assert.match(repository, /installment\.due_date < \$10::date/);
  assert.match(repository, /payment\.status = 'VOIDED'/);
  assert.match(service, /DATE_BASIS/);
  assert.match(service, /createReportPdf/);
  assert.match(service, /createReportCsv/);
});

test('every report query binds a contiguous typed parameter set', async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const client = {
    async query(sql: string, params: unknown[]) {
      calls.push({ sql, params });
      if (params.length === 1) {
        return {
          rows: [{ value: { products: [], users: [], clients: [] } }]
        };
      }
      return { rows: [] };
    }
  } as unknown as PoolClient;

  await reportData(
    client,
    '11111111-1111-4111-8111-111111111111',
    {
      from: '2026-07-01',
      to: '2026-07-26',
      productId: '',
      status: '',
      userId: '',
      clientId: '',
      operationalDate: '2026-07-26',
      assignedOnly: false,
      currentUserId: '22222222-2222-4222-8222-222222222222',
      // Con permiso de clientes también corre el ranking de morosos.
      clientsVisible: true
    }
  );

  const reportCalls = calls.filter(({ params }) => params.length === 10);
  assert.equal(reportCalls.length, 8);
  for (const { sql } of reportCalls) {
    const positions = new Set(
      Array.from(sql.matchAll(/\$(\d+)/g), (match) => Number(match[1]))
    );
    assert.deepEqual(
      Array.from({ length: 10 }, (_, index) => positions.has(index + 1)),
      Array(10).fill(true)
    );
  }
});

test('Angular exposes bell, unread counter, secure open flow and report exports', () => {
  // La campana vive en su propio componente, montado por el shell.
  const shell = source('layout/app-shell.component.html', frontend);
  const bell = source(
    'features/notifications/components/notification-bell.component.ts', frontend
  );
  const bellTemplate = source(
    'features/notifications/components/notification-bell.component.html', frontend
  );
  const routes = source('app.routes.ts', frontend);
  const api = source(
    'features/notifications/data-access/notifications-api.service.ts', frontend
  );
  const notifications = source(
    'features/notifications/pages/notifications.page.ts', frontend
  );
  const reports = source('features/reports/pages/reports.page.ts', frontend);
  assert.match(shell, /<app-notification-bell \/>/);
  assert.match(bell, /this\.state\.unreadCount\(\)/);
  assert.match(bell, /openNotification\(item\.id\)/);
  assert.match(bellTemplate, /routerLink="\/notificaciones"/);
  assert.match(routes, /permissionGuard\('notifications\.view'\)/);
  assert.match(routes, /permissionGuard\('reports\.view'\)/);
  assert.match(api, /\/notifications\/\$\{notificationId\}\/open/);
  assert.match(notifications, /notifications\.manage/);
  assert.match(notifications, /markAllNotificationsRead/);
  assert.match(reports, /exportReports\(format/);
  // La base de fechas de cada métrica se muestra en la plantilla.
  assert.match(
    source('features/reports/pages/reports.page.html', frontend),
    /report\.dateBasis/
  );
});

test('notification state loads automatically, coordinates tabs and reconnects safely', () => {
  const state = source(
    'features/notifications/application/notification-state.service.ts', frontend
  );
  const routes = source('app.routes.ts', frontend);
  const bell = source(
    'features/notifications/components/notification-bell.component.ts', frontend
  );
  assert.match(state, /timer\(0, 30_000\)/);
  assert.match(state, /BroadcastChannel/);
  assert.match(state, /exhaustMap/);
  assert.match(state, /algocredito-notification-poll/);
  assert.match(state, /fromEvent\(window, 'online'\)/);
  assert.match(state, /markOneRead/);
  assert.match(state, /markAllRead/);
  assert.match(routes, /configuracion\/notificaciones/);
  assert.match(bell, /NotificationStateService/);
});

test('tenant settings and personal preferences enforce mandatory events', () => {
  const migration = source(
    'algocredito_upgrade_030_notification_preferences.sql',
    database
  );
  const routes = source('src/modules/notifications/notifications.routes.ts');
  const service = source('src/modules/notifications/notifications.service.ts');
  const repository = source(
    'src/modules/notifications/notifications.repository.ts'
  );
  assert.match(migration, /PRIMARY KEY \(tenant_id, user_id, event_type\)/);
  assert.match(migration, /notification_user_preferences.*FORCE ROW LEVEL SECURITY/s);
  assert.match(migration, /is_mandatory = false OR enabled = true/);
  assert.match(migration, /ROLE_PERMISSIONS_CHANGED/);
  assert.match(migration, /PAYMENT_REVERSED/);
  assert.match(routes, /notification-preferences\/:eventType/);
  assert.match(service, /Esta notificación es obligatoria/);
  assert.match(repository, /WHERE tenant_id = \$1 AND event_type = \$2/);
  assert.match(repository, /preference\.user_id = \$2/);
});

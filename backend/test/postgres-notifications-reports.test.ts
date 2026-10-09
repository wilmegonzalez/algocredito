import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import { InAppNotificationChannel } from '../src/modules/notifications/notification-channel.js';
import { enqueueNotificationEvent } from '../src/modules/notifications/notification-events.js';
import {
  listNotifications,
  markAllNotificationsRead,
  unreadCount
} from '../src/modules/notifications/notifications.repository.js';
import { reportData } from '../src/modules/reports/reports.repository.js';
import { makeBusinessOfficer } from './helpers/business-officer.js';

const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const connectionString = process.env.APP_TEST_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://algocredito:algocredito_dev@localhost:5432/algocredito';
const databaseUrl = new URL(connectionString);
const { Pool } = pg;
const useLocalSocket = process.env.APP_TEST_USE_TCP !== '1'
  && ['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname);
const poolOptions = useLocalSocket
  ? {
      host: '/tmp',
      port: Number(databaseUrl.port || 5432),
      database: databaseUrl.pathname.slice(1),
      user: decodeURIComponent(databaseUrl.username),
      password: decodeURIComponent(databaseUrl.password)
    }
  : { connectionString };

async function setTenant(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
}

test('PostgreSQL real validates notification delivery, deduplication, RLS and confirmed report totals', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  const tenantA = randomUUID();
  const policyA = randomUUID();
  const tenantB = randomUUID();
  const ownerA = randomUUID();
  const collectorA = randomUUID();
  const ownerB = randomUUID();
  const ownerRoleA = randomUUID();
  const collectorRoleA = randomUUID();
  const ownerRoleB = randomUUID();
  const customerA = randomUUID();
  const loanA = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  try {
    await client.query(
      `INSERT INTO organizations (id, name, slug, currency, timezone)
       VALUES
         ($1, 'Notificaciones A', $2, 'DOP', 'America/Santo_Domingo'),
         ($3, 'Notificaciones B', $4, 'USD', 'UTC')`,
      [tenantA, `notifications-a-${suffix}`, tenantB, `notifications-b-${suffix}`]
    );
    await client.query(
      `INSERT INTO users (id, name, username, email, password_hash)
       VALUES
         ($1, 'Owner A', $2, $3, 'integration-test'),
         ($4, 'Cobrador A', $5, $6, 'integration-test'),
         ($7, 'Owner B', $8, $9, 'integration-test')`,
      [
        ownerA, `notify-owner-a-${suffix}`, `notify-owner-a-${suffix}@example.test`,
        collectorA, `notify-collector-a-${suffix}`, `notify-collector-a-${suffix}@example.test`,
        ownerB, `notify-owner-b-${suffix}`, `notify-owner-b-${suffix}@example.test`
      ]
    );
    await setTenant(client, tenantA);
    await client.query(
      `INSERT INTO roles
         (id, tenant_id, code, name, permissions, is_system, is_owner)
       VALUES
         ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true),
         -- Como el rol Cobrador real: un aviso sobre un préstamo solo llega a
         -- quien puede ver préstamos (la misma regla que abrirlo).
         ($3,$2,'COLLECTOR','Cobrador',ARRAY['notifications.view','reports.view','loans.view']::text[],true,false)`,
      [ownerRoleA, tenantA, collectorRoleA]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES
         ($1,$2,'OWNER',$3),
         ($1,$4,'COLLECTOR',$5)`,
      [tenantA, ownerA, ownerRoleA, collectorA, collectorRoleA]
    );
    // Recibir cartera exige la función operativa, no el rol Cobrador.
    await makeBusinessOfficer(client, {
      tenantId: tenantA, userId: collectorA, assignedBy: ownerA
    });
    await client.query(
      `INSERT INTO tenant_policy_versions (
         id,tenant_id,version,config,config_hash,change_reason,created_by
       ) VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba',$3)`,
      [policyA, tenantA, ownerA]
    );
    await client.query(
      `UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1`,
      [tenantA, policyA]
    );
    await client.query(
      `INSERT INTO clients (
         id, tenant_id, first_name, last_name, phone, status,
         approval_status, assigned_to, created_by, reviewed_by, reviewed_at,
         policy_version_id, policy_snapshot
       ) VALUES (
         $1,$2,'Cliente','Reporte','8095550101','ACTIVE',
         'APPROVED',$3,$4,$4,CURRENT_TIMESTAMP,
         (SELECT current_policy_version_id FROM organizations WHERE id=$2), '{}'::jsonb
       )`,
      [customerA, tenantA, collectorA, ownerA]
    );
    await client.query(
      `INSERT INTO loans (
         id,tenant_id,client_id,loan_number,currency,principal,
         annual_interest_rate,installment_count,frequency,
         planned_first_payment_date,total_interest,total_payable,
         status,assigned_to,created_by,policy_version_id,policy_snapshot
       ) VALUES (
         $1,$2,$3,$4,'DOP',100,12,1,'MONTHLY',
         DATE '2026-07-20',10,110,'ACTIVE',$5,$6,
         (SELECT current_policy_version_id FROM organizations WHERE id=$2), '{}'::jsonb
       )`,
      [loanA, tenantA, customerA, `PRE-N-${suffix}`, collectorA, ownerA]
    );
    await client.query(
      `INSERT INTO loan_disbursements (
         tenant_id,loan_id,idempotency_key,request_hash,operational_date,
         disbursed_by,status
       ) VALUES ($1,$2,$3,repeat('a',64),DATE '2026-07-01',$4,'CONFIRMED')`,
      [tenantA, loanA, randomUUID(), ownerA]
    );
    await client.query(
      `INSERT INTO installments (
         tenant_id,loan_id,installment_number,due_date,principal_amount,
         interest_amount,total_amount,paid_amount,balance_after,status
       ) VALUES (
         $1,$2,1,DATE '2026-07-20',100,10,110,30,0,'PARTIAL'
       )`,
      [tenantA, loanA]
    );
    await client.query(
      `INSERT INTO payments (
         tenant_id,loan_id,receipt_number,amount,payment_date,method,
         received_by,payment_type,currency,idempotency_key,request_fingerprint,
         status,classification,operational_date,balance_before,balance_after,
         recorded_by,payment_channel,cash_link_status,synchronized_at,
         voided_at,voided_by,void_reason
       ) VALUES
         ($1,$2,$3,30,CURRENT_TIMESTAMP,'CASH',$4,'INSTALLMENT','DOP',$5,repeat('b',64),
          'CONFIRMED','INSTALLMENT_PARTIAL',DATE '2026-07-25',110,80,
          $4,'IN_PERSON','DIRECT_OWNER',CURRENT_TIMESTAMP,NULL,NULL,NULL),
         -- El reverso se anula dentro del período del reporte: el informe
         -- agrupa por fecha de anulación, no por fecha del pago, así que
         -- CURRENT_TIMESTAMP lo dejaría fuera del rango consultado.
         ($1,$2,$6,70,CURRENT_TIMESTAMP,'CASH',$4,'INSTALLMENT','DOP',$7,repeat('c',64),
          'VOIDED','INSTALLMENT_REGULAR',DATE '2026-07-25',80,10,
          $4,'IN_PERSON','DIRECT_OWNER',CURRENT_TIMESTAMP,
          TIMESTAMPTZ '2026-07-26 14:00:00-04',$8,'Prueba')`,
      [
        tenantA, loanA, `REC-C-${suffix}`, collectorA, randomUUID(),
        `REC-V-${suffix}`, randomUUID(), ownerA
      ]
    );

    const dedupeKey = `payment-received:${loanA}:${suffix}`;
    const event = {
      tenantId: tenantA,
      eventType: 'PAYMENT_RECEIVED' as const,
      aggregateType: 'payment',
      aggregateId: loanA,
      actorUserId: collectorA,
      assignedUserId: collectorA,
      title: 'Pago recibido',
      body: 'Se registró un pago confirmado.',
      resourceType: 'loan',
      resourceId: loanA,
      actionUrl: `/prestamos/${loanA}`,
      deduplicationKey: dedupeKey
    };
    await enqueueNotificationEvent(client, event);
    await enqueueNotificationEvent(client, event);
    const outbox = await client.query(
      `SELECT * FROM notification_outbox
       WHERE tenant_id=$1 AND deduplication_key=$2`,
      [tenantA, dedupeKey]
    );
    assert.equal(outbox.rowCount, 1, 'a retry must not duplicate the event');

    const channel = new InAppNotificationChannel();
    const delivered = await channel.deliver(
      client,
      outbox.rows[0],
      [{ type: 'OWNER' }, { type: 'ASSIGNED_COLLECTOR' }]
    );
    assert.equal(delivered, 2);
    assert.equal(
      await channel.deliver(
        client,
        outbox.rows[0],
        [{ type: 'OWNER' }, { type: 'ASSIGNED_COLLECTOR' }]
      ),
      0,
      'a retry must not duplicate recipients'
    );
    assert.equal((await unreadCount(client, tenantA, ownerA)).count, 1);
    assert.equal((await listNotifications(client, tenantA, ownerA, 1, 20, false)).items.length, 1);
    assert.equal(await markAllNotificationsRead(client, tenantA, ownerA), 1);
    assert.equal((await unreadCount(client, tenantA, ownerA)).count, 0);

    const report = await reportData(client, tenantA, {
      from: '2026-07-01',
      to: '2026-07-31',
      productId: undefined,
      status: '',
      userId: undefined,
      clientId: undefined,
      operationalDate: '2026-07-26',
      assignedOnly: false,
      currentUserId: ownerA
    });
    assert.equal(report.collections[0].collections, '30.00');
    // El flujo de caja mezcla entradas (pagos) y salidas (desembolsos)
    // ordenadas por fecha, así que cada día se busca por su fecha: el
    // desembolso del 1 de julio precede al cobro del 25.
    const disbursementDay = report.cashFlow.find(
      (item) => item.date === '2026-07-01'
    );
    assert.ok(disbursementDay, 'el desembolso aparece en el flujo de caja.');
    assert.equal(disbursementDay.inflow, '0.00');
    assert.equal(disbursementDay.outflow, '100.00');
    const collectionDay = report.cashFlow.find(
      (item) => item.date === '2026-07-25'
    );
    assert.ok(collectionDay, 'el cobro aparece en el flujo de caja.');
    assert.equal(collectionDay.inflow, '30.00');
    assert.equal(report.reversals[0].amount, '70.00');
    assert.equal(report.portfolio[0].overduePortfolio, '80.00');
    assert.ok(report.collectors.some((item) =>
      item.id === collectorA && item.collected === '30.00'
    ));

    await setTenant(client, tenantB);
    await client.query(
      `INSERT INTO roles
         (id,tenant_id,code,name,permissions,is_system,is_owner)
       VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
      [ownerRoleB, tenantB]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES ($1,$2,'OWNER',$3)`,
      [tenantB, ownerB, ownerRoleB]
    );
    assert.equal(
      (await client.query(
        `SELECT id FROM notifications WHERE tenant_id=$1`,
        [tenantA]
      )).rowCount,
      0,
      'forced RLS must hide notifications from another tenant'
    );
    assert.equal(
      (await client.query(
        `SELECT id FROM notification_outbox WHERE tenant_id=$1`,
        [tenantA]
      )).rowCount,
      0,
      'forced RLS must hide outbox events from another tenant'
    );
  } finally {
    await setTenant(client, tenantA).catch(() => undefined);
    await client.query(
      `DELETE FROM organizations WHERE id=ANY($1::uuid[])`,
      [[tenantA, tenantB]]
    ).catch(() => undefined);
    await client.query(
      `DELETE FROM users WHERE id=ANY($1::uuid[])`,
      [[ownerA, collectorA, ownerB]]
    ).catch(() => undefined);
    client.release();
    await pool.end();
  }
});

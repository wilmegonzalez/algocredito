// Solo clúster desechable: una empresa con el destinatario provisional ya guardado.
import { seedCashTenant } from '../helpers/cash-fixture.js';

if (process.env.APP_TEST_DISPOSABLE_DATABASE !== '1') throw new Error('Solo en base desechable.');
const { pool } = await import('../../src/core/database/database.js');
if (process.argv[2] === 'worker-before-upgrade') {
  const { processClientCommunications } = await import('../../src/modules/communications/communications.worker.js');
  const sent = await processClientCommunications({ send: async () => { throw new Error('no debe enviar'); } });
  if (sent !== 0) throw new Error('el worker envió sobre una base sin 186');
  await pool.end();
  process.exit(0);
}
const client = await pool.connect();
try {
  const f = await seedCashTenant(client, { label: 'Comunicaciones 185' });
  await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
  await client.query(
    `INSERT INTO notification_event_settings (tenant_id,event_type,enabled,is_mandatory,advance_days,audiences)
     VALUES ($1,'PAYMENT_RECEIVED',true,false,0,'[{"type":"OWNER"},{"type":"CLIENT_EMAIL"}]'::jsonb)
     ON CONFLICT (tenant_id,event_type) DO UPDATE SET audiences=EXCLUDED.audiences,enabled=true`, [f.tenantId]);
  await client.query(
    `INSERT INTO notification_outbox (tenant_id,event_type,aggregate_type,title,body,deduplication_key)
     VALUES ($1,'PAYMENT_RECEIVED','client_payment_email','Comprobante al cliente','Correo',$2)`,
    [f.tenantId, `legacy:${f.tenantId}`]);
  console.log(f.tenantId);
} finally {
  client.release();
  await pool.end();
}

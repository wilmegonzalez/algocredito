// Solo clúster desechable: una empresa con datos de Caja sobre 186, para comprobar que 187 no los toca.
import { seedCashTenant } from '../helpers/cash-fixture.js';

if (process.env.APP_TEST_DISPOSABLE_DATABASE !== '1') throw new Error('Solo en base desechable.');
const { pool } = await import('../../src/core/database/database.js');
const client = await pool.connect();
try {
  const f = await seedCashTenant(client, { label: 'Cierres 186' });
  console.log(f.tenantId);
} finally {
  client.release();
  await pool.end();
}

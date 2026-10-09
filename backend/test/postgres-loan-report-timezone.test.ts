import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { purgeTenant } from './helpers/purge-tenant.js';

/*
 * REP-10 — el filtro de fechas de los reportes de préstamos usa el día local
 * de la empresa, no la zona horaria de la sesión de PostgreSQL.
 *
 * `loans.created_at` es timestamptz. Compararlo con `$2::date` convierte la
 * fecha en la medianoche de la zona de la sesión: el mismo filtro devolvía
 * otra población según cómo estuviera configurado el servidor. La prueba
 * ejecuta la misma consulta bajo varias zonas de sesión.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: REP-10 — fechas de préstamos en el día local de la empresa', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const reports = await import('../src/modules/reports/reports.repository.js');

  const ownerId = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  const santo = randomUUID();   // America/Santo_Domingo, sin horario de verano
  const york = randomUUID();    // America/New_York, fin del horario de verano el 2026-11-01
  const ids: Record<string, string> = {};

  const setup = await pool.connect();
  try {
    await setup.query(
      `INSERT INTO users (id, name, username, email, password_hash)
       VALUES ($1,'Propietario',$2,$3,'integration-test')`,
      [ownerId, `owner-${suffix}`, `owner-${suffix}@example.test`]
    );
    for (const [tenant, timezone, slug] of [[santo, 'America/Santo_Domingo', 'sd'], [york, 'America/New_York', 'ny']]) {
      await setup.query(
        `INSERT INTO organizations (id, name, slug, currency, timezone)
         VALUES ($1,'Fechas REP-10',$2,'DOP',$3)`,
        [tenant, `rep10-${slug}-${suffix}`, timezone]
      );
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenant]);
      const roleId = randomUUID();
      await setup.query(
        `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
         VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
        [roleId, tenant]
      );
      await setup.query(
        `INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1,$2,'OWNER',$3)`,
        [tenant, ownerId, roleId]
      );
      const policyId = randomUUID();
      await setup.query(
        `INSERT INTO tenant_policy_versions (id, tenant_id, version, config, config_hash, change_reason, created_by)
         VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba',$3)`,
        [policyId, tenant, ownerId]
      );
      await setup.query('UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1', [tenant, policyId]);
      const clientId = randomUUID();
      await setup.query(
        `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, status,
           approval_status, reviewed_by, reviewed_at, policy_version_id, policy_snapshot)
         VALUES ($1,$2,'Inés','Paredes','8095550110',$3,'ACTIVE','APPROVED',$3,CURRENT_TIMESTAMP,$4,'{}'::jsonb)`,
        [clientId, tenant, ownerId, policyId]
      );
      const instants: Array<[string, string]> = tenant === santo
        ? [['SD_BEFORE', '2026-09-30 23:30-04'], ['SD_START', '2026-10-01 00:30-04'],
            ['SD_END', '2026-10-01 23:30-04'], ['SD_AFTER', '2026-10-02 00:30-04']]
        : [['NY_BEFORE', '2026-10-31 23:30-04'], ['NY_START', '2026-11-01 00:30-04'],
            ['NY_END', '2026-11-01 23:30-05'], ['NY_AFTER', '2026-11-02 00:30-05']];
      for (const [key, instant] of instants) {
        const id = randomUUID();
        ids[key] = id;
        await setup.query(
          `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal,
             annual_interest_rate, installment_count, frequency, planned_first_payment_date,
             total_interest, total_payable, status, created_by, policy_version_id,
             policy_snapshot, created_at)
           VALUES ($1,$2,$3,$4,'DOP',1000,12,1,'MONTHLY',DATE '2026-12-10',150,1150,'DISBURSED',$5,$6,
                   '{}'::jsonb,$7::timestamptz)`,
          [id, tenant, clientId, `R10-${key}-${suffix}`, ownerId, policyId, instant]
        );
      }
    }
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      await purgeTenant(cleanup, santo);
      await purgeTenant(cleanup, york);
      await cleanup.query('DELETE FROM users WHERE id=$1', [ownerId]);
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  const sessionZones = ['UTC', 'America/Santo_Domingo', 'America/New_York', 'Asia/Tokyo'];
  const keysOf = (rows: Array<Record<string, unknown>>) => Object.entries(ids)
    .filter(([, id]) => rows.some((row) => row.loanId === id))
    .map(([key]) => key).sort();

  /** El reporte detallado bajo una zona de sesión dada (solo esta transacción). */
  const detailed = (tenant: string, zone: string, code: string, from: string, to: string) =>
    withTenant(tenant, async (client) => {
      await client.query(`SELECT set_config('TimeZone', $1, true)`, [zone]);
      return reports.detailedReportData(client, tenant, {
        from, to, productId: '', status: '', userId: '', clientId: '', branchId: '', search: '',
        operationalDate: to, assignedOnly: false, currentUserId: ownerId
      }, code as never, 1, 50);
    });

  await t.test('LOANS: el día local del tenant, igual bajo cualquier zona de sesión', async () => {
    for (const zone of sessionZones) {
      const report = await detailed(santo, zone, 'LOANS', '2026-10-01', '2026-10-01');
      assert.deepEqual(keysOf(report.rows), ['SD_END', 'SD_START'], `sesión ${zone}`);
      assert.equal(report.total, 2, `conteo, sesión ${zone}`);
      assert.deepEqual(report.summary.filter((item) => item.type === 'money').map((item) => item.value),
        ['2300.00'], `total, sesión ${zone}`);
    }
  });

  await t.test('LOANS con cambio de horario (día de 25 horas en Nueva York)', async () => {
    for (const zone of sessionZones) {
      const report = await detailed(york, zone, 'LOANS', '2026-11-01', '2026-11-01');
      assert.deepEqual(keysOf(report.rows), ['NY_END', 'NY_START'], `sesión ${zone}`);
    }
  });

  await t.test('cartera (sin filtro de fecha): la misma población bajo cualquier zona de sesión', async () => {
    for (const zone of sessionZones) {
      const report = await detailed(santo, zone, 'PORTFOLIO', '2026-10-01', '2026-10-01');
      assert.deepEqual(keysOf(report.rows), ['SD_AFTER', 'SD_BEFORE', 'SD_END', 'SD_START'], `sesión ${zone}`);
    }
  });

  await t.test('resumen general: préstamos por estado con el mismo corte local', async () => {
    for (const zone of sessionZones) {
      const overview = await withTenant(santo, async (client) => {
        await client.query(`SELECT set_config('TimeZone', $1, true)`, [zone]);
        return reports.reportData(client, santo, {
          from: '2026-09-01', to: '2026-10-01', productId: undefined, status: '', userId: undefined,
          clientId: undefined, operationalDate: '2026-10-01', assignedOnly: false, currentUserId: ownerId
        } as never);
      });
      const disbursed = overview.loansByStatus.find((row: { status: string }) => row.status === 'DISBURSED');
      assert.equal(disbursed?.count, 3, `sesión ${zone}`);
    }
  });
});

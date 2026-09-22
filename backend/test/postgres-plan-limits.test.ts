import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import { evaluatePlanResource } from '../src/modules/subscriptions/plan-limits.repository.js';
import { purgeTenant } from './helpers/purge-tenant.js';

/*
 * Los límites de la prueba, contra PostgreSQL real.
 *
 * Contar filas y comparar con un número es lo fácil; lo que no se puede
 * simular es que dos altas simultáneas lean ambas «4 de 5». Por eso el
 * caso importante de este archivo es el de concurrencia.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const connectionString = process.env.APP_TEST_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://algocredito:algocredito_dev@localhost:5432/algocredito';
const { Pool } = pg;
const databaseUrl = new URL(connectionString);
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

test('PostgreSQL: los cupos del período de prueba', { skip: !enabled }, async (t) => {
  const pool = new Pool({ ...poolOptions, max: 6 });
  const setup = await pool.connect();
  const suffix = randomUUID().slice(0, 8);
  const tenantId = randomUUID();
  const userId = randomUUID();
  const roleId = randomUUID();

  try {
    await setup.query(
      `INSERT INTO organizations (id, name, slug, currency, timezone)
       VALUES ($1, 'Cupos de prueba', $2, 'DOP', 'America/Santo_Domingo')`,
      [tenantId, `trial-limits-${suffix}`]
    );
    await setup.query(
      `INSERT INTO users (id, name, username, email, password_hash)
       VALUES ($1, 'Owner', $2, $3, 'integration-test')`,
      [userId, `trial-limits-${suffix}`, `trial-limits-${suffix}@example.test`]
    );
    await setTenant(setup, tenantId);
    await setup.query(
      `INSERT INTO roles
         (id, tenant_id, code, name, permissions, is_system, is_owner)
       VALUES ($1, $2, 'OWNER', 'Propietario', ARRAY['*']::text[], true, true)`,
      [roleId, tenantId]
    );
    await setup.query(
      `INSERT INTO memberships (id, tenant_id, user_id, role, role_id)
       VALUES ($1, $2, $3, 'OWNER', $4)`,
      [randomUUID(), tenantId, userId, roleId]
    );
    await setup.query(
      `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
       SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '7 days'
       FROM plans WHERE code = 'TRIAL'`,
      [tenantId]
    );
    await setup.query(
      `INSERT INTO tenant_policy_versions (
         id, tenant_id, version, config, config_hash, change_reason, created_by
       ) VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba',$3)`,
      [randomUUID(), tenantId, userId]
    );
    await setup.query(
      `UPDATE organizations SET current_policy_version_id = (
         SELECT id FROM tenant_policy_versions WHERE tenant_id = $1
       ) WHERE id = $1`,
      [tenantId]
    );

    async function crearClientes(cantidad: number): Promise<void> {
      for (let indice = 0; indice < cantidad; indice += 1) {
        await setup.query(
          `INSERT INTO clients (
             id, tenant_id, document_type, document_number,
             policy_version_id, policy_snapshot,
             first_name, last_name, phone,
             created_by, reviewed_by, reviewed_at, approval_status, status
           ) VALUES (
             $1, $2, 'CEDULA', $3,
             (SELECT current_policy_version_id FROM organizations WHERE id=$2),
             '{}'::jsonb, 'Cliente', $4, '8095550101',
             $5, $5, CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE'
           )`,
          [
            randomUUID(), tenantId, randomUUID(),
            `Numero ${indice}`, userId
          ]
        );
      }
    }

    await t.test('la migración deja los límites pedidos por defecto', async () => {
      const fila = await setup.query(
        `SELECT trial_loan_limit AS prestamos, trial_client_limit AS clientes,
                trial_branch_limit AS sucursales, trial_user_limit AS usuarios
           FROM subscriptions WHERE tenant_id = $1`,
        [tenantId]
      );
      assert.deepEqual(fila.rows[0], {
        prestamos: 5, clientes: 5, sucursales: 1, usuarios: 1
      });
    });

    await t.test('el cliente sexto no cabe', async () => {
      await crearClientes(4);
      const conCuatro = await evaluatePlanResource(setup, tenantId, 'CLIENTS');
      assert.equal(conCuatro.allowed, true, 'con 4 todavía cabe uno');
      await crearClientes(1);
      const conCinco = await evaluatePlanResource(setup, tenantId, 'CLIENTS');
      assert.equal(conCinco.allowed, false);
      assert.equal(conCinco.used, 5);
      assert.equal(conCinco.limit, 5);
    });

    await t.test('la sucursal principal agota el cupo de sucursales', async () => {
      /*
       * La sucursal principal la crea el disparador `create_main_branch_for_
       * tenant_044` al nacer la empresa. Con una sola de cupo, la prueba se
       * queda sin sitio para una segunda desde el primer día, que es lo que
       * se pidió: una única sucursal.
       */
      const existentes = await setup.query(
        `SELECT COUNT(*)::int AS total FROM branches
          WHERE tenant_id = $1 AND archived_at IS NULL`,
        [tenantId]
      );
      assert.equal(existentes.rows[0].total, 1, 'la empresa nace con su principal');
      const decision = await evaluatePlanResource(setup, tenantId, 'BRANCHES');
      assert.equal(decision.allowed, false);
      assert.equal(decision.used, 1);
      assert.equal(decision.limit, 1);
    });

    await t.test('el propietario ocupa el único acceso', async () => {
      const decision = await evaluatePlanResource(setup, tenantId, 'USERS');
      assert.equal(decision.allowed, false);
      assert.equal(decision.used, 1);
      assert.equal(decision.limit, 1);
    });

    await t.test('una sucursal archivada no ocupa cupo', async () => {
      /*
       * Se cuenta lo que está en pie, no lo que existió: archivar una
       * sucursal cerrada debe devolver el sitio. La principal no se puede
       * archivar, así que la segunda se inserta directamente aquí para
       * comprobar solo el recuento.
       */
      const archivada = randomUUID();
      await setup.query(
        `INSERT INTO branches (
           id, tenant_id, code, name, is_main, status, archived_at,
           timezone, created_by
         ) VALUES (
           $1, $2, $3, 'Cerrada', false, 'ARCHIVED', CURRENT_TIMESTAMP,
           'America/Santo_Domingo', $4
         )`,
        [archivada, tenantId, `CERR${suffix.toUpperCase()}`, userId]
      );
      const decision = await evaluatePlanResource(setup, tenantId, 'BRANCHES');
      assert.equal(decision.used, 1, 'la archivada no cuenta');
      await setup.query('DELETE FROM branches WHERE id = $1', [archivada]);
    });

    await t.test('al contratar un plan aplican sus cupos, no los de prueba', async () => {
      await setup.query(
        `UPDATE subscriptions
            SET status = 'ACTIVE',
                plan_id = (SELECT id FROM plans WHERE code = 'ESSENTIAL'),
                current_period_ends_at = CURRENT_TIMESTAMP + interval '30 days'
          WHERE tenant_id = $1`,
        [tenantId]
      );
      const clientes = await evaluatePlanResource(setup, tenantId, 'CLIENTS');
      const sucursales = await evaluatePlanResource(setup, tenantId, 'BRANCHES');
      const usuarios = await evaluatePlanResource(setup, tenantId, 'USERS');
      assert.deepEqual(
        { allowed: clientes.allowed, limit: clientes.limit },
        { allowed: true, limit: 500 }
      );
      assert.deepEqual(
        { allowed: sucursales.allowed, limit: sucursales.limit },
        { allowed: false, limit: 1 }
      );
      assert.deepEqual(
        { allowed: usuarios.allowed, limit: usuarios.limit },
        { allowed: true, limit: 2 }
      );
      await setup.query(
        `UPDATE subscriptions SET status = 'TRIALING' WHERE tenant_id = $1`,
        [tenantId]
      );
    });

    await t.test(
      'dos altas simultáneas no se reparten el mismo último cupo',
      async () => {
        /*
         * Es el caso que no se puede comprobar leyendo el código: sin el
         * `FOR UPDATE` sobre la suscripción, ambas transacciones leen «4 de
         * 5», ambas deciden que cabe, y la empresa acaba con 6 clientes.
         *
         * Se deja el cupo en 4 de 5 y se lanzan las dos a la vez.
         */
        await setup.query('DELETE FROM clients WHERE tenant_id = $1', [tenantId]);
        await crearClientes(4);
        const restantes = await setup.query(
          'SELECT COUNT(*)::int AS total FROM clients WHERE tenant_id = $1',
          [tenantId]
        );
        assert.equal(restantes.rows[0].total, 4, 'el escenario parte de 4');

        const primera = await pool.connect();
        const segunda = await pool.connect();
        try {
          for (const conexion of [primera, segunda]) {
            await conexion.query('BEGIN');
            await setTenant(conexion, tenantId);
          }
          const decisionPrimera = await evaluatePlanResource(
            primera, tenantId, 'CLIENTS'
          );
          assert.equal(decisionPrimera.allowed, true);

          /*
           * La segunda se queda esperando el candado de la primera. Si
           * resolviera antes de que la primera termine, el candado no
           * existiría.
           */
          let segundaResuelta = false;
          const decisionSegunda = evaluatePlanResource(
            segunda, tenantId, 'CLIENTS'
          ).then((valor) => {
            segundaResuelta = true;
            return valor;
          });
          await new Promise((listo) => setTimeout(listo, 250));
          assert.equal(
            segundaResuelta, false,
            'la segunda alta no debía poder contar mientras la primera decide'
          );

          await primera.query(
            `INSERT INTO clients (
               id, tenant_id, document_type, document_number,
               policy_version_id, policy_snapshot,
               first_name, last_name, phone,
               created_by, reviewed_by, reviewed_at, approval_status, status
             ) VALUES (
               $1, $2, 'CEDULA', $3,
               (SELECT current_policy_version_id FROM organizations WHERE id=$2),
               '{}'::jsonb, 'Cliente', 'Veinte', '8095550101',
               $4, $4, CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE'
             )`,
            [randomUUID(), tenantId, randomUUID(), userId]
          );
          await primera.query('COMMIT');

          const resultadoSegunda = await decisionSegunda;
          assert.equal(
            resultadoSegunda.allowed, false,
            'la segunda debía ver los 5 ya creados'
          );
          assert.equal(resultadoSegunda.used, 5);
          await segunda.query('ROLLBACK');
        } finally {
          primera.release();
          segunda.release();
        }
      }
    );
  } finally {
    await purgeTenant(setup, tenantId);
    await setup.query('DELETE FROM users WHERE id = $1', [userId]);
    setup.release();
    await pool.end();
  }
});

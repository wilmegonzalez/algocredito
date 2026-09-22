import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import type { Request, Response } from 'express';
import { purgeTenant } from './helpers/purge-tenant.js';
import { closeDatabase } from '../src/core/database/database.js';
import { getClients } from '../src/modules/customers/customers.service.js';

/*
 * El filtro por estado de aprobación del directorio de clientes.
 *
 * Se resuelve en PostgreSQL, con el mismo criterio en la página y en el
 * recuento. Si el recuento no llevara el filtro, la barra ofrecería páginas
 * vacías detrás; y filtrar en el navegador solo acotaría lo ya descargado,
 * cuando «quiénes están pendientes de aprobación» es una pregunta sobre la
 * cartera entera.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const connectionString = process.env.APP_TEST_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://algocredito:algocredito_dev@localhost:5432/algocredito';

const { Pool } = pg;
// Por TCP y con contraseña, como se conecta la aplicación.
const poolOptions = { connectionString };

interface Directorio {
  items: { firstName: string; approvalStatus: string }[];
  pagination: { total: number; totalPages: number };
}

async function setTenant(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
}

/** Llama al manejador como lo haría Express y devuelve lo que responde. */
async function consultar(
  auth: { tenantId: string; userId: string },
  query: Record<string, string>
): Promise<Directorio> {
  const request = {
    query,
    auth: {
      tenantId: auth.tenantId,
      userId: auth.userId,
      roleCode: 'OWNER',
      permissions: ['*']
    }
  } as unknown as Request;
  return await new Promise<Directorio>((resolve, reject) => {
    const response = {
      json: (body: Directorio) => resolve(body),
      status: () => response
    } as unknown as Response;
    void getClients(request, response, reject);
  });
}

async function sembrar(client: PoolClient): Promise<{
  tenantId: string; userId: string;
}> {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const roleId = randomUUID();
  const sufijo = randomUUID().slice(0, 8);

  await client.query(
    `INSERT INTO organizations (id, name, slug, currency, timezone)
     VALUES ($1, 'Prueba clientes', $2, 'DOP', 'America/Santo_Domingo')`,
    [tenantId, `clientes-aprobacion-${sufijo}`]
  );
  await client.query(
    `INSERT INTO users (id, name, username, email, password_hash)
     VALUES ($1, 'Owner clientes', $2, $3, 'integration-test')`,
    [userId, `clientes-${sufijo}`, `clientes-${sufijo}@example.test`]
  );
  await setTenant(client, tenantId);
  await client.query(
    `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
     VALUES ($1, $2, 'OWNER', 'Propietario', ARRAY['*']::text[], true, true)`,
    [roleId, tenantId]
  );
  await client.query(
    `INSERT INTO memberships (tenant_id, user_id, role, role_id)
     VALUES ($1, $2, 'OWNER', $3)`,
    [tenantId, userId, roleId]
  );
  await client.query(
    `INSERT INTO tenant_policy_versions (
       id, tenant_id, version, config, config_hash, change_reason, created_by
     ) VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba',$3)`,
    [randomUUID(), tenantId, userId]
  );
  await client.query(
    `UPDATE organizations SET current_policy_version_id = (
       SELECT id FROM tenant_policy_versions WHERE tenant_id = $1
     ) WHERE id = $1`,
    [tenantId]
  );
  await client.query(
    `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
     SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days'
     FROM plans WHERE code = 'ESSENTIAL'`,
    [tenantId]
  );

  /*
   * Solo un cliente aprobado puede estar ACTIVO: lo exige
   * `clients_active_requires_approval`. Los demás nacen INACTIVOS, que es como
   * existen en producción mientras esperan su revisión.
   */
  const gente: { nombre: string; estado: string; estadoCliente: string }[] = [
    { nombre: 'Aprobada', estado: 'APPROVED', estadoCliente: 'ACTIVE' },
    { nombre: 'Pendiente', estado: 'PENDING_APPROVAL', estadoCliente: 'INACTIVE' },
    { nombre: 'Devuelta', estado: 'RETURNED_FOR_CORRECTION', estadoCliente: 'INACTIVE' }
  ];
  for (const persona of gente) {
    await client.query(
      `INSERT INTO clients
        (id, tenant_id, first_name, last_name, phone, created_by,
         approval_status, status, policy_version_id, policy_snapshot)
       VALUES ($1, $2, $3, 'Cliente', '8095550101', $4,
               $5::client_approval_status, $6::client_status,
               (SELECT current_policy_version_id FROM organizations WHERE id=$2),
               '{}'::jsonb)`,
      [randomUUID(), tenantId, persona.nombre, userId, persona.estado,
       persona.estadoCliente]
    );
  }
  return { tenantId, userId };
}

test('el directorio filtra por estado de aprobación en la base', { skip: !enabled }, async (t) => {
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let tenantId = '';
  let userId = '';
  try {
    const sembrado = await sembrar(client);
    tenantId = sembrado.tenantId;
    userId = sembrado.userId;
    const auth = { tenantId, userId };

    await t.test('sin filtro salen los tres', async () => {
      const respuesta = await consultar(auth, {});
      assert.equal(respuesta.pagination.total, 3);
    });

    await t.test('pendientes de aprobación trae solo esos', async () => {
      const respuesta = await consultar(auth, { approval: 'PENDING_APPROVAL' });
      assert.equal(respuesta.pagination.total, 1);
      assert.equal(respuesta.items[0]!.firstName, 'Pendiente');
    });

    await t.test('devueltos para corrección trae solo esos', async () => {
      const respuesta = await consultar(auth, { approval: 'RETURNED_FOR_CORRECTION' });
      assert.equal(respuesta.pagination.total, 1);
      assert.equal(respuesta.items[0]!.firstName, 'Devuelta');
    });

    /*
     * El recuento repite el filtro. Si contara la cartera entera, la barra de
     * páginas ofrecería páginas vacías detrás de un filtro estrecho.
     */
    await t.test('el recuento cuenta lo filtrado, no la cartera', async () => {
      const respuesta = await consultar(auth, { approval: 'APPROVED' });
      assert.equal(respuesta.pagination.total, 1);
      assert.equal(respuesta.pagination.totalPages, 1);
      assert.equal(respuesta.items.length, 1);
    });

    await t.test('se combina con la búsqueda por nombre', async () => {
      const conAmbos = await consultar(auth, {
        approval: 'APPROVED', search: 'Aprobada'
      });
      assert.equal(conAmbos.pagination.total, 1);
      // La búsqueda que no cruza con el filtro no devuelve a nadie.
      const sinCruce = await consultar(auth, {
        approval: 'APPROVED', search: 'Pendiente'
      });
      assert.equal(sinCruce.pagination.total, 0);
    });

    /*
     * Un valor que no sea uno de los estados no puede abrir una puerta: se
     * ignora y se devuelve el directorio, nunca un error de base de datos.
     */
    await t.test('un estado inventado se ignora en vez de romper', async () => {
      const respuesta = await consultar(auth, { approval: 'CUALQUIER_COSA' });
      assert.equal(respuesta.pagination.total, 3);
    });
  } finally {
    if (tenantId) {
      await setTenant(client, tenantId);
      await purgeTenant(client, tenantId);
    }
    client.release();
    await pool.end();
    await closeDatabase();
  }
});

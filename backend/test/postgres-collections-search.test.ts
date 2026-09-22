import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import type { Request, Response } from 'express';
import { purgeTenant } from './helpers/purge-tenant.js';
import { closeDatabase } from '../src/core/database/database.js';
import { getDelinquencyPortfolio } from '../src/modules/collections/collections.service.js';

/*
 * La búsqueda del portafolio de cobranza.
 *
 * Se resuelve en PostgreSQL y sobre la cartera entera. La alternativa —filtrar
 * en el navegador lo que ya se bajó— escondería al moroso buscado en cuanto
 * cayera en la página dos, y una pantalla de cobranza que dice «no hay nadie»
 * teniendo a alguien es peor que no tener buscador.
 *
 * Se comprueba contra la base real porque lo que se prueba es la consulta: un
 * doble de prueba solo repetiría lo que yo creo que hace el SQL.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const connectionString = process.env.APP_TEST_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://algocredito:algocredito_dev@localhost:5432/algocredito';

const { Pool } = pg;
// Por TCP y con contraseña, como se conecta la aplicación. Por socket local
// la base pide autenticación por usuario del sistema y la prueba fallaría por
// el transporte, no por lo que quiere comprobar.
const poolOptions = { connectionString };

interface Portafolio {
  items: { clientName: string; loanNumber: string; phone: string }[];
  pagination: { total: number; totalPages: number };
}

async function setTenant(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
}

/** Llama al manejador como lo haría Express y devuelve lo que responde. */
async function consultar(
  auth: { tenantId: string; userId: string },
  query: Record<string, string>
): Promise<Portafolio> {
  const request = {
    query,
    auth: {
      tenantId: auth.tenantId,
      userId: auth.userId,
      roleCode: 'OWNER',
      permissions: ['*']
    }
  } as unknown as Request;
  return await new Promise<Portafolio>((resolve, reject) => {
    const response = {
      json: (body: Portafolio) => resolve(body),
      status: () => response
    } as unknown as Response;
    void getDelinquencyPortfolio(request, response, reject);
  });
}

async function sembrar(client: PoolClient): Promise<{
  tenantId: string; userId: string; sufijo: string;
}> {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const roleId = randomUUID();
  const sufijo = randomUUID().slice(0, 8);

  await client.query(
    `INSERT INTO organizations (id, name, slug, currency, timezone)
     VALUES ($1, 'Prueba cobranza', $2, 'DOP', 'America/Santo_Domingo')`,
    [tenantId, `cobranza-busqueda-${sufijo}`]
  );
  await client.query(
    `INSERT INTO users (id, name, username, email, password_hash)
     VALUES ($1, 'Owner cobranza', $2, $3, 'integration-test')`,
    [userId, `cobranza-${sufijo}`, `cobranza-${sufijo}@example.test`]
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

  // Dos personas con teléfonos distintos: una se busca por nombre, la otra
  // por teléfono, y ninguna búsqueda debe traer a las dos.
  const gente = [
    { nombre: 'Altagracia', telefono: '8095550101', numero: `COB-A-${sufijo}` },
    { nombre: 'Bienvenido', telefono: '8295559999', numero: `COB-B-${sufijo}` }
  ];
  for (const persona of gente) {
    const clientId = randomUUID();
    const loanId = randomUUID();
    await client.query(
      `INSERT INTO clients
        (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by,
         reviewed_at, approval_status, status, policy_version_id, policy_snapshot)
       VALUES ($1, $2, $3, 'Moroso', $4, $5, $5, CURRENT_TIMESTAMP,
               'APPROVED', 'ACTIVE',
               (SELECT current_policy_version_id FROM organizations WHERE id=$2),
               '{}'::jsonb)`,
      [clientId, tenantId, persona.nombre, persona.telefono, userId]
    );
    await client.query(
      `INSERT INTO loans
        (id, tenant_id, client_id, loan_number, principal,
         annual_interest_rate, installment_count, frequency,
         disbursement_date, first_payment_date, planned_first_payment_date,
         total_interest, total_payable, status, created_by, currency,
         policy_version_id, policy_snapshot)
       VALUES ($1, $2, $3, $4, 200.00, 12.0000, 2, 'MONTHLY',
               DATE '2026-01-01', DATE '2026-02-01', DATE '2026-02-01',
               20.00, 220.00, 'ACTIVE', $5, 'DOP',
               (SELECT current_policy_version_id FROM organizations WHERE id=$2),
               '{}'::jsonb)`,
      [loanId, tenantId, clientId, persona.numero, userId]
    );
    await client.query(
      `INSERT INTO installments
        (tenant_id, loan_id, installment_number, due_date,
         principal_amount, interest_amount, total_amount, paid_amount,
         balance_after, status)
       VALUES ($1, $2, 1, DATE '2026-02-01', 100.00, 10.00, 110.00, 0, 110.00, 'PENDING'),
              ($1, $2, 2, DATE '2026-03-01', 100.00, 10.00, 110.00, 0, 0.00, 'PENDING')`,
      [tenantId, loanId]
    );
  }
  return { tenantId, userId, sufijo };
}

test('la búsqueda de cobranza se resuelve en la base', { skip: !enabled }, async (t) => {
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let tenantId = '';
  let userId = '';
  let sufijo = '';
  try {
    const sembrado = await sembrar(client);
    tenantId = sembrado.tenantId;
    userId = sembrado.userId;
    sufijo = sembrado.sufijo;
    const auth = { tenantId, userId };

    await t.test('sin búsqueda salen los dos préstamos', async () => {
      const respuesta = await consultar(auth, {});
      assert.equal(respuesta.pagination.total, 2);
    });

    await t.test('encuentra por nombre del cliente', async () => {
      const respuesta = await consultar(auth, { search: 'altagracia' });
      assert.equal(respuesta.pagination.total, 1);
      assert.match(respuesta.items[0]!.clientName, /Altagracia/);
    });

    await t.test('encuentra por número de préstamo', async () => {
      const respuesta = await consultar(auth, { search: `COB-B-${sufijo}` });
      assert.equal(respuesta.pagination.total, 1);
      assert.equal(respuesta.items[0]!.loanNumber, `COB-B-${sufijo}`);
    });

    await t.test('encuentra por teléfono', async () => {
      const respuesta = await consultar(auth, { search: '8295559999' });
      assert.equal(respuesta.pagination.total, 1);
      assert.match(respuesta.items[0]!.clientName, /Bienvenido/);
    });

    /*
     * El total tiene que contar lo que cumple la búsqueda, no la cartera
     * entera: si contara todo, la barra ofrecería páginas vacías detrás.
     */
    await t.test('el total y las páginas cuentan lo buscado', async () => {
      const respuesta = await consultar(auth, { search: 'altagracia' });
      assert.equal(respuesta.pagination.total, 1);
      assert.equal(respuesta.pagination.totalPages, 1);
    });

    await t.test('lo que no existe devuelve una lista vacía, no la cartera', async () => {
      const respuesta = await consultar(auth, { search: 'zzz-no-existe' });
      assert.equal(respuesta.pagination.total, 0);
      assert.equal(respuesta.items.length, 0);
    });

    await t.test('la búsqueda se combina con el filtro de estado', async () => {
      // Con la fecha operativa por delante de las dos cuotas, ambas están
      // vencidas: la búsqueda debe seguir acotando dentro de ese conjunto.
      const respuesta = await consultar(auth, { status: 'OVERDUE', search: 'altagracia' });
      assert.equal(respuesta.pagination.total, 1);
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

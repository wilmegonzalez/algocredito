import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { NextFunction, Request, Response } from 'express';
import { blockModulesOutsidePlan } from '../src/modules/subscriptions/plan-modules.middleware.js';
import { pool } from '../src/core/database/database.js';
import { purgeTenant } from './helpers/purge-tenant.js';

/*
 * El middleware contra PostgreSQL real.
 *
 * Lo que no se puede simular es la consulta: `$2 = ANY(p.included_modules)`
 * sobre un plan de verdad, y el `ORDER BY price_monthly` que decide cuál es el
 * plan más barato que sirve. Con un doble, esas dos cosas se dan por buenas.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';

type Respuesta = {
  statusCode: number;
  body: Record<string, unknown> | null;
  headers: Record<string, string>;
};

async function ejecutar(
  tenantId: string, method: string, path: string
): Promise<{ siguio: boolean; respuesta: Respuesta }> {
  const respuesta: Respuesta = { statusCode: 0, body: null, headers: {} };
  let siguio = false;
  const res = {
    status(code: number) { respuesta.statusCode = code; return this; },
    json(body: Record<string, unknown>) { respuesta.body = body; return this; },
    setHeader(nombre: string, valor: string) { respuesta.headers[nombre] = valor; }
  } as unknown as Response;
  const next: NextFunction = (error?: unknown) => {
    if (error) throw error;
    siguio = true;
  };
  await blockModulesOutsidePlan(
    { path, method, auth: { tenantId } } as unknown as Request,
    res,
    next
  );
  return { siguio, respuesta };
}

test('PostgreSQL: los módulos fuera del plan se miran pero no se tocan', {
  skip: !enabled
}, async (t) => {
  /*
   * Buscar la empresa exige fijar `app.tenant_id` empresa por empresa.
   *
   * `subscriptions` lleva RLS forzada y el rol de la aplicación no tiene
   * BYPASSRLS: un SELECT sin contexto no falla, devuelve cero filas. Una
   * búsqueda así se saltaría la prueba en silencio y el archivo pasaría sin
   * comprobar nada.
   */
  const cliente = await pool.connect();
  let tenantId = '';
  let createdTenant = false;
  try {
    const empresas = await cliente.query<{ id: string }>(
      'SELECT id FROM organizations WHERE is_active = true ORDER BY id'
    );
    for (const empresa of empresas.rows) {
      await cliente.query(
        `SELECT set_config('app.tenant_id', $1, false)`, [empresa.id]
      );
      const sinModulos = await cliente.query(
        `SELECT 1 FROM subscriptions s JOIN plans p ON p.id = s.plan_id
          WHERE s.tenant_id = $1 AND p.included_modules = '{}'::text[]`,
        [empresa.id]
      );
      if (sinModulos.rowCount) { tenantId = empresa.id; break; }
    }
    if (!tenantId) {
      tenantId = randomUUID();
      await cliente.query(
        `INSERT INTO organizations(id,name,slug,currency,timezone)
         VALUES($1,'Módulos Esencial',$2,'DOP','America/Santo_Domingo')`,
        [tenantId, `modules-${tenantId}`]
      );
      await cliente.query(`SELECT set_config('app.tenant_id',$1,false)`,[tenantId]);
      await cliente.query(
        `INSERT INTO subscriptions(tenant_id,plan_id,status,current_period_ends_at)
         SELECT $1,id,'ACTIVE',CURRENT_TIMESTAMP+interval '30 days'
           FROM plans WHERE code='ESSENTIAL'`,
        [tenantId]
      );
      createdTenant = true;
    }
  } finally {
    cliente.release();
  }
  t.after(async()=>{
    if (!createdTenant) return;
    const cleanup=await pool.connect();
    try { await purgeTenant(cleanup,tenantId); } finally { cleanup.release(); }
  });

  await t.test('la lectura pasa y se marca como consulta', async () => {
    const { siguio, respuesta } = await ejecutar(
      tenantId, 'GET', '/collections/delinquency'
    );
    assert.equal(siguio, true, 'un GET no debía bloquearse');
    assert.equal(respuesta.statusCode, 0);
    assert.equal(respuesta.headers['X-Module-Read-Only'], 'collections');
  });

  await t.test('la escritura se corta con 402 y nombra el plan', async () => {
    const { siguio, respuesta } = await ejecutar(
      tenantId, 'POST', '/collection-goals'
    );
    assert.equal(siguio, false, 'un POST debía bloquearse');
    assert.equal(respuesta.statusCode, 402);
    assert.equal(respuesta.body?.['code'], 'MODULE_NOT_IN_PLAN');
    assert.equal(respuesta.body?.['module'], 'collections');
    // El plan más barato que incluye el módulo, no uno cualquiera: ofrecer
    // Empresarial cuando Profesional ya bastaba es venderle de más.
    assert.deepEqual(
      respuesta.body?.['requiredPlan'],
      { code: 'PROFESSIONAL', name: 'Profesional' }
    );
    assert.match(String(respuesta.body?.['message']), /plan Profesional/);
  });

  await t.test('el núcleo no pasa por la comprobación', async () => {
    for (const ruta of ['/clients', '/loans', '/payments', '/portfolio-aging']) {
      const { siguio, respuesta } = await ejecutar(tenantId, 'POST', ruta);
      assert.equal(siguio, true, `${ruta} no debía bloquearse`);
      assert.equal(respuesta.statusCode, 0);
    }
  });
});

/*
 * El puesto que reparte la consulta del login, contra PostgreSQL real.
 *
 * Lo que no se puede simular es el `ROW_NUMBER()`: que el propietario salga
 * primero pase lo que pase, y que el orden no cambie entre dos consultas.
 */
test('PostgreSQL: el puesto de asiento es estable y el dueño va primero', {
  skip: !enabled
}, async () => {
  const cliente = await pool.connect();
  try {
    const empresas = await cliente.query<{ id: string }>(
      'SELECT id FROM organizations WHERE is_active = true ORDER BY id'
    );
    for (const empresa of empresas.rows) {
      await cliente.query(
        `SELECT set_config('app.tenant_id', $1, false)`, [empresa.id]
      );
      const puestos = await cliente.query<{ role: string; puesto: string }>(
        `SELECT m.role,
                ROW_NUMBER() OVER (
                  ORDER BY (m.role = 'OWNER') DESC, m.created_at, m.id
                ) AS puesto
           FROM memberships m
          WHERE m.tenant_id = $1 AND m.is_active = true`,
        [empresa.id]
      );
      if (!puestos.rowCount) continue;

      const duennos = puestos.rows.filter((f) => f.role === 'OWNER');
      if (duennos.length) {
        assert.equal(
          Number(duennos[0]!.puesto), 1,
          'el propietario tiene que salir en el primer puesto'
        );
      }
      // Los puestos son 1..n sin huecos ni repeticiones: si se repitieran, dos
      // personas competirían por el mismo asiento.
      const ordenados = puestos.rows
        .map((f) => Number(f.puesto)).sort((a, b) => a - b);
      assert.deepEqual(
        ordenados,
        Array.from({ length: puestos.rowCount! }, (_, i) => i + 1)
      );

      // Y no cambia al volver a preguntar.
      const otraVez = await cliente.query<{ puesto: string }>(
        `SELECT ROW_NUMBER() OVER (
                  ORDER BY (m.role = 'OWNER') DESC, m.created_at, m.id
                ) AS puesto
           FROM memberships m
          WHERE m.tenant_id = $1 AND m.is_active = true`,
        [empresa.id]
      );
      assert.deepEqual(
        otraVez.rows.map((f) => f.puesto),
        puestos.rows.map((f) => f.puesto)
      );
    }
  } finally {
    cliente.release();
  }
});

test('PostgreSQL: los cupos de sucursales por plan son los acordados', {
  skip: !enabled
}, async () => {
  const cliente = await pool.connect();
  try {
    const planes = await cliente.query<{ code: string; max_branches: number | null }>(
      `SELECT code, max_branches FROM plans
        WHERE code IN ('ESSENTIAL', 'PROFESSIONAL', 'ADVANCED', 'ENTERPRISE')
        ORDER BY price_monthly`
    );
    assert.deepEqual(
      planes.rows.map((fila) => [fila.code, fila.max_branches]),
      [['ESSENTIAL', 1], ['PROFESSIONAL', 5], ['ADVANCED', 12], ['ENTERPRISE', null]]
    );
  } finally {
    cliente.release();
  }
});

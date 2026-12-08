import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, Response } from 'express';
import { getClients } from '../src/modules/customers/customers.service.js';
import { customersRepository } from '../src/modules/customers/customers.repository.js';
import { getLoans } from '../src/modules/loans/loans.service.js';
import { loansRepository } from '../src/modules/loans/loans.repository.js';
import { getPayments } from '../src/modules/payments/payment-query.service.js';
import { paymentsRepository } from '../src/modules/payments/payments.repository.js';
import { getPayrollPeriodById } from '../src/modules/payroll/payroll.service.js';
import { payrollRepository } from '../src/modules/payroll/payroll.repository.js';
import {
  offsetOf,
  pageOf,
  paginationQuerySchema
} from '../src/shared/http/pagination.js';

/**
 * Los tres listados grandes tienen que pedir una página, no la tabla.
 *
 * Antes de esto, clientes traía las primeras 200 filas sin desplazamiento
 * —los 19 800 más antiguos eran inalcanzables—, pagos las primeras 250 igual,
 * y préstamos no tenía tope: pedía las 30 000 filas de la empresa unidas a
 * sus 120 000 pagos en cada carga, 1 091 ms medidos.
 *
 * No basta con que hoy funcione: hace falta que un cambio futuro que quite
 * el `LIMIT`, o que lo deje sin `OFFSET`, falle aquí.
 */

const TENANT = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';

type Captured = { sql: string; values: unknown[] };

/** Registra cada consulta y devuelve filas vacías con su contador. */
function recordingClient(captured: Captured[]) {
  return {
    query(sql: string, values: unknown[] = []) {
      captured.push({ sql, values });
      return Promise.resolve({ rowCount: 1, rows: [{ total: 0 }] });
    }
  };
}

function fakeResponse(): { res: Response; body: () => unknown } {
  let payload: unknown;
  const res = {
    json(value: unknown) { payload = value; return res; },
    status() { return res; }
  } as unknown as Response;
  return { res, body: () => payload };
}

function request(query: Record<string, string>): Request {
  return {
    query,
    auth: { tenantId: TENANT, userId: USER, permissions: [] }
  } as unknown as Request;
}

/** La consulta de la página: la que trae filas, no la que cuenta. */
function listingQuery(captured: Captured[]): Captured {
  const listing = captured.find((entry) => /LIMIT/i.test(entry.sql));
  assert.ok(listing, 'ningún listado emitió una consulta con LIMIT');
  return listing;
}

const scenarios = [
  {
    name: 'clientes',
    handler: getClients,
    repository: customersRepository,
    query: { page: '3', limit: '25' }
  },
  {
    name: 'préstamos',
    handler: getLoans,
    repository: loansRepository,
    query: { page: '3', limit: '25', status: '' }
  },
  {
    name: 'pagos',
    handler: getPayments,
    repository: paymentsRepository,
    query: { page: '3', limit: '25' }
  }
];

for (const scenario of scenarios) {
  test(`el listado de ${scenario.name} pide una página, no la tabla`, async () => {
    const captured: Captured[] = [];
    const original = scenario.repository.withTenant;
    try {
      scenario.repository.withTenant = (async (_tenantId: string, work: unknown) =>
        (work as (client: unknown) => Promise<unknown>)(
          recordingClient(captured)
        )) as typeof original;
      const { res, body } = fakeResponse();
      await scenario.handler(
        request(scenario.query),
        res,
        (error: unknown) => { throw error; }
      );
      const listing = listingQuery(captured);
      if (scenario.name === 'clientes') {
        assert.match(listing.sql, /CASE WHEN \$10::boolean THEN c\.phone END, c\.client_code/,
          'la búsqueda por teléfono requiere permiso de datos sensibles y el código sigue disponible');
        assert.equal(listing.values[9], false, 'sin permiso, el teléfono queda fuera de la búsqueda');
        assert.match(listing.sql, /c\.client_code AS "clientCode"/,
          'clientes debe devolver código para distinguir coincidencias');
      }
      assert.match(listing.sql, /LIMIT \$\d+ OFFSET \$\d+/,
        'la página tiene que venir con LIMIT y OFFSET, no con un tope fijo');
      // Página 3 de 25 en 25 empieza en la fila 50. Un OFFSET que no avanza
      // deja inalcanzable todo lo que quede detrás del tope.
      assert.ok(listing.values.includes(50),
        'el desplazamiento de la tercera página tiene que llegar a la consulta');
      assert.ok(listing.values.includes(25),
        'el tamaño de página tiene que llegar a la consulta');
      const payload = body() as { items: unknown[]; pagination: unknown };
      assert.ok(Array.isArray(payload.items), 'la respuesta lleva items');
      assert.ok(payload.pagination, 'la respuesta lleva su descripción de página');
    } finally {
      scenario.repository.withTenant = original;
    }
  });
}

test('el listado de clientes acepta los dos nombres de búsqueda', async () => {
  // La aplicación móvil instalada envía `search`; las otras dos pantallas
  // usan `q`. Un cambio de nombre no puede dejar sin buscador a una versión
  // que ya está en manos de la gente.
  for (const [parameter, value] of [['q', 'pérez'], ['search', 'díaz']]) {
    const captured: Captured[] = [];
    const original = customersRepository.withTenant;
    try {
      customersRepository.withTenant = (async (_tenantId: string, work: unknown) =>
        (work as (client: unknown) => Promise<unknown>)(
          recordingClient(captured)
        )) as typeof original;
      const { res } = fakeResponse();
      await getClients(
        request({ [parameter!]: value! }),
        res,
        (error: unknown) => { throw error; }
      );
      assert.ok(
        listingQuery(captured).values.includes(value),
        `el listado ignoró el parámetro ${parameter}`
      );
    } finally {
      customersRepository.withTenant = original;
    }
  }
});

test('el tamaño de página tiene techo', () => {
  // Sin techo, `?limit=1000000` devuelve el problema por la puerta de atrás.
  assert.equal(paginationQuerySchema.parse({ limit: '1000000' }).limit, 25);
  assert.equal(paginationQuerySchema.parse({ limit: '100' }).limit, 100);
  assert.equal(paginationQuerySchema.parse({ limit: '1' }).limit, 25);
});

test('el desplazamiento corresponde a la página pedida', () => {
  assert.equal(offsetOf({ page: 1, limit: 25 }), 0);
  assert.equal(offsetOf({ page: 4, limit: 25 }), 75);
});

test('una lista vacía sigue siendo la página 1 de 1', () => {
  const empty = pageOf([], 0, { page: 1, limit: 25 });
  assert.equal(empty.pagination.totalPages, 1);
  assert.equal(empty.pagination.total, 0);
  // 51 registros de 25 en 25 son tres páginas, no dos.
  assert.equal(pageOf([], 51, { page: 1, limit: 25 }).pagination.totalPages, 3);
});

test('el detalle móvil de nómina pagina empleados sin cambiar el contrato web', async () => {
  const captured: Captured[] = [];
  const original = payrollRepository.withTenant;
  try {
    payrollRepository.withTenant = (async (_tenantId: string, work: unknown) =>
      (work as (client: unknown) => Promise<unknown>)({
        query(sql: string, values: unknown[] = []) {
          captured.push({ sql, values });
          if (/COUNT\(\*\).*FROM payroll_items/is.test(sql)) {
            return Promise.resolve({ rowCount: 1, rows: [{ total: 51 }] });
          }
          if (/FROM payroll_items AS item/is.test(sql)) {
            return Promise.resolve({ rowCount: 0, rows: [] });
          }
          return Promise.resolve({
            rowCount: 1,
            rows: [{ id: '33333333-3333-4333-8333-333333333333', status: 'DRAFT' }]
          });
        }
      })) as typeof original;
    const { res, body } = fakeResponse();
    await getPayrollPeriodById(
      {
        query: { page: '3', limit: '25' },
        params: { id: '33333333-3333-4333-8333-333333333333' },
        auth: { tenantId: TENANT, userId: USER, permissions: [] }
      } as unknown as Request,
      res,
      (error: unknown) => { throw error; }
    );

    const listing = captured.find((entry) => /FROM payroll_items AS item/is.test(entry.sql));
    assert.ok(listing);
    assert.match(listing.sql, /LIMIT \$3 OFFSET \$4/);
    assert.deepEqual(listing.values.slice(-2), [25, 50]);
    const payload = body() as { pagination: { page: number; total: number } };
    assert.equal(payload.pagination.page, 3);
    assert.equal(payload.pagination.total, 51);
  } finally {
    payrollRepository.withTenant = original;
  }
});

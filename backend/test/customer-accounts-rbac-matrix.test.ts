import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import express from 'express';
import { accountsRouter } from '../src/modules/accounts/accounts.routes.js';
import { PERMISSION_KEYS } from '../src/core/security/permissions.js';

/**
 * Fase 2H: matriz de permisos de Cuentas sobre el router real. Las rutas se leen de
 * la pila del router (no de una lista escrita a mano), así una ruta nueva sin
 * permiso queda en rojo. Los perfiles reproducen la operación presencial: cajero,
 * supervisor y aprobador independiente. Una ruta permitida pasa el middleware y
 * llega al servicio (que aquí no tiene base y falla de otro modo); una denegada
 * responde 403 PERMISSION_DENIED antes de tocar datos.
 */

type Route = { method: string; path: string };

function declaredRoutes(): Route[] {
  const stack = (accountsRouter as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> }).stack;
  return stack.filter(layer => layer.route).flatMap(layer => Object.keys(layer.route!.methods)
    .filter(method => layer.route!.methods[method])
    .map(method => ({ method: method.toUpperCase(), path: layer.route!.path })));
}

function concrete(path: string) {
  const id = randomUUID();
  const url = path.replace(/:[A-Za-z]+/g, id);
  if (/\/statement$/.test(path)) return `${url}?from=2026-01-01&to=2026-01-31`;
  if (/\/transfers\/destination$/.test(path)) return `${url}?accountNumber=AHO-1`;
  if (/\/loan-payments\/context$/.test(path)) return `${url}?loanId=${id}`;
  return url;
}

async function withServer<T>(permissions: string[], work: (base: string) => Promise<T>) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, { auth: { tenantId: randomUUID(), userId: randomUUID(), roleCode: 'CUSTOM', permissions } });
    next();
  });
  app.use('/api', accountsRouter);
  // Cualquier fallo del servicio (sin base en esta prueba) se distingue del 403 del permiso.
  app.use((error: { status?: number; code?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error.status && error.status !== 403 ? error.status : error.status === 403 ? 403 : 500)
      .json({ code: error.code ?? 'SERVICE_ERROR' });
  });
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    return await work(`http://127.0.0.1:${address.port}/api`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

async function hit(base: string, route: Route) {
  const res = await fetch(`${base}${concrete(route.path)}`, {
    method: route.method, headers: { 'Content-Type': 'application/json' }, ...(route.method === 'GET' ? {} : { body: '{}' })
  });
  const body = await res.json().catch(() => ({})) as { code?: string };
  return { status: res.status, code: body.code };
}

const ROLES: Record<string, string[]> = {
  cajero: ['accounts.view', 'clients.view', 'accounts.deposits.create', 'accounts.deposits.execute', 'accounts.withdrawals.request',
    'accounts.withdrawals.execute', 'accounts.transfers.create', 'accounts.transfers.execute', 'accounts.loan-payments.create', 'accounts.reversals.request',
    'accounts.reversals.execute'],
  supervisor: ['accounts.view', 'clients.view', 'accounts.open', 'accounts.manage', 'accounts.autodebit.manage', 'accounts.statements.issue',
    'accounts.reversals.request'],
  aprobador: ['accounts.view', 'accounts.approve', 'accounts.withdrawals.approve', 'accounts.withdrawals.reject', 'accounts.transfers.approve',
    'accounts.reversals.approve', 'accounts.deposits.approve', 'accounts.loan-payments.approve', 'accounts.autodebit.approve']
};

test('2H RBAC: todos los perfiles de prueba usan permisos reales del catálogo', () => {
  for (const [role, permissions] of Object.entries(ROLES)) {
    for (const permission of permissions) assert.ok(PERMISSION_KEYS.includes(permission as never), `${role}: ${permission}`);
  }
});

test('2H RBAC: sin permisos, toda ruta declarada de Cuentas (salvo la consulta propia por vínculo) responde 403', async () => {
  const routes = declaredRoutes();
  assert.ok(routes.length >= 100, `rutas leídas del router: ${routes.length}`);
  const own = routes.filter(route => route.path.startsWith('/me/'));
  assert.equal(own.length, 7, 'la consulta propia deriva la titularidad del vínculo del usuario, no de un permiso');
  await withServer([], async base => {
    for (const route of routes.filter(item => !item.path.startsWith('/me/'))) {
      const result = await hit(base, route);
      assert.deepEqual(result, { status: 403, code: 'PERMISSION_DENIED' }, `${route.method} ${route.path}`);
    }
  });
});

test('2H RBAC: cajero, supervisor y aprobador solo alcanzan lo suyo; nadie aprueba con permisos de operar', async () => {
  const denied = (result: { status: number; code?: string }) => result.status === 403 && result.code === 'PERMISSION_DENIED';
  const expectations: Array<[string, string, string, boolean]> = [
    // [perfil, método, ruta, permitido]
    ['cajero', 'POST', '/accounts/:accountId/deposits', true],
    ['cajero', 'POST', '/accounts/:accountId/withdrawals', true],
    ['cajero', 'POST', '/accounts/withdrawals/:withdrawalId/execute', true],
    ['cajero', 'POST', '/accounts/:accountId/transfers', true],
    ['cajero', 'POST', '/accounts/:accountId/loan-payments', true],
    ['cajero', 'POST', '/accounts/withdrawals/:withdrawalId/approve', false],
    ['cajero', 'POST', '/accounts/transfers/:transferId/approve', false],
    ['cajero', 'POST', '/accounts/transfer-reversals/:reversalId/approve', false],
    ['cajero', 'POST', '/accounts/loan-payments/:loanPaymentId/approve', false],
    ['cajero', 'POST', '/accounts/autodebit/mandates/:mandateId/approve', false],
    ['cajero', 'POST', '/accounts/:accountId/approve', false],
    ['cajero', 'POST', '/accounts', false],
    ['cajero', 'PUT', '/accounts/autodebit/settings', false],
    ['cajero', 'POST', '/accounts/:accountId/holds', false],
    ['supervisor', 'POST', '/accounts', true],
    ['supervisor', 'POST', '/accounts/autodebit/mandates', true],
    ['supervisor', 'POST', '/accounts/transfers/:transferId/reversals', true],
    ['supervisor', 'POST', '/accounts/:accountId/statements', true],
    ['supervisor', 'POST', '/accounts/:accountId/approve', false],
    ['supervisor', 'POST', '/accounts/autodebit/mandates/:mandateId/approve', false],
    ['supervisor', 'POST', '/accounts/:accountId/deposits', false],
    ['supervisor', 'POST', '/accounts/:accountId/withdrawals', false],
    ['supervisor', 'POST', '/accounts/withdrawals/:withdrawalId/execute', false],
    ['aprobador', 'POST', '/accounts/:accountId/approve', true],
    ['aprobador', 'POST', '/accounts/withdrawals/:withdrawalId/approve', true],
    ['aprobador', 'POST', '/accounts/transfers/:transferId/approve', true],
    ['aprobador', 'POST', '/accounts/transfer-reversals/:reversalId/approve', true],
    ['aprobador', 'POST', '/accounts/loan-payments/:loanPaymentId/approve', true],
    ['aprobador', 'POST', '/accounts/autodebit/mandates/:mandateId/approve', true],
    ['aprobador', 'POST', '/accounts/:accountId/deposits', false],
    ['aprobador', 'POST', '/accounts/:accountId/withdrawals', false],
    ['aprobador', 'POST', '/accounts/withdrawals/:withdrawalId/execute', false],
    ['aprobador', 'POST', '/accounts/:accountId/transfers', false],
    ['aprobador', 'POST', '/accounts/:accountId/loan-payments', false],
    ['aprobador', 'POST', '/accounts/autodebit/mandates', false]
  ];
  const routes = declaredRoutes();
  for (const [role, method, path, allowed] of expectations) {
    assert.ok(routes.some(route => route.method === method && route.path === path), `ruta declarada ${method} ${path}`);
    const result = await withServer(ROLES[role]!, base => hit(base, { method, path }));
    assert.equal(denied(result), !allowed, `${role} ${method} ${path}: ${JSON.stringify(result)}`);
  }
});

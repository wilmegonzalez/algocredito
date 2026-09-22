/**
 * Los escenarios que miden perf-bench.ts y perf-explain.ts: cada uno llama al
 * manejador o repositorio real de una pantalla con una petición equivalente
 * a la de la aplicación (propietario, alcance de todas las sucursales).
 */
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import pg from 'pg';
import { closeDatabase, pool } from '../src/core/database/database.js';
import { getLoans, getLoansById } from '../src/modules/loans/loans.service.js';
import { getPayments } from '../src/modules/payments/payment-query.service.js';
import { getClients, getClientById } from '../src/modules/customers/customers.service.js';
import { getDelinquencyPortfolio, getDailyCollectionSummary } from '../src/modules/collections/collections.service.js';
import { getLateFeeWorkbench } from '../src/modules/collections/late-fee-workbench.service.js';
import { getDashboard } from '../src/modules/dashboard/dashboard.service.js';
import { globalSearch } from '../src/modules/search/search.service.js';
import { tasksSummary, listTasks } from '../src/modules/operations/tasks.service.js';
import { getAuditLogs } from '../src/modules/audit/audit.service.js';
import { paymentDueContext } from '../src/modules/payments/payment-due-context.service.js';
import { previewPayment } from '../src/modules/payments/payment-preview.service.js';
import * as aging from '../src/modules/portfolio-aging/portfolio-aging.repository.js';
import { ensureDefaultBuckets } from '../src/modules/portfolio-aging/portfolio-aging.repository.js';
import * as reports from '../src/modules/reports/reports.repository.js';
import * as inbox from '../src/modules/operations/work-inbox.repository.js';
import * as operations from '../src/modules/operations/operations.repository.js';

const operationalDate = new Date().toISOString().slice(0, 10);

export interface Fixture {
  tenantId: string;
  userId: string;
  branch: { id: string; code: string; name: string };
  loanId: string;
  clientId: string;
}

/** Empresa, propietario, sucursal principal y un préstamo vivo para las fichas. */
export async function discover(): Promise<Fixture> {
  const client = await pool.connect();
  try {
    const tenant = process.env.APP_BENCH_TENANT
      ?? (await client.query(
        `SELECT id FROM organizations WHERE slug LIKE 'perf-%' ORDER BY created_at DESC LIMIT 1`
      )).rows[0]?.id;
    if (!tenant) throw new Error('No hay empresa perf-%: siembra con algocredito_perf_seed.sql');
    await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenant]);
    const owner = await client.query(
      `SELECT user_id FROM memberships WHERE tenant_id = $1 AND role = 'OWNER' LIMIT 1`, [tenant]
    );
    const branch = await client.query(
      `SELECT id, code, name FROM branches WHERE tenant_id = $1 AND is_main = true`, [tenant]
    );
    const loan = await client.query(
      `SELECT id, client_id FROM loans WHERE tenant_id = $1 AND status = 'ACTIVE' ORDER BY created_at DESC LIMIT 1`, [tenant]
    );
    // Sin tramos configurados el análisis de cartera devuelve vacío y mide nada.
    await ensureDefaultBuckets(client, tenant);
    return {
      tenantId: tenant,
      userId: owner.rows[0].user_id,
      branch: branch.rows[0],
      loanId: loan.rows[0].id,
      clientId: loan.rows[0].client_id
    };
  } finally {
    client.release();
  }
}

function request(fixture: Fixture, input: { query?: Record<string, unknown>; params?: Record<string, string>; body?: Record<string, unknown> } = {}): Request {
  return {
    query: input.query ?? {}, params: input.params ?? {}, body: input.body ?? {},
    get: () => undefined, headers: {},
    auth: {
      userId: fixture.userId, tenantId: fixture.tenantId, membershipId: randomUUID(), sessionId: randomUUID(),
      role: 'OWNER', roleId: randomUUID(), roleCode: 'OWNER', roleName: 'Propietario', permissions: ['*'],
      authVersion: 1, requiresPasswordChange: false, email: 'owner@example.test',
      sessionDurationMinutes: 240, cnf: { jkt: 'bench' }
    },
    branchContext: {
      mode: 'ALL', branchId: null, canViewAll: true, allowedBranchIds: [fixture.branch.id],
      branches: [{ id: fixture.branch.id, code: fixture.branch.code, name: fixture.branch.name, isMain: true, isPrimary: true }]
    }
  } as unknown as Request;
}

type Handler = (req: Request, res: Response, next: (error?: unknown) => void) => unknown;

async function handle(handler: Handler, req: Request): Promise<void> {
  let failure: unknown;
  let status = 200;
  const res = {
    status(value: number) { status = value; return this; },
    json() { return this; },
    setHeader() { return this; },
    send() { return this; }
  } as unknown as Response;
  await handler(req, res, (error?: unknown) => { failure = error; });
  if (failure) throw failure;
  if (status >= 400) throw new Error(`HTTP ${status}`);
}

/** Con el contexto de sesión de la aplicación, para las funciones de repositorio. */
export async function withScope<T>(fixture: Fixture, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.tenant_id', $1, true), set_config('app.branch_scope_enabled', 'true', true),
              set_config('app.branch_all', 'true', true), set_config('app.branch_ids', '', true)`,
      [fixture.tenantId]
    );
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export interface Scenario { name: string; run: (fixture: Fixture) => Promise<unknown>; }

export const scenarios: Scenario[] = [
  { name: 'clientes: listado página 1', run: (f) => handle(getClients, request(f, { query: { page: '1', limit: '25' } })) },
  { name: 'clientes: búsqueda por nombre', run: (f) => handle(getClients, request(f, { query: { page: '1', limit: '25', q: 'Cliente123' } })) },
  { name: 'clientes: ficha', run: (f) => handle(getClientById, request(f, { params: { id: f.clientId } })) },
  { name: 'préstamos: listado página 1', run: (f) => handle(getLoans, request(f, { query: { page: '1', limit: '25' } })) },
  { name: 'préstamos: listado página 40', run: (f) => handle(getLoans, request(f, { query: { page: '40', limit: '25' } })) },
  { name: 'préstamos: búsqueda por número', run: (f) => handle(getLoans, request(f, { query: { page: '1', limit: '25', q: 'PERF' } })) },
  { name: 'préstamos: ficha 360°', run: (f) => handle(getLoansById, request(f, { params: { id: f.loanId } })) },
  { name: 'pagos: listado página 1', run: (f) => handle(getPayments, request(f, { query: { page: '1', limit: '25' } })) },
  { name: 'pagos: cuota exigible', run: (f) => paymentDueContext(request(f, { params: { loanId: f.loanId } })) },
  { name: 'pagos: previsualización', run: (f) => previewPayment(request(f, { body: { loanId: f.loanId, amount: 500, paymentType: 'INSTALLMENT' } })) },
  { name: 'cobranza: cartera en mora página 1', run: (f) => handle(getDelinquencyPortfolio, request(f, { query: { page: '1', limit: '25' } })) },
  { name: 'cobranza: resumen diario', run: (f) => handle(getDailyCollectionSummary, request(f)) },
  { name: 'cobranza: banco de mora', run: (f) => handle(getLateFeeWorkbench, request(f, { query: {} })) },
  { name: 'panel: dashboard', run: (f) => handle(getDashboard, request(f)) },
  { name: 'panel: contadores de trabajo', run: (f) => withScope(f, (c) => operations.pendingWork(c, { tenantId: f.tenantId, branchId: null, allowedBranchIds: [], userId: f.userId, operationalDate })) },
  { name: 'tareas: resumen', run: (f) => tasksSummary(request(f)) },
  { name: 'tareas: listado', run: (f) => listTasks(request(f, { query: { filter: 'ALL', limit: '50' } })) },
  { name: 'bandeja: cuotas vencidas', run: (f) => withScope(f, (c) => inbox.overdueInstallments(c, { tenantId: f.tenantId, branchId: null, allowedBranchIds: [], userId: f.userId, operationalDate, mineOnly: false, limitPerGroup: 20 })) },
  { name: 'búsqueda global', run: (f) => globalSearch(request(f, { query: { q: 'Cliente1' } })) },
  { name: 'auditoría: listado', run: (f) => handle(getAuditLogs, request(f, { query: { page: '1', limit: '50' } })) },
  { name: 'cartera: resumen de antigüedad', run: (f) => withScope(f, (c) => aging.currentSummary(c, f.tenantId, operationalDate, false, f.userId)) },
  { name: 'cartera: préstamos por tramo', run: (f) => withScope(f, (c) => aging.currentLoans(c, f.tenantId, operationalDate, false, f.userId, {
    bucketCode: '', search: '', productId: '', collectorId: '', geography: '', guaranteeType: '', currency: '',
    minimumBalance: null, maximumBalance: null, collectionStatus: '', dueFrom: null, dueTo: null, promiseStatus: '',
    branchId: null, page: 1, limit: 25
  } as never)) },
  { name: 'reportes: resumen', run: (f) => withScope(f, (c) => reports.reportData(c, f.tenantId, {
    from: '2020-01-01', to: operationalDate, productId: undefined, status: '', userId: undefined, clientId: undefined,
    operationalDate, assignedOnly: false, currentUserId: f.userId
  } as never)) }
];


export async function closeBench(): Promise<void> {
  await closeDatabase();
}

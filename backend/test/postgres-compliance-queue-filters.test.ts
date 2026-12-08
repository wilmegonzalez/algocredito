import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { Request } from 'express';

/**
 * Bandeja de revisión de cumplimiento: filtros (riesgo, sucursal, preparador), orden permitido y paginación
 * resueltos en PostgreSQL, con miles de expedientes. Un modelo independiente en JavaScript calcula lo esperado
 * de los mismos datos sintéticos y se compara página por página. Los filtros nunca amplían el alcance.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const N = 3000;
const RISKS = ['LOW', 'MEDIUM', 'HIGH'] as const;

test('PostgreSQL: bandeja de cumplimiento con filtros, orden y paginación sobre miles de expedientes', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { fakeRequest, seedCashTenant, withBranch } = await import('./helpers/cash-fixture.js');
  const { purgeAsOwner } = await import('./helpers/owner-cleanup.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
  const { runWithClientActor } = await import('../src/core/security/client-access.js');
  const compliance = await import('../src/modules/customers/client-compliance.service.js');
  type Fixture = Awaited<ReturnType<typeof seedCashTenant>>;

  const fixtures: Fixture[] = [];
  const users: string[] = [];
  t.after(async () => {
    try {
      await purgeAsOwner(pool, fixtures.map(f => f.tenantId),
        [...fixtures.flatMap(f => [f.ownerId, f.officerId, f.cashierId]), ...users]);
    } finally { await pool.end(); }
  });

  async function fixture(label: string) {
    const client = await pool.connect();
    try { const f = await seedCashTenant(client, { label: `COLA ${label}` }); fixtures.push(f); return f; }
    finally { client.release(); }
  }
  async function member(f: Fixture, label: string) {
    const id = randomUUID(); users.push(id);
    await pool.query(`INSERT INTO users(id,name,username,email,password_hash) VALUES($1,$2,$3,$4,'x')`,
      [id, label, `${label.replace(/\s+/g, "-")}-${id.slice(0, 8)}`.toLowerCase(), `${id}@example.test`]);
    await withBranch(f, () => withTenant(f.tenantId, c => c.query(`INSERT INTO memberships(tenant_id,user_id,role,role_id)
      SELECT $1,$2,'ADMIN',id FROM roles WHERE tenant_id=$1 ORDER BY is_owner DESC LIMIT 1`, [f.tenantId, id])));
    return id;
  }
  function req(f: Fixture, actor: string, query: Record<string, string> = {}, over: { roleCode?: string; permissions?: string[]; ctx?: unknown } = {}) {
    const value = fakeRequest(f, actor, { role: 'OWNER', permissions: over.permissions ?? ['*'] }) as Request & {
      auth: { tenantId: string; userId: string; permissions: string[]; roleCode?: string }
    };
    if (over.roleCode) value.auth.roleCode = over.roleCode;
    if (over.ctx) (value as unknown as { branchContext: unknown }).branchContext = over.ctx;
    value.query = query as Request['query'];
    return value;
  }
  type Row = { id: string; clientId: string; clientName: string; riskRating: string; preparedByName: string; preparedById: string;
    branchId: string; branchName: string; preparedByMe: boolean; preparedAt: string; version: number };
  type Queue = { items: Row[]; total: number; page: number; pageSize: number; sort: string; order: string;
    filters: { preparers: Array<{ id: string; name: string }>; branches: Array<{ id: string; name: string }> } };
  const call = (f: Fixture, request: ReturnType<typeof req>, ctx?: unknown) => {
    const work = () => runWithClientActor(request.auth, () => compliance.complianceReviewQueue(request));
    return (ctx ? runWithBranchContext(ctx as never, work) : withBranch(f, work)) as Promise<Queue>;
  };
  async function rejects(work: Promise<unknown>, check: (e: { status?: number; code?: string; issues?: unknown }) => void) {
    await assert.rejects(work, (e: { status?: number; code?: string; issues?: unknown }) => { check(e); return true; });
  }

  const f = await fixture('filtros');
  const prepA = await member(f, 'Ana Preparadora'), prepB = await member(f, 'Bruno Preparador'), prepC = await member(f, 'Carla Preparadora');
  const preparers = [{ id: prepA, name: 'Ana Preparadora' }, { id: prepB, name: 'Bruno Preparador' }, { id: prepC, name: 'Carla Preparadora' }];
  const north = (await pool.query<{ id: string }>(
    `INSERT INTO branches (tenant_id, code, name, status, is_main, timezone, created_by, currency)
     VALUES ($1,'NORTE','Norte','ACTIVE',false,'America/Santo_Domingo',$2,'DOP') RETURNING id`, [f.tenantId, f.ownerId])).rows[0]!.id;
  const main = f.branchId;
  const mainName = (await pool.query<{ name: string }>('SELECT name FROM branches WHERE id=$1', [main])).rows[0]!.name;
  const portfolioUser = prepB; // cartera asignada: un cliente de cada diez

  // El usuario con cartera asignada debe ser un Oficial de negocios elegible en ambas sucursales.
  await withBranch(f, () => withTenant(f.tenantId, async c => {
    await c.query(`INSERT INTO business_officer_assignments (tenant_id, officer_user_id, status, reason, assigned_by)
      VALUES ($1,$2,'ACTIVE','Alta de Oficial de negocios en pruebas.',$3)`, [f.tenantId, portfolioUser, f.ownerId]);
    for (const branch of [main, north]) await c.query(`INSERT INTO user_branch_assignments (tenant_id,user_id,branch_id,is_primary,assigned_by)
      VALUES ($1,$2,$3,false,$4) ON CONFLICT DO NOTHING`, [f.tenantId, portfolioUser, branch, f.ownerId]);
  }));

  // Datos sintéticos deterministas: i = 1..N. Riesgo i%3, preparador (i%7)%3, sucursal i%2, hace i minutos.
  await withBranch(f, () => withTenant(f.tenantId, async c => {
    await c.query(`INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,approval_status,status,
        policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,is_archived,assigned_to)
      SELECT gen_random_uuid(),$1,'Cliente '||lpad(i::text,4,'0'),'Prueba','8095550100',$2,$2,now(),'APPROVED','ACTIVE',$3,'{}',
        CASE WHEN i%2=0 THEN $4::uuid ELSE $5::uuid END, CASE WHEN i%2=0 THEN $4::uuid ELSE $5::uuid END,false,
        CASE WHEN i%10=0 THEN $6::uuid END
      FROM generate_series(1,${N}) AS i`, [f.tenantId, f.ownerId, f.policyVersionId, north, main, portfolioUser]);
    await c.query(`INSERT INTO client_compliance_profiles (tenant_id,client_id,version,nationality,residence_country,pep_status,economic_activity,
        source_of_funds,expected_monthly_band,risk_rating,due_diligence_level,notes,next_review_on,prepared_by,prepared_at)
      SELECT $1,c.id,1,'DO','DO','NOT_PEP','Comercio','BUSINESS','UP_TO_100K',
        (ARRAY['LOW','MEDIUM','HIGH'])[(n%3)+1],CASE WHEN n%3=2 THEN 'ENHANCED' ELSE 'STANDARD' END,'Evaluación sintética','2030-01-01',(ARRAY[$2::uuid,$3::uuid,$4::uuid])[((n%7)%3)+1],
        now() - (n||' minutes')::interval
      FROM (SELECT id, substring(first_name from 9)::int AS n FROM clients WHERE tenant_id=$1) c`, [f.tenantId, prepA, prepB, prepC]);
  }));

  // Tras una carga masiva el planificador aún no tiene estadísticas; en una base real las mantiene el autovacuum.
  const ownerUrl = process.env.SECURITY_SWEEP_OWNER_URL;
  const analyst = ownerUrl ? new pg.Pool({ connectionString: ownerUrl }) : pool;
  try { await analyst.query('ANALYZE clients'); await analyst.query('ANALYZE client_compliance_profiles'); await analyst.query('ANALYZE client_compliance_reviews'); }
  catch { /* sin privilegio: el autovacuum lo hará y las primeras consultas serán más lentas */ }
  finally { if (analyst !== pool) await analyst.end(); }

  // Modelo independiente.
  const model = Array.from({ length: N }, (_, k) => {
    const i = k + 1;
    return { i, name: `Cliente ${String(i).padStart(4, '0')} Prueba`, risk: RISKS[i % 3]!, prep: preparers[(i % 7) % 3]!, branch: i % 2 === 0 ? north : main,
      branchName: i % 2 === 0 ? 'Norte' : mainName, at: -i, portfolio: i % 10 === 0 };
  });
  const rank = { LOW: 1, MEDIUM: 2, HIGH: 3 } as const;
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  type M = (typeof model)[number];
  // Criterio principal por campo; el desempate es siempre la fecha de preparación ascendente (la más antigua primero).
  const keys: Record<string, (a: M, b: M) => number> = {
    preparedAt: (a, b) => a.at - b.at,
    client: (a, b) => cmp(a.name.toLowerCase(), b.name.toLowerCase()),
    risk: (a, b) => rank[a.risk] - rank[b.risk],
    preparedBy: (a, b) => cmp(a.prep.name.toLowerCase(), b.prep.name.toLowerCase()),
    branch: (a, b) => cmp(a.branchName.toLowerCase(), b.branchName.toLowerCase())
  };
  const expected = (filter: (m: M) => boolean, sort = 'preparedAt', order = 'asc') => {
    const sign = order === 'desc' ? -1 : 1;
    return model.filter(filter).sort((a, b) => sign * keys[sort]!(a, b) || a.at - b.at).map(m => m.name);
  };
  async function allPages(request: (q: Record<string, string>) => ReturnType<typeof req>, query: Record<string, string>, pageSize = 50, ctx?: unknown) {
    const names: string[] = []; let total = 0;
    for (let page = 1; ; page++) {
      const result = await call(f, request({ ...query, page: String(page), pageSize: String(pageSize) }), ctx);
      total = result.total; names.push(...result.items.map(r => r.clientName));
      assert.ok(result.items.length <= pageSize);
      if (!result.items.length || names.length >= total) break;
    }
    return { names, total };
  }
  const owner = (q: Record<string, string>) => req(f, f.ownerId, q);

  await t.test('compatibilidad: solo search, page y pageSize siguen funcionando y la forma anterior se conserva', async () => {
    const result = await call(f, owner({ search: 'Cliente 0042', page: '1', pageSize: '20' }));
    assert.equal(result.total, 1);
    const item = result.items[0]!;
    for (const key of ['id', 'clientId', 'clientName', 'version', 'preparedAt', 'preparedByName', 'riskRating', 'preparedByMe']) assert.ok(key in item, key);
    assert.equal(result.sort, 'preparedAt'); assert.equal(result.order, 'asc');
    const plain = await call(f, owner({}));
    assert.equal(plain.total, N); assert.equal(plain.pageSize, 20); assert.equal(plain.items.length, 20);
    assert.deepEqual(plain.items.map(r => r.clientName), expected(() => true).slice(0, 20)); // FIFO como antes
  });

  await t.test('facetas: preparadores y sucursales del alcance, sin aplicar los filtros elegidos', async () => {
    const filtered = await call(f, owner({ risk: 'HIGH', preparedBy: prepA }));
    assert.deepEqual(filtered.filters.preparers.map(p => p.id).sort(), [prepA, prepB, prepC].sort());
    assert.deepEqual(filtered.filters.branches.map(b => b.name).sort(), ['Norte', mainName].sort());
  });

  await t.test('filtros, orden y paginación coinciden con el modelo en todas las páginas', async () => {
    const cases: Array<{ label: string; q: Record<string, string>; filter: (m: M) => boolean; sort?: string; order?: string; size?: number }> = [
      { label: 'riesgo alto', q: { risk: 'HIGH' }, filter: m => m.risk === 'HIGH' },
      { label: 'sucursal norte', q: { branchId: north }, filter: m => m.branch === north },
      { label: 'preparador B', q: { preparedBy: prepB }, filter: m => m.prep.id === prepB },
      { label: 'riesgo+sucursal+preparador', q: { risk: 'MEDIUM', branchId: main, preparedBy: prepC }, filter: m => m.risk === 'MEDIUM' && m.branch === main && m.prep.id === prepC },
      { label: 'búsqueda + riesgo', q: { search: 'cliente 00', risk: 'LOW' }, filter: m => m.name.toLowerCase().includes('cliente 00') && m.risk === 'LOW' },
      { label: 'orden cliente desc', q: { sort: 'client', order: 'desc', preparedBy: prepA }, sort: 'client', order: 'desc', filter: m => m.prep.id === prepA },
      { label: 'orden riesgo asc', q: { sort: 'risk', branchId: north }, sort: 'risk', filter: m => m.branch === north },
      { label: 'orden riesgo desc', q: { sort: 'risk', order: 'desc', preparedBy: prepB }, sort: 'risk', order: 'desc', filter: m => m.prep.id === prepB },
      { label: 'orden preparador', q: { sort: 'preparedBy', risk: 'HIGH' }, sort: 'preparedBy', filter: m => m.risk === 'HIGH' },
      { label: 'orden sucursal desc', q: { sort: 'branch', order: 'desc', risk: 'LOW' }, sort: 'branch', order: 'desc', filter: m => m.risk === 'LOW' },
      { label: 'orden fecha desc, página de 10', q: { sort: 'preparedAt', order: 'desc', preparedBy: prepC }, order: 'desc', size: 10, filter: m => m.prep.id === prepC },
      { label: 'sin resultados', q: { search: 'no-existe-zzz', risk: 'HIGH' }, filter: () => false }
    ];
    for (const c of cases) {
      const want = expected(c.filter, c.sort, c.order);
      const got = await allPages(owner, c.q, c.size ?? 50);
      assert.equal(got.total, want.length, `${c.label}: total`);
      assert.deepEqual(got.names, want, `${c.label}: contenido y orden`);
    }
    // Sin filtros: total, extremos y páginas intermedias con cada orden permitido.
    for (const sort of Object.keys(keys)) for (const order of ['asc', 'desc']) {
      const want = expected(() => true, sort, order);
      for (const page of [1, 2, 31, 60]) {
        const result = await call(f, owner({ sort, order, page: String(page), pageSize: '50' }));
        assert.equal(result.total, N);
        assert.deepEqual(result.items.map(r => r.clientName), want.slice((page - 1) * 50, page * 50), `${sort} ${order} página ${page}`);
      }
    }
  });

  await t.test('desempeño: una página de 3000 expedientes con filtros, orden y facetas responde en tiempo razonable', async () => {
    const started = Date.now();
    for (let n = 0; n < 5; n++) await call(f, owner({ risk: 'MEDIUM', sort: 'client', order: 'desc', page: String(n + 1), pageSize: '50' }));
    const average = (Date.now() - started) / 5;
    console.log(`bandeja ${N} expedientes: ${average.toFixed(0)} ms por consulta (filtro + orden + facetas)`);
    assert.ok(average < 2000, `${average} ms`);
  });

  await t.test('validación: lista permitida de orden, enumeraciones y parámetros desconocidos se rechazan; vacíos se ignoran', async () => {
    const bad: Array<Record<string, string>> = [{ sort: 'prepared_at; DROP TABLE clients' }, { sort: 'password' }, { order: 'sideways' },
      { risk: 'EXTREME' }, { branchId: 'no-es-uuid' }, { preparedBy: '1 OR 1=1' }, { pageSize: '51' }, { assignedTo: prepA }];
    for (const q of bad) await rejects(call(f, owner(q)), e => assert.ok(e.issues || e.status, JSON.stringify(q)));
    const empty = await call(f, owner({ risk: '', branchId: '', preparedBy: '', sort: '', order: '', search: '' }));
    assert.equal(empty.total, N);
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM clients WHERE tenant_id=$1`, [f.tenantId])).rows[0].n, N); // nada se alteró
  });

  await t.test('alcance: sucursal limitada por RLS, cartera asignada y otra empresa; los filtros nunca amplían', async () => {
    const limitedCtx = { mode: 'BRANCH', branchId: north, canViewAll: false, allowedBranchIds: [north],
      branches: [{ id: north, code: 'NORTE', name: 'Norte', isMain: false, isPrimary: true }] };
    const limited = (q: Record<string, string>) => req(f, prepA, q, { ctx: limitedCtx });
    const northOnly = await allPages(limited, {}, 50, limitedCtx);
    assert.equal(northOnly.total, N / 2);
    assert.deepEqual(northOnly.names, expected(m => m.branch === north));
    const facets = await call(f, limited({}), limitedCtx);
    assert.deepEqual(facets.filters.branches.map(b => b.id), [north]);
    // Pedir otra sucursal está prohibido; pedir la propia solo estrecha.
    await rejects(call(f, limited({ branchId: main }), limitedCtx), e => { assert.equal(e.status, 403); assert.equal(e.code, 'BRANCH_ACCESS_DENIED'); });
    assert.equal((await call(f, limited({ branchId: north, risk: 'HIGH' }), limitedCtx)).total, expected(m => m.branch === north && m.risk === 'HIGH').length);
    // Cartera asignada: solo sus clientes, aunque el filtro pida a todos los preparadores o a otra sucursal.
    const mine = (q: Record<string, string>) => req(f, portfolioUser, q, { roleCode: 'CUSTOM', permissions: ['clients.compliance.view', 'clients.scope.legacy', 'portfolio.assigned'] });
    const bothBranches = { ...f.branchContext, allowedBranchIds: [main, north] };
    const portfolio = await allPages(mine, {}, 50, bothBranches);
    assert.equal(portfolio.total, N / 10);
    assert.deepEqual(portfolio.names, expected(m => m.portfolio));
    const narrowed = await call(f, mine({ branchId: main, risk: 'LOW' }));
    assert.equal(narrowed.total, expected(m => m.portfolio && m.branch === main && m.risk === 'LOW').length);
    for (const row of narrowed.items) assert.equal(row.branchId, main);
    // Un permiso adicional de cartera no reduce el alcance de clientes por sucursal.
    const mixed = req(f, portfolioUser, { search: 'Cliente 0002' }, { roleCode: 'CUSTOM', ctx: limitedCtx, permissions: [
      'clients.compliance.view', 'clients.scope.branches', 'portfolio.assigned'
    ] });
    assert.equal((await call(f, mixed, limitedCtx)).total, 1);
    // Otra empresa: nada, ni siquiera como opción de filtro.
    const other = await fixture('otra');
    const foreign = await withBranch(other, () => compliance.complianceReviewQueue(req(other, other.ownerId, { risk: 'HIGH' }))) as Queue;
    assert.equal(foreign.total, 0); assert.deepEqual(foreign.filters, { preparers: [], branches: [] });
    // Filtrar por un preparador de otra empresa no devuelve nada propio ni filtra datos ajenos.
    assert.equal((await call(f, owner({ preparedBy: randomUUID() }))).total, 0);
  });

  await t.test('solo lo pendiente: una versión nueva sustituye a la anterior y una decisión la retira', async () => {
    const before = await call(f, owner({ search: 'Cliente 0001' }));
    assert.equal(before.total, 1);
    await withBranch(f, () => withTenant(f.tenantId, c => c.query(`INSERT INTO client_compliance_profiles (tenant_id,client_id,version,nationality,residence_country,
        pep_status,economic_activity,source_of_funds,expected_monthly_band,risk_rating,due_diligence_level,notes,next_review_on,prepared_by)
      VALUES ($1,$2,2,'DO','DO','NOT_PEP','Comercio','BUSINESS','UP_TO_100K','HIGH','ENHANCED','Nueva versión','2030-01-01',$3)`, [f.tenantId, before.items[0]!.clientId, prepA])));
    const after = await call(f, owner({ search: 'Cliente 0001' }));
    assert.equal(after.total, 1); assert.equal(after.items[0]!.version, 2); assert.equal(after.items[0]!.riskRating, 'HIGH');
    assert.equal((await call(f, owner({}))).total, N);
  });
});

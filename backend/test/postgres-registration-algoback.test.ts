import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import test from 'node:test';
import type { Request, Response } from 'express';
import { AlgoBackError } from '../src/modules/subscriptions/algoback/algoback.errors.js';
import { purgeTenant } from './helpers/purge-tenant.js';

/*
 * Registro público con facturación ALGOBACK, contra PostgreSQL real.
 *
 * Incidente: el alta guardaba usuario, empresa, membresía y prueba, y luego
 * la sesión inicial exigía un entitlement confirmado por AlgoBack. Una
 * empresa recién registrada no tiene ninguno —nace al contratar un plan—, así
 * que la respuesta era «La información confirmada de la suscripción no está
 * disponible temporalmente», el frontend no completaba el onboarding, el
 * reintento chocaba con «correo ya registrado» y el login fallaba igual,
 * siempre: para contratar hace falta sesión.
 *
 * Se llaman los handlers reales (registro y login) con DPoP real.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';

function dpopKey() {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return { privateKey: pair.privateKey, publicJwk: pair.publicKey.export({ format: 'jwk' }) as Record<string, string> };
}
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
function dpopProof(key: ReturnType<typeof dpopKey>, uri: string): string {
  const input = `${b64({ typ: 'dpop+jwt', alg: 'ES256', jwk: key.publicJwk })}.${b64({
    htm: 'POST', htu: uri, iat: Math.floor(Date.now() / 1000), jti: randomUUID()
  })}`;
  return `${input}.${sign('sha256', Buffer.from(input), { key: key.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

interface Captured { status: number; body: any }
async function call(
  handler: (req: Request, res: Response, next: (error?: unknown) => void) => unknown,
  path: string,
  body: Record<string, unknown>
): Promise<Captured> {
  const key = dpopKey();
  const uri = `https://api.example.test${path}`;
  const req = {
    method: 'POST', protocol: 'https', originalUrl: path,
    body: { ...body, dpopPublicJwk: key.publicJwk, deviceName: 'prueba' },
    get: (name: string) => name.toLowerCase() === 'host' ? 'api.example.test'
      : name.toLowerCase() === 'dpop' ? dpopProof(key, uri) : undefined
  } as unknown as Request;
  return new Promise((resolve, reject) => {
    const captured: Captured = { status: 200, body: undefined };
    const res = {
      status(code: number) { captured.status = code; return res; },
      json(payload: unknown) { captured.body = payload; resolve(captured); return res; },
      cookie() { return res; }, clearCookie() { return res; }, setHeader() { return res; }
    } as unknown as Response;
    Promise.resolve(handler(req, res, (error?: unknown) => error ? reject(error) : resolve(captured)))
      .catch(reject);
  });
}

test('Registro ALGOBACK: alta, AlgoBack caído, reintento, login y recuperación', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { config } = await import('../src/core/config/environment.js');
  const { postRegister } = await import('../src/modules/auth/registration.service.js');
  const { postLogin } = await import('../src/modules/auth/login.service.js');
  const { AlgoBackProvisioningService } = await import(
    '../src/modules/subscriptions/algoback/algoback-provisioning.service.js'
  );
  const { refreshSubscriptionAccess } = await import(
    '../src/modules/subscriptions/subscription-policy.service.js'
  );
  const deployment = config.DEPLOYMENT as { publicRegistrationEnabled: boolean; subscriptionsEnabled: boolean };
  const original = {
    authority: config.SUBSCRIPTION_BILLING_AUTHORITY,
    registration: deployment.publicRegistrationEnabled,
    subscriptions: deployment.subscriptionsEnabled
  };
  config.SUBSCRIPTION_BILLING_AUTHORITY = 'ALGOBACK';
  deployment.publicRegistrationEnabled = true;
  deployment.subscriptionsEnabled = true;

  const marca = randomUUID().slice(0, 8);
  // RNC válido (dígito verificador de la DGII), distinto por ejecución.
  const rnc = (() => {
    for (;;) {
      const base = `1${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
      const weights = [7, 9, 8, 6, 5, 4, 3, 2];
      const remainder = [...base].reduce((sum, digit, index) => sum + Number(digit) * weights[index]!, 0) % 11;
      const check = remainder === 0 ? 2 : remainder === 1 ? 1 : 11 - remainder;
      if (check < 10) return `${base}${check}`;
    }
  })();
  const alta = {
    customerType: 'COMPANY', documentType: 'RNC', documentNumber: rnc,
    legalName: `Financiera ${marca} SRL`, tradeName: `Financiera ${marca}`,
    organizationName: `Financiera ${marca}`, name: 'Titular Prueba',
    username: `alta${marca}`, email: `alta-${marca}@example.test`,
    password: 'Clave-Segura-2026!x'
  };
  const tenants: string[] = [];
  t.after(async () => {
    config.SUBSCRIPTION_BILLING_AUTHORITY = original.authority;
    deployment.publicRegistrationEnabled = original.registration;
    deployment.subscriptionsEnabled = original.subscriptions;
    const cleanup = await pool.connect();
    try {
      for (const tenant of tenants) {
        // El registro fija el horario predeterminado en la empresa; se suelta
        // antes de purgar para que el horario se pueda borrar.
        await cleanup.query('UPDATE organizations SET default_access_schedule_id = NULL WHERE id = $1', [tenant]);
        await purgeTenant(cleanup, tenant);
      }
      await cleanup.query('DELETE FROM users WHERE email = $1', [alta.email]);
    } finally { cleanup.release(); await pool.end(); }
  });

  const conteo = async () => {
    const result = await pool.query(
      `SELECT (SELECT count(*) FROM users WHERE email = $1)::int AS users,
              (SELECT count(*) FROM organizations WHERE tax_id = $2)::int AS organizations`,
      [alta.email, rnc]
    );
    return result.rows[0] as { users: number; organizations: number };
  };
  const estadoTenant = (tenantId: string) => withTenant(tenantId, async (client) => {
    const result = await client.query(
      `SELECT (SELECT count(*) FROM memberships WHERE tenant_id = $1 AND role = 'OWNER')::int AS owners,
              (SELECT status FROM subscriptions WHERE tenant_id = $1) AS status,
              (SELECT billing_authority FROM subscriptions WHERE tenant_id = $1) AS authority,
              (SELECT provisioning_status FROM algoback_tenant_links WHERE tenant_id = $1) AS link,
              (SELECT count(*) FROM background_jobs WHERE tenant_id = $1 AND job_type = 'ALGOBACK_PROVISIONING')::int AS jobs`,
      [tenantId]
    );
    return result.rows[0] as { owners: number; status: string; authority: string; link: string | null; jobs: number };
  });

  // 1. Alta correcta: sesión abierta y estado de facturación explícito.
  const primera = await call(postRegister, '/api/auth/register', alta);
  assert.equal(primera.status, 201, JSON.stringify(primera.body));
  assert.ok(primera.body.accessToken, 'el registro devuelve sesión');
  const tenantId = primera.body.organization?.id ?? primera.body.user?.organizationId
    ?? primera.body.organizationId;
  const fila = await pool.query('SELECT id FROM organizations WHERE tax_id = $1', [rnc]);
  tenants.push(fila.rows[0].id);
  const tenant = fila.rows[0].id as string;
  if (tenantId) assert.equal(tenantId, tenant);
  assert.equal(primera.body.subscription?.status, 'TRIALING');
  assert.equal(primera.body.subscription?.billingConfirmation, 'PENDING');
  assert.equal(primera.body.subscription?.canWrite, true);
  assert.deepEqual(await conteo(), { users: 1, organizations: 1 });
  let estado = await estadoTenant(tenant);
  assert.deepEqual({ ...estado }, { owners: 1, status: 'TRIALING', authority: 'ALGOBACK', link: 'WAITING_FISCAL_ID', jobs: 1 });

  // 2. AlgoBack no disponible después de crear el usuario: el alta del cliente
  //    en AlgoBack falla, y la cuenta sigue funcionando en su prueba.
  const caido = new AlgoBackProvisioningService({
    request: async () => { throw new AlgoBackError('TRANSPORT', 'ALGOBACK_TIMEOUT', null, true, false); }
  } as never);
  await assert.rejects(caido.provisionTenant(tenant), (error: unknown) => error instanceof AlgoBackError);
  estado = await estadoTenant(tenant);
  assert.equal(estado.link, 'FAILED_RETRYABLE');
  const acceso = await withTenant(tenant, (client) => refreshSubscriptionAccess(client, tenant));
  assert.equal(acceso?.billingConfirmation, 'PENDING');
  assert.equal(acceso?.canWrite, true);
  assert.equal(acceso?.planRestrictions.scope, 'TRIAL');

  // 3. Login posterior: entra, con el estado pendiente a la vista.
  const login = await call(postLogin, '/api/auth/login', { identifier: alta.username, password: alta.password });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  assert.ok(login.body.accessToken);
  assert.equal(login.body.subscription?.billingConfirmation, 'PENDING');

  // 3b. Pantalla de Suscripción y escrituras de la cuenta en prueba. Antes
  //     refreshIfNeeded lanzaba ALGOBACK_ENTITLEMENT_NOT_LINKED (503) porque
  //     no hay suscripción AlgoBack que refrescar, y la página no cargaba.
  const { getSubscription } = await import('../src/modules/subscriptions/subscriptions.service.js');
  const { requireWritableSubscription } = await import('../src/modules/subscriptions/subscription.middleware.js');
  const { AlgoBackEntitlementService } = await import('../src/modules/subscriptions/algoback/algoback-catalog.service.js');
  const sinRed = { request: async () => { throw new Error('no debe llamar a AlgoBack'); } } as never;
  // Configuración AlgoBack ficticia, como en el servidor: el handler crea su
  // cliente. Apunta a un puerto cerrado; la prueba falla si se usara la red.
  const algobackConfig = {
    url: config.ALGOBACK_BILLING_API_BASE_URL, key: config.ALGOBACK_BILLING_API_KEY,
    secret: config.ALGOBACK_BILLING_HMAC_SECRET
  };
  config.ALGOBACK_BILLING_API_BASE_URL = 'http://127.0.0.1:1';
  config.ALGOBACK_BILLING_API_KEY = 'clave-de-prueba-sin-valor';
  config.ALGOBACK_BILLING_HMAC_SECRET = 'secreto-de-prueba-sin-valor-alguno-0001';
  t.after(() => {
    config.ALGOBACK_BILLING_API_BASE_URL = algobackConfig.url;
    config.ALGOBACK_BILLING_API_KEY = algobackConfig.key;
    config.ALGOBACK_BILLING_HMAC_SECRET = algobackConfig.secret;
  });
  assert.equal(await new AlgoBackEntitlementService(sinRed).refreshIfNeeded(tenant), null);
  const owner = await pool.query('SELECT id FROM users WHERE email = $1', [alta.email]);
  const autenticada = (method: string, path: string) => ({
    method, path, auth: { tenantId: tenant, userId: owner.rows[0].id, role: 'OWNER' }
  }) as unknown as Request;
  const pagina = await new Promise<Captured>((resolve, reject) => {
    const captured: Captured = { status: 200, body: undefined };
    const res = {
      locals: {},
      status(code: number) { captured.status = code; return res; },
      json(payload: unknown) { captured.body = payload; resolve(captured); return res; }
    } as unknown as Response;
    Promise.resolve(getSubscription(autenticada('GET', '/subscription'), res,
      (error?: unknown) => error ? reject(error) : resolve(captured))).catch(reject);
  });
  assert.equal(pagina.status, 200, JSON.stringify(pagina.body));
  assert.equal(pagina.body.billingConfirmation, 'PENDING');
  assert.equal(pagina.body.status, 'TRIALING');
  const escritura = await new Promise<string>((resolve, reject) => {
    const res = {
      locals: {},
      status(code: number) { return { json: (body: any) => resolve(`${code} ${body?.code}`) }; }
    } as unknown as Response;
    Promise.resolve(requireWritableSubscription(autenticada('POST', '/clients'), res,
      (error?: unknown) => error ? reject(error) : resolve('next'))).catch(reject);
  });
  assert.equal(escritura, 'next', 'la cuenta en prueba puede escribir');

  // 4. Reintento del mismo registro: misma cuenta, sesión, sin duplicados.
  const reintento = await call(postRegister, '/api/auth/register', alta);
  assert.equal(reintento.status, 200, JSON.stringify(reintento.body));
  assert.ok(reintento.body.accessToken);
  assert.deepEqual(await conteo(), { users: 1, organizations: 1 });
  estado = await estadoTenant(tenant);
  assert.equal(estado.owners, 1);
  assert.equal(estado.jobs, 1, 'el reintento no encola otro alta en AlgoBack');

  // Con otra contraseña no es el mismo registro: 409 sin revelar nada más.
  const ajeno = await call(postRegister, '/api/auth/register', { ...alta, password: 'Otra-Clave-2026!zz' });
  assert.equal(ajeno.status, 409);
  assert.equal(ajeno.body.code, 'EMAIL_ALREADY_REGISTERED');
  assert.equal(ajeno.body.accessToken, undefined);
  assert.deepEqual(await conteo(), { users: 1, organizations: 1 });

  // 5. Recuperación de un registro parcial: la cuenta quedó sin vínculo ni
  //    job de AlgoBack (lo que dejaba un alta interrumpida). Repetir el alta
  //    los completa y abre sesión; el login también funciona.
  await withTenant(tenant, async (client) => {
    await client.query(`DELETE FROM background_jobs WHERE tenant_id = $1 AND job_type = 'ALGOBACK_PROVISIONING'`, [tenant]);
    await client.query('DELETE FROM algoback_operations WHERE tenant_id = $1', [tenant]);
    await client.query('DELETE FROM algoback_tenant_links WHERE tenant_id = $1', [tenant]);
  });
  const recuperacion = await call(postRegister, '/api/auth/register', alta);
  assert.equal(recuperacion.status, 200, JSON.stringify(recuperacion.body));
  assert.ok(recuperacion.body.accessToken);
  estado = await estadoTenant(tenant);
  assert.equal(estado.link, 'WAITING_FISCAL_ID');
  assert.equal(estado.jobs, 1);
  assert.deepEqual(await conteo(), { users: 1, organizations: 1 });
  const loginFinal = await call(postLogin, '/api/auth/login', { identifier: alta.email, password: alta.password });
  assert.equal(loginFinal.status, 200);
});

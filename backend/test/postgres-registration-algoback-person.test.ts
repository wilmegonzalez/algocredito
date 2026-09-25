import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import test from 'node:test';
import type { Request, Response } from 'express';
import { AlgoBackError } from '../src/modules/subscriptions/algoback/algoback.errors.js';
import { purgeTenant } from './helpers/purge-tenant.js';

/*
 * Registro público PERSON con facturación ALGOBACK, contra PostgreSQL real.
 * Mismo arnés que postgres-registration-algoback.test.ts (handler real y DPoP
 * real); archivo propio porque cada uno cierra el pool compartido al acabar.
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

/*
 * Persona física de extremo a extremo: registro → alta del cliente en AlgoBack
 * (el job ALGOBACK_PROVISIONING) → prueba local → agregar tarjeta.
 *
 * Incidente: una cuenta PERSON quedaba en WAITING_FISCAL_ID sin
 * algoback_tenant_id y «agregar tarjeta» terminaba en ALGOBACK_TENANT_NOT_LINKED.
 * Para AlgoBack no importa si el titular es persona o empresa.
 */
test('Registro ALGOBACK PERSON: alta remota, prueba y sesión para agregar tarjeta', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { config } = await import('../src/core/config/environment.js');
  const { postRegister } = await import('../src/modules/auth/registration.service.js');
  const { AlgoBackProvisioningService } = await import(
    '../src/modules/subscriptions/algoback/algoback-provisioning.service.js'
  );
  const deployment = config.DEPLOYMENT as { publicRegistrationEnabled: boolean; subscriptionsEnabled: boolean };
  const original = {
    authority: config.SUBSCRIPTION_BILLING_AUTHORITY, modal: config.ALGOBACK_BILLING_MODAL_BASE_URL,
    registration: deployment.publicRegistrationEnabled, subscriptions: deployment.subscriptionsEnabled
  };
  config.SUBSCRIPTION_BILLING_AUTHORITY = 'ALGOBACK';
  config.ALGOBACK_BILLING_MODAL_BASE_URL = 'https://pagos.example.test';
  deployment.publicRegistrationEnabled = true;
  deployment.subscriptionsEnabled = true;

  const marca = randomUUID().slice(0, 8);
  // Cédula válida (Luhn de la JCE), distinta por ejecución.
  const cedula = (() => {
    const base = `001${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
    const sum = [...base].reduce((total, digit, index) => {
      const value = Number(digit) * (index % 2 === 0 ? 1 : 2);
      return total + (value > 9 ? value - 9 : value);
    }, 0);
    return `${base}${(10 - (sum % 10)) % 10}`;
  })();
  const alta = {
    customerType: 'PERSON', documentType: 'CEDULA', documentNumber: cedula,
    firstName: 'Persona', lastName: `Prueba ${marca}`,
    organizationName: `Prestamista ${marca}`, name: 'Persona Prueba',
    username: `persona${marca}`, email: `persona-${marca}@example.test`,
    password: 'Clave-Segura-2026!x'
  };
  const tenants: string[] = [];
  t.after(async () => {
    config.SUBSCRIPTION_BILLING_AUTHORITY = original.authority;
    config.ALGOBACK_BILLING_MODAL_BASE_URL = original.modal;
    deployment.publicRegistrationEnabled = original.registration;
    deployment.subscriptionsEnabled = original.subscriptions;
    const cleanup = await pool.connect();
    try {
      for (const tenant of tenants) {
        await cleanup.query('UPDATE organizations SET default_access_schedule_id = NULL WHERE id = $1', [tenant]);
        await purgeTenant(cleanup, tenant);
      }
      await cleanup.query('DELETE FROM users WHERE email = $1', [alta.email]);
    } finally { cleanup.release(); await pool.end(); }
  });

  const registro = await call(postRegister, '/api/auth/register', alta);
  assert.equal(registro.status, 201, JSON.stringify(registro.body));
  const fila = await pool.query(`SELECT id FROM organizations WHERE tax_id = $1 AND entity_type = 'PERSON'`, [cedula]);
  const tenant = fila.rows[0].id as string;
  tenants.push(tenant);
  assert.equal(registro.body.subscription?.status, 'TRIALING');

  const vinculo = () => withTenant(tenant, async (client) => (await client.query(
    'SELECT provisioning_status AS status, algoback_tenant_id AS remote FROM algoback_tenant_links WHERE tenant_id = $1',
    [tenant])).rows[0] as { status: string; remote: string | null });
  assert.equal((await vinculo()).status, 'PENDING', 'nace pendiente de alta, no esperando identificación fiscal');

  // AlgoBack: acepta el cliente sin rnc y crea la sesión de pago.
  const remoteId = 800000 + Math.floor(Math.random() * 99999);
  const enviados: Array<{ operation: string; body: any }> = [];
  const algoback = { request: async (input: { operation: string; body?: any }) => {
    enviados.push({ operation: input.operation, body: input.body });
    if (input.operation === 'CREATE_CUSTOMER') return { success: true, data: { tenant_id: remoteId, nombre: input.body.nombre } };
    if (input.operation === 'CREATE_PAYMENT_SESSION') {
      return { success: true, data: { token: 'token-efimero-de-prueba-0002', expira_en: '2099-01-01T00:00:00Z' } };
    }
    throw new AlgoBackError('TRANSPORT', 'ALGOBACK_UNAVAILABLE', null, true);
  } } as never;
  const service = new AlgoBackProvisioningService(algoback);

  // Lo mismo que hace el job ALGOBACK_PROVISIONING.
  const linked = await service.provisionTenant(tenant);
  assert.equal(linked?.externalTenantId, String(remoteId));
  const estado = await vinculo();
  assert.equal(estado.remote, String(remoteId));
  assert.notEqual(estado.status, 'WAITING_FISCAL_ID');
  const alta_remota = enviados.find(item => item.operation === 'CREATE_CUSTOMER')!;
  assert.equal(alta_remota.body.rnc, undefined, 'la cédula no se manda como rnc');
  assert.ok(!JSON.stringify(alta_remota.body).includes(cedula));

  // Prueba local sin suscripción remota: agregar tarjeta funciona.
  const sesion = await service.createPaymentSession({ tenantId: tenant, purpose: 'agregar_tarjeta' });
  assert.equal(sesion.token, 'token-efimero-de-prueba-0002');
  assert.deepEqual(enviados.at(-1), {
    operation: 'CREATE_PAYMENT_SESSION', body: { tenant_id: remoteId, proposito: 'agregar_tarjeta' }
  });
});

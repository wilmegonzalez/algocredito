#!/usr/bin/env node
/**
 * Login real del panel (contraseña + TOTP) contra el API Admin instalado, como
 * lo haría el Nginx privado: TCP desde loopback con X-Real-IP de la red VPN.
 * Solo para el ensayo desechable admin-deploy-local.test.sh. Secretos por entorno,
 * nunca por argv: ADMIN_LOGIN_PASSWORD, ADMIN_LOGIN_TOTP_SECRET (Base32).
 *
 *   node admin-deploy-login.mjs <puerto> <origen https> <correo> <X-Real-IP>
 */
import { createHmac } from 'node:crypto';

const [port, origin, email, realIp] = process.argv.slice(2);
const password = process.env.ADMIN_LOGIN_PASSWORD;
const secret = process.env.ADMIN_LOGIN_TOTP_SECRET;
if (!port || !origin || !email || !realIp || !password || !secret) { console.error('uso incorrecto'); process.exit(64); }

function base32(text) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const char of text.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(char).toString(2).padStart(5, '0');
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}
function totp(step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac('sha1', base32(secret)).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  return String(((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000)).padStart(6, '0');
}

let cookie = '';
let csrf = '';
async function call(method, path, body) {
  const response = await fetch(`http://127.0.0.1:${port}/admin-api${path}`, {
    method, redirect: 'manual',
    headers: { 'X-Real-IP': realIp, origin, ...(cookie ? { cookie } : {}), ...(csrf && method !== 'GET' ? { 'x-csrf-token': csrf } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const setCookie = response.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, setCookie };
}

const result = {};
const login = await call('POST', '/auth/login', { email, password });
result.login = login.status;
result.secureCookie = /;\s*Secure/i.test(login.setCookie ?? '') && /;\s*HttpOnly/i.test(login.setCookie ?? '');
// El alta consumió el paso actual: se usa el siguiente para no reutilizar el contador.
const step = Math.floor(Date.now() / 30_000);
let mfa = await call('POST', '/auth/mfa', { code: totp(step + 1) });
if (mfa.status !== 200) {
  await new Promise((resolve) => setTimeout(resolve, 31_000));
  mfa = await call('POST', '/auth/mfa', { code: totp(Math.floor(Date.now() / 30_000)) });
}
result.mfa = mfa.status;
csrf = mfa.body?.csrfToken ?? '';
result.session = (await call('GET', '/auth/session')).status;
const tenants = await call('GET', '/tenants');
result.tenants = tenants.status;
result.tenantCount = Array.isArray(tenants.body?.items) ? tenants.body.items.length : (Array.isArray(tenants.body) ? tenants.body.length : null);
result.platformStatus = (await call('GET', '/platform/status')).status;
const withCsrf = csrf; csrf = '';
// Una mutación con sesión pero sin token CSRF se rechaza (cerrar la propia sesión no lo exige, por diseño).
result.mutationWithoutCsrf = (await call('POST', '/requests', {})).status;
csrf = withCsrf;
result.logout = (await call('POST', '/auth/logout', {})).status;
result.afterLogout = (await call('GET', '/auth/session')).status;
console.log(JSON.stringify(result));

#!/usr/bin/env node
/**
 * Comprobación de salud del API Admin, solo por loopback y sin dependencias.
 *
 *   node admin-health.mjs <admin.env> [--wait SEGUNDOS]
 *
 * El panel aplica ADMIN_ALLOWED_CIDRS también a /admin-api/health. En despliegue
 * privado la red permitida es la VPN y loopback no está en la lista: la sonda
 * actúa entonces como el Nginx local de confianza (ADMIN_TRUSTED_PROXY) y envía
 * X-Real-IP con la primera dirección de la primera red permitida. No amplía las
 * redes ni lee X-Forwarded-For; cualquier proceso local ya es de confianza para
 * el proxy por diseño. Salida 0 solo con HTTP 200 y {status:"ok",service:"algocredito-admin"}.
 */
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';

const [file, ...rest] = process.argv.slice(2);
if (!file) { console.error('Uso: admin-health.mjs <admin.env> [--wait SEGUNDOS]'); process.exit(64); }
const waitIndex = rest.indexOf('--wait');
const waitSeconds = waitIndex >= 0 ? Number(rest[waitIndex + 1]) : 0;
if (!Number.isFinite(waitSeconds) || waitSeconds < 0 || waitSeconds > 300) { console.error('--wait fuera de rango'); process.exit(64); }

const env = {};
for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
  const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
  if (match && !line.trim().startsWith('#')) env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
}
const host = env.ADMIN_BIND_HOST || '127.0.0.1';
const port = Number(env.ADMIN_PORT || 4310);
const cidrs = (env.ADMIN_ALLOWED_CIDRS || '127.0.0.1/32,::1/128').split(/[\s,]+/).filter(Boolean);
const loopbackAllowed = cidrs.some((c) => c === '127.0.0.1/32' || c.startsWith('127.') || c === '::1/128');

function firstHost(cidr) {
  const [address, prefixText] = cidr.split('/');
  const prefix = Number(prefixText);
  if (net.isIPv4(address)) {
    const value = address.split('.').reduce((acc, octet) => (acc << 8n) | BigInt(Number(octet)), 0n);
    const candidate = prefix >= 31 ? value : value + 1n;
    return [24n, 16n, 8n, 0n].map((shift) => String((candidate >> shift) & 255n)).join('.');
  }
  if (net.isIPv6(address)) return prefix >= 127 ? address : address.replace(/::$/, '::1');
  return null;
}
const headers = {};
if (!loopbackAllowed) {
  if (!env.ADMIN_TRUSTED_PROXY) { console.error('Loopback no está permitido y no hay ADMIN_TRUSTED_PROXY: no hay sonda local posible.'); process.exit(2); }
  const probe = firstHost(cidrs[0]);
  if (!probe) { console.error('Primera red permitida no interpretable.'); process.exit(2); }
  headers['X-Real-IP'] = probe;
}
const localAddress = env.ADMIN_TRUSTED_PROXY && !loopbackAllowed ? env.ADMIN_TRUSTED_PROXY : undefined;

function probe() {
  return new Promise((resolve) => {
    const request = http.get({ host, port, path: '/admin-api/health', headers, localAddress, timeout: 3000 }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk.slice(0, 4096); });
      response.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          resolve(response.statusCode === 200 && parsed.status === 'ok' && parsed.service === 'algocredito-admin'
            ? { ok: true } : { ok: false, detail: `HTTP ${response.statusCode} ${String(parsed.code ?? '')}` });
        } catch { resolve({ ok: false, detail: `HTTP ${response.statusCode} sin JSON` }); }
      });
    });
    request.on('timeout', () => { request.destroy(); resolve({ ok: false, detail: 'timeout' }); });
    request.on('error', (error) => resolve({ ok: false, detail: error.code || error.message }));
  });
}

const deadline = Date.now() + waitSeconds * 1000;
for (;;) {
  const result = await probe();
  if (result.ok) { console.log(`Admin API sano en ${host}:${port}.`); process.exit(0); }
  if (Date.now() >= deadline) { console.error(`Admin API no sano en ${host}:${port}: ${result.detail}`); process.exit(1); }
  await new Promise((resolve) => setTimeout(resolve, 1000));
}

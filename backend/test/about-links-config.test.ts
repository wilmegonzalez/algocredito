import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/*
 * Enlaces opcionales de «Acerca de» (VENDOR_URL, SUPPORT_*, LEGAL_*).
 *
 * La plantilla de despliegue escribía `VENDOR_URL=` y `SUPPORT_EMAIL=` vacíos
 * cuando no se configuraban, y el backend los validaba como URL y correo: el
 * texto vacío fallaba y el API no arrancaba. Vacío es «no configurado»; un
 * valor presente sigue teniendo que ser válido.
 */
const root = fileURLToPath(new URL('../', import.meta.url));
const base = {
  PATH: process.env.PATH, NODE_ENV: 'test', DOTENV_CONFIG_PATH: '/dev/null',
  DATABASE_URL: 'postgresql://test@127.0.0.1/test', JWT_SECRET: 'test-jwt-secret-never-use-in-production',
  BILLING_PROVIDER: 'NONE'
};
const KEYS = [
  'VENDOR_URL', 'SUPPORT_HELP_URL', 'SUPPORT_EMAIL', 'SUPPORT_ISSUE_URL',
  'LEGAL_PRIVACY_URL', 'LEGAL_TERMS_URL', 'LEGAL_COOKIES_URL', 'LEGAL_LICENSES_URL'
] as const;

function load(extra: Record<string, string>) {
  return spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
    `import { config } from './src/core/config/environment.ts';
     const keys = ${JSON.stringify(KEYS)};
     console.log(JSON.stringify(Object.fromEntries(keys.map((k) => [k, config[k] ?? null]))));`],
  { cwd: root, env: { ...base, ...extra }, encoding: 'utf8', timeout: 15000 });
}

test('los enlaces de «Acerca de» vacíos equivalen a no configurados', () => {
  const vacios = Object.fromEntries(KEYS.map((key, index) => [key, index % 2 ? '' : '   ']));
  const result = load(vacios);
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '{}');
  for (const key of KEYS) assert.equal(config[key], null, key);
});

test('los enlaces de «Acerca de» definidos se conservan', () => {
  const result = load({
    VENDOR_URL: 'https://algoback.com',
    SUPPORT_HELP_URL: 'https://ayuda.algoback.com',
    SUPPORT_EMAIL: 'soporte@algoback.com',
    SUPPORT_ISSUE_URL: 'https://soporte.algoback.com/nuevo-caso?origen=app&v=1',
    LEGAL_PRIVACY_URL: 'https://algoback.com/privacidad',
    LEGAL_TERMS_URL: 'https://algoback.com/terminos',
    LEGAL_COOKIES_URL: 'https://algoback.com/cookies',
    LEGAL_LICENSES_URL: 'https://algoback.com/algocredito/licencias'
  });
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '{}');
  assert.equal(config.SUPPORT_EMAIL, 'soporte@algoback.com');
  assert.equal(config.SUPPORT_ISSUE_URL, 'https://soporte.algoback.com/nuevo-caso?origen=app&v=1');
  assert.equal(config.LEGAL_LICENSES_URL, 'https://algoback.com/algocredito/licencias');
});

test('un enlace o correo de «Acerca de» mal escrito sigue impidiendo arrancar', () => {
  for (const [key, value] of [
    ['VENDOR_URL', 'algoback.com'],
    ['LEGAL_TERMS_URL', 'no es una url'],
    ['SUPPORT_EMAIL', 'soporte-sin-arroba']
  ] as const) {
    const result = load({ [key]: value });
    assert.notEqual(result.status, 0, `${key}=${value} debía rechazarse`);
    assert.match(result.stderr, new RegExp(key));
  }
});

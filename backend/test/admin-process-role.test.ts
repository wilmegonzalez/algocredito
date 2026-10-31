import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * El panel (APP_PROCESS_ROLE=admin) arranca en producción sin las credenciales de
 * facturación del API público; el API público nunca acepta esa marca.
 * Procesos hijo reales: la configuración se evalúa al importar el módulo.
 */
const backend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const base = {
  PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', DOTENV_CONFIG_PATH: '/dev/null',
  DATABASE_URL: 'postgresql://build:no-real-password-0001@127.0.0.1:1/build',
  JWT_SECRET: 'admin-process-role-test-only-never-production-0001',
  MFA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64url'),
  MALWARE_SCANNER: 'clamdscan', WEB_URL: 'https://credito.example.test', NODE_ENV: 'production',
  FILE_STORAGE_ROOT: '/var/lib/algocredito/private-files'
};
function importConfig(extra: Record<string, string>) {
  return spawnSync(process.execPath, ['--import', 'tsx', '-e', "await import('./src/core/config/environment.ts'); console.log('CONFIG_OK')"],
    { cwd: backend, env: { ...base, ...extra }, encoding: 'utf8', timeout: 60_000 });
}

test('producción CLOUD sin AlgoBack: el API público se rechaza y el proceso Admin no hereda esa exigencia', () => {
  const publicApi = importConfig({});
  assert.notEqual(publicApi.status, 0);
  assert.match(publicApi.stderr, /CLOUD en producción requiere SUBSCRIPTION_BILLING_AUTHORITY=ALGOBACK/);
  assert.notEqual(importConfig({APP_PROCESS_ROLE:'admin'}).status,0,'una variable sola no acredita el entrypoint Admin');
  const {JWT_SECRET:_jwt,MFA_ENCRYPTION_KEY:_mfa,DATABASE_URL:_database,...adminEnv}=base;
  const admin=spawnSync(process.execPath,['--import','tsx','-e',"await import('./src/admin/bootstrap-env.ts');await import('./src/core/config/environment.ts');console.log('CONFIG_OK')"],{
    cwd:backend,encoding:'utf8',timeout:60_000,env:{...adminEnv,ADMIN_DATABASE_URL:'postgresql://admin_runtime@127.0.0.1:1/algocredito_admin',ADMIN_PUBLIC_WEB_URL:'https://credito.example.test'}
  });
  assert.equal(admin.status, 0, admin.stderr);
  assert.match(admin.stdout, /CONFIG_OK/);
  const other = importConfig({ APP_PROCESS_ROLE: 'worker' });
  assert.notEqual(other.status, 0, 'solo la marca exacta del panel queda exenta');
});

test('el API público se niega a arrancar con APP_PROCESS_ROLE (antes de tocar la base)', () => {
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: backend, encoding: 'utf8', timeout: 60_000,
    env: { ...base, NODE_ENV: 'test', WEB_URL: 'http://localhost:4200', APP_PROCESS_ROLE: 'admin', PORT: '1' }
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /APP_PROCESS_ROLE no se admite en el API público/);
});


test('Admin rechaza credenciales AlgoBack, secretos públicos y entornos que mezclan procesos',()=>{
  const {JWT_SECRET:_jwt,MFA_ENCRYPTION_KEY:_mfa,DATABASE_URL:_database,...adminEnv}=base;
  for(const forbidden of ['ALGOBACK_BILLING_API_KEY','ALGOBACK_BILLING_HMAC_SECRET','JWT_SECRET','MFA_ENCRYPTION_KEY','REFRESH_TOKEN_PEPPER_PREVIOUS','REGULATORY_DATABASE_URL','MIGRATION_DATABASE_URL']){
    const result=spawnSync(process.execPath,['--import','tsx','-e',"await import('./src/admin/bootstrap-env.ts')"],{cwd:backend,encoding:'utf8',timeout:60_000,env:{...adminEnv,ADMIN_DATABASE_URL:'postgresql://admin@127.0.0.1:1/algocredito_admin',[forbidden]:'not-a-real-secret-for-tests-only'}});
    assert.notEqual(result.status,0,forbidden);assert.match(result.stderr,new RegExp(forbidden+' no debe configurarse'));
  }
});

test('recuperación MFA local rechaza ejecución sin terminal antes de conectar o generar secretos', () => {
  const {JWT_SECRET:_jwt,MFA_ENCRYPTION_KEY:_mfa,DATABASE_URL:_database,...adminEnv}=base;
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/admin/cli.ts', 'recover-mfa',
    '--email', 'synthetic@example.test', '--confirm-email', 'synthetic@example.test'], {
    cwd: backend, encoding: 'utf8', timeout: 15_000,
    env: { ...adminEnv, ADMIN_DATABASE_URL: 'postgresql://admin@127.0.0.1:1/algocredito_admin' }
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /terminal interactiva/);
  assert.ok(!result.stderr.includes('otpauth://'));
  assert.ok(!result.stdout.includes('recovered'));
});

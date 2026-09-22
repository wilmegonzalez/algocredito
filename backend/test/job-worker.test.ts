import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  JOB_HANDLERS,
  getJobWorkerHealth,
  sanitizeJobError
} from '../src/modules/operations/job-worker.service.js';
import { provisioningJobKey } from '../src/modules/subscriptions/algoback/algoback-provisioning.service.js';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file: string) =>
  readFileSync(path.join(backendRoot, file), 'utf8');

test('el error de un trabajo nunca expone SQL ni rutas internas', () => {
  const raw = new Error(
    'error: SELECT id FROM payments WHERE tenant_id = $1 falló en '
    + '/Users/alguien/algocredito/src/modules/payments/x.ts'
  );
  const clean = sanitizeJobError(raw);

  assert.doesNotMatch(clean, /SELECT|FROM|WHERE/);
  assert.doesNotMatch(clean, /\/Users/);
  assert.match(clean, /\[ruta\]/);
});

test('un error sin mensaje sigue produciendo algo legible', () => {
  assert.equal(
    sanitizeJobError(null),
    'El trabajo falló por un error desconocido.'
  );
  assert.equal(
    sanitizeJobError(new Error('   ')),
    'El trabajo falló por un error desconocido.'
  );
});

test('el mensaje sanitizado se recorta para no llenar la tabla', () => {
  const clean = sanitizeJobError(new Error('x'.repeat(1000)));
  assert.ok(clean.length <= 300);
});

test('la conciliación se ejecuta como trabajo, no en la petición web', () => {
  assert.ok(Object.keys(JOB_HANDLERS).includes('RECONCILIATION_SCAN'));
});

test('health del worker expone estado agregado, no errores ni payloads', () => {
  const health = getJobWorkerHealth();
  assert.ok(['UP', 'DEGRADED', 'DOWN'].includes(health.status));
  assert.equal('error' in health, false);
  assert.equal('payload' in health, false);
  assert.equal('tenantId' in health, false);
});

test('API operacional permanece bajo autenticación M2M', () => {
  const routes = source('src/modules/internal-platform/internal-platform.routes.ts');
  assert.match(routes, /use\(requireInternalMachine\)[\s\S]*get\('\/operations\/health'/);
});

test('el worker respeta el aislamiento en vez de saltárselo', () => {
  const worker = source('src/modules/operations/job-worker.service.ts');
  const migration = readFileSync(
    path.join(
      backendRoot, '..', 'algocredito-database',
      'algocredito_upgrade_068_work_queue_and_jobs.sql'
    ),
    'utf8'
  );

  // Toma el trabajo dentro del contexto de la empresa: nunca consulta la
  // cola sin `withTenant`.
  assert.match(worker, /withTenant\(tenantId, async \(client\)/);
  assert.match(worker, /claim_background_job_068\(\$1::uuid, \$2::text\[\]\)/);

  // La función no es SECURITY DEFINER: si lo fuera, estaría evitando la RLS.
  const claim = migration.slice(
    migration.indexOf('CREATE OR REPLACE FUNCTION claim_background_job_068'),
    migration.indexOf('DROP FUNCTION IF EXISTS claim_background_job_068(text[])')
  );
  assert.doesNotMatch(claim, /SECURITY DEFINER/);
  assert.match(claim, /FOR UPDATE SKIP LOCKED/);
});

test('provisioning se deduplica por identidad sin guardar el RNC en la clave',()=>{
  const input={tenantId:'550e8400-e29b-41d4-a716-446655440000',
    entityType:'COMPANY',taxIdType:'RNC',taxId:'130862346'};
  const first=provisioningJobKey(input);
  assert.equal(first,provisioningJobKey(input));
  assert.notEqual(first,provisioningJobKey({...input,taxId:'130862354'}));
  assert.doesNotMatch(first,/130862346/);
});

test('el worker recupera solo provisioning externo RUNNING abandonado',()=>{
  const worker=source('src/modules/operations/job-worker.service.ts');
  assert.match(worker,/job_type='ALGOBACK_PROVISIONING'[\s\S]*status='RUNNING'/);
  assert.match(worker,/started_at < CURRENT_TIMESTAMP-interval '5 minutes'/);
});

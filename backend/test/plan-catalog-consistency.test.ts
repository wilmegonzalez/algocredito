import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { COMMERCIAL_PLAN_CODES, EXTERNAL_PLAN_CODES, DEV_REFERENCE_MODULES_BY_EXTERNAL_PLAN, PLAN_EXTERNAL_MAPPING } from '../src/modules/subscriptions/plan-catalog.contract.js';
import { OPTIONAL_MODULE_KEYS, TRIAL_DEFAULT_LIMITS } from '../src/modules/subscriptions/plan-limits.service.js';
import { commercialModuleSchema } from '../src/modules/subscriptions/algoback/algoback.schemas.js';
import { LIVE_LOAN_STATUSES } from '../src/shared/loan-status.js';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const workspace=path.resolve(root,'..');
const read=(relative:string)=>readFileSync(path.join(workspace,relative),'utf8');
const migration=read('database/algocredito_upgrade_110_definitive_plans.sql');
const verify=read('database/algocredito_verify_110_definitive_plans.sql');
const cleanup=read('database/algocredito_upgrade_112_remove_legacy_plans.sql');
const cleanupPreflight=read('database/algocredito_preflight_112_remove_legacy_plans.sql');
const frontendModules=read('frontend/src/app/core/plan-modules.ts');

test('contrato contiene cuatro códigos internos y externos exactos',()=>{
  assert.deepEqual([...COMMERCIAL_PLAN_CODES],['ESSENTIAL','PROFESSIONAL','ADVANCED','ENTERPRISE']);
  assert.deepEqual([...EXTERNAL_PLAN_CODES],['esencial','profesional','avanzado','empresarial']);
  assert.deepEqual(PLAN_EXTERNAL_MAPPING,{ESSENTIAL:'esencial',PROFESSIONAL:'profesional',ADVANCED:'avanzado',ENTERPRISE:'empresarial'});
});

test('referencia de módulos (simulador) cubre solo los seis códigos conocidos',()=>{
  assert.deepEqual(DEV_REFERENCE_MODULES_BY_EXTERNAL_PLAN.esencial,[]);
  assert.deepEqual(DEV_REFERENCE_MODULES_BY_EXTERNAL_PLAN.profesional,['collections','portfolio','cash']);
  for (const code of ['avanzado','empresarial'] as const) assert.deepEqual(DEV_REFERENCE_MODULES_BY_EXTERNAL_PLAN[code],['collections','portfolio','cash','accounting','employees','payroll']);
  assert.deepEqual(new Set(Object.values(DEV_REFERENCE_MODULES_BY_EXTERNAL_PLAN).flat()),new Set(OPTIONAL_MODULE_KEYS));
  const canonical=read('backend/src/shared/entitlements.contract.ts');
  const generated=read('frontend/src/app/shared/models/entitlements.contract.ts');
  assert.equal(generated, '// Generated from backend/src/shared/entitlements.contract.ts; do not edit.\n'+canonical);
  assert.match(frontendModules,/OPTIONAL_FEATURE_CATALOG/);

});

test('migración 110 fija precios, límites, nombres y mappings definitivos',()=>{
  const expected=[
    ['ESSENTIAL','Esencial','12.00','120.00','2,500,500,1,3'],
    ['PROFESSIONAL','Profesional','24.00','240.00','8,5000,5000,5,15'],
    ['ADVANCED','Avanzado','39.00','390.00','20,15000,15000,12,40'],
    ['ENTERPRISE','Empresarial','69.00','690.00','NULL,NULL,NULL,NULL,NULL']
  ];
  for (const [code,name,monthly,yearly,limits] of expected) assert.match(migration,new RegExp(`'${code}','${name}','USD',${monthly},${yearly},${limits}`));
  assert.match(migration,/UPDATE plans SET is_active=false,is_listed=false[\s\S]*'STARTER','PRO','BUSINESS'/);
  assert.match(verify,/count\(\*\) FROM algoback_plan_mappings WHERE status='ACTIVE' AND external_plan_code<>'internal_full'\)<>4/);
});

test('migración 112 elimina filas legacy y cierra códigos externos runtime',()=>{
  assert.match(cleanup,/DELETE FROM plans WHERE code IN \('STARTER','PRO','BUSINESS'\)/);
  assert.match(cleanup,/external_plan_code IN \('esencial','profesional','avanzado','empresarial'\)/);
  assert.match(cleanupPreflight,/subscriptions[\s\S]*subscription_entitlement_snapshots[\s\S]*plan_store_products/);
});

test('TRIAL conserva 1,5,5,1,3, siete días y módulos vacíos',()=>{
  assert.deepEqual(TRIAL_DEFAULT_LIMITS,{loans:5,clients:5,branches:1,users:1});
  assert.match(migration,/code='TRIAL'/);
  assert.match(migration,/max_users=1,max_active_loans=5,max_clients=5,max_branches=1,max_loan_products=3/);
  assert.match(migration,/included_modules='\{\}'::text\[\],is_active=true,is_listed=false/);
  assert.doesNotMatch(migration,/7 días de prueba incluidos/);
});

test('la allowlist técnica de módulos de AlgoBack es la de AlgoCrédito',()=>{
  assert.deepEqual(new Set(commercialModuleSchema.options),new Set(OPTIONAL_MODULE_KEYS));
});

test('ningún valor comercial local valida el catálogo de AlgoBack',()=>{
  const contract=readFileSync(new URL('../src/modules/subscriptions/plan-catalog.contract.ts',import.meta.url),'utf8');
  const schemas=readFileSync(new URL('../src/modules/subscriptions/algoback/algoback.schemas.ts',import.meta.url),'utf8');
  assert.doesNotMatch(contract,/ALGOBACK_PLAN_CONTRACT/);
  assert.doesNotMatch(schemas,/ALGOBACK_PLAN_CONTRACT|MODULES_BY_EXTERNAL_PLAN|ALGOBACK_PLAN_MODULES_MISMATCH/);
});

test('autorización no usa textos comerciales',()=>{
  const mapper=readFileSync(new URL('../src/modules/subscriptions/algoback/algoback-catalog.mapper.ts',import.meta.url),'utf8');
  assert.doesNotMatch(mapper,/normalizeLabel|DIRECT_MODULES|todo emprendedor|todo profesional/i);
  // Los módulos salen de `modulos` de AlgoBack tal cual (solo se valida que sean conocidos); sin fallback por texto.
  assert.match(mapper,/modulos: \[\.\.\.remote\.modulos\]/);
  assert.doesNotMatch(mapper,/incluye\.(some|includes|find|filter)/);
});

test('registro y regrant usan TRIAL, no planes comerciales',()=>{
  const registration=readFileSync(new URL('../src/modules/auth/registration.service.ts',import.meta.url),'utf8');
  const internal=readFileSync(new URL('../src/modules/internal-platform/internal-platform.repository.ts',import.meta.url),'utf8');
  assert.match(registration,/FROM plans WHERE code = 'TRIAL'/);
  assert.match(internal,/FROM plans WHERE code='TRIAL'/);
  assert.doesNotMatch(internal,/FROM plans WHERE code='STARTER'/);
});

test('schema esperado no retrocede de 112 y conserva migración 110',()=>{
  const environment=readFileSync(new URL('../src/core/config/environment.ts',import.meta.url),'utf8');
  // Antes fijaba el 112 exacto y eso convertía cualquier migración posterior
  // —de cualquier módulo— en un fallo de esta prueba. Lo que le importa a
  // planes es que el esperado no baje por debajo del que introdujo su
  // catálogo definitivo.
  const esperado=environment.match(/EXPECTED_SCHEMA_VERSION[\s\S]{0,80}default\((\d+)\)/);
  assert.ok(esperado,'environment.ts debe declarar EXPECTED_SCHEMA_VERSION.');
  assert.ok(Number(esperado[1])>=112,`El esquema esperado retrocedió a ${esperado[1]}.`);
  assert.match(migration,/VALUES\(110,'definitive_plans'\)/);
});

test('DEFAULTED sigue siendo préstamo activo para cupos',()=>{
  assert.deepEqual([...LIVE_LOAN_STATUSES],['DISBURSED','ACTIVE','DEFAULTED']);
  const loans=readFileSync(new URL('../src/modules/loans/loans.service.ts',import.meta.url),'utf8');
  assert.match(loans,/status IN \(\$\{LIVE_LOAN_STATUSES_SQL\}\)/);
});

test('usuarios tiene una sola autoridad efectiva de límite',()=>{
  const users=readFileSync(new URL('../src/modules/users/users.service.ts',import.meta.url),'utf8');
  assert.match(users,/evaluatePlanResource\(client, auth\.tenantId, 'USERS'\)/);
  assert.doesNotMatch(users,/p\.max_users|JOIN plans p ON p\.id = s\.plan_id/);
});

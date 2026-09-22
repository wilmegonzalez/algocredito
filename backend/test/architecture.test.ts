import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const backendRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
);
const modulesRoot = path.join(backendRoot, 'src', 'modules');

const moduleDirectories = readdirSync(modulesRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

test('every HTTP domain exposes route, controller, service and repository layers', () => {
  for (const domain of moduleDirectories) {
    for (const layer of ['routes', 'controller', 'service', 'repository']) {
      assert.equal(
        existsSync(path.join(modulesRoot, domain, `${domain}.${layer}.ts`)),
        true,
        `${domain} is missing its ${layer} layer`
      );
    }
  }
});

test('routes and controllers remain free of SQL and business implementations', () => {
  const forbiddenDataAccess =
    /\b(?:client|pool|repository)\.query\s*\(|`[\s\S]*\b(?:SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM)\b/i;
  for (const domain of moduleDirectories) {
    const routes = readFileSync(
      path.join(modulesRoot, domain, `${domain}.routes.ts`),
      'utf8'
    );
    const controller = readFileSync(
      path.join(modulesRoot, domain, `${domain}.controller.ts`),
      'utf8'
    );
    assert.doesNotMatch(routes, forbiddenDataAccess, `${domain} routes contain data access`);
    assert.doesNotMatch(controller, forbiddenDataAccess, `${domain} controller contains data access`);
    assert.doesNotMatch(routes, /\basync\s*\(/, `${domain} routes contain inline handlers`);
    assert.match(controller, /\.service\.js'/, `${domain} controller does not delegate to its service`);
  }
});

test('services use repository gateways instead of the PostgreSQL pool directly', () => {
  for (const domain of moduleDirectories) {
    const service = readFileSync(
      path.join(modulesRoot, domain, `${domain}.service.ts`),
      'utf8'
    );
    assert.doesNotMatch(service, /\bpool\.(?:query|connect)\b/);
    assert.doesNotMatch(service, /(?<!\.)\bwithTenant\s*\(/);
    assert.doesNotMatch(service, /\bRouter\s*\(/);
  }
});

test('the modular router preserves the existing HTTP operations', () => {
  let routeCount = 0;
  const routeSources: string[] = [];
  for (const domain of moduleDirectories) {
    const source = readFileSync(
      path.join(modulesRoot, domain, `${domain}.routes.ts`),
      'utf8'
    );
    routeSources.push(source);
    routeCount += [...source.matchAll(/Router\.(?:get|post|patch|put|delete)\s*\(/g)].length;
  }
  const contract = routeSources.join('\n');
  assert.ok(routeCount >= 101, `expected at least 101 routes, got ${routeCount}`);
  for (const route of [
    '/register',
    '/bootstrap',
    '/platform/config',
    '/login',
    '/clients',
    '/clients/:clientId/documents',
    '/client-documents/:documentId/content',
    '/clients/:clientId/loans',
    '/clients/:id/review',
    '/clients/:id/reopen',
    '/clients/:id/approval-history',
    '/loan-client-options',
    '/loans',
    '/loans/:id/review',
    '/loans/:id/disburse',
    '/loans/:loanId/contracts',
    '/loan-contracts/:contractId/pdf',
    '/loans/:loanId/documents',
    '/loan-documents/:documentId/content',
    '/loan-contracts/:contractId/archive',
    '/loans/:loanId/audit',
    '/loan-products',
    '/loans/:loanId/guarantees',
    '/collections/delinquency',
    '/loans/:loanId/collections/actions',
    '/loans/:loanId/workouts',
    '/workouts/:id/document.pdf',
    '/workouts/:id/apply',
    '/disbursements/:id/reverse',
    '/payments',
    '/payments/:id/void',
    '/payments/:id/receipt.pdf',
    '/audit-logs',
    '/users/:userId/audit-logs',
    '/access-schedules',
    '/users/transfer-ownership'
    , '/search'
    , '/mfa/preauth/setup'
    , '/mfa/preauth/verify'
    , '/mfa/users/:membershipId/reset'
    , '/portfolio-aging/summary'
    , '/portfolio-aging/loans'
    , '/portfolio-aging/history'
    , '/portfolio-management/preview'
    , '/portfolio-management/export.csv'
    , '/portfolio-management/segments'
    , '/portfolio-management/assignment-jobs'
    , '/portfolio-management/assignment-history'
    , '/geolocation/settings'
    , '/geolocation/records'
    , '/geolocation/records/:id/corrections'
    , '/geolocation/records/:id/verification'
    , '/tenants/:tenantId/trial/grant-14-days'
    , '/tenants/:tenantId/subscription/change-plan'
  ]) {
    assert.match(contract, new RegExp(route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});

test('legacy monolithic routers have been removed', () => {
  assert.equal(existsSync(path.join(backendRoot, 'src', 'routes', 'api.ts')), false);
  assert.equal(existsSync(path.join(backendRoot, 'src', 'routes', 'auth.ts')), false);
});

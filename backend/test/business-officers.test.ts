import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  OPERATIONAL_FUNCTION_LABELS,
  operationalFunctions,
  unauthorizedBranches,
  withdrawalBlockers,
  withdrawalMessage
} from '../src/modules/business-officers/business-officers.rules.js';

const backendRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
);
const workspaceRoot = path.resolve(backendRoot, '..', '..');
const read = (file: string) =>
  readFileSync(path.join(backendRoot, file), 'utf8');
const migration = readFileSync(
  path.join(
    workspaceRoot, 'outputs', 'algocredito-database',
    'algocredito_upgrade_070_business_officer_and_portfolio_transfer.sql'
  ),
  'utf8'
);
const frontend = (file: string) =>
  readFileSync(
    path.join(workspaceRoot, 'outputs', 'algocredito-frontend', 'src', 'app', file),
    'utf8'
  );

test('General significa ausencia de función, no una función más', () => {
  assert.deepEqual(
    operationalFunctions({ operationalType: 'GENERAL', isBusinessOfficer: false }),
    ['GENERAL']
  );
  // Con una función especializada, "General" desaparece: decir las dos cosas
  // a la vez sería contradictorio.
  assert.deepEqual(
    operationalFunctions({ operationalType: 'CASHIER', isBusinessOfficer: false }),
    ['CASHIER']
  );
  assert.deepEqual(
    operationalFunctions({ operationalType: 'GENERAL', isBusinessOfficer: true }),
    ['GENERAL']
  );
});

test('una función especializada no se combina con Oficial de negocios', () => {
  // La bandera legacy solo sirve para lectura de filas previas a schema 132;
  // la función efectiva canónica siempre es una sola.
  assert.deepEqual(
    operationalFunctions({ operationalType: 'CASHIER', isBusinessOfficer: true }),
    ['CASHIER']
  );
  assert.deepEqual(
    operationalFunctions({ operationalType: 'CASH_OFFICER', isBusinessOfficer: true }),
    ['CASH_OFFICER']
  );
});

test('Cajero y Oficial de caja siguen siendo incompatibles', () => {
  // No hay forma de pedir ambos: el tipo operativo es un solo valor, y la
  // base lo refuerza con el disparador `prevent_dual_cash_profile_056`.
  const combinations = (['GENERAL', 'CASHIER', 'CASH_OFFICER'] as const).map(
    (operationalType) => operationalFunctions({
      operationalType, isBusinessOfficer: true
    })
  );
  for (const functions of combinations) {
    assert.ok(
      !(functions.includes('CASHIER') && functions.includes('CASH_OFFICER')),
      'La separación de funciones de caja no puede romperse desde aquí.'
    );
  }
});

test('las etiquetas usan la denominación empresarial en español', () => {
  assert.equal(OPERATIONAL_FUNCTION_LABELS.BUSINESS_OFFICER, 'Oficial de negocios');
  assert.equal(OPERATIONAL_FUNCTION_LABELS.CASH_OFFICER, 'Oficial de caja');
  assert.equal(OPERATIONAL_FUNCTION_LABELS.CASHIER, 'Cajero');
  assert.equal(OPERATIONAL_FUNCTION_LABELS.GENERAL, 'General');
});

test('el bloqueo del retiro dice cuánto falta, no solo que no se puede', () => {
  const blockers = withdrawalBlockers({
    clients: 12, activeLoans: 7, openPromises: 1, pendingFollowUps: 0
  });
  assert.deepEqual(blockers.map((item) => item.field), [
    'clients', 'activeLoans', 'openPromises'
  ]);
  const message = withdrawalMessage('Ana Pérez', blockers);
  assert.match(message, /12 clientes asignados/);
  assert.match(message, /7 préstamos activos asignados/);
  assert.match(message, /1 promesa de pago pendiente/);
  assert.match(message, /Transfiere su cartera/);
});

test('sin cartera viva no hay nada que bloquee el retiro', () => {
  assert.deepEqual(
    withdrawalBlockers({
      clients: 0, activeLoans: 0, openPromises: 0, pendingFollowUps: 0
    }),
    []
  );
});

test('el destino debe estar autorizado en todas las sucursales de la cartera', () => {
  assert.deepEqual(
    unauthorizedBranches(['a', 'b', 'c', 'a'], ['a', 'c']),
    ['b']
  );
  assert.deepEqual(unauthorizedBranches(['a', 'b'], ['a', 'b', 'z']), []);
});

test('la elegibilidad no mira roles ni permisos en ninguna capa', () => {
  // Esta es la corrección de fondo. Si vuelve a aparecer un `roles.code` o
  // un `portfolio.assigned` decidiendo quién recibe cartera, esta prueba
  // falla.
  const repository = read(
    'src/modules/business-officers/business-officers.repository.ts'
  );
  const customers = read('src/modules/customers/customers.service.ts');

  assert.match(repository, /business_officer_is_eligible_070/);
  assert.doesNotMatch(repository, /roles\.code|'COLLECTOR'|portfolio\.assigned/);
  assert.doesNotMatch(
    customers,
    /r\.code = 'COLLECTOR'|'portfolio\.assigned' = ANY/,
    'La asignación de clientes no puede volver a decidirse por rol.'
  );
  assert.match(customers, /businessOfficers\.isEligible/);

  const eligibility = migration.slice(
    migration.indexOf('CREATE OR REPLACE FUNCTION business_officer_is_eligible_070'),
    migration.indexOf('COMMENT ON FUNCTION business_officer_is_eligible_070')
  );
  assert.ok(eligibility.length > 0, 'La función de elegibilidad debe existir.');
  assert.doesNotMatch(eligibility, /\broles\b|permissions/);
  assert.match(eligibility, /business_officer_assignments/);
  assert.match(eligibility, /user_branch_assignments/);
});

test('nombrar Oficial de negocios no concede permisos', () => {
  const service = read(
    'src/modules/business-officers/business-officers.service.ts'
  );
  assert.match(service, /grantsPermissions: false/);
  // El alta no toca roles ni permisos efectivos por ninguna vía.
  assert.doesNotMatch(service, /membership_roles|role_id|permissions =/);
});

test('la transferencia no reescribe autores históricos', () => {
  const repository = read(
    'src/modules/business-officers/business-officers.repository.ts'
  );
  const service = read(
    'src/modules/business-officers/business-officers.service.ts'
  );
  for (const source of [repository, service]) {
    assert.doesNotMatch(source, /SET\s+created_by|created_by\s*=\s*\$/);
    assert.doesNotMatch(source, /UPDATE payment_promises[\s\S]{0,200}recorded_by/);
    assert.doesNotMatch(source, /UPDATE collection_actions/);
    assert.doesNotMatch(source, /UPDATE payments/);
  }
  // Los préstamos liquidados quedan fuera del alcance por construcción.
  assert.match(repository, /OPEN_LOAN_STATUSES/);
  assert.ok(!repository.includes("'PAID'"), 'Un préstamo pagado no se transfiere.');
});

test('la migración 070 protege el historial y la idempotencia', () => {
  assert.match(migration, /CREATE TABLE IF NOT EXISTS business_officer_assignments/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS portfolio_officer_history/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS portfolio_transfers/);
  assert.match(migration, /UNIQUE \(tenant_id, idempotency_key\)/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /business_officer_assignments_one_active_070/);
  assert.match(migration, /portfolio_officer_history_one_active_client_070/);
  assert.match(migration, /portfolio_officer_history_one_active_loan_070/);
  // Barrera adicional en la base, no solo en la aplicación.
  assert.match(migration, /clients_portfolio_officer_eligibility_070/);
  assert.match(migration, /loans_portfolio_officer_eligibility_070/);
});

test('el backfill no inventa la función operativa de nadie', () => {
  // Tener un rol llamado Cobrador no basta: solo se registra el perfil de
  // quien **ya** llevaba cartera. El resto va a un informe de revisión.
  const backfill = migration.slice(
    migration.indexOf('-- 6.1 Perfil para quien ya lleva cartera.'),
    migration.indexOf('-- 6.3 Historial inicial')
  );
  assert.ok(backfill.length > 0);
  const automatic = backfill.slice(0, backfill.indexOf('-- 6.2'));
  assert.doesNotMatch(automatic, /COLLECTOR|portfolio\.assigned/);
  assert.match(automatic, /assigned_to = member\.user_id/);
  assert.match(backfill, /business_officer_backfill_review/);
  assert.match(backfill, /ROLE_OR_PERMISSION_ONLY/);
});

test('asignar cartera y poder recibirla son permisos distintos', () => {
  const permissions = read('src/core/security/permissions.ts');
  for (const key of [
    'portfolio.officers.view',
    'portfolio.officers.manage',
    'portfolio.officers.transfer'
  ]) {
    assert.match(permissions, new RegExp(`'${key.replace(/\./g, '\\.')}'`));
  }
  // Los dos sensibles los concede el propietario de forma explícita.
  const ownerOnly = permissions.slice(
    permissions.indexOf('export const OWNER_ONLY_GRANT_PERMISSIONS'),
    permissions.indexOf('const EXPLICIT_ADMIN_PERMISSIONS')
  );
  assert.match(ownerOnly, /'portfolio\.officers\.manage'/);
  assert.match(ownerOnly, /'portfolio\.officers\.transfer'/);
});

test('Seguridad → Usuarios administra la función sin salir de la pantalla', () => {
  const teamPage = [
    'features/security/pages/users.page.html',
    'features/security/pages/users.page.ts'
  ].map(frontend).join('\n');

  // Todo lo del punto 3 se ve y se hace desde el mismo formulario.
  assert.match(teamPage, /Oficial de negocios/);
  assert.match(teamPage, /Función operativa/);
  assert.match(teamPage, /BUSINESS_OFFICER/);
  // Y el listado separa cada dato en su propia columna. Los títulos se
  // acortaron y las columnas aparecen solo cuando le dicen algo a alguien del
  // equipo, pero cada dato conserva la suya.
  for (const column of [
    '<th>SUCURSAL</th>', 'OTRAS SUCURSALES', 'FUNCIONES OPERATIVAS',
    '<th>ROLES</th>', 'ESTADO EN CAJA', '<th>CARTERA</th>'
  ]) {
    assert.ok(
      teamPage.includes(column),
      `falta la columna ${column} en el listado de Usuarios`
    );
  }
  // La cartera se enseña solo si alguien la lleva: un cajero no la maneja.
  assert.match(teamPage, /columns\.portfolioStatus/);
});

test('el frontend no decide la elegibilidad ni calcula la cartera', () => {
  const transferDialog = frontend(
    'features/security/components/portfolio-transfer-dialog.component.ts'
  );
  const operational = frontend('features/security/domain/users-page.operational.ts');

  // El resumen previo lo calcula el backend; Angular solo lo muestra.
  assert.match(transferDialog, /previewPortfolioTransfer/);
  assert.doesNotMatch(transferDialog, /\.filter\([^)]*assignedTo/);
  // Idempotencia estable durante toda la vida del diálogo.
  assert.match(transferDialog, /idempotencyKey/);
  assert.match(transferDialog, /randomUUID/);
  // Las funciones operativas nunca se derivan de un rol.
  assert.doesNotMatch(operational, /roleCode|roleName|permissions/);
});

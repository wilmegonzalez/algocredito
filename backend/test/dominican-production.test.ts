import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  isValidDominicanCedula,
  isValidDominicanPhone,
  isValidDominicanProvince,
  isValidDominicanRnc,
  formatDominicanCedula,
  formatDominicanPhone,
  DOMINICAN_PROVINCES
} from '../src/shared/dominican.js';
import {
  productionChecklist,
  readinessStage,
  readinessSummary,
  setupChecklist,
  type InfrastructureState,
  type TenantReadinessState
} from '../src/modules/readiness/readiness.rules.js';
import { companySettingsSchema } from '../src/shared/http/request-helpers.js';

const root = new URL('../', import.meta.url);
const source = (path: string) => readFileSync(new URL(path, root), 'utf8');
const database = (path: string) =>
  readFileSync(new URL(`../database/${path}`, root), 'utf8');
const deployment = (path: string) =>
  readFileSync(new URL(`../deployment/${path}`, root), 'utf8');

test('dominican identification and phone validation matches the official check digits', () => {
  // RNC real de la DGII y cédula con verificador Luhn correcto.
  assert.equal(isValidDominicanRnc('130-86234-6'), true);
  assert.equal(isValidDominicanRnc('130862346'), true);
  assert.equal(isValidDominicanRnc('130862345'), false, 'verificador incorrecto');
  assert.equal(isValidDominicanRnc('13086234'), false, 'longitud incorrecta');
  assert.equal(isValidDominicanRnc('111111111'), false, 'dígitos repetidos');

  assert.equal(isValidDominicanCedula('001-1234567-3'), true);
  assert.equal(isValidDominicanCedula('00112345673'), true);
  assert.equal(isValidDominicanCedula('001-1234567-4'), false, 'verificador incorrecto');
  assert.equal(isValidDominicanCedula('0011234567'), false, 'longitud incorrecta');
  assert.equal(isValidDominicanCedula('11111111111'), false, 'dígitos repetidos');

  // Solo los códigos de área dominicanos.
  assert.equal(isValidDominicanPhone('809-555-1234'), true);
  assert.equal(isValidDominicanPhone('(829) 555-1234'), true);
  assert.equal(isValidDominicanPhone('+1 849 555 1234'), true);
  assert.equal(isValidDominicanPhone('800-555-1234'), false, 'área no dominicana');
  assert.equal(isValidDominicanPhone('809-055-1234'), false, 'intercambio inválido');
  assert.equal(isValidDominicanPhone('555-1234'), false, 'longitud incorrecta');

  assert.equal(formatDominicanCedula('00112345673'), '001-1234567-3');
  assert.equal(formatDominicanPhone('8095551234'), '(809) 555-1234');

  assert.equal(DOMINICAN_PROVINCES.length, 32);
  assert.equal(isValidDominicanProvince('Distrito Nacional'), true);
  assert.equal(isValidDominicanProvince('Santiago'), true);
  assert.equal(isValidDominicanProvince('Miami'), false);
});

const validCompanySettings = () => ({
  name: 'Financiera Demo',
  legalName: 'Financiera Demo SRL',
  taxIdType: 'RNC' as const,
  taxId: '130-86234-6',
  contactEmail: 'contacto@financiera.do',
  contactPhone: '809-555-1234',
  address: 'Calle Principal 1',
  province: 'Santiago',
  municipality: 'Santiago de los Caballeros',
  sector: 'Centro',
  currency: 'DOP' as const,
  requireClientDocument: true,
  requireClientEmail: false,
  requireClientAddress: false,
  requireClientApproval: true,
  ownerAutoApproveClients: true,
  rejectedClientRetentionDays: 30,
  minimumLoanAmount: 1000,
  maximumLoanAmount: 500000,
  defaultInterestRate: 24,
  defaultPaymentFrequency: 'MONTHLY' as const,
  allowPrincipalPrepayments: true,
  requireLoanApproval: true,
  ownerAutoApproveLoans: true,
  minimumLoanApprovals: 1,
  doubleApprovalAbove: null,
  requireOwnerApprovalAbove: null,
  requireIdentityDocumentForDisbursement: true,
  requireSignedContractForDisbursement: true,
  requireSignedContractCopyForDisbursement: false,
  maxSessionDurationMinutes: 240,
  accessScheduleEnabled: false,
  accessStartTime: '08:00',
  accessEndTime: '18:00',
  accessDays: [1, 2, 3, 4, 5],
  policyChangeReason: 'Configuración inicial de la empresa.'
});

test('company settings enforce dominican identification, phone, province and DOP', () => {
  const valid = companySettingsSchema.safeParse(validCompanySettings());
  assert.equal(valid.success, true, 'la configuración válida debe aceptarse');
  assert.equal(companySettingsSchema.safeParse({
    ...validCompanySettings(), policyChangeReason: 'A'
  }).success, true, 'un carácter basta para el comentario del cambio');
  assert.equal(companySettingsSchema.safeParse({
    ...validCompanySettings(), policyChangeReason: '   '
  }).success, false, 'un comentario solo con espacios no es válido');
  if (valid.success) {
    // La zona horaria no se pide al usuario: cae al huso dominicano.
    assert.equal(valid.data.timezone, 'America/Santo_Domingo');
    assert.equal(valid.data.currency, 'DOP');
  }

  const badTaxId = companySettingsSchema.safeParse({
    ...validCompanySettings(), taxId: '130-86234-5'
  });
  assert.equal(badTaxId.success, false, 'un RNC con verificador malo se rechaza');

  const taxIdWithoutType = companySettingsSchema.safeParse({
    ...validCompanySettings(), taxIdType: ''
  });
  assert.equal(taxIdWithoutType.success, false, 'exige declarar el tipo');

  const cedulaAsRnc = companySettingsSchema.safeParse({
    ...validCompanySettings(), taxIdType: 'CEDULA', taxId: '130-86234-6'
  });
  assert.equal(cedulaAsRnc.success, false, 'un RNC no es una cédula válida');

  const badPhone = companySettingsSchema.safeParse({
    ...validCompanySettings(), contactPhone: '800-555-1234'
  });
  assert.equal(badPhone.success, false, 'teléfono no dominicano se rechaza');

  const badProvince = companySettingsSchema.safeParse({
    ...validCompanySettings(), province: 'Miami'
  });
  assert.equal(badProvince.success, false, 'provincia inexistente se rechaza');

  // Otras monedas quedan deshabilitadas en esta fase.
  const usd = companySettingsSchema.safeParse({
    ...validCompanySettings(), currency: 'USD'
  });
  assert.equal(usd.success, false, 'solo se admite DOP');
});

/** Empresa pequeña: sin Caja, sin SMTP, con todo lo demás configurado. */
const simpleCompany = (): TenantReadinessState => ({
  name: 'Financiera Demo',
  legalName: 'Financiera Demo SRL',
  taxId: '130-86234-6',
  taxIdType: 'RNC',
  contactEmail: 'contacto@financiera.do',
  contactPhone: '809-555-1234',
  address: 'Calle Principal 1',
  province: 'Santiago',
  municipality: 'Santiago de los Caballeros',
  cashModuleEnabled: false,
  emailEnabled: false,
  accessDays: [1, 2, 3, 4, 5],
  activeBranches: 1,
  activeMainBranches: 1,
  activeOwners: 1,
  activeMembers: 2,
  ownersWithMfa: 1,
  roles: 4,
  activeLoanProducts: 1,
  activePaymentMethods: 3,
  activeContractTemplates: 1
});

const healthyInfrastructure = (): InfrastructureState => ({
  schemaVersion: 64,
  expectedSchemaVersion: 64,
  rlsForcedTables: 9,
  rlsExpectedTables: 9,
  httpsEnforced: true,
  clamavEnabled: true,
  backupConfigured: true,
  lastBackupAt: new Date().toISOString(),
  restoreTested: true
});

test('a company without SMTP and without Caja can still reach production readiness', () => {
  const items = setupChecklist(simpleCompany());
  const summary = readinessSummary(items);

  // Los módulos deshabilitados no cuentan como pendientes.
  const disabled = items.filter((item) => item.status === 'NOT_APPLICABLE');
  assert.ok(
    disabled.some((item) => item.key === 'email.configured'),
    'el correo apagado no aplica'
  );
  assert.ok(
    disabled.some((item) => item.key.startsWith('cash.')),
    'Caja apagada no aplica'
  );
  assert.equal(summary.pendingRequired, 0);
  assert.equal(summary.stage, 'LISTA_PARA_PRODUCCION');

  const production = productionChecklist(simpleCompany(), healthyInfrastructure());
  assert.equal(readinessStage(production), 'LISTA_PARA_PRODUCCION');
});

test('an enabled module becomes a real requirement again', () => {
  const withCash = setupChecklist({
    ...simpleCompany(),
    cashModuleEnabled: true
  });
  const cashItems = withCash.filter((item) => item.key.startsWith('cash.'));
  assert.ok(cashItems.length >= 4);
  assert.ok(
    cashItems.every((item) => item.status === 'PENDING'),
    'con Caja habilitada y sin configurar, los requisitos quedan pendientes'
  );
  assert.notEqual(readinessStage(withCash), 'LISTA_PARA_PRODUCCION');

  const withEmail = setupChecklist({
    ...simpleCompany(),
    emailEnabled: true
  });
  const email = withEmail.find((item) => item.key === 'email.configured');
  assert.equal(email?.status, 'PENDING', 'SMTP habilitado exige configuración');

  // Habilitado y probado con éxito, deja de ser un pendiente.
  const emailReady = setupChecklist({
    ...simpleCompany(),
    emailEnabled: true,
    emailSettingsRows: 1,
    emailLastTestOk: true
  });
  assert.equal(
    emailReady.find((item) => item.key === 'email.configured')?.status, 'OK'
  );
});

test('readiness stages progress from pending to testing to production', () => {
  // Empresa recién creada: no puede ni registrar un préstamo.
  const empty = setupChecklist({ cashModuleEnabled: false, emailEnabled: false });
  assert.equal(readinessStage(empty), 'CONFIGURACION_PENDIENTE');

  // Ya puede operar en pruebas, pero le falta MFA y datos fiscales.
  const testing = setupChecklist({
    ...simpleCompany(),
    taxId: null,
    taxIdType: null,
    ownersWithMfa: 0
  });
  assert.equal(readinessStage(testing), 'LISTA_PARA_PRUEBAS');

  assert.equal(readinessStage(setupChecklist(simpleCompany())), 'LISTA_PARA_PRODUCCION');
});

test('production checklist fails on unproven backups and missing infrastructure', () => {
  const noBackup = productionChecklist(simpleCompany(), {
    ...healthyInfrastructure(),
    backupConfigured: false,
    lastBackupAt: null,
    restoreTested: false
  });
  const backupItem = noBackup.find((item) => item.key === 'infra.backup');
  const restoreItem = noBackup.find((item) => item.key === 'infra.restoreTested');
  assert.equal(backupItem?.status, 'PENDING');
  assert.equal(restoreItem?.status, 'PENDING');
  assert.notEqual(readinessStage(noBackup), 'LISTA_PARA_PRODUCCION');

  // Un respaldo hecho pero nunca restaurado tampoco basta.
  const untestedRestore = productionChecklist(simpleCompany(), {
    ...healthyInfrastructure(), restoreTested: false
  });
  assert.notEqual(readinessStage(untestedRestore), 'LISTA_PARA_PRODUCCION');

  const staleSchema = productionChecklist(simpleCompany(), {
    ...healthyInfrastructure(), schemaVersion: 60
  });
  assert.equal(
    staleSchema.find((item) => item.key === 'infra.schemaVersion')?.status,
    'PENDING'
  );

  const noHttps = productionChecklist(simpleCompany(), {
    ...healthyInfrastructure(), httpsEnforced: false
  });
  assert.equal(
    noHttps.find((item) => item.key === 'infra.https')?.status, 'PENDING'
  );
});

test('the Caja module switch never forces a cash session on manual payments', () => {
  const migration = database('algocredito_upgrade_064_dominican_production_readiness.sql');
  const cashRepository = source('src/modules/cash/cash.repository.ts');
  const cashService = source('src/modules/cash/cash.service.ts');
  const companiesService = source('src/modules/companies/companies.service.ts');

  // Apagar el módulo apaga la exigencia de jornada, en la base y al leerla.
  assert.match(migration, /cash_settings_follow_module_064/);
  assert.match(migration, /organizations_cash_module_sync_064/);
  assert.match(cashRepository, /WHEN organization\.cash_module_enabled/);
  assert.match(cashRepository, /ELSE false/);
  // La guarda vive en cash-guards.ts y todos los servicios mutables la usan.
  const cashGuards = source('src/modules/cash/cash-guards.ts');
  assert.match(cashGuards, /CASH_MODULE_DISABLED/);
  assert.match(cashService, /assertCashModuleEnabled/);
  // No se puede ocultar Caja dejando jornadas, custodia, transferencias,
  // diferencias, arqueos o efectivo de bóveda sin resolver.
  assert.match(companiesService, /CASH_MODULE_HAS_OPEN_OPERATIONS/);
  assert.match(companiesService, /cash_sessions/);
  assert.match(companiesService, /cash_officer_custodies/);
  assert.match(companiesService, /cash_transfers/);
  assert.match(companiesService, /cash_reconciliation_differences/);
  assert.match(companiesService, /cash_vault_movements/);

  // Las validaciones dominicanas también viven en PostgreSQL.
  assert.match(migration, /is_valid_dominican_cedula_064/);
  assert.match(migration, /is_valid_dominican_rnc_064/);
  assert.match(migration, /is_valid_dominican_phone_064/);
  assert.match(migration, /organizations_tax_id_valid_064/);
});

test('backup and restore procedures exist with integrity and retention', () => {
  const backup = deployment('scripts/backup.sh');
  const restore = deployment('scripts/restore.sh');
  const timer = deployment('systemd/app-backup.timer.j2');
  const service = deployment('systemd/app-backup.service.j2');

  // Respalda base y documentos, verifica integridad y aplica retención.
  assert.match(backup, /pg_dump/);
  assert.match(backup, /pg_restore --list/, 'verifica que el dump se puede leer');
  assert.match(backup, /sha256sum/);
  // `-tzf` en vez de `--test`: este último solo existe en GNU tar y hacía
  // fallar la verificación de un archivo válido en BSD y macOS.
  assert.match(backup, /tar -tzf/, 'verifica el archivo de documentos');
  assert.doesNotMatch(backup, /tar --test/);
  // El respaldo exige un rol que pueda evitar la RLS: con el de la
  // aplicación, `pg_dump` falla a mitad y deja una copia incompleta.
  assert.match(backup, /rolbypassrls/, 'comprueba el rol antes de volcar');
  assert.match(backup, /BYPASSRLS/, 'explica cómo crear el rol de respaldo');
  assert.match(backup, /-mtime "\+\$RETENTION_DAYS" -delete/);
  assert.match(backup, /write_status/);

  // La restauración de prueba no toca la base real y sella la fecha.
  assert.match(restore, /--test/);
  assert.match(restore, /createdb/);
  assert.match(restore, /dropdb --if-exists/);
  assert.match(restore, /restoreTestedAt/);
  // Restaurar sobre producción exige confirmación escrita.
  assert.match(restore, /RESTAURAR/);

  assert.match(timer, /OnCalendar/);
  assert.match(service, /BACKUP_STATUS_PATH/);
});

test('readiness endpoints are exposed and the health check reports schema version', () => {
  const routes = source('src/modules/readiness/readiness.routes.ts');
  const app = source('src/app.ts');

  assert.match(routes, /\/readiness\/setup/);
  assert.match(routes, /\/readiness\/production/);
  assert.match(routes, /\/readiness\/setup\/complete/);

  assert.match(app, /\/api\/health\/readiness/);
  assert.match(app, /schemaVersion/);
  assert.match(app, /expectedSchemaVersion/);
  // El readiness público no expone detalles internos ni la causa del error.
  assert.doesNotMatch(app, /readiness[\s\S]{0,900}error\.message/);
});

// ---------------------------------------------------------------------------
// Identificación fiscal flexible
//
// AlgoCredito sirve por igual a una financiera constituida y a quien presta por
// su cuenta. Prestar dinero no exige estar inscrito para que el sistema pueda
// llevar la cuenta.
// ---------------------------------------------------------------------------

/** Prestamista particular: sin RNC, sin razón social. */
const soleLender = (): TenantReadinessState => ({
  ...simpleCompany(),
  entityType: 'PERSON',
  legalName: 'Juan Pérez',
  taxId: null,
  taxIdType: null
});

test('un prestamista particular sin RNC puede llegar a producción', () => {
  const items = setupChecklist(soleLender());
  const pendingRequired = items.filter(
    (item) => item.severity === 'REQUIRED' && item.status === 'PENDING'
  );
  assert.deepEqual(
    pendingRequired.map((item) => item.key),
    [],
    'ningún requisito obligatorio puede depender del RNC'
  );
});

test('la identificación fiscal nunca es obligatoria', () => {
  for (const state of [soleLender(), simpleCompany()]) {
    const taxItem = setupChecklist(state).find(
      (item) => item.key === 'company.taxId'
    );
    assert.ok(taxItem, 'el checklist debe seguir mencionando la identificación');
    assert.equal(
      taxItem!.severity,
      'RECOMMENDED',
      'exigir el RNC deja fuera a los prestamistas particulares'
    );
  }
});

test('el checklist nombra la identificación según el tipo de entidad', () => {
  const particular = setupChecklist(soleLender())
    .find((item) => item.key === 'company.taxId')!;
  const empresa = setupChecklist({ ...simpleCompany(), entityType: 'COMPANY' })
    .find((item) => item.key === 'company.taxId')!;
  assert.match(particular.label, /opcional/i);
  assert.match(particular.detail, /no necesitas RNC/i);
  assert.match(empresa.label, /RNC/);
  // El dígito verificador se calcula localmente; no se consulta a la DGII.
  assert.match(empresa.detail, /no se consulta ningún servicio externo/i);
});

test('el tipo de entidad viaja en la configuración de la empresa', () => {
  const particular = companySettingsSchema.safeParse({
    ...validCompanySettings(),
    entityType: 'PERSON'
  });
  assert.ok(particular.success, JSON.stringify(particular.error?.issues));
  assert.equal(particular.data?.entityType, 'PERSON');

  const inventado = companySettingsSchema.safeParse({
    ...validCompanySettings(),
    entityType: 'FREELANCER'
  });
  assert.equal(inventado.success, false);
});

/**
 * Un prestamista particular guarda su configuración sin identificación
 * fiscal. Antes esto era posible en el esquema pero el checklist lo dejaba
 * como pendiente obligatorio; ahora ni una cosa ni la otra lo bloquean.
 */
test('la empresa se guarda sin identificación fiscal', () => {
  const sinIdentificacion = companySettingsSchema.safeParse({
    ...validCompanySettings(),
    entityType: 'PERSON',
    taxId: null,
    taxIdType: null
  });
  assert.ok(
    sinIdentificacion.success,
    JSON.stringify(sinIdentificacion.error?.issues)
  );
  assert.equal(sinIdentificacion.data?.taxId ?? null, null);
});

test('quien sí declara identificación fiscal la sigue teniendo validada', () => {
  const rncInvalido = companySettingsSchema.safeParse({
    ...validCompanySettings(),
    entityType: 'COMPANY',
    taxIdType: 'RNC',
    taxId: '111-11111-1'
  });
  assert.equal(
    rncInvalido.success,
    false,
    'flexibilizar no puede significar aceptar un RNC inventado'
  );
});

test('operator review is a real setup requirement without requiring savings or cash',()=>{
 const pending=setupChecklist({...simpleCompany(),operatorSetupReady:false});
 assert.equal(pending.find(item=>item.key==='company.operator')?.status,'PENDING');
 assert.equal(readinessSummary(pending).pendingRequired,1);
 assert.equal(readinessSummary(setupChecklist({...simpleCompany(),operatorSetupReady:true})).pendingRequired,0);
});

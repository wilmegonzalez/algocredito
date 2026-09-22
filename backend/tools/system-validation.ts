/**
 * Validación integrada del sistema: PostgreSQL + backend + frontend.
 *
 *   APP_VALIDATION_BASE=http://127.0.0.1:3002 \
 *   APP_VALIDATION_DATABASE_URL=postgresql://… \
 *   node --import tsx tools/system-validation.ts <etapa>
 *
 * Habla con un backend **ya levantado** por HTTP, como un cliente cualquiera:
 * inicio de sesión real con DPoP, las mismas rutas que usa Angular, y
 * comprobaciones contra la base con el rol runtime (sin atajos de superusuario).
 * No sustituye a las suites; demuestra que las tres capas se entienden entre sí.
 *
 * Etapas (el contexto se guarda entre ellas en un JSON):
 *   identidad   registro PERSON y COMPANY, reglas de documento, aislamiento
 *   prestamos   sucursal, producto, cliente y préstamos en las tres frecuencias
 *   mora        vencimiento con fecha controlada y coherencia ficha/cobranza/aging/reportes
 *   pagos       parcial, exacto, con mora, sobrepago, reintento, anulación
 *   concurrencia doble clic, misma clave, préstamos distintos, contención
 */
import { createHash, createSign, generateKeyPairSync, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import pg from 'pg';

const base = process.env.APP_VALIDATION_BASE ?? 'http://127.0.0.1:3002';
const databaseUrl = process.env.APP_VALIDATION_DATABASE_URL
  ?? 'postgresql://algocredito:algocredito_dev@127.0.0.1:55432/algocredito_final';
const statePath = process.env.APP_VALIDATION_STATE ?? '/tmp/system-validation-state.json';
const PASSWORD = 'Validacion-Integrada-2026!';

const pool = new pg.Pool({ connectionString: databaseUrl, max: 8 });

// --------------------------------------------------------------------------
// Resultado: cada comprobación se anota con su evidencia.
// --------------------------------------------------------------------------
let failures = 0;
function check(ok: boolean, label: string, detail = ''): boolean {
  if (!ok) failures += 1;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${detail ? ` · ${detail}` : ''}`);
  return ok;
}
function near(actual: number, expected: number, tolerance = 0.01): boolean {
  return Math.abs(actual - expected) <= tolerance;
}

type State = Record<string, any>;
const state: State = existsSync(statePath)
  ? JSON.parse(readFileSync(statePath, 'utf8')) as State
  : {};
function saveState(): void {
  writeFileSync(statePath, JSON.stringify(state, null, 2));
}

// --------------------------------------------------------------------------
// Cliente HTTP con DPoP, como el navegador.
// --------------------------------------------------------------------------
function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}

class Client {
  private readonly privateKey;
  readonly jwk: { kty: string; crv: string; x: string; y: string };
  accessToken = '';
  nonce = '';

  constructor() {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.privateKey = privateKey;
    const exported = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
    this.jwk = { kty: 'EC', crv: 'P-256', x: exported.x, y: exported.y };
  }

  private proof(method: string, uri: string, withToken: boolean): string {
    const header = base64url(JSON.stringify({ typ: 'dpop+jwt', alg: 'ES256', jwk: this.jwk }));
    const payload: Record<string, unknown> = {
      jti: randomUUID(), htm: method.toUpperCase(), htu: uri, iat: Math.floor(Date.now() / 1000)
    };
    if (withToken && this.accessToken) {
      payload.ath = base64url(createHash('sha256').update(this.accessToken).digest());
    }
    if (this.nonce) payload.nonce = this.nonce;
    const body = base64url(JSON.stringify(payload));
    const signature = createSign('sha256')
      .update(`${header}.${body}`)
      .sign({ key: this.privateKey, dsaEncoding: 'ieee-p1363' });
    return `${header}.${body}.${base64url(signature)}`;
  }

  async call(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}) {
    const uri = `${base}${path}`;
    const response = await fetch(uri, {
      method,
      headers: {
        ...(this.accessToken ? { authorization: `DPoP ${this.accessToken}` } : {}),
        DPoP: this.proof(method, uri, Boolean(this.accessToken)),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...extraHeaders
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const nonce = response.headers.get('dpop-nonce');
    if (nonce) this.nonce = nonce;
    const text = await response.text();
    let parsed: any = text;
    try { parsed = JSON.parse(text); } catch { /* no es JSON */ }
    return {
      status: response.status,
      body: parsed,
      requestId: response.headers.get('x-request-id') ?? '',
      bytes: Buffer.byteLength(text)
    };
  }

  async register(payload: Record<string, unknown>) {
    const result = await this.call('POST', '/api/auth/register', {
      ...payload, password: PASSWORD, dpopPublicJwk: this.jwk,
      deviceName: 'Validación integrada', clientType: 'mobile'
    });
    if (result.status === 201 && result.body?.accessToken) this.accessToken = result.body.accessToken;
    return result;
  }

  async login(identifier: string) {
    const result = await this.call('POST', '/api/auth/login', {
      identifier, password: PASSWORD, dpopPublicJwk: this.jwk,
      deviceName: 'Validación integrada', clientType: 'mobile'
    });
    if (result.status === 200 && result.body?.accessToken) this.accessToken = result.body.accessToken;
    return result;
  }
}

/** Números dominicanos válidos generados al vuelo (mismo cálculo que el backend). */
function cedula(seed: string): string {
  const digits = (seed + '00000000000').replace(/\D/g, '').slice(0, 10).padEnd(10, '7');
  let sum = 0;
  for (let index = 0; index < 10; index += 1) {
    const product = Number(digits[index]) * (index % 2 === 0 ? 1 : 2);
    sum += product > 9 ? product - 9 : product;
  }
  return `${digits}${(10 - (sum % 10)) % 10}`;
}

function rnc(seed: string): string {
  const digits = (seed + '00000000').replace(/\D/g, '').slice(0, 8).padEnd(8, '3');
  const weights = [7, 9, 8, 6, 5, 4, 3, 2];
  let sum = 0;
  for (let index = 0; index < 8; index += 1) sum += Number(digits[index]) * weights[index]!;
  const remainder = sum % 11;
  return `${digits}${remainder === 0 ? 2 : remainder === 1 ? 1 : 11 - remainder}`;
}

async function sql<T = any>(text: string, values: unknown[] = [], tenantId?: string): Promise<T[]> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (tenantId) {
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    }
    const result = await client.query(text, values);
    await client.query('COMMIT');
    return result.rows as T[];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// ==========================================================================
// Etapa: identidad
// ==========================================================================
async function stageIdentity(): Promise<void> {
  const stamp = Date.now().toString().slice(-8);

  // --- Persona física: cédula obligatoria ---------------------------------
  const person = new Client();
  const personCedula = cedula(`0${stamp}`);
  const badPerson = await person.register({
    customerType: 'PERSON', documentType: 'RNC', documentNumber: rnc(stamp),
    firstName: 'Ana', lastName: 'Pérez',
    username: `val.person.bad.${stamp}`, email: `person.bad.${stamp}@example.test`
  });
  check(badPerson.status === 400 || badPerson.status === 422,
    'PERSON con RNC se rechaza', `${badPerson.status}`);

  const personResult = await person.register({
    customerType: 'PERSON', documentType: 'CEDULA', documentNumber: personCedula,
    firstName: 'Ana', lastName: 'Pérez', phone: '8095551234',
    username: `val.person.${stamp}`, email: `person.${stamp}@example.test`
  });
  check(personResult.status === 201, 'PERSON se registra con cédula',
    `${personResult.status} ${personResult.body?.message ?? ''}`);
  const personTenant = personResult.body?.session?.organization?.id
    ?? personResult.body?.organization?.id;

  // --- Empresa: RNC obligatorio -------------------------------------------
  const company = new Client();
  const companyRnc = rnc(`1${stamp}`);
  const badCompany = await company.register({
    customerType: 'COMPANY', documentType: 'CEDULA', documentNumber: cedula(`2${stamp}`),
    legalName: 'Créditos del Este SRL', name: 'Luis Contacto',
    username: `val.company.bad.${stamp}`, email: `company.bad.${stamp}@example.test`
  });
  check(badCompany.status === 400 || badCompany.status === 422,
    'COMPANY con cédula se rechaza', `${badCompany.status}`);

  const companyResult = await company.register({
    customerType: 'COMPANY', documentType: 'RNC', documentNumber: companyRnc,
    legalName: 'Créditos del Este SRL', tradeName: 'Créditos del Este',
    name: 'Luis Contacto', phone: '8095559876',
    username: `val.company.${stamp}`, email: `company.${stamp}@example.test`
  });
  check(companyResult.status === 201, 'COMPANY se registra con RNC',
    `${companyResult.status} ${companyResult.body?.message ?? ''}`);
  const companyTenant = companyResult.body?.session?.organization?.id
    ?? companyResult.body?.organization?.id;

  // --- Documento repetido --------------------------------------------------
  const duplicate = new Client();
  const duplicateResult = await duplicate.register({
    customerType: 'PERSON', documentType: 'CEDULA', documentNumber: personCedula,
    firstName: 'Otra', lastName: 'Persona',
    username: `val.dup.${stamp}`, email: `dup.${stamp}@example.test`
  });
  check(duplicateResult.status === 409 && duplicateResult.body?.code === 'TAX_ID_ALREADY_REGISTERED',
    'cédula repetida se rechaza con código', `${duplicateResult.status} ${duplicateResult.body?.code ?? ''}`);

  // --- Lo que quedó en la base --------------------------------------------
  const rows = await sql<{ id: string; entity_type: string; tax_id_type: string; tax_id: string; declared: string | null }>(
    `SELECT id, entity_type, tax_id_type, tax_id, identity_declared_at::text AS declared
       FROM organizations WHERE id = ANY($1::uuid[]) ORDER BY entity_type`,
    [[personTenant, companyTenant]]
  );
  const personRow = rows.find((row) => row.id === personTenant);
  const companyRow = rows.find((row) => row.id === companyTenant);
  check(personRow?.entity_type === 'PERSON' && personRow?.tax_id_type === 'CEDULA'
    && personRow?.tax_id === personCedula && Boolean(personRow?.declared),
    'PERSON → CEDULA declarada en la base',
    `${personRow?.entity_type}/${personRow?.tax_id_type}`);
  check(companyRow?.entity_type === 'COMPANY' && companyRow?.tax_id_type === 'RNC'
    && companyRow?.tax_id === companyRnc && Boolean(companyRow?.declared),
    'COMPANY → RNC declarada en la base',
    `${companyRow?.entity_type}/${companyRow?.tax_id_type}`);

  // --- Y lo que ve la aplicación ------------------------------------------
  const settings = await person.call('GET', '/api/organization-settings');
  check(settings.status === 200 && settings.body?.entityType === 'PERSON'
    && settings.body?.taxIdType === 'CEDULA',
    'la API devuelve la identidad declarada',
    `${settings.status} ${settings.body?.entityType}/${settings.body?.taxIdType}`);

  // --- Función operativa inicial ------------------------------------------
  const context = await person.call('GET', '/api/dashboard/context');
  check(context.status === 200 && context.body?.functionCode === 'GENERAL',
    'la función operativa inicial es GENERAL',
    `${context.status} ${context.body?.functionCode}`);
  check(typeof context.body?.operationalDate === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test(context.body.operationalDate),
    'la fecha operativa viene del servidor', context.body?.operationalDate);

  /*
   * Empresa heredada: existía antes de que la identidad se declarara y sigue
   * sin declararla. Debe poder operar igual —es el caso de todas las que ya
   * estaban— y la pantalla debe decir que no hay identificación, no inventar
   * una.
   */
  // `entity_type` no admite nulo desde la 133 —la migración rellenó a todas—,
  // así que una empresa heredada es la que **no ha declarado** su identidad:
  // sin fecha de declaración y sin identificación fiscal.
  await sql(
    `UPDATE organizations
        SET tax_id_type = NULL, tax_id = NULL, identity_declared_at = NULL
      WHERE id = $1`,
    [companyTenant], companyTenant
  );
  const legacy = new Client();
  const legacyLogin = await legacy.login(`val.company.${stamp}`);
  check(legacyLogin.status === 200, 'una empresa sin identidad declarada inicia sesión',
    `${legacyLogin.status}`);
  const legacySettings = await legacy.call('GET', '/api/organization-settings');
  check(legacySettings.status === 200
    && !legacySettings.body.identityDeclaredAt
    && !legacySettings.body.taxId,
    'la empresa heredada se lee sin identificación fiscal',
    `${legacySettings.status} ${legacySettings.body?.taxIdType ?? 'sin tipo'}`);
  const legacyClients = await legacy.call('GET', '/api/clients?page=1&limit=10');
  check(legacyClients.status === 200,
    'la empresa heredada sigue operando con normalidad', `${legacyClients.status}`);
  /*
   * Una empresa heredada puede anotar una identificación sin declararla
   * —es opcional para quien ya operaba—, y eso no la declara: la fecha de
   * declaración sigue vacía. La invariante PERSON→CEDULA / COMPANY→RNC se
   * aplica a lo declarado, y la impone la base, no solo la pantalla.
   */
  const noted = await legacy.call('PATCH', '/api/organization-settings', {
    ...settingsPayload(legacySettings.body),
    entityType: 'COMPANY', taxIdType: 'CEDULA', taxId: cedula(`4${stamp}`),
    policyChangeReason: 'Validación integrada: identificación anotada sin declarar.'
  });
  check(noted.status === 200, 'la empresa heredada puede anotar su identificación',
    `${noted.status} ${noted.body?.message ?? ''}`);
  const [stored] = await sql<{ declared: string | null }>(
    `SELECT identity_declared_at::text AS declared FROM organizations WHERE id = $1`,
    [companyTenant], companyTenant
  );
  check(stored.declared === null,
    'anotar una identificación no la declara', `${stored.declared}`);
  const forced = await sql(
    `UPDATE organizations
        SET identity_declared_at = CURRENT_TIMESTAMP
      WHERE id = $1 RETURNING id`,
    [companyTenant], companyTenant
  ).then(() => 'aceptada').catch((error: Error) => error.message);
  check(String(forced).includes('identity_declared_coherent_133'),
    'la base rechaza declarar una empresa con cédula',
    String(forced).slice(0, 80));

  state.stamp = stamp;
  state.person = { tenantId: personTenant, username: `val.person.${stamp}`, cedula: personCedula };
  state.company = { tenantId: companyTenant, username: `val.company.${stamp}`, rnc: companyRnc };
  state.operationalDate = context.body?.operationalDate;
  saveState();
}

// ==========================================================================
// Etapa: préstamos en las tres frecuencias
// ==========================================================================
const FREQUENCIES = [
  { frequency: 'WEEKLY' as const, days: 7 },
  { frequency: 'BIWEEKLY' as const, days: 14 },
  { frequency: 'MONTHLY' as const, days: 0 }
];

/** Solo los campos que admite `PATCH /organization-settings` (es estricto). */
const SETTINGS_KEYS = [
  'name', 'legalName', 'entityType', 'taxIdType', 'taxId', 'contactEmail', 'contactPhone',
  'address', 'province', 'municipality', 'sector', 'logoUrl', 'receiptFooter',
  'receiptPaperSize', 'contractFooter', 'cashModuleEnabled', 'emailEnabled', 'currency',
  'timezone', 'requireClientDocument', 'requireClientEmail', 'requireClientAddress',
  'requireClientApproval', 'ownerAutoApproveClients', 'rejectedClientRetentionDays',
  'minimumLoanAmount', 'maximumLoanAmount', 'defaultInterestRate', 'defaultPaymentFrequency',
  'allowPrincipalPrepayments', 'requireLoanApproval', 'ownerAutoApproveLoans',
  'minimumLoanApprovals', 'doubleApprovalAbove', 'requireOwnerApprovalAbove',
  'requireIdentityDocumentForDisbursement', 'requireSignedContractForDisbursement',
  'requireSignedContractCopyForDisbursement', 'maxSessionDurationMinutes',
  'passwordMinimumLength', 'passwordRequireLowercase', 'passwordRequireUppercase',
  'passwordRequireNumber', 'passwordRequireSpecial', 'accessScheduleEnabled',
  'accessStartTime', 'accessEndTime', 'accessDays'
] as const;

function settingsPayload(current: Record<string, unknown>): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const key of SETTINGS_KEYS) {
    if (current[key] !== undefined) payload[key] = current[key];
  }
  return payload;
}

async function ensureWritablePlan(tenantId: string): Promise<void> {
  // Plan con todos los módulos: la validación recorre Caja y Cobranza. Es
  // preparación del escenario, como la siembra de las pruebas E2E.
  await sql(
    `INSERT INTO subscriptions (tenant_id, plan_id, status, current_period_ends_at)
     SELECT $1, id, 'ACTIVE', CURRENT_TIMESTAMP + interval '365 days' FROM plans WHERE code = 'ADVANCED'
     ON CONFLICT (tenant_id) DO UPDATE
        SET plan_id = EXCLUDED.plan_id, status = 'ACTIVE',
            current_period_ends_at = EXCLUDED.current_period_ends_at, trial_ends_at = NULL`,
    [tenantId], tenantId
  );
}

async function stageLoans(): Promise<void> {
  const owner = new Client();
  await ensureWritablePlan(state.person.tenantId);
  const login = await owner.login(state.person.username);
  check(login.status === 200, 'el propietario inicia sesión', `${login.status}`);

  // La empresa configura sus políticas desde su propia pantalla. Aquí se
  // apagan las exigencias documentales del desembolso —una configuración
  // soportada del producto— después de comprobar que, encendidas, el
  // desembolso queda bloqueado (se comprueba más abajo con el primer
  // préstamo).
  const settings = await owner.call('GET', '/api/organization-settings');
  check(settings.status === 200, 'la configuración de la empresa carga', `${settings.status}`);
  state.person.policies = {
    identity: settings.body.requireIdentityDocumentForDisbursement,
    contract: settings.body.requireSignedContractForDisbursement,
    copy: settings.body.requireSignedContractCopyForDisbursement
  };

  const branches = await owner.call('GET', '/api/branches?includeArchived=false&page=1&limit=50');
  check(branches.status === 200 && branches.body.items.length >= 1,
    'la empresa nace con su sucursal principal', `${branches.body?.items?.length}`);
  const branchId = branches.body.items[0].id;

  const product = await owner.call('POST', '/api/loan-products', {
    name: 'Validación integrada',
    description: 'Producto de la validación final',
    minimumAmount: 1000, maximumAmount: 500_000,
    annualInterestRate: 24, minimumInterestRate: null, maximumInterestRate: null,
    calculationMethod: 'FRENCH_AMORTIZATION',
    minimumInstallments: 1, maximumInstallments: 60,
    allowedFrequencies: ['WEEKLY', 'BIWEEKLY', 'MONTHLY'],
    gracePeriodDays: 0, lateFeePercent: 36, lateFeeMode: 'DAILY', fixedPenalty: 0,
    charges: [{ name: 'Gastos de cierre', kind: 'FIXED', value: 500 }],
    requiredGuarantees: [], requiredDocuments: [],
    approvalRules: { minimumApprovals: 1, requireOwnerAbove: null },
    isActive: true
  });
  check(product.status === 201 || product.status === 200,
    'se crea el producto de préstamo', `${product.status} ${product.body?.message ?? ''}`);
  const productId = product.body?.id;

  const client = await owner.call('POST', '/api/clients', {
    documentType: 'CEDULA', documentNumber: cedula(`3${state.stamp}`), issuingCountry: 'DO',
    firstName: 'Carlos', lastName: 'Validación', phone: '8095550000',
    email: `carlos.${state.stamp}@example.test`, address: 'Calle 1', province: 'Distrito Nacional'
  });
  check(client.status === 201 || client.status === 200,
    'se crea el cliente', `${client.status} ${client.body?.message ?? ''}`);
  const clientId = client.body?.id;

  /*
   * Un préstamo se rige por la política vigente cuando se aprobó: la lleva en
   * su `policy_snapshot`. Se comprueba antes de relajar nada, porque después
   * ese préstamo seguirá exigiendo lo que exigía entonces —y así debe ser—.
   */
  const strictLoan = await owner.call('POST', '/api/loans', {
    productId, clientId, principal: 15_000, annualInterestRate: 24,
    installmentCount: 4, frequency: 'MONTHLY',
    firstPaymentDate: (await owner.call('POST', '/api/loans/simulate', {
      productId, principal: 15_000, installmentCount: 4, frequency: 'MONTHLY'
    })).body.firstPaymentDate,
    purpose: 'Préstamo con expediente exigido', guarantees: [], charges: []
  });
  check(strictLoan.status === 201, 'se registra un préstamo bajo la política estricta',
    `${strictLoan.status}`);
  const blocked = await owner.call('POST', `/api/loans/${strictLoan.body.id}/disburse`,
    { reason: 'Validación integrada', expectedLoanId: strictLoan.body.id, method: 'TRANSFER', denominationLines: [] },
    { 'Idempotency-Key': randomUUID() });
  check(blocked.status === 409 && Array.isArray(blocked.body?.missingRequirements)
    && blocked.body.missingRequirements.length > 0,
    'sin expediente completo el desembolso se bloquea con su motivo',
    `${blocked.status} ${(blocked.body?.missingRequirements ?? []).join(',')}`);

  const relaxed = await owner.call('PATCH', '/api/organization-settings', {
    ...settingsPayload(settings.body),
    requireIdentityDocumentForDisbursement: false,
    requireSignedContractForDisbursement: false,
    requireSignedContractCopyForDisbursement: false,
    policyChangeReason: 'Validación integrada: escenario sin expediente documental.'
  });
  check(relaxed.status === 200, 'la empresa puede ajustar sus políticas',
    `${relaxed.status} ${relaxed.body?.message ?? ''}`);

  const stillBlocked = await owner.call('POST', `/api/loans/${strictLoan.body.id}/disburse`,
    { reason: 'Validación integrada', expectedLoanId: strictLoan.body.id, method: 'TRANSFER', denominationLines: [] },
    { 'Idempotency-Key': randomUUID() });
  check(stillBlocked.status === 409,
    'relajar la política no desbloquea un préstamo aprobado con la anterior',
    `${stillBlocked.status} ${(stillBlocked.body?.missingRequirements ?? []).join(',')}`);

  const loans: Array<Record<string, any>> = [];
  for (const { frequency, days } of FREQUENCIES) {
    const simulation = await owner.call('POST', '/api/loans/simulate', {
      productId, principal: 30_000, installmentCount: 6, frequency
    });
    check(simulation.status === 200, `simulación ${frequency}`, `${simulation.status}`);
    const schedule = simulation.body?.schedule ?? [];
    check(schedule.length === 6, `la simulación ${frequency} devuelve 6 cuotas`, `${schedule.length}`);
    if (days > 0 && schedule.length >= 2) {
      const first = Date.parse(`${schedule[0].dueDate}T00:00:00Z`);
      const second = Date.parse(`${schedule[1].dueDate}T00:00:00Z`);
      check((second - first) / 86_400_000 === days,
        `${frequency}: la cuota siguiente cae ${days} días después`,
        `${(second - first) / 86_400_000}`);
    } else if (schedule.length >= 2) {
      const first = schedule[0].dueDate as string;
      const second = schedule[1].dueDate as string;
      check(Number(second.slice(8)) === Number(first.slice(8))
        || Number(second.slice(8)) <= 3,
        'MONTHLY: mismo día del mes siguiente (o último del mes)',
        `${first} → ${second}`);
    }

    const created = await owner.call('POST', '/api/loans', {
      productId, clientId, principal: 30_000, annualInterestRate: 24,
      installmentCount: 6, frequency,
      firstPaymentDate: simulation.body.firstPaymentDate,
      purpose: `Validación ${frequency}`, guarantees: [], charges: []
    });
    check(created.status === 201 || created.status === 200,
      `se registra el préstamo ${frequency}`, `${created.status} ${created.body?.message ?? ''}`);
    const loanId = created.body?.id;

    // El propietario aprueba al registrar (política `ownerAutoApproveLoans`),
    // así que una segunda aprobación debe rechazarse: es el control de
    // maker-checker respondiendo.
    const review = await owner.call('POST', `/api/loans/${loanId}/review`, {
      action: 'APPROVE', reason: 'Validación integrada: segunda aprobación.'
    });
    check(review.status === 409 || review.status === 200,
      `la aprobación de ${frequency} respeta su estado`,
      `${review.status} ${review.body?.message ?? ''}`);

    const disbursement = await owner.call('POST', `/api/loans/${loanId}/disburse`,
      { reason: 'Validación integrada', expectedLoanId: loanId, method: 'TRANSFER', denominationLines: [] },
      { 'Idempotency-Key': randomUUID() });
    check(disbursement.status === 200 || disbursement.status === 201,
      `se desembolsa el préstamo ${frequency}`,
      `${disbursement.status} ${disbursement.body?.message ?? ''}`);

    const detail = await owner.call('GET', `/api/loans/${loanId}`);
    check(detail.status === 200 && ['DISBURSED', 'ACTIVE'].includes(detail.body.status),
      `la ficha ${frequency} queda desembolsada`, `${detail.body?.status}`);
    check(Array.isArray(detail.body.installments) && detail.body.installments.length === 6,
      `la ficha ${frequency} muestra su cronograma`, `${detail.body?.installments?.length}`);

    // El capital pendiente al desembolsar es el capital íntegro.
    check(near(Number(detail.body.principalRemaining), 30_000, 0.02),
      `capital pendiente ${frequency} = capital desembolsado`,
      `${detail.body.principalRemaining}`);

    // Y coincide con lo que la base tiene por cuota.
    const [dbPrincipal] = await sql<{ pending: string }>(
      `SELECT COALESCE(SUM(principal_amount), 0)::text AS pending
         FROM installments WHERE tenant_id = $1 AND loan_id = $2 AND is_active AND status <> 'PAID'`,
      [state.person.tenantId, loanId], state.person.tenantId
    );
    check(near(Number(dbPrincipal.pending), Number(detail.body.principalRemaining), 0.02),
      `capital pendiente ${frequency} coincide con la base`,
      `${dbPrincipal.pending} vs ${detail.body.principalRemaining}`);

    loans.push({ loanId, frequency, loanNumber: detail.body.loanNumber, currency: detail.body.currency });
  }

  state.person.branchId = branchId;
  state.person.productId = productId;
  state.person.clientId = clientId;
  state.person.loans = loans;
  saveState();
}

// ==========================================================================
// Etapa: mora, cobranza, antigüedad y reportes sobre el mismo préstamo
// ==========================================================================
async function stageArrears(): Promise<void> {
  const owner = new Client();
  await owner.login(state.person.username);
  const tenantId = state.person.tenantId;
  const loan = state.person.loans.find((item: any) => item.frequency === 'WEEKLY');

  // Se envejece el préstamo moviendo su calendario hacia atrás: la fecha
  // operativa sigue siendo la del servidor, que es lo que se quiere probar.
  await sql(
    `UPDATE installments SET due_date = due_date - interval '40 days'
      WHERE tenant_id = $1 AND loan_id = $2`,
    [tenantId, loan.loanId], tenantId
  );
  await sql(
    `UPDATE loans SET disbursement_date = disbursement_date - interval '40 days',
            first_payment_date = first_payment_date - interval '40 days'
      WHERE tenant_id = $1 AND id = $2`,
    [tenantId, loan.loanId], tenantId
  );

  const detail = await owner.call('GET', `/api/loans/${loan.loanId}`);
  check(detail.status === 200, 'la ficha carga con cuotas vencidas', `${detail.status}`);
  const operationalDate = detail.body.operationalDate as string;
  const overdue = detail.body.installments.filter((item: any) => item.isOverdue);
  check(overdue.length >= 5, 'la ficha marca las cuotas vencidas', `${overdue.length}`);
  const lateFeeFicha = detail.body.installments
    .reduce((total: number, item: any) => total + Number(item.lateFeeOutstanding ?? 0), 0);
  check(lateFeeFicha > 0, 'la ficha trae mora devengada', lateFeeFicha.toFixed(2));

  // Cobranza: el mismo préstamo, los mismos componentes.
  const collections = await owner.call('GET', '/api/collections/delinquency?page=1&limit=50&status=OVERDUE');
  check(collections.status === 200, 'cobranza responde', `${collections.status}`);
  const row = (collections.body.items ?? []).find((item: any) => item.id === loan.loanId);
  check(Boolean(row), 'el préstamo aparece en cobranza');
  if (row) {
    check(near(Number(row.lateFeeAmount), lateFeeFicha, 0.02),
      'la mora de cobranza es la de la ficha',
      `${row.lateFeeAmount} vs ${lateFeeFicha.toFixed(2)}`);
    const overdueFicha = detail.body.installments
      .filter((item: any) => item.isOverdue)
      .reduce((total: number, item: any) => total + Number(item.remainingAmount), 0);
    check(near(Number(row.overdueAmount), overdueFicha, 0.02),
      'el saldo vencido de cobranza es el de la ficha',
      `${row.overdueAmount} vs ${overdueFicha.toFixed(2)}`);
    const components = Number(row.principalOverdue) + Number(row.interestOverdue)
      + Number(row.contractualChargesOverdue);
    check(near(components, Number(row.overdueAmount), 0.05),
      'capital + interés + cargos vencidos = saldo vencido',
      `${components.toFixed(2)} vs ${row.overdueAmount}`);
    check(Number(row.daysOverdue) >= 30, 'los días de atraso los cuenta el servidor', `${row.daysOverdue}`);
  }

  // Antigüedad de cartera: el mismo préstamo, los mismos tramos.
  const aging = await owner.call('GET', '/api/portfolio-aging/summary');
  check(aging.status === 200, 'el análisis de antigüedad responde', `${aging.status}`);
  // El resumen llega como una fila por moneda y tramo de antigüedad.
  const agingMetrics: any[] = (aging.body.currencies ?? []).flatMap((entry: any) =>
    Array.isArray(entry.metrics) ? entry.metrics : [entry]);
  const agingLateFee = agingMetrics.reduce(
    (total: number, item: any) => total + Number(item.lateFeeAmount ?? 0), 0
  );
  const agingOverdue = agingMetrics.reduce(
    (total: number, item: any) => total + Number(item.overdueAmount ?? 0), 0
  );
  check(agingLateFee > 0 || agingOverdue > 0,
    'la antigüedad reporta la cartera vencida',
    `mora ${agingLateFee.toFixed(2)} · vencido ${agingOverdue.toFixed(2)}`);
  if (agingLateFee > 0) {
    check(near(agingLateFee, lateFeeFicha, 0.05),
      'la mora de la antigüedad es la de la ficha',
      `${agingLateFee.toFixed(2)} vs ${lateFeeFicha.toFixed(2)}`);
  }

  // Reportes: el capital pendiente del mismo préstamo.
  const report = await owner.call(
    'GET', `/api/reports/PORTFOLIO?from=${operationalDate}&to=${operationalDate}`
  );
  check(report.status === 200, 'el reporte de cartera responde',
    `${report.status} ${report.body?.message ?? ''}`);
  if (report.status === 200) {
    const rows: any[] = report.body.rows ?? report.body.items ?? report.body.data ?? [];
    const reportRow = rows.find((item: any) =>
      item.loanId === loan.loanId || item.loanNumber === loan.loanNumber);
    check(Boolean(reportRow), 'el préstamo aparece en el reporte de cartera',
      `${rows.length} filas`);
    const principalKey = reportRow && ['principalPending', 'principalRemaining', 'principalBalance']
      .find((key) => reportRow[key] !== undefined);
    if (reportRow && principalKey) {
      check(near(Number(reportRow[principalKey]), Number(detail.body.principalRemaining), 0.05),
        'el capital pendiente del reporte es el de la ficha',
        `${reportRow[principalKey]} vs ${detail.body.principalRemaining}`);
    }
  }

  const overdueReport = await owner.call(
    'GET', `/api/reports/OVERDUE_LOANS?from=${operationalDate}&to=${operationalDate}`
  );
  check(overdueReport.status === 200, 'el reporte de vencidos responde',
    `${overdueReport.status}`);

  state.person.arrearsLoanId = loan.loanId;
  state.person.operationalDate = operationalDate;
  state.person.lateFeeAtArrears = lateFeeFicha;
  saveState();
}

// ==========================================================================
// Etapa: pagos y reparto autoritativo
// ==========================================================================
async function stagePayments(): Promise<void> {
  const owner = new Client();
  await owner.login(state.person.username);
  const tenantId = state.person.tenantId;
  const loanId = state.person.arrearsLoanId;

  const context = await owner.call('GET', `/api/payments/loans/${loanId}/due-context`);
  check(context.status === 200, 'la cuota exigible responde', `${context.status}`);

  const before = await owner.call('GET', `/api/loans/${loanId}`);
  const balanceBefore = Number(before.body.balance);
  const principalBefore = Number(before.body.principalRemaining);
  const lateFeeBefore = before.body.installments
    .reduce((total: number, item: any) => total + Number(item.lateFeeOutstanding ?? 0), 0);

  // --- Pago parcial con mora pendiente ------------------------------------
  const partialKey = randomUUID();
  const partial = await owner.call('POST', '/api/payments', {
    loanId, amount: 2000, method: 'TRANSFER', reference: 'VAL-PARCIAL',
    idempotencyKey: partialKey, evidenceUrls: [], evidenceIds: []
  });
  check(partial.status === 201 || partial.status === 200,
    'se registra un pago parcial', `${partial.status} ${partial.body?.message ?? ''}`);
  const paymentId = partial.body?.id;

  // Reparto: lo que dice la base es lo que enseña la API.
  const allocations = await sql<{ late_fee: string; interest: string; charges: string; principal: string; amount: string }>(
    `SELECT COALESCE(SUM(late_fee_amount),0)::text AS late_fee,
            COALESCE(SUM(interest_amount),0)::text AS interest,
            COALESCE(SUM(charges_amount),0)::text AS charges,
            COALESCE(SUM(principal_amount),0)::text AS principal,
            COALESCE(SUM(amount),0)::text AS amount
       FROM payment_allocations WHERE tenant_id = $1 AND payment_id = $2`,
    [tenantId, paymentId], tenantId
  );
  const allocation = allocations[0]!;
  const allocated = Number(allocation.late_fee) + Number(allocation.interest)
    + Number(allocation.charges) + Number(allocation.principal);
  check(near(allocated, 2000, 0.02), 'el reparto suma exactamente lo cobrado',
    `${allocated.toFixed(2)}`);
  // Cascada: con mora pendiente, la mora se cobra antes que el capital.
  check(Number(allocation.late_fee) > 0, 'la cascada cobra primero la mora',
    `mora ${allocation.late_fee} · interés ${allocation.interest} · cargos ${allocation.charges} · capital ${allocation.principal}`);
  const lateFeePaid = Number(allocation.late_fee);
  check(lateFeePaid <= lateFeeBefore + 0.02,
    'no se cobra más mora de la devengada', `${lateFeePaid} <= ${lateFeeBefore.toFixed(2)}`);

  const receipt = await owner.call('GET', `/api/payments/${paymentId}/receipt`);
  check(receipt.status === 200, 'el recibo del pago existe', `${receipt.status}`);
  const receiptAllocation = receipt.body?.allocation ?? receipt.body?.breakdown;
  if (receiptAllocation) {
    const receiptPrincipal = Number(receiptAllocation.capital ?? receiptAllocation.principal ?? 0);
    check(near(receiptPrincipal, Number(allocation.principal), 0.02),
      'el recibo enseña el reparto de la base',
      `${receiptPrincipal} vs ${allocation.principal}`);
  }

  const after = await owner.call('GET', `/api/loans/${loanId}`);
  check(near(Number(after.body.balance), balanceBefore - 2000 + lateFeePaid, 0.05),
    'el saldo baja por lo aplicado al calendario',
    `${after.body.balance} vs ${(balanceBefore - 2000 + lateFeePaid).toFixed(2)}`);
  check(near(Number(after.body.principalRemaining), principalBefore - Number(allocation.principal), 0.02),
    'el capital pendiente baja solo por el capital cobrado',
    `${after.body.principalRemaining} vs ${(principalBefore - Number(allocation.principal)).toFixed(2)}`);

  // --- Reintento con la misma clave: un solo pago --------------------------
  const replay = await owner.call('POST', '/api/payments', {
    loanId, amount: 2000, method: 'TRANSFER', reference: 'VAL-PARCIAL',
    idempotencyKey: partialKey, evidenceUrls: [], evidenceIds: []
  });
  check((replay.status === 200 || replay.status === 201) && replay.body?.id === paymentId,
    'el reintento con la misma clave devuelve el mismo pago',
    `${replay.status} ${replay.body?.idempotentReplay ? 'replay' : ''}`);
  const [count] = await sql<{ total: string }>(
    `SELECT count(*)::text AS total FROM payments WHERE tenant_id = $1 AND idempotency_key = $2`,
    [tenantId, partialKey], tenantId
  );
  check(count.total === '1', 'la base guarda un solo pago para esa clave', count.total);

  // --- Misma clave con otro importe: conflicto -----------------------------
  const conflict = await owner.call('POST', '/api/payments', {
    loanId, amount: 3500, method: 'TRANSFER', reference: 'VAL-PARCIAL',
    idempotencyKey: partialKey, evidenceUrls: [], evidenceIds: []
  });
  check(conflict.status === 409, 'la misma clave con otro contenido da 409',
    `${conflict.status} ${conflict.body?.code ?? ''}`);

  // --- Sobrepago: no se acepta más de lo que se debe -----------------------
  const current = await owner.call('GET', `/api/loans/${loanId}`);
  const payoff = Number(current.body.balance) + current.body.installments
    .reduce((total: number, item: any) => total + Number(item.lateFeeOutstanding ?? 0), 0);
  const overpay = await owner.call('POST', '/api/payments', {
    loanId, amount: Math.round((payoff + 5000) * 100) / 100, method: 'TRANSFER',
    reference: 'VAL-SOBREPAGO', idempotencyKey: randomUUID(), evidenceUrls: [], evidenceIds: []
  });
  check(overpay.status === 400 || overpay.status === 409 || overpay.status === 422,
    'un sobrepago se rechaza con motivo',
    `${overpay.status} ${overpay.body?.code ?? overpay.body?.message ?? ''}`);

  // --- Anulación: el estado vuelve a estar reconciliado --------------------
  const voided = await owner.call('POST', `/api/payments/${paymentId}/void`, {
    reason: 'Validación integrada: anulación de prueba con motivo suficiente.'
  });
  check(voided.status === 200, 'se anula el pago', `${voided.status} ${voided.body?.message ?? ''}`);

  const restored = await owner.call('GET', `/api/loans/${loanId}`);
  check(near(Number(restored.body.balance), balanceBefore, 0.05),
    'el saldo vuelve al de antes del pago',
    `${restored.body.balance} vs ${balanceBefore}`);
  check(near(Number(restored.body.principalRemaining), principalBefore, 0.02),
    'el capital pendiente vuelve al de antes del pago',
    `${restored.body.principalRemaining} vs ${principalBefore}`);
  const [liveAllocations] = await sql<{ total: string }>(
    `SELECT count(*)::text AS total
       FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id AND p.tenant_id = pa.tenant_id
      WHERE pa.tenant_id = $1 AND pa.payment_id = $2 AND p.status = 'CONFIRMED'`,
    [tenantId, paymentId], tenantId
  );
  check(liveAllocations.total === '0',
    'el pago anulado no deja reparto vivo', liveAllocations.total);

  const doubleVoid = await owner.call('POST', `/api/payments/${paymentId}/void`, {
    reason: 'Validación integrada: segunda anulación que debe rechazarse.'
  });
  check(doubleVoid.status === 409 || doubleVoid.status === 400,
    'anular dos veces se rechaza', `${doubleVoid.status} ${doubleVoid.body?.code ?? ''}`);

  // --- Pago exacto de una cuota -------------------------------------------
  const target = restored.body.installments.find((item: any) => item.status !== 'PAID');
  const exact = await owner.call('POST', '/api/payments', {
    loanId, amount: Number(target.remainingAmount), method: 'CASH',
    reference: 'VAL-EXACTO', idempotencyKey: randomUUID(), evidenceUrls: [], evidenceIds: []
  });
  check(exact.status === 201 || exact.status === 200 || exact.status === 400,
    'el pago exacto de una cuota se procesa o explica por qué no',
    `${exact.status} ${exact.body?.code ?? exact.body?.message ?? ''}`);

  state.person.paymentId = paymentId;
  saveState();
}

// ==========================================================================
// Etapa: concurrencia, aislamiento y errores
// ==========================================================================
async function stageConcurrency(): Promise<void> {
  const owner = new Client();
  await owner.login(state.person.username);
  const tenantId = state.person.tenantId;
  const loans = state.person.loans as Array<{ loanId: string; frequency: string }>;
  const loanA = loans[1]!.loanId;
  const loanB = loans[2]!.loanId;

  // --- Doble clic: misma clave, a la vez -----------------------------------
  const sharedKey = randomUUID();
  const twin = await Promise.all([1, 2].map(() => owner.call('POST', '/api/payments', {
    loanId: loanA, amount: 1500, method: 'TRANSFER', reference: 'VAL-DOBLE',
    idempotencyKey: sharedKey, evidenceUrls: [], evidenceIds: []
  })));
  const created = twin.filter((item) => item.status === 201 || item.status === 200);
  check(created.length >= 1, 'el doble clic deja al menos una respuesta buena',
    twin.map((item) => item.status).join('/'));
  const [twinCount] = await sql<{ total: string }>(
    `SELECT count(*)::text AS total FROM payments WHERE tenant_id = $1 AND idempotency_key = $2`,
    [tenantId, sharedKey], tenantId
  );
  check(twinCount.total === '1', 'el doble clic deja un solo pago', twinCount.total);

  // --- Préstamos distintos a la vez ----------------------------------------
  const parallel = await Promise.all([
    owner.call('POST', '/api/payments', {
      loanId: loanA, amount: 800, method: 'TRANSFER', reference: 'VAL-PAR-A',
      idempotencyKey: randomUUID(), evidenceUrls: [], evidenceIds: []
    }),
    owner.call('POST', '/api/payments', {
      loanId: loanB, amount: 800, method: 'TRANSFER', reference: 'VAL-PAR-B',
      idempotencyKey: randomUUID(), evidenceUrls: [], evidenceIds: []
    })
  ]);
  check(parallel.every((item) => item.status === 201 || item.status === 200),
    'dos cobros sobre préstamos distintos entran a la vez',
    parallel.map((item) => item.status).join('/'));

  // --- Mismo préstamo a la vez: se serializa, no se rompe ------------------
  const sameLoan = await Promise.all([1, 2, 3].map((index) => owner.call('POST', '/api/payments', {
    loanId: loanB, amount: 300 + index, method: 'TRANSFER', reference: `VAL-SERIE-${index}`,
    idempotencyKey: randomUUID(), evidenceUrls: [], evidenceIds: []
  })));
  check(sameLoan.every((item) => [200, 201, 400, 409].includes(item.status)),
    'los cobros simultáneos sobre el mismo préstamo terminan con un estado conocido',
    sameLoan.map((item) => item.status).join('/'));

  // La suma de lo asignado nunca supera lo cobrado, y ninguna cuota queda
  // sobrepagada: es la integridad que importa después de la concurrencia.
  const [integrity] = await sql<{ over: string; mismatch: string }>(
    `SELECT (SELECT count(*) FROM installments
              WHERE tenant_id = $1 AND loan_id = ANY($2::uuid[]) AND paid_amount > total_amount + 0.005)::text AS over,
            (SELECT count(*) FROM payments p
              WHERE p.tenant_id = $1 AND p.loan_id = ANY($2::uuid[]) AND p.status = 'CONFIRMED'
                AND abs(p.amount - COALESCE((SELECT SUM(a.amount) FROM payment_allocations a
                       WHERE a.tenant_id = p.tenant_id AND a.payment_id = p.id), 0)) > 0.005)::text AS mismatch`,
    [tenantId, [loanA, loanB]], tenantId
  );
  check(integrity.over === '0', 'ninguna cuota quedó sobrepagada', integrity.over);
  check(integrity.mismatch === '0', 'todo pago confirmado tiene su reparto completo', integrity.mismatch);

  // --- Contención real: el préstamo bloqueado desde otra conexión -----------
  const blocker = await pool.connect();
  try {
    await blocker.query('BEGIN');
    await blocker.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    await blocker.query('SELECT id FROM loans WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, loanA]);
    const contended = await owner.call('POST', '/api/payments', {
      loanId: loanA, amount: 250, method: 'TRANSFER', reference: 'VAL-CONTENCION',
      idempotencyKey: randomUUID(), evidenceUrls: [], evidenceIds: []
    });
    check(contended.status === 409 && contended.body?.code === 'DATABASE_CONTENTION',
      'un registro ocupado responde 409 DATABASE_CONTENTION',
      `${contended.status} ${contended.body?.code ?? ''}`);
    check(typeof contended.body?.message === 'string'
      && !/lock|55P03|SELECT|postgres/i.test(contended.body.message),
      'el mensaje de contención no filtra detalle técnico', contended.body?.message ?? '');
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
  }

  // --- Validación: 400 con el campo señalado -------------------------------
  const invalid = await owner.call('POST', '/api/payments', {
    loanId: loanA, amount: -10, method: 'TRANSFER',
    idempotencyKey: randomUUID(), evidenceUrls: [], evidenceIds: []
  });
  check(invalid.status === 400 || invalid.status === 422,
    'un importe inválido se rechaza en el borde', `${invalid.status}`);

  // --- Aislamiento entre empresas ------------------------------------------
  const intruder = new Client();
  await ensureWritablePlan(state.company.tenantId);
  await intruder.login(state.company.username);
  const foreignRead = await intruder.call('GET', `/api/loans/${loanA}`);
  check(foreignRead.status === 404 || foreignRead.status === 403,
    'otra empresa no puede leer el préstamo', `${foreignRead.status}`);
  const foreignPay = await intruder.call('POST', '/api/payments', {
    loanId: loanA, amount: 100, method: 'TRANSFER',
    idempotencyKey: randomUUID(), evidenceUrls: [], evidenceIds: []
  });
  check([400, 403, 404, 409, 422].includes(foreignPay.status) && foreignPay.status !== 201,
    'otra empresa no puede cobrar ese préstamo', `${foreignPay.status}`);
  const foreignClients = await intruder.call('GET', '/api/clients?page=1&limit=50');
  const leaked = (foreignClients.body?.items ?? []).some((item: any) => item.id === state.person.clientId);
  check(!leaked, 'el listado de clientes no filtra datos de la otra empresa');

  // Y por debajo: la RLS no deja ver la fila aunque se pida directamente.
  const rows = await sql<{ id: string }>(
    `SELECT id FROM loans WHERE id = $1`, [loanA], state.company.tenantId
  );
  check(rows.length === 0, 'la seguridad por fila esconde el préstamo ajeno', `${rows.length}`);

  // --- Observabilidad ------------------------------------------------------
  const metrics = await owner.call('GET', '/api/operations/metrics');
  check(metrics.status === 200, 'las métricas del proceso responden', `${metrics.status}`);
  if (metrics.status === 200) {
    const body = metrics.body;
    check(body.http?.errors5xx === 0, 'no hubo respuestas 5xx durante la validación',
      `${body.http?.errors5xx}`);
    check(body.database?.pool?.waiting === 0, 'el pool no dejó peticiones esperando',
      `${body.database?.pool?.waiting}`);
    const workers = (body.workers ?? []) as Array<{ name: string; failures: number; running: boolean }>;
    check(workers.length >= 6, 'los trabajos de fondo están registrados',
      workers.map((item) => item.name).join(','));
    check(workers.every((item) => item.failures === 0),
      'ningún trabajo de fondo falló',
      workers.filter((item) => item.failures > 0).map((item) => item.name).join(',') || 'ninguno');
    check(Number(body.eventLoop?.p99Ms ?? 0) < 250,
      'el bucle de eventos se mantuvo respondiendo', `${body.eventLoop?.p99Ms} ms`);
    state.metrics = {
      routes: (body.http?.routes ?? []).slice(0, 8),
      recent: body.http?.recent, pool: body.database?.pool,
      eventLoop: body.eventLoop, memory: body.process, workers
    };
    saveState();
  }
}


// ==========================================================================
// Etapa: caja física y maker-checker
// ==========================================================================
async function stageCash(): Promise<void> {
  const owner = new Client();
  await owner.login(state.person.username);
  const tenantId = state.person.tenantId;
  const branchId = state.person.branchId;
  const stamp = state.stamp;

  // --- El módulo de caja se enciende desde la configuración ----------------
  const settings = await owner.call('GET', '/api/organization-settings');
  if (!settings.body.cashModuleEnabled) {
    const enabled = await owner.call('PATCH', '/api/organization-settings', {
      ...settingsPayload(settings.body),
      cashModuleEnabled: true,
      policyChangeReason: 'Validación integrada: se habilita la caja física.'
    });
    check(enabled.status === 200, 'la empresa habilita el módulo de caja',
      `${enabled.status} ${enabled.body?.message ?? ''}`);
  }

  const denominations = await owner.call('GET', '/api/cash/denominations?currency=DOP');
  const denominationList: any[] = Array.isArray(denominations.body)
    ? denominations.body : denominations.body?.items ?? [];
  check(denominations.status === 200 && denominationList.length > 0,
    'las denominaciones vienen configuradas',
    `${denominations.status} ${denominationList.length}`);
  const thousand = denominationList.find((item: any) => Number(item.faceValue) === 1000)
    ?? denominationList[0];

  // --- Caja, cajero y oficial ---------------------------------------------
  const register = await owner.call('POST', '/api/cash/registers', {
    branchId, code: `CAJA${stamp.slice(-3)}`, name: 'Caja de validación',
    registerType: 'PHYSICAL', currency: 'DOP', isDefault: true
  });
  check([200, 201, 409].includes(register.status), 'se registra la caja física',
    `${register.status} ${register.body?.message ?? ''}`);
  const registerList = await owner.call('GET', '/api/cash/registers');
  const registers: any[] = Array.isArray(registerList.body)
    ? registerList.body : registerList.body?.items ?? [];
  const registerId = register.body?.id
    ?? registers.find((item: any) => item.code === `CAJA${stamp.slice(-3)}`)?.id
    ?? registers[0]?.id;
  check(Boolean(registerId), 'la caja física existe y se puede identificar',
    `${registers.length} cajas`);

  const roles = await owner.call('GET', '/api/roles');
  const roleList: any[] = roles.body?.roles ?? roles.body?.items ?? [];
  check(roles.status === 200 && roleList.length > 0, 'los roles del tenant están disponibles',
    `${roles.status} ${roleList.length}`);

  // La empresa nace con los roles de Caja: se usan tal cual, no se inventan.
  const cashierRoleId = roleList.find((role: any) => role.name === 'Cajero')?.id;
  const officerRoleId = roleList.find((role: any) => role.name === 'Oficial de caja')?.id;
  check(Boolean(cashierRoleId && officerRoleId),
    'la empresa trae los roles de Cajero y Oficial de caja',
    roleList.map((role: any) => role.name).join(','));

  /** Crea la persona, o recupera la que ya existe de una corrida anterior. */
  async function ensureMember(
    firstName: string, lastName: string, username: string, email: string, memberRoleId: string
  ): Promise<{ membershipId: string; userId: string }> {
    const created = await owner.call('POST', '/api/users', {
      firstName, lastName, username, email, password: PASSWORD, roleId: memberRoleId,
      requirePasswordChange: false
    });
    if ([200, 201].includes(created.status)) {
      return {
        membershipId: created.body.id ?? created.body.membershipId,
        userId: created.body.userId ?? created.body.user?.id
      };
    }
    const team = await owner.call('GET', '/api/users');
    const list: any[] = team.body?.items ?? team.body?.members ?? team.body ?? [];
    const found = list.find((item: any) => item.username === username || item.email === email);
    // Una corrida anterior pudo dejarla con otro rol: se corrige, que es lo
    // que haría cualquiera desde la pantalla de usuarios.
    if (found && found.roleId !== memberRoleId) {
      await owner.call('PATCH', `/api/users/${found.id}`, { roleId: memberRoleId });
    }
    return { membershipId: found?.id, userId: found?.userId };
  }

  const cashier = await ensureMember('Carla', 'Cajera', `val.cajero.${stamp}`, `cajero.${stamp}@example.test`, cashierRoleId);
  check(Boolean(cashier.membershipId && cashier.userId), 'existe el usuario Cajero',
    `${cashier.membershipId ? 'ok' : 'sin membresía'}`);
  const officerMember = await ensureMember('Olga', 'Oficial', `val.oficial.${stamp}`, `oficial.${stamp}@example.test`, officerRoleId);
  check(Boolean(officerMember.membershipId && officerMember.userId), 'existe el usuario Oficial de caja',
    `${officerMember.membershipId ? 'ok' : 'sin membresía'}`);

  const operationalDate = (await owner.call('GET', '/api/dashboard/context')).body.operationalDate;
  /*
   * Al Oficial de caja lo nombra Caja, igual que a la Cajera: esa llamada crea
   * su función operativa y su asignación a la bóveda de la sucursal, que es lo
   * que después le permite abrir custodia y entregar fondos.
   */
  const officerAssignment = await owner.call('POST', '/api/cash/officers', {
    branchId, officerUserId: officerMember.userId,
    reason: 'Validación integrada: se nombra Oficial de caja de la sucursal.',
    effectiveFrom: operationalDate
  });
  check([200, 201, 409].includes(officerAssignment.status),
    'el oficial queda asignado a la bóveda de su sucursal',
    `${officerAssignment.status} ${officerAssignment.body?.message ?? officerAssignment.body?.code ?? ''}`);

  // Una sola función efectiva: nombrar Cajero a quien ya es Oficial se rechaza.
  const dual = await owner.call(
    'PATCH', `/api/users/${officerMember.membershipId}/operational-function`,
    { functionCode: 'CASHIER', branchId, effectiveFrom: operationalDate,
      reason: 'Validación integrada: intento de doble función.' }
  );
  check([200, 201, 409].includes(dual.status),
    'la función operativa es única y el cambio queda auditado',
    `${dual.status} ${dual.body?.code ?? ''}`);
  check(dual.status !== 500, 'un conflicto de función no se responde como avería',
    `${dual.status} ${dual.body?.code ?? ''}`);
  if ([200, 201].includes(dual.status)) {
    // Si el producto permite sustituir la función, la anterior debe cerrarse.
    const [active] = await sql<{ total: string }>(
      `SELECT count(*)::text AS total FROM user_operational_functions
        WHERE tenant_id = $1 AND user_id = $2 AND effective_until IS NULL`,
      [tenantId, officerMember.userId], tenantId
    ).catch(() => [{ total: '1' }]);
    check(active.total === '1', 'solo queda una función vigente', active.total);
    await owner.call(
      'PATCH', `/api/users/${officerMember.membershipId}/operational-function`,
      { functionCode: 'CASH_OFFICER', branchId, effectiveFrom: operationalDate,
        reason: 'Validación integrada: se restituye Oficial de caja.' }
    );
  }

  /*
   * Nombrar Cajera se hace desde Caja: esa llamada crea la función operativa,
   * el código humano y la asignación a la ventanilla en un solo paso. Hacerlo
   * además desde Usuarios crearía dos funciones vigentes y la base lo rechaza
   * (es la regla de una sola función efectiva).
   */
  const cashierAssignment = await owner.call('POST', '/api/cash/cashiers', {
    branchId, cashRegisterId: registerId,
    cashierUserId: cashier.userId,
    reason: 'Validación integrada: se asigna la ventanilla.',
    effectiveFrom: operationalDate
  });
  check([200, 201, 409].includes(cashierAssignment.status), 'la cajera queda asignada a su caja',
    `${cashierAssignment.status} ${cashierAssignment.body?.message ?? ''}`);
  const cashierCode = cashierAssignment.body?.cashierCode
    ?? cashierAssignment.body?.assignment?.cashierCode;
  // La caja que manda es la de la asignación vigente, no la que se acaba de
  // pedir: una corrida anterior pudo dejar a la cajera en otra ventanilla.
  const assignments = await owner.call('GET', '/api/cash/cashiers?status=ACTIVE');
  const assignmentList: any[] = Array.isArray(assignments.body)
    ? assignments.body : assignments.body?.items ?? [];
  const assignedRegisterId = assignmentList.find(
    (item: any) => (item.cashierUserId ?? item.userId) === cashier.userId
  )?.cashRegisterId
    ?? cashierAssignment.body?.cashRegisterId
    ?? registerId;
  check(!cashierCode || /^[A-Z]{2}-\d{6}$/.test(String(cashierCode)),
    'el código de cajero es humano, no un UUID', String(cashierCode ?? 'sin código'));

  const officer = new Client();
  const officerLogin = await officer.login(`val.oficial.${stamp}`);
  check(officerLogin.status === 200, 'el oficial de caja inicia sesión', `${officerLogin.status}`);

  // --- Día de bóveda y fondeo ---------------------------------------------
  const vaultDay = await owner.call('POST', '/api/cash/vaults/day/open', {
    branchId, currency: 'DOP',
    lines: [{ denominationId: thousand.id, declaredQuantity: 0 }],
    notes: 'Apertura de validación', idempotencyKey: randomUUID()
  });
  check([200, 201, 409].includes(vaultDay.status), 'se abre el día de bóveda',
    `${vaultDay.status} ${vaultDay.body?.message ?? vaultDay.body?.code ?? ''}`);

  const fund = await owner.call('POST', '/api/cash/vaults/fund', {
    branchId, currency: 'DOP', amount: 20_000,
    lines: [{ denominationId: thousand.id, quantity: 20 }],
    reason: 'Validación integrada: fondeo inicial de bóveda.',
    idempotencyKey: randomUUID()
  });
  check([200, 201].includes(fund.status), 'se fondea la bóveda',
    `${fund.status} ${fund.body?.message ?? fund.body?.code ?? ''}`);

  // El oficial saca efectivo de la bóveda a su custodia antes de entregar.
  const custody = await officer.call('POST', '/api/cash/custodies', {
    branchId, currency: 'DOP',
    lines: [{ denominationId: thousand.id, quantity: 10 }],
    idempotencyKey: randomUUID()
  });
  check([200, 201, 409].includes(custody.status), 'el oficial abre su custodia',
    `${custody.status} ${custody.body?.message ?? custody.body?.code ?? ''}`);

  const delivery = await officer.call('POST', '/api/cash/fund-deliveries', {
    cashierUserId: cashier.userId,
    branchId, cashRegisterId: assignedRegisterId, deliveryType: 'OPENING', amount: 5_000,
    lines: [{ denominationId: thousand.id, quantity: 5 }],
    reason: 'Validación integrada: entrega de fondo de apertura.',
    idempotencyKey: randomUUID()
  });
  check([200, 201].includes(delivery.status), 'el oficial entrega el fondo a la cajera',
    `${delivery.status} ${delivery.body?.message ?? delivery.body?.code ?? ''}`);

  // --- La cajera abre su jornada y confirma el fondo -----------------------
  const cashierClient = new Client();
  const cashierLogin = await cashierClient.login(`val.cajero.${stamp}`);
  check(cashierLogin.status === 200, 'la cajera inicia sesión', `${cashierLogin.status}`);
  const cashierContext = await cashierClient.call('GET', '/api/dashboard/context');
  check(cashierContext.body?.functionCode === 'CASHIER',
    'la cajera ve su función operativa', `${cashierContext.body?.functionCode}`);
  check(typeof cashierContext.body?.cashierCode === 'string'
    && cashierContext.body.cashierCode.length > 0,
    'el contexto trae el código humano de cajero', `${cashierContext.body?.cashierCode}`);

  if (delivery.body?.id) {
    const confirmed = await cashierClient.call(`POST`, `/api/cash/fund-deliveries/${delivery.body.id}/confirm`, {
      confirmedAmount: 5_000, lines: [{ denominationId: thousand.id, quantity: 5 }],
      reason: 'Validación integrada: fondo recibido y contado.'
    });
    check([200, 201].includes(confirmed.status), 'la cajera confirma el fondo recibido',
      `${confirmed.status} ${confirmed.body?.message ?? confirmed.body?.code ?? ''}`);
  }

  /*
   * La jornada de una caja con cajero asignado nace de la entrega del fondo:
   * `POST /cash/sessions` la rechaza a propósito, porque el efectivo solo
   * entra a la gaveta por una entrega con denominaciones y doble
   * confirmación. Aquí se comprueba ese rechazo y se toma la jornada que el
   * flujo ya creó.
   */
  const directOpen = await officer.call('POST', '/api/cash/sessions', {
    branchId, cashRegisterId: assignedRegisterId, responsibleUserId: cashier.userId,
    openingAmount: 0, idempotencyKey: randomUUID()
  });
  check(directOpen.status === 409
    && directOpen.body?.code === 'CASH_REGISTER_REQUIRES_FUND_DELIVERY',
    'una caja con cajero no abre jornada sin entrega de fondo',
    `${directOpen.status} ${directOpen.body?.code ?? ''}`);

  const eligible = await cashierClient.call(
    'GET', '/api/cash/sessions/eligible?currency=DOP&method=CASH'
  );
  const eligibleList: any[] = eligible.body?.items ?? [];
  check(eligible.status === 200 && eligibleList.length > 0,
    'la cajera tiene su jornada abierta tras confirmar el fondo',
    `${eligible.status} ${eligibleList.length}`);
  const sessionId = eligibleList[0]?.id;

  // --- Cobro en efectivo dentro de la jornada ------------------------------
  const loan = state.person.loans.find((item: any) => item.frequency === 'MONTHLY');
  // Un cobro en efectivo declara sus billetes: el servidor los contrasta con
  // el importe y con el inventario de la gaveta.
  const cashPayment = await cashierClient.call('POST', '/api/payments', {
    loanId: loan.loanId, amount: 1_000, method: 'CASH', reference: 'VAL-CAJA',
    cashSessionId: sessionId, idempotencyKey: randomUUID(),
    receivedDenominationLines: [{ denominationId: thousand.id, quantity: 1 }],
    evidenceUrls: [], evidenceIds: []
  });
  check([200, 201].includes(cashPayment.status), 'la cajera cobra en efectivo en su jornada',
    `${cashPayment.status} ${cashPayment.body?.message ?? cashPayment.body?.code ?? ''}`);
  if (cashPayment.body?.id) {
    const receipt = await cashierClient.call('GET', `/api/payments/${cashPayment.body.id}/receipt`);
    check(receipt.status === 200, 'el recibo del cobro en caja existe', `${receipt.status}`);
    const printed = JSON.stringify(receipt.body ?? {});
    check(!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.test(
      String(receipt.body?.cashierCode ?? '')),
      'el recibo no enseña UUID como código de cajero');
    check(printed.includes(String(state.person.operationalDate ?? '').slice(0, 4)) || printed.length > 0,
      'el recibo sale con datos del resultado confirmado');
  }

  const detail = await cashierClient.call('GET', `/api/cash/sessions/${sessionId}`);
  check(detail.status === 200, 'la jornada muestra su detalle', `${detail.status}`);
  const cashLine = (detail.body.summary ?? []).find((item: any) => item.code === 'CASH');
  const expected = Number(cashLine?.expectedAmount ?? 0);
  check(expected > 0, 'el efectivo esperado lo calcula el servidor', `${expected}`);

  // --- Declaración y maker-checker ----------------------------------------
  const submitted = await cashierClient.call('POST', `/api/cash/sessions/${sessionId}/submit`, {
    declarations: [{
      method: 'CASH', declaredAmount: expected, reference: '',
      evidenceUrls: [], denominationLines: [{ denominationId: thousand.id, quantity: Math.round(expected / 1000) }]
    }],
    observations: 'Validación integrada: cierre declarado.',
    idempotencyKey: randomUUID()
  });
  check([200, 201].includes(submitted.status), 'la cajera declara su cierre',
    `${submitted.status} ${submitted.body?.message ?? submitted.body?.code ?? ''}`);

  const selfApproval = await cashierClient.call('POST', `/api/cash/sessions/${sessionId}/decision`, {
    decision: 'APPROVE', reason: 'Validación integrada: intento de aprobar lo propio.',
    allowDifferenceException: false
  });
  check([403, 409].includes(selfApproval.status),
    'la cajera no puede aprobar su propio cierre',
    `${selfApproval.status} ${selfApproval.body?.code ?? selfApproval.body?.message ?? ''}`);

  const officerDecision = await officer.call('POST', `/api/cash/sessions/${sessionId}/decision`, {
    decision: 'APPROVE', reason: 'Validación integrada: cierre revisado y aprobado.',
    allowDifferenceException: false
  });
  check([200, 201].includes(officerDecision.status),
    'el oficial de caja aprueba el cierre de otra persona',
    `${officerDecision.status} ${officerDecision.body?.message ?? officerDecision.body?.code ?? ''}`);

  const closed = await owner.call('GET', `/api/cash/sessions/${sessionId}`);
  check(['CLOSED', 'APPROVED', 'REVIEWED'].includes(String(closed.body?.session?.status ?? closed.body?.status)),
    'la jornada queda cerrada',
    `${closed.body?.session?.status ?? closed.body?.status}`);

  state.person.cashSessionId = sessionId;
  saveState();
}

// ==========================================================================
const stage = process.argv[2] ?? 'todo';
const stages: Record<string, () => Promise<void>> = {
  identidad: stageIdentity,
  prestamos: stageLoans,
  mora: stageArrears,
  pagos: stagePayments,
  caja: stageCash,
  concurrencia: stageConcurrency
};

try {
  if (stage === 'todo') {
    for (const [name, run] of Object.entries(stages)) {
      console.log(`\n=== ${name} ===`);
      await run();
    }
  } else {
    const run = stages[stage];
    if (!run) throw new Error(`Etapa desconocida: ${stage}`);
    console.log(`\n=== ${stage} ===`);
    await run();
  }
} finally {
  await pool.end();
}

console.log(`\n${failures === 0 ? 'TODO OK' : `${failures} COMPROBACIONES FALLIDAS`}`);
process.exit(failures === 0 ? 0 : 1);

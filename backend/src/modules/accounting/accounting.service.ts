import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import {
  assertAuthorizedBranch,
  branchContextOf
} from '../branches/branch-access.service.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { runWithBranchContext } from '../../core/database/branch-request-context.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { audit } from '../../shared/utils.js';
import { csvReportCell } from '../exports/export-catalog.js';
import { retryAccountingEvent } from './accounting-ledger.service.js';
import * as repository from './accounting.repository.js';
import { closingEntryForScope, periodForScope } from './closing-privacy.js';
import * as legacyRepository from '../cash/cash-legacy.repository.js';
import {
  closePeriodSchema,
  createAccountSchema,
  createExportSchema,
  entryListSchema,
  reconciliationSchema,
  loanReconciliationSchema,
  reopenPeriodSchema,
  trialBalanceSchema,
  ledgerSchema,
  cashReconciliationSchema,
  reportSchema,
  saveAccountRoleSchema,
  saveMappingSchema,
  eventListSchema,
  unaccountedSchema,
  unmappedListSchema,
  updateAccountSchema,
  accountingProfiles,
  initializeSettingsSchema,
  updateSettingsSchema
} from './accounting.schemas.js';

function controlled(status: number, code: string, message: string, details?: Record<string, unknown>) {
  return { status, code, message, ...(details ? { details } : {}) };
}

// --- Catálogo de cuentas ------------------------------------------------

export async function listAccounts(req: Request) {
  const auth = authOf(req);
  return repository.accountingRepository.withTenant(
    auth.tenantId,
    (client) => repository.accounts(client, {
      tenantId: auth.tenantId, includeInactive: true
    })
  );
}

const NATURAL_SIDE: Record<string, 'DEBIT' | 'CREDIT'> = {
  ASSET: 'DEBIT', EXPENSE: 'DEBIT', LIABILITY: 'CREDIT', EQUITY: 'CREDIT', INCOME: 'CREDIT'
};

type AccountRow = {
  id: string;
  code: string;
  name: string;
  description: string | null;
  accountType: string;
  normalBalance: string;
  allowsPosting: boolean;
  isActive: boolean;
  isSystem: boolean;
  parentId: string | null;
  level: number;
  currencyRestriction: string | null;
  hasChildren?: boolean;
  hasMovements?: boolean;
  hasConfiguration?: boolean;
};

/** Un código de cuenta repetido llega como violación de su UNIQUE. */
function duplicatedCode(error: unknown): boolean {
  const pg = error as { code?: string; constraint?: string };
  return pg?.code === '23505' && /code/.test(pg.constraint ?? '');
}

function assertCodeUnderParent(code: string, parent: AccountRow) {
  if (!code.startsWith(parent.code) || code === parent.code) {
    throw controlled(
      422,
      'ACCOUNTING_ACCOUNT_CODE_PREFIX',
      `El código de una subcuenta empieza por el de su cuenta padre (${parent.code}) y es más largo.`
    );
  }
}

async function requireParent(client: PoolClient, tenantId: string, parentId: string) {
  const parent = await repository.accountById(client, tenantId, parentId) as AccountRow | undefined;
  if (!parent) {
    throw controlled(404, 'ACCOUNTING_ACCOUNT_PARENT_NOT_FOUND', 'La cuenta padre no existe.');
  }
  if (parent.allowsPosting) {
    throw controlled(
      409,
      'ACCOUNTING_ACCOUNT_PARENT_POSTABLE',
      `La cuenta ${parent.code} es posteable: no puede tener subcuentas.`
    );
  }
  return parent;
}

export async function createAccount(req: Request) {
  const auth = authOf(req);
  const data = createAccountSchema.parse(req.body);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const parent = await requireParent(client, auth.tenantId, data.parentId);
    if (!parent.isActive) {
      throw controlled(409, 'ACCOUNTING_ACCOUNT_PARENT_INACTIVE', `La cuenta padre ${parent.code} está inactiva.`);
    }
    assertCodeUnderParent(data.code, parent);
    if (data.currencyRestriction && !data.isPostable) {
      throw controlled(
        422,
        'ACCOUNTING_ACCOUNT_CURRENCY_CONFLICT',
        'Solo una cuenta posteable restringe su moneda.'
      );
    }
    if (await repository.accountByCode(client, auth.tenantId, data.code)) {
      throw controlled(409, 'ACCOUNTING_ACCOUNT_CODE_DUPLICATE', `Ya existe una cuenta con el código ${data.code}.`);
    }
    const normalBalance: string = data.normalSide ?? NATURAL_SIDE[parent.accountType] ?? 'DEBIT';
    let created;
    try {
      created = await repository.createAccount(client, {
        tenantId: auth.tenantId,
        parentId: parent.id,
        code: data.code,
        name: data.name,
        accountType: parent.accountType,
        normalBalance,
        allowsPosting: data.isPostable,
        currencyRestriction: data.currencyRestriction ?? null,
        description: data.description ?? null,
        actorId: auth.userId
      });
    } catch (error) {
      if (duplicatedCode(error)) {
        throw controlled(409, 'ACCOUNTING_ACCOUNT_CODE_DUPLICATE', `Ya existe una cuenta con el código ${data.code}.`);
      }
      throw error;
    }
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_ACCOUNT_CREATED',
      'accounting-account', created.id,
      {
        code: data.code, name: data.name, accountType: parent.accountType,
        normalBalance, parentCode: parent.code, isPostable: data.isPostable,
        currencyRestriction: data.currencyRestriction ?? null
      }
    );
    return created;
  });
}

export async function updateAccount(req: Request) {
  const auth = authOf(req);
  const accountId = uuid.parse(req.params.accountId);
  const data = updateAccountSchema.parse(req.body);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const existing = await repository.accountById(client, auth.tenantId, accountId) as AccountRow | undefined;
    if (!existing) {
      throw controlled(404, 'ACCOUNTING_ACCOUNT_NOT_FOUND', 'Cuenta contable no encontrada.');
    }
    const next = {
      parentId: data.parentId ?? existing.parentId,
      normalBalance: data.normalSide ?? existing.normalBalance,
      allowsPosting: data.isPostable ?? existing.allowsPosting,
      currencyRestriction: data.currencyRestriction === undefined
        ? existing.currencyRestriction
        : data.currencyRestriction
    };
    const structural = next.parentId !== existing.parentId
      || next.normalBalance !== existing.normalBalance
      || next.allowsPosting !== existing.allowsPosting
      || next.currencyRestriction !== existing.currencyRestriction;
    // Una cuenta del sistema (y toda raíz de clase) conserva su estructura:
    // solo su nombre, su descripción y su estado se editan. La base lo repite.
    if (structural && (existing.isSystem || existing.parentId === null)) {
      throw controlled(
        409,
        'ACCOUNTING_ACCOUNT_SYSTEM_LOCKED',
        `La cuenta ${existing.code} es del sistema: solo su nombre, su descripción y su estado se editan.`
      );
    }
    if (next.parentId && next.parentId !== existing.parentId) {
      const parent = await requireParent(client, auth.tenantId, next.parentId);
      assertCodeUnderParent(existing.code, parent);
    }
    if (next.normalBalance !== existing.normalBalance && existing.hasMovements) {
      throw controlled(
        409,
        'ACCOUNTING_ACCOUNT_HISTORY_LOCKED',
        `La cuenta ${existing.code} tiene asientos: su naturaleza ya no cambia.`
      );
    }
    // Una cuenta que sigue apuntada por un mapeo o un rol activo no se
    // desactiva: primero se reasigna. La base lo repite
    // (accounting_account_guard_120); aquí se responde con un código.
    if (existing.isActive && !data.isActive
        && await repository.accountInUse(client, auth.tenantId, accountId)) {
      throw controlled(
        409,
        'ACCOUNTING_ACCOUNT_IN_USE',
        'Esta cuenta la usa un mapeo o un rol activo. Reasígnalos antes de desactivarla.'
      );
    }
    if (existing.isActive && !data.isActive && existing.parentId === null) {
      throw controlled(409, 'ACCOUNTING_ACCOUNT_SYSTEM_LOCKED', 'La raíz de una clase no se desactiva.');
    }
    const updated = await repository.updateAccount(client, {
      tenantId: auth.tenantId,
      accountId,
      name: data.name,
      description: data.description ?? null,
      isActive: data.isActive,
      parentId: next.parentId as string,
      normalBalance: next.normalBalance,
      allowsPosting: next.allowsPosting,
      currencyRestriction: next.currencyRestriction
    });
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_ACCOUNT_UPDATED',
      'accounting-account', accountId,
      {
        code: existing.code,
        before: {
          name: existing.name, isActive: existing.isActive, parentId: existing.parentId,
          normalBalance: existing.normalBalance, allowsPosting: existing.allowsPosting,
          currencyRestriction: existing.currencyRestriction
        },
        after: { name: data.name, isActive: data.isActive, ...next }
      }
    );
    return updated;
  });
}

export async function deleteAccount(req: Request) {
  const auth = authOf(req);
  const accountId = uuid.parse(req.params.accountId);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const existing = await repository.accountById(client, auth.tenantId, accountId) as AccountRow | undefined;
    if (!existing) {
      throw controlled(404, 'ACCOUNTING_ACCOUNT_NOT_FOUND', 'Cuenta contable no encontrada.');
    }
    if (existing.isSystem) {
      throw controlled(409, 'ACCOUNTING_ACCOUNT_SYSTEM_LOCKED', `La cuenta ${existing.code} es del sistema: no se borra.`);
    }
    if (existing.hasChildren) {
      throw controlled(409, 'ACCOUNTING_ACCOUNT_HAS_CHILDREN', `La cuenta ${existing.code} tiene subcuentas.`);
    }
    if (existing.hasMovements) {
      throw controlled(
        409,
        'ACCOUNTING_ACCOUNT_CANNOT_BE_DELETED',
        `La cuenta ${existing.code} tiene asientos: se desactiva, no se borra.`
      );
    }
    if (existing.hasConfiguration) {
      throw controlled(
        409,
        'ACCOUNTING_ACCOUNT_IN_USE',
        `La cuenta ${existing.code} figura en mapeos o roles: se desactiva, no se borra.`
      );
    }
    await repository.deleteAccount(client, auth.tenantId, accountId);
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_ACCOUNT_DELETED',
      'accounting-account', accountId,
      { code: existing.code, name: existing.name }
    );
    return { deleted: true, id: accountId };
  });
}

// --- Configuración contable (138) --------------------------------------------

/* Perfiles del modelo; solo el que tiene plantilla publicada se puede elegir. */
const PROFILE_LABELS: Record<string, string> = {
  RD_LENDING_SME: 'Prestamistas y financieras (PYME) — República Dominicana',
  RD_SB_SUPERVISED: 'Entidades supervisadas por la Superintendencia de Bancos',
  CUSTOM: 'Catálogo propio'
};

export async function getSettings(req: Request) {
  const auth = authOf(req);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const [current, templates] = await Promise.all([
      repository.settings(client, auth.tenantId),
      repository.chartTemplates(client)
    ]);
    const available = new Set(
      (templates as Array<{ profile: string; status: string }>)
        .filter((template) => template.status === 'ACTIVE')
        .map((template) => template.profile)
    );
    return {
      initialized: Boolean(current?.initializedAt),
      settings: current ?? null,
      templates,
      profiles: accountingProfiles.map((profile) => ({
        profile,
        label: PROFILE_LABELS[profile],
        available: available.has(profile)
      }))
    };
  });
}

export async function initializeSettings(req: Request) {
  const auth = authOf(req);
  const data = initializeSettingsSchema.parse(req.body ?? {});
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const current = await repository.settings(client, auth.tenantId);
    if (current?.initializedAt) {
      throw controlled(409, 'ACCOUNTING_ALREADY_INITIALIZED', 'La contabilidad de la empresa ya está inicializada.');
    }
    if (data.accountingProfile !== 'RD_LENDING_SME') {
      throw controlled(
        409,
        'ACCOUNTING_PROFILE_NOT_AVAILABLE',
        'Ese perfil contable todavía no tiene catálogo disponible.'
      );
    }
    const organization = await client.query<{ timezone: string }>(
      `SELECT timezone FROM organizations WHERE id = $1`,
      [auth.tenantId]
    );
    const created = await repository.initializeAccounting(client, {
      tenantId: auth.tenantId,
      actorId: auth.userId,
      profile: data.accountingProfile,
      baseCurrency: data.baseCurrency ?? null,
      timezone: data.timezone ?? organization.rows[0]?.timezone ?? 'America/Santo_Domingo',
      fiscalYearStartMonth: data.fiscalYearStartMonth ?? null,
      framework: data.accountingFramework ?? null,
      frameworkEdition: data.accountingFrameworkEdition ?? null
    });
    // Mapeos, roles y período por defecto sobre el catálogo recién creado.
    await repository.seedDefaultAccounting(client, auth.tenantId, auth.userId);
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_INITIALIZED',
      'accounting-settings', auth.tenantId,
      { accountingProfile: data.accountingProfile, accountsCreated: created }
    );
    return repository.settings(client, auth.tenantId);
  });
}

export async function updateSettings(req: Request) {
  const auth = authOf(req);
  const data = updateSettingsSchema.parse(req.body);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const current = await repository.settings(client, auth.tenantId);
    if (!current?.initializedAt) {
      throw controlled(404, 'ACCOUNTING_SETTINGS_NOT_FOUND', 'La contabilidad de la empresa no está inicializada.');
    }
    if (current.hasEntries
        && (data.baseCurrency !== current.baseCurrency || data.timezone !== current.timezone)) {
      throw controlled(
        409,
        'ACCOUNTING_SETTINGS_LOCKED',
        'La moneda base y la zona horaria no cambian cuando ya hay asientos.'
      );
    }
    const updated = await repository.updateSettings(client, {
      tenantId: auth.tenantId,
      actorId: auth.userId,
      ...data
    });
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_SETTINGS_UPDATED',
      'accounting-settings', auth.tenantId,
      {
        before: {
          baseCurrency: current.baseCurrency, fiscalYearStartMonth: current.fiscalYearStartMonth,
          accountingFramework: current.accountingFramework,
          accountingFrameworkEdition: current.accountingFrameworkEdition, timezone: current.timezone
        },
        after: data
      }
    );
    return updated;
  });
}

export async function listChartTemplates(req: Request) {
  const auth = authOf(req);
  return repository.accountingRepository.withTenant(
    auth.tenantId,
    (client) => repository.chartTemplates(client)
  );
}

// --- Períodos -------------------------------------------------------------

export async function listPeriods(req: Request) {
  const auth = authOf(req);
  const { canViewAll } = branchContextOf(req);
  const rows = await repository.accountingRepository.withTenant(
    auth.tenantId,
    (client) => repository.periods(client, auth.tenantId)
  );
  return rows.map((row) => periodForScope(row, canViewAll));
}

type Blocker = { code: string; count: number; sample: string[]; message: string };

const BLOCKER_MESSAGES: Record<string, string> = {
  UNMAPPED_EVENTS: 'Hay hechos contables sin cuenta asignada en el período. Resuélvelos desde Pendientes.',
  UNRESOLVED_EVENTS: 'Hay hechos contables que no terminaron de asentarse.',
  ORPHAN_ACCOUNTING_EVENTS: 'Hay hechos contables cuyo hecho de negocio no existe.',
  MISSING_ACCOUNTING_EVENTS: 'Hay hechos de negocio del período sin hecho contable o con un estado que no corresponde.',
  INCONSISTENT_REVERSALS: 'Hay asientos reversados sin su reverso enlazado, o reversos sin original.',
  INVALID_JOURNALS: 'Hay asientos sin líneas suficientes, desbalanceados, sin hecho contable o con fecha fuera de su período.',
  PENDING_PAYROLL_ACCOUNTING: 'Hay nóminas aprobadas del período cuyo devengo no está asentado.',
  LOAN_RECONCILIATION_MISMATCH: 'La cartera del subledger de préstamos no cuadra con la cuenta de cartera del mayor.',
  CASH_RECONCILIATION_MISMATCH: 'La caja física (bóveda, gavetas, oficiales) no cuadra con sus cuentas del mayor.',
  OPEN_VAULT_DAYS: 'Hay días de bóveda del período sin cerrar.',
  PENDING_LEGACY_CASH: 'Hay efectivo de cobros anteriores al módulo de Caja sin reconocer. Regularízalo desde Caja → Efectivo histórico.',
  CASH_IN_TRANSIT_MISMATCH: 'El efectivo en tránsito del mayor no coincide con los traspasos despachados y todavía no recibidos.'
};

/**
 * Contexto de control contable de toda la empresa (124, H1).
 *
 * El período pertenece a la empresa entera: su preflight y su cierre no
 * pueden depender de la sucursal seleccionada en pantalla ni de
 * `X-Branch-Id`. Un usuario limitado a una sucursal cerraba el período sin
 * ver los bloqueadores de las demás. Aquí el alcance de lectura es toda la
 * empresa; el permiso para cerrar sigue siendo el de RBAC de la ruta.
 */
function withAccountingControl<T>(tenantId: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
  return runWithBranchContext(
    { mode: 'ALL', branchId: null, canViewAll: true, allowedBranchIds: [], branches: [] },
    () => repository.accountingRepository.withTenant(tenantId, work)
  );
}

/**
 * El preflight y las transiciones hablan de todas las sucursales: identificadores,
 * saldos, motivos. No admiten un resultado parcial, que parecería una validación
 * global, así que exigen el alcance de toda la empresa además del permiso (C-11).
 */
function requireCompanyView(req: Request): void {
  if (!branchContextOf(req).canViewAll) {
    throw controlled(403, 'ACCOUNTING_COMPANY_SCOPE_REQUIRED', 'Esta consulta contable es de toda la empresa: requiere acceso a todas las sucursales.');
  }
}

/**
 * Preflight del cierre (122/124): lo que impide cerrar, calculado por la
 * base para toda la empresa. Cada bloqueador trae cuántos casos hay y una
 * muestra de ids. La pantalla solo lo muestra; el cierre lo vuelve a
 * calcular dentro de su propia función.
 */
export async function periodPreflight(req: Request) {
  requireCompanyView(req);
  const auth = authOf(req);
  const periodId = uuid.parse(req.params.periodId);
  return withAccountingControl(auth.tenantId, async (client) => {
    const period = await repository.periodById(client, auth.tenantId, periodId);
    if (!period) {
      throw controlled(404, 'ACCOUNTING_PERIOD_NOT_FOUND', 'Período contable no encontrado.');
    }
    const blockers = await repository.periodBlockers(client, { tenantId: auth.tenantId, periodId });
    return describePreflight(client, auth.tenantId, period, blockers);
  });
}

function describeBlockers(blockers: Array<{ code: string; count: number; sample: string[] }>): Blocker[] {
  return blockers.map((blocker) => ({
    code: blocker.code, count: blocker.count, sample: blocker.sample ?? [],
    message: BLOCKER_MESSAGES[blocker.code] ?? 'La contabilidad encontró un impedimento para cerrar.'
  }));
}

async function describePreflight(
  client: PoolClient,
  tenantId: string,
  period: { id: string; periodStart: string; periodEnd: string; status: string },
  rawBlockers: Array<{ code: string; count: number; sample: string[] }>
) {
  const blockers = describeBlockers(rawBlockers);
  const warnings: Blocker[] = [];
  const loans = await repository.loanReconciliation(client, { tenantId, currency: null, branchId: null });
  const branchLoanMismatches = loans
    .filter((row) => row.accountId !== null && moneyToMinor(row.subledgerBalance) !== moneyToMinor(row.ledgerBalance))
    .map((row) => `${row.branchName} ${row.currency}: ${row.subledgerBalance} / ${row.ledgerBalance}`);
  if (branchLoanMismatches.length && !blockers.some((blocker) => blocker.code === 'LOAN_RECONCILIATION_MISMATCH')) {
    warnings.push({
      code: 'LOAN_RECONCILIATION_BRANCH_MISMATCH', count: branchLoanMismatches.length, sample: branchLoanMismatches,
      message: 'La cartera cuadra en total pero no por sucursal.'
    });
  }
  const settings = await client.query(
    'SELECT cash_module_enabled AS "cashModuleEnabled" FROM organizations WHERE id = $1', [tenantId]
  );
  if (!settings.rows[0]?.cashModuleEnabled) {
    warnings.push({ code: 'CASH_MODULE_DISABLED', count: 1, sample: [], message: 'El módulo de Caja está apagado: no hay libro físico que conciliar.' });
  }
  const bankPending = await client.query(
    `SELECT count(*)::int AS pending
       FROM accounting_journal_lines line
       JOIN accounting_journal_entries entry ON entry.tenant_id=line.tenant_id AND entry.id=line.entry_id
       JOIN accounting_bank_accounts bank ON bank.tenant_id=line.tenant_id AND bank.gl_account_id=line.account_id
       LEFT JOIN accounting_bank_reconciliation_lines matched
         ON matched.tenant_id=line.tenant_id AND matched.journal_line_id=line.id
      WHERE line.tenant_id=$1 AND entry.operational_date BETWEEN $2::date AND $3::date
        AND entry.entry_kind='POSTING' AND matched.id IS NULL`,
    [tenantId,period.periodStart,period.periodEnd]
  );
  if (bankPending.rows[0]?.pending > 0) warnings.push({
    code:'BANK_RECONCILIATION_PENDING',count:bankPending.rows[0].pending,sample:[],
    message:'Hay movimientos bancarios del período sin referencia conciliada.'
  });
  return {
    periodId: period.id,
    periodStart: period.periodStart,
    periodEnd: period.periodEnd,
    status: period.status,
    canClose: blockers.length === 0 && ['OPEN', 'REOPENED', 'SOFT_CLOSED'].includes(period.status),
    blockers,
    warnings,
    checkedAt: new Date().toISOString()
  };
}

/**
 * Cierre formal (124): la función de la base bloquea el período, calcula los
 * bloqueadores para toda la empresa y solo sin ellos pasa por CLOSING a
 * CLOSED con su rastro. Con bloqueadores no cambia nada, el intento se
 * audita aparte y la respuesta lleva el preflight. No se cierra por un clic
 * ni con un preflight enviado por el cliente.
 */
export async function closePeriod(req: Request) {
  if (!branchContextOf(req).canViewAll) {
    throw controlled(403, 'ACCOUNTING_COMPANY_SCOPE_REQUIRED', 'Cerrar un período afecta a toda la empresa: requiere acceso a todas las sucursales.');
  }
  const auth = authOf(req);
  const periodId = uuid.parse(req.params.periodId);
  const data = closePeriodSchema.parse(req.body);
  let blocked: Awaited<ReturnType<typeof describePreflight>> | null = null;
  const result = await withAccountingControl(auth.tenantId, async (client) => {
    const period = await repository.periodById(client, auth.tenantId, periodId);
    if (!period) {
      throw controlled(404, 'ACCOUNTING_PERIOD_NOT_FOUND', 'Período contable no encontrado.');
    }
    if (period.status === 'CLOSED') {
      throw controlled(409, 'ACCOUNTING_PERIOD_ALREADY_CLOSED', 'Este período ya está cerrado.');
    }
    if (period.status === 'CLOSING') {
      throw controlled(409, 'ACCOUNTING_PERIOD_CLOSING', 'Este período está en proceso de cierre.');
    }
    /*
     * La auditoría se escribe ANTES de tomar la fila del período. Su
     * inserción toma un cerrojo de clave sobre el usuario (clave foránea);
     * un cobro en curso del mismo usuario tiene esa fila bloqueada y espera
     * a su vez la fila del período: auditar después del cierre producía un
     * interbloqueo. Con bloqueadores la transacción entera se deshace y esta
     * auditoría desaparece con ella; el intento bloqueado se audita aparte.
     */
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_PERIOD_CLOSED',
      'accounting-period', periodId, { reason: data.reason }
    );
    const outcome = await repository.closePeriodInDatabase(client, {
      tenantId: auth.tenantId, periodId, actorId: auth.userId, reason: data.reason
    });
    const preflight = await describePreflight(client, auth.tenantId, { ...period, status: outcome.status }, outcome.blockers);
    if (!outcome.closed) {
      blocked = preflight;
      throw new Error('ACCOUNTING_PERIOD_CLOSE_BLOCKED');
    }
    return { id: periodId, status: outcome.status, preflight };
  }).catch(async (error: unknown) => {
    if (blocked && error instanceof Error && error.message === 'ACCOUNTING_PERIOD_CLOSE_BLOCKED') {
      await withAccountingControl(auth.tenantId, (client) => audit(
        client, auth.tenantId, auth.userId, 'ACCOUNTING_PERIOD_CLOSE_BLOCKED',
        'accounting-period', periodId, { reason: data.reason, blockers: blocked!.blockers }
      ));
      throw controlled(
        409, 'ACCOUNTING_PERIOD_CLOSE_BLOCKED',
        'El período no puede cerrarse: hay pendientes que resolver primero.',
        { preflight: blocked }
      );
    }
    throw error;
  });
  return result;
}

export async function reopenPeriod(req: Request) {
  if (!branchContextOf(req).canViewAll) {
    throw controlled(403, 'ACCOUNTING_COMPANY_SCOPE_REQUIRED', 'Reabrir un período afecta a toda la empresa: requiere acceso a todas las sucursales.');
  }
  const auth = authOf(req);
  const periodId = uuid.parse(req.params.periodId);
  const data = reopenPeriodSchema.parse(req.body ?? {});
  return withAccountingControl(auth.tenantId, async (client) => {
    const period = await repository.periodById(client, auth.tenantId, periodId);
    if (!period) {
      throw controlled(404, 'ACCOUNTING_PERIOD_NOT_FOUND', 'Período contable no encontrado.');
    }
    if (period.status !== 'CLOSED') {
      throw controlled(409, 'ACCOUNTING_PERIOD_NOT_CLOSED', 'Este período no está cerrado.');
    }
    // Auditoría antes del cerrojo del período (mismo orden de cerrojos que
    // el cierre; ver closePeriod).
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_PERIOD_REOPENED',
      'accounting-period', periodId, { reason: data.reason }
    );
    const reopened = await repository.reopenPeriodInDatabase(client, {
      tenantId: auth.tenantId, periodId, actorId: auth.userId, reason: data.reason
    });
    return { id: periodId, status: reopened.status };
  });
}

export async function periodTransitions(req: Request) {
  requireCompanyView(req);
  const auth = authOf(req);
  const periodId = uuid.parse(req.params.periodId);
  return withAccountingControl(
    auth.tenantId,
    (client) => repository.periodTransitions(client, auth.tenantId, periodId)
  );
}

// --- Mapeo de operaciones ---------------------------------------------------

export async function listMappings(req: Request) {
  const auth = authOf(req);
  return repository.accountingRepository.withTenant(
    auth.tenantId,
    (client) => repository.mappings(client, auth.tenantId)
  );
}

export async function saveMapping(req: Request) {
  const auth = authOf(req);
  const data = saveMappingSchema.parse(req.body);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const debitAccount = await repository.accountById(
      client, auth.tenantId, data.debitAccountId
    );
    const creditAccount = await repository.accountById(
      client, auth.tenantId, data.creditAccountId
    );
    if (!debitAccount || !creditAccount) {
      throw controlled(422, 'ACCOUNTING_ACCOUNT_INVALID', 'Una de las cuentas no existe en esta empresa.');
    }
    assertPostable(debitAccount);
    assertPostable(creditAccount);
    const saved = await repository.saveMapping(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId ?? null,
      operationType: data.operationType,
      currency: data.currency,
      debitAccountId: data.debitAccountId,
      creditAccountId: data.creditAccountId,
      changeReason: data.changeReason,
      actorId: auth.userId
    });
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_MAPPING_SAVED',
      'accounting-mapping', saved.id,
      {
        branchId: data.branchId ?? null,
        operationType: data.operationType,
        currency: data.currency,
        reason: data.changeReason
      }
    );
    return saved;
  });
}

/** Un mapeo o un rol solo apunta a cuentas activas y posteables. */
function assertPostable(account: { code: string; isActive: boolean; allowsPosting: boolean }) {
  if (!account.isActive) {
    throw controlled(
      422, 'ACCOUNTING_ACCOUNT_INACTIVE',
      `La cuenta ${account.code} está inactiva: actívala o elige otra.`
    );
  }
  if (!account.allowsPosting) {
    throw controlled(
      422, 'ACCOUNTING_ACCOUNT_NOT_POSTABLE',
      `La cuenta ${account.code} no admite asientos.`
    );
  }
}

// --- Roles de cuenta ----------------------------------------------------------

export async function listAccountRoles(req: Request) {
  const auth = authOf(req);
  return repository.accountingRepository.withTenant(
    auth.tenantId,
    (client) => repository.accountRoles(client, auth.tenantId)
  );
}

export async function saveAccountRole(req: Request) {
  const auth = authOf(req);
  const blockedReason = repository.ACCOUNTING_BLOCKED_ROLES[String((req.body as { roleCode?: string })?.roleCode)];
  if (blockedReason) {
    throw controlled(422, 'ACCOUNTING_ROLE_BLOCKED', `Este rol no admite cuenta todavía. ${blockedReason}`);
  }
  const data = saveAccountRoleSchema.parse(req.body);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const account = await repository.accountById(client, auth.tenantId, data.accountId);
    if (!account) {
      throw controlled(422, 'ACCOUNTING_ACCOUNT_INVALID', 'La cuenta no existe en esta empresa.');
    }
    assertPostable(account);
    const saved = await repository.saveAccountRole(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId ?? null,
      role: data.roleCode,
      currency: data.currency,
      accountId: data.accountId,
      changeReason: data.changeReason,
      actorId: auth.userId
    });
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_ROLE_SAVED',
      'accounting-account-role', saved.id,
      {
        branchId: data.branchId ?? null,
        roleCode: data.roleCode,
        currency: data.currency,
        accountId: data.accountId,
        reason: data.changeReason
      }
    );
    return saved;
  });
}

// --- Hechos contables ---------------------------------------------------------

export async function listEvents(req: Request) {
  const auth = authOf(req);
  const data = eventListSchema.parse(req.query);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  const context = branchContextOf(req);
  const rows = await repository.accountingRepository.withTenant(
    auth.tenantId,
    (client) => repository.events(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId ?? context.branchId ?? null,
      status: data.status,
      sourceType: data.sourceType,
      from: data.from,
      to: data.to
    })
  );
  return rows.map((row) => closingEntryForScope(row, context.canViewAll));
}

// --- Asientos ---------------------------------------------------------------

export async function listEntries(req: Request) {
  const auth = authOf(req);
  const data = entryListSchema.parse(req.query);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  const context = branchContextOf(req);
  const rows = await repository.accountingRepository.withTenant(
    auth.tenantId,
    (client) => repository.entries(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId ?? context.branchId ?? null,
      operationType: data.operationType,
      status: data.status,
      sourceType: data.sourceType,
      from: data.from,
      to: data.to,
      entryType: data.entryType,
      sourceModule: data.sourceModule,
      sourceId: data.sourceId
    })
  );
  return rows.map((row) => closingEntryForScope(row, context.canViewAll));
}

export async function entryDetail(req: Request) {
  const auth = authOf(req);
  const entryId = uuid.parse(req.params.entryId);
  return repository.accountingRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const entry = await repository.entryDetail(client, auth.tenantId, entryId);
      if (!entry) {
        throw controlled(404, 'ACCOUNTING_ENTRY_NOT_FOUND', 'Asiento no encontrado.');
      }
      assertAuthorizedBranch(req, entry.branchId);
      // Un asiento es dato contable; el nombre del cliente, no: exige clients.view.
      const showClient = hasPermission(auth, 'clients.view');
      const lines = (await repository.lines(client, auth.tenantId, entryId))
        .map((line) => (showClient ? line : { ...line, clientName: null }));
      let debit = 0n;
      let credit = 0n;
      for (const line of lines) {
        debit += moneyToMinor(line.debit);
        credit += moneyToMinor(line.credit);
      }
      const related = async (id: string | null) => (id
        ? repository.entryDetail(client, auth.tenantId, id) as Promise<{ id: string; entryNumber: string } | undefined>
        : undefined);
      const [original, reversal] = await Promise.all([
        related(entry.reversalOfEntryId), related(entry.reversedByEntryId)
      ]);
      return {
        ...closingEntryForScope(entry, branchContextOf(req).canViewAll),
        lines,
        totalDebit: minorToMoneyText(debit),
        totalCredit: minorToMoneyText(credit),
        balanced: debit === credit && debit > 0n,
        // 140: el reparto del hecho (rol, lado y préstamo de cada componente).
        components: entry.eventId ? await repository.eventComponents(client, auth.tenantId, entry.eventId) : [],
        reversalOf: original ? { id: original.id, entryNumber: original.entryNumber } : null,
        reversedBy: reversal ? { id: reversal.id, entryNumber: reversal.entryNumber } : null
      };
    }
  );
}

// --- Operaciones sin cuenta configurada -------------------------------------

export async function listUnmapped(req: Request) {
  const auth = authOf(req);
  const data = unmappedListSchema.parse(req.query);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  const context = branchContextOf(req);
  return repository.accountingRepository.withTenant(
    auth.tenantId,
    (client) => repository.unmappedOperations(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId ?? context.branchId ?? null,
      status: data.status
    })
  );
}

/**
 * Reintenta contabilizar una operación que quedó sin cuenta configurada,
 * ahora que el mapeo existe. Nunca edita el asiento a mano: vuelve a pasar
 * por el mismo motor que usan Caja, Pagos y Préstamos.
 */
export async function resolveUnmapped(req: Request) {
  const auth = authOf(req);
  const unmappedId = uuid.parse(req.params.unmappedId);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const unmapped = await repository.unmappedById(client, auth.tenantId, unmappedId, true);
    if (!unmapped) {
      throw controlled(404, 'ACCOUNTING_UNMAPPED_NOT_FOUND', 'Operación sin cuenta no encontrada.');
    }
    assertAuthorizedBranch(req, unmapped.branch_id);
    if (unmapped.status !== 'PENDING') {
      throw controlled(409, 'ACCOUNTING_UNMAPPED_ALREADY_RESOLVED', 'Esta operación ya fue resuelta.');
    }
    const eventId = unmapped.event_id
      ?? (await repository.eventByKey(
        client, auth.tenantId,
        `${unmapped.operation_type}:${unmapped.source_type}:${unmapped.source_id}`
      ))?.id;
    if (!eventId) {
      throw controlled(409, 'ACCOUNTING_EVENT_NOT_FOUND', 'La operación no tiene un hecho contable asociado.');
    }
    const result = await retryAccountingEvent(client, {
      tenantId: auth.tenantId, eventId, actorId: auth.userId
    });
    if (!result.posted) {
      throw controlled(
        409,
        'ACCOUNTING_MAPPING_STILL_MISSING',
        'Todavía no hay una cuenta configurada para esta combinación de sucursal, tipo y moneda.'
      );
    }
    const resolved = await repository.resolveUnmapped(client, {
      tenantId: auth.tenantId,
      unmappedId,
      resolvedEntryId: result.entryId,
      actorId: auth.userId
    });
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_UNMAPPED_RESOLVED',
      'accounting-unmapped-operation', unmappedId,
      { entryId: result.entryId }
    );
    return resolved;
  });
}

// --- Reportes ---------------------------------------------------------------

export async function unaccountedOperations(req: Request) {
  const auth = authOf(req);
  const data = unaccountedSchema.parse(req.query);
  return repository.accountingRepository.withTenant(
    auth.tenantId,
    (client) => repository.unaccountedOperations(client, {
      tenantId: auth.tenantId, from: data.from, to: data.to
    })
  );
}

export async function reconciliation(req: Request) {
  const auth = authOf(req);
  const data = reconciliationSchema.parse(req.query);
  assertAuthorizedBranch(req, data.branchId);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const result = await repository.reconciliation(client, {
      tenantId: auth.tenantId, branchId: data.branchId, currency: data.currency
    });
    return {
      ...result,
      matches: result.vaultBalance === result.ledgerBalance
    };
  });
}

/**
 * Conciliación de cartera: subledger de préstamos contra la cuenta del rol
 * LOAN_PRINCIPAL_RECEIVABLE, por sucursal y moneda y en total por moneda.
 * Un descuadre se reporta como excepción; nunca se ajusta nada.
 */
export async function loanReconciliation(req: Request) {
  const auth = authOf(req);
  const data = loanReconciliationSchema.parse(req.query);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const rows = await repository.loanReconciliation(client, {
      tenantId: auth.tenantId, currency: data.currency ?? null, branchId: data.branchId ?? null
    });
    const branches = rows.map((row) => ({
      ...row,
      difference: minorToMoneyText(moneyToMinor(row.subledgerBalance) - moneyToMinor(row.ledgerBalance)),
      matches: row.accountId !== null && moneyToMinor(row.subledgerBalance) === moneyToMinor(row.ledgerBalance)
    }));
    const byCurrency = new Map<string, { subledger: bigint; ledger: bigint; pendingEvents: number; unresolvedRole: boolean }>();
    for (const row of rows) {
      const total = byCurrency.get(row.currency) ?? { subledger: 0n, ledger: 0n, pendingEvents: 0, unresolvedRole: false };
      total.subledger += moneyToMinor(row.subledgerBalance);
      total.ledger += moneyToMinor(row.ledgerBalance);
      total.pendingEvents += row.pendingEvents;
      total.unresolvedRole = total.unresolvedRole || row.accountId === null;
      byCurrency.set(row.currency, total);
    }
    const totals = [...byCurrency.entries()].map(([currency, total]) => ({
      currency,
      subledgerBalance: minorToMoneyText(total.subledger),
      ledgerBalance: minorToMoneyText(total.ledger),
      difference: minorToMoneyText(total.subledger - total.ledger),
      pendingEvents: total.pendingEvents,
      matches: !total.unresolvedRole && total.subledger === total.ledger
    }));
    return {
      branches,
      totals,
      exceptions: totals.filter((total) => !total.matches).map((total) => ({
        currency: total.currency,
        difference: total.difference,
        pendingEvents: total.pendingEvents,
        reason: byCurrency.get(total.currency)?.unresolvedRole
          ? 'ROLE_NOT_CONFIGURED'
          : total.pendingEvents > 0 ? 'PENDING_EVENTS' : 'MISMATCH'
      }))
    };
  });
}

/** Conciliación de caja física por sucursal y moneda, y total por moneda. */
export async function cashReconciliation(req: Request) {
  const auth = authOf(req);
  const data = cashReconciliationSchema.parse(req.query);
  // La consulta parte de la tabla de sucursales, que no filtra RLS: sin esto un
  // usuario limitado recibía el nombre e id de las demás (C-11).
  const context = branchContextOf(req);
  const branchId = data.branchId ?? (context.canViewAll ? null : context.branchId);
  if (data.branchId || !context.canViewAll) assertAuthorizedBranch(req, branchId ?? '');
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const rows = await repository.cashReconciliation(client, {
      tenantId: auth.tenantId, branchId, currency: data.currency ?? null
    });
    const settings = await client.query(
      'SELECT cash_module_enabled AS "cashModuleEnabled" FROM organizations WHERE id = $1', [auth.tenantId]
    );
    const legacy = await legacyRepository.legacyCashPending(client, {
      tenantId: auth.tenantId, branchId, currency: data.currency ?? null
    });
    // Los traspasos en curso se calculan para toda la empresa, sin desglose por sucursal.
    const transit = context.canViewAll ? await repository.cashInTransit(client, {
      tenantId: auth.tenantId, currency: data.currency ?? null
    }) : [];
    const custodies = rows.map((row) => ({
      ...row,
      difference: minorToMoneyText(moneyToMinor(row.subledgerBalance) - moneyToMinor(row.ledgerBalance)),
      status: row.accountId === null
        ? 'ROLE_NOT_CONFIGURED'
        : moneyToMinor(row.subledgerBalance) === moneyToMinor(row.ledgerBalance)
          ? 'OK' : row.pendingEvents > 0 ? 'PENDING_EVENTS' : 'MISMATCH'
    }));
    const byCurrency = new Map<string, { subledger: bigint; ledger: bigint; issues: number }>();
    for (const row of custodies) {
      const total = byCurrency.get(row.currency) ?? { subledger: 0n, ledger: 0n, issues: 0 };
      total.subledger += moneyToMinor(row.subledgerBalance);
      total.ledger += moneyToMinor(row.ledgerBalance);
      if (row.status !== 'OK') total.issues += 1;
      byCurrency.set(row.currency, total);
    }
    return {
      cashModuleEnabled: Boolean(settings.rows[0]?.cashModuleEnabled),
      custodies,
      totals: [...byCurrency.entries()].map(([currency, total]) => ({
        currency,
        subledgerBalance: minorToMoneyText(total.subledger),
        ledgerBalance: minorToMoneyText(total.ledger),
        difference: minorToMoneyText(total.subledger - total.ledger),
        matches: total.issues === 0 && total.subledger === total.ledger
      })),
      /*
       * 128 (M-legacy): el efectivo de los cobros anteriores al módulo de
       * Caja se informa aparte. Sin esto, un saldo que nunca pasó por una
       * caja se veía igual que un descuadre real y no había forma de
       * distinguirlos; ahora la pantalla puede decir cuánto de la diferencia
       * es histórico y cuánto hay que buscar.
       */
      legacyCash: legacy.filter((row) => moneyToMinor(row.pending) !== 0n),
      /*
       * 128 (M-transit): el dinero despachado y todavía no recibido. No es un
       * descuadre: está localizado, y su cuenta de tránsito tiene que decir
       * exactamente lo que dicen los traspasos en curso.
       */
      inTransit: transit,
      exceptions: custodies.filter((row) => row.status !== 'OK')
    };
  });
}

/** Balance de comprobación: Σ débitos = Σ créditos del rango, o excepción. */
export async function trialBalance(req: Request) {
  const auth = authOf(req);
  const data = trialBalanceSchema.parse(req.query);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const rows = await repository.trialBalance(client, {
      tenantId: auth.tenantId, branchId: data.branchId ?? null, currency: data.currency ?? null,
      from: data.from, to: data.to
    });
    const totals = new Map<string, { debits: bigint; credits: bigint; opening: bigint; closing: bigint }>();
    for (const row of rows) {
      const total = totals.get(row.currency) ?? { debits: 0n, credits: 0n, opening: 0n, closing: 0n };
      total.debits += moneyToMinor(row.periodDebits);
      total.credits += moneyToMinor(row.periodCredits);
      total.opening += moneyToMinor(row.openingBalance);
      total.closing += moneyToMinor(row.closingBalance);
      totals.set(row.currency, total);
    }
    const chart = await repository.accounts(client, { tenantId: auth.tenantId, includeInactive: true }) as Array<{
      id: string; code: string; name: string; accountType: string; normalBalance: string;
      parentId: string | null; level: number; allowsPosting: boolean;
    }>;
    return {
      from: data.from,
      to: data.to,
      accounts: rows.map((row) => ({ ...row, ...debitCreditColumns(row.closingBalance) })),
      hierarchy: trialBalanceHierarchy(chart, rows),
      totals: [...totals.entries()].map(([currency, total]) => ({
        currency,
        periodDebits: minorToMoneyText(total.debits),
        periodCredits: minorToMoneyText(total.credits),
        openingBalance: minorToMoneyText(total.opening),
        closingBalance: minorToMoneyText(total.closing),
        balanced: total.debits === total.credits && total.opening === 0n && total.closing === 0n,
        /*
         * Débitos − créditos del rango. En el total de la empresa es cero. Al
         * filtrar por sucursal es la posición entre sucursales: lo que esa
         * sucursal recibió o entregó a otras (traspasos de bóveda, cobros de
         * préstamos ajenos). No hay cuenta puente inventada: se muestra.
         */
        interbranchPosition: minorToMoneyText(total.debits - total.credits)
      }))
    };
  });
}

/** Un saldo deudor positivo va a la columna del debe; uno negativo, a la del haber. */
function debitCreditColumns(balance: string) {
  const minor = moneyToMinor(balance);
  return {
    closingDebit: minorToMoneyText(minor > 0n ? minor : 0n),
    closingCredit: minorToMoneyText(minor < 0n ? -minor : 0n)
  };
}

/**
 * Balance de comprobación jerárquico (139): cada cuenta del árbol con su
 * saldo y el de sus subcuentas acumulado hacia arriba, por moneda. Es una
 * suma derivada de las líneas asentadas, nunca un saldo guardado; solo las
 * hojas tienen movimientos propios. Permite bajar de un grupo a su cuenta, de
 * la cuenta a su mayor y del mayor al asiento.
 */
function trialBalanceHierarchy(
  chart: Array<{ id: string; code: string; name: string; accountType: string; normalBalance: string;
    parentId: string | null; level: number; allowsPosting: boolean }>,
  rows: Array<{ accountId: string; currency: string; openingBalance: string; periodDebits: string;
    periodCredits: string; closingBalance: string }>
) {
  const byId = new Map(chart.map((account) => [account.id, account]));
  type Sum = { opening: bigint; debits: bigint; credits: bigint; closing: bigint };
  const sums = new Map<string, Sum>();
  for (const row of rows) {
    let accountId: string | null = row.accountId;
    while (accountId) {
      const key = `${row.currency}:${accountId}`;
      const sum = sums.get(key) ?? { opening: 0n, debits: 0n, credits: 0n, closing: 0n };
      sum.opening += moneyToMinor(row.openingBalance);
      sum.debits += moneyToMinor(row.periodDebits);
      sum.credits += moneyToMinor(row.periodCredits);
      sum.closing += moneyToMinor(row.closingBalance);
      sums.set(key, sum);
      accountId = byId.get(accountId)?.parentId ?? null;
    }
  }
  return [...sums.entries()]
    .map(([key, sum]) => {
      const [currency, accountId] = key.split(':') as [string, string];
      const account = byId.get(accountId)!;
      return {
        accountId,
        accountCode: account.code,
        accountName: account.name,
        accountType: account.accountType,
        normalBalance: account.normalBalance,
        parentId: account.parentId,
        level: account.level,
        isGroup: !account.allowsPosting,
        currency,
        openingBalance: minorToMoneyText(sum.opening),
        periodDebits: minorToMoneyText(sum.debits),
        periodCredits: minorToMoneyText(sum.credits),
        closingBalance: minorToMoneyText(sum.closing),
        ...debitCreditColumns(minorToMoneyText(sum.closing))
      };
    })
    .sort((left, right) => left.currency.localeCompare(right.currency) || left.accountCode.localeCompare(right.accountCode));
}

/** Mayor por cuenta con saldo corrido y trazabilidad línea → asiento → hecho → origen. */
export async function generalLedger(req: Request) {
  const auth = authOf(req);
  const data = ledgerSchema.parse(req.query);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const account = await repository.accountById(client, auth.tenantId, data.accountId);
    if (!account) throw controlled(404, 'ACCOUNTING_ACCOUNT_NOT_FOUND', 'Cuenta contable no encontrada.');
    const settings = await repository.settings(client, auth.tenantId);
    const currency = data.currency ?? settings?.baseCurrency;
    if (!currency) throw controlled(409, 'ACCOUNTING_SETTINGS_NOT_FOUND', 'La contabilidad de la empresa no está inicializada.');
    const ledger = await repository.generalLedger(client, {
      tenantId: auth.tenantId, accountId: data.accountId, branchId: data.branchId ?? null,
      currency, from: data.from, to: data.to, limit: data.limit ?? 500
    });
    const { canViewAll } = branchContextOf(req);
    return { account, currency, ...ledger, lines: ledger.lines.map((line) => closingEntryForScope(line, canViewAll)) };
  });
}

export async function report(req: Request) {
  const auth = authOf(req);
  const data = reportSchema.parse(req.query);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  const context = branchContextOf(req);
  return repository.accountingRepository.withTenant(
    auth.tenantId,
    async (client) => ({
      from: data.from,
      to: data.to,
      groupBy: data.groupBy,
      rows: await repository.report(client, {
        tenantId: auth.tenantId,
        branchId: data.branchId ?? context.branchId ?? null,
        from: data.from,
        to: data.to,
        groupBy: data.groupBy
      })
    })
  );
}

// --- Exportación hacia sistemas contables externos --------------------------

export async function listExports(req: Request) {
  const auth = authOf(req);
  return repository.accountingRepository.withTenant(
    auth.tenantId,
    (client) => repository.exportBatches(client, auth.tenantId)
  );
}

export async function createExport(req: Request) {
  const auth = authOf(req);
  const data = createExportSchema.parse(req.body);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const batch = await repository.createExportBatch(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId ?? null,
      format: data.format,
      fromDate: data.from,
      toDate: data.to,
      currency: data.currency ?? null,
      requestedBy: auth.userId
    });
    if (!batch) {
      throw controlled(
        409,
        'ACCOUNTING_EXPORT_EMPTY',
        'No hay asientos pendientes de exportar en ese rango.'
      );
    }
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_EXPORT_CREATED',
      'accounting-export-batch', batch.id,
      { entryCount: batch.entryCount, from: data.from, to: data.to, format: data.format }
    );
    return batch;
  });
}

export async function downloadExport(req: Request) {
  const auth = authOf(req);
  const batchId = uuid.parse(req.params.batchId);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const rows = await repository.exportBatchEntries(client, auth.tenantId, batchId);
    if (!rows.length) {
      throw controlled(404, 'ACCOUNTING_EXPORT_NOT_FOUND', 'Lote de exportación no encontrado o vacío.');
    }
    for (const row of rows) assertAuthorizedBranch(req, row.branchId);
    const { canViewAll } = branchContextOf(req);
    const header = [
      'fecha_operativa', 'sucursal', 'tipo_operacion', 'origen', 'referencia_origen',
      'moneda', 'monto_asiento', 'descripcion', 'cuenta_codigo', 'cuenta_nombre',
      'direccion', 'monto_linea'
    ].join(',');
    const csvLines = rows.map((row) => closingEntryForScope(row, canViewAll)).map((row) => [
      row.operationalDate, row.branchName, row.operationType, row.sourceType,
      row.sourceId, row.currency, row.amount, row.description, row.accountCode,
      row.accountName, row.direction, row.lineAmount
      // Solo codificación de salida: descripción, sucursal y cuenta vienen de
      // datos y pasan por la neutralización canónica de fórmulas; importes,
      // fechas y códigos se escriben igual.
    ].map(csvReportCell).join(','));
    return { csv: [header, ...csvLines].join('\n') };
  });
}

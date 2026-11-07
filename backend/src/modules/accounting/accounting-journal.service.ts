import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { runWithBranchContext } from '../../core/database/branch-request-context.js';
import { assertAuthorizedBranch, branchContextOf } from '../branches/branch-access.service.js';
import { operationalDate } from '../cash/cash.repository.js';
import { reverseAccountingEvent } from './accounting-ledger.service.js';
import * as repository from './accounting.repository.js';
import * as journal from './accounting-journal.repository.js';
import { closingEntryForScope } from './closing-privacy.js';
import {
  cancelManualEntrySchema,
  createManualEntrySchema,
  journalBookSchema,
  manualEntryListSchema,
  reverseManualEntrySchema,
  softClosePeriodSchema,
  updateManualEntrySchema
} from './accounting.schemas.js';

/**
 * Diario general (139).
 *
 * Un asiento manual o de apertura es un documento: nace en borrador, lo
 * prepara una persona y lo asienta otra (maker-checker, también en la base).
 * Asentado, es un asiento del diario como cualquier otro, inmutable; se
 * corrige con su reverso. Un saldo de apertura es partida doble sobre cuentas
 * de balance: no existe un campo de saldo que editar.
 */

function controlled(status: number, code: string, message: string, details?: Record<string, unknown>) {
  return { status, code, message, ...(details ? { details } : {}) };
}

type ManualLine = {
  accountId: string; debit: string; credit: string; description?: string;
  branchId?: string; clientId?: string; loanId?: string; loanProductId?: string;
};

/** Los montos se normalizan a texto exacto de dos decimales. */
function normalizeLines(lines: ManualLine[]) {
  return lines.map((line) => ({
    ...line,
    debit: minorToMoneyText(moneyToMinor(line.debit)),
    credit: minorToMoneyText(moneyToMinor(line.credit))
  }));
}

/** Compare only persisted economic fields, including order and dimensions. */
function lineContent(line: {
  accountId: string; debit: string; credit: string; description?: string | null;
  branchId?: string | null; clientId?: string | null; loanId?: string | null; loanProductId?: string | null;
}) {
  return [line.accountId, minorToMoneyText(moneyToMinor(line.debit)),
    minorToMoneyText(moneyToMinor(line.credit)), line.description ?? null,
    line.branchId ?? null, line.clientId ?? null, line.loanId ?? null, line.loanProductId ?? null];
}

function totals(lines: Array<{ debit: string; credit: string }>) {
  let debit = 0n;
  let credit = 0n;
  for (const line of lines) {
    debit += moneyToMinor(line.debit);
    credit += moneyToMinor(line.credit);
  }
  return { debit, credit, balanced: debit === credit && debit > 0n };
}

async function baseCurrency(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT base_currency AS currency FROM accounting_settings WHERE tenant_id = $1`,
    [tenantId]
  );
  const currency = result.rows[0]?.currency as string | undefined;
  if (!currency) {
    throw controlled(409, 'ACCOUNTING_SETTINGS_NOT_FOUND', 'La contabilidad de la empresa no está inicializada.');
  }
  return currency;
}

async function detail(client: PoolClient, tenantId: string, manualEntryId: string) {
  const entry = await journal.manualEntryById(client, tenantId, manualEntryId);
  if (!entry) throw controlled(404, 'ACCOUNTING_MANUAL_ENTRY_NOT_FOUND', 'Asiento manual no encontrado.');
  const lines = await journal.manualEntryLines(client, tenantId, manualEntryId);
  const lineTotals = totals(lines as Array<{ debit: string; credit: string }>);
  return {
    ...entry,
    lines,
    balanced: lineTotals.balanced,
    difference: minorToMoneyText(lineTotals.debit - lineTotals.credit)
  };
}

export async function listManualEntries(req: Request) {
  const auth = authOf(req);
  const data = manualEntryListSchema.parse(req.query);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  const context = branchContextOf(req);
  return repository.accountingRepository.withTenant(auth.tenantId, (client) => journal.manualEntries(client, {
    tenantId: auth.tenantId,
    branchId: data.branchId ?? context.branchId ?? null,
    status: data.status,
    entryType: data.entryType,
    from: data.from,
    to: data.to
  }));
}

export async function manualEntryDetail(req: Request) {
  const auth = authOf(req);
  const manualEntryId = uuid.parse(req.params.manualEntryId);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const entry = await detail(client, auth.tenantId, manualEntryId);
    assertAuthorizedBranch(req, entry.branchId);
    return entry;
  });
}

/**
 * Crea el borrador con sus líneas. La clave `Idempotency-Key` hace que un
 * reintento devuelva el mismo documento en vez de crear otro.
 */
export async function createManualEntry(req: Request) {
  const auth = authOf(req);
  const data = createManualEntrySchema.parse(req.body);
  const idempotencyKey = uuid.parse(req.get('Idempotency-Key'));
  assertAuthorizedBranch(req, data.branchId);
  for (const line of data.lines) if (line.branchId) assertAuthorizedBranch(req, line.branchId);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `manual-entry:${auth.tenantId}:${idempotencyKey}`
    ]);
    const existing = await journal.manualEntryByIdempotencyKey(client, auth.tenantId, idempotencyKey);
    if (existing) {
      // Serialize replay with draft edits/posting before comparing header and lines.
      await journal.manualEntryById(client, auth.tenantId, existing.id, true);
      const replay = await detail(client, auth.tenantId, existing.id);
      if (replay.createdByUserId !== auth.userId || replay.branchId !== data.branchId ||
          replay.entryType !== data.entryType || replay.accountingDate !== data.accountingDate ||
          replay.description !== data.description ||
          JSON.stringify(replay.lines.map(lineContent)) !== JSON.stringify(data.lines.map(lineContent))) {
        throw controlled(409, 'IDEMPOTENCY_CONFLICT', 'La clave de idempotencia ya se usó para otro asiento.');
      }
      return { ...replay, idempotentReplay: true };
    }
    const currency = await baseCurrency(client, auth.tenantId);
    const created = await journal.insertManualEntry(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId,
      entryType: data.entryType,
      accountingDate: data.accountingDate,
      description: data.description,
      currency,
      idempotencyKey,
      actorId: auth.userId
    });
    if (!created) throw controlled(409, 'IDEMPOTENCY_CONFLICT', 'La clave de idempotencia ya se usó.');
    await journal.replaceManualEntryLines(client, {
      tenantId: auth.tenantId, manualEntryId: created.id, currency, lines: normalizeLines(data.lines)
    });
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_MANUAL_ENTRY_DRAFTED',
      'accounting-manual-entry', created.id,
      { entryType: data.entryType, branchId: data.branchId, accountingDate: data.accountingDate, lines: data.lines.length }
    );
    return detail(client, auth.tenantId, created.id);
  });
}

/** Solo quien preparó el borrador lo edita o lo anula: quien asienta lo revisa tal cual. */
function assertMaker(entry: { createdByUserId: string; status: string }, actorId: string) {
  if (entry.status !== 'DRAFT') {
    throw controlled(409, 'ACCOUNTING_MANUAL_ENTRY_IMMUTABLE', 'Solo un borrador se edita o se anula.');
  }
  if (entry.createdByUserId !== actorId) {
    throw controlled(403, 'ACCOUNTING_MANUAL_ENTRY_NOT_MAKER', 'Solo quien preparó el borrador puede cambiarlo.');
  }
}

export async function updateManualEntry(req: Request) {
  const auth = authOf(req);
  const manualEntryId = uuid.parse(req.params.manualEntryId);
  const data = updateManualEntrySchema.parse(req.body);
  assertAuthorizedBranch(req, data.branchId);
  for (const line of data.lines) if (line.branchId) assertAuthorizedBranch(req, line.branchId);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const entry = await journal.manualEntryById(client, auth.tenantId, manualEntryId, true);
    if (!entry) throw controlled(404, 'ACCOUNTING_MANUAL_ENTRY_NOT_FOUND', 'Asiento manual no encontrado.');
    assertAuthorizedBranch(req, entry.branchId);
    assertMaker(entry, auth.userId);
    if (entry.version !== data.expectedVersion) {
      throw controlled(409, 'ACCOUNTING_MANUAL_ENTRY_VERSION_CONFLICT', 'Otro cambio llegó antes: recarga el borrador.');
    }
    await journal.updateManualEntryHeader(client, {
      tenantId: auth.tenantId, manualEntryId, branchId: data.branchId,
      accountingDate: data.accountingDate, description: data.description
    });
    await journal.replaceManualEntryLines(client, {
      tenantId: auth.tenantId, manualEntryId, currency: entry.currency, lines: normalizeLines(data.lines)
    });
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_MANUAL_ENTRY_UPDATED',
      'accounting-manual-entry', manualEntryId,
      { accountingDate: data.accountingDate, lines: data.lines.length }
    );
    return detail(client, auth.tenantId, manualEntryId);
  });
}

export async function cancelManualEntry(req: Request) {
  const auth = authOf(req);
  const manualEntryId = uuid.parse(req.params.manualEntryId);
  const data = cancelManualEntrySchema.parse(req.body);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const entry = await journal.manualEntryById(client, auth.tenantId, manualEntryId, true);
    if (!entry) throw controlled(404, 'ACCOUNTING_MANUAL_ENTRY_NOT_FOUND', 'Asiento manual no encontrado.');
    assertAuthorizedBranch(req, entry.branchId);
    assertMaker(entry, auth.userId);
    await journal.cancelManualEntry(client, {
      tenantId: auth.tenantId, manualEntryId, actorId: auth.userId, reason: data.reason
    });
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_MANUAL_ENTRY_CANCELED',
      'accounting-manual-entry', manualEntryId, { reason: data.reason }
    );
    return detail(client, auth.tenantId, manualEntryId);
  });
}

/**
 * Asienta el borrador. La base toma el documento, comprueba maker-checker,
 * cuadre y período, y crea hecho, asiento y líneas en esta transacción. Un
 * documento ya asentado devuelve su asiento (idempotente).
 */
export async function postManualEntry(req: Request) {
  const auth = authOf(req);
  const manualEntryId = uuid.parse(req.params.manualEntryId);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const entry = await journal.manualEntryById(client, auth.tenantId, manualEntryId, true);
    if (!entry) throw controlled(404, 'ACCOUNTING_MANUAL_ENTRY_NOT_FOUND', 'Asiento manual no encontrado.');
    assertAuthorizedBranch(req, entry.branchId);
    if (entry.status === 'POSTED') {
      return { ...(await detail(client, auth.tenantId, manualEntryId)), idempotentReplay: true };
    }
    if (entry.status !== 'DRAFT') {
      throw controlled(409, 'ACCOUNTING_MANUAL_ENTRY_IMMUTABLE', 'Un asiento anulado no se asienta.');
    }
    if (entry.createdByUserId === auth.userId) {
      throw controlled(
        403, 'ACCOUNTING_MANUAL_ENTRY_SELF_POSTING',
        'Quien preparó el asiento no lo asienta: lo asienta otra persona con permiso.'
      );
    }
    const journalEntryId = await journal.postManualEntry(client, {
      tenantId: auth.tenantId, manualEntryId, actorId: auth.userId
    });
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_MANUAL_ENTRY_POSTED',
      'accounting-manual-entry', manualEntryId,
      { journalEntryId, entryType: entry.entryType, accountingDate: entry.accountingDate, amount: entry.totalDebit }
    );
    return detail(client, auth.tenantId, manualEntryId);
  });
}

/**
 * Corrige un asiento manual asentado con su reverso: el original no cambia,
 * pasa a REVERSED y queda enlazado a un asiento de líneas invertidas con la
 * fecha indicada (por omisión, la operativa de hoy), nunca anterior a la
 * del original.
 */
/**
 * Ejecuta el reverso canónico de un asiento manual asentado dentro de una
 * transacción ya abierta. No decide quién puede: la ruta pública exige una
 * solicitud aprobada por otra persona (`accounting-manual-reversal.service`),
 * que llama aquí al aprobar. La lógica contable es la de siempre.
 */
export async function executeManualEntryReversal(
  client: PoolClient,
  req: Request,
  manualEntryId: string,
  data: { reason: string; accountingDate?: string }
) {
  const auth = authOf(req);
  const entry = await journal.manualEntryById(client, auth.tenantId, manualEntryId, true);
  if (!entry) throw controlled(404, 'ACCOUNTING_MANUAL_ENTRY_NOT_FOUND', 'Asiento manual no encontrado.');
  assertAuthorizedBranch(req, entry.branchId);
  if (entry.status !== 'POSTED') {
    throw controlled(409, 'ACCOUNTING_MANUAL_ENTRY_NOT_POSTED', 'Solo un asiento asentado se reversa.');
  }
  const date = data.accountingDate ?? await operationalDate(client, auth.tenantId);
  if (date < entry.accountingDate) {
    throw controlled(
      422, 'ACCOUNTING_ENTRY_REVERSAL_INVALID',
      'El reverso no puede tener fecha anterior a la del asiento original.'
    );
  }
  const result = await reverseAccountingEvent(client, {
    tenantId: auth.tenantId,
    operationType: entry.entryType === 'OPENING_BALANCE' ? 'OPENING_BALANCE' : 'MANUAL_JOURNAL',
    sourceType: 'accounting_manual_entry',
    sourceId: manualEntryId,
    operationalDate: date,
    reason: data.reason,
    actorId: auth.userId
  });
  if (!result.reversed) {
    throw controlled(409, 'ACCOUNTING_ENTRY_ALREADY_REVERSED', 'Este asiento ya fue reversado.');
  }
  return { ...(await detail(client, auth.tenantId, manualEntryId)), reversalEntryId: result.reversalEntryId };
}

/**
 * Reverso inmediato, sin segundo control. Ya no tiene ruta HTTP: queda para
 * procesos internos y pruebas del motor contable. Las personas usan el
 * flujo de solicitud y aprobación.
 */
export async function reverseManualEntry(req: Request) {
  const auth = authOf(req);
  const manualEntryId = uuid.parse(req.params.manualEntryId);
  const data = reverseManualEntrySchema.parse(req.body);
  return repository.accountingRepository.withTenant(auth.tenantId, (client) =>
    executeManualEntryReversal(client, req, manualEntryId, data));
}

// --- Libro Diario --------------------------------------------------------------

export async function journalBook(req: Request) {
  const auth = authOf(req);
  const data = journalBookSchema.parse(req.query);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  const context = branchContextOf(req);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const currency = data.currency ?? await baseCurrency(client, auth.tenantId);
    const book = await journal.journalBook(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId ?? context.branchId ?? null,
      from: data.from,
      to: data.to,
      currency,
      entryType: data.entryType,
      sourceModule: data.sourceModule,
      offset: (data.page - 1) * data.limit,
      limit: data.limit
    });
    return {
      from: data.from,
      to: data.to,
      currency,
      page: data.page,
      limit: data.limit,
      totalEntries: book.total.entries,
      totalPages: Math.max(1, Math.ceil(book.total.entries / data.limit)),
      totalDebit: book.total.debit,
      totalCredit: book.total.credit,
      balanced: moneyToMinor(book.total.debit) === moneyToMinor(book.total.credit),
      entries: book.entries.map((entry) => closingEntryForScope(entry, context.canViewAll))
    };
  });
}

// --- Cierre blando ---------------------------------------------------------------

/** El período es de toda la empresa: su control no depende de la sucursal en pantalla. */
function withAccountingControl<T>(tenantId: string, work: (client: PoolClient) => Promise<T>): Promise<T> {
  return runWithBranchContext(
    { mode: 'ALL', branchId: null, canViewAll: true, allowedBranchIds: [], branches: [] },
    () => repository.accountingRepository.withTenant(tenantId, work)
  );
}

/**
 * Cierre blando: el período deja de admitir asientos operativos y solo
 * acepta asientos manuales y de apertura (ajustes del contable). No es un
 * cierre: no calcula bloqueadores y se deshace con motivo.
 */
export async function softClosePeriod(req: Request) {
  if (!branchContextOf(req).canViewAll) {
    throw controlled(403, 'ACCOUNTING_COMPANY_SCOPE_REQUIRED', 'Cerrar un período afecta a toda la empresa: requiere acceso a todas las sucursales.');
  }
  const auth = authOf(req);
  const periodId = uuid.parse(req.params.periodId);
  const data = softClosePeriodSchema.parse(req.body);
  return withAccountingControl(auth.tenantId, async (client) => {
    const period = await repository.periodById(client, auth.tenantId, periodId);
    if (!period) throw controlled(404, 'ACCOUNTING_PERIOD_NOT_FOUND', 'Período contable no encontrado.');
    if (!['OPEN', 'REOPENED'].includes(period.status)) {
      throw controlled(409, 'ACCOUNTING_PERIOD_INVALID_TRANSITION', 'Solo un período abierto se cierra en blando.');
    }
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_PERIOD_SOFT_CLOSED',
      'accounting-period', periodId, { reason: data.reason }
    );
    const outcome = await journal.softClosePeriod(client, {
      tenantId: auth.tenantId, periodId, actorId: auth.userId, reason: data.reason
    });
    return { id: periodId, status: outcome.status };
  });
}

export async function softReopenPeriod(req: Request) {
  if (!branchContextOf(req).canViewAll) {
    throw controlled(403, 'ACCOUNTING_COMPANY_SCOPE_REQUIRED', 'Reabrir un período afecta a toda la empresa: requiere acceso a todas las sucursales.');
  }
  const auth = authOf(req);
  const periodId = uuid.parse(req.params.periodId);
  const data = softClosePeriodSchema.parse(req.body);
  return withAccountingControl(auth.tenantId, async (client) => {
    const period = await repository.periodById(client, auth.tenantId, periodId);
    if (!period) throw controlled(404, 'ACCOUNTING_PERIOD_NOT_FOUND', 'Período contable no encontrado.');
    if (period.status !== 'SOFT_CLOSED') {
      throw controlled(409, 'ACCOUNTING_PERIOD_INVALID_TRANSITION', 'El período no está cerrado en blando.');
    }
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_PERIOD_SOFT_REOPENED',
      'accounting-period', periodId, { reason: data.reason }
    );
    const outcome = await journal.softReopenPeriod(client, {
      tenantId: auth.tenantId, periodId, actorId: auth.userId, reason: data.reason
    });
    return { id: periodId, status: outcome.status };
  });
}

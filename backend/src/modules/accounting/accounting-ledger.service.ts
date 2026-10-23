import type { PoolClient } from 'pg';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import { audit } from '../../shared/utils.js';
import * as repository from './accounting.repository.js';
import {
  ACCOUNTING_ROLE_OPERATION_TYPES,
  type AccountingAccountRole,
  type AccountingComponent,
  type AccountingEventRow,
  type AccountingOperationType
} from './accounting.repository.js';

/**
 * Motor contable genérico usado por Caja, Pagos y Préstamos.
 *
 * Un módulo de origen solo declara "ocurrió esta operación, en esta
 * sucursal, por este monto, referenciando este registro" — nunca conoce
 * cuentas ni asientos. Toda la resolución de qué cuenta debitar y cuál
 * acreditar vive en el catálogo, el mapeo por tipo de operación y los roles
 * de cuenta configurables por tenant (`accounting.repository.ts`), así que
 * Caja puede seguir funcionando exactamente igual si el tenant nunca
 * configura contabilidad.
 *
 * Desde la 120 cada hecho contable es una fila durable en
 * `accounting_events` con su estado:
 *
 *   PENDING   recién creado, en la misma transacción que el hecho de negocio;
 *   UNMAPPED  no se pudo asentar por falta de cuenta; queda en la cola de
 *             "sin cuenta" y se reintenta con la misma identidad;
 *   READY     reservado para un asiento diferido (no se usa todavía);
 *   POSTED    con su asiento, exactamente uno;
 *   REVERSED  con un evento de reverso enlazado;
 *   CANCELED  (121) anulado antes de asentarse: su hecho de negocio se
 *             deshizo mientras esperaba cuenta, y ya no debe asentarse;
 *   NO_GL_EFFECT (121) documentado sin asiento: el hecho ocurrió pero no
 *             cambia ninguna cuenta (un workout que conserva la cartera).
 *
 * Se llama siempre dentro de la misma transacción que confirma la
 * operación de origen: si el asiento falla por una causa real (no por falta
 * de mapeo, que es un caso esperado y no bloqueante), la operación completa
 * se revierte junto con él.
 */

function idempotencyKeyFor(
  operationType: string,
  sourceType: string,
  sourceId: string
): string {
  return `${operationType}:${sourceType}:${sourceId}`;
}

export interface RecordAccountingEventInput {
  tenantId: string;
  operationType: AccountingOperationType;
  sourceType: string;
  sourceId: string;
  /** Sucursal del asiento; para CASH_TRANSFER es la sucursal que recibe. */
  branchId: string;
  /** Solo para CASH_TRANSFER: sucursal que envía, si difiere de branchId. */
  creditBranchId?: string;
  currency: string;
  amount: string;
  operationalDate: string;
  description: string;
  actorId: string;
}

/**
 * El método decide de qué cuenta sale o a cuál entra el dinero.
 *
 * El efectivo va contra la caja, lo bancario contra bancos y la tarjeta
 * contra su propio rol, que sin cuenta configurada deja el hecho sin
 * contabilizar en vez de inventarse una. Nunca hay caída automática de la
 * tarjeta al banco.
 */
const BANK_PAYMENT_METHODS = new Set([
  'TRANSFER', 'BANK_DEPOSIT', 'CHECK', 'DIRECT_DEBIT', 'DIGITAL', 'OTHER'
]);

export function paymentOperationType(method: string): AccountingOperationType {
  if (method === 'CASH') return 'LOAN_PAYMENT';
  // 170: cobro con fondos de una cuenta del cliente (débito al pasivo de depósitos).
  if (method === 'CUSTOMER_ACCOUNT') return 'LOAN_PAYMENT_ACCOUNT';
  if (method === 'CARD') return 'LOAN_PAYMENT_CARD';
  if (BANK_PAYMENT_METHODS.has(method)) return 'LOAN_PAYMENT_BANK';
  return 'LOAN_PAYMENT_BANK';
}

export function paymentControlRole(method: string): AccountingAccountRole {
  if (method === 'CASH') return 'PAYMENT_CASH_CONTROL';
  if (method === 'CUSTOMER_ACCOUNT') return 'CUSTOMER_DEPOSITS_LIABILITY';
  if (method === 'CARD') return 'PAYMENT_CARD_CONTROL';
  return 'PAYMENT_BANK_CONTROL';
}

export function disbursementOperationType(method: string): AccountingOperationType {
  return method === 'CASH' ? 'LOAN_DISBURSEMENT_CASH' : 'LOAN_DISBURSEMENT';
}

/**
 * Qué rol de cuenta y qué lado del asiento le corresponde a cada componente.
 *
 * Los componentes de un cobro son todos créditos (el débito es el medio de
 * cobro, `control_role`). Los de un workout y los de una nómina (121) llevan
 * su propio lado: un hecho sin rol de control se asienta solo con sus
 * componentes, y tiene que cuadrar por construcción.
 */
export const COMPONENT_PLAN: Record<AccountingComponent, {
  role: AccountingAccountRole;
  direction: 'DEBIT' | 'CREDIT';
  /** Solo un ajuste del motor de cartera puede asentarlo del lado contrario. */
  reversible?: boolean;
}> = {
  PRINCIPAL: { role: 'LOAN_PRINCIPAL_RECEIVABLE', direction: 'CREDIT' },
  INTEREST: { role: 'INTEREST_INCOME', direction: 'CREDIT' },
  LATE_FEE: { role: 'LATE_FEE_INCOME', direction: 'CREDIT' },
  CHARGES: { role: 'OTHER_CHARGE_INCOME', direction: 'CREDIT' },
  OTHER: { role: 'OTHER_CHARGE_INCOME', direction: 'CREDIT' },
  // Workout: la cartera sube contra la capitalización, o baja contra la
  // condonación de capital.
  PRINCIPAL_INCREASE: { role: 'LOAN_PRINCIPAL_RECEIVABLE', direction: 'DEBIT' },
  CAPITALIZATION: { role: 'WORKOUT_CAPITALIZATION', direction: 'CREDIT' },
  PRINCIPAL_DECREASE: { role: 'LOAN_PRINCIPAL_RECEIVABLE', direction: 'CREDIT' },
  WRITEDOWN: { role: 'WORKOUT_PRINCIPAL_WRITEDOWN', direction: 'DEBIT' },
  // Nómina: gasto bruto contra neto a pagar, retenciones y adelantos.
  GROSS_EARNINGS: { role: 'PAYROLL_EXPENSE', direction: 'DEBIT' },
  NET_PAYABLE: { role: 'PAYROLL_NET_PAYABLE', direction: 'CREDIT' },
  DEDUCTIONS_WITHHELD: { role: 'PAYROLL_DEDUCTIONS_PAYABLE', direction: 'CREDIT' },
  /*
   * 122: el descuento del adelanto se acredita al neto por pagar, no a una
   * cuenta de adelantos. El otorgamiento del adelanto no pasa por caja ni
   * banco (no está modelado), así que acreditar EMPLOYEE_ADVANCES_RECEIVABLE
   * dejaría un activo negativo imposible. El componente sigue guardado como
   * hecho; el mayor muestra la obligación antes de compensar adelantos.
   * Bloqueo de negocio documentado en ACCOUNTING_EVENT_COVERAGE.md.
   */
  ADVANCE_RECOVERY: { role: 'PAYROLL_NET_PAYABLE', direction: 'CREDIT' },
  /*
   * 128: los tramos de un traspaso. El despacho debita el tránsito y acredita
   * la custodia que entrega; la recepción debita la custodia que recibe y
   * acredita el tránsito. El neto sobre las cuentas es el de siempre.
   */
  VAULT_CASH_IN: { role: 'VAULT_CASH_CONTROL', direction: 'DEBIT' },
  VAULT_CASH_OUT: { role: 'VAULT_CASH_CONTROL', direction: 'CREDIT' },
  CASHIER_CASH_IN: { role: 'CASHIER_CASH_CONTROL', direction: 'DEBIT' },
  CASHIER_CASH_OUT: { role: 'CASHIER_CASH_CONTROL', direction: 'CREDIT' },
  OFFICER_CASH_IN: { role: 'OFFICER_CASH_CONTROL', direction: 'DEBIT' },
  OFFICER_CASH_OUT: { role: 'OFFICER_CASH_CONTROL', direction: 'CREDIT' },
  TRANSIT_CASH_IN: { role: 'CASH_IN_TRANSIT_CONTROL', direction: 'DEBIT' },
  TRANSIT_CASH_OUT: { role: 'CASH_IN_TRANSIT_CONTROL', direction: 'CREDIT' },
  /*
   * 128 (M-legacy): el saldo de los cobros en efectivo anteriores al módulo
   * de Caja sale de la cuenta de control de su custodia y se reconoce como
   * saldo histórico. No se inventa efectivo ni se reconoce gasto: cambia de
   * cuenta lo que los libros ya decían.
   */
  LEGACY_CASH_IN: { role: 'LEGACY_CASH_OPENING', direction: 'DEBIT' },
  /*
   * 140: el cobro liquida lo reconocido por cobrar; lo que nunca se reconoció
   * sigue yendo a ingreso con INTEREST, LATE_FEE y CHARGES. El cobro de un
   * préstamo castigado es recuperación.
   */
  INTEREST_SETTLED: { role: 'INTEREST_RECEIVABLE', direction: 'CREDIT' },
  LATE_FEE_SETTLED: { role: 'LATE_FEE_RECEIVABLE', direction: 'CREDIT' },
  FEE_SETTLED: { role: 'LOAN_FEE_RECEIVABLE', direction: 'CREDIT' },
  RECOVERY: { role: 'CHARGED_OFF_RECOVERY_INCOME', direction: 'CREDIT' },
  /*
   * 140: ajustes del motor de cartera. Reconocen con este lado y deshacen con
   * el contrario (`direction` del componente).
   */
  INTEREST_ACCRUED: { role: 'INTEREST_RECEIVABLE', direction: 'DEBIT', reversible: true },
  INTEREST_ACCRUED_INCOME: { role: 'INTEREST_INCOME', direction: 'CREDIT', reversible: true },
  LATE_FEE_ACCRUED: { role: 'LATE_FEE_RECEIVABLE', direction: 'DEBIT', reversible: true },
  LATE_FEE_ACCRUED_INCOME: { role: 'LATE_FEE_INCOME', direction: 'CREDIT', reversible: true },
  FEE_RECOGNIZED: { role: 'LOAN_FEE_RECEIVABLE', direction: 'DEBIT', reversible: true },
  FEE_RECOGNIZED_INCOME: { role: 'LOAN_FEE_INCOME', direction: 'CREDIT', reversible: true },
  FEE_RECOGNIZED_DEFERRED: { role: 'LOAN_FEE_DEFERRED_INCOME', direction: 'CREDIT', reversible: true },
  FEE_RECOGNIZED_PASS_THROUGH: { role: 'LOAN_FEE_PASS_THROUGH_PAYABLE', direction: 'CREDIT', reversible: true },
  FEE_RECOGNIZED_TAX: { role: 'LOAN_FEE_TAX_PAYABLE', direction: 'CREDIT', reversible: true },
  FEE_RECOGNIZED_COST_RECOVERY: { role: 'LOAN_FEE_COST_RECOVERY', direction: 'CREDIT', reversible: true },
  FEE_AMORTIZED_DEFERRED: { role: 'LOAN_FEE_DEFERRED_INCOME', direction: 'DEBIT', reversible: true },
  FEE_AMORTIZED_INCOME: { role: 'INTEREST_INCOME', direction: 'CREDIT', reversible: true },
  CAPITALIZATION_REALIZED: { role: 'WORKOUT_CAPITALIZATION', direction: 'DEBIT', reversible: true },
  CAPITALIZATION_REALIZED_INCOME: { role: 'INTEREST_INCOME', direction: 'CREDIT', reversible: true },
  PROVISION_EXPENSE: { role: 'CREDIT_LOSS_EXPENSE', direction: 'DEBIT', reversible: true },
  PROVISION_ALLOWANCE: { role: 'CREDIT_LOSS_ALLOWANCE', direction: 'CREDIT', reversible: true },
  // 140: castigo contra la provisión y, lo que falte, contra el gasto.
  CHARGE_OFF_ALLOWANCE: { role: 'CREDIT_LOSS_ALLOWANCE', direction: 'DEBIT' },
  CHARGE_OFF_LOSS: { role: 'CHARGE_OFF_LOSS_EXPENSE', direction: 'DEBIT' },
  CHARGE_OFF_DEFERRED_FEE: { role: 'LOAN_FEE_DEFERRED_INCOME', direction: 'DEBIT' },
  CHARGE_OFF_CAPITALIZATION: { role: 'WORKOUT_CAPITALIZATION', direction: 'DEBIT' },
  CHARGE_OFF_PRINCIPAL: { role: 'LOAN_PRINCIPAL_RECEIVABLE', direction: 'CREDIT' },
  CHARGE_OFF_INTEREST: { role: 'INTEREST_RECEIVABLE', direction: 'CREDIT' },
  CHARGE_OFF_LATE_FEE: { role: 'LATE_FEE_RECEIVABLE', direction: 'CREDIT' },
  CHARGE_OFF_FEE: { role: 'LOAN_FEE_RECEIVABLE', direction: 'CREDIT' },
  // 140: una reestructuración capitaliza primero lo ya reconocido por cobrar.
  WORKOUT_INTEREST_CAPITALIZED: { role: 'INTEREST_RECEIVABLE', direction: 'CREDIT' },
  WORKOUT_FEE_CAPITALIZED: { role: 'LOAN_FEE_RECEIVABLE', direction: 'CREDIT' },
  // 140: lo capitalizado por realizar del sustituido sale hacia el resultante.
  CAPITALIZATION_TRANSFERRED: { role: 'WORKOUT_CAPITALIZATION', direction: 'DEBIT' },
  // 144: posición de apertura de un préstamo al adoptar la contabilidad.
  ADOPTION_PRINCIPAL: { role: 'LOAN_PRINCIPAL_RECEIVABLE', direction: 'DEBIT' },
  ADOPTION_INTEREST: { role: 'INTEREST_RECEIVABLE', direction: 'DEBIT' },
  ADOPTION_LATE_FEE: { role: 'LATE_FEE_RECEIVABLE', direction: 'DEBIT' },
  ADOPTION_FEE: { role: 'LOAN_FEE_RECEIVABLE', direction: 'DEBIT' }
};

/** El rol de cada componente, para decir qué falta cuando queda UNMAPPED. */
export function componentRole(component: AccountingComponent): AccountingAccountRole {
  return COMPONENT_PLAN[component].role;
}

export type RecordAccountingEventResult =
  | { posted: true; entryId: string; eventId: string }
  | { posted: false; unmapped: true; eventId: string; unmappedId: string | null }
  | { posted: false; unmapped: false; noGlEffect: true; eventId: string };

interface JournalLine {
  accountId: string;
  direction: 'DEBIT' | 'CREDIT';
  amount: string;
  /** Sucursal de la línea (122): dónde está lo que representa. */
  branchId: string;
  /** Préstamo al que pertenece la línea (140); cliente y producto los deriva la base. */
  loanId?: string | null;
  clientId?: string | null;
  loanProductId?: string | null;
  description?: string | null;
}

/** Dos líneas iguales (cuenta, lado, sucursal, préstamo) se asientan como una. */
function mergeLines(lines: JournalLine[]): JournalLine[] {
  const merged = new Map<string, JournalLine & { minor: bigint }>();
  for (const line of lines) {
    const key = `${line.accountId}:${line.direction}:${line.branchId}:${line.loanId ?? ''}`;
    const current = merged.get(key);
    if (current) current.minor += moneyToMinor(line.amount);
    else merged.set(key, { ...line, minor: moneyToMinor(line.amount) });
  }
  return [...merged.values()].map(({ minor, ...line }) => ({ ...line, amount: minorToMoneyText(minor) }));
}

/**
 * Asienta las líneas ya resueltas de un evento PENDING/UNMAPPED y lo deja
 * POSTED. Nunca crea un segundo asiento para el mismo evento: la base lo
 * impide (un asiento por evento) y aquí se comprueba antes.
 */
async function postEvent(
  client: PoolClient,
  event: AccountingEventRow,
  input: {
    tenantId: string;
    entryKind: 'POSTING';
    lines: JournalLine[];
    actorId: string;
    /** Asiento que este reversa (124): el reverso nace enlazado. */
    reversalOfEntryId?: string | null;
  }
): Promise<{ entryId: string }> {
  const period = await repository.periodForDate(
    client, input.tenantId, event.businessDate
  );
  const entry = await repository.insertEntry(client, {
    tenantId: input.tenantId,
    branchId: event.branchId,
    entryKind: input.entryKind,
    operationType: event.operationType,
    sourceType: event.sourceType,
    sourceId: event.sourceId,
    currency: event.currency,
    operationalDate: event.businessDate,
    periodId: period.id,
    amount: event.amount,
    description: event.description,
    idempotencyKey: event.idempotencyKey,
    actorId: input.actorId,
    eventId: event.id,
    reversalOfEntryId: input.reversalOfEntryId ?? null
  });
  if (entry.inserted) {
    for (const line of mergeLines(input.lines)) {
      await repository.insertLine(client, {
        tenantId: input.tenantId,
        entryId: entry.id,
        accountId: line.accountId,
        direction: line.direction,
        amount: line.amount,
        branchId: line.branchId,
        loanId: line.loanId ?? null,
        clientId: line.clientId ?? null,
        loanProductId: line.loanProductId ?? null,
        description: line.description ?? null
      });
    }
    await audit(
      client, input.tenantId, input.actorId, 'ACCOUNTING_ENTRY_POSTED',
      'accounting-entry', entry.id,
      {
        branchId: event.branchId,
        operationType: event.operationType,
        sourceType: event.sourceType,
        sourceId: event.sourceId,
        eventId: event.id,
        amount: event.amount,
        currency: event.currency
      }
    );
  }
  await repository.markEventPosted(client, {
    tenantId: input.tenantId, eventId: event.id, entryId: entry.id
  });
  return { entryId: entry.id };
}

/** Deja el evento sin cuenta y su incidencia en la cola del contable. */
async function leaveUnmapped(
  client: PoolClient,
  event: AccountingEventRow,
  input: { tenantId: string; actorId: string; missing: string[] }
): Promise<RecordAccountingEventResult> {
  const detail = input.missing.length
    ? `${event.description} Sin cuenta para: ${input.missing.join(', ')}.`
    : event.description;
  const unmapped = await repository.insertUnmapped(client, {
    tenantId: input.tenantId,
    branchId: event.branchId,
    operationType: event.operationType,
    sourceType: event.sourceType,
    sourceId: event.sourceId,
    currency: event.currency,
    amount: event.amount,
    operationalDate: event.businessDate,
    description: detail.slice(0, 500),
    eventId: event.id
  });
  await repository.markEventUnmapped(client, {
    tenantId: input.tenantId, eventId: event.id, unmappedOperationId: unmapped?.id ?? null
  });
  if (event.status !== 'UNMAPPED') {
    await audit(
      client, input.tenantId, input.actorId, 'ACCOUNTING_OPERATION_UNMAPPED',
      'accounting-unmapped-operation', unmapped?.id ?? event.sourceId,
      {
        branchId: event.branchId,
        operationType: event.operationType,
        sourceType: event.sourceType,
        sourceId: event.sourceId,
        eventId: event.id,
        amount: event.amount,
        currency: event.currency,
        missing: input.missing
      }
    );
  }
  return { posted: false, unmapped: true, eventId: event.id, unmappedId: unmapped?.id ?? null };
}

/**
 * Un evento que ya existe se continúa desde su estado: POSTED/REVERSED
 * devuelve su asiento (replay), UNMAPPED/PENDING se vuelve a intentar.
 */
function settled(event: AccountingEventRow): RecordAccountingEventResult | null {
  if ((event.status === 'POSTED' || event.status === 'REVERSED') && event.journalEntryId) {
    return { posted: true, entryId: event.journalEntryId, eventId: event.id };
  }
  if (event.status === 'NO_GL_EFFECT') {
    return { posted: false, unmapped: false, noGlEffect: true, eventId: event.id };
  }
  if (event.status === 'CANCELED') {
    throw new Error(`ACCOUNTING_EVENT_CANCELED: ${event.idempotencyKey}`);
  }
  return null;
}

/**
 * Contabiliza una operación por su tipo: un débito y un crédito con el
 * mapeo configurado para ese tipo, sucursal y moneda. Si el tenant no
 * configuró el mapeo, la operación de origen NO se bloquea: el evento queda
 * UNMAPPED y en `accounting_unmapped_operations` para que el contable lo
 * resuelva; entonces se reintenta con la misma identidad.
 */
export async function recordAccountingEvent(
  client: PoolClient,
  input: RecordAccountingEventInput
): Promise<RecordAccountingEventResult> {
  const amountMinor = moneyToMinor(input.amount);
  if (amountMinor <= 0n) {
    throw new Error(
      `ACCOUNTING_AMOUNT_MUST_BE_POSITIVE: ${input.operationType} ${input.sourceType}:${input.sourceId}`
    );
  }
  const amount = minorToMoneyText(amountMinor);
  const event = await repository.upsertEvent(client, {
    tenantId: input.tenantId,
    branchId: input.branchId,
    operationType: input.operationType,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    businessDate: input.operationalDate,
    currency: input.currency,
    amount,
    description: input.description,
    idempotencyKey: idempotencyKeyFor(input.operationType, input.sourceType, input.sourceId),
    controlRole: null,
    reversalOfEventId: null,
    actorId: input.actorId
  });
  const done = settled(event);
  if (done) return done;

  const debitBranchId = input.branchId;
  const creditBranchId = input.creditBranchId ?? input.branchId;
  const debitMapping = await repository.resolveMapping(client, {
    tenantId: input.tenantId,
    branchId: debitBranchId,
    operationType: input.operationType,
    currency: input.currency
  });
  const creditMapping = creditBranchId === debitBranchId
    ? debitMapping
    : await repository.resolveMapping(client, {
      tenantId: input.tenantId,
      branchId: creditBranchId,
      operationType: input.operationType,
      currency: input.currency
    });
  if (!debitMapping || !creditMapping) {
    return leaveUnmapped(client, event, {
      tenantId: input.tenantId, actorId: input.actorId, missing: [input.operationType]
    });
  }
  const { entryId } = await postEvent(client, event, {
    tenantId: input.tenantId,
    entryKind: 'POSTING',
    lines: [
      { accountId: debitMapping.debitAccountId, direction: 'DEBIT', amount, branchId: debitBranchId },
      // Un traspaso entre sucursales: el crédito es de la sucursal que envía.
      { accountId: creditMapping.creditAccountId, direction: 'CREDIT', amount, branchId: creditBranchId }
    ],
    actorId: input.actorId
  });
  return { posted: true, entryId, eventId: event.id };
}

/**
 * Hechos operativos con más de dos líneas (gasto, impuesto y retención).
 * Usa el mismo evento, período, diario, cuadre e idempotencia que Caja.
 * Las cuentas y su clase se validan por el servicio de origen y por PostgreSQL.
 */
export interface ExplicitLine {
  accountId: string;
  direction: 'DEBIT' | 'CREDIT';
  amount: string;
  /** 144: sucursal y préstamo propios de la línea; por omisión los del hecho. */
  branchId?: string | null;
  loanId?: string | null;
  description?: string | null;
}

export async function recordExplicitAccountingEvent(
  client: PoolClient,
  input: RecordAccountingEventInput & {
    lines: ExplicitLine[];
    /**
     * 144: reparto por préstamo que acompaña a las líneas cuando el hecho fija
     * posiciones de cartera (la apertura por adopción). La base valida cada
     * componente contra su catálogo y su posición.
     */
    components?: Array<{ component: AccountingComponent; amount: string; branchId: string; loanId: string }>;
  }
): Promise<RecordAccountingEventResult> {
  const amount = minorToMoneyText(moneyToMinor(input.amount));
  if (moneyToMinor(amount) <= 0n || input.lines.length < 2) {
    throw new Error('ACCOUNTING_EXPLICIT_LINES_INVALID');
  }
  let debits = 0n;
  let credits = 0n;
  for (const line of input.lines) {
    const minor = moneyToMinor(line.amount);
    if (minor <= 0n) throw new Error('ACCOUNTING_EXPLICIT_LINES_INVALID');
    if (line.direction === 'DEBIT') debits += minor;
    else credits += minor;
  }
  if (debits !== credits || debits !== moneyToMinor(amount)) {
    throw new Error('ACCOUNTING_EXPLICIT_LINES_UNBALANCED');
  }
  const event = await repository.upsertEvent(client, {
    tenantId: input.tenantId, branchId: input.branchId,
    operationType: input.operationType, sourceType: input.sourceType, sourceId: input.sourceId,
    businessDate: input.operationalDate, currency: input.currency, amount,
    description: input.description,
    idempotencyKey: idempotencyKeyFor(input.operationType, input.sourceType, input.sourceId),
    controlRole: null, reversalOfEventId: null, actorId: input.actorId
  });
  if (event.sourceId !== input.sourceId || event.operationType !== input.operationType
      || moneyToMinor(event.amount) !== moneyToMinor(amount)) {
    throw new Error('ACCOUNTING_EVENT_IDEMPOTENCY_CONFLICT');
  }
  const done = settled(event);
  if (done) return done;
  if (input.components?.length) {
    await repository.insertEventComponents(client, {
      tenantId: input.tenantId, eventId: event.id,
      components: input.components.map((component) => ({ ...component, direction: COMPONENT_PLAN[component.component].direction }))
    });
  }
  const { entryId } = await postEvent(client, event, {
    tenantId: input.tenantId, entryKind: 'POSTING', actorId: input.actorId,
    lines: input.lines.map((line) => ({
      accountId: line.accountId, direction: line.direction, amount: line.amount,
      branchId: line.branchId ?? input.branchId, loanId: line.loanId ?? null, description: line.description ?? null
    }))
  });
  return { posted: true, entryId, eventId: event.id };
}

export interface RecordAllocatedAccountingEventInput extends RecordAccountingEventInput {
  /**
   * Cuenta que recibe el dinero: el medio de cobro. Un hecho sin medio de
   * cobro (workout, devengo de nómina) se asienta solo con sus componentes,
   * que llevan cada uno su lado.
   */
  controlRole: AccountingAccountRole | null;
  /**
   * El reparto real del hecho, tal como lo decidió su módulo. Contabilidad
   * no lo recalcula: cada componente se acredita a la cuenta de su rol y la
   * suma tiene que ser exactamente el importe.
   */
  components: {
    component: AccountingComponent;
    amount: string;
    /** Sucursal del componente (122); por omisión la del hecho. */
    branchId?: string | null;
    /** Préstamo del componente (140): su posición y sus líneas lo llevan. */
    loanId?: string | null;
    /**
     * Lado del componente cuando no es el de su plan (140). Solo los ajustes
     * del motor de cartera lo invierten, y la base lo comprueba.
     */
    direction?: 'DEBIT' | 'CREDIT';
  }[];
}

/** El lado efectivo de un componente: el suyo propio, o el de su plan. */
function componentDirection(line: { component: AccountingComponent; direction?: 'DEBIT' | 'CREDIT' | null }) {
  const plan = COMPONENT_PLAN[line.component];
  const direction = line.direction ?? plan.direction;
  if (direction !== plan.direction && !plan.reversible) {
    throw new Error(`ACCOUNTING_COMPONENT_ROLE_MISMATCH: ${line.component} va siempre al ${plan.direction}`);
  }
  return direction;
}

/**
 * Contabiliza un hecho por su reparto: débito al medio de cobro por el total
 * y un crédito por cada componente (capital a cartera, interés y mora y
 * cargos a sus ingresos). Si falta la cuenta de cualquier rol necesario, no
 * hay asiento parcial: el evento entero queda UNMAPPED diciendo qué falta.
 */
export async function recordAllocatedAccountingEvent(
  client: PoolClient,
  input: RecordAllocatedAccountingEventInput
): Promise<RecordAccountingEventResult> {
  const amountMinor = moneyToMinor(input.amount);
  if (amountMinor < 0n || (amountMinor === 0n && input.controlRole)) {
    throw new Error(
      `ACCOUNTING_AMOUNT_MUST_BE_POSITIVE: ${input.operationType} ${input.sourceType}:${input.sourceId}`
    );
  }
  const components = input.components
    .map((line) => ({
      component: line.component,
      minor: moneyToMinor(line.amount),
      branchId: line.branchId ?? null,
      loanId: line.loanId ?? null,
      direction: componentDirection(line)
    }))
    .filter((line) => line.minor > 0n);
  /*
   * Con medio de cobro, los componentes suman el importe (todos créditos).
   * Sin él, los débitos suman el importe y los créditos también: el hecho
   * cuadra antes de tocar la base, que lo vuelve a comprobar al confirmar.
   */
  const debitsTotal = components
    .filter((line) => line.direction === 'DEBIT')
    .reduce((total, line) => total + line.minor, 0n);
  const creditsTotal = components
    .filter((line) => line.direction === 'CREDIT')
    .reduce((total, line) => total + line.minor, 0n);
  const balanced = input.controlRole
    ? debitsTotal === 0n && creditsTotal === amountMinor
    : debitsTotal === amountMinor && creditsTotal === amountMinor;
  if (!balanced) {
    throw new Error(
      `ACCOUNTING_ALLOCATION_MISMATCH: ${input.sourceType}:${input.sourceId} `
        + `débitos ${minorToMoneyText(debitsTotal)} / créditos ${minorToMoneyText(creditsTotal)} `
        + `!= importe ${minorToMoneyText(amountMinor)}`
    );
  }
  const amount = minorToMoneyText(amountMinor);
  const event = await repository.upsertEvent(client, {
    tenantId: input.tenantId,
    branchId: input.branchId,
    operationType: input.operationType,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    businessDate: input.operationalDate,
    currency: input.currency,
    amount,
    description: input.description,
    idempotencyKey: idempotencyKeyFor(input.operationType, input.sourceType, input.sourceId),
    controlRole: input.controlRole,
    reversalOfEventId: null,
    actorId: input.actorId
  });
  const done = settled(event);
  if (done) return done;
  if (event.inserted) {
    await repository.insertEventComponents(client, {
      tenantId: input.tenantId,
      eventId: event.id,
      components: components.map((line) => ({
        component: line.component, amount: minorToMoneyText(line.minor), branchId: line.branchId,
        loanId: line.loanId, direction: line.direction
      }))
    });
  }
  /*
   * Importe cero sin componentes: el hecho ocurrió y queda documentado, pero
   * no cambia ninguna cuenta. No se inventa un asiento de dos líneas iguales.
   */
  if (amountMinor === 0n) {
    await repository.markEventNoGlEffect(client, { tenantId: input.tenantId, eventId: event.id });
    await audit(
      client, input.tenantId, input.actorId, 'ACCOUNTING_EVENT_NO_GL_EFFECT',
      'accounting-event', event.id,
      {
        branchId: input.branchId, operationType: input.operationType,
        sourceType: input.sourceType, sourceId: input.sourceId
      }
    );
    return { posted: false, unmapped: false, noGlEffect: true, eventId: event.id };
  }
  return postFromComponents(client, event, { tenantId: input.tenantId, actorId: input.actorId });
}

/**
 * Resuelve los roles del evento con su reparto guardado y asienta, o lo deja
 * UNMAPPED con la lista de lo que falta. Vale tanto para el primer intento
 * como para la resolución desde la cola.
 */
async function postFromComponents(
  client: PoolClient,
  event: AccountingEventRow,
  input: { tenantId: string; actorId: string }
): Promise<RecordAccountingEventResult> {
  const components = await repository.eventComponents(client, input.tenantId, event.id);
  if (!event.controlRole && !components.length) {
    throw new Error(`ACCOUNTING_EVENT_WITHOUT_CONTROL_ROLE: ${event.id}`);
  }
  const missing: string[] = [];
  const lines: JournalLine[] = [];
  if (event.controlRole) {
    const control = await repository.resolveRole(client, {
      tenantId: input.tenantId, branchId: event.branchId,
      role: event.controlRole, currency: event.currency
    });
    if (!control) missing.push(event.controlRole);
    else lines.push({ accountId: control.accountId, direction: 'DEBIT', amount: event.amount, branchId: event.branchId });
  }
  for (const line of components) {
    // 140: el rol y el lado los fijó la base al guardar el reparto.
    const role = line.roleCode;
    // La cartera y los ingresos viven en la sucursal del préstamo, no en la
    // que cobró: cada componente resuelve su rol en su propia sucursal.
    const branchId = line.branchId ?? event.branchId;
    const account = await repository.resolveRole(client, {
      tenantId: input.tenantId, branchId, role, currency: event.currency
    });
    if (!account) {
      if (!missing.includes(role)) missing.push(role);
      continue;
    }
    lines.push({
      accountId: account.accountId, direction: line.direction, amount: line.amount, branchId,
      loanId: line.loanId
    });
  }
  if (missing.length) {
    return leaveUnmapped(client, event, { tenantId: input.tenantId, actorId: input.actorId, missing });
  }
  const { entryId } = await postEvent(client, event, {
    tenantId: input.tenantId,
    entryKind: 'POSTING',
    lines,
    actorId: input.actorId
  });
  return { posted: true, entryId, eventId: event.id };
}

/**
 * Reintenta un evento que quedó sin cuenta, con la misma identidad y el
 * mismo reparto que la primera vez. Lo usa la cola de "sin cuenta".
 */
export async function retryAccountingEvent(
  client: PoolClient,
  input: { tenantId: string; eventId: string; actorId: string }
): Promise<RecordAccountingEventResult> {
  const event = await repository.eventById(client, input.tenantId, input.eventId, true);
  if (!event) throw new Error(`ACCOUNTING_EVENT_NOT_FOUND: ${input.eventId}`);
  const done = settled(event);
  if (done) return done;
  if (event.controlRole || ACCOUNTING_ROLE_OPERATION_TYPES.includes(event.operationType)) {
    return postFromComponents(client, event, input);
  }
  const mapping = await repository.resolveMapping(client, {
    tenantId: input.tenantId,
    branchId: event.branchId,
    operationType: event.operationType,
    currency: event.currency
  });
  if (!mapping) {
    return leaveUnmapped(client, event, {
      tenantId: input.tenantId, actorId: input.actorId, missing: [event.operationType]
    });
  }
  const { entryId } = await postEvent(client, event, {
    tenantId: input.tenantId,
    entryKind: 'POSTING',
    lines: [
      { accountId: mapping.debitAccountId, direction: 'DEBIT', amount: event.amount, branchId: event.branchId },
      { accountId: mapping.creditAccountId, direction: 'CREDIT', amount: event.amount, branchId: event.branchId }
    ],
    actorId: input.actorId
  });
  return { posted: true, entryId, eventId: event.id };
}

export interface RecordAccountingCheckpointInput {
  tenantId: string;
  operationType: 'CASHIER_CLOSURE' | 'VAULT_CLOSURE';
  sourceType: string;
  sourceId: string;
  branchId: string;
  currency: string;
  amount: string;
  operationalDate: string;
  description: string;
  actorId: string;
}

/**
 * Deja constancia auditable de un cierre de caja o de bóveda. No mueve
 * dinero por sí mismo (el efectivo ya se contabilizó en cada movimiento de
 * la jornada o la custodia), así que no lleva cuentas, líneas ni evento.
 */
export async function recordAccountingCheckpoint(
  client: PoolClient,
  input: RecordAccountingCheckpointInput
): Promise<{ entryId: string }> {
  const amountMinor = moneyToMinor(input.amount);
  if (amountMinor < 0n) {
    throw new Error(
      `ACCOUNTING_AMOUNT_MUST_NOT_BE_NEGATIVE: ${input.operationType} ${input.sourceType}:${input.sourceId}`
    );
  }
  const amount = minorToMoneyText(amountMinor);
  const idempotencyKey = idempotencyKeyFor(
    input.operationType, input.sourceType, input.sourceId
  );
  const existing = await repository.entryByIdempotencyKey(
    client, input.tenantId, idempotencyKey
  );
  if (existing) return { entryId: existing.id };
  const period = await repository.periodForDate(
    client, input.tenantId, input.operationalDate
  );
  const entry = await repository.insertEntry(client, {
    tenantId: input.tenantId,
    branchId: input.branchId,
    entryKind: 'CHECKPOINT',
    operationType: input.operationType,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    currency: input.currency,
    operationalDate: input.operationalDate,
    periodId: period.id,
    amount,
    description: input.description,
    idempotencyKey,
    actorId: input.actorId
  });
  if (entry.inserted) {
    await audit(
      client, input.tenantId, input.actorId, 'ACCOUNTING_CHECKPOINT_RECORDED',
      'accounting-entry', entry.id,
      {
        branchId: input.branchId,
        operationType: input.operationType,
        sourceType: input.sourceType,
        sourceId: input.sourceId
      }
    );
  }
  return { entryId: entry.id };
}

export interface ReverseAccountingEventInput {
  tenantId: string;
  operationType: AccountingOperationType;
  /**
   * Tipos con los que pudo asentarse el hecho antes de que el método
   * decidiera la cuenta (118): un cobro bancario de 2026-08 está asentado como
   * LOAN_PAYMENT y su reverso tiene que encontrarlo con ese nombre.
   */
  legacyOperationTypes?: AccountingOperationType[];
  sourceType: string;
  sourceId: string;
  operationalDate: string;
  reason: string;
  actorId: string;
}

export type ReverseAccountingEventResult =
  | { reversed: true; reversalEntryId: string; reversalEventId: string }
  | { reversed: false; reason: 'NOT_POSTED' | 'ALREADY_REVERSED' | 'NO_GL_EFFECT' }
  /** El hecho esperaba cuenta y se anula antes de asentarse. */
  | { reversed: false; reason: 'CANCELED'; eventId: string };

/**
 * Reversa un hecho posteado con un evento y un asiento compensatorios en
 * sentido contrario, dentro de la misma transacción que revierte la
 * operación de origen, línea por línea (un cobro repartido se reversa con
 * el mismo reparto). El asiento original nunca se edita: pasa a REVERSED y
 * queda enlazado al compensatorio; el evento igual.
 *
 * Política de períodos (122): el reverso se asienta con la fecha operativa
 * del día en que se reversa (`input.operationalDate`), en el período abierto
 * de esa fecha. El asiento original conserva su fecha de negocio y su
 * período —cerrado o no— sin reescribirse: pasa a REVERSED y queda enlazado
 * al reverso (`reversal_of_entry_id`). Si el período de la fecha del reverso
 * no admite asientos, PostgreSQL lo rechaza (`ACCOUNTING_PERIOD_CLOSED`) y
 * la anulación del hecho de negocio no se confirma. Nunca se reabre un
 * período en silencio para reversar.
 *
 * Si la operación original estaba esperando cuenta (UNMAPPED), no hay asiento
 * que reversar pero sí un hecho que ya no debe asentarse nunca: pasa a
 * CANCELED y sale de la cola. Sin esto, resolver la cola más tarde asentaría
 * un cobro que ya fue anulado. Un hecho sin efecto en el mayor tampoco tiene
 * nada que reversar. Un hecho que nunca se registró (anterior a la
 * contabilidad) responde NOT_POSTED sin error.
 */
export async function reverseAccountingEvent(
  client: PoolClient,
  input: ReverseAccountingEventInput
): Promise<ReverseAccountingEventResult> {
  let original: AccountingEventRow | undefined;
  for (const operationType of [input.operationType, ...(input.legacyOperationTypes ?? [])]) {
    original = await repository.eventByKey(
      client, input.tenantId,
      idempotencyKeyFor(operationType, input.sourceType, input.sourceId),
      true
    );
    if (original) break;
  }
  if (!original) {
    return { reversed: false, reason: 'NOT_POSTED' };
  }
  if (original.status === 'REVERSED') {
    return { reversed: false, reason: 'ALREADY_REVERSED' };
  }
  if (original.status === 'NO_GL_EFFECT') {
    return { reversed: false, reason: 'NO_GL_EFFECT' };
  }
  if (original.status === 'CANCELED') {
    // 144: un hecho sustituido por la apertura ya está dentro del saldo de
    // apertura; deshacer su hecho de negocio sin asiento descuadraría el mayor.
    if (!original.journalEntryId && await repository.adoptionCovers(client, input.tenantId, original.currency, original.businessDate)) {
      throw {
        status: 409, code: 'ACCOUNTING_ADOPTION_SUPERSEDED_FACT',
        message: 'La operación es anterior a la apertura contable y su efecto ya está en los saldos de apertura: no se anula. Corrígela con una operación posterior.'
      };
    }
    return { reversed: false, reason: 'CANCELED', eventId: original.id };
  }
  if (!original.journalEntryId) {
    await repository.markEventCanceled(client, {
      tenantId: input.tenantId, eventId: original.id, actorId: input.actorId
    });
    await audit(
      client, input.tenantId, input.actorId, 'ACCOUNTING_EVENT_CANCELED',
      'accounting-event', original.id,
      {
        branchId: original.branchId, operationType: original.operationType,
        sourceType: input.sourceType, sourceId: input.sourceId, reason: input.reason
      }
    );
    return { reversed: false, reason: 'CANCELED', eventId: original.id };
  }
  const originalEntry = await repository.entryById(client, input.tenantId, original.journalEntryId);
  const originalLines = await repository.lines(client, input.tenantId, original.journalEntryId);
  const reversalKey = `REVERSAL:${original.journalEntryId}`;
  const reversal = await repository.upsertEvent(client, {
    tenantId: input.tenantId,
    branchId: original.branchId,
    operationType: original.operationType,
    sourceType: original.sourceType,
    sourceId: original.sourceId,
    businessDate: input.operationalDate,
    currency: original.currency,
    amount: original.amount,
    description: `Reverso de ${originalEntry.description}: ${input.reason}`,
    idempotencyKey: reversalKey,
    controlRole: original.controlRole,
    reversalOfEventId: original.id,
    actorId: input.actorId
  });
  if (reversal.status === 'POSTED' && reversal.journalEntryId) {
    return { reversed: true, reversalEntryId: reversal.journalEntryId, reversalEventId: reversal.id };
  }
  // 124: el reverso nace enlazado a su original (el enlace es inmutable) y
  // el original pasa a REVERSED solo por la función formal de la base.
  const { entryId } = await postEvent(client, reversal, {
    tenantId: input.tenantId,
    entryKind: 'POSTING',
    // 140: el reverso conserva las dimensiones de cada línea original.
    lines: originalLines.map((line) => ({
      accountId: line.accountId,
      direction: line.direction === 'DEBIT' ? 'CREDIT' : 'DEBIT',
      amount: line.amount,
      branchId: line.branchId,
      loanId: line.loanId,
      clientId: line.clientId,
      loanProductId: line.loanProductId,
      description: line.description
    })),
    actorId: input.actorId,
    reversalOfEntryId: original.journalEntryId
  });
  await repository.markReversed(client, {
    tenantId: input.tenantId,
    entryId: original.journalEntryId,
    reversedByEntryId: entryId
  });
  await repository.markEventReversed(client, {
    tenantId: input.tenantId,
    eventId: original.id,
    reversedByEventId: reversal.id
  });
  await audit(
    client, input.tenantId, input.actorId, 'ACCOUNTING_ENTRY_REVERSED',
    'accounting-entry', original.journalEntryId,
    {
      branchId: original.branchId,
      operationType: original.operationType,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      eventId: original.id,
      reversalEntryId: entryId,
      reversalEventId: reversal.id,
      reason: input.reason
    }
  );
  return { reversed: true, reversalEntryId: entryId, reversalEventId: reversal.id };
}

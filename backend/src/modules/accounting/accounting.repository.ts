import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';

export const accountingRepository = repository;

export type AccountingOperationType =
  | 'VAULT_FUNDING'
  | 'VAULT_WITHDRAWAL'
  | 'OFFICER_FUNDING'
  | 'CASHIER_FUNDING'
  | 'CASHIER_FUND_RETURN'
  | 'OFFICER_FUND_RETURN'
  | 'LOAN_PAYMENT'
  | 'LOAN_DISBURSEMENT'
  | 'CASH_INFLOW'
  | 'CASH_OUTFLOW'
  | 'CASH_TRANSFER'
  | 'OVERAGE'
  | 'SHORTAGE'
  | 'BANK_DEPOSIT'
  | 'BANK_WITHDRAWAL'
  /*
   * Desde la 118 cada hecho dice en qué manos ocurre y por qué medio.
   * SHORTAGE/OVERAGE son los de bóveda; el cajero y el oficial tienen los
   * suyos. LOAN_PAYMENT es el cobro en efectivo; LOAN_DISBURSEMENT el
   * desembolso bancario. Un cobro con tarjeta no tiene cuenta de compensación
   * en el plan por defecto: queda sin mapear hasta que el contable la ponga.
   */
  | 'CASHIER_SHORTAGE'
  | 'CASHIER_OVERAGE'
  | 'OFFICER_SHORTAGE'
  | 'OFFICER_OVERAGE'
  | 'LOAN_PAYMENT_BANK'
  | 'LOAN_PAYMENT_CARD'
  | 'LOAN_DISBURSEMENT_CASH'
  /*
   * 121: hechos de negocio que hasta entonces alteraban un subledger sin
   * contrapartida. LOAN_WORKOUT es el cambio neto de cartera al sustituir un
   * préstamo; PAYROLL_ACCRUAL el devengo de una nómina aprobada.
   */
  | 'LOAN_WORKOUT'
  | 'PAYROLL_ACCRUAL'
  /*
   * 124: el traslado de un préstamo entre sucursales mueve la cartera de la
   * sucursal anterior a la nueva; la reclasificación corrige un cobro
   * asentado antes de la 120 (interés, mora y cargos salen de la cartera).
   */
  | 'LOAN_BRANCH_TRANSFER'
  | 'LOAN_PAYMENT_RECLASSIFICATION'
  /*
   * 128: un traspaso tiene dos momentos. Al despacharse, el efectivo sale de
   * la custodia de origen hacia el tránsito; al recibirse, sale del tránsito
   * y entra en la de destino. Entre los dos, el mayor dice dónde está el
   * dinero en lugar de fingir que sigue en origen. `LEGACY_CASH_REGULARIZATION`
   * reconoce el efectivo de cobros anteriores al módulo de Caja como saldo
   * histórico en su propia cuenta.
   */
  | 'CASH_TRANSFER_DISPATCH'
  | 'CASH_TRANSFER_RECEIPT'
  | 'LEGACY_CASH_REGULARIZATION';

export type AccountingEntryOperationType = AccountingOperationType
  | 'CASHIER_CLOSURE' | 'VAULT_CLOSURE';

/**
 * Roles de cuenta (120): qué cuenta representa cada componente del reparto de
 * un cobro y cada medio de cobro. Sustituyen al par débito/crédito fijo para
 * los hechos que se asientan por reparto real.
 */
export type AccountingAccountRole =
  | 'LOAN_PRINCIPAL_RECEIVABLE'
  | 'INTEREST_INCOME'
  | 'LATE_FEE_INCOME'
  | 'OTHER_CHARGE_INCOME'
  | 'PAYMENT_CASH_CONTROL'
  | 'PAYMENT_BANK_CONTROL'
  | 'PAYMENT_CARD_CONTROL'
  /*
   * 121. Sin cuenta por defecto: la contrapartida de una capitalización o
   * de una condonación de capital en un workout, y las cuentas del devengo
   * de nómina, las decide el contable. Hasta entonces esos hechos quedan
   * UNMAPPED y visibles.
   */
  | 'WORKOUT_CAPITALIZATION'
  | 'WORKOUT_PRINCIPAL_WRITEDOWN'
  | 'PAYROLL_EXPENSE'
  | 'PAYROLL_NET_PAYABLE'
  | 'PAYROLL_DEDUCTIONS_PAYABLE'
  | 'EMPLOYEE_ADVANCES_RECEIVABLE'
  /*
   * 122: roles técnicos de la caja física, sembrados desde las cuentas que el
   * alta creó (1100, 1105, 1108). La conciliación de caja resuelve las
   * cuentas por aquí, nunca por un código fijo.
   */
  | 'VAULT_CASH_CONTROL'
  | 'CASHIER_CASH_CONTROL'
  | 'OFFICER_CASH_CONTROL'
  /*
   * 128: el efectivo despachado y todavía no recibido, y el saldo de los
   * cobros en efectivo anteriores al módulo de Caja una vez reconocido.
   */
  | 'CASH_IN_TRANSIT_CONTROL'
  | 'LEGACY_CASH_OPENING';

export const ACCOUNTING_ACCOUNT_ROLES: AccountingAccountRole[] = [
  'LOAN_PRINCIPAL_RECEIVABLE', 'INTEREST_INCOME', 'LATE_FEE_INCOME',
  'OTHER_CHARGE_INCOME', 'PAYMENT_CASH_CONTROL', 'PAYMENT_BANK_CONTROL',
  'PAYMENT_CARD_CONTROL', 'WORKOUT_CAPITALIZATION', 'WORKOUT_PRINCIPAL_WRITEDOWN',
  'PAYROLL_EXPENSE', 'PAYROLL_NET_PAYABLE', 'PAYROLL_DEDUCTIONS_PAYABLE',
  'EMPLOYEE_ADVANCES_RECEIVABLE', 'VAULT_CASH_CONTROL', 'CASHIER_CASH_CONTROL',
  'OFFICER_CASH_CONTROL', 'CASH_IN_TRANSIT_CONTROL', 'LEGACY_CASH_OPENING'
];

/**
 * Roles que existen en el vocabulario pero que hoy no pueden recibir cuenta
 * porque el hecho de negocio que los movería no está modelado. Asignarlos
 * produciría un mayor imposible (un activo que se acredita sin haberse
 * debitado nunca). Documentado como bloqueo de negocio.
 */
export const ACCOUNTING_BLOCKED_ROLES: Record<string, string> = {
  EMPLOYEE_ADVANCES_RECEIVABLE:
    'El otorgamiento de adelantos a empleados no pasa por caja ni banco: hasta que exista '
    + 'ese flujo, el descuento del adelanto se acredita al neto por pagar.'
};

/**
 * Componentes de un hecho. Los cinco primeros son el reparto real de un
 * cobro, tal como lo produce Pagos; el resto (121) describen el cambio de
 * cartera de un workout y el devengo de una nómina.
 */
export type AccountingComponent =
  | 'PRINCIPAL' | 'INTEREST' | 'LATE_FEE' | 'CHARGES' | 'OTHER'
  | 'PRINCIPAL_INCREASE' | 'CAPITALIZATION' | 'PRINCIPAL_DECREASE' | 'WRITEDOWN'
  | 'GROSS_EARNINGS' | 'NET_PAYABLE' | 'DEDUCTIONS_WITHHELD' | 'ADVANCE_RECOVERY'
  /*
   * 128: el lado que entrega el efectivo en cada tramo de un traspaso —la
   * bóveda, la caja o el libro del oficial— y el tránsito del que sale al
   * recibirse.
   */
  | 'VAULT_CASH_IN' | 'VAULT_CASH_OUT'
  | 'CASHIER_CASH_IN' | 'CASHIER_CASH_OUT'
  | 'OFFICER_CASH_IN' | 'OFFICER_CASH_OUT'
  | 'TRANSIT_CASH_IN' | 'TRANSIT_CASH_OUT'
  | 'LEGACY_CASH_IN';

/**
 * PENDING → UNMAPPED | POSTED | CANCELED | NO_GL_EFFECT; UNMAPPED → POSTED |
 * CANCELED; POSTED → REVERSED. CANCELED es un hecho anulado antes de
 * asentarse; NO_GL_EFFECT un hecho documentado que no cambia ninguna cuenta.
 */
export type AccountingEventStatus =
  | 'PENDING' | 'UNMAPPED' | 'READY' | 'POSTED' | 'REVERSED' | 'CANCELED' | 'NO_GL_EFFECT';

/** Los tipos de operación que sí requieren cuentas de débito y crédito. */
export const ACCOUNTING_POSTING_OPERATION_TYPES: AccountingOperationType[] = [
  'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
  'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT',
  'LOAN_DISBURSEMENT', 'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER',
  'OVERAGE', 'SHORTAGE', 'BANK_DEPOSIT', 'BANK_WITHDRAWAL',
  'CASHIER_SHORTAGE', 'CASHIER_OVERAGE', 'OFFICER_SHORTAGE', 'OFFICER_OVERAGE',
  'LOAN_PAYMENT_BANK', 'LOAN_PAYMENT_CARD', 'LOAN_DISBURSEMENT_CASH'
];

/** Hechos que se asientan por roles y componentes, sin mapeo por tipo. */
export const ACCOUNTING_ROLE_OPERATION_TYPES: AccountingOperationType[] = [
  'LOAN_WORKOUT', 'PAYROLL_ACCRUAL', 'LOAN_BRANCH_TRANSFER', 'LOAN_PAYMENT_RECLASSIFICATION',
  'CASH_TRANSFER_DISPATCH', 'CASH_TRANSFER_RECEIPT', 'LEGACY_CASH_REGULARIZATION'
];

/** Cierres: dejan constancia auditable sin mover dinero por sí mismos. */
export const ACCOUNTING_CHECKPOINT_OPERATION_TYPES = [
  'CASHIER_CLOSURE', 'VAULT_CLOSURE'
] as const;

// --- Catálogo de cuentas ----------------------------------------------------

export async function accounts(
  client: PoolClient,
  input: { tenantId: string; includeInactive?: boolean }
) {
  const result = await client.query(
    `SELECT id, code, name, account_type AS "accountType",
            normal_balance AS "normalBalance", description, is_active AS "isActive",
            allows_posting AS "allowsPosting", controlled_by AS "controlledBy",
            created_at AS "createdAt", updated_at AS "updatedAt"
     FROM accounting_chart_of_accounts
     WHERE tenant_id = $1
       AND ($2::boolean = true OR is_active = true)
     ORDER BY code`,
    [input.tenantId, input.includeInactive ?? false]
  );
  return result.rows;
}

export async function accountById(
  client: PoolClient,
  tenantId: string,
  accountId: string
) {
  const result = await client.query(
    `SELECT id, code, name, account_type AS "accountType",
            normal_balance AS "normalBalance", description, is_active AS "isActive",
            allows_posting AS "allowsPosting", controlled_by AS "controlledBy"
     FROM accounting_chart_of_accounts
     WHERE tenant_id = $1 AND id = $2`,
    [tenantId, accountId]
  );
  return result.rows[0];
}

export async function createAccount(
  client: PoolClient,
  input: {
    tenantId: string;
    code: string;
    name: string;
    accountType: string;
    normalBalance: string;
    description: string | null;
    actorId: string;
  }
) {
  const result = await client.query(
    `INSERT INTO accounting_chart_of_accounts (
       tenant_id, code, name, account_type, normal_balance, description, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7)
     RETURNING id, code, name, account_type AS "accountType",
               normal_balance AS "normalBalance", description, is_active AS "isActive"`,
    [
      input.tenantId, input.code, input.name, input.accountType,
      input.normalBalance, input.description, input.actorId
    ]
  );
  return result.rows[0];
}

export async function updateAccount(
  client: PoolClient,
  input: {
    tenantId: string;
    accountId: string;
    name: string;
    description: string | null;
    isActive: boolean;
  }
) {
  const result = await client.query(
    `UPDATE accounting_chart_of_accounts
     SET name = $3, description = $4, is_active = $5, updated_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2
     RETURNING id, code, name, account_type AS "accountType",
               normal_balance AS "normalBalance", description, is_active AS "isActive"`,
    [input.tenantId, input.accountId, input.name, input.description, input.isActive]
  );
  return result.rows[0];
}

/** ¿Algún mapeo o rol activo apunta a la cuenta? */
export async function accountInUse(client: PoolClient, tenantId: string, accountId: string) {
  const result = await client.query(
    `SELECT EXISTS (
       SELECT 1 FROM accounting_operation_mappings
        WHERE tenant_id = $1 AND status = 'ACTIVE'
          AND (debit_account_id = $2 OR credit_account_id = $2)
     ) OR EXISTS (
       SELECT 1 FROM accounting_account_roles
        WHERE tenant_id = $1 AND status = 'ACTIVE' AND account_id = $2
     ) AS "inUse"`,
    [tenantId, accountId]
  );
  return Boolean(result.rows[0]?.inUse);
}

// --- Períodos contables ------------------------------------------------------

export async function periods(client: PoolClient, tenantId: string) {
  const result = await client.query(
    /*
     * Todas las columnas van calificadas con el alias de la tabla.
     *
     * El JOIN con `users` trae un `id` propio, así que un `id` a secas deja de
     * ser único y PostgreSQL rechaza la consulta entera. La pantalla de
     * períodos se quedaba sin cargar por eso.
     */
    `SELECT period.id,
            period.period_start::text AS "periodStart",
            period.period_end::text AS "periodEnd",
            period.status,
            period.closed_by AS "closedByUserId",
            closer.name AS "closedBy",
            period.closed_at AS "closedAt",
            period.closed_reason AS "closedReason"
     FROM accounting_periods AS period
     LEFT JOIN users AS closer ON closer.id = period.closed_by
     WHERE period.tenant_id = $1
     ORDER BY period.period_start DESC`,
    [tenantId]
  );
  return result.rows;
}

/**
 * Resuelve el período mensual que contiene la fecha, creándolo abierto si
 * todavía no existe, y deja su fila bloqueada hasta el final de la
 * transacción (124): así un cierre en curso y un hecho nuevo se serializan.
 * La función de la base es SECURITY DEFINER porque en producción el rol de
 * la aplicación no tiene UPDATE sobre los períodos.
 */
export async function periodForDate(
  client: PoolClient,
  tenantId: string,
  operationalDate: string
) {
  const result = await client.query(
    `SELECT period_id AS id, period_status AS status,
            starts_on::text AS "periodStart", ends_on::text AS "periodEnd"
     FROM accounting_period_for_date_124($1, $2::date)`,
    [tenantId, operationalDate]
  );
  return result.rows[0] as { id: string; status: string; periodStart: string; periodEnd: string };
}

export async function periodById(
  client: PoolClient,
  tenantId: string,
  periodId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT id, period_start::text AS "periodStart", period_end::text AS "periodEnd", status
     FROM accounting_periods
     WHERE tenant_id = $1 AND id = $2
     ${lock ? 'FOR UPDATE' : ''}`,
    [tenantId, periodId]
  );
  return result.rows[0];
}

/**
 * Cierre formal (124): la función de la base bloquea la fila del período,
 * calcula los bloqueadores para TODA la empresa (sin depender del alcance de
 * sucursal del solicitante) y solo sin bloqueadores pasa por CLOSING a
 * CLOSED dejando su rastro. Con bloqueadores no cambia nada y los devuelve.
 * No acepta un preflight enviado por el cliente: lo recalcula ella.
 */
export async function closePeriodInDatabase(
  client: PoolClient,
  input: { tenantId: string; periodId: string; actorId: string; reason: string }
) {
  const result = await client.query(
    `SELECT accounting_period_close_124($1, $2, $3, $4) AS result`,
    [input.tenantId, input.periodId, input.actorId, input.reason]
  );
  return result.rows[0].result as {
    closed: boolean; status: string; blockers: Array<{ code: string; count: number; sample: string[] }>;
  };
}

/** Reapertura formal (124): solo desde CLOSED, con motivo y rastro. */
export async function reopenPeriodInDatabase(
  client: PoolClient,
  input: { tenantId: string; periodId: string; actorId: string; reason: string }
) {
  const result = await client.query(
    `SELECT accounting_period_reopen_124($1, $2, $3, $4) AS status`,
    [input.tenantId, input.periodId, input.actorId, input.reason]
  );
  return result.rows[0] as { status: string };
}

export async function periodTransitions(client: PoolClient, tenantId: string, periodId: string) {
  const result = await client.query(
    `SELECT transition.id, transition.previous_status AS "previousStatus",
            transition.next_status AS "nextStatus", transition.actor_id AS "actorId",
            actor.name AS "actorName", transition.reason, transition.preflight,
            transition.created_at AS "createdAt"
     FROM accounting_period_transitions AS transition
     LEFT JOIN users AS actor ON actor.id = transition.actor_id
     WHERE transition.tenant_id = $1 AND transition.period_id = $2
     ORDER BY transition.created_at DESC`,
    [tenantId, periodId]
  );
  return result.rows;
}

/**
 * Lo que impide cerrar un período, calculado por la base para toda la
 * empresa (124): la misma función que ejecuta el cierre. La pantalla solo
 * lo muestra.
 */
export async function periodBlockers(
  client: PoolClient,
  input: { tenantId: string; periodId: string }
) {
  const result = await client.query(
    `SELECT accounting_period_blockers_124($1, $2) AS blockers`,
    [input.tenantId, input.periodId]
  );
  return result.rows[0].blockers as Array<{ code: string; count: number; sample: string[] }>;
}

// --- Mapeo de operaciones a cuentas -----------------------------------------

/**
 * Resuelve la fila de mapeo más específica (sucursal exacta antes que
 * "todas las sucursales") para un tipo de operación, moneda y sucursal.
 * Devuelve undefined cuando el tenant no configuró esa combinación.
 */
export async function resolveMapping(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    operationType: AccountingOperationType;
    currency: string;
  }
) {
  const result = await client.query(
    `SELECT mapping.id, mapping.debit_account_id AS "debitAccountId",
            mapping.credit_account_id AS "creditAccountId"
     FROM accounting_operation_mappings AS mapping
     JOIN accounting_chart_of_accounts AS debit_account
       ON debit_account.tenant_id = mapping.tenant_id
      AND debit_account.id = mapping.debit_account_id
     JOIN accounting_chart_of_accounts AS credit_account
       ON credit_account.tenant_id = mapping.tenant_id
      AND credit_account.id = mapping.credit_account_id
     WHERE mapping.tenant_id = $1
       AND (mapping.branch_id = $2 OR mapping.branch_id IS NULL)
       AND mapping.operation_type = $3
       AND mapping.currency = $4
       AND mapping.status = 'ACTIVE'
       AND debit_account.is_active AND debit_account.allows_posting
       AND credit_account.is_active AND credit_account.allows_posting
     ORDER BY (mapping.branch_id IS NOT NULL) DESC
     LIMIT 1`,
    [input.tenantId, input.branchId, input.operationType, input.currency]
  );
  return result.rows[0] as
    { id: string; debitAccountId: string; creditAccountId: string } | undefined;
}

export async function mappings(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT mapping.id, mapping.branch_id AS "branchId", branch.name AS "branchName",
            mapping.operation_type AS "operationType", mapping.currency,
            mapping.debit_account_id AS "debitAccountId",
            debit_account.code AS "debitAccountCode", debit_account.name AS "debitAccountName",
            mapping.credit_account_id AS "creditAccountId",
            credit_account.code AS "creditAccountCode", credit_account.name AS "creditAccountName",
            mapping.status, mapping.change_reason AS "changeReason",
            mapping.created_at AS "createdAt"
     FROM accounting_operation_mappings AS mapping
     LEFT JOIN branches AS branch
       ON branch.tenant_id = mapping.tenant_id AND branch.id = mapping.branch_id
     JOIN accounting_chart_of_accounts AS debit_account
       ON debit_account.tenant_id = mapping.tenant_id
      AND debit_account.id = mapping.debit_account_id
     JOIN accounting_chart_of_accounts AS credit_account
       ON credit_account.tenant_id = mapping.tenant_id
      AND credit_account.id = mapping.credit_account_id
     WHERE mapping.tenant_id = $1
     ORDER BY mapping.status = 'ACTIVE' DESC, mapping.operation_type, mapping.currency`,
    [tenantId]
  );
  return result.rows;
}

/**
 * Guardar una fila retira la vigente de la misma combinación y crea la
 * nueva: el historial de mapeos se conserva, igual que las políticas de
 * tolerancia de diferencias.
 */
export async function saveMapping(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    operationType: AccountingOperationType;
    currency: string;
    debitAccountId: string;
    creditAccountId: string;
    changeReason: string;
    actorId: string;
  }
) {
  await client.query(
    `UPDATE accounting_operation_mappings
     SET status = 'INACTIVE', disabled_by = $5, disabled_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND status = 'ACTIVE' AND operation_type = $3 AND currency = $4
       AND branch_id IS NOT DISTINCT FROM $2`,
    [input.tenantId, input.branchId, input.operationType, input.currency, input.actorId]
  );
  const result = await client.query(
    `INSERT INTO accounting_operation_mappings (
       tenant_id, branch_id, operation_type, currency, debit_account_id,
       credit_account_id, status, change_reason, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,'ACTIVE',$7,$8)
     RETURNING id, branch_id AS "branchId", operation_type AS "operationType",
               currency, debit_account_id AS "debitAccountId",
               credit_account_id AS "creditAccountId", status`,
    [
      input.tenantId, input.branchId, input.operationType, input.currency,
      input.debitAccountId, input.creditAccountId, input.changeReason, input.actorId
    ]
  );
  return result.rows[0];
}


// --- Roles de cuenta (120) --------------------------------------------------
/**
 * Resuelve la cuenta de un rol: sucursal exacta antes que "todas". Solo
 * cuentas activas y posteables cuentan; una inactiva equivale a no tener rol.
 */
export async function resolveRole(
  client: PoolClient,
  input: { tenantId: string; branchId: string; role: AccountingAccountRole; currency: string }
) {
  const result = await client.query(
    `SELECT role.account_id AS "accountId", account.code AS "accountCode"
     FROM accounting_account_roles AS role
     JOIN accounting_chart_of_accounts AS account
       ON account.tenant_id = role.tenant_id AND account.id = role.account_id
     WHERE role.tenant_id = $1
       AND (role.branch_id = $2 OR role.branch_id IS NULL)
       AND role.role_code = $3
       AND role.currency = $4
       AND role.status = 'ACTIVE'
       AND account.is_active AND account.allows_posting
     ORDER BY (role.branch_id IS NOT NULL) DESC
     LIMIT 1`,
    [input.tenantId, input.branchId, input.role, input.currency]
  );
  return result.rows[0] as { accountId: string; accountCode: string } | undefined;
}

export async function accountRoles(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT role.id, role.branch_id AS "branchId", branch.name AS "branchName",
            role.role_code AS "roleCode", role.currency,
            role.account_id AS "accountId", account.code AS "accountCode",
            account.name AS "accountName", role.status,
            role.change_reason AS "changeReason", role.created_at AS "createdAt"
     FROM accounting_account_roles AS role
     LEFT JOIN branches AS branch
       ON branch.tenant_id = role.tenant_id AND branch.id = role.branch_id
     JOIN accounting_chart_of_accounts AS account
       ON account.tenant_id = role.tenant_id AND account.id = role.account_id
     WHERE role.tenant_id = $1
     ORDER BY role.status = 'ACTIVE' DESC, role.role_code, role.currency`,
    [tenantId]
  );
  return result.rows;
}

/** Igual que los mapeos: retira el vigente y crea el nuevo; el historial queda. */
export async function saveAccountRole(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    role: AccountingAccountRole;
    currency: string;
    accountId: string;
    changeReason: string;
    actorId: string;
  }
) {
  await client.query(
    `UPDATE accounting_account_roles
     SET status = 'INACTIVE', disabled_by = $5, disabled_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND status = 'ACTIVE' AND role_code = $3 AND currency = $4
       AND branch_id IS NOT DISTINCT FROM $2`,
    [input.tenantId, input.branchId, input.role, input.currency, input.actorId]
  );
  const result = await client.query(
    `INSERT INTO accounting_account_roles (
       tenant_id, branch_id, role_code, currency, account_id, change_reason, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7)
     RETURNING id, branch_id AS "branchId", role_code AS "roleCode", currency,
               account_id AS "accountId", status`,
    [
      input.tenantId, input.branchId, input.role, input.currency,
      input.accountId, input.changeReason, input.actorId
    ]
  );
  return result.rows[0];
}

// --- Hechos contables (120) --------------------------------------------------
export interface AccountingEventRow {
  id: string;
  branchId: string;
  operationType: AccountingOperationType;
  sourceType: string;
  sourceId: string;
  businessDate: string;
  currency: string;
  amount: string;
  description: string;
  status: AccountingEventStatus;
  idempotencyKey: string;
  controlRole: AccountingAccountRole | null;
  journalEntryId: string | null;
  unmappedOperationId: string | null;
  reversalOfEventId: string | null;
  reversedByEventId: string | null;
}

const EVENT_COLUMNS = `
       id, branch_id AS "branchId", operation_type AS "operationType",
       source_type AS "sourceType", source_id AS "sourceId",
       business_date::text AS "businessDate", currency, amount::text AS "amount",
       description, status, idempotency_key AS "idempotencyKey",
       control_role AS "controlRole", journal_entry_id AS "journalEntryId",
       unmapped_operation_id AS "unmappedOperationId",
       reversal_of_event_id AS "reversalOfEventId",
       reversed_by_event_id AS "reversedByEventId"`;

/**
 * Crea el hecho contable si no existe. Una fila vacía en el INSERT significa
 * que ya existía (reintento, replay, resolución posterior): se devuelve el
 * existente, bloqueado, para que el llamador continúe desde su estado.
 */
export async function upsertEvent(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    operationType: AccountingOperationType;
    sourceType: string;
    sourceId: string;
    businessDate: string;
    currency: string;
    amount: string;
    description: string;
    idempotencyKey: string;
    controlRole: AccountingAccountRole | null;
    reversalOfEventId: string | null;
    actorId: string;
  }
): Promise<AccountingEventRow & { inserted: boolean }> {
  const inserted = await client.query(
    `INSERT INTO accounting_events (
       tenant_id, branch_id, operation_type, source_type, source_id, business_date,
       currency, amount, description, status, idempotency_key, control_role,
       reversal_of_event_id, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6::date,$7,$8,$9,'PENDING',$10,$11,$12,$13)
     ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
     RETURNING ${EVENT_COLUMNS}`,
    [
      input.tenantId, input.branchId, input.operationType, input.sourceType,
      input.sourceId, input.businessDate, input.currency, input.amount,
      input.description, input.idempotencyKey, input.controlRole,
      input.reversalOfEventId, input.actorId
    ]
  );
  if (inserted.rowCount) {
    return { ...(inserted.rows[0] as AccountingEventRow), inserted: true };
  }
  const existing = await client.query(
    `SELECT ${EVENT_COLUMNS} FROM accounting_events
     WHERE tenant_id = $1 AND idempotency_key = $2
     FOR UPDATE`,
    [input.tenantId, input.idempotencyKey]
  );
  return { ...(existing.rows[0] as AccountingEventRow), inserted: false };
}

export async function eventByKey(
  client: PoolClient,
  tenantId: string,
  idempotencyKey: string,
  lock = false
) {
  const result = await client.query(
    `SELECT ${EVENT_COLUMNS} FROM accounting_events
     WHERE tenant_id = $1 AND idempotency_key = $2
     ${lock ? 'FOR UPDATE' : ''}`,
    [tenantId, idempotencyKey]
  );
  return result.rows[0] as AccountingEventRow | undefined;
}

export async function eventById(
  client: PoolClient,
  tenantId: string,
  eventId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT ${EVENT_COLUMNS} FROM accounting_events
     WHERE tenant_id = $1 AND id = $2
     ${lock ? 'FOR UPDATE' : ''}`,
    [tenantId, eventId]
  );
  return result.rows[0] as AccountingEventRow | undefined;
}

export async function insertEventComponents(
  client: PoolClient,
  input: {
    tenantId: string;
    eventId: string;
    components: { component: AccountingComponent; amount: string; branchId?: string | null }[];
  }
) {
  for (const line of input.components) {
    await client.query(
      `INSERT INTO accounting_event_components (tenant_id, event_id, component, amount, branch_id)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (tenant_id, event_id, component) DO NOTHING`,
      [input.tenantId, input.eventId, line.component, line.amount, line.branchId ?? null]
    );
  }
}

export async function eventComponents(client: PoolClient, tenantId: string, eventId: string) {
  const result = await client.query(
    `SELECT component, amount::text AS "amount", branch_id AS "branchId"
     FROM accounting_event_components
     WHERE tenant_id = $1 AND event_id = $2
     ORDER BY component`,
    [tenantId, eventId]
  );
  return result.rows as { component: AccountingComponent; amount: string; branchId: string | null }[];
}

export async function markEventUnmapped(
  client: PoolClient,
  input: { tenantId: string; eventId: string; unmappedOperationId: string | null }
) {
  await client.query(
    `UPDATE accounting_events
     SET status = 'UNMAPPED',
         unmapped_operation_id = coalesce($3, unmapped_operation_id)
     WHERE tenant_id = $1 AND id = $2 AND status IN ('PENDING', 'READY', 'UNMAPPED')`,
    [input.tenantId, input.eventId, input.unmappedOperationId]
  );
}

export async function markEventPosted(
  client: PoolClient,
  input: { tenantId: string; eventId: string; entryId: string }
) {
  const result = await client.query(
    `UPDATE accounting_events
     SET status = 'POSTED', journal_entry_id = $3, posted_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2 AND status IN ('PENDING', 'READY', 'UNMAPPED')
     RETURNING id`,
    [input.tenantId, input.eventId, input.entryId]
  );
  return result.rows[0];
}

export async function markEventReversed(
  client: PoolClient,
  input: { tenantId: string; eventId: string; reversedByEventId: string }
) {
  const result = await client.query(
    `UPDATE accounting_events
     SET status = 'REVERSED', reversed_by_event_id = $3, reversed_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2 AND status = 'POSTED'
     RETURNING id`,
    [input.tenantId, input.eventId, input.reversedByEventId]
  );
  return result.rows[0];
}

/** Un hecho anulado antes de asentarse: cierra su pendiente en la cola. */
export async function markEventCanceled(
  client: PoolClient,
  input: { tenantId: string; eventId: string; actorId: string }
) {
  const result = await client.query(
    `UPDATE accounting_events
     SET status = 'CANCELED'
     WHERE tenant_id = $1 AND id = $2 AND status IN ('PENDING', 'READY', 'UNMAPPED')
     RETURNING id, unmapped_operation_id AS "unmappedOperationId"`,
    [input.tenantId, input.eventId]
  );
  const event = result.rows[0] as { id: string; unmappedOperationId: string | null } | undefined;
  if (event) {
    await client.query(
      `UPDATE accounting_unmapped_operations
       SET status = 'CANCELED', resolved_by = $3, resolved_at = CURRENT_TIMESTAMP
       WHERE tenant_id = $1 AND event_id = $2 AND status = 'PENDING'`,
      [input.tenantId, event.id, input.actorId]
    );
  }
  return event;
}

/** Un hecho documentado que no cambia ninguna cuenta (importe cero). */
export async function markEventNoGlEffect(
  client: PoolClient,
  input: { tenantId: string; eventId: string }
) {
  const result = await client.query(
    `UPDATE accounting_events
     SET status = 'NO_GL_EFFECT'
     WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING' AND amount = 0
     RETURNING id`,
    [input.tenantId, input.eventId]
  );
  return result.rows[0];
}

export async function events(
  client: PoolClient,
  input: { tenantId: string; branchId: string | null; status?: string; sourceType?: string; from?: string; to?: string }
) {
  const result = await client.query(
    `SELECT ${EVENT_COLUMNS}, created_at AS "createdAt", posted_at AS "postedAt",
            reversed_at AS "reversedAt"
     FROM accounting_events
     WHERE tenant_id = $1
       AND ($2::uuid IS NULL OR branch_id = $2)
       AND ($3::varchar IS NULL OR status = $3)
       AND ($4::varchar IS NULL OR source_type = $4)
       AND ($5::date IS NULL OR business_date >= $5)
       AND ($6::date IS NULL OR business_date <= $6)
     ORDER BY business_date DESC, created_at DESC
     LIMIT 500`,
    [input.tenantId, input.branchId, input.status ?? null, input.sourceType ?? null,
      input.from ?? null, input.to ?? null]
  );
  return result.rows;
}

// --- Asientos ----------------------------------------------------------------

const ENTRY_COLUMNS = `
       entry.id, entry.branch_id AS "branchId", branch.name AS "branchName",
       entry.entry_kind AS "entryKind", entry.operation_type AS "operationType",
       entry.source_type AS "sourceType", entry.source_id AS "sourceId",
       entry.currency, entry.operational_date::text AS "operationalDate",
       entry.period_id AS "periodId", entry.amount::text AS "amount",
       entry.description, entry.status, entry.idempotency_key AS "idempotencyKey",
       entry.reversal_of_entry_id AS "reversalOfEntryId",
       entry.reversed_by_entry_id AS "reversedByEntryId",
       entry.export_batch_id AS "exportBatchId", entry.exported_at AS "exportedAt",
       entry.created_by AS "createdByUserId", creator.name AS "createdBy",
       entry.created_at AS "createdAt"`;

const ENTRY_JOINS = `
     FROM accounting_journal_entries AS entry
     JOIN branches AS branch
       ON branch.tenant_id = entry.tenant_id AND branch.id = entry.branch_id
     JOIN users AS creator ON creator.id = entry.created_by`;

export async function entries(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    operationType?: string;
    status?: string;
    sourceType?: string;
    from?: string;
    to?: string;
  }
) {
  const result = await client.query(
    `SELECT ${ENTRY_COLUMNS}
     ${ENTRY_JOINS}
     WHERE entry.tenant_id = $1
       AND ($2::uuid IS NULL OR entry.branch_id = $2)
       AND ($3::varchar IS NULL OR entry.operation_type = $3)
       AND ($4::varchar IS NULL OR entry.status = $4)
       AND ($5::varchar IS NULL OR entry.source_type = $5)
       AND ($6::date IS NULL OR entry.operational_date >= $6::date)
       AND ($7::date IS NULL OR entry.operational_date <= $7::date)
     ORDER BY entry.operational_date DESC, entry.created_at DESC
     LIMIT 500`,
    [
      input.tenantId, input.branchId, input.operationType ?? null,
      input.status ?? null, input.sourceType ?? null, input.from ?? null,
      input.to ?? null
    ]
  );
  return result.rows;
}

export async function entryDetail(
  client: PoolClient,
  tenantId: string,
  entryId: string
) {
  const result = await client.query(
    `SELECT ${ENTRY_COLUMNS}
     ${ENTRY_JOINS}
     WHERE entry.tenant_id = $1 AND entry.id = $2`,
    [tenantId, entryId]
  );
  return result.rows[0];
}

export async function entryByIdempotencyKey(
  client: PoolClient,
  tenantId: string,
  idempotencyKey: string,
  lock = false
) {
  const result = await client.query(
    `SELECT * FROM accounting_journal_entries
     WHERE tenant_id = $1 AND idempotency_key = $2
     ${lock ? 'FOR UPDATE' : ''}`,
    [tenantId, idempotencyKey]
  );
  return result.rows[0];
}

export async function entryById(
  client: PoolClient,
  tenantId: string,
  entryId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT * FROM accounting_journal_entries
     WHERE tenant_id = $1 AND id = $2
     ${lock ? 'FOR UPDATE' : ''}`,
    [tenantId, entryId]
  );
  return result.rows[0];
}

export async function insertEntry(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    entryKind: 'POSTING' | 'CHECKPOINT';
    operationType: AccountingEntryOperationType;
    sourceType: string;
    sourceId: string;
    currency: string;
    operationalDate: string;
    periodId: string;
    amount: string;
    description: string;
    idempotencyKey: string;
    actorId: string;
    /** Hecho contable del que nace el asiento; los checkpoints no lo llevan. */
    eventId?: string | null;
    /** Asiento que este reversa (124): nace enlazado, el enlace no cambia. */
    reversalOfEntryId?: string | null;
  }
) {
  // DO NOTHING (no DO UPDATE) para que una fila vacía indique sin ambigüedad
  // que el asiento ya existía: así el servicio sabe que no debe insertar las
  // líneas otra vez en una repetición idempotente.
  const result = await client.query(
    `INSERT INTO accounting_journal_entries (
       tenant_id, branch_id, entry_kind, operation_type, source_type,
       source_id, currency, operational_date, period_id, amount, description,
       idempotency_key, created_by, event_id, reversal_of_entry_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date,$9,$10,$11,$12,$13,$14,$15)
     ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
     RETURNING id, operation_type AS "operationType",
               source_type AS "sourceType", source_id AS "sourceId",
               branch_id AS "branchId", currency, amount::text AS "amount",
               description, status, entry_kind AS "entryKind"`,
    [
      input.tenantId, input.branchId, input.entryKind, input.operationType,
      input.sourceType, input.sourceId, input.currency, input.operationalDate,
      input.periodId, input.amount, input.description, input.idempotencyKey,
      input.actorId, input.eventId ?? null, input.reversalOfEntryId ?? null
    ]
  );
  if (result.rowCount) {
    return { ...result.rows[0], inserted: true } as EntryInsertResult;
  }
  const existing = await client.query(
    `SELECT id, operation_type AS "operationType", source_type AS "sourceType",
            source_id AS "sourceId", branch_id AS "branchId", currency,
            amount::text AS "amount", description, status,
            entry_kind AS "entryKind"
     FROM accounting_journal_entries
     WHERE tenant_id = $1 AND idempotency_key = $2`,
    [input.tenantId, input.idempotencyKey]
  );
  return { ...existing.rows[0], inserted: false } as EntryInsertResult;
}

export type EntryInsertResult = {
  id: string;
  inserted: boolean;
  operationType: string;
  sourceType: string;
  sourceId: string;
  branchId: string;
  currency: string;
  amount: string;
  description: string;
  status: string;
  entryKind: string;
};

export async function insertLine(
  client: PoolClient,
  input: {
    tenantId: string;
    entryId: string;
    accountId: string;
    direction: 'DEBIT' | 'CREDIT';
    amount: string;
    /** Sucursal de la línea (122): dónde está lo que la línea representa. */
    branchId: string;
  }
) {
  await client.query(
    `INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [input.tenantId, input.entryId, input.accountId, input.direction, input.amount, input.branchId]
  );
}

export async function lines(client: PoolClient, tenantId: string, entryId: string) {
  const result = await client.query(
    `SELECT line.account_id AS "accountId", account.code AS "accountCode",
            account.name AS "accountName", line.direction, line.amount::text AS "amount",
            line.branch_id AS "branchId", branch.name AS "branchName"
     FROM accounting_journal_lines AS line
     JOIN accounting_chart_of_accounts AS account
       ON account.tenant_id = line.tenant_id AND account.id = line.account_id
     LEFT JOIN branches AS branch ON branch.tenant_id = line.tenant_id AND branch.id = line.branch_id
     WHERE line.tenant_id = $1 AND line.entry_id = $2
     ORDER BY line.direction DESC, account.code`,
    [tenantId, entryId]
  );
  return result.rows;
}

/**
 * El original pasa a REVERSED con su reverso enlazado por el flujo formal de
 * la base (124): la guarda del asiento no admite ese cambio de estado por
 * ningún otro camino.
 */
export async function markReversed(
  client: PoolClient,
  input: { tenantId: string; entryId: string; reversedByEntryId: string }
) {
  const result = await client.query(
    `SELECT accounting_entry_mark_reversed_124($1, $2, $3) AS id`,
    [input.tenantId, input.entryId, input.reversedByEntryId]
  );
  return result.rows[0];
}

// --- Operaciones sin cuenta configurada -------------------------------------

export async function insertUnmapped(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    operationType: AccountingOperationType;
    sourceType: string;
    sourceId: string;
    currency: string;
    amount: string;
    operationalDate: string;
    description: string;
    eventId?: string | null;
  }
) {
  const result = await client.query(
    `INSERT INTO accounting_unmapped_operations (
       tenant_id, branch_id, operation_type, source_type, source_id, currency,
       amount, operational_date, description, event_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date,$9,$10)
     ON CONFLICT (tenant_id, source_type, source_id, operation_type) DO NOTHING
     RETURNING id`,
    [
      input.tenantId, input.branchId, input.operationType, input.sourceType,
      input.sourceId, input.currency, input.amount, input.operationalDate,
      input.description, input.eventId ?? null
    ]
  );
  if (result.rows[0]) return result.rows[0];
  // Ya existía (reintento): se devuelve la pendiente y se le ata el evento si
  // todavía no lo tenía.
  const existing = await client.query(
    `UPDATE accounting_unmapped_operations
     SET event_id = coalesce(event_id, $5)
     WHERE tenant_id = $1 AND source_type = $2 AND source_id = $3 AND operation_type = $4
     RETURNING id`,
    [input.tenantId, input.sourceType, input.sourceId, input.operationType, input.eventId ?? null]
  );
  return existing.rows[0];
}

export async function unmappedOperations(
  client: PoolClient,
  input: { tenantId: string; branchId: string | null; status?: string }
) {
  const result = await client.query(
    `SELECT unmapped.id, unmapped.branch_id AS "branchId", branch.name AS "branchName",
            unmapped.operation_type AS "operationType", unmapped.source_type AS "sourceType",
            unmapped.source_id AS "sourceId", unmapped.currency,
            unmapped.amount::text AS "amount",
            unmapped.operational_date::text AS "operationalDate",
            unmapped.description, unmapped.status,
            unmapped.resolved_entry_id AS "resolvedEntryId",
            unmapped.event_id AS "eventId",
            unmapped.created_at AS "createdAt"
     FROM accounting_unmapped_operations AS unmapped
     JOIN branches AS branch
       ON branch.tenant_id = unmapped.tenant_id AND branch.id = unmapped.branch_id
     WHERE unmapped.tenant_id = $1
       AND ($2::uuid IS NULL OR unmapped.branch_id = $2)
       AND ($3::varchar IS NULL OR unmapped.status = $3)
     ORDER BY unmapped.status = 'PENDING' DESC, unmapped.created_at DESC
     LIMIT 500`,
    [input.tenantId, input.branchId, input.status ?? null]
  );
  return result.rows;
}

export async function unmappedById(
  client: PoolClient,
  tenantId: string,
  unmappedId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT * FROM accounting_unmapped_operations
     WHERE tenant_id = $1 AND id = $2
     ${lock ? 'FOR UPDATE' : ''}`,
    [tenantId, unmappedId]
  );
  return result.rows[0];
}

export async function resolveUnmapped(
  client: PoolClient,
  input: { tenantId: string; unmappedId: string; resolvedEntryId: string; actorId: string }
) {
  const result = await client.query(
    `UPDATE accounting_unmapped_operations
     SET status = 'RESOLVED', resolved_entry_id = $3, resolved_by = $4,
         resolved_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING'
     RETURNING id`,
    [input.tenantId, input.unmappedId, input.resolvedEntryId, input.actorId]
  );
  return result.rows[0];
}

// --- Reportes: sin contabilizar, conciliación, agregados --------------------

/**
 * Operaciones sin contabilizar: desde la 121 es la cobertura de hechos
 * (`accountingCoverage`), que compara cada hecho de negocio contabilizable
 * con su evento en vez de mirar tres tablas sueltas. Se conserva el nombre
 * porque es lo que consume la pantalla de Contabilidad.
 */
export async function unaccountedOperations(
  client: PoolClient,
  input: { tenantId: string; from: string; to: string }
) {
  return accountingCoverage(client, input);
}

/**
 * Cobertura de hechos (121): la autoridad es HECHO DE NEGOCIO ↔ EVENTO.
 *
 * Cada hecho financiero que altera un subledger y que el sistema declara
 * contabilizable aparece aquí con el estado que su evento debe tener. Un
 * hecho sin evento, o con un evento en un estado que no corresponde a su
 * estado de negocio (un cobro anulado cuyo evento sigue POSTED), es un
 * huérfano: nunca debería aparecer si cada módulo llama al motor contable, y
 * esta lista es la prueba de que no quedó ningún camino sin conectar.
 *
 * Los hechos físicos que ya están cubiertos por otro hecho no se listan dos
 * veces: el movimiento de caja de un desembolso lo cubre el desembolso; el
 * movimiento de bóveda de un traspaso, el traspaso; el compensatorio de una
 * diferencia, la diferencia.
 */
export async function accountingCoverage(
  client: PoolClient,
  input: { tenantId: string; from: string; to: string }
) {
  const result = await client.query(
    `WITH hechos AS (
       SELECT 'payment'::text AS source_type, pago.id AS source_id, pago.status::text AS business_status,
              pago.collection_branch_id AS branch_id, pago.currency, pago.amount,
              pago.operational_date,
              CASE WHEN pago.status = 'CONFIRMED' THEN ARRAY['POSTED', 'UNMAPPED']::text[]
                   ELSE ARRAY['REVERSED', 'CANCELED']::text[] END AS expected,
              (pago.status = 'CONFIRMED') AS event_required
         FROM payments pago
        WHERE pago.tenant_id = $1 AND pago.status IN ('CONFIRMED', 'VOIDED')
          AND pago.operational_date BETWEEN $2::date AND $3::date
       UNION ALL
       SELECT 'loan_disbursement', desembolso.id, desembolso.status::text,
              coalesce(desembolso.branch_id, prestamo.servicing_branch_id),
              coalesce(desembolso.currency, prestamo.currency),
              coalesce(desembolso.amount, prestamo.principal), desembolso.operational_date,
              CASE WHEN desembolso.status = 'CONFIRMED' THEN ARRAY['POSTED', 'UNMAPPED']
                   ELSE ARRAY['REVERSED', 'CANCELED'] END,
              (desembolso.status = 'CONFIRMED')
         FROM loan_disbursements desembolso
         JOIN loans prestamo ON prestamo.tenant_id = desembolso.tenant_id AND prestamo.id = desembolso.loan_id
        WHERE desembolso.tenant_id = $1 AND desembolso.origin = 'REAL_DISBURSEMENT'
          AND desembolso.operational_date BETWEEN $2::date AND $3::date
       UNION ALL
       SELECT 'loan_workout', workout.id, workout.status::text,
              resultante.servicing_branch_id, resultante.currency, resultante.principal,
              coalesce(resultante.disbursement_date, workout.applied_at::date),
              ARRAY['POSTED', 'UNMAPPED', 'NO_GL_EFFECT'], true
         FROM loan_workouts workout
         JOIN loans resultante ON resultante.tenant_id = workout.tenant_id AND resultante.id = workout.resulting_loan_id
        WHERE workout.tenant_id = $1 AND workout.status = 'APPLIED'
          AND coalesce(resultante.disbursement_date, workout.applied_at::date) BETWEEN $2::date AND $3::date
       UNION ALL
       SELECT 'loan_branch_transfer', traslado.id, 'TRANSFERRED'::text, traslado.new_branch_id,
              prestamo.currency, prestamo.principal, traslado.effective_date,
              ARRAY['POSTED', 'UNMAPPED', 'NO_GL_EFFECT'], true
         FROM loan_branch_transfers traslado
         JOIN loans prestamo ON prestamo.tenant_id = traslado.tenant_id AND prestamo.id = traslado.loan_id
        WHERE traslado.tenant_id = $1 AND traslado.effective_date BETWEEN $2::date AND $3::date
       UNION ALL
       SELECT 'payroll_period', periodo.id, periodo.status::text,
              coalesce(periodo.branch_id, (SELECT id FROM branches WHERE tenant_id = periodo.tenant_id AND is_main ORDER BY created_at LIMIT 1)),
              periodo.currency, periodo.total_gross, periodo.pay_date,
              CASE WHEN periodo.status IN ('APPROVED', 'CLOSED') THEN ARRAY['POSTED', 'UNMAPPED', 'NO_GL_EFFECT']
                   ELSE ARRAY['REVERSED', 'CANCELED', 'NO_GL_EFFECT'] END,
              (periodo.status IN ('APPROVED', 'CLOSED'))
         FROM payroll_periods periodo
        WHERE periodo.tenant_id = $1
          AND (periodo.status IN ('APPROVED', 'CLOSED') OR (periodo.status = 'CANCELED' AND periodo.approved_at IS NOT NULL))
          AND periodo.pay_date BETWEEN $2::date AND $3::date
       UNION ALL
       SELECT 'cash_movement', movimiento.id, movimiento.status::text, sesion.branch_id, sesion.currency,
              movimiento.amount, sesion.operational_date,
              CASE WHEN movimiento.status = 'POSTED' THEN ARRAY['POSTED', 'UNMAPPED']
                   ELSE ARRAY['REVERSED', 'CANCELED'] END,
              (movimiento.status = 'POSTED')
         FROM cash_movements movimiento
         JOIN cash_sessions sesion ON sesion.tenant_id = movimiento.tenant_id AND sesion.id = movimiento.cash_session_id
        WHERE movimiento.tenant_id = $1 AND movimiento.source_type IS NULL
          AND sesion.operational_date BETWEEN $2::date AND $3::date
       UNION ALL
       SELECT 'cash_vault_movement', movimiento.id, movimiento.status::text, movimiento.branch_id,
              movimiento.currency, movimiento.amount, movimiento.operational_date,
              ARRAY['POSTED', 'UNMAPPED'], true
         FROM cash_vault_movements movimiento
        WHERE movimiento.tenant_id = $1 AND movimiento.status = 'POSTED'
          AND (movimiento.source_type IS NULL OR movimiento.source_type IN
               ('VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_ALLOCATION', 'OFFICER_RETURN'))
          AND movimiento.operational_date BETWEEN $2::date AND $3::date
       UNION ALL
       SELECT 'cash_fund_delivery', entrega.id, entrega.status::text, entrega.branch_id, entrega.currency,
              entrega.amount, entrega.operational_date, ARRAY['POSTED', 'UNMAPPED'], true
         FROM cash_fund_deliveries entrega
        WHERE entrega.tenant_id = $1 AND entrega.status = 'CONFIRMED'
          AND entrega.operational_date BETWEEN $2::date AND $3::date
       UNION ALL
       SELECT 'cash_transfer', traspaso.id, traspaso.status::text,
              coalesce(traspaso.destination_branch_id, traspaso.source_branch_id),
              traspaso.currency, traspaso.amount, traspaso.operational_date,
              CASE WHEN traspaso.status IN ('RECEIVED', 'RECONCILED') THEN ARRAY['POSTED', 'UNMAPPED']
                   ELSE ARRAY['REVERSED', 'CANCELED'] END,
              (traspaso.status IN ('RECEIVED', 'RECONCILED'))
         FROM cash_transfers traspaso
        WHERE traspaso.tenant_id = $1 AND traspaso.status IN ('RECEIVED', 'RECONCILED', 'REVERSED')
          AND traspaso.operational_date BETWEEN $2::date AND $3::date
       UNION ALL
       SELECT 'cash_reconciliation_difference', diferencia.id, diferencia.status::text, diferencia.branch_id,
              diferencia.currency, diferencia.amount, diferencia.operational_date,
              ARRAY['POSTED', 'UNMAPPED'], true
         FROM cash_reconciliation_differences diferencia
        WHERE diferencia.tenant_id = $1 AND diferencia.status = 'CLOSED'
          AND (diferencia.compensation_movement_id IS NOT NULL
               OR diferencia.compensation_vault_movement_id IS NOT NULL
               OR diferencia.custody_kind = 'OFFICER')
          AND diferencia.operational_date BETWEEN $2::date AND $3::date
     ),
     evaluados AS (
       SELECT hecho.*, evento.id AS event_id, evento.status AS event_status
         FROM hechos hecho
         LEFT JOIN accounting_events evento
           ON evento.tenant_id = $1
          AND evento.source_type = hecho.source_type
          AND evento.source_id = hecho.source_id
          AND evento.reversal_of_event_id IS NULL
          -- La reclasificación (124) es un hecho aparte del mismo cobro.
          AND evento.operation_type <> 'LOAN_PAYMENT_RECLASSIFICATION'
     )
     SELECT source_type AS "sourceType", source_id AS "sourceId",
            business_status AS "businessStatus", branch_id AS "branchId", currency,
            amount::text AS amount, operational_date::text AS "operationalDate",
            event_id AS "eventId", event_status AS "eventStatus",
            expected AS "expectedStatuses",
            CASE WHEN event_id IS NULL THEN 'MISSING_EVENT' ELSE 'UNEXPECTED_STATUS' END AS problem
       FROM evaluados
      WHERE (event_id IS NULL AND event_required)
         OR (event_id IS NOT NULL AND NOT (event_status = ANY(expected)))
      ORDER BY operational_date DESC, source_type, source_id
      LIMIT 500`,
    [input.tenantId, input.from, input.to]
  );
  return result.rows as Array<{
    sourceType: string; sourceId: string; businessStatus: string; branchId: string | null;
    currency: string; amount: string; operationalDate: string; eventId: string | null;
    eventStatus: string | null; expectedStatuses: string[]; problem: 'MISSING_EVENT' | 'UNEXPECTED_STATUS';
  }>;
}

/**
 * Conciliación de cartera (121): el capital vivo del subledger de préstamos
 * contra el saldo de la cuenta del rol LOAN_PRINCIPAL_RECEIVABLE.
 *
 * Subledger: por cada préstamo cuyo dinero salió alguna vez (desembolsado,
 * activo, en mora o pagado), capital menos el capital cobrado en pagos
 * confirmados. Un préstamo sustituido por un workout ya no cuenta: su
 * capital vivo pasó al resultante y el hecho LOAN_WORKOUT asentó la
 * diferencia. Un préstamo cuyo desembolso se revirtió tampoco cuenta.
 *
 * Mayor: débitos menos créditos de las líneas POSTED sobre la cuenta que el
 * rol resuelve para esa sucursal y moneda (nunca un código fijo), leídas por
 * la sucursal de la línea (122): la cartera de un préstamo se asienta en su
 * sucursal aunque el cobro entre por otra. Los
 * asientos reversados no restan dos veces: cada reverso es un asiento propio
 * con líneas invertidas, y ambos, original y reverso, están POSTED/REVERSED
 * por separado; se suman todas las líneas de asientos en cualquiera de esos
 * dos estados, que es exactamente lo que muestra el saldo de la cuenta.
 *
 * Se agrupa por sucursal y moneda. Nunca ajusta nada: si no cuadra, lo dice.
 */
export async function loanReconciliation(
  client: PoolClient,
  input: { tenantId: string; currency: string | null; branchId: string | null }
) {
  const result = await client.query(
    `WITH ambitos AS (
       SELECT DISTINCT prestamo.servicing_branch_id AS branch_id, prestamo.currency
         FROM loans prestamo
        WHERE prestamo.tenant_id = $1
          AND prestamo.status IN ('DISBURSED', 'ACTIVE', 'DEFAULTED', 'PAID')
          AND ($2::text IS NULL OR prestamo.currency = $2)
          AND ($3::uuid IS NULL OR prestamo.servicing_branch_id = $3)
       UNION
       SELECT rol.branch_id, rol.currency FROM accounting_account_roles rol
        WHERE rol.tenant_id = $1 AND rol.role_code = 'LOAN_PRINCIPAL_RECEIVABLE'
          AND rol.status = 'ACTIVE' AND rol.branch_id IS NOT NULL
          AND ($2::text IS NULL OR rol.currency = $2)
          AND ($3::uuid IS NULL OR rol.branch_id = $3)
       UNION
       -- 124: una sucursal con saldo de cartera en el mayor y sin préstamos
       -- vivos también se concilia (su saldo tiene que ser cero).
       SELECT DISTINCT linea.branch_id, asiento.currency
         FROM accounting_journal_lines linea
         JOIN accounting_journal_entries asiento ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
        WHERE linea.tenant_id = $1 AND asiento.entry_kind = 'POSTING'
          AND linea.account_id IN (
            SELECT rol.account_id FROM accounting_account_roles rol
             WHERE rol.tenant_id = $1 AND rol.role_code = 'LOAN_PRINCIPAL_RECEIVABLE' AND rol.status = 'ACTIVE')
          AND ($2::text IS NULL OR asiento.currency = $2)
          AND ($3::uuid IS NULL OR linea.branch_id = $3)
     ),
     cuentas AS (
       SELECT ambito.branch_id, ambito.currency,
              (SELECT rol.account_id FROM accounting_account_roles rol
                 JOIN accounting_chart_of_accounts cuenta
                   ON cuenta.tenant_id = rol.tenant_id AND cuenta.id = rol.account_id
                WHERE rol.tenant_id = $1 AND rol.role_code = 'LOAN_PRINCIPAL_RECEIVABLE'
                  AND rol.currency = ambito.currency AND rol.status = 'ACTIVE'
                  AND (rol.branch_id = ambito.branch_id OR rol.branch_id IS NULL)
                ORDER BY (rol.branch_id IS NOT NULL) DESC LIMIT 1) AS account_id
         FROM ambitos ambito
     )
     SELECT cuenta.branch_id AS "branchId", sucursal.name AS "branchName", cuenta.currency,
            cuenta.account_id AS "accountId", plan.code AS "accountCode",
            coalesce((
              SELECT sum(prestamo.principal - coalesce((
                SELECT sum(reparto.principal_amount)
                  FROM payment_allocations reparto
                  JOIN payments pago ON pago.tenant_id = reparto.tenant_id AND pago.id = reparto.payment_id
                 WHERE pago.tenant_id = prestamo.tenant_id AND pago.loan_id = prestamo.id
                   AND pago.status = 'CONFIRMED'
              ), 0))
                FROM loans prestamo
               WHERE prestamo.tenant_id = $1
                 AND prestamo.servicing_branch_id = cuenta.branch_id
                 AND prestamo.currency = cuenta.currency
                 AND prestamo.status IN ('DISBURSED', 'ACTIVE', 'DEFAULTED', 'PAID')
            ), 0)::numeric(18,2)::text AS "subledgerBalance",
            coalesce((
              SELECT sum(CASE WHEN linea.direction = 'DEBIT' THEN linea.amount ELSE -linea.amount END)
                FROM accounting_journal_lines linea
                JOIN accounting_journal_entries asiento
                  ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
               WHERE asiento.tenant_id = $1 AND linea.branch_id = cuenta.branch_id
                 AND asiento.currency = cuenta.currency AND asiento.entry_kind = 'POSTING'
                 AND linea.account_id = cuenta.account_id
            ), 0)::numeric(18,2)::text AS "ledgerBalance",
            (SELECT count(*)::int FROM accounting_events evento
              WHERE evento.tenant_id = $1 AND evento.branch_id = cuenta.branch_id
                AND evento.currency = cuenta.currency AND evento.status = 'UNMAPPED'
                AND evento.source_type IN ('payment', 'loan_disbursement', 'loan_workout', 'loan_branch_transfer')
            ) AS "pendingEvents"
       FROM cuentas cuenta
       JOIN branches sucursal ON sucursal.tenant_id = $1 AND sucursal.id = cuenta.branch_id
       LEFT JOIN accounting_chart_of_accounts plan ON plan.tenant_id = $1 AND plan.id = cuenta.account_id
      ORDER BY sucursal.name, cuenta.currency`,
    [input.tenantId, input.currency, input.branchId]
  );
  return result.rows as Array<{
    branchId: string; branchName: string; currency: string; accountId: string | null;
    accountCode: string | null; subledgerBalance: string; ledgerBalance: string; pendingEvents: number;
  }>;
}

/**
 * Conciliación de caja física (122): por sucursal y moneda, cada custodia
 * contra la cuenta que resuelve su rol técnico, nunca un código fijo.
 *
 *   VAULT    libro de bóveda (`cash_vault_movements` POSTED)     ↔ VAULT_CASH_CONTROL
 *   CASHIER  inventario de gavetas (`cash_denomination_movements`) ↔ CASHIER_CASH_CONTROL
 *   OFFICER  libro de billetes del oficial                          ↔ OFFICER_CASH_CONTROL
 *
 * El mayor se lee por la sucursal DE LA LÍNEA (122): un traspaso de bóveda a
 * bóveda baja la caja de origen y sube la de destino, y el medio de cobro
 * está donde se cobró aunque el préstamo viva en otra sucursal. Un descuadre
 * se reporta; nunca se ajusta.
 */
export async function cashReconciliation(
  client: PoolClient,
  input: { tenantId: string; branchId: string | null; currency: string | null }
) {
  const result = await client.query(
    `WITH ambitos AS (
       SELECT id AS branch_id, currency FROM branches
        WHERE tenant_id = $1 AND status = 'ACTIVE'
          AND ($2::uuid IS NULL OR id = $2) AND ($3::text IS NULL OR currency = $3)
     ),
     custodias AS (
       SELECT ambito.branch_id, ambito.currency, rol.custody, rol.role_code
         FROM ambitos ambito
         CROSS JOIN (VALUES
           ('VAULT', 'VAULT_CASH_CONTROL'),
           ('CASHIER', 'CASHIER_CASH_CONTROL'),
           ('OFFICER', 'OFFICER_CASH_CONTROL')
         ) AS rol (custody, role_code)
     )
     SELECT c.branch_id AS "branchId", sucursal.name AS "branchName", c.currency, c.custody,
            cuenta.id AS "accountId", cuenta.code AS "accountCode",
            CASE c.custody
              WHEN 'VAULT' THEN coalesce((
                SELECT sum(CASE WHEN direction = 'INFLOW' THEN amount ELSE -amount END)
                  FROM cash_vault_movements
                 WHERE tenant_id = $1 AND branch_id = c.branch_id AND currency = c.currency AND status = 'POSTED'
              ), 0)
              WHEN 'CASHIER' THEN coalesce((
                SELECT sum(CASE WHEN m.direction = 'IN' THEN m.quantity ELSE -m.quantity END * d.face_value)
                  FROM cash_denomination_movements m
                  JOIN currency_denominations d ON d.id = m.denomination_id
                 WHERE m.tenant_id = $1 AND m.branch_id = c.branch_id AND m.currency = c.currency
              ), 0)
              ELSE coalesce((
                SELECT sum(CASE WHEN m.direction = 'IN' THEN m.quantity ELSE -m.quantity END * d.face_value)
                  FROM cash_officer_denomination_movements m
                  JOIN currency_denominations d ON d.id = m.denomination_id
                 WHERE m.tenant_id = $1 AND m.branch_id = c.branch_id AND m.currency = c.currency
              ), 0)
            END::numeric(18,2)::text AS "subledgerBalance",
            coalesce((
              SELECT sum(CASE WHEN linea.direction = 'DEBIT' THEN linea.amount ELSE -linea.amount END)
                FROM accounting_journal_lines linea
                JOIN accounting_journal_entries asiento
                  ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
               WHERE linea.tenant_id = $1 AND linea.branch_id = c.branch_id
                 AND asiento.currency = c.currency AND asiento.entry_kind = 'POSTING'
                 AND linea.account_id = cuenta.id
            ), 0)::numeric(18,2)::text AS "ledgerBalance",
            (SELECT count(*)::int FROM accounting_events evento
              WHERE evento.tenant_id = $1 AND evento.branch_id = c.branch_id
                AND evento.currency = c.currency AND evento.status = 'UNMAPPED'
                AND evento.source_type IN ('cash_vault_movement', 'cash_movement', 'cash_fund_delivery',
                                           'cash_transfer', 'cash_reconciliation_difference', 'payment', 'loan_disbursement')
            ) AS "pendingEvents"
       FROM custodias c
       JOIN branches sucursal ON sucursal.tenant_id = $1 AND sucursal.id = c.branch_id
       LEFT JOIN LATERAL (
         SELECT rol.account_id FROM accounting_account_roles rol
           JOIN accounting_chart_of_accounts plan ON plan.tenant_id = rol.tenant_id AND plan.id = rol.account_id
          WHERE rol.tenant_id = $1 AND rol.role_code = c.role_code AND rol.currency = c.currency
            AND rol.status = 'ACTIVE' AND (rol.branch_id = c.branch_id OR rol.branch_id IS NULL)
          ORDER BY (rol.branch_id IS NOT NULL) DESC LIMIT 1
       ) rolcuenta ON true
       LEFT JOIN accounting_chart_of_accounts cuenta ON cuenta.tenant_id = $1 AND cuenta.id = rolcuenta.account_id
      ORDER BY sucursal.name, c.currency, c.custody`,
    [input.tenantId, input.branchId, input.currency]
  );
  return result.rows as Array<{
    branchId: string; branchName: string; currency: string; custody: 'VAULT' | 'CASHIER' | 'OFFICER';
    accountId: string | null; accountCode: string | null; subledgerBalance: string; ledgerBalance: string;
    pendingEvents: number;
  }>;
}

/**
 * Efectivo en tránsito (128, M-transit).
 *
 * Un traspaso despachado y todavía no recibido ya salió de su custodia: el
 * dinero está localizado, en tránsito, y el mayor lo dice en su cuenta. Aquí
 * se compara esa cuenta con lo que los traspasos en curso declaran: si no
 * coinciden hay un traspaso perdido, devuelto sin cerrar su tránsito o
 * contabilizado dos veces, y eso sí es un problema.
 */
export async function cashInTransit(
  client: PoolClient,
  input: { tenantId: string; currency: string | null }
) {
  const result = await client.query(
    `WITH cuenta AS (
       SELECT rol.currency, rol.account_id
         FROM accounting_account_roles rol
        WHERE rol.tenant_id = $1 AND rol.role_code = 'CASH_IN_TRANSIT_CONTROL' AND rol.status = 'ACTIVE'
     ),
     mayor AS (
       SELECT asiento.currency,
              sum(CASE WHEN linea.direction = 'DEBIT' THEN linea.amount ELSE -linea.amount END) AS importe
         FROM accounting_journal_lines linea
         JOIN accounting_journal_entries asiento
           ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
         JOIN cuenta ON cuenta.account_id = linea.account_id AND cuenta.currency = asiento.currency
        WHERE linea.tenant_id = $1 AND asiento.entry_kind = 'POSTING'
        GROUP BY asiento.currency
     ),
     en_curso AS (
       SELECT traspaso.currency, sum(traspaso.amount) AS importe, count(*)::int AS traspasos
         FROM cash_transfers traspaso
        WHERE traspaso.tenant_id = $1
          AND traspaso.dispatched_at IS NOT NULL AND traspaso.received_at IS NULL
          AND traspaso.reversed_at IS NULL AND traspaso.status IN ('DISPATCHED', 'REJECTED')
        GROUP BY traspaso.currency
     )
     SELECT coalesce(mayor.currency, en_curso.currency) AS currency,
            coalesce(mayor.importe, 0)::numeric(18,2)::text AS "ledgerBalance",
            coalesce(en_curso.importe, 0)::numeric(18,2)::text AS "dispatchedBalance",
            coalesce(en_curso.traspasos, 0) AS transfers
       FROM mayor FULL JOIN en_curso ON en_curso.currency = mayor.currency
      WHERE $2::text IS NULL OR coalesce(mayor.currency, en_curso.currency) = $2
      ORDER BY 1`,
    [input.tenantId, input.currency]
  );
  return result.rows as Array<{
    currency: string; ledgerBalance: string; dispatchedBalance: string; transfers: number;
  }>;
}

/** Compatibilidad: la conciliación de bóveda de una sucursal por su rol. */
export async function reconciliation(
  client: PoolClient,
  input: { tenantId: string; branchId: string; currency: string }
) {
  const rows = await cashReconciliation(client, input);
  const vault = rows.find((row) => row.custody === 'VAULT');
  return {
    vaultBalance: vault?.subledgerBalance ?? '0.00',
    ledgerBalance: vault?.ledgerBalance ?? '0.00',
    accountCode: vault?.accountCode ?? null,
    custodies: rows
  };
}

/**
 * Resumen por dimensión (sucursal, tipo o moneda) con semántica explícita
 * (122): nada se borra del historial, pero el reverso no es actividad nueva.
 *
 *   grossPostings   suma de todos los asientos POSTING (originales + reversos)
 *   reversals       suma de los asientos que son reverso de otro
 *   reversedAmount  suma de los originales que quedaron REVERSED
 *   netEffect       gross − reversals − reversedAmount = actividad vigente
 *   entries         asientos totales; effectiveEntries = vigentes (POSTED y no reverso)
 */
export async function report(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    from: string;
    to: string;
    groupBy: 'BRANCH' | 'OPERATION_TYPE' | 'CURRENCY';
  }
) {
  const dimension = {
    BRANCH: 'branch.name',
    OPERATION_TYPE: 'entry.operation_type',
    CURRENCY: 'entry.currency'
  }[input.groupBy];
  /*
   * Semántica histórica estable (124). Las cifras del período no dependen de
   * lo que pase después: `activityInPeriod` suma los asientos originales del
   * rango y `reversalsInPeriod` los reversos asentados en el rango, con
   * independencia del estado actual de cada uno; ninguna cambia cuando un
   * período cerrado recibe un reverso en otro posterior.
   * `subsequentReversals` dice cuánto de la actividad del rango fue
   * reversado por asientos fechados DESPUÉS del rango (información, no
   * reescritura). `netEffect`/`currentNetEffect` es la actividad vigente hoy.
   */
  const result = await client.query(
    `WITH asiento AS (
       SELECT entry.*, reverso.operational_date AS reversal_date
         FROM accounting_journal_entries AS entry
         LEFT JOIN accounting_journal_entries AS reverso
           ON reverso.tenant_id = entry.tenant_id AND reverso.id = entry.reversed_by_entry_id
        WHERE entry.tenant_id = $1
          AND ($2::uuid IS NULL OR entry.branch_id = $2)
          AND entry.operational_date BETWEEN $3::date AND $4::date
          AND entry.entry_kind = 'POSTING'
     )
     SELECT ${dimension} AS label, entry.currency,
            count(*)::int AS entries,
            count(*) FILTER (WHERE entry.status = 'POSTED' AND entry.reversal_of_entry_id IS NULL)::int AS "effectiveEntries",
            count(*) FILTER (WHERE entry.reversal_of_entry_id IS NOT NULL)::int AS "reversalEntries",
            sum(entry.amount)::numeric(18,2)::text AS "grossPostings",
            coalesce(sum(entry.amount) FILTER (WHERE entry.reversal_of_entry_id IS NULL), 0)::numeric(18,2)::text AS "activityInPeriod",
            coalesce(sum(entry.amount) FILTER (WHERE entry.reversal_of_entry_id IS NOT NULL), 0)::numeric(18,2)::text AS "reversalsInPeriod",
            coalesce(sum(entry.amount) FILTER (WHERE entry.reversal_of_entry_id IS NOT NULL), 0)::numeric(18,2)::text AS reversals,
            coalesce(sum(entry.amount) FILTER (WHERE entry.status = 'REVERSED'), 0)::numeric(18,2)::text AS "reversedAmount",
            coalesce(sum(entry.amount) FILTER (WHERE entry.status = 'REVERSED' AND entry.reversal_date > $4::date), 0)::numeric(18,2)::text AS "subsequentReversals",
            coalesce(sum(entry.amount) FILTER (WHERE entry.status = 'POSTED' AND entry.reversal_of_entry_id IS NULL), 0)::numeric(18,2)::text AS "netEffect",
            coalesce(sum(entry.amount) FILTER (WHERE entry.status = 'POSTED' AND entry.reversal_of_entry_id IS NULL), 0)::numeric(18,2)::text AS "currentNetEffect",
            sum(entry.amount)::numeric(18,2)::text AS total
     FROM asiento AS entry
     JOIN branches AS branch
       ON branch.tenant_id = entry.tenant_id AND branch.id = entry.branch_id
     GROUP BY ${dimension}, entry.currency
     ORDER BY sum(entry.amount) DESC`,
    [input.tenantId, input.branchId, input.from, input.to]
  );
  return result.rows;
}

/**
 * Balance de comprobación (122): por cuenta y moneda, saldo inicial (todo lo
 * anterior a `from`), débitos y créditos del rango y saldo final, derivado
 * solo de líneas de asientos POSTING (originales y reversos por igual: un
 * reverso es otro asiento). Σ débitos = Σ créditos por construcción.
 */
export async function trialBalance(
  client: PoolClient,
  input: { tenantId: string; branchId: string | null; currency: string | null; from: string; to: string }
) {
  const result = await client.query(
    `WITH lineas AS (
       SELECT linea.account_id, asiento.currency, asiento.operational_date, linea.direction, linea.amount
         FROM accounting_journal_lines linea
         JOIN accounting_journal_entries asiento
           ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
        WHERE linea.tenant_id = $1 AND asiento.entry_kind = 'POSTING'
          AND ($2::uuid IS NULL OR linea.branch_id = $2)
          AND ($3::text IS NULL OR asiento.currency = $3)
          AND asiento.operational_date <= $5::date
     )
     SELECT cuenta.id AS "accountId", cuenta.code AS "accountCode", cuenta.name AS "accountName",
            cuenta.account_type AS "accountType", cuenta.normal_balance AS "normalBalance",
            lineas.currency,
            coalesce(sum(CASE WHEN lineas.operational_date < $4::date
                              THEN CASE WHEN lineas.direction = 'DEBIT' THEN lineas.amount ELSE -lineas.amount END
                              ELSE 0 END), 0)::numeric(18,2)::text AS "openingBalance",
            coalesce(sum(CASE WHEN lineas.operational_date >= $4::date AND lineas.direction = 'DEBIT'
                              THEN lineas.amount ELSE 0 END), 0)::numeric(18,2)::text AS "periodDebits",
            coalesce(sum(CASE WHEN lineas.operational_date >= $4::date AND lineas.direction = 'CREDIT'
                              THEN lineas.amount ELSE 0 END), 0)::numeric(18,2)::text AS "periodCredits",
            coalesce(sum(CASE WHEN lineas.direction = 'DEBIT' THEN lineas.amount ELSE -lineas.amount END), 0)
              ::numeric(18,2)::text AS "closingBalance"
       FROM lineas
       JOIN accounting_chart_of_accounts cuenta ON cuenta.tenant_id = $1 AND cuenta.id = lineas.account_id
      GROUP BY cuenta.id, cuenta.code, cuenta.name, cuenta.account_type, cuenta.normal_balance, lineas.currency
      ORDER BY lineas.currency, cuenta.code`,
    [input.tenantId, input.branchId, input.currency, input.from, input.to]
  );
  return result.rows as Array<{
    accountId: string; accountCode: string; accountName: string; accountType: string; normalBalance: string;
    currency: string; openingBalance: string; periodDebits: string; periodCredits: string; closingBalance: string;
  }>;
}

/**
 * Mayor de una cuenta (122): cada línea con su asiento, su hecho y el hecho
 * de negocio que lo originó, y el saldo corrido. Para caja, el movimiento
 * físico cuando el origen es uno.
 */
export async function generalLedger(
  client: PoolClient,
  input: { tenantId: string; accountId: string; branchId: string | null; from: string; to: string; limit: number }
) {
  const result = await client.query(
    `WITH lineas AS (
       SELECT linea.id AS line_id, linea.direction, linea.amount, linea.branch_id,
              asiento.id AS entry_id, asiento.operational_date, asiento.created_at AS posted_at,
              asiento.operation_type, asiento.source_type, asiento.source_id, asiento.description,
              asiento.status AS entry_status, asiento.reversal_of_entry_id, asiento.currency,
              asiento.event_id
         FROM accounting_journal_lines linea
         JOIN accounting_journal_entries asiento
           ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
        WHERE linea.tenant_id = $1 AND linea.account_id = $2 AND asiento.entry_kind = 'POSTING'
          AND ($3::uuid IS NULL OR linea.branch_id = $3)
          AND asiento.operational_date <= $5::date
     ),
     apertura AS (
       SELECT coalesce(sum(CASE WHEN direction = 'DEBIT' THEN amount ELSE -amount END), 0) AS saldo
         FROM lineas WHERE operational_date < $4::date
     )
     SELECT lineas.line_id AS "lineId", lineas.entry_id AS "entryId",
            lineas.operational_date::text AS "businessDate", lineas.posted_at AS "postedAt",
            lineas.operation_type AS "operationType", lineas.source_type AS "sourceType",
            lineas.source_id AS "sourceId", lineas.description, lineas.entry_status AS "entryStatus",
            lineas.reversal_of_entry_id AS "reversalOfEntryId", lineas.currency,
            lineas.branch_id AS "branchId", sucursal.name AS "branchName",
            lineas.event_id AS "eventId", evento.status AS "eventStatus",
            CASE WHEN lineas.direction = 'DEBIT' THEN lineas.amount ELSE 0 END::numeric(18,2)::text AS debit,
            CASE WHEN lineas.direction = 'CREDIT' THEN lineas.amount ELSE 0 END::numeric(18,2)::text AS credit,
            (apertura.saldo + sum(CASE WHEN lineas.direction = 'DEBIT' THEN lineas.amount ELSE -lineas.amount END)
              OVER (ORDER BY lineas.operational_date, lineas.posted_at, lineas.line_id))::numeric(18,2)::text AS "runningBalance",
            CASE WHEN lineas.source_type = 'loan_disbursement'
                 THEN (SELECT cash_movement_id FROM loan_disbursements d WHERE d.tenant_id = $1 AND d.id = lineas.source_id)
                 WHEN lineas.source_type = 'cash_movement' THEN lineas.source_id
                 WHEN lineas.source_type = 'payment'
                 THEN (SELECT cash_session_id FROM payments p WHERE p.tenant_id = $1 AND p.id = lineas.source_id)
                 ELSE NULL END AS "physicalReference"
       FROM lineas
       CROSS JOIN apertura
       LEFT JOIN branches sucursal ON sucursal.tenant_id = $1 AND sucursal.id = lineas.branch_id
       LEFT JOIN accounting_events evento ON evento.tenant_id = $1 AND evento.id = lineas.event_id
      WHERE lineas.operational_date >= $4::date
      ORDER BY lineas.operational_date, lineas.posted_at, lineas.line_id
      LIMIT $6`,
    [input.tenantId, input.accountId, input.branchId, input.from, input.to, input.limit]
  );
  const opening = await client.query(
    `SELECT coalesce(sum(CASE WHEN linea.direction = 'DEBIT' THEN linea.amount ELSE -linea.amount END), 0)::numeric(18,2)::text AS saldo
       FROM accounting_journal_lines linea
       JOIN accounting_journal_entries asiento ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
      WHERE linea.tenant_id = $1 AND linea.account_id = $2 AND asiento.entry_kind = 'POSTING'
        AND ($3::uuid IS NULL OR linea.branch_id = $3) AND asiento.operational_date < $4::date`,
    [input.tenantId, input.accountId, input.branchId, input.from]
  );
  return { openingBalance: opening.rows[0].saldo as string, lines: result.rows };
}

// --- Exportación hacia sistemas contables externos --------------------------

export async function createExportBatch(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    format: 'CSV' | 'JSON';
    fromDate: string;
    toDate: string;
    currency: string | null;
    requestedBy: string;
  }
) {
  const pending = await client.query(
    `SELECT entry.id, entry.amount::text AS amount
     FROM accounting_journal_entries AS entry
     WHERE entry.tenant_id = $1
       AND ($2::uuid IS NULL OR entry.branch_id = $2)
       AND entry.operational_date BETWEEN $3::date AND $4::date
       AND ($5::char(3) IS NULL OR entry.currency = $5)
       AND entry.entry_kind = 'POSTING'
       AND entry.export_batch_id IS NULL
     FOR UPDATE OF entry`,
    [input.tenantId, input.branchId, input.fromDate, input.toDate, input.currency]
  );
  if (!pending.rowCount) return null;
  const totalAmount = pending.rows.reduce(
    (sum: bigint, row: { amount: string }) => sum + BigInt(row.amount.replace('.', '')),
    0n
  );
  const batch = await client.query(
    `INSERT INTO accounting_export_batches (
       tenant_id, branch_id, format, from_date, to_date, currency,
       entry_count, total_debit, total_credit, requested_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9)
     RETURNING id, format, from_date::text AS "fromDate", to_date::text AS "toDate",
               currency, entry_count AS "entryCount", total_debit::text AS "totalDebit",
               total_credit::text AS "totalCredit", requested_at AS "requestedAt"`,
    [
      input.tenantId, input.branchId, input.format, input.fromDate, input.toDate,
      input.currency, pending.rowCount, minorTotalText(totalAmount), input.requestedBy
    ]
  );
  const batchId = batch.rows[0].id as string;
  await client.query(
    `UPDATE accounting_journal_entries
     SET export_batch_id = $3, exported_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
    [input.tenantId, pending.rows.map((row: { id: string }) => row.id), batchId]
  );
  return batch.rows[0];
}

function minorTotalText(minor: bigint): string {
  const negative = minor < 0n;
  const value = negative ? -minor : minor;
  const text = value.toString().padStart(3, '0');
  const wholePart = text.slice(0, -2) || '0';
  const decimalPart = text.slice(-2);
  return `${negative ? '-' : ''}${wholePart}.${decimalPart}`;
}

export async function exportBatches(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT batch.id, batch.branch_id AS "branchId", branch.name AS "branchName",
            batch.format, batch.from_date::text AS "fromDate",
            batch.to_date::text AS "toDate", batch.currency,
            batch.entry_count AS "entryCount", batch.total_debit::text AS "totalDebit",
            batch.total_credit::text AS "totalCredit",
            batch.requested_by AS "requestedByUserId", requester.name AS "requestedBy",
            batch.requested_at AS "requestedAt"
     FROM accounting_export_batches AS batch
     LEFT JOIN branches AS branch
       ON branch.tenant_id = batch.tenant_id AND branch.id = batch.branch_id
     JOIN users AS requester ON requester.id = batch.requested_by
     WHERE batch.tenant_id = $1
     ORDER BY batch.requested_at DESC`,
    [tenantId]
  );
  return result.rows;
}

export async function exportBatchEntries(
  client: PoolClient,
  tenantId: string,
  batchId: string
) {
  const result = await client.query(
    `SELECT entry.id, entry.branch_id AS "branchId", branch.name AS "branchName",
            entry.operation_type AS "operationType", entry.source_type AS "sourceType",
            entry.source_id AS "sourceId", entry.currency,
            entry.operational_date::text AS "operationalDate",
            entry.amount::text AS "amount", entry.description,
            line.direction, line.amount::text AS "lineAmount",
            account.code AS "accountCode", account.name AS "accountName"
     FROM accounting_journal_entries AS entry
     JOIN branches AS branch
       ON branch.tenant_id = entry.tenant_id AND branch.id = entry.branch_id
     JOIN accounting_journal_lines AS line
       ON line.tenant_id = entry.tenant_id AND line.entry_id = entry.id
     JOIN accounting_chart_of_accounts AS account
       ON account.tenant_id = line.tenant_id AND account.id = line.account_id
     WHERE entry.tenant_id = $1 AND entry.export_batch_id = $2
     ORDER BY entry.operational_date, entry.created_at, line.direction DESC`,
    [tenantId, batchId]
  );
  return result.rows;
}

// --- Semilla para tenants nuevos ---------------------------------------

/**
 * Catálogo, mapeo y período por defecto para un tenant recién creado. La
 * misma semilla que aplicó el upgrade 063 a los tenants existentes, para que
 * un tenant nuevo tenga contabilidad funcionando desde el primer momento sin
 * dejar de ser enteramente configurable.
 */
export async function seedDefaultAccounting(
  client: PoolClient,
  tenantId: string,
  actorId: string
) {
  const currencyResult = await client.query(
    `SELECT currency FROM organizations WHERE id = $1`,
    [tenantId]
  );
  const currency = currencyResult.rows[0]?.currency as string | undefined;
  if (!currency) return;

  await client.query(
    `INSERT INTO accounting_chart_of_accounts (
       tenant_id, code, name, account_type, normal_balance, description, created_by
     ) VALUES
       ($1,'1100','Efectivo en bóveda','ASSET','DEBIT',
        'Efectivo bajo custodia directa de la bóveda de cada sucursal.',$2),
       ($1,'1105','Efectivo en caja (cajero)','ASSET','DEBIT',
        'Efectivo en poder de un cajero durante su jornada.',$2),
       ($1,'1108','Efectivo bajo custodia (oficial)','ASSET','DEBIT',
        'Efectivo asignado a un oficial de caja como custodia.',$2),
       ($1,'1110','Efectivo en tránsito entre custodias','ASSET','DEBIT',
        'Efectivo despachado en un traspaso y todavía no recibido.',$2),
       ($1,'1195','Efectivo histórico sin respaldo físico','ASSET','DEBIT',
        'Saldo de cobros en efectivo anteriores al módulo de Caja, reconocido por su trámite de regularización.',$2),
       ($1,'1120','Bancos','ASSET','DEBIT','Cuentas bancarias de la empresa.',$2),
       ($1,'1200','Cartera de préstamos por cobrar','ASSET','DEBIT',
        'Saldo pendiente de la cartera de préstamos activa.',$2),
       ($1,'4100','Ingresos por intereses','INCOME','CREDIT',
        'Interés de los préstamos, reconocido al cobrarse.',$2),
       ($1,'4200','Ingresos por mora','INCOME','CREDIT',
        'Penalidad por atraso cobrada sobre cuotas vencidas.',$2),
       ($1,'4300','Ingresos por cargos y comisiones','INCOME','CREDIT',
        'Cargos del producto incluidos en las cuotas, reconocidos al cobrarse.',$2),
       ($1,'4900','Ingresos por sobrantes de caja','INCOME','CREDIT',
        'Efectivo hallado de más en un cuadre o arqueo.',$2),
       ($1,'5900','Gastos por faltantes de caja','EXPENSE','DEBIT',
        'Efectivo faltante en un cuadre o arqueo, ya aprobado.',$2)
     ON CONFLICT (tenant_id, code) DO NOTHING`,
    [tenantId, actorId]
  );
  // Las cuentas de efectivo, banco y cartera las administra su subledger:
  // ningún hecho ajeno a él las mueve (accounting_line_guard_120).
  await client.query(
    `UPDATE accounting_chart_of_accounts
        SET controlled_by = CASE code
              WHEN '1100' THEN 'CASH' WHEN '1105' THEN 'CASH' WHEN '1108' THEN 'CASH'
              WHEN '1110' THEN 'CASH' WHEN '1195' THEN 'CASH'
              WHEN '1120' THEN 'BANK' WHEN '1200' THEN 'LOANS'
            END
      WHERE tenant_id = $1 AND controlled_by IS NULL
        AND code IN ('1100','1105','1108','1120','1200')`,
    [tenantId]
  );

  const accounts = await client.query(
    `SELECT code, id FROM accounting_chart_of_accounts WHERE tenant_id = $1`,
    [tenantId]
  );
  const accountId = new Map(
    accounts.rows.map((row: { code: string; id: string }) => [row.code, row.id])
  );
  const vault = accountId.get('1100');
  const cashier = accountId.get('1105');
  const officer = accountId.get('1108');
  const bank = accountId.get('1120');
  const receivable = accountId.get('1200');
  const overageIncome = accountId.get('4900');
  const shortageExpense = accountId.get('5900');
  const reason = 'Mapeo por defecto instalado al crear la empresa.';

  await client.query(
    `INSERT INTO accounting_operation_mappings (
       tenant_id, branch_id, operation_type, currency,
       debit_account_id, credit_account_id, change_reason, created_by
     ) VALUES
       ($1,NULL,'VAULT_FUNDING',$2,$3,$8,$10,$11),
       ($1,NULL,'VAULT_WITHDRAWAL',$2,$8,$3,$10,$11),
       ($1,NULL,'OFFICER_FUNDING',$2,$4,$3,$10,$11),
       ($1,NULL,'CASHIER_FUNDING',$2,$5,$4,$10,$11),
       ($1,NULL,'CASHIER_FUND_RETURN',$2,$4,$5,$10,$11),
       ($1,NULL,'OFFICER_FUND_RETURN',$2,$3,$4,$10,$11),
       ($1,NULL,'LOAN_PAYMENT',$2,$5,$9,$10,$11),
       ($1,NULL,'LOAN_DISBURSEMENT',$2,$9,$8,$10,$11),
       ($1,NULL,'CASH_INFLOW',$2,$5,$8,$10,$11),
       ($1,NULL,'CASH_OUTFLOW',$2,$8,$5,$10,$11),
       ($1,NULL,'CASH_TRANSFER',$2,$3,$3,$10,$11),
       ($1,NULL,'OVERAGE',$2,$3,$6,$10,$11),
       ($1,NULL,'SHORTAGE',$2,$7,$3,$10,$11),
       ($1,NULL,'BANK_DEPOSIT',$2,$8,$5,$10,$11),
       ($1,NULL,'BANK_WITHDRAWAL',$2,$5,$8,$10,$11),
       ($1,NULL,'CASHIER_SHORTAGE',$2,$7,$5,$10,$11),
       ($1,NULL,'CASHIER_OVERAGE',$2,$5,$6,$10,$11),
       ($1,NULL,'OFFICER_SHORTAGE',$2,$7,$4,$10,$11),
       ($1,NULL,'OFFICER_OVERAGE',$2,$4,$6,$10,$11),
       ($1,NULL,'LOAN_PAYMENT_BANK',$2,$8,$9,$10,$11),
       ($1,NULL,'LOAN_DISBURSEMENT_CASH',$2,$9,$5,$10,$11)
     ON CONFLICT DO NOTHING`,
    [
      tenantId, currency, vault, officer, cashier, overageIncome,
      shortageExpense, bank, receivable, reason, actorId
    ]
  );

  /*
   * Roles del reparto de cobros. La tarjeta no tiene rol por defecto: su
   * cuenta de compensación la decide el contable, y hasta entonces los cobros
   * con tarjeta quedan sin cuenta en vez de inventarse una.
   */
  await client.query(
    `INSERT INTO accounting_account_roles (
       tenant_id, branch_id, role_code, currency, account_id, change_reason, created_by
     )
     SELECT $1, NULL, rol.role_code, $2, cuenta.id, $3, $4
       FROM (VALUES
         ('LOAN_PRINCIPAL_RECEIVABLE', '1200'), ('INTEREST_INCOME', '4100'),
         ('LATE_FEE_INCOME', '4200'), ('OTHER_CHARGE_INCOME', '4300'),
         ('PAYMENT_CASH_CONTROL', '1105'), ('PAYMENT_BANK_CONTROL', '1120'),
         -- Roles técnicos de la caja física (122): la conciliación resuelve
         -- por aquí las cuentas de bóveda, gaveta y oficial.
         ('VAULT_CASH_CONTROL', '1100'), ('CASHIER_CASH_CONTROL', '1105'),
         ('OFFICER_CASH_CONTROL', '1108'),
         -- 128: el tránsito de un traspaso y el saldo histórico reconocido.
         ('CASH_IN_TRANSIT_CONTROL', '1110'), ('LEGACY_CASH_OPENING', '1195')
       ) AS rol(role_code, code)
       JOIN accounting_chart_of_accounts cuenta
         ON cuenta.tenant_id = $1 AND cuenta.code = rol.code
      WHERE NOT EXISTS (
        SELECT 1 FROM accounting_account_roles existente
         WHERE existente.tenant_id = $1 AND existente.role_code = rol.role_code
           AND existente.currency = $2 AND existente.branch_id IS NULL
           AND existente.status = 'ACTIVE'
      )`,
    [tenantId, currency, 'Rol por defecto instalado al crear la empresa.', actorId]
  );

  await client.query(
    `INSERT INTO accounting_periods (tenant_id, period_start, period_end, status)
     VALUES (
       $1,
       date_trunc('month', CURRENT_DATE)::date,
       (date_trunc('month', CURRENT_DATE) + interval '1 month' - interval '1 day')::date,
       'OPEN'
     )
     ON CONFLICT (tenant_id, period_start) DO NOTHING`,
    [tenantId]
  );
}

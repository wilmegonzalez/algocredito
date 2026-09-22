import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';

export const cashDenominationRepository = repository;

export async function denominationsByCurrency(
  client: PoolClient,
  currency: string,
  includeInactive = false
) {
  const result = await client.query(
    `SELECT id, currency, face_value::text AS "faceValue", kind, is_active AS "isActive"
     FROM currency_denominations
     WHERE currency = $1
       AND ($2::boolean OR is_active = true)
     ORDER BY face_value DESC`,
    [currency, includeInactive]
  );
  return result.rows;
}

export async function denominationsByIds(
  client: PoolClient,
  ids: string[]
) {
  if (!ids.length) return [];
  const result = await client.query(
    `SELECT id, currency, face_value::text AS "faceValue", kind, is_active AS "isActive"
     FROM currency_denominations
     WHERE id = ANY($1::uuid[])`,
    [ids]
  );
  return result.rows;
}

export async function recordDenominationMovements(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    cashRegisterId: string;
    cashSessionId: string;
    cashierUserId: string;
    currency: string;
    direction: 'IN' | 'OUT';
    sourceType:
      | 'FUND_DELIVERY'
      | 'PAYMENT_RECEIVED'
      | 'PAYMENT_CHANGE'
      | 'PAYMENT_VOID'
      | 'CASH_MOVEMENT'
      | 'CASH_MOVEMENT_REVERSAL'
      | 'CLOSURE_ADJUSTMENT'
      | 'LOAN_DISBURSEMENT'
      | 'LOAN_DISBURSEMENT_REVERSAL'
      | 'CASH_TRANSFER'
      | 'CASH_TRANSFER_RETURN'
      | 'DIFFERENCE_COMPENSATION';
    sourceId: string;
    operationalDate: string;
    actorId: string;
    lines: Array<{ denominationId: string; quantity: number }>;
  }
) {
  for (const line of input.lines) {
    await client.query(
      `INSERT INTO cash_denomination_movements (
         tenant_id, branch_id, cash_register_id, cash_session_id,
         cashier_user_id, denomination_id, currency, direction, quantity,
         source_type, source_id, operational_date, created_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::date,$13)`,
      [
        input.tenantId, input.branchId, input.cashRegisterId,
        input.cashSessionId, input.cashierUserId, line.denominationId,
        input.currency, input.direction, line.quantity, input.sourceType,
        input.sourceId, input.operationalDate, input.actorId
      ]
    );
  }
}

export async function expectedInventoryBySession(
  client: PoolClient,
  tenantId: string,
  sessionId: string
) {
  const result = await client.query(
    `SELECT
       denomination.id AS "denominationId",
       denomination.face_value::text AS "faceValue",
       denomination.kind,
       denomination.currency,
       coalesce(sum(
         CASE WHEN movement.direction = 'IN' THEN movement.quantity
              ELSE -movement.quantity END
       ), 0)::int AS "expectedQuantity"
     FROM currency_denominations AS denomination
     LEFT JOIN cash_denomination_movements AS movement
       ON movement.denomination_id = denomination.id
      AND movement.tenant_id = $1
      AND movement.cash_session_id = $2
     WHERE denomination.currency = (
       SELECT currency FROM cash_sessions
       WHERE tenant_id = $1 AND id = $2
     )
     GROUP BY denomination.id, denomination.face_value, denomination.kind,
              denomination.currency
     HAVING coalesce(sum(
       CASE WHEN movement.direction = 'IN' THEN movement.quantity
            ELSE -movement.quantity END
     ), 0) <> 0
     ORDER BY denomination.face_value DESC`,
    [tenantId, sessionId]
  );
  return result.rows as Array<{
    denominationId: string;
    faceValue: string;
    kind: string;
    currency: string;
    expectedQuantity: number;
  }>;
}

export async function expectedQuantityForDenomination(
  client: PoolClient,
  tenantId: string,
  sessionId: string,
  denominationId: string
): Promise<number> {
  const result = await client.query(
    `SELECT coalesce(sum(
       CASE WHEN direction = 'IN' THEN quantity ELSE -quantity END
     ), 0)::int AS "expectedQuantity"
     FROM cash_denomination_movements
     WHERE tenant_id = $1 AND cash_session_id = $2 AND denomination_id = $3`,
    [tenantId, sessionId, denominationId]
  );
  return result.rows[0]?.expectedQuantity ?? 0;
}

export async function recordPaymentDenominationLines(
  client: PoolClient,
  input: {
    tenantId: string;
    paymentId: string;
    lineType: 'RECEIVED' | 'CHANGE';
    lines: Array<{ denominationId: string; currency: string; quantity: number }>;
  }
) {
  for (const line of input.lines) {
    await client.query(
      `INSERT INTO payment_denomination_lines (
         tenant_id, payment_id, denomination_id, currency, line_type, quantity
       ) VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        input.tenantId, input.paymentId, line.denominationId, line.currency,
        input.lineType, line.quantity
      ]
    );
  }
}

export type CashSequenceKind = 'INCOME' | 'EGRESS';

/**
 * Ingresos y egresos son secuencias independientes por cajero (nunca
 * reutilizan números, protegidas contra duplicidad concurrente por el mismo
 * UPSERT+lock de fila que ya usaba la secuencia única). Persisten en
 * cash_cashier_sequences, ligada al cajero (no a Angular ni a la sesión), y
 * conservan historial aunque el usuario deje de ser cajero.
 */
export async function nextCashierSequence(
  client: PoolClient,
  input: { tenantId: string; cashierUserId: string; actorId: string; kind: CashSequenceKind }
) {
  const column = input.kind === 'INCOME' ? 'next_income_value' : 'next_egress_value';
  const prefixColumn = input.kind === 'INCOME' ? 'prefix_income' : 'prefix_egress';
  const result = await client.query(
    `INSERT INTO cash_cashier_sequences (
       tenant_id, cashier_user_id, prefix_income, next_income_value,
       prefix_egress, next_egress_value, updated_by
     ) VALUES (
       $1, $2,
       ${input.kind === 'INCOME' ? "'CJ', 2" : "'CJ', 1"},
       ${input.kind === 'EGRESS' ? "'EG', 2" : "'EG', 1"},
       $3
     )
     ON CONFLICT (tenant_id, cashier_user_id) DO UPDATE
       SET ${column} = cash_cashier_sequences.${column} + 1,
           updated_by = $3
     RETURNING ${prefixColumn} AS prefix, ${column} - 1 AS "assignedValue"`,
    [input.tenantId, input.cashierUserId, input.actorId]
  );
  const row = result.rows[0];
  return { prefix: row.prefix as string, sequenceNumber: Number(row.assignedValue) };
}

export async function cashierSequenceProfile(
  client: PoolClient,
  tenantId: string,
  cashierUserId: string
) {
  const result = await client.query(
    `SELECT prefix_income AS "prefixIncome", next_income_value AS "nextIncomeValue",
            income_status AS "incomeStatus",
            prefix_egress AS "prefixEgress", next_egress_value AS "nextEgressValue",
            egress_status AS "egressStatus",
            updated_at AS "updatedAt", updated_by AS "updatedBy"
     FROM cash_cashier_sequences
     WHERE tenant_id = $1 AND cashier_user_id = $2`,
    [tenantId, cashierUserId]
  );
  return result.rows[0] as {
    prefixIncome: string; nextIncomeValue: number; incomeStatus: string;
    prefixEgress: string; nextEgressValue: number; egressStatus: string;
    updatedAt: string; updatedBy: string | null;
  } | undefined;
}

/**
 * Configura una de las dos secuencias del cajero.
 *
 * Toca solo la que se indica: la otra conserva prefijo, próximo número y
 * estado. `nextValue` nunca puede retroceder —reemitiría recibos ya
 * entregados—; el disparador `cash_cashier_sequence_monotonic_066` lo
 * garantiza también fuera de la aplicación.
 */
export async function setCashierSequence(
  client: PoolClient,
  input: {
    tenantId: string;
    cashierUserId: string;
    kind: CashSequenceKind;
    prefix?: string;
    nextValue?: number;
    status?: 'ACTIVE' | 'SUSPENDED';
    actorId: string;
  }
) {
  const income = input.kind === 'INCOME';
  const prefixColumn = income ? 'prefix_income' : 'prefix_egress';
  const valueColumn = income ? 'next_income_value' : 'next_egress_value';
  const statusColumn = income ? 'income_status' : 'egress_status';
  const result = await client.query(
    `INSERT INTO cash_cashier_sequences (
       tenant_id, cashier_user_id, prefix_income, next_income_value,
       prefix_egress, next_egress_value, income_status, egress_status,
       updated_by
     ) VALUES (
       $1, $2,
       COALESCE(${income ? '$3' : 'NULL'}, 'CJ'),
       COALESCE(${income ? '$4' : 'NULL'}, 1),
       COALESCE(${income ? 'NULL' : '$3'}, 'EG'),
       COALESCE(${income ? 'NULL' : '$4'}, 1),
       COALESCE(${income ? '$5' : 'NULL'}, 'ACTIVE'),
       COALESCE(${income ? 'NULL' : '$5'}, 'ACTIVE'),
       $6
     )
     ON CONFLICT (tenant_id, cashier_user_id) DO UPDATE
       SET ${prefixColumn} = COALESCE($3, cash_cashier_sequences.${prefixColumn}),
           ${valueColumn} = COALESCE($4, cash_cashier_sequences.${valueColumn}),
           ${statusColumn} = COALESCE($5, cash_cashier_sequences.${statusColumn}),
           updated_by = $6
     RETURNING prefix_income AS "prefixIncome",
               next_income_value AS "nextIncomeValue",
               income_status AS "incomeStatus",
               prefix_egress AS "prefixEgress",
               next_egress_value AS "nextEgressValue",
               egress_status AS "egressStatus"`,
    [
      input.tenantId,
      input.cashierUserId,
      input.prefix ?? null,
      input.nextValue ?? null,
      input.status ?? null,
      input.actorId
    ]
  );
  return result.rows[0];
}


// --- Libro de billetes del oficial (118) ------------------------------------

export type OfficerDenominationSource =
  | 'OFFICER_ALLOCATION'
  | 'FUND_DELIVERY'
  | 'FUND_RETURN'
  | 'CASH_TRANSFER'
  /** 124: compensatorio de una diferencia de custodia (sobrante o faltante). */
  | 'DIFFERENCE_COMPENSATION'
  | 'CASH_TRANSFER_RETURN'
  | 'OFFICER_RETURN';

/**
 * Lo que el oficial tiene en la mano, billete a billete.
 *
 * Se alimenta de cada hecho que le entrega o le quita efectivo; el cierre de
 * su custodia compara lo que declara contra esto y no contra su propia
 * declaración. Una fila por (hecho, denominación): repetir el hecho no
 * duplica billetes.
 */
export async function recordOfficerDenominationMovements(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    custodyId: string;
    officerUserId: string;
    currency: string;
    direction: 'IN' | 'OUT';
    sourceType: OfficerDenominationSource;
    sourceId: string;
    operationalDate: string;
    actorId: string;
    lines: Array<{ denominationId: string; quantity: number }>;
  }
) {
  for (const line of input.lines) {
    if (line.quantity <= 0) continue;
    await client.query(
      `INSERT INTO cash_officer_denomination_movements (
         tenant_id, branch_id, custody_id, officer_user_id, denomination_id,
         currency, direction, quantity, source_type, source_id,
         operational_date, created_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$12)
       ON CONFLICT (tenant_id, custody_id, source_type, source_id, denomination_id)
       DO NOTHING`,
      [
        input.tenantId, input.branchId, input.custodyId, input.officerUserId,
        line.denominationId, input.currency, input.direction, line.quantity,
        input.sourceType, input.sourceId, input.operationalDate, input.actorId
      ]
    );
  }
}

export async function officerInventory(
  client: PoolClient,
  tenantId: string,
  custodyId: string
) {
  const result = await client.query(
    `SELECT
       denomination.id AS "denominationId",
       denomination.face_value::text AS "faceValue",
       denomination.currency,
       coalesce(sum(
         CASE WHEN movement.direction = 'IN' THEN movement.quantity
              ELSE -movement.quantity END
       ), 0)::int AS "expectedQuantity"
     FROM cash_officer_denomination_movements AS movement
     JOIN currency_denominations AS denomination
       ON denomination.id = movement.denomination_id
     WHERE movement.tenant_id = $1 AND movement.custody_id = $2
     GROUP BY denomination.id, denomination.face_value, denomination.currency
     HAVING coalesce(sum(
       CASE WHEN movement.direction = 'IN' THEN movement.quantity
            ELSE -movement.quantity END
     ), 0) <> 0
     ORDER BY denomination.face_value DESC`,
    [tenantId, custodyId]
  );
  return result.rows as Array<{
    denominationId: string;
    faceValue: string;
    currency: string;
    expectedQuantity: number;
  }>;
}

/** Rechaza un desglose que el oficial no tiene en la mano. */
export async function assertOfficerHasDenominations(
  client: PoolClient,
  tenantId: string,
  custodyId: string,
  lines: ReadonlyArray<{ denominationId: string; quantity: number }>
): Promise<void> {
  const inventory = await officerInventory(client, tenantId, custodyId);
  const available = new Map(inventory.map((row) => [row.denominationId, row.expectedQuantity]));
  for (const line of lines) {
    if (line.quantity > (available.get(line.denominationId) ?? 0)) {
      throw {
        status: 422,
        code: 'CASH_OFFICER_DENOMINATION_INSUFFICIENT',
        message: 'El oficial no tiene en su custodia esas unidades de una denominación.'
      };
    }
  }
}

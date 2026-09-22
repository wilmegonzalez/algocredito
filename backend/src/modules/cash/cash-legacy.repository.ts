import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';

export const cashLegacyRepository = repository;

export type LegacyCustody = 'VAULT' | 'CASHIER' | 'OFFICER';

export interface LegacyPendingRow {
  branchId: string;
  branchName: string;
  currency: string;
  custody: LegacyCustody;
  /** Lo que los cobros anteriores al módulo de Caja dejaron en la cuenta de control. */
  legacyBalance: string;
  /** Lo ya reconocido como saldo histórico por su trámite. */
  regularized: string;
  /** Lo que falta reconocer; mientras no sea cero, el período no cierra. */
  pending: string;
  /** Cuántos cobros lo explican, para que el trámite no se firme a ciegas. */
  payments: number;
}

/**
 * Efectivo histórico sin respaldo físico (128, M-legacy).
 *
 * Los cobros en efectivo sin jornada dejaron su importe en la cuenta de
 * control de la custodia, pero no existe jornada, movimiento ni billete que lo
 * respalde: no hubo caja por la que pasaran. Son los anteriores al módulo de
 * Caja (`LEGACY_UNLINKED`, marcados por la 049) y los que se registraron
 * mientras el módulo estuvo apagado (`DIRECT_OWNER`, `DIRECT_BYPASS`); con el
 * módulo encendido no pueden nacer más, porque el efectivo entra siempre por
 * una jornada abierta. Esta consulta separa ese importe del resto del saldo para que
 * la conciliación pueda distinguirlo de un descuadre real, y dice cuánto
 * queda por reconocer.
 */
export async function legacyCashPending(
  client: PoolClient,
  input: { tenantId: string; branchId?: string | null; currency?: string | null }
): Promise<LegacyPendingRow[]> {
  const result = await client.query(
    `WITH control AS (
       SELECT rol.role_code, rol.account_id,
              CASE rol.role_code
                WHEN 'VAULT_CASH_CONTROL' THEN 'VAULT'
                WHEN 'CASHIER_CASH_CONTROL' THEN 'CASHIER'
                ELSE 'OFFICER'
              END AS custody
         FROM accounting_account_roles rol
        WHERE rol.tenant_id = $1 AND rol.status = 'ACTIVE'
          AND rol.role_code IN ('VAULT_CASH_CONTROL', 'CASHIER_CASH_CONTROL', 'OFFICER_CASH_CONTROL')
     ),
     historico AS (
       SELECT linea.branch_id, asiento.currency, control.custody,
              sum(CASE WHEN linea.direction = 'DEBIT' THEN linea.amount ELSE -linea.amount END) AS importe,
              count(DISTINCT asiento.source_id) AS cobros
         FROM accounting_journal_lines linea
         JOIN accounting_journal_entries asiento
           ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
         JOIN payments pago ON pago.tenant_id = asiento.tenant_id AND pago.id = asiento.source_id
         JOIN control ON control.account_id = linea.account_id
        WHERE linea.tenant_id = $1 AND asiento.entry_kind = 'POSTING'
          AND asiento.source_type = 'payment' AND pago.method = 'CASH'
          AND pago.cash_session_id IS NULL
          AND pago.cash_link_status IN ('LEGACY_UNLINKED', 'DIRECT_OWNER', 'DIRECT_BYPASS')
        GROUP BY linea.branch_id, asiento.currency, control.custody
     ),
     reconocido AS (
       SELECT branch_id, currency, custody, sum(amount) AS importe
         FROM cash_legacy_regularizations
        WHERE tenant_id = $1 AND status = 'POSTED'
        GROUP BY branch_id, currency, custody
     ),
     alcance AS (
       /*
        * 129: las dos direcciones. Lo reconocido se une por fuera, no desde el
        * histórico: un reconocimiento sin histórico que lo explique tiene que
        * verse (sale con pendiente negativo) en vez de desaparecer del cálculo.
        */
       SELECT coalesce(h.branch_id, r.branch_id) AS branch_id,
              coalesce(h.currency, r.currency) AS currency,
              coalesce(h.custody, r.custody) AS custody,
              coalesce(h.importe, 0) AS historico,
              coalesce(r.importe, 0) AS reconocido,
              coalesce(h.cobros, 0) AS cobros
         FROM historico h
         FULL JOIN reconocido r
           ON r.branch_id = h.branch_id AND r.currency = h.currency AND r.custody = h.custody
     )
     SELECT a.branch_id AS "branchId", sucursal.name AS "branchName", a.currency, a.custody,
            a.historico::numeric(18,2)::text AS "legacyBalance",
            a.reconocido::numeric(18,2)::text AS regularized,
            (a.historico - a.reconocido)::numeric(18,2)::text AS pending,
            a.cobros::int AS payments
       FROM alcance a
       JOIN branches sucursal ON sucursal.tenant_id = $1 AND sucursal.id = a.branch_id
      WHERE ($2::uuid IS NULL OR a.branch_id = $2)
        AND ($3::text IS NULL OR a.currency = $3)
      ORDER BY sucursal.name, a.currency, a.custody`,
    [input.tenantId, input.branchId ?? null, input.currency ?? null]
  );
  return result.rows as LegacyPendingRow[];
}

/** El expediente del reconocimiento: inmutable, con actor, motivo y fecha. */
export async function insertRegularization(
  client: PoolClient,
  input: {
    tenantId: string; branchId: string; currency: string; custody: LegacyCustody;
    amount: string; reason: string; operationalDate: string;
    evidence: Record<string, unknown>; actorId: string;
  }
) {
  const result = await client.query(
    `INSERT INTO cash_legacy_regularizations
       (tenant_id, branch_id, currency, custody, amount, reason, operational_date, evidence, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8::jsonb,$9)
     RETURNING id, branch_id AS "branchId", currency, custody, amount::text AS amount,
               reason, operational_date::text AS "operationalDate", created_by AS "createdBy",
               created_at AS "createdAt"`,
    [
      input.tenantId, input.branchId, input.currency, input.custody, input.amount,
      input.reason, input.operationalDate, JSON.stringify(input.evidence), input.actorId
    ]
  );
  return result.rows[0] as {
    id: string; branchId: string; currency: string; custody: LegacyCustody;
    amount: string; reason: string; operationalDate: string; createdBy: string; createdAt: string;
  };
}

/** Lo ya reconocido, para consultarlo y para no repetirlo. */
export async function listRegularizations(
  client: PoolClient,
  input: { tenantId: string; branchId?: string | null; currency?: string | null }
) {
  const result = await client.query(
    `SELECT regularizacion.id, regularizacion.branch_id AS "branchId", sucursal.name AS "branchName",
            regularizacion.currency, regularizacion.custody, regularizacion.amount::text AS amount,
            regularizacion.reason, regularizacion.operational_date::text AS "operationalDate",
            regularizacion.evidence, regularizacion.created_by AS "createdBy",
            regularizacion.created_at AS "createdAt"
       FROM cash_legacy_regularizations regularizacion
       JOIN branches sucursal ON sucursal.tenant_id = regularizacion.tenant_id AND sucursal.id = regularizacion.branch_id
      WHERE regularizacion.tenant_id = $1
        AND ($2::uuid IS NULL OR regularizacion.branch_id = $2)
        AND ($3::text IS NULL OR regularizacion.currency = $3)
      ORDER BY regularizacion.created_at DESC`,
    [input.tenantId, input.branchId ?? null, input.currency ?? null]
  );
  return result.rows;
}

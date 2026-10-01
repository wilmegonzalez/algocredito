import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import { moneyToMinor } from '../../shared/money.js';
import type { ChargeRuleSnapshot, TaxCodeSnapshot } from './fiscal.logic.js';

/** Acceso a datos de la capa fiscal (142): configuración vigente y lecturas del mayor. */
export const fiscalRepository = repository;

export async function ensureDefaults(client: PoolClient, tenantId: string) {
  await client.query('SELECT fiscal_seed_defaults_142($1)', [tenantId]);
}

// ---------------------------------------------------------------------------
// Lecturas de configuración.
// ---------------------------------------------------------------------------

export const PROFILE_COLUMNS = `id, version, status, effective_from::text AS "effectiveFrom", taxpayer_kind AS "taxpayerKind",
  taxpayer_id_type AS "taxpayerIdType", taxpayer_id AS "taxpayerId", legal_name AS "legalName",
  economic_activity_code AS "economicActivityCode", economic_activity AS "economicActivity", sector,
  tax_regime AS "taxRegime", income_tax_form AS "incomeTaxForm", ir2_statement_profile AS "ir2StatementProfile",
  fiscal_issuer_mode AS "fiscalIssuerMode", itbis_registered AS "itbisRegistered",
  consumer_id_threshold::text AS "consumerIdThreshold", fiscal_year_end_month AS "fiscalYearEndMonth",
  change_reason AS "changeReason", created_at AS "createdAt", superseded_at AS "supersededAt"`;

export interface FiscalProfile {
  id: string; version: number; taxpayerKind: 'PERSON' | 'COMPANY'; taxpayerId: string; legalName: string;
  incomeTaxForm: 'IR1' | 'IR2'; ir2StatementProfile: 'A1_B1' | 'A2_B2' | null;
  fiscalIssuerMode: 'NONE' | 'NCF' | 'ECF' | 'MIXED'; consumerIdThreshold: string; fiscalYearEndMonth: number;
}

export async function activeProfile(client: PoolClient, tenantId: string): Promise<FiscalProfile | undefined> {
  const result = await client.query(
    `SELECT ${PROFILE_COLUMNS} FROM fiscal_tax_profiles WHERE tenant_id=$1 AND status='ACTIVE'`, [tenantId]);
  return result.rows[0];
}

export async function activeTaxCodes(client: PoolClient, tenantId: string): Promise<TaxCodeSnapshot[]> {
  const result = await client.query(
    `SELECT id, code, tax_kind AS "taxKind", treatment, rate::text AS rate, applies_to AS "appliesTo"
       FROM fiscal_tax_codes WHERE tenant_id=$1 AND status='ACTIVE' ORDER BY code`, [tenantId]);
  return result.rows;
}

export async function activeChargeRules(client: PoolClient, tenantId: string): Promise<ChargeRuleSnapshot[]> {
  const result = await client.query(
    `SELECT charge_category AS "chargeCategory", tax_code AS "taxCode", item_kind AS "itemKind",
            income_type AS "incomeType"
       FROM fiscal_charge_tax_rules WHERE tenant_id=$1 AND status='ACTIVE'`, [tenantId]);
  return result.rows;
}

export async function mappedAccounts(client: PoolClient, tenantId: string, purpose: string) {
  return (await client.query(
    `SELECT m.account_id AS "accountId", a.code FROM fiscal_tax_account_mappings m
       JOIN accounting_chart_of_accounts a ON a.tenant_id=m.tenant_id AND a.id=m.account_id
      WHERE m.tenant_id=$1 AND m.purpose=$2 AND m.status='ACTIVE'`, [tenantId, purpose])).rows as Array<{ accountId: string; code: string }>;
}

/** Movimiento del mayor (débitos − créditos) de unas cuentas en un rango. */
export async function ledgerMovement(client: PoolClient, tenantId: string, accountIds: string[], from: string, to: string) {
  if (!accountIds.length) return 0n;
  const row = (await client.query(
    `SELECT coalesce(sum(CASE WHEN l.direction='DEBIT' THEN l.amount ELSE -l.amount END),0)::text AS movement
       FROM accounting_journal_lines l JOIN accounting_journal_entries e ON e.tenant_id=l.tenant_id AND e.id=l.entry_id
      WHERE l.tenant_id=$1 AND l.account_id = ANY($2::uuid[]) AND e.entry_kind='POSTING'
        AND e.operational_date BETWEEN $3::date AND $4::date`, [tenantId, accountIds, from, to])).rows[0];
  return moneyToMinor(row.movement);
}

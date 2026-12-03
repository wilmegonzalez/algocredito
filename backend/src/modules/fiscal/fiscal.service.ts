import type { Request } from 'express';
import { z } from 'zod';
import type { PoolClient } from 'pg';
import {
  activeChargeRules, activeProfile, activeTaxCodes, ensureDefaults, fiscalRepository, ledgerMovement, mappedAccounts,
  PROFILE_COLUMNS, type FiscalProfile
} from './fiscal.repository.js';
import { assertAuthorizedBranch, branchContextOf } from '../branches/branch-access.service.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { isValidDominicanCedula, isValidDominicanRnc } from '../../shared/dominican.js';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import { PRODUCT_CHARGE_CATEGORIES } from '../accounting/loan-accounting.logic.js';
import { trialBalance } from '../accounting/accounting.repository.js';
import {
  FISCAL_DOCUMENT_TYPES, FiscalRuleError, buildFiscalReport, computeIr2, derivedAdjustments, documentTotals,
  fiscalYearRange, isNoteKind, paymentDocumentLines, paymentFiscalParts, periodRange,
  type ChargeRuleSnapshot, type FiscalLineDraft, type FiscalReportCode, type FiscalReportDocument,
  type TaxCodeSnapshot
} from './fiscal.logic.js';
import {
  adjustmentSchema, chargeRuleSchema, depreciationSchema, documentListSchema, exportListSchema, exportSchema,
  fileExportSchema, ir2LineSchema, ir2MappingSchema, issuedDocumentSchema, nondeductibleSchema,
  paymentBatchSchema, paymentDocumentSchema, receivedDocumentSchema, reportCodeSchema, reportPeriodSchema,
  sequenceSchema, taxAccountSchema, taxCodeSchema, taxProfileSchema, voidFactSchema, voidSchema, yearQuerySchema
} from './fiscal.schemas.js';
import { DETAILED_REPORT_FORMATS } from '../reports/report-catalog.js';
import { renderDetailedReport } from '../reports/report-export.service.js';
import { clientNameSql } from '../../shared/client-display-name.js';

/**
 * Capa fiscal dominicana (142). Documenta hechos que ya existen (cobros,
 * gastos) con comprobantes fiscales, exporta los formatos de envío de datos y
 * calcula el IR-2 desde el mayor más ajustes fiscales. Nunca escribe en el
 * mayor ni presenta nada a la DGII.
 */

type Fail = { status: number; code: string; message: string; details?: unknown };
function fail(status: number, code: string, message: string, details?: unknown): never {
  throw { status, code, message, ...(details === undefined ? {} : { details }) } satisfies Fail;
}

async function requireProfile(client: PoolClient, tenantId: string, forNewDocument=false) {
  const profile = await activeProfile(client, tenantId);
  if (!profile) fail(409, 'FISCAL_PROFILE_REQUIRED', 'Configura primero el perfil tributario de la empresa.');
  if(forNewDocument){
    const issuer=(await client.query('SELECT tax_id,legal_name FROM financial_organizations_177 WHERE id=$1',[tenantId])).rows[0];
    if(issuer?.tax_id!==profile.taxpayerId || issuer?.legal_name!==profile.legalName)
      fail(409,'FISCAL_OPERATOR_PROFILE_REVIEW_REQUIRED','Actualiza el perfil tributario con la identidad vigente de la operadora antes de emitir nuevos comprobantes. Los documentos anteriores se conservan.');
  }
  return profile;
}

/** Los formatos, el IR-2 y la configuración son de la empresa, no de una sucursal. */
function requireCompanyScope(req: Request) {
  if (!branchContextOf(req).canViewAll) {
    fail(403, 'FISCAL_COMPANY_SCOPE_REQUIRED', 'La información fiscal es de toda la empresa: requiere acceso a todas las sucursales.');
  }
}

export async function getFiscalOverview(req: Request) {
  const auth = authOf(req);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    await ensureDefaults(client, auth.tenantId);
    const organization = (await client.query(
      `SELECT entity_type AS "entityType", tax_id_type AS "taxIdType", tax_id AS "taxId", legal_name AS "legalName",
              identity_declared_at IS NOT NULL AS "identityDeclared"
         FROM financial_organizations_177 WHERE id=$1`, [auth.tenantId])).rows[0];
    const profiles = await client.query(
      `SELECT ${PROFILE_COLUMNS} FROM fiscal_tax_profiles WHERE tenant_id=$1 ORDER BY version DESC`, [auth.tenantId]);
    const taxCodes = await client.query(
      `SELECT id, code, version, status, effective_from::text AS "effectiveFrom", tax_kind AS "taxKind", treatment,
              rate::text AS rate, applies_to AS "appliesTo", description, legal_basis AS "legalBasis",
              is_default AS "isDefault", change_reason AS "changeReason", created_at AS "createdAt"
         FROM fiscal_tax_codes WHERE tenant_id=$1 ORDER BY code, version DESC`, [auth.tenantId]);
    const rules = await client.query(
      `SELECT id, charge_category AS "chargeCategory", version, status, tax_code AS "taxCode",
              item_kind AS "itemKind", income_type AS "incomeType", change_reason AS "changeReason",
              created_at AS "createdAt"
         FROM fiscal_charge_tax_rules WHERE tenant_id=$1 ORDER BY charge_category, version DESC`, [auth.tenantId]);
    const taxAccounts = await client.query(
      `SELECT m.id, m.purpose, m.account_id AS "accountId", a.code AS "accountCode", a.name AS "accountName", m.status
         FROM fiscal_tax_account_mappings m JOIN accounting_chart_of_accounts a
           ON a.tenant_id=m.tenant_id AND a.id=m.account_id
        WHERE m.tenant_id=$1 ORDER BY m.purpose, a.code`, [auth.tenantId]);
    const sequences = await client.query(
      `SELECT id, document_type AS "documentType", range_from::text AS "rangeFrom", range_to::text AS "rangeTo",
              next_number::text AS "nextNumber", valid_until::text AS "validUntil",
              authorization_reference AS "authorizationReference", status,
              (range_to - next_number + 1)::text AS remaining
         FROM fiscal_ncf_sequences WHERE tenant_id=$1 ORDER BY document_type, range_from`, [auth.tenantId]);
    const activeRules = new Set(rules.rows.filter((row) => row.status === 'ACTIVE').map((row) => row.chargeCategory));
    return {
      organization,
      profile: profiles.rows.find((row) => row.status === 'ACTIVE') ?? null,
      profileHistory: profiles.rows,
      taxCodes: taxCodes.rows,
      chargeRules: rules.rows,
      unclassifiedCategories: ['INTEREST', 'LATE_FEE', ...PRODUCT_CHARGE_CATEGORIES.filter((item) => item !== 'TAX')]
        .filter((category) => !activeRules.has(category)),
      taxAccounts: taxAccounts.rows,
      sequences: sequences.rows,
      documentTypes: Object.entries(FISCAL_DOCUMENT_TYPES).map(([code, type]) => ({ code, ...type }))
    };
  });
}

// ---------------------------------------------------------------------------
// Publicación de configuración versionada.
// ---------------------------------------------------------------------------

export async function publishTaxProfile(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const data = taxProfileSchema.parse(req.body);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const organization = (await client.query(
      `SELECT entity_type, tax_id_type, tax_id, legal_name, identity_declared_at FROM financial_organizations_177 WHERE id=$1`,
      [auth.tenantId])).rows[0];
    if (!organization?.identity_declared_at) {
      fail(409, 'FISCAL_IDENTITY_NOT_DECLARED', 'Declara primero la identidad fiscal (RNC o cédula) de la empresa.');
    }
    if (organization.entity_type === 'PERSON' && data.ir2StatementProfile) {
      fail(422, 'FISCAL_IR2_PROFILE_NOT_APPLICABLE', 'Una persona física declara IR-1: no aplica perfil del IR-2.');
    }
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('fiscal_tax_profile:' || $1::text, 142))`, [auth.tenantId]);
    await client.query(
      `UPDATE fiscal_tax_profiles SET status='SUPERSEDED', superseded_at=now(), superseded_by=$2
        WHERE tenant_id=$1 AND status='ACTIVE'`, [auth.tenantId, auth.userId]);
    const inserted = await client.query(
      `INSERT INTO fiscal_tax_profiles
         (tenant_id, version, effective_from, taxpayer_kind, taxpayer_id_type, taxpayer_id, legal_name,
          economic_activity_code, economic_activity, sector, tax_regime, income_tax_form, ir2_statement_profile,
          fiscal_issuer_mode, itbis_registered, consumer_id_threshold, fiscal_year_end_month, change_reason, created_by)
       SELECT $1, coalesce(max(version),0)+1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18
         FROM fiscal_tax_profiles WHERE tenant_id=$1
       RETURNING id, version`,
      [auth.tenantId, data.effectiveFrom, organization.entity_type, organization.tax_id_type, organization.tax_id,
        organization.legal_name, data.economicActivityCode ?? null, data.economicActivity, data.sector, data.taxRegime,
        organization.entity_type === 'PERSON' ? 'IR1' : 'IR2', data.ir2StatementProfile ?? null,
        data.fiscalIssuerMode, data.itbisRegistered, data.consumerIdThreshold, data.fiscalYearEndMonth,
        data.changeReason, auth.userId]);
    await ensureDefaults(client, auth.tenantId);
    await audit(client, auth.tenantId, auth.userId, 'FISCAL_TAX_PROFILE_PUBLISHED', 'fiscal-tax-profile',
      inserted.rows[0].id, { version: inserted.rows[0].version, issuerMode: data.fiscalIssuerMode,
        ir2StatementProfile: data.ir2StatementProfile ?? null });
    return activeProfile(client, auth.tenantId);
  });
}

export async function publishTaxCode(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const data = taxCodeSchema.parse(req.body);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    await ensureDefaults(client, auth.tenantId);
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('fiscal_tax_code:' || $1::text || ':' || $2, 142))`,
      [auth.tenantId, data.code]);
    await client.query(
      `UPDATE fiscal_tax_codes SET status='SUPERSEDED', superseded_at=now(), superseded_by=$3
        WHERE tenant_id=$1 AND code=$2 AND status='ACTIVE'`, [auth.tenantId, data.code, auth.userId]);
    const inserted = await client.query(
      `INSERT INTO fiscal_tax_codes (tenant_id, code, version, effective_from, tax_kind, treatment, rate, applies_to,
                                     description, legal_basis, change_reason, created_by)
       SELECT $1::uuid, $2::text, coalesce(max(version),0)+1, $3::date, $4::text, $5::text, $6::numeric, $7::text,
              $8::text, $9::text, $10::text, $11::uuid
         FROM fiscal_tax_codes WHERE tenant_id=$1::uuid AND code=$2::text
       RETURNING id, version`,
      [auth.tenantId, data.code, data.effectiveFrom, data.taxKind, data.treatment, data.rate, data.appliesTo,
        data.description, data.legalBasis ?? null, data.changeReason, auth.userId]);
    await audit(client, auth.tenantId, auth.userId, 'FISCAL_TAX_CODE_PUBLISHED', 'fiscal-tax-code', inserted.rows[0].id,
      { code: data.code, version: inserted.rows[0].version, treatment: data.treatment, rate: data.rate });
    return { id: inserted.rows[0].id, code: data.code, version: inserted.rows[0].version };
  });
}

export async function publishChargeRule(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const data = chargeRuleSchema.parse(req.body);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    await ensureDefaults(client, auth.tenantId);
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('fiscal_charge_rule:' || $1::text || ':' || $2, 142))`,
      [auth.tenantId, data.chargeCategory]);
    await client.query(
      `UPDATE fiscal_charge_tax_rules SET status='SUPERSEDED', superseded_at=now(), superseded_by=$3
        WHERE tenant_id=$1 AND charge_category=$2 AND status='ACTIVE'`, [auth.tenantId, data.chargeCategory, auth.userId]);
    const inserted = await client.query(
      `INSERT INTO fiscal_charge_tax_rules (tenant_id, charge_category, version, tax_code, item_kind, income_type,
                                            change_reason, created_by)
       SELECT $1::uuid, $2::text, coalesce(max(version),0)+1, $3::text, $4::text, $5::text, $6::text, $7::uuid
         FROM fiscal_charge_tax_rules WHERE tenant_id=$1::uuid AND charge_category=$2::text
       RETURNING id, version`,
      [auth.tenantId, data.chargeCategory, data.taxCode, data.itemKind, data.incomeType, data.changeReason, auth.userId]);
    await audit(client, auth.tenantId, auth.userId, 'FISCAL_CHARGE_RULE_PUBLISHED', 'fiscal-charge-rule',
      inserted.rows[0].id, { chargeCategory: data.chargeCategory, taxCode: data.taxCode, version: inserted.rows[0].version });
    return { id: inserted.rows[0].id, chargeCategory: data.chargeCategory, version: inserted.rows[0].version };
  });
}

export async function addTaxAccount(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const data = taxAccountSchema.parse(req.body);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const result = await client.query(
      `INSERT INTO fiscal_tax_account_mappings (tenant_id, purpose, account_id, created_by)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (tenant_id, purpose, account_id) DO UPDATE SET status='ACTIVE'
       RETURNING id, purpose, account_id AS "accountId", status`,
      [auth.tenantId, data.purpose, data.accountId, auth.userId]);
    await audit(client, auth.tenantId, auth.userId, 'FISCAL_TAX_ACCOUNT_MAPPED', 'fiscal-tax-account', result.rows[0].id,
      { purpose: data.purpose, accountId: data.accountId });
    return result.rows[0];
  });
}

export async function deactivateTaxAccount(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const id = uuid.parse(req.params.mappingId);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const result = await client.query(
      `UPDATE fiscal_tax_account_mappings SET status='INACTIVE' WHERE tenant_id=$1 AND id=$2
       RETURNING id, purpose, account_id AS "accountId", status`, [auth.tenantId, id]);
    if (!result.rowCount) fail(404, 'FISCAL_TAX_ACCOUNT_NOT_FOUND', 'Mapeo no encontrado.');
    await audit(client, auth.tenantId, auth.userId, 'FISCAL_TAX_ACCOUNT_UNMAPPED', 'fiscal-tax-account', id, {});
    return result.rows[0];
  });
}

// ---------------------------------------------------------------------------
// Secuencias NCF / e-NCF.
// ---------------------------------------------------------------------------

export async function createSequence(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const data = sequenceSchema.parse(req.body);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const result = await client.query(
      `INSERT INTO fiscal_ncf_sequences (tenant_id, document_type, range_from, range_to, next_number, valid_until,
                                         authorization_reference, created_by)
       VALUES ($1,$2,$3,$4,$3,$5,$6,$7) RETURNING id`,
      [auth.tenantId, data.documentType, data.rangeFrom, data.rangeTo, data.validUntil ?? null,
        data.authorizationReference, auth.userId]);
    await audit(client, auth.tenantId, auth.userId, 'FISCAL_SEQUENCE_AUTHORIZED', 'fiscal-sequence', result.rows[0].id,
      { documentType: data.documentType, rangeFrom: data.rangeFrom, rangeTo: data.rangeTo });
    return { id: result.rows[0].id, ...data };
  });
}

export async function closeSequence(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const id = uuid.parse(req.params.sequenceId);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const result = await client.query(
      `UPDATE fiscal_ncf_sequences SET status='CLOSED', closed_at=now(), closed_by=$3
        WHERE tenant_id=$1 AND id=$2 AND status='ACTIVE' RETURNING id`, [auth.tenantId, id, auth.userId]);
    if (!result.rowCount) fail(409, 'FISCAL_SEQUENCE_NOT_ACTIVE', 'La secuencia no está activa.');
    await audit(client, auth.tenantId, auth.userId, 'FISCAL_SEQUENCE_CLOSED', 'fiscal-sequence', id, {});
    return { id, status: 'CLOSED' };
  });
}

/** Anula el siguiente número sin usarlo (comprobante dañado o saltado): va al 608. */
export async function voidNextNumber(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const id = uuid.parse(req.params.sequenceId);
  const data = voidSchema.parse(req.body);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const sequence = (await client.query(
      `SELECT document_type, next_number, range_to, status FROM fiscal_ncf_sequences
        WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [auth.tenantId, id])).rows[0];
    if (!sequence || sequence.status !== 'ACTIVE' || BigInt(sequence.next_number) > BigInt(sequence.range_to)) {
      fail(409, 'FISCAL_SEQUENCE_UNAVAILABLE', 'La secuencia no tiene números disponibles.');
    }
    const width = String(sequence.document_type).startsWith('B') ? 8 : 10;
    const ncf = `${sequence.document_type}${String(sequence.next_number).padStart(width, '0')}`;
    await client.query(`UPDATE fiscal_ncf_sequences SET next_number=next_number+1 WHERE tenant_id=$1 AND id=$2`,
      [auth.tenantId, id]);
    const inserted = await client.query(
      `INSERT INTO fiscal_ncf_voids (tenant_id, sequence_id, ncf, void_date, void_reason_code, void_reason, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [auth.tenantId, id, ncf, data.voidDate, data.voidReasonCode, data.reason, auth.userId]);
    await audit(client, auth.tenantId, auth.userId, 'FISCAL_NCF_VOIDED', 'fiscal-ncf-void', inserted.rows[0].id,
      { ncf, reasonCode: data.voidReasonCode });
    return { id: inserted.rows[0].id, ncf, voidDate: data.voidDate, voidReasonCode: data.voidReasonCode };
  });
}

// ---------------------------------------------------------------------------
// Documentos fiscales.
// ---------------------------------------------------------------------------

const DOCUMENT_COLUMNS = `d.id, d.branch_id AS "branchId", d.direction, d.document_type AS "documentType",
  d.document_kind AS "documentKind", d.ncf, d.issue_date::text AS "issueDate", d.currency,
  d.exchange_rate::text AS "exchangeRate", d.counterparty_id_type AS "counterpartyIdType",
  d.counterparty_tax_id AS "counterpartyTaxId", d.counterparty_name AS "counterpartyName",
  d.counterparty_country AS "counterpartyCountry", d.client_id AS "clientId", d.income_type AS "incomeType",
  d.expense_type AS "expenseType", d.payment_method AS "paymentMethod", d.goods_amount::text AS "goodsAmount",
  d.services_amount::text AS "servicesAmount", d.taxable_amount::text AS "taxableAmount",
  d.exempt_amount::text AS "exemptAmount", d.subtotal::text AS subtotal, d.itbis_amount::text AS "itbisAmount",
  d.itbis_withheld::text AS "itbisWithheld", d.itbis_to_cost::text AS "itbisToCost",
  d.isr_withheld::text AS "isrWithheld", d.isr_withholding_type AS "isrWithholdingType",
  d.selective_tax::text AS "selectiveTax", d.other_taxes::text AS "otherTaxes", d.legal_tip::text AS "legalTip",
  d.total_amount::text AS "totalAmount", d.payment_date::text AS "paymentDate",
  d.withholding_date::text AS "withholdingDate", d.status, d.void_reason_code AS "voidReasonCode",
  d.void_reason AS "voidReason", d.void_date::text AS "voidDate", d.modified_document_id AS "modifiedDocumentId",
  d.modified_ncf AS "modifiedNcf", d.replaces_document_id AS "replacesDocumentId", d.ecf_status AS "ecfStatus",
  d.source_type AS "sourceType", d.source_id AS "sourceId", d.journal_entry_id AS "journalEntryId",
  j.entry_number::text AS "journalEntryNumber", d.notes, d.created_at AS "createdAt"`;

async function documentById(client: PoolClient, tenantId: string, id: string) {
  const document = (await client.query(
    `SELECT ${DOCUMENT_COLUMNS}
       FROM fiscal_documents d
       LEFT JOIN accounting_journal_entries j ON j.tenant_id=d.tenant_id AND j.id=d.journal_entry_id
      WHERE d.tenant_id=$1 AND d.id=$2`, [tenantId, id])).rows[0];
  if (!document) return undefined;
  const lines = await client.query(
    `SELECT l.line_number AS "lineNumber", l.description, l.item_kind AS "itemKind",
            l.charge_category AS "chargeCategory", c.code AS "taxCode", l.treatment, l.rate::text AS rate,
            l.base_amount::text AS "baseAmount", l.itbis_amount::text AS "itbisAmount"
       FROM fiscal_document_lines l JOIN fiscal_tax_codes c ON c.tenant_id=l.tenant_id AND c.id=l.tax_code_id
      WHERE l.tenant_id=$1 AND l.document_id=$2 ORDER BY l.line_number`, [tenantId, id]);
  return { ...document, lines: lines.rows };
}

interface DocumentInsert {
  tenantId: string; branchId: string; direction: 'ISSUED' | 'RECEIVED'; documentType: string; ncf: string;
  sequenceId: string | null; issueDate: string; currency: string; exchangeRate: string;
  counterparty: { idType: string; taxId: string | null; name: string | null; country: string | null };
  clientId: string | null; incomeType: string | null; expenseType: string | null; paymentMethod: string;
  lines: FiscalLineDraft[]; itbisWithheld: bigint; itbisToCost: bigint; isrWithheld: bigint;
  isrWithholdingType: string | null; selectiveTax: bigint; otherTaxes: bigint; legalTip: bigint;
  paymentDate: string | null; withholdingDate: string | null; modifiedDocumentId: string | null;
  modifiedNcf: string | null; replacesDocumentId: string | null; sourceType: string; sourceId: string | null;
  journalEntryId: string | null; idempotencyKey: string; notes: string | null; actorId: string;
}

async function insertDocument(client: PoolClient, input: DocumentInsert) {
  const totals = documentTotals(input.lines);
  const money = minorToMoneyText;
  const inserted = await client.query(
    `INSERT INTO fiscal_documents
       (tenant_id, branch_id, direction, document_type, document_kind, ncf, sequence_id, issue_date, currency,
        exchange_rate, counterparty_id_type, counterparty_tax_id, counterparty_name, counterparty_country, client_id,
        income_type, expense_type, payment_method, goods_amount, services_amount, taxable_amount, exempt_amount,
        itbis_amount, itbis_withheld, itbis_to_cost, isr_withheld, isr_withholding_type, selective_tax, other_taxes,
        legal_tip, payment_date, withholding_date, modified_document_id, modified_ncf, replaces_document_id,
        ecf_status, source_type, source_id, journal_entry_id, idempotency_key, notes, created_by)
     VALUES ($1,$2,$3,$4,'INVOICE',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,
             $26,$27,$28,$29,$30,$31,$32,$33,$34,'NOT_APPLICABLE',$35,$36,$37,$38,$39,$40)
     RETURNING id`,
    [input.tenantId, input.branchId, input.direction, input.documentType, input.ncf, input.sequenceId,
      input.issueDate, input.currency, input.exchangeRate, input.counterparty.idType, input.counterparty.taxId,
      input.counterparty.name, input.counterparty.country, input.clientId, input.incomeType, input.expenseType,
      input.paymentMethod, money(totals.goods), money(totals.services), money(totals.taxable), money(totals.exempt),
      money(totals.itbis), money(input.itbisWithheld), money(input.itbisToCost), money(input.isrWithheld),
      input.isrWithholdingType, money(input.selectiveTax), money(input.otherTaxes), money(input.legalTip),
      input.paymentDate, input.withholdingDate, input.modifiedDocumentId, input.modifiedNcf,
      input.replacesDocumentId, input.sourceType, input.sourceId, input.journalEntryId, input.idempotencyKey,
      input.notes, input.actorId]);
  const documentId = inserted.rows[0].id as string;
  let lineNumber = 0;
  for (const line of input.lines) {
    lineNumber += 1;
    await client.query(
      `INSERT INTO fiscal_document_lines (tenant_id, document_id, line_number, description, item_kind, charge_category,
                                          tax_code_id, treatment, rate, base_amount, itbis_amount)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [input.tenantId, documentId, lineNumber, line.description, line.itemKind, line.chargeCategory, line.taxCodeId,
        line.treatment, line.rate, money(line.baseMinor), money(line.itbisMinor)]);
  }
  return documentId;
}

async function existingByIdempotency(client: PoolClient, tenantId: string, key: string) {
  const row = (await client.query(
    `SELECT id, source_type AS "sourceType", source_id AS "sourceId", document_type AS "documentType", direction
       FROM fiscal_documents WHERE tenant_id=$1 AND idempotency_key=$2`, [tenantId, key])).rows[0];
  return row as { id: string; sourceType: string; sourceId: string | null; documentType: string; direction: string } | undefined;
}

const PAYMENT_METHOD: Record<string, string> = {
  CASH: 'CASH', TRANSFER: 'BANK', BANK_DEPOSIT: 'BANK', CHECK: 'BANK', DIRECT_DEBIT: 'BANK', DIGITAL: 'BANK',
  CARD: 'CARD', OTHER: 'OTHER'
};

function clientCounterparty(row: { documentType: string | null; documentNumber: string | null; name: string }) {
  const digits = (row.documentNumber ?? '').replace(/\D/g, '');
  if (row.documentType === 'RNC' && isValidDominicanRnc(digits)) return { idType: 'RNC', taxId: digits, name: row.name, country: null };
  if (row.documentType === 'CEDULA' && isValidDominicanCedula(digits)) return { idType: 'CEDULA', taxId: digits, name: row.name, country: null };
  return { idType: 'NONE', taxId: null, name: row.name, country: null };
}

/** Comprobante de venta de un cobro: lo que el cobro repartió fuera del capital. */
async function issueForPayment(
  client: PoolClient,
  input: { tenantId: string; actorId: string; paymentId: string; documentType: string; exchangeRate?: string;
    idempotencyKey: string; authorizeBranch?: (branchId: string) => void }
) {
  const replay = await existingByIdempotency(client, input.tenantId, input.idempotencyKey);
  if (replay) {
    if (replay.sourceType !== 'payment' || replay.sourceId !== input.paymentId || replay.documentType !== input.documentType) {
      fail(409, 'IDEMPOTENCY_CONFLICT', 'La clave ya pertenece a otro comprobante.');
    }
    return { ...(await documentById(client, input.tenantId, replay.id)), idempotentReplay: true };
  }
  const type = FISCAL_DOCUMENT_TYPES[input.documentType]!;
  if (type.issuer !== 'SELLER' || isNoteKind(type.kind) || type.kind === 'EXPORT') {
    fail(422, 'FISCAL_DOCUMENT_TYPE_NOT_ALLOWED', 'Un cobro se documenta con factura de crédito fiscal, consumo, régimen especial o gubernamental.');
  }
  const profile = await requireProfile(client, input.tenantId,true);
  const payment = (await client.query(
    `SELECT p.id, p.status::text AS status, p.currency, p.operational_date::text AS "operationalDate",
            p.method::text AS method, p.loan_id AS "loanId",
            coalesce(p.collection_branch_id, l.servicing_branch_id) AS "branchId", l.charges,
            c.id AS "clientId", c.document_type AS "documentType", c.document_number AS "documentNumber",
            ${clientNameSql('c')} AS name,
            coalesce(sum(a.interest_amount),0)::text AS interest, coalesce(sum(a.late_fee_amount),0)::text AS "lateFee",
            coalesce(sum(a.charges_amount),0)::text AS charges_paid, coalesce(sum(a.other_amount),0)::text AS other
       FROM payments p
       JOIN loans l ON l.tenant_id=p.tenant_id AND l.id=p.loan_id
       JOIN clients c ON c.tenant_id=l.tenant_id AND c.id=l.client_id
       LEFT JOIN payment_allocations a ON a.tenant_id=p.tenant_id AND a.payment_id=p.id
      WHERE p.tenant_id=$1 AND p.id=$2
      GROUP BY p.id, l.servicing_branch_id, l.charges, c.id`, [input.tenantId, input.paymentId])).rows[0];
  if (!payment) fail(404, 'PAYMENT_NOT_FOUND', 'Cobro no encontrado.');
  input.authorizeBranch?.(payment.branchId);
  if (payment.status !== 'CONFIRMED') fail(409, 'FISCAL_SOURCE_INVALID', 'Solo un cobro confirmado se documenta.');
  // Serializa emisiones del mismo cobro; el índice único es la última defensa.
  await client.query(`SELECT 1 FROM payments WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [input.tenantId, input.paymentId]);
  const live = (await client.query(
    `SELECT id, ncf FROM fiscal_documents WHERE tenant_id=$1 AND source_type='payment' AND source_id=$2
        AND status='VALID' AND document_kind NOT IN ('DEBIT_NOTE','CREDIT_NOTE')`,
    [input.tenantId, input.paymentId])).rows[0];
  if (live) fail(409, 'FISCAL_SOURCE_ALREADY_DOCUMENTED', `El cobro ya tiene el comprobante ${live.ncf}.`, { documentId: live.id });
  const rawCharges = Array.isArray(payment.charges) ? payment.charges as Array<Record<string, unknown>> : [];
  const parts = paymentFiscalParts({
    interest: moneyToMinor(payment.interest), lateFee: moneyToMinor(payment.lateFee),
    charges: moneyToMinor(payment.charges_paid), other: moneyToMinor(payment.other),
    loanCharges: rawCharges.map((charge) => ({
      category: (PRODUCT_CHARGE_CATEGORIES as string[]).includes(String(charge['category'])) ? String(charge['category']) : 'OTHER',
      amountMinor: moneyToMinor(String(charge['amount'] ?? 0))
    }))
  });
  let built: ReturnType<typeof paymentDocumentLines>;
  try {
    built = paymentDocumentLines(parts, await activeChargeRules(client, input.tenantId), await activeTaxCodes(client, input.tenantId));
  } catch (error) {
    if (error instanceof FiscalRuleError) fail(422, error.code, error.message, error.details);
    throw error;
  }
  const counterparty = clientCounterparty(payment);
  const totals = documentTotals(built.lines);
  if (type.requiresCounterpartyId && counterparty.idType === 'NONE') {
    fail(422, 'FISCAL_COUNTERPARTY_REQUIRED', `${type.name} exige RNC o cédula válidos del cliente.`);
  }
  if (type.kind === 'CONSUMER' && counterparty.idType === 'NONE'
      && totals.taxable + totals.exempt + totals.itbis >= moneyToMinor(profile.consumerIdThreshold)) {
    fail(422, 'FISCAL_COUNTERPARTY_REQUIRED', 'La factura de consumo supera el umbral: identifica al cliente.');
  }
  const exchangeRate = payment.currency === 'DOP' ? '1' : input.exchangeRate;
  if (!exchangeRate) fail(422, 'FISCAL_EXCHANGE_RATE_REQUIRED', `El cobro es en ${payment.currency}: indica la tasa de cambio.`);
  const entry = (await client.query(
    `SELECT id FROM accounting_journal_entries WHERE tenant_id=$1 AND source_type='payment' AND source_id=$2
        AND reversal_of_entry_id IS NULL AND entry_kind='POSTING'`, [input.tenantId, input.paymentId])).rows[0];
  if (!entry) fail(409, 'FISCAL_JOURNAL_MISSING', 'El cobro no tiene asiento en el mayor: resuélvelo antes de documentarlo.');
  const taken = (await client.query(`SELECT sequence_id, ncf FROM fiscal_take_ncf_142($1,$2,$3)`,
    [input.tenantId, input.documentType, payment.operationalDate])).rows[0];
  const documentId = await insertDocument(client, {
    tenantId: input.tenantId, branchId: payment.branchId, direction: 'ISSUED', documentType: input.documentType,
    ncf: taken.ncf, sequenceId: taken.sequence_id, issueDate: payment.operationalDate, currency: payment.currency,
    exchangeRate, counterparty, clientId: payment.clientId, incomeType: built.incomeType, expenseType: null,
    paymentMethod: PAYMENT_METHOD[payment.method] ?? 'OTHER', lines: built.lines, itbisWithheld: 0n, itbisToCost: 0n,
    isrWithheld: 0n, isrWithholdingType: null, selectiveTax: 0n, otherTaxes: 0n, legalTip: 0n,
    paymentDate: payment.operationalDate, withholdingDate: null, modifiedDocumentId: null, modifiedNcf: null,
    replacesDocumentId: null, sourceType: 'payment', sourceId: input.paymentId, journalEntryId: entry.id,
    idempotencyKey: input.idempotencyKey, notes: null, actorId: input.actorId
  });
  await audit(client, input.tenantId, input.actorId, 'FISCAL_DOCUMENT_ISSUED', 'fiscal-document', documentId,
    { ncf: taken.ncf, paymentId: input.paymentId, branchId: payment.branchId });
  return documentById(client, input.tenantId, documentId);
}

export async function issuePaymentDocument(req: Request) {
  const auth = authOf(req);
  const paymentId = uuid.parse(req.params.paymentId);
  const data = paymentDocumentSchema.parse(req.body);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    await ensureDefaults(client, auth.tenantId);
    return issueForPayment(client, {
      tenantId: auth.tenantId, actorId: auth.userId, paymentId, documentType: data.documentType,
      exchangeRate: data.exchangeRate, idempotencyKey: data.idempotencyKey,
      authorizeBranch: (branchId) => assertAuthorizedBranch(req, branchId)
    });
  });
}

/** Emite los comprobantes pendientes de un rango, cobro por cobro (cada uno en su transacción). */
export async function issuePendingPaymentDocuments(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const data = paymentBatchSchema.parse(req.body);
  const pending = await fiscalRepository.withTenant(auth.tenantId, async (client) => (await client.query(
    `SELECT p.id, p.currency FROM payments p
      WHERE p.tenant_id=$1 AND p.status='CONFIRMED' AND p.operational_date BETWEEN $2::date AND $3::date
        AND EXISTS (SELECT 1 FROM payment_allocations a WHERE a.tenant_id=p.tenant_id AND a.payment_id=p.id
                     AND a.interest_amount + a.late_fee_amount + a.charges_amount + a.other_amount > 0)
        AND NOT EXISTS (SELECT 1 FROM fiscal_documents d WHERE d.tenant_id=p.tenant_id AND d.source_type='payment'
                         AND d.source_id=p.id AND d.status='VALID' AND d.document_kind NOT IN ('DEBIT_NOTE','CREDIT_NOTE'))
      ORDER BY p.operational_date, p.created_at LIMIT 1000`, [auth.tenantId, data.from, data.to])).rows);
  const issued: Array<{ paymentId: string; documentId: string; ncf: string }> = [];
  const failures: Array<{ paymentId: string; code: string; message: string }> = [];
  for (const payment of pending) {
    try {
      const document = await fiscalRepository.withTenant(auth.tenantId, (client) => issueForPayment(client, {
        tenantId: auth.tenantId, actorId: auth.userId, paymentId: payment.id, documentType: data.documentType,
        exchangeRate: data.exchangeRates?.[payment.currency], idempotencyKey: crypto.randomUUID()
      }));
      issued.push({ paymentId: payment.id, documentId: document!.id, ncf: document!.ncf });
    } catch (error) {
      const failure = error as { code?: string; message?: string };
      failures.push({ paymentId: payment.id, code: failure.code ?? 'ERROR', message: failure.message ?? String(error) });
      // Sin números disponibles, el resto fallaría igual.
      if (failure.code === 'FISCAL_SEQUENCE_UNAVAILABLE' || String(failure.message).includes('FISCAL_SEQUENCE_UNAVAILABLE')) break;
    }
  }
  return { candidates: pending.length, issued, failures };
}

async function resolveLines(
  client: PoolClient, tenantId: string, direction: 'SALE' | 'PURCHASE',
  lines: Array<{ description: string; itemKind: 'GOODS' | 'SERVICES'; taxCode: string; baseAmount: string; itbisAmount: string }>
): Promise<FiscalLineDraft[]> {
  const codes = await activeTaxCodes(client, tenantId);
  return lines.map((line) => {
    const code = codes.find((item) => item.code === line.taxCode);
    if (!code || code.taxKind !== 'ITBIS' || code.treatment === 'WITHHOLDING'
        || (code.appliesTo !== 'BOTH' && code.appliesTo !== direction)) {
      fail(422, 'FISCAL_TAX_CODE_INVALID', `El código ${line.taxCode} no aplica a esta línea.`);
    }
    const itbis = moneyToMinor(line.itbisAmount);
    if (code.treatment !== 'TAXABLE' && itbis !== 0n) {
      fail(422, 'FISCAL_TAX_CODE_INVALID', `Una línea ${code.code} no lleva ITBIS.`);
    }
    return {
      description: line.description, itemKind: line.itemKind, chargeCategory: null, taxCodeId: code.id,
      taxCode: code.code, treatment: code.treatment, rate: code.rate,
      baseMinor: moneyToMinor(line.baseAmount), itbisMinor: itbis
    };
  });
}

function counterpartyOf(data: { counterparty: { idType: string; taxId?: string | null; name?: string | null; country?: string | null } }) {
  const idType = data.counterparty.idType;
  const taxId = idType === 'NONE' ? null
    : idType === 'FOREIGN' ? (data.counterparty.taxId ?? null) : (data.counterparty.taxId ?? '').replace(/\D/g, '');
  if (idType === 'RNC' && !isValidDominicanRnc(taxId ?? '')) fail(422, 'FISCAL_COUNTERPARTY_INVALID', 'RNC inválido.');
  if (idType === 'CEDULA' && !isValidDominicanCedula(taxId ?? '')) fail(422, 'FISCAL_COUNTERPARTY_INVALID', 'Cédula inválida.');
  if (idType === 'FOREIGN' && (!taxId || !data.counterparty.country || data.counterparty.country === 'DO')) {
    fail(422, 'FISCAL_COUNTERPARTY_INVALID', 'Un proveedor del exterior requiere identificación y país.');
  }
  return { idType, taxId, name: data.counterparty.name ?? null, country: idType === 'FOREIGN' ? data.counterparty.country ?? null : null };
}

async function expenseSource(client: PoolClient, tenantId: string, expenseId: string) {
  const expense = (await client.query(
    `SELECT e.id, e.branch_id AS "branchId", e.currency, e.base_amount::text AS "baseAmount",
            e.tax_amount::text AS "taxAmount", e.withholding_amount::text AS "withholdingAmount",
            j.id AS "journalEntryId"
       FROM accounting_operational_expenses e
       LEFT JOIN accounting_journal_entries j ON j.tenant_id=e.tenant_id AND j.source_type='operational_expense'
        AND j.source_id=e.id AND j.reversal_of_entry_id IS NULL AND j.entry_kind='POSTING'
      WHERE e.tenant_id=$1 AND e.id=$2`, [tenantId, expenseId])).rows[0];
  if (!expense) fail(404, 'ACCOUNTING_EXPENSE_NOT_FOUND', 'Gasto no encontrado.');
  if (!expense.journalEntryId) fail(409, 'FISCAL_JOURNAL_MISSING', 'El gasto no tiene asiento en el mayor.');
  return expense as { id: string; branchId: string; currency: string; baseAmount: string; taxAmount: string;
    withholdingAmount: string; journalEntryId: string };
}

type DocumentBody = ReturnType<typeof issuedDocumentSchema.parse> & { ncf?: string };

async function recordDocument(req: Request, direction: 'ISSUED' | 'RECEIVED', data: DocumentBody) {
  const auth = authOf(req);
  assertAuthorizedBranch(req, data.branchId);
  const type = FISCAL_DOCUMENT_TYPES[data.documentType]!;
  if (direction === 'ISSUED' && type.issuer === 'SELLER' && !isNoteKind(type.kind) && data.operationalExpenseId) {
    fail(422, 'FISCAL_SOURCE_INVALID', 'Un gasto no se documenta con un comprobante de venta.');
  }
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    await ensureDefaults(client, auth.tenantId);
    const replay = await existingByIdempotency(client, auth.tenantId, data.idempotencyKey);
    if (replay) {
      if (replay.documentType !== data.documentType || replay.direction !== direction
          || (replay.sourceId ?? null) !== (data.operationalExpenseId ?? null)) {
        fail(409, 'IDEMPOTENCY_CONFLICT', 'La clave ya pertenece a otro comprobante.');
      }
      return { ...(await documentById(client, auth.tenantId, replay.id)), idempotentReplay: true };
    }
    const lines = await resolveLines(client, auth.tenantId,
      direction === 'RECEIVED' || type.issuer === 'BUYER' ? 'PURCHASE' : 'SALE', data.lines);
    const counterparty = counterpartyOf(data);
    let journalEntryId: string | null = null;
    let currency = data.currency;
    if (data.operationalExpenseId) {
      const expense = await expenseSource(client, auth.tenantId, data.operationalExpenseId);
      const totals = documentTotals(lines);
      if (expense.branchId !== data.branchId || expense.currency !== data.currency
          || totals.taxable + totals.exempt !== moneyToMinor(expense.baseAmount)
          || totals.itbis !== moneyToMinor(expense.taxAmount)
          || moneyToMinor(data.itbisWithheld) + moneyToMinor(data.isrWithheld) !== moneyToMinor(expense.withholdingAmount)) {
        fail(422, 'FISCAL_SOURCE_AMOUNT_MISMATCH',
          'El comprobante no coincide con el gasto registrado (base, ITBIS, retenciones, sucursal o moneda).',
          { expense });
      }
      journalEntryId = expense.journalEntryId;
      currency = expense.currency;
    }
    let modifiedNcf = data.modifiedNcf ?? null;
    if (data.modifiedDocumentId) {
      const modified = (await client.query(`SELECT ncf FROM fiscal_documents WHERE tenant_id=$1 AND id=$2`,
        [auth.tenantId, data.modifiedDocumentId])).rows[0];
      if (!modified) fail(404, 'FISCAL_DOCUMENT_NOT_FOUND', 'El comprobante modificado no existe.');
      modifiedNcf = modified.ncf;
    }
    if (isNoteKind(type.kind) && !modifiedNcf) {
      fail(422, 'FISCAL_MODIFIED_DOCUMENT_REQUIRED', 'Una nota de crédito o débito indica el comprobante que modifica.');
    }
    let ncf = data.ncf ?? '';
    let sequenceId: string | null = null;
    if (direction === 'ISSUED') {
      await requireProfile(client, auth.tenantId,true);
      const taken = (await client.query(`SELECT sequence_id, ncf FROM fiscal_take_ncf_142($1,$2,$3)`,
        [auth.tenantId, data.documentType, data.issueDate])).rows[0];
      ncf = taken.ncf;
      sequenceId = taken.sequence_id;
    }
    const documentId = await insertDocument(client, {
      tenantId: auth.tenantId, branchId: data.branchId, direction, documentType: data.documentType, ncf, sequenceId,
      issueDate: data.issueDate, currency, exchangeRate: currency === 'DOP' ? '1' : data.exchangeRate, counterparty,
      clientId: null, incomeType: data.incomeType ?? null, expenseType: data.expenseType ?? null,
      paymentMethod: data.paymentMethod, lines, itbisWithheld: moneyToMinor(data.itbisWithheld),
      itbisToCost: moneyToMinor(data.itbisToCost), isrWithheld: moneyToMinor(data.isrWithheld),
      isrWithholdingType: data.isrWithholdingType ?? null, selectiveTax: moneyToMinor(data.selectiveTax),
      otherTaxes: moneyToMinor(data.otherTaxes), legalTip: moneyToMinor(data.legalTip),
      paymentDate: data.paymentDate ?? null, withholdingDate: data.withholdingDate ?? null,
      modifiedDocumentId: data.modifiedDocumentId ?? null, modifiedNcf, replacesDocumentId: data.replacesDocumentId ?? null,
      sourceType: data.operationalExpenseId ? 'operational_expense' : 'manual',
      sourceId: data.operationalExpenseId ?? null, journalEntryId, idempotencyKey: data.idempotencyKey,
      notes: data.notes ?? null, actorId: auth.userId
    });
    await audit(client, auth.tenantId, auth.userId,
      direction === 'ISSUED' ? 'FISCAL_DOCUMENT_ISSUED' : 'FISCAL_DOCUMENT_RECORDED', 'fiscal-document', documentId,
      { ncf, documentType: data.documentType, branchId: data.branchId, operationalExpenseId: data.operationalExpenseId ?? null });
    return documentById(client, auth.tenantId, documentId);
  });
}

export async function recordReceivedDocument(req: Request) {
  return recordDocument(req, 'RECEIVED', receivedDocumentSchema.parse(req.body));
}

export async function issueManualDocument(req: Request) {
  return recordDocument(req, 'ISSUED', issuedDocumentSchema.parse(req.body));
}

export async function voidDocument(req: Request) {
  const auth = authOf(req);
  const id = uuid.parse(req.params.documentId);
  const data = voidSchema.parse(req.body);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const document = (await client.query(
      `SELECT id, branch_id AS "branchId", status, ncf FROM fiscal_documents WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
      [auth.tenantId, id])).rows[0];
    if (!document) fail(404, 'FISCAL_DOCUMENT_NOT_FOUND', 'Comprobante no encontrado.');
    assertAuthorizedBranch(req, document.branchId);
    if (document.status !== 'VALID') fail(409, 'FISCAL_DOCUMENT_ALREADY_VOIDED', 'El comprobante ya está anulado.');
    await client.query(
      `UPDATE fiscal_documents SET status='VOIDED', void_reason_code=$3, void_reason=$4, void_date=$5,
              voided_at=now(), voided_by=$6
        WHERE tenant_id=$1 AND id=$2`,
      [auth.tenantId, id, data.voidReasonCode, data.reason, data.voidDate, auth.userId]);
    await audit(client, auth.tenantId, auth.userId, 'FISCAL_DOCUMENT_VOIDED', 'fiscal-document', id,
      { ncf: document.ncf, reasonCode: data.voidReasonCode, branchId: document.branchId });
    return documentById(client, auth.tenantId, id);
  });
}

export async function listDocuments(req: Request) {
  const auth = authOf(req);
  const data = documentListSchema.parse(req.query);
  const context = branchContextOf(req);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => (await client.query(
    `SELECT ${DOCUMENT_COLUMNS}
       FROM fiscal_documents d
       LEFT JOIN accounting_journal_entries j ON j.tenant_id=d.tenant_id AND j.id=d.journal_entry_id
      WHERE d.tenant_id=$1
        AND ($2::date IS NULL OR d.issue_date >= $2) AND ($3::date IS NULL OR d.issue_date <= $3)
        AND ($4::text IS NULL OR d.direction = $4) AND ($5::text IS NULL OR d.document_type = $5)
        AND ($6::text IS NULL OR d.status = $6)
        AND ($7::boolean OR d.branch_id = ANY($8::uuid[]))
      ORDER BY d.issue_date DESC, d.created_at DESC LIMIT $9`,
    [auth.tenantId, data.from ?? null, data.to ?? null, data.direction ?? null, data.documentType ?? null,
      data.status ?? null, context.canViewAll, context.allowedBranchIds, data.limit])).rows);
}

export async function getDocument(req: Request) {
  const auth = authOf(req);
  const id = uuid.parse(req.params.documentId);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const document = await documentById(client, auth.tenantId, id);
    if (!document) fail(404, 'FISCAL_DOCUMENT_NOT_FOUND', 'Comprobante no encontrado.');
    assertAuthorizedBranch(req, document.branchId);
    return document;
  });
}

// ---------------------------------------------------------------------------
// Formatos 606/607/608/609.
// ---------------------------------------------------------------------------

async function reportDocuments(client: PoolClient, tenantId: string, from: string, to: string): Promise<FiscalReportDocument[]> {
  const documents = (await client.query(
    `SELECT ${DOCUMENT_COLUMNS}, p.status::text AS "sourceStatus"
       FROM fiscal_documents d
       LEFT JOIN accounting_journal_entries j ON j.tenant_id=d.tenant_id AND j.id=d.journal_entry_id
       LEFT JOIN payments p ON d.source_type='payment' AND p.tenant_id=d.tenant_id AND p.id=d.source_id
      WHERE d.tenant_id=$1 AND ((d.issue_date BETWEEN $2::date AND $3::date)
         OR (d.status='VOIDED' AND d.void_date BETWEEN $2::date AND $3::date))
      ORDER BY d.ncf`, [tenantId, from, to])).rows;
  const lines = (await client.query(
    `SELECT l.document_id AS "documentId", l.treatment, l.rate::text AS rate, l.base_amount::text AS "baseAmount",
            l.itbis_amount::text AS "itbisAmount"
       FROM fiscal_document_lines l WHERE l.tenant_id=$1 AND l.document_id = ANY($2::uuid[])`,
    [tenantId, documents.map((row) => row.id)])).rows;
  return documents.map((row) => ({ ...row, lines: lines.filter((line) => line.documentId === row.id) }));
}

async function buildReport(client: PoolClient, tenantId: string, report: FiscalReportCode, period: string) {
  const profile = await requireProfile(client, tenantId);
  const { from, to } = periodRange(period);
  const documents = await reportDocuments(client, tenantId, from, to);
  const voided = report === '608' ? (await client.query(
    `SELECT ncf, void_date::text AS "voidDate", void_reason_code AS "voidReasonCode" FROM fiscal_ncf_voids
      WHERE tenant_id=$1 AND void_date BETWEEN $2::date AND $3::date`, [tenantId, from, to])).rows : [];
  return buildFiscalReport({ report, period, taxpayerId: profile.taxpayerId,
    consumerIdThreshold: profile.consumerIdThreshold, documents, voidedNumbers: voided });
}

export async function previewReport(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const report = reportCodeSchema.parse(req.params.report);
  const { period } = reportPeriodSchema.parse(req.query);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const result = await buildReport(client, auth.tenantId, report, period);
    const exports = (await client.query(
      `SELECT id, version, status, content_sha256 AS "contentSha256", generated_at AS "generatedAt",
              filed_at AS "filedAt", filing_reference AS "filingReference"
         FROM fiscal_report_exports WHERE tenant_id=$1 AND report_code=$2 AND period=$3 ORDER BY version DESC`,
      [auth.tenantId, report, period])).rows;
    return { report, period, rows: result.rows, totals: result.totals, validation: result.validation, exports };
  });
}

export async function exportInternalSummary(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const report = reportCodeSchema.parse(req.params.report);
  const { period, format } = reportPeriodSchema.extend({ format: z.enum(DETAILED_REPORT_FORMATS) }).parse(req.query);
  return fiscalRepository.withTenant(auth.tenantId, async client => {
    const result = await buildReport(client, auth.tenantId, report, period);
    const org = (await client.query<{ name: string; timezone: string; day: string }>(
      `SELECT name, timezone, (statement_timestamp() AT TIME ZONE timezone)::date::text AS day
       FROM organizations WHERE id = $1`, [auth.tenantId])).rows[0]!;
    const rows = [
      ...Object.entries(result.totals).map(([metric, value]) => ({
        report, period, metric, count: typeof value === 'number' ? value : null,
        amount: typeof value === 'string' ? value : null
      })),
      { report, period, metric: 'Errores de validación', count: result.validation.errorCount, amount: null },
      { report, period, metric: 'Advertencias de validación', count: result.validation.warningCount, amount: null }
    ];
    const file = await renderDetailedReport({
      definition: {
        title: `Resumen fiscal interno ${report}`,
        description: 'Consulta interna de totales y validaciones de los comprobantes del período.',
        supportsDateRange: true,
        columns: [
          { key: 'report', label: 'Formato de origen', type: 'text' },
          { key: 'period', label: 'Período', type: 'text' },
          { key: 'metric', label: 'Concepto', type: 'text' },
          { key: 'count', label: 'Cantidad', type: 'integer' },
          { key: 'amount', label: 'Importe DOP', type: 'money' }
        ]
      },
      organization: { ...org, currency: 'DOP' },
      period: { ...periodRange(period), operationalDate: org.day },
      filters: { Período: period },
      summary: [],
      rows
    }, format);
    await audit(client, auth.tenantId, auth.userId, 'REPORT_EXPORTED', 'organization', auth.tenantId,
      { reportCode: `FISCAL_INTERNAL_${report}`, format: format.toUpperCase(), period, rowCount: rows.length });
    return { ...file, fileName: `resumen-fiscal-interno-${report}-${period}.${format}` };
  });
}

async function storeExport(
  client: PoolClient, tenantId: string, actorId: string, report: string, period: string,
  built: { content: string; totals: Record<string, unknown>; validation: { errorCount: number }; rowCount: number }
) {
  if (built.validation.errorCount > 0) {
    fail(422, 'FISCAL_REPORT_INVALID', 'El formato tiene errores: corrígelos antes de exportar.', built.validation);
  }
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('fiscal_export:' || $1::text || ':' || $2 || ':' || $3, 142))`,
    [tenantId, report, period]);
  if ((await client.query(`SELECT 1 FROM fiscal_report_exports WHERE tenant_id=$1 AND report_code=$2 AND period=$3 AND status='FILED'`,
    [tenantId, report, period])).rowCount) {
    fail(409, 'FISCAL_PERIOD_FILED', 'Ese formato ya fue presentado para el período: una corrección es una rectificativa.');
  }
  await client.query(
    `UPDATE fiscal_report_exports SET status='SUPERSEDED' WHERE tenant_id=$1 AND report_code=$2 AND period=$3 AND status='GENERATED'`,
    [tenantId, report, period]);
  const inserted = await client.query(
    `INSERT INTO fiscal_report_exports (tenant_id, report_code, period, version, row_count, totals, validation, content,
                                        content_sha256, generated_by)
     SELECT $1::uuid, $2::text, $3::text, coalesce(max(version),0)+1, $4::integer, $5::jsonb, $6::jsonb, $7::text,
            encode(sha256(convert_to($7::text, 'UTF8')), 'hex'), $8::uuid
       FROM fiscal_report_exports WHERE tenant_id=$1::uuid AND report_code=$2::text AND period=$3::text
     RETURNING id, version, content_sha256 AS "contentSha256", generated_at AS "generatedAt"`,
    [tenantId, report, period, built.rowCount, JSON.stringify(built.totals), JSON.stringify(built.validation),
      built.content, actorId]);
  await audit(client, tenantId, actorId, 'FISCAL_REPORT_EXPORTED', 'fiscal-report-export', inserted.rows[0].id,
    { report, period, version: inserted.rows[0].version, sha256: inserted.rows[0].contentSha256 });
  return { id: inserted.rows[0].id, report, period, ...inserted.rows[0], rowCount: built.rowCount, totals: built.totals,
    validation: built.validation };
}

export async function createExport(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const report = z.enum(['606', '607', '608', '609', 'IR2']).parse(req.params.report);
  const { period } = exportSchema.parse(req.body);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    if (report === 'IR2') {
      const year = Number(period);
      if (!/^[0-9]{4}$/.test(period)) fail(422, 'FISCAL_PERIOD_INVALID', 'El IR-2 se exporta por ejercicio (AAAA).');
      const ir2 = await buildIr2(client, auth.tenantId, year, undefined);
      const content = ['annex|line|description|book|adjustment|fiscal',
        ...ir2.rows.map((row) => [row.annex, row.lineCode, row.description.replaceAll('|', '/'), row.bookAmount,
          row.fiscalAdjustment, row.fiscalAmount].join('|')),
        `RESULT|book|${ir2.bookResult}`, `RESULT|positive|${ir2.positiveAdjustments}`,
        `RESULT|negative|${ir2.negativeAdjustments}`, `RESULT|taxable|${ir2.taxableIncome}`].join('\r\n') + '\r\n';
      return storeExport(client, auth.tenantId, auth.userId, 'IR2', period, {
        content, totals: { ...ir2.totals, bookResult: ir2.bookResult, taxableIncome: ir2.taxableIncome },
        validation: ir2.validation, rowCount: ir2.rows.length
      });
    }
    if (!/^[0-9]{6}$/.test(period)) fail(422, 'FISCAL_PERIOD_INVALID', 'Los formatos 606-609 son mensuales (AAAAMM).');
    const built = await buildReport(client, auth.tenantId, report, period);
    return storeExport(client, auth.tenantId, auth.userId, report, period, { ...built, rowCount: built.rows.length });
  });
}

export async function listExports(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const data = exportListSchema.parse(req.query);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => (await client.query(
    `SELECT id, report_code AS report, period, version, status, row_count AS "rowCount", totals, validation,
            content_sha256 AS "contentSha256", generated_at AS "generatedAt", filed_at AS "filedAt",
            filing_reference AS "filingReference"
       FROM fiscal_report_exports
      WHERE tenant_id=$1 AND ($2::text IS NULL OR report_code=$2) AND ($3::text IS NULL OR period=$3)
      ORDER BY period DESC, report_code, version DESC LIMIT 200`,
    [auth.tenantId, data.report ?? null, data.period ?? null])).rows);
}

export async function exportContent(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const id = uuid.parse(req.params.exportId);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const row = (await client.query(
      `SELECT report_code AS report, period, version, content, content_sha256 AS "contentSha256"
         FROM fiscal_report_exports WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, id])).rows[0];
    if (!row) fail(404, 'FISCAL_REPORT_NOT_FOUND', 'Exportación no encontrada.');
    const profile = await requireProfile(client, auth.tenantId);
    return { ...row, fileName: `DGII_F_${row.report}_${profile.taxpayerId}_${row.period}_v${row.version}.txt` };
  });
}

export async function fileExport(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const id = uuid.parse(req.params.exportId);
  const data = fileExportSchema.parse(req.body);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const result = await client.query(
      `UPDATE fiscal_report_exports SET status='FILED', filed_at=now(), filed_by=$3, filing_reference=$4
        WHERE tenant_id=$1 AND id=$2 AND status='GENERATED' RETURNING id, report_code AS report, period, version, status`,
      [auth.tenantId, id, auth.userId, data.filingReference]);
    if (!result.rowCount) fail(409, 'FISCAL_REPORT_NOT_FILEABLE', 'Solo la versión vigente, sin errores, se marca como presentada.');
    await audit(client, auth.tenantId, auth.userId, 'FISCAL_REPORT_FILED', 'fiscal-report-export', id,
      { report: result.rows[0].report, period: result.rows[0].period, filingReference: data.filingReference });
    return result.rows[0];
  });
}

// ---------------------------------------------------------------------------
// IR-2.
// ---------------------------------------------------------------------------

async function buildIr2(client: PoolClient, tenantId: string, year: number, requestedProfile: string | undefined) {
  const profile = await requireProfile(client, tenantId);
  if (profile.incomeTaxForm !== 'IR2') fail(409, 'FISCAL_IR2_NOT_APPLICABLE', 'La empresa declara IR-1, no IR-2.');
  const statementProfile = requestedProfile ?? profile.ir2StatementProfile;
  if (!statementProfile) {
    fail(409, 'FISCAL_IR2_PROFILE_REQUIRED', 'Elige en el perfil tributario si el IR-2 usa los anexos A1/B1 o A2/B2.');
  }
  const { from, to } = fiscalYearRange(year, profile.fiscalYearEndMonth);
  const settings = (await client.query(`SELECT base_currency FROM accounting_settings WHERE tenant_id=$1`, [tenantId])).rows[0];
  const currency = settings?.base_currency ?? 'DOP';
  const balances = await trialBalance(client, { tenantId, branchId: null, currency: null, from, to });
  const foreign = balances.filter((row) => row.currency !== currency && moneyToMinor(row.closingBalance) !== 0n);
  const accounts = balances.filter((row) => row.currency === currency).map((row) => ({
    accountId: row.accountId, accountCode: row.accountCode, accountName: row.accountName, accountType: row.accountType,
    balanceMinor: ['INCOME', 'EXPENSE'].includes(row.accountType)
      ? moneyToMinor(row.periodDebits) - moneyToMinor(row.periodCredits)
      : moneyToMinor(row.closingBalance)
  }));
  const lines = (await client.query(
    `SELECT id, annex, line_code AS "lineCode", description, section, sort_order AS "sortOrder"
       FROM fiscal_ir2_lines WHERE tenant_id=$1 AND fiscal_year=$2 AND statement_profile=$3`,
    [tenantId, year, statementProfile])).rows;
  const mappings = (await client.query(
    `SELECT account_id AS "accountId", ir2_line_id AS "ir2LineId" FROM fiscal_ir2_account_mappings
      WHERE tenant_id=$1 AND fiscal_year=$2 AND statement_profile=$3`, [tenantId, year, statementProfile])).rows;
  const manual = (await client.query(
    `SELECT id, kind, direction, amount::text AS amount, ir2_line_id AS "ir2LineId", account_id AS "accountId", description
       FROM fiscal_adjustments WHERE tenant_id=$1 AND fiscal_year=$2 AND status='VALID'`, [tenantId, year])).rows;
  const depreciation = (await client.query(
    `SELECT id, asset_reference AS "assetReference", account_id AS "accountId", book_depreciation::text AS book,
            fiscal_depreciation::text AS fiscal
       FROM fiscal_depreciation_entries WHERE tenant_id=$1 AND fiscal_year=$2 AND status='VALID'`, [tenantId, year])).rows;
  const rules = (await client.query(
    `SELECT id, account_id AS "accountId", percent::text AS percent, reason FROM fiscal_nondeductible_rules
      WHERE tenant_id=$1 AND status='ACTIVE' AND from_fiscal_year <= $2`, [tenantId, year])).rows;
  const expenseOf = new Map(accounts.map((account) => [account.accountId, account.balanceMinor]));
  const adjustments = [
    ...manual.map((row) => ({ id: row.id, kind: row.kind, direction: row.direction, amountMinor: moneyToMinor(row.amount),
      ir2LineId: row.ir2LineId, accountId: row.accountId, description: row.description, origin: 'MANUAL' })),
    ...derivedAdjustments({
      depreciation: depreciation.map((row) => ({ id: row.id, assetReference: row.assetReference, accountId: row.accountId,
        bookMinor: moneyToMinor(row.book), fiscalMinor: moneyToMinor(row.fiscal) })),
      nondeductible: rules.map((row) => ({ id: row.id, accountId: row.accountId, percent: row.percent, reason: row.reason,
        expenseMinor: expenseOf.get(row.accountId) ?? 0n }))
    })
  ];
  const computed = computeIr2({ lines, mappings, accounts, adjustments });
  const issues: Array<{ severity: 'ERROR' | 'WARNING'; code: string; message: string }> = [];
  if (!lines.length) issues.push({ severity: 'ERROR', code: 'IR2_LINES_MISSING', message: `No hay líneas ${statementProfile} para ${year}.` });
  for (const account of computed.unmapped) {
    issues.push({ severity: 'ERROR', code: 'IR2_ACCOUNT_UNMAPPED',
      message: `Cuenta ${account.accountCode} ${account.accountName} (${account.balance}) sin línea del IR-2.` });
  }
  if (computed.balanceCheck !== '0.00') {
    issues.push({ severity: 'ERROR', code: 'IR2_BALANCE_MISMATCH',
      message: `Activo − pasivo − patrimonio − resultado = ${computed.balanceCheck}.` });
  }
  if (foreign.length) {
    issues.push({ severity: 'WARNING', code: 'IR2_FOREIGN_CURRENCY',
      message: `Hay saldos en otras monedas (${[...new Set(foreign.map((row) => row.currency))].join(', ')}) sin convertir.` });
  }
  const errorCount = issues.filter((item) => item.severity === 'ERROR').length;
  return {
    year, statementProfile, from, to, currency, ...computed,
    adjustments: adjustments.map((row) => ({ ...row, amount: minorToMoneyText(row.amountMinor), amountMinor: undefined })),
    validation: { errorCount, warningCount: issues.length - errorCount, issues }
  };
}

export async function ir2Report(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const data = yearQuerySchema.parse(req.query);
  return fiscalRepository.withTenant(auth.tenantId, (client) => buildIr2(client, auth.tenantId, data.year, data.profile));
}

export async function listIr2Configuration(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const data = yearQuerySchema.parse(req.query);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const lines = (await client.query(
      `SELECT id, fiscal_year AS "fiscalYear", statement_profile AS "statementProfile", annex, line_code AS "lineCode",
              description, section, sort_order AS "sortOrder"
         FROM fiscal_ir2_lines WHERE tenant_id=$1 AND fiscal_year=$2 AND ($3::text IS NULL OR statement_profile=$3)
        ORDER BY statement_profile, annex, sort_order, line_code`, [auth.tenantId, data.year, data.profile ?? null])).rows;
    const mappings = (await client.query(
      `SELECT m.id, m.statement_profile AS "statementProfile", m.account_id AS "accountId", a.code AS "accountCode",
              a.name AS "accountName", m.ir2_line_id AS "ir2LineId"
         FROM fiscal_ir2_account_mappings m JOIN accounting_chart_of_accounts a ON a.tenant_id=m.tenant_id AND a.id=m.account_id
        WHERE m.tenant_id=$1 AND m.fiscal_year=$2 AND ($3::text IS NULL OR m.statement_profile=$3)
        ORDER BY a.code`, [auth.tenantId, data.year, data.profile ?? null])).rows;
    const adjustments = (await client.query(
      `SELECT id, kind, direction, amount::text AS amount, account_id AS "accountId", ir2_line_id AS "ir2LineId",
              description, status, created_at AS "createdAt"
         FROM fiscal_adjustments WHERE tenant_id=$1 AND fiscal_year=$2 ORDER BY created_at DESC`, [auth.tenantId, data.year])).rows;
    const depreciation = (await client.query(
      `SELECT id, asset_reference AS "assetReference", asset_description AS "assetDescription",
              dgii_category AS "dgiiCategory", account_id AS "accountId", book_depreciation::text AS "bookDepreciation",
              fiscal_depreciation::text AS "fiscalDepreciation", difference::text AS difference, status
         FROM fiscal_depreciation_entries WHERE tenant_id=$1 AND fiscal_year=$2 ORDER BY asset_reference`,
      [auth.tenantId, data.year])).rows;
    const nondeductible = (await client.query(
      `SELECT r.id, r.account_id AS "accountId", a.code AS "accountCode", r.version, r.status, r.percent::text AS percent,
              r.reason, r.from_fiscal_year AS "fromFiscalYear"
         FROM fiscal_nondeductible_rules r JOIN accounting_chart_of_accounts a ON a.tenant_id=r.tenant_id AND a.id=r.account_id
        WHERE r.tenant_id=$1 ORDER BY a.code, r.version DESC`, [auth.tenantId])).rows;
    return { lines, mappings, adjustments, depreciation, nondeductible };
  });
}

export async function createIr2Line(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const data = ir2LineSchema.parse(req.body);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const result = await client.query(
      `INSERT INTO fiscal_ir2_lines (tenant_id, fiscal_year, statement_profile, annex, line_code, description, section,
                                     sort_order, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [auth.tenantId, data.fiscalYear, data.statementProfile, data.annex, data.lineCode, data.description, data.section,
        data.sortOrder, auth.userId]);
    await audit(client, auth.tenantId, auth.userId, 'FISCAL_IR2_LINE_CREATED', 'fiscal-ir2-line', result.rows[0].id,
      { fiscalYear: data.fiscalYear, annex: data.annex, lineCode: data.lineCode });
    return { id: result.rows[0].id, ...data };
  });
}

export async function deleteIr2Line(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const id = uuid.parse(req.params.lineId);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const result = await client.query(`DELETE FROM fiscal_ir2_lines WHERE tenant_id=$1 AND id=$2 RETURNING id`, [auth.tenantId, id]);
    if (!result.rowCount) fail(404, 'FISCAL_IR2_LINE_NOT_FOUND', 'Línea no encontrada.');
    await audit(client, auth.tenantId, auth.userId, 'FISCAL_IR2_LINE_DELETED', 'fiscal-ir2-line', id, {});
    return { id, deleted: true };
  });
}

/** Asigna (o reasigna) una cuenta a una línea del IR-2 del ejercicio. */
export async function mapIr2Account(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const data = ir2MappingSchema.parse(req.body);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    await client.query(
      `DELETE FROM fiscal_ir2_account_mappings WHERE tenant_id=$1 AND fiscal_year=$2 AND statement_profile=$3 AND account_id=$4`,
      [auth.tenantId, data.fiscalYear, data.statementProfile, data.accountId]);
    const result = await client.query(
      `INSERT INTO fiscal_ir2_account_mappings (tenant_id, fiscal_year, statement_profile, account_id, ir2_line_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [auth.tenantId, data.fiscalYear, data.statementProfile, data.accountId, data.ir2LineId, auth.userId]);
    await audit(client, auth.tenantId, auth.userId, 'FISCAL_IR2_ACCOUNT_MAPPED', 'fiscal-ir2-mapping', result.rows[0].id,
      { fiscalYear: data.fiscalYear, accountId: data.accountId, ir2LineId: data.ir2LineId });
    return { id: result.rows[0].id, ...data };
  });
}

export async function unmapIr2Account(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const id = uuid.parse(req.params.mappingId);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const result = await client.query(`DELETE FROM fiscal_ir2_account_mappings WHERE tenant_id=$1 AND id=$2 RETURNING id`,
      [auth.tenantId, id]);
    if (!result.rowCount) fail(404, 'FISCAL_IR2_MAPPING_NOT_FOUND', 'Mapeo no encontrado.');
    await audit(client, auth.tenantId, auth.userId, 'FISCAL_IR2_ACCOUNT_UNMAPPED', 'fiscal-ir2-mapping', id, {});
    return { id, deleted: true };
  });
}

export async function createAdjustment(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const data = adjustmentSchema.parse(req.body);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const previous = (await client.query(
      `SELECT id, fiscal_year AS "fiscalYear", amount::text AS amount, kind, direction FROM fiscal_adjustments
        WHERE tenant_id=$1 AND idempotency_key=$2`, [auth.tenantId, data.idempotencyKey])).rows[0];
    if (previous) {
      if (previous.fiscalYear !== data.fiscalYear || moneyToMinor(previous.amount) !== moneyToMinor(data.amount)
          || previous.kind !== data.kind || previous.direction !== data.direction) {
        fail(409, 'IDEMPOTENCY_CONFLICT', 'La clave ya pertenece a otro ajuste.');
      }
      return { ...previous, idempotentReplay: true };
    }
    const result = await client.query(
      `INSERT INTO fiscal_adjustments (tenant_id, fiscal_year, kind, direction, amount, account_id, ir2_line_id,
                                       description, idempotency_key, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [auth.tenantId, data.fiscalYear, data.kind, data.direction, data.amount, data.accountId ?? null,
        data.ir2LineId ?? null, data.description, data.idempotencyKey, auth.userId]);
    await audit(client, auth.tenantId, auth.userId, 'FISCAL_ADJUSTMENT_RECORDED', 'fiscal-adjustment', result.rows[0].id,
      { fiscalYear: data.fiscalYear, kind: data.kind, direction: data.direction, amount: data.amount });
    return { id: result.rows[0].id, ...data };
  });
}

async function voidYearFact(req: Request, table: 'fiscal_adjustments' | 'fiscal_depreciation_entries', action: string) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const id = uuid.parse(req.params.id);
  const data = voidFactSchema.parse(req.body);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const result = await client.query(
      `UPDATE ${table} SET status='VOIDED', void_reason=$3, voided_at=now(), voided_by=$4
        WHERE tenant_id=$1 AND id=$2 AND status='VALID' RETURNING id`, [auth.tenantId, id, data.reason, auth.userId]);
    if (!result.rowCount) fail(409, 'FISCAL_DOCUMENT_ALREADY_VOIDED', 'No existe o ya está anulado.');
    await audit(client, auth.tenantId, auth.userId, action, 'fiscal-year-fact', id, { reason: data.reason });
    return { id, status: 'VOIDED' };
  });
}

export const voidAdjustment = (req: Request) => voidYearFact(req, 'fiscal_adjustments', 'FISCAL_ADJUSTMENT_VOIDED');
export const voidDepreciation = (req: Request) => voidYearFact(req, 'fiscal_depreciation_entries', 'FISCAL_DEPRECIATION_VOIDED');

export async function createDepreciation(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const data = depreciationSchema.parse(req.body);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const result = await client.query(
      `INSERT INTO fiscal_depreciation_entries (tenant_id, fiscal_year, asset_reference, asset_description, dgii_category,
                                                account_id, book_depreciation, fiscal_depreciation, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, difference::text AS difference`,
      [auth.tenantId, data.fiscalYear, data.assetReference, data.assetDescription, data.dgiiCategory,
        data.accountId ?? null, data.bookDepreciation, data.fiscalDepreciation, auth.userId]);
    await audit(client, auth.tenantId, auth.userId, 'FISCAL_DEPRECIATION_RECORDED', 'fiscal-depreciation',
      result.rows[0].id, { fiscalYear: data.fiscalYear, assetReference: data.assetReference });
    return { id: result.rows[0].id, difference: result.rows[0].difference, ...data };
  });
}

export async function publishNondeductibleRule(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const data = nondeductibleSchema.parse(req.body);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('fiscal_nondeductible:' || $1::text || ':' || $2::text, 142))`,
      [auth.tenantId, data.accountId]);
    await client.query(
      `UPDATE fiscal_nondeductible_rules SET status='SUPERSEDED', superseded_at=now(), superseded_by=$3
        WHERE tenant_id=$1 AND account_id=$2 AND status='ACTIVE'`, [auth.tenantId, data.accountId, auth.userId]);
    const result = await client.query(
      `INSERT INTO fiscal_nondeductible_rules (tenant_id, account_id, version, percent, reason, from_fiscal_year,
                                               change_reason, created_by)
       SELECT $1::uuid, $2::uuid, coalesce(max(version),0)+1, $3::numeric, $4::text, $5::smallint, $6::text, $7::uuid
         FROM fiscal_nondeductible_rules WHERE tenant_id=$1::uuid AND account_id=$2::uuid
       RETURNING id, version`,
      [auth.tenantId, data.accountId, data.percent, data.reason, data.fromFiscalYear, data.changeReason, auth.userId]);
    await audit(client, auth.tenantId, auth.userId, 'FISCAL_NONDEDUCTIBLE_RULE_PUBLISHED', 'fiscal-nondeductible-rule',
      result.rows[0].id, { accountId: data.accountId, percent: data.percent });
    return { id: result.rows[0].id, version: result.rows[0].version, ...data };
  });
}

// ---------------------------------------------------------------------------
// Conciliaciones.
// ---------------------------------------------------------------------------

/** 607 ↔ cobros e ingresos: cobertura, comprobante contra su asiento y totales por concepto. */
export async function salesReconciliation(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const { period } = reportPeriodSchema.parse(req.query);
  const { from, to } = periodRange(period);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const withoutDocument = (await client.query(
      `SELECT p.id AS "paymentId", p.receipt_number AS "receiptNumber", p.operational_date::text AS "date", p.currency,
              sum(a.interest_amount + a.late_fee_amount + a.charges_amount + a.other_amount)::text AS "nonPrincipal"
         FROM payments p JOIN payment_allocations a ON a.tenant_id=p.tenant_id AND a.payment_id=p.id
        WHERE p.tenant_id=$1 AND p.status='CONFIRMED' AND p.operational_date BETWEEN $2::date AND $3::date
          AND NOT EXISTS (SELECT 1 FROM fiscal_documents d WHERE d.tenant_id=p.tenant_id AND d.source_type='payment'
                           AND d.source_id=p.id AND d.status='VALID' AND d.document_kind NOT IN ('DEBIT_NOTE','CREDIT_NOTE'))
        GROUP BY p.id HAVING sum(a.interest_amount + a.late_fee_amount + a.charges_amount + a.other_amount) > 0
        ORDER BY p.operational_date`, [auth.tenantId, from, to])).rows;
    const voidedSource = (await client.query(
      `SELECT d.id AS "documentId", d.ncf, p.id AS "paymentId", p.receipt_number AS "receiptNumber"
         FROM fiscal_documents d JOIN payments p ON p.tenant_id=d.tenant_id AND p.id=d.source_id
        WHERE d.tenant_id=$1 AND d.source_type='payment' AND d.status='VALID' AND p.status <> 'CONFIRMED'
          AND d.document_kind NOT IN ('DEBIT_NOTE','CREDIT_NOTE')
        ORDER BY d.ncf`, [auth.tenantId])).rows;
    // Cada comprobante contra su asiento: lo acreditado fuera del capital.
    const documents = (await client.query(
      `SELECT d.id AS "documentId", d.ncf, d.source_id AS "paymentId", (d.subtotal + d.itbis_amount)::text AS "documentAmount",
              coalesce((SELECT sum(l.amount) FROM accounting_journal_lines l
                         WHERE l.tenant_id=d.tenant_id AND l.entry_id=d.journal_entry_id AND l.direction='CREDIT'
                           AND NOT EXISTS (SELECT 1 FROM accounting_account_roles r WHERE r.tenant_id=l.tenant_id
                             AND r.account_id=l.account_id AND r.role_code='LOAN_PRINCIPAL_RECEIVABLE')), 0)::text AS "ledgerAmount",
              loan_is_charged_off_140(d.tenant_id, p.loan_id) AS "chargedOff",
              d.journal_entry_id AS "journalEntryId"
         FROM fiscal_documents d JOIN payments p ON p.tenant_id=d.tenant_id AND p.id=d.source_id
        WHERE d.tenant_id=$1 AND d.source_type='payment' AND d.status='VALID' AND d.issue_date BETWEEN $2::date AND $3::date
        ORDER BY d.ncf`, [auth.tenantId, from, to])).rows.map((row) => {
      const difference = moneyToMinor(row.documentAmount) - moneyToMinor(row.ledgerAmount);
      return { ...row, difference: minorToMoneyText(difference),
        explanation: difference === 0n ? null : row.chargedOff ? 'CHARGED_OFF_RECOVERY' : 'UNEXPLAINED' };
    });
    const categories = (await client.query(
      `SELECT coalesce(l.charge_category, 'MANUAL') AS category, l.treatment,
              sum(l.base_amount)::text AS base, sum(l.itbis_amount)::text AS itbis
         FROM fiscal_document_lines l JOIN fiscal_documents d ON d.tenant_id=l.tenant_id AND d.id=l.document_id
        WHERE d.tenant_id=$1 AND d.direction='ISSUED' AND d.status='VALID' AND d.issue_date BETWEEN $2::date AND $3::date
          AND d.document_kind NOT IN ('DEBIT_NOTE','CREDIT_NOTE')
          AND (SELECT issuer FROM fiscal_document_types t WHERE t.code=d.document_type)='SELLER'
        GROUP BY 1, 2 ORDER BY 1, 2`, [auth.tenantId, from, to])).rows;
    // Ingreso del mayor por rol: informativo. Con base devengada no coincide con
    // lo facturado al cobrar; la diferencia es de tiempo, no de importe.
    const income = [];
    for (const role of ['INTEREST_INCOME', 'LATE_FEE_INCOME', 'LOAN_FEE_INCOME', 'OTHER_CHARGE_INCOME']) {
      const accounts = (await client.query(
        `SELECT DISTINCT account_id AS "accountId" FROM accounting_account_roles WHERE tenant_id=$1 AND role_code=$2 AND status='ACTIVE'`,
        [auth.tenantId, role])).rows.map((row) => row.accountId as string);
      income.push({ role, ledgerIncome: minorToMoneyText(-(await ledgerMovement(client, auth.tenantId, accounts, from, to))) });
    }
    const unexplained = documents.filter((row) => row.explanation === 'UNEXPLAINED').length;
    return {
      period, from, to, paymentsWithoutDocument: withoutDocument, documentsWithVoidedSource: voidedSource, documents,
      categories, ledgerIncome: income,
      summary: { paymentsWithoutDocument: withoutDocument.length, documentsWithVoidedSource: voidedSource.length,
        unexplainedDifferences: unexplained,
        reconciled: withoutDocument.length === 0 && voidedSource.length === 0 && unexplained === 0 }
    };
  });
}

/** 606 ↔ gastos: cada gasto con su comprobante y cada comprobante con su gasto. */
export async function purchasesReconciliation(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const { period } = reportPeriodSchema.parse(req.query);
  const { from, to } = periodRange(period);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const expensesWithoutDocument = (await client.query(
      `SELECT e.id AS "expenseId", e.business_date::text AS date, e.description, e.base_amount::text AS "baseAmount",
              e.tax_amount::text AS "taxAmount"
         FROM accounting_operational_expenses e
        WHERE e.tenant_id=$1 AND e.business_date BETWEEN $2::date AND $3::date
          AND NOT EXISTS (SELECT 1 FROM fiscal_documents d WHERE d.tenant_id=e.tenant_id
                           AND d.source_type='operational_expense' AND d.source_id=e.id AND d.status='VALID')
        ORDER BY e.business_date`, [auth.tenantId, from, to])).rows;
    const documentsWithoutExpense = (await client.query(
      `SELECT d.id AS "documentId", d.ncf, d.counterparty_tax_id AS "counterpartyTaxId", d.subtotal::text AS subtotal,
              d.itbis_amount::text AS "itbisAmount"
         FROM fiscal_documents d
        WHERE d.tenant_id=$1 AND d.status='VALID' AND d.source_type='manual' AND d.issue_date BETWEEN $2::date AND $3::date
          AND (d.direction='RECEIVED' OR d.document_kind IN ('PURCHASE','MINOR_EXPENSE'))
        ORDER BY d.ncf`, [auth.tenantId, from, to])).rows;
    const totals = (await client.query(
      `SELECT coalesce(sum(d.subtotal),0)::text AS invoiced, coalesce(sum(d.itbis_amount),0)::text AS itbis,
              coalesce(sum(d.itbis_withheld + d.isr_withheld),0)::text AS withheld,
              coalesce(sum(d.subtotal) FILTER (WHERE d.source_type='operational_expense'),0)::text AS "linkedInvoiced"
         FROM fiscal_documents d
        WHERE d.tenant_id=$1 AND d.status='VALID' AND d.issue_date BETWEEN $2::date AND $3::date
          AND (d.direction='RECEIVED' OR d.document_kind IN ('PURCHASE','MINOR_EXPENSE'))`,
      [auth.tenantId, from, to])).rows[0];
    // Gasto del mayor asentado por los gastos operativos del período.
    const ledger = (await client.query(
      `SELECT coalesce(sum(l.amount) FILTER (WHERE l.account_id = e.expense_account_id AND l.direction='DEBIT'),0)::text AS expense,
              coalesce(sum(l.amount) FILTER (WHERE l.account_id = e.tax_account_id AND l.direction='DEBIT'),0)::text AS tax
         FROM accounting_operational_expenses e
         JOIN accounting_journal_entries j ON j.tenant_id=e.tenant_id AND j.source_type='operational_expense'
          AND j.source_id=e.id AND j.reversal_of_entry_id IS NULL AND j.entry_kind='POSTING'
         JOIN accounting_journal_lines l ON l.tenant_id=j.tenant_id AND l.entry_id=j.id
        WHERE e.tenant_id=$1 AND e.business_date BETWEEN $2::date AND $3::date`, [auth.tenantId, from, to])).rows[0];
    const expenseDifference = moneyToMinor(ledger.expense) - moneyToMinor(totals.linkedInvoiced)
      - [...expensesWithoutDocument].reduce((sum, row) => sum + moneyToMinor(row.baseAmount), 0n);
    return {
      period, from, to, expensesWithoutDocument, documentsWithoutExpense, fiscal: totals, ledger,
      expenseDifference: minorToMoneyText(expenseDifference),
      summary: { expensesWithoutDocument: expensesWithoutDocument.length, documentsWithoutExpense: documentsWithoutExpense.length,
        reconciled: expensesWithoutDocument.length === 0 && expenseDifference === 0n }
    };
  });
}

/** ITBIS de los documentos contra las cuentas mapeadas del mayor. */
export async function itbisReconciliation(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const { period } = reportPeriodSchema.parse(req.query);
  const { from, to } = periodRange(period);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const fiscal = (await client.query(
      `SELECT
         coalesce(sum(CASE WHEN d.document_kind='CREDIT_NOTE' THEN -d.itbis_amount ELSE d.itbis_amount END)
           FILTER (WHERE d.direction='ISSUED' AND t.issuer='SELLER'),0)::text AS output,
         coalesce(sum(CASE WHEN d.document_kind='CREDIT_NOTE' THEN -(d.itbis_amount - d.itbis_to_cost)
                           ELSE d.itbis_amount - d.itbis_to_cost END)
           FILTER (WHERE d.direction='RECEIVED' OR t.issuer='BUYER'),0)::text AS input,
         coalesce(sum(d.itbis_withheld) FILTER (WHERE d.direction='RECEIVED' OR t.issuer='BUYER'),0)::text AS "itbisWithheldByUs",
         coalesce(sum(d.isr_withheld) FILTER (WHERE d.direction='RECEIVED' OR t.issuer='BUYER'),0)::text AS "isrWithheldByUs",
         coalesce(sum(d.itbis_withheld) FILTER (WHERE d.direction='ISSUED' AND t.issuer='SELLER'),0)::text AS "itbisWithheldByThird",
         coalesce(sum(d.isr_withheld) FILTER (WHERE d.direction='ISSUED' AND t.issuer='SELLER'),0)::text AS "isrWithheldByThird"
         FROM fiscal_documents d JOIN fiscal_document_types t ON t.code=d.document_type
        WHERE d.tenant_id=$1 AND d.status='VALID' AND d.issue_date BETWEEN $2::date AND $3::date`,
      [auth.tenantId, from, to])).rows[0];
    const purposes: Array<{ purpose: string; fiscalKey: string; sign: 1n | -1n }> = [
      { purpose: 'ITBIS_OUTPUT', fiscalKey: 'output', sign: -1n },
      { purpose: 'ITBIS_INPUT', fiscalKey: 'input', sign: 1n },
      { purpose: 'ITBIS_WITHHELD_BY_US', fiscalKey: 'itbisWithheldByUs', sign: -1n },
      { purpose: 'ISR_WITHHELD_BY_US', fiscalKey: 'isrWithheldByUs', sign: -1n },
      { purpose: 'ITBIS_WITHHELD_BY_THIRD', fiscalKey: 'itbisWithheldByThird', sign: 1n },
      { purpose: 'ISR_WITHHELD_BY_THIRD', fiscalKey: 'isrWithheldByThird', sign: 1n }
    ];
    const rows = [];
    for (const item of purposes) {
      const accounts = await mappedAccounts(client, auth.tenantId, item.purpose);
      const ledger = item.sign * await ledgerMovement(client, auth.tenantId, accounts.map((row) => row.accountId), from, to);
      const fiscalAmount = moneyToMinor(fiscal[item.fiscalKey]);
      rows.push({
        purpose: item.purpose, accounts: accounts.map((row) => row.code), mapped: accounts.length > 0,
        fiscalAmount: minorToMoneyText(fiscalAmount), ledgerAmount: minorToMoneyText(ledger),
        difference: minorToMoneyText(fiscalAmount - ledger)
      });
    }
    const unmapped = rows.filter((row) => !row.mapped && row.fiscalAmount !== '0.00').length;
    const differences = rows.filter((row) => row.mapped && row.difference !== '0.00').length;
    return { period, from, to, rows, summary: { unmapped, differences, reconciled: unmapped === 0 && differences === 0 } };
  });
}

/** IR-2 ↔ estados financieros: totales por sección del IR-2 contra el mayor, más ajustes. */
export async function ir2Reconciliation(req: Request) {
  requireCompanyScope(req);
  const auth = authOf(req);
  const data = yearQuerySchema.parse(req.query);
  return fiscalRepository.withTenant(auth.tenantId, async (client) => {
    const ir2 = await buildIr2(client, auth.tenantId, data.year, data.profile);
    const sections = ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'].map((section) => {
      const ir2Amount = section === 'EXPENSE'
        ? moneyToMinor(ir2.totals.COST ?? '0') + moneyToMinor(ir2.totals.EXPENSE ?? '0')
        : moneyToMinor(ir2.totals[section] ?? '0');
      const ledger = moneyToMinor(ir2.ledgerTotals[section] ?? '0');
      return { section, ledgerAmount: minorToMoneyText(ledger), ir2BookAmount: minorToMoneyText(ir2Amount),
        difference: minorToMoneyText(ledger - ir2Amount) };
    });
    return {
      year: ir2.year, statementProfile: ir2.statementProfile, from: ir2.from, to: ir2.to, sections,
      unmapped: ir2.unmapped, ledgerResult: ir2.ledgerResult, bookResult: ir2.bookResult,
      positiveAdjustments: ir2.positiveAdjustments, negativeAdjustments: ir2.negativeAdjustments,
      taxableIncome: ir2.taxableIncome, adjustments: ir2.adjustments,
      summary: { reconciled: sections.every((row) => row.difference === '0.00') && ir2.unmapped.length === 0 }
    };
  });
}


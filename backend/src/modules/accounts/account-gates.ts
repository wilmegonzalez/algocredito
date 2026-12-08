import { COMMERCIAL_PLAN_CODES } from '../subscriptions/plan-catalog.contract.js';
import type { PoolClient } from 'pg';
import { includesCustomerAccounts } from '../../shared/entitlements.contract.js';
import type { EffectiveEntitlements } from '../../shared/entitlements.contract.js';
import { getEffectiveEntitlements } from '../subscriptions/effective-entitlements.service.js';
import type { ProductType, RegulatoryClass } from './accounts.rules.js';
import { storedAuthorizationTrusted, type StoredAuthorizationRow } from './regulatory-authorization.js';

/** Cuentas está incluido en los derechos vigentes del plan; la autorización legal es independiente. */
export type CommercialReason = 'PROVIDER_CONTRACT_PENDING' | 'ENTITLEMENT_UNAVAILABLE' | 'SUBSCRIPTION_INACTIVE' | 'ENTERPRISE_REQUIRED' | null;

export type AccountAccessPurpose = 'NEW_ACTIVITY' | 'MEMBERSHIP' | 'RETURN' | 'REVERSAL' | 'CLOSURE' | 'DOCUMENT' | 'RELEASE';

/** A confirmed subscription remains evidence for returning existing funds after expiry.
 * Unknown/unavailable entitlements never authorize financial actions. */
export function commercialAccess(entitlements: EffectiveEntitlements, purpose: AccountAccessPurpose = 'NEW_ACTIVITY'): { available: boolean; reason: CommercialReason } {
  if ((entitlements.source !== 'ON_PREMISES' && !COMMERCIAL_PLAN_CODES.some(code=>code===entitlements.planCode)
    && entitlements.planCode!=='TRIAL' && !(entitlements.source==='ALGOBACK_SUBSCRIPTION' && entitlements.planCode==='INTERNAL_FULL'))
    || entitlements.source === 'UNAVAILABLE' || entitlements.readOnlyReason === 'ENTITLEMENT_UNAVAILABLE')
    return { available: false, reason: 'ENTITLEMENT_UNAVAILABLE' };
  const limit = entitlements.limits?.clients;
  if (limit !== null && (!Number.isSafeInteger(limit) || Number(limit) < 0))
    return { available: false, reason: 'ENTITLEMENT_UNAVAILABLE' };
  if (purpose !== 'NEW_ACTIVITY' && purpose !== 'MEMBERSHIP') return { available: true, reason: null };
  if (!entitlements.canWrite) return { available: false, reason: 'SUBSCRIPTION_INACTIVE' };
  if (purpose !== 'MEMBERSHIP' && !includesCustomerAccounts(entitlements)) return { available: false, reason: 'ENTERPRISE_REQUIRED' };
  return { available: true, reason: null };
}

export async function resolveCommercialAccess(client: PoolClient, tenantId: string, purpose: AccountAccessPurpose = 'NEW_ACTIVITY') {
  return commercialAccess(await getEffectiveEntitlements(client, tenantId), purpose);
}

export function fail(status: number, code: string, message: string): never {
  throw Object.assign(new Error(message), { status, code });
}

export async function assertCommercialAccess(client: PoolClient, tenantId: string, purpose: AccountAccessPurpose = 'NEW_ACTIVITY') {
  const access = await resolveCommercialAccess(client, tenantId, purpose);
  if (!access.available) {
    fail(403, 'ACCOUNTS_MODULE_UNAVAILABLE',
      'Cuentas de Clientes no está habilitado comercialmente para esta empresa.');
  }
}

export interface TypeRow {
  code: ProductType;
  label: string;
  regulatoryClass: RegulatoryClass;
  family: string;
  numberingModule: string;
  isAvailable: boolean;
  hasHolders: boolean;
}

export async function productType(client: PoolClient, code: string): Promise<TypeRow | undefined> {
  const result = await client.query<TypeRow>(
    `SELECT code, label, regulatory_class AS "regulatoryClass", family,
            numbering_module AS "numberingModule", is_available AS "isAvailable",
            has_holders AS "hasHolders"
       FROM account_product_types WHERE code=$1`, [code]);
  return result.rows[0];
}

export interface ClassAuthorizationStatus {
  requiresAuthorization: boolean;
  /** Vigente por declaración OWNER o documento firmado verificado; sin confundir sus orígenes. */
  authorized: boolean;
  signatureVerified: boolean | null;
  latest: (StoredAuthorizationRow & { validFrom: string; validUntil: string; legalValidUntil: string | null;
    authority: string; licenseReference: string; importedVia: string; importedAt: string }) | null;
  legacyUnsignedRecords: number;
  declaration?: { action:string; institution_kind:string; fiscal_mode:string; valid_until:string|null } | null;
  /** Decisión exclusiva de AlgoCrédito Admin (180); la declaración o la firma solo la solicitan. */
  platformEligibility?: PlatformEligibility;
}

export type PlatformEligibilityState = 'NOT_REQUIRED' | 'NOT_REQUESTED' | 'PENDING_REVIEW' | 'GRANTED' | 'LEGACY_TRANSITION'
  | 'RENEWAL_REVIEW' | 'EXPIRED' | 'SUSPENDED' | 'REVOKED' | 'BASIS_INACTIVE';
export interface PlatformEligibility { state: PlatformEligibilityState; eligible: boolean; legalBasisValid: boolean;
  lastAction: string | null; decidedAt: string | null; validUntil: string | null }

/**
 * Admisión legal: declaración institucional vigente o contrato firmado161.
 * La firma de los sobres anteriores se verifica siempre; las decisiones OWNER
 * no se presentan como firmadas. Los registros sin firma160 nunca habilitan.
 */
export async function classAuthorizationStatus(client: PoolClient, tenantId: string, regulatoryClass: string): Promise<ClassAuthorizationStatus> {
  const result = await client.query<{ requires: boolean | null; db_authorized: boolean; legacy: number; has_declarations:boolean;
    eligibility_state: PlatformEligibilityState; eligible: boolean; legal: boolean }>(
    `SELECT (SELECT requires_authorization FROM account_regulatory_classes WHERE code=$2) AS requires,
            account_class_authorized_161($1,$2) AS db_authorized,
            account_platform_eligibility_state_180($1,$2) AS eligibility_state,
            account_platform_eligible_180($1,$2) AS eligible, account_legal_class_authorized_180($1,$2) AS legal,
            (SELECT count(*)::int FROM account_regulatory_authorizations WHERE tenant_id=$1 AND regulatory_class=$2) AS legacy,
            to_regclass('public.account_type_declarations') IS NOT NULL AS has_declarations`,
    [tenantId, regulatoryClass]);
  const head = result.rows[0];
  if (!head || head.requires === null) {
    return { requiresAuthorization: true, authorized: false, signatureVerified: null, latest: null, legacyUnsignedRecords: 0 };
  }
  const latest = await client.query<ClassAuthorizationStatus['latest'] & object>(
    `SELECT authorization_id AS "authorizationId", tenant_id AS "tenantId", regulatory_class AS "regulatoryClass",
            action, sequence, key_id AS "keyId", canonical_document AS "canonicalDocument",
            document_sha256 AS "documentSha256", signature, valid_from::text AS "validFrom",
            valid_until::text AS "validUntil", legal_valid_until::text AS "legalValidUntil", authority,
            license_reference AS "licenseReference", imported_via AS "importedVia", imported_at AS "importedAt"
       FROM account_signed_authorizations WHERE tenant_id=$1 AND regulatory_class=$2
      ORDER BY sequence DESC LIMIT 1`, [tenantId, regulatoryClass]);
  const declaration = head.has_declarations ? (await client.query(`SELECT * FROM account_current_declaration_174($1,$2)`,[tenantId,regulatoryClass])).rows[0] ?? null : null;
  const row = latest.rows[0] ?? null;
  const signatureVerified = row ? storedAuthorizationTrusted(row) : null;
  const decision = (await client.query<{ action: string; created_at: string; valid_until: string | null }>(
    `SELECT action,created_at,valid_until::text FROM account_platform_eligibility_decisions
      WHERE tenant_id=$1 AND regulatory_class=$2 ORDER BY sequence DESC LIMIT 1`, [tenantId, regulatoryClass])).rows[0];
  const platformEligibility: PlatformEligibility = { state: head.eligibility_state, eligible: head.eligible, legalBasisValid: head.legal,
    lastAction: decision?.action ?? null, decidedAt: decision?.created_at ?? null, validUntil: decision?.valid_until ?? null };
  return {
    requiresAuthorization: head.requires,
    authorized: !head.requires || (head.db_authorized && (Boolean(declaration) || signatureVerified === true)),
    signatureVerified,
    latest: row,
    legacyUnsignedRecords: head.legacy, declaration, platformEligibility
  };
}

export async function legalClassAuthorized(client: PoolClient, tenantId: string, regulatoryClass: string) {
  return (await classAuthorizationStatus(client, tenantId, regulatoryClass)).authorized;
}

export async function classAuthorized(client: PoolClient, tenantId: string, regulatoryClass: string) {
  if (regulatoryClass !== 'DEPOSIT_TAKING') return legalClassAuthorized(client, tenantId, regulatoryClass);
  const result = await client.query<{ allowed: boolean }>(
    'SELECT public.account_operational_class_authorized_234($1,$2) AS allowed', [tenantId, regulatoryClass]);
  return result.rows[0]?.allowed === true;
}

export async function assertTypeOpenable(client: PoolClient, tenantId: string, code: string) {
  const type = await productType(client, code);
  if (!type) fail(404, 'ACCOUNT_PRODUCT_TYPE_NOT_FOUND', 'El tipo de producto no existe.');
  if (!type.isAvailable) {
    fail(409, 'ACCOUNT_PRODUCT_TYPE_UNAVAILABLE', 'Este tipo de producto está reservado y todavía no puede ofrecerse.');
  }
  if (!await classAuthorized(client, tenantId, type.regulatoryClass)) {
    fail(409, 'ACCOUNT_AUTHORIZATION_REQUIRED',
      'La institución tiene un bloqueo para nuevas operaciones con este tipo de cuenta. Revisa su estado en Configuración de cuentas.');
  }
  return type;
}

/** Administrative fiscal admission; formulas/postings remain in the canonical engine. */
export async function interestClassAuthorized(client:PoolClient,tenantId:string,regulatoryClass:string){
 const status=await classAuthorizationStatus(client,tenantId,regulatoryClass);
 return status.authorized && (!status.declaration || status.declaration.fiscal_mode==='NO_WITHHOLDING_DOCUMENTED');
}
/** Explicitly authorized 3D separation: a return is never a new opening/deposit. */
export async function accountReturnAllowed(client:PoolClient,tenantId:string,accountId:string,regulatoryClass:string){
 const { rows } = await client.query<{ allowed: boolean; savings: boolean }>(
   `SELECT public.account_return_allowed_174($1,$2) AS allowed,
      EXISTS (SELECT 1 FROM public.customer_accounts
        WHERE tenant_id=$1 AND id=$2 AND product_type='SAVINGS_DEMAND') AS savings`, [tenantId,accountId]);
 if (rows[0]?.allowed !== true) return false;
 if (rows[0].savings || await legalClassAuthorized(client,tenantId,regulatoryClass)) return true;
 const declared=(await client.query(`SELECT EXISTS(SELECT 1 FROM account_type_declarations d JOIN customer_accounts a ON a.tenant_id=d.tenant_id AND a.product_type=d.product_type JOIN organizations o ON o.id=a.tenant_id
 WHERE a.tenant_id=$1 AND a.id=$2 AND d.action='ENABLED' AND d.created_at<=a.activated_at) AS valid`,[tenantId,accountId])).rows[0].valid;
 if(declared)return true;
 // The historical platform envelope is still cryptographically verified.
 const history=(await client.query<StoredAuthorizationRow>(`SELECT s.authorization_id AS "authorizationId",s.tenant_id AS "tenantId",s.regulatory_class AS "regulatoryClass",s.action,s.sequence,s.key_id AS "keyId",s.canonical_document AS "canonicalDocument",s.document_sha256 AS "documentSha256",s.signature
 FROM account_signed_authorizations s JOIN customer_accounts a ON a.tenant_id=s.tenant_id JOIN organizations o ON o.id=a.tenant_id WHERE a.tenant_id=$1 AND a.id=$2 AND s.regulatory_class=$3 AND s.action IN ('GRANTED','REINSTATED') AND s.imported_at<=a.activated_at AND s.valid_from<=(a.activated_at AT TIME ZONE o.timezone)::date AND least(s.valid_until,coalesce(s.legal_valid_until,s.valid_until))>=(a.activated_at AT TIME ZONE o.timezone)::date`,[tenantId,accountId,regulatoryClass])).rows;
 return history.some(row=>storedAuthorizationTrusted(row));
}

export async function assertNewAccountActivity(client:PoolClient,tenantId:string) {
  await assertCommercialAccess(client,tenantId);
  if(!includesCustomerAccounts(await getEffectiveEntitlements(client,tenantId)))
    fail(403,'ACCOUNTS_MODULE_UNAVAILABLE','Cuentas de clientes requiere el plan Empresarial.');
}

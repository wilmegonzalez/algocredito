import type { PoolClient } from 'pg';
import type { EffectiveEntitlements } from '../../shared/entitlements.contract.js';
import { getEffectiveEntitlements } from '../subscriptions/effective-entitlements.service.js';
import type { ProductType, RegulatoryClass } from './accounts.rules.js';
import { storedAuthorizationTrusted, type StoredAuthorizationRow } from './regulatory-authorization.js';

/**
 * Tres llaves de habilitación, todas obligatorias y de fallo cerrado:
 *
 * 1. técnica: el tipo de producto está disponible en la plataforma;
 * 2. comercial: el plan contratado incluye Cuentas de Clientes;
 * 3. legal: la clase regulatoria tiene una autorización vigente registrada por
 *    la plataforma (nunca por el tenant).
 *
 * Llave comercial: el contrato de AlgoBack todavía no publica un módulo
 * `accounts`, y el catálogo/planes locales solo admiten los módulos conocidos.
 * Hasta que exista ese contrato no se inventan respuestas del proveedor ni
 * licencias: solo una instalación propia (ON_PREMISES, donde no hay billing de
 * plataforma) o el simulador de desarrollo/pruebas (prohibido en producción)
 * habilitan el módulo. Cualquier suscripción comercial lo ve no disponible.
 */
export type CommercialReason = 'PROVIDER_CONTRACT_PENDING' | 'ENTITLEMENT_UNAVAILABLE' | null;

export function commercialAccess(entitlements: EffectiveEntitlements): { available: boolean; reason: CommercialReason } {
  if (entitlements.source === 'ON_PREMISES' || entitlements.source === 'DEVELOPMENT_SIMULATION') {
    return { available: true, reason: null };
  }
  if (entitlements.source === 'UNAVAILABLE') return { available: false, reason: 'ENTITLEMENT_UNAVAILABLE' };
  return { available: false, reason: 'PROVIDER_CONTRACT_PENDING' };
}

export async function resolveCommercialAccess(client: PoolClient, tenantId: string) {
  return commercialAccess(await getEffectiveEntitlements(client, tenantId));
}

export function fail(status: number, code: string, message: string): never {
  throw Object.assign(new Error(message), { status, code });
}

export async function assertCommercialAccess(client: PoolClient, tenantId: string) {
  const access = await resolveCommercialAccess(client, tenantId);
  if (!access.available) {
    fail(403, 'ACCOUNTS_MODULE_UNAVAILABLE',
      'Cuentas de Clientes no está incluido en el plan de esta empresa.');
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
  /** Vigente en la base y con firma verificada por el backend. */
  authorized: boolean;
  signatureVerified: boolean | null;
  latest: (StoredAuthorizationRow & { validFrom: string; validUntil: string; legalValidUntil: string | null;
    authority: string; licenseReference: string; importedVia: string; importedAt: string }) | null;
  legacyUnsignedRecords: number;
}

/**
 * Llave legal (161): la base confirma el último documento vigente de esta
 * instalación y el backend vuelve a verificar su firma Ed25519 con las claves
 * de confianza. Las autorizaciones sin firma de la 160 quedan como evidencia y
 * no habilitan nada.
 */
export async function classAuthorizationStatus(client: PoolClient, tenantId: string, regulatoryClass: string): Promise<ClassAuthorizationStatus> {
  const result = await client.query<{ requires: boolean | null; db_authorized: boolean; legacy: number }>(
    `SELECT (SELECT requires_authorization FROM account_regulatory_classes WHERE code=$2) AS requires,
            account_class_authorized_161($1,$2) AS db_authorized,
            (SELECT count(*)::int FROM account_regulatory_authorizations WHERE tenant_id=$1 AND regulatory_class=$2) AS legacy`,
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
  const row = latest.rows[0] ?? null;
  const signatureVerified = row ? storedAuthorizationTrusted(row) : null;
  return {
    requiresAuthorization: head.requires,
    authorized: !head.requires || (head.db_authorized && signatureVerified === true),
    signatureVerified,
    latest: row,
    legacyUnsignedRecords: head.legacy
  };
}

export async function classAuthorized(client: PoolClient, tenantId: string, regulatoryClass: string) {
  return (await classAuthorizationStatus(client, tenantId, regulatoryClass)).authorized;
}

export async function assertTypeOpenable(client: PoolClient, tenantId: string, code: string) {
  const type = await productType(client, code);
  if (!type) fail(404, 'ACCOUNT_PRODUCT_TYPE_NOT_FOUND', 'El tipo de producto no existe.');
  if (!type.isAvailable) {
    fail(409, 'ACCOUNT_PRODUCT_TYPE_UNAVAILABLE', 'Este tipo de producto está reservado y todavía no puede ofrecerse.');
  }
  if (!await classAuthorized(client, tenantId, type.regulatoryClass)) {
    fail(409, 'ACCOUNT_AUTHORIZATION_REQUIRED',
      'La empresa no tiene una autorización legal vigente para esta clase de producto. La registra la plataforma.');
  }
  return type;
}

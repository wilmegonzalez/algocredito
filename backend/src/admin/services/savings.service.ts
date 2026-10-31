import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { internalPlatformRepository as platform } from '../../modules/internal-platform/internal-platform.repository.js';
import { storedAuthorizationTrusted, type StoredAuthorizationRow } from '../../modules/accounts/regulatory-authorization.js';
import { adminWithTenant, integrationQuery, integrationTx } from '../db.js';
import { AdminError, ctx, principal } from '../http.js';
import { pageSchema } from './tenants.service.js';

/**
 * Elegibilidad de plataforma para captación (180). La empresa solo la solicita con su
 * declaración o una firma; aquí se revisa y se decide mediante solicitudes con
 * segregación. Las lecturas devuelven estados y conteos, nunca importes ni clientes.
 */
export const SAVINGS_CLASS = 'DEPOSIT_TAKING' as const;
const uuid = z.string().guid('Invalid uuid');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const savingsPayloadSchemas = {
  SAVINGS_ELIGIBILITY_GRANT: z.object({
    regulatoryClass: z.literal(SAVINGS_CLASS), expectedSequence: z.number().int().min(0).max(1_000_000),
    declarationId: uuid.optional(), signedAuthorizationId: uuid.optional(), validUntil: isoDate.optional()
  }).strict().refine((p) => Boolean(p.declarationId) !== Boolean(p.signedAuthorizationId), 'Indica una sola base jurídica.'),
  SAVINGS_ELIGIBILITY_SUSPEND: z.object({ regulatoryClass: z.literal(SAVINGS_CLASS), expectedSequence: z.number().int().min(1).max(1_000_000) }).strict(),
  SAVINGS_ELIGIBILITY_REVOKE: z.object({ regulatoryClass: z.literal(SAVINGS_CLASS), expectedSequence: z.number().int().min(1).max(1_000_000) }).strict()
} as const;
export type SavingsRequestType = keyof typeof savingsPayloadSchemas;
export const SAVINGS_ACTIONS: Record<SavingsRequestType, 'GRANTED' | 'SUSPENDED' | 'REVOKED'> = {
  SAVINGS_ELIGIBILITY_GRANT: 'GRANTED', SAVINGS_ELIGIBILITY_SUSPEND: 'SUSPENDED', SAVINGS_ELIGIBILITY_REVOKE: 'REVOKED'
};
export function isSavingsRequest(type: string): type is SavingsRequestType { return type in savingsPayloadSchemas; }

interface Overview {
  state: string; legalBasisValid: boolean; eligible: boolean; authorized: boolean; platformProhibited: boolean;
  declaration: { id: string; version: number; action: string; createdAt: string } | null;
  signedAuthorizationId: string | null;
  lastDecision: { sequence: number; action: string; createdAt: string; validUntil: string | null;
    declarationId: string | null; signedAuthorizationId: string | null } | null;
  accountsByStatus: Record<string, number>; accountsWithBalance: number; movements: number; pendingOperations: number;
  activeHolds: number; activeMandates: number; interestAccruedNotCredited: number; interestPostings: number;
}

async function overview(client: Pick<PoolClient, 'query'>, tenantId: string): Promise<Overview> {
  return (await client.query('SELECT platform_admin_savings_overview_180($1) AS o', [tenantId])).rows[0].o as Overview;
}

export async function savingsQueue(input: z.infer<typeof pageSchema>) {
  const rows = (await integrationQuery(`SELECT tenant_id AS "tenantId",tenant_name AS "tenantName",state,declaration_id AS "declarationId",
      declaration_version AS "declarationVersion",declared_at AS "declaredAt",signed_authorization_id AS "signedAuthorizationId",
      last_sequence AS "lastSequence",last_action AS "lastAction",decided_at AS "decidedAt",total_count AS total
    FROM platform_admin_savings_queue_180($1,$2)`, [input.limit, input.offset])).rows;
  return { items: rows.map(({ total: _total, ...row }) => row), total: rows[0]?.total ?? 0, limit: input.limit, offset: input.offset };
}

/** Expediente de una empresa: base jurídica, decisiones e inventario de obligaciones. */
export async function savingsTenant(tenantIdRaw: string) {
  const tenantId = uuid.parse(tenantIdRaw);
  return adminWithTenant(tenantId, async (client) => {
    const company = (await client.query(`SELECT name,legal_name AS "legalName",tax_id AS "taxId",entity_type AS "entityType"
      FROM organizations WHERE id=$1`, [tenantId])).rows[0];
    if (!company) throw new AdminError(404, 'TENANT_NOT_FOUND', 'Empresa no encontrada.');
    const summary = await overview(client, tenantId);
    const declarations = (await client.query(`SELECT id,version,action,institution_kind AS "institutionKind",legal_name AS "legalName",
        tax_id AS "taxId",legal_reference AS "legalReference",authority,fiscal_mode AS "fiscalMode",valid_from::text AS "validFrom",
        valid_until::text AS "validUntil",document_snapshot AS documents,actor_name AS "actorName",reason,terms_version AS "termsVersion",
        created_at AS "createdAt" FROM account_type_declarations WHERE tenant_id=$1 AND product_type='SAVINGS_DEMAND'
      ORDER BY version DESC LIMIT 20`, [tenantId])).rows;
    const decisions = (await client.query(`SELECT sequence,action,declaration_id AS "declarationId",signed_authorization_id AS "signedAuthorizationId",
        valid_until::text AS "validUntil",reason,requested_by AS "requestedBy",approved_by AS "approvedBy",executed_by AS "executedBy",
        admin_request_id AS "adminRequestId",evidence,created_at AS "createdAt" FROM account_platform_eligibility_decisions
      WHERE tenant_id=$1 AND regulatory_class=$2 ORDER BY sequence DESC`, [tenantId, SAVINGS_CLASS])).rows;
    return { tenantId, subscriber: company, summary, declarations, decisions,
      notice: 'Conceder la elegibilidad permite que la empresa opere ahorro con su base jurídica vigente; no es una licencia gubernamental. Suspender o revocar impide nuevas operaciones y conserva devoluciones, saldos e historia.' };
  }, { readOnlySnapshot: true });
}

/** La persona del panel no decide sobre una empresa a la que pertenece (por correo). */
export async function assertNoTenantMembership(client: Pick<PoolClient, 'query'>, tenantId: string, email: string) {
  const conflict = await client.query(`SELECT 1 FROM admin_integration_memberships_179() m JOIN users u ON u.id=m.user_id
    WHERE m.tenant_id=$1 AND lower(btrim(u.email))=lower(btrim($2)) LIMIT 1`, [tenantId, email]);
  if (conflict.rowCount) {
    throw new AdminError(409, 'ADMIN_TENANT_CONFLICT', 'Tu correo pertenece a un usuario de esta empresa: otra persona debe decidir.');
  }
}

/** Validación al crear la solicitud: la base indicada es la vigente y la transición tiene sentido. */
export async function validateSavingsRequest(req: Request, type: SavingsRequestType, tenantId: string, payload: Record<string, unknown>) {
  await integrationTx(async (client) => {
    await assertNoTenantMembership(client, tenantId, principal(req).email);
    const summary = await overview(client, tenantId);
    assertBasis(type, summary, payload);
  });
}

function assertBasis(type: SavingsRequestType, summary: Overview, payload: Record<string, unknown>) {
  const sequence = summary.lastDecision?.sequence ?? 0;
  if (payload.expectedSequence !== sequence) {
    throw new AdminError(409, 'ACCOUNT_ELIGIBILITY_STALE', 'La elegibilidad cambió. Vuelve a consultar la empresa.');
  }
  if (type === 'SAVINGS_ELIGIBILITY_GRANT') {
    if (summary.platformProhibited) throw new AdminError(409, 'ACCOUNT_PLATFORM_PROHIBITION', 'Hay una prohibición explícita vigente de la plataforma.');
    const basisOk = payload.declarationId ? summary.declaration?.id === payload.declarationId && summary.declaration.action === 'ENABLED'
      : !summary.declaration && summary.signedAuthorizationId === payload.signedAuthorizationId;
    if (!basisOk) throw new AdminError(409, 'ACCOUNT_ELIGIBILITY_BASIS_STALE', 'La base jurídica indicada ya no es la vigente de la empresa.');
    if (!summary.legalBasisValid) {
      throw new AdminError(422, 'ACCOUNT_ELIGIBILITY_LEGAL_BASIS_INVALID', 'La declaración, la representación o el perfil de la institución no están vigentes.');
    }
  } else if (!summary.lastDecision || (type === 'SAVINGS_ELIGIBILITY_SUSPEND'
    ? !['GRANTED', 'LEGACY_TRANSITION'].includes(summary.lastDecision.action)
    : summary.lastDecision.action === 'REVOKED')) {
    throw new AdminError(409, 'ACCOUNT_ELIGIBILITY_TRANSITION_INVALID', 'La elegibilidad no está en un estado que admita esta decisión.');
  }
}

const SQL_ERRORS: Record<string, [number, string]> = {
  ACCOUNT_ELIGIBILITY_STALE: [409, 'La elegibilidad cambió. Vuelve a consultar la empresa.'],
  ACCOUNT_ELIGIBILITY_BASIS_STALE: [409, 'La base jurídica cambió desde la aprobación. Crea una solicitud nueva.'],
  ACCOUNT_ELIGIBILITY_EVIDENCE_REQUIRED: [422, 'La declaración no conserva un respaldo legal íntegro.'],
  ACCOUNT_ELIGIBILITY_NEW_BASIS_REQUIRED: [409, 'Tras una revocación solo se revisa una base jurídica nueva.'],
  ACCOUNT_ELIGIBILITY_LEGAL_BASIS_INVALID: [422, 'La base jurídica de la empresa no está vigente.'],
  ACCOUNT_ELIGIBILITY_ALREADY_GRANTED: [409, 'La elegibilidad ya está concedida con esa base.'],
  ACCOUNT_ELIGIBILITY_TRANSITION_INVALID: [409, 'La elegibilidad no admite esta decisión.'],
  ACCOUNT_PLATFORM_PROHIBITION: [409, 'Hay una prohibición explícita vigente de la plataforma.'],
  PLATFORM_ADMIN_ACTOR_INVALID: [403, 'Tu rol no permite ejecutar esta decisión.'],
  PLATFORM_ADMIN_DECISION_INVALID: [422, 'La decisión no es válida.']
};

/** Efecto en la base principal, dentro de la transacción del recibo de integración. */
export async function executeSavingsDecision(req: Request, main: PoolClient, row: { id: string; type: SavingsRequestType; tenantId: string;
  payload: Record<string, unknown>; reason: string; requestedBy: string; reviewerId: string; fingerprint: string }) {
  const admin = principal(req);
  const payload = savingsPayloadSchemas[row.type].parse(row.payload) as Record<string, unknown>;
  await assertNoTenantMembership(main, row.tenantId, admin.email);
  const summary = await overview(main, row.tenantId);
  assertBasis(row.type, summary, payload);
  if (payload.signedAuthorizationId) {
    // La firma de plataforma se verifica criptográficamente antes de conceder.
    const signed = (await main.query<StoredAuthorizationRow>(`SELECT authorization_id AS "authorizationId",tenant_id AS "tenantId",
        regulatory_class AS "regulatoryClass",action,sequence,key_id AS "keyId",canonical_document AS "canonicalDocument",
        document_sha256 AS "documentSha256",signature FROM account_signed_authorizations WHERE authorization_id=$1 AND tenant_id=$2`,
      [payload.signedAuthorizationId, row.tenantId])).rows[0];
    if (!signed || !storedAuthorizationTrusted(signed)) {
      throw new AdminError(422, 'ACCOUNT_ELIGIBILITY_SIGNATURE_UNTRUSTED', 'La autorización firmada no se verifica con una clave de confianza.');
    }
  }
  const evidence = { declarationVersion: summary.declaration?.version ?? null, legalBasisValid: summary.legalBasisValid,
    accountsByStatus: summary.accountsByStatus, accountsWithBalance: summary.accountsWithBalance, pendingOperations: summary.pendingOperations };
  let sequence: number;
  try {
    sequence = (await main.query('SELECT platform_admin_savings_eligibility_decision_180($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) AS sequence',
      [row.tenantId, SAVINGS_CLASS, SAVINGS_ACTIONS[row.type], payload.declarationId ?? null, payload.signedAuthorizationId ?? null,
        payload.expectedSequence, payload.validUntil ?? null, row.reason, row.requestedBy, row.reviewerId, row.id, evidence])).rows[0].sequence;
  } catch (error) {
    const message = (error as { message?: string }).message ?? '';
    const known = SQL_ERRORS[message];
    if (known) throw new AdminError(known[0], message, known[1]);
    throw error;
  }
  const context = ctx(req);
  await platform.recordInternalAudit({ tenantId: row.tenantId, clientId: 'algocredito-admin', keyId: 'admin-session', actorId: admin.adminId,
    action: `PLATFORM_${row.type}`, outcome: 'SUCCESS', reason: row.reason, idempotencyKey: `admreq:${row.id}`, requestId: context.requestId,
    correlationId: context.requestId, ipAddress: context.ip, userAgent: context.userAgent,
    metadata: { adminRequestId: row.id, sequence, regulatoryClass: SAVINGS_CLASS } }, main);
  const after = await overview(main, row.tenantId);
  return { sequence, action: SAVINGS_ACTIONS[row.type], state: after.state, eligible: after.eligible };
}

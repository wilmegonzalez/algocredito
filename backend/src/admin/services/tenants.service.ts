import type { PoolClient } from 'pg';
import { z } from 'zod';
import { internalPlatformRepository as platform } from '../../modules/internal-platform/internal-platform.repository.js';
import { integrationQuery, adminWithTenant } from '../db.js';
import { AdminError } from '../http.js';

export const pageSchema = z.object({
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(25),
  offset: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(100_000).default(0)
});

export const tenantListSchema = pageSchema.extend({
  search: z.string().trim().max(140).default(''),
  status: z.enum(['ACTIVE', 'SUSPENDED', 'EXPIRED', 'INACTIVE']).optional(),
  trial: z.enum(['ACTIVE', 'EXPIRED', 'NONE']).optional(),
  subscription: z.enum(['TRIALING', 'ACTIVE', 'PAST_DUE', 'CANCELED', 'NONE']).optional()
}).strict();

const uuid = z.string().guid('Invalid uuid');

/**
 * Situación del acceso separada en tres conceptos que no deben confundirse:
 * suspensión administrativa de plataforma (bloquea el acceso), estado comercial
 * de la suscripción (autoridad AlgoBack o prueba local) y restricción financiera
 * (no existe aquí: el panel no la crea ni la modifica).
 */
function accessView(snapshot: Awaited<ReturnType<typeof platform.tenantSnapshot>>) {
  return {
    platformSuspension: snapshot.suspendedAt ? { at: snapshot.suspendedAt, reason: snapshot.suspensionReason } : null,
    accessBlocked: snapshot.suspendedAt !== null || snapshot.status === 'INACTIVE',
    commercialStatus: snapshot.subscription?.status ?? 'NONE',
    billingAuthority: snapshot.subscription?.billingAuthority ?? null,
    financialRestriction: 'NOT_MANAGED_BY_PANEL'
  };
}

async function snapshotOf(tenantId: string) {
  return adminWithTenant(tenantId, (client) => platform.tenantSnapshot(client, tenantId), { readOnlySnapshot: true });
}

export async function listTenants(input: z.infer<typeof tenantListSchema>) {
  const page = await platform.listTenantIds({ ...input, search: input.search });
  const items = [];
  // Lotes pequeños: no más conexiones simultáneas que el pool del panel.
  for (let index = 0; index < page.ids.length; index += 4) {
    items.push(...await Promise.all(page.ids.slice(index, index + 4).map(async (tenantId) => {
      const snapshot = await snapshotOf(tenantId);
      return { ...snapshot, access: accessView(snapshot) };
    })));
  }
  return { items, total: page.total, limit: input.limit, offset: input.offset };
}

async function operatorOf(client: PoolClient, tenantId: string) {
  const current = (await client.query(`SELECT version,source,entity_type AS "entityType",tax_id_type AS "taxIdType",tax_id AS "taxId",
      legal_name AS "legalName",institution_link_id AS "linkId",origin,created_at AS "createdAt"
    FROM tenant_operator_versions WHERE tenant_id=$1 ORDER BY version DESC LIMIT 1`, [tenantId])).rows[0] ?? null;
  const history = (await client.query(`SELECT version,source,legal_name AS "legalName",origin,created_at AS "createdAt"
    FROM tenant_operator_versions WHERE tenant_id=$1 ORDER BY version DESC LIMIT 20`, [tenantId])).rows;
  return { current, history };
}

export async function tenantDetail(tenantIdRaw: string) {
  const tenantId = uuid.parse(tenantIdRaw);
  const exists = await integrationQuery('SELECT 1 FROM organizations WHERE id=$1', [tenantId]);
  if (!exists.rowCount) throw new AdminError(404, 'TENANT_NOT_FOUND', 'Empresa no encontrada.');
  return adminWithTenant(tenantId, async (client) => {
    const snapshot = await platform.tenantSnapshot(client, tenantId);
    const subscriber = (await client.query(`SELECT legal_name AS "legalName",tax_id AS "taxId",tax_id_type AS "taxIdType",
        entity_type AS "entityType" FROM organizations WHERE id=$1`, [tenantId])).rows[0] ?? null;
    const members = (await client.query(`SELECT m.id AS "membershipId",u.id AS "userId",u.name,u.email,m.role::text AS role,
        m.is_active AS "isActive",u.is_active AS "userActive",m.mfa_enabled AS "mfaEnabled",
        (m.mfa_locked_until>now()) AS "mfaLocked"
      FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=$1 ORDER BY m.created_at LIMIT 200`, [tenantId])).rows;
    const platformHistory = (await client.query(`SELECT action,outcome,reason,external_actor_id AS "actorId",created_at AS "createdAt"
      FROM internal_platform_audit_log WHERE tenant_id=$1 AND action LIKE 'PLATFORM\\_%' ESCAPE '\\'
      ORDER BY created_at DESC LIMIT 50`, [tenantId])).rows;
    return {
      ...snapshot,
      access: accessView(snapshot),
      subscriber,
      financialOperator: await operatorOf(client, tenantId),
      trialHistory: await platform.trialHistory(client, tenantId),
      members,
      platformHistory
    };
  }, { readOnlySnapshot: true });
}

/** Otras empresas con la misma identificación fiscal (posible abuso de pruebas). */
export async function tenantsSharingTaxId(tenantId: string) {
  const result = await integrationQuery(`SELECT other.id,other.name,other.created_at AS "createdAt"
    FROM organizations self JOIN organizations other
      ON other.id<>self.id AND other.tax_id IS NOT NULL AND regexp_replace(other.tax_id,'[^0-9A-Za-z]','','g')
        =regexp_replace(self.tax_id,'[^0-9A-Za-z]','','g')
    WHERE self.id=$1 AND self.tax_id IS NOT NULL ORDER BY other.created_at LIMIT 20`, [tenantId]);
  return result.rows;
}

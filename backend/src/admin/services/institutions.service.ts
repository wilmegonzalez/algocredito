import {approvalEvidence,institutionEvidenceAvailability,institutionEvidenceTx} from './institution-evidence.service.js';
import {prepareCommand,deliverCommand,lockAdminAuthority} from '../integration.js';
import {canonicalFingerprint} from '../crypto.js';
import type { Request } from 'express';
import type {PoolClient} from 'pg';
import { z } from 'zod';
import { internalPlatformRepository as platform } from '../../modules/internal-platform/internal-platform.repository.js';
import { integrationQuery, adminWithTenant } from '../db.js';
import { AdminError, ctx, principal, writeAudit } from '../http.js';
import { pageSchema } from './tenants.service.js';

export const decisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT', 'REVOKE']),
  expectedVersion: z.number().refine(Number.isInteger, 'Expected integer, received float').positive(),
  reason: z.string().trim().min(10).max(500),
  reviewId: z.string().regex(/^[1-9][0-9]{0,19}$/).optional()
}).strict();

const uuid = z.string().guid('Invalid uuid');

export async function pendingLinks(input: z.infer<typeof pageSchema>) {
  const rows = (await integrationQuery(`SELECT tenant_id AS "tenantId",tenant_name AS "tenantName",link_id AS "linkId",legal_name AS "legalName",
      tax_id AS "taxId",requested_at AS "requestedAt",version,total_count AS total
    FROM platform_admin_pending_institution_links_178($1,$2)`, [input.limit, input.offset])).rows;
  return { items: rows.map(({ total: _total, ...row }) => row), total: rows[0]?.total ?? 0, limit: input.limit, offset: input.offset };
}

/**
 * Vinculaciones de una empresa con su evidencia (metadatos; el archivo se
 * descarga aparte, comprobando su SHA-256). La operadora fijada y el titular
 * de la suscripción se muestran por separado: no son la misma cosa.
 */
export async function tenantLinks(tenantIdRaw: string) {
  const documentReviewAvailable=await institutionEvidenceAvailability();
  const tenantId = uuid.parse(tenantIdRaw);
  return adminWithTenant(tenantId, async (client) => {
    const company = (await client.query(`SELECT name,legal_name AS "legalName",tax_id AS "taxId",entity_type AS "entityType"
      FROM organizations WHERE id=$1`, [tenantId])).rows[0];
    if (!company) throw new AdminError(404, 'TENANT_NOT_FOUND', 'Empresa no encontrada.');
    const links = (await client.query(`SELECT id,legal_name AS "legalName",tax_id AS "taxId",representative_role AS "representativeRole",
        status,version,representation_valid_until::text AS "representationValidUntil",document_snapshot AS documents,
        requested_by AS "requestedBy",requested_by_name AS "requestedByName",requested_at AS "requestedAt",
        reviewed_by_platform AS "reviewedBy",reviewed_at AS "reviewedAt",review_reason AS "reviewReason",ended_at AS "endedAt",
        end_reason AS "endReason",terms_version AS "termsVersion",terms_text AS "termsText"
      FROM account_institution_links WHERE tenant_id=$1 ORDER BY requested_at DESC`, [tenantId])).rows;
    for(const link of links){
      const metadata=(await client.query(`SELECT d.id,d.created_at AS "createdAt",f.mime_type AS "mimeType",f.byte_size AS "byteSize" FROM account_enablement_documents d JOIN stored_files f ON f.tenant_id=d.tenant_id AND f.id=d.file_id WHERE d.tenant_id=$1 AND d.id=ANY($2::uuid[])`,[tenantId,(link.documents??[]).map((d:{id:string})=>d.id)])).rows;
      link.documents=(link.documents??[]).map((d:{id:string})=>({...d,...metadata.find(m=>m.id===d.id),registered:metadata.some(m=>m.id===d.id)}));
    }
    const events = (await client.query(`SELECT * FROM account_institution_link_events WHERE tenant_id=$1 ORDER BY 1 DESC LIMIT 100`,
      [tenantId])).rows;
    const operator = (await client.query(`SELECT version,source,legal_name AS "legalName",tax_id AS "taxId",institution_link_id AS "linkId",
        origin,created_at AS "createdAt" FROM tenant_operator_versions WHERE tenant_id=$1 ORDER BY version DESC LIMIT 1`, [tenantId])).rows[0] ?? null;
    return { tenantId, subscriber: company, financialOperator: operator, items: links, events, documentReviewAvailable,
      notice: 'Aprobar reconoce la representación de la operadora; no habilita Ahorro ni equivale a una licencia gubernamental.' };
  }, { readOnlySnapshot: true });
}

export async function linkDocument(_req: Request, _tenantIdRaw: string, _documentIdRaw: string) {
  throw new AdminError(503, 'INSTITUTION_DOCUMENT_REVIEW_UNAVAILABLE',
    'La consulta de documentos privados no está disponible en este despliegue. La aprobación permanece bloqueada.');
}

/** Conflicto de interés: la persona del panel no puede ser miembro (por correo) de la empresa revisada. */
async function assertNoTenantConflict(client:PoolClient,tenantId: string, email: string) {
  const conflict = await client.query(`SELECT 1 FROM users u JOIN memberships m ON m.user_id=u.id
    WHERE m.tenant_id=$1 AND lower(btrim(u.email))=lower(btrim($2)) LIMIT 1`, [tenantId, email]);
  if (conflict.rowCount) {
    throw new AdminError(409, 'ADMIN_TENANT_CONFLICT', 'Tu correo pertenece a un usuario de esta empresa: otra persona debe revisarla.');
  }
}

export async function decide(req: Request, tenantIdRaw: string, linkIdRaw: string, input: z.infer<typeof decisionSchema>) {
  const tenantId = uuid.parse(tenantIdRaw);
  const linkId = uuid.parse(linkIdRaw);
  const admin = principal(req);
  const context = ctx(req);
  try {
    await writeAudit(req,{action:'INSTITUTION_DECISION_REQUESTED',outcome:'SUCCESS',tenantId,targetType:'institution_link',targetId:linkId,metadata:{decision:input.decision,version:input.expectedVersion,reviewId:input.reviewId??null}});
    if (input.decision === 'APPROVE' && !await institutionEvidenceAvailability()) throw new AdminError(503,'INSTITUTION_APPROVAL_UNAVAILABLE','El custodio documental no está disponible. La aprobación permanece bloqueada.');
    const command=await prepareCommand(req,{key:`institution:${tenantId}:${linkId}:${input.expectedVersion}:${input.decision}:${admin.adminId}${input.decision==='APPROVE'?`:review:${input.reviewId??'missing'}`:''}`,operation:`INSTITUTION_${input.decision}`,fingerprint:canonicalFingerprint({tenantId,linkId,...input})});
    const version=await institutionEvidenceTx(req,tenantId,linkId,async local=>{
     const roles=await lockAdminAuthority(local,req);
     const result=await deliverCommand(req,command,roles,{tenantId},async client=>{
  await assertNoTenantConflict(client,tenantId, admin.email);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('account-institution:'||$1,176))",[tenantId]);
      const review=input.decision==='APPROVE'?await approvalEvidence(local,client,req,tenantId,linkId,input.expectedVersion,input.reviewId):null;
      const next = (await client.query('SELECT platform_admin_institution_decision_179($1,$2,$3,$4,$5,$6) AS version',
        [tenantId, linkId, input.decision, input.expectedVersion, admin.adminId, input.reason])).rows[0].version as number;
      await platform.recordInternalAudit({ tenantId, clientId: 'algocredito-admin', keyId: 'admin-session', actorId: admin.adminId,
        action: `PLATFORM_ACCOUNT_INSTITUTION_LINK_${input.decision === 'APPROVE' ? 'APPROVED' : input.decision === 'REJECT' ? 'REJECTED' : 'REVOKED'}`,
        outcome: 'SUCCESS', reason: input.reason, requestId: context.requestId, correlationId: context.requestId,
        ipAddress: context.ip, userAgent: context.userAgent, metadata: { linkId,review } }, client);

      return {version:next,review};
     });
     await writeAudit(req,{action:`INSTITUTION_LINK_${input.decision}`,outcome:'SUCCESS',targetType:'institution_link',targetId:linkId,tenantId,reason:input.reason,
       metadata:{version:result.version,expectedVersion:input.expectedVersion,review:result.review,commandId:command.id}},local);
     return result.version;
    });
    return { tenantId, linkId, version };
  } catch (error) {
    const message = (error as { message?: string }).message ?? '';
    await writeAudit(req, { action: `INSTITUTION_LINK_${input.decision}`, outcome: 'FAILURE', targetType: 'institution_link',
      targetId: linkId, tenantId, reason: message.slice(0, 80) }).catch(() => undefined);
    if (message === 'ACCOUNT_INSTITUTION_LINK_NOT_FOUND') throw new AdminError(404, message, 'Vinculación no encontrada.');
    if (message === 'ACCOUNT_INSTITUTION_LINK_STALE') throw new AdminError(409, message, 'La vinculación cambió. Vuelve a consultarla.');
    if (message === 'ACCOUNT_INSTITUTION_SELF_REVIEW') throw new AdminError(409, message, 'Quien solicitó, o un miembro de la empresa, no puede revisarla.');
    if (message.startsWith('FINANCIAL_OPERATOR_')) {
      throw new AdminError(409, message, 'La institución no puede sustituir a la operadora fijada o su representación no está vigente.');
    }
    if (message.startsWith('ACCOUNT_INSTITUTION_') || message.startsWith('PLATFORM_ADMIN_')) {
      throw new AdminError(422, message, 'La vinculación no admite esta decisión.');
    }
    throw error;
  }
}

import { programAccess } from './program.service.js';
import type { Request, RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { readStoredFile, removeStoredFile, storeSecureFile } from '../../shared/secure-file-storage.js';
import { assertClientInScope } from '../customers/client-scope.js';
import { validateBankDocument } from '../accounts/bank-document.service.js';
import { fail, recordComplianceEvent, withCompliance } from './compliance-context.js';
import { investigationAccess } from './investigations.service.js';
import { evidenceTargetSchema } from './compliance.schemas.js';

/**
 * Evidencias de cumplimiento: reutilizan el almacenamiento privado existente
 * (antivirus, huella SHA-256, sin contenido activo en PDF) y se conservan.
 * La descarga vuelve a comprobar la huella y queda en la bitácora de 10 años.
 */
const WRITE_PERMISSIONS: Record<string, string[]> = {
  PROFILE: ['compliance.profile.manage', 'compliance.profile.approve'],
  DESIGNATION: ['compliance.officer.manage', 'compliance.officer.confirm'],
  POLICY_VERSION: ['compliance.policies.manage', 'compliance.policies.approve']
};
const TARGET_TABLE: Record<string, string> = {
  PROFILE: 'compliance_regulatory_profiles',
  DESIGNATION: 'compliance_officer_designations',
  POLICY_VERSION: 'compliance_policy_versions'
};

function decode(value: string): string {
  try { return decodeURIComponent(value); } catch { return fail(400, 'COMPLIANCE_EVIDENCE_METADATA', 'Los datos del archivo no son válidos.'); }
}

async function target(db: PoolClient, req: Request, write: boolean) {
  const auth = authOf(req);
  const type = evidenceTargetSchema.parse(req.params.targetType);
  const id = z.string().uuid().safeParse(req.params.targetId);
  if (!id.success) fail(404, 'COMPLIANCE_EVIDENCE_TARGET_NOT_FOUND', 'No se encontró el registro.');
  if (type === 'PROGRAM_ITEM') {
    await programAccess(db,req,write?'compliance.program.manage':undefined);
    const row=(await db.query<{status:string}>(`SELECT status FROM compliance_program_events
      WHERE (tenant_id,item_id)=($1,$2) ORDER BY revision DESC LIMIT 1`,[auth.tenantId,id.data])).rows[0];
    if(!row) fail(404,'COMPLIANCE_EVIDENCE_TARGET_NOT_FOUND','No se encontró el registro.');
    const canUpload=hasPermission(auth,'compliance.program.manage')&&['DRAFT','ACTIVE'].includes(row.status);
    if(write&&!canUpload)fail(409,'C7_TRANSITION','Este registro no admite nuevas evidencias en su estado actual.');
    return {auth,type,id:id.data,canUpload};
  }
  if (type === 'INVESTIGATION') {
    await investigationAccess(db, req, write ? 'compliance.investigations.manage' : undefined);
    const row = (await db.query<{ status: string }>(`SELECT coalesce((SELECT e.status FROM compliance_investigation_events e
      WHERE (e.tenant_id,e.investigation_id)=(i.tenant_id,i.id) ORDER BY revision DESC LIMIT 1),'INVESTIGATING') AS status
      FROM compliance_investigations i WHERE (i.tenant_id,i.id)=($1,$2)`,[auth.tenantId,id.data])).rows[0];
    if (!row) fail(404, 'COMPLIANCE_EVIDENCE_TARGET_NOT_FOUND', 'No se encontró el registro.');
    const canUpload = auth.permissions.includes('compliance.investigations.manage') && ['INVESTIGATING','ESCALATED'].includes(row.status);
    if (write && !canUpload) fail(409,'C5_TRANSITION','El expediente no admite nuevas evidencias en su estado actual.');
    return { auth,type,id:id.data,canUpload };
  }
  const isKyc = type.startsWith('KYC_');
  const canUpload = isKyc ? hasPermission(auth, 'clients.compliance.edit')
    : WRITE_PERMISSIONS[type]!.some((permission) => hasPermission(auth, permission));
  const canRead = isKyc ? hasPermission(auth, 'clients.compliance.view') && hasPermission(auth, 'clients.documents.view')
    : hasPermission(auth, 'compliance.view');
  if (!canRead || (write && !canUpload)) fail(403, 'PERMISSION_DENIED', 'No tienes acceso a esta evidencia.');
  if (isKyc) {
    const profile = (await db.query<{client_id:string}>(`SELECT p.client_id FROM client_compliance_profiles p JOIN clients c
      ON (c.tenant_id,c.id)=(p.tenant_id,p.client_id)
      WHERE (p.tenant_id,p.id)=($1,$2) AND NOT c.is_archived AND NOT c.is_anonymized`, [auth.tenantId,id.data])).rows[0];
    if (!profile) fail(404,'COMPLIANCE_EVIDENCE_TARGET_NOT_FOUND','No se encontró el registro.');
    await assertClientInScope(db, req, profile.client_id, {hideArchived:true});
    return { auth, type, id: id.data, canUpload };
  }
  const row = (await db.query(`SELECT id FROM ${TARGET_TABLE[type]} WHERE tenant_id = $1 AND id = $2`, [auth.tenantId, id.data])).rows[0];
  if (!row) fail(404, 'COMPLIANCE_EVIDENCE_TARGET_NOT_FOUND', 'No se encontró el registro.');
  return { auth, type, id: id.data, canUpload };
}

export async function listEvidence(req: Request) {
  return withCompliance(req, async (db) => {
    const t = await target(db, req, false);
    const items = (await db.query(
      `SELECT e.id, e.title, e.sha256, e.target_status_at_upload AS "targetStatusAtUpload", e.created_at AS "createdAt",
              u.name AS "uploadedByName", f.original_name AS "fileName", f.mime_type AS "mimeType", f.byte_size::text AS "byteSize"
         FROM compliance_evidence e JOIN stored_files f ON f.tenant_id = e.tenant_id AND f.id = e.file_id
         JOIN users u ON u.id = e.uploaded_by
        WHERE e.tenant_id = $1 AND e.target_type = $2 AND e.target_id = $3 ORDER BY e.created_at DESC, e.id`,
      [t.auth.tenantId, t.type, t.id])).rows;
    return { items, canUpload: t.canUpload };
  }, { readOnlySnapshot: true });
}

export async function uploadEvidence(req: Request) {
  const auth = authOf(req);
  const meta = z.object({ title: z.string().trim().min(3).max(180), key: z.string().uuid() }).strict()
    .parse({ title: decode(req.get('X-Document-Title') ?? ''), key: req.get('Idempotency-Key') });
  const file = validateBankDocument(req.body, decode(req.get('X-Original-File-Name') ?? ''), req.get('content-type') ?? '');
  // Autorizar antes de analizar y guardar los bytes; se revalida al insertar.
  const scope = await withCompliance(req, (db) => target(db, req, true));
  const stored = await storeSecureFile(auth.tenantId, file, scope.type === 'INVESTIGATION' ? scope.id : undefined);
  let retained = false;
  try {
    const result = await withCompliance(req, async (db) => {
      const t = await target(db, req, true);
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 197))', [`compliance-evidence:${auth.tenantId}:${meta.key}`]);
      const old = (await db.query(`SELECT id, target_type, target_id, sha256, title, uploaded_by FROM compliance_evidence
        WHERE tenant_id = $1 AND (idempotency_key = $2 OR (target_type = $3 AND target_id = $4 AND sha256 = $5))`,
      [auth.tenantId, meta.key, t.type, t.id, file.sha256])).rows[0];
      if (old) {
        if (old.target_type !== t.type || old.target_id !== t.id || old.sha256 !== file.sha256 || old.title !== meta.title || old.uploaded_by !== auth.userId) {
          fail(409, 'COMPLIANCE_EVIDENCE_DUPLICATE', 'Ese archivo ya está adjunto a este registro o la solicitud corresponde a otra evidencia.');
        }
        return { id: old.id as string, replayed: true };
      }
      const stored_file = (await db.query<{ id: string }>(
        `INSERT INTO stored_files (tenant_id, storage_key, original_name, mime_type, extension, byte_size, sha256, malware_scan_status, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [auth.tenantId, stored.storageKey, file.originalName, file.mimeType, file.extension, file.byteSize, file.sha256, stored.malwareScanStatus, auth.userId])).rows[0]!;
      const evidence = (await db.query<{ id: string }>(
        `INSERT INTO compliance_evidence (tenant_id, target_type, target_id, file_id, sha256, title, uploaded_by, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [auth.tenantId, t.type, t.id, stored_file.id, file.sha256, meta.title, auth.userId, meta.key])).rows[0]!;
      if (t.type !== 'INVESTIGATION') await recordComplianceEvent(db, auth.tenantId, auth.userId, {
        action: 'EVIDENCE_ATTACHED', entityType: 'compliance-evidence', entityId: evidence.id, recordClass: 'COMPLIANCE_EVIDENCE',
        detail: { targetType: t.type, targetId: t.id, sha256: file.sha256 }
      });
      return { id: evidence.id, replayed: false };
    });
    retained = !result.replayed;
    return result;
  } finally {
    if (!retained) await removeStoredFile(stored.storageKey);
  }
}

export const evidenceContent: RequestHandler = async (req, res, next) => {
  try {
    const result = await withCompliance(req, async (db) => {
      const t = await target(db, req, false);
      const evidenceId = z.string().uuid().safeParse(req.params.evidenceId);
      if (!evidenceId.success) fail(404, 'COMPLIANCE_EVIDENCE_NOT_FOUND', 'Evidencia no encontrada.');
      const row = (await db.query(`SELECT e.sha256, f.storage_key, f.original_name, f.mime_type
          FROM compliance_evidence e JOIN stored_files f ON f.tenant_id = e.tenant_id AND f.id = e.file_id
         WHERE e.tenant_id = $1 AND e.target_type = $2 AND e.target_id = $3 AND e.id = $4`,
        [t.auth.tenantId, t.type, t.id, evidenceId.data])).rows[0];
      if (!row) fail(404, 'COMPLIANCE_EVIDENCE_NOT_FOUND', 'Evidencia no encontrada.');
      const bytes = await readStoredFile(row.storage_key);
      if (createHash('sha256').update(bytes).digest('hex') !== row.sha256) {
        fail(409, 'COMPLIANCE_EVIDENCE_INTEGRITY', 'La evidencia no supera la comprobación de integridad.');
      }
      if (t.type === 'INVESTIGATION') {
        await db.query(`INSERT INTO compliance_investigation_events(tenant_id,id,investigation_id,revision,action,reason,payload,actor_id)
          VALUES($1,gen_random_uuid(),$2,0,'EVIDENCE_READ',$3,jsonb_build_object('evidenceId',$4::uuid),$5)`,
          [t.auth.tenantId,t.id,req.query.download === '1' ? 'Evidencia descargada' : 'Evidencia consultada',evidenceId.data,t.auth.userId]);
      } else await recordComplianceEvent(db, t.auth.tenantId, t.auth.userId, {
        action: req.query.download === '1' ? 'EVIDENCE_DOWNLOADED' : 'EVIDENCE_VIEWED', entityType: 'compliance-evidence',
        entityId: evidenceId.data, recordClass: 'COMPLIANCE_EVIDENCE'
      });
      return { ...row, bytes };
    });
    const extension = result.mime_type === 'application/pdf' ? 'pdf' : result.mime_type === 'image/png' ? 'png' : 'jpg';
    res.set({
      'Content-Type': result.mime_type,
      'Content-Disposition': `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="evidencia.${extension}"; filename*=UTF-8''${encodeURIComponent(result.original_name)}`,
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'"
    });
    res.send(result.bytes);
  } catch (error) { next(error); }
};

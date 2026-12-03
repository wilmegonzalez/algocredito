import { createHash } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { clientNameSql } from '../../shared/client-display-name.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { readStoredFile, removeStoredFile, storeSecureFile } from '../../shared/secure-file-storage.js';
import { audit } from '../../shared/utils.js';
import { validateBankDocument } from '../accounts/bank-document.service.js';
import { branchContextOf } from '../branches/branch-access.service.js';
import { canReadArchivedClients } from './client-lifecycle.rules.js';
import { fail, text } from './client-company.service.js';
import { customersRepository as repository } from './customers.repository.js';

const uuid = z.string().uuid().transform(value => value.toLowerCase());
const reason = text(10, 1000);
const proposal = z.object({
  groupId: uuid.optional(),
  expectedVersion: z.number().int().min(0).max(2147483646),
  name: text(3, 160),
  validFrom: z.iso.date(),
  validUntil: z.iso.date().nullable(),
  basis: reason,
  members: z.array(z.object({ clientId: uuid, sector: text(2, 100).nullable() }).strict()).min(2).max(100),
  relationships: z.array(z.object({
    fromId: uuid, toId: uuid, kind: z.enum(['OWNERSHIP', 'CONTROL', 'LINK', 'DEPENDENCY']),
    ownership: z.string().regex(/^\d{1,3}(?:\.\d{1,6})?$/).nullable(),
    evidenceId: uuid, evidenceSource: z.enum(['GROUP', 'KYB']), note: text(3, 500)
  }).strict()).min(1).max(300)
}).strict().refine(value => !value.validUntil || value.validUntil > value.validFrom, {
  path: ['validUntil'], message: 'El fin de vigencia debe ser posterior al inicio.'
});
const decision = z.object({ action: z.enum(['APPROVE', 'REJECT']), reason }).strict();
const groupQuery = z.object({
  groupId: uuid.optional(), clientId: uuid.optional(), search: z.string().trim().max(120).default(''),
  page: z.coerce.number().int().min(1).max(10000).default(1)
}).strict();

const guardErrors: Readonly<Record<string, [number, string]>> = {
  ECONOMIC_GROUP_FORBIDDEN: [403, 'Se necesita otra persona autorizada para revisar esta propuesta.'],
  ECONOMIC_GROUP_MEMBER_INVALID: [409, 'Hay integrantes repetidos, archivados, anonimizados o fuera de tu empresa.'],
  ECONOMIC_GROUP_RELATIONSHIP_INVALID: [409, 'Revisa los vínculos, los porcentajes de propiedad y sus evidencias.'],
  ECONOMIC_GROUP_CIRCULAR: [409, 'Las relaciones dirigidas forman un ciclo. Revisa el sentido de los vínculos.'],
  ECONOMIC_GROUP_DISCONNECTED: [409, 'Cada integrante debe estar conectado al grupo por al menos un vínculo.'],
  ECONOMIC_GROUP_OVERLAP: [409, 'Un integrante ya pertenece a otro grupo confirmado durante esa vigencia.'],
  ECONOMIC_GROUP_VERSION_CONFLICT: [409, 'El grupo cambió. Actualiza el historial antes de crear otra propuesta.'],
  ECONOMIC_GROUP_EFFECTIVE_DATE: [409, 'La vigencia debe empezar hoy o después y ser posterior a la última versión aprobada.'],
  ECONOMIC_GROUP_EVIDENCE_INVALID: [409, 'La evidencia no está disponible o no coincide con su registro.']
};

function handler(work: RequestHandler): RequestHandler {
  return async (req, res, next) => {
    try {
      const auth = authOf(req);
      const branch = branchContextOf(req);
      if (!branch.canViewAll || branch.mode !== 'ALL' || assignedPortfolioOnly(req)
        || !hasPermission(auth, 'clients.view') || !hasPermission(auth, 'clients.compliance.view')) {
        fail(403, 'ECONOMIC_GROUP_SCOPE', 'Selecciona Todas las sucursales. Necesitas acceso institucional a Clientes y Cumplimiento.');
      }
      await work(req, res, next);
    } catch (error) {
      const message = (error as { message?: string }).message ?? '';
      const guard = guardErrors[message];
      next(guard ? { status: guard[0], code: message, message: guard[1] } : error);
    }
  };
}

function actor(db: PoolClient, req: Request) {
  return db.query("SELECT set_config('app.economic_group_actor',$1,true)", [authOf(req).userId]);
}

function lockGroups(db: PoolClient, tenantId: string) {
  return db.query("SELECT pg_advisory_xact_lock(hashtextextended('economic-group:'||$1,0))", [tenantId]);
}

export const getEconomicGroups = handler(async (req, res) => {
  const auth = authOf(req);
  const { groupId, clientId, page, search } = groupQuery.parse(req.query);
  const data = await repository.withTenant(auth.tenantId, async db => {
    const result = await db.query(
      `WITH versions AS (
         SELECT v.*, (statement_timestamp() AT TIME ZONE o.timezone)::date AS today,
           lead(v.valid_from) OVER (PARTITION BY v.group_id,v.status ORDER BY v.valid_from) AS next_start
         FROM economic_group_versions v JOIN organizations o ON o.id=v.tenant_id
         WHERE v.tenant_id=$1 AND ($2::uuid IS NULL OR v.group_id=$2)
       ), selected AS (
         SELECT * FROM versions v
         WHERE ($3::uuid IS NULL OR v.members @> jsonb_build_array(jsonb_build_object('clientId',$3::uuid)))
           AND ($7='' OR strpos(lower(v.name),lower($7))>0)
           AND ($2::uuid IS NOT NULL OR $3::uuid IS NOT NULL OR v.version=(
             SELECT max(n.version) FROM versions n WHERE n.group_id=v.group_id))
         ORDER BY v.prepared_at DESC,v.id LIMIT 26 OFFSET $4
       )
       SELECT v.id,v.group_id AS "groupId",v.version,v.name,v.status,v.basis,v.relationships,
              v.valid_from::text AS "validFrom",v.valid_until::text AS "validUntil",v.prepared_at AS "preparedAt",
              v.decided_at AS "decidedAt",v.decision_reason AS "decisionReason",
              v.status='APPROVED' AND v.valid_from<=v.today
                AND (least(v.valid_until,v.next_start) IS NULL OR v.today<least(v.valid_until,v.next_start)) AS "isEffective",
              v.status='PROPOSED' AND v.prepared_by<>$5 AS "independentReviewer",
              p.name AS "preparedBy", d.name AS "decidedBy",
              (SELECT jsonb_agg(jsonb_build_object('clientId',m."clientId",'sector',m.sector,
                 'name',coalesce(${clientNameSql('c')},'Cliente no disponible'),'partyType',c.party_type) ORDER BY m.position)
               FROM ROWS FROM (jsonb_to_recordset(v.members) AS ("clientId" uuid,sector text)) WITH ORDINALITY m("clientId",sector,position)
               LEFT JOIN clients c ON (c.tenant_id,c.id)=(v.tenant_id,m."clientId")
                 AND c.anonymized_at IS NULL AND (NOT c.is_archived OR $6)) AS members
         FROM selected v JOIN users p ON p.id=v.prepared_by LEFT JOIN users d ON d.id=v.decided_by
         ORDER BY v.prepared_at DESC,v.id`,
      [auth.tenantId, groupId ?? null, clientId ?? null, (page - 1) * 25, auth.userId,
        canReadArchivedClients(auth.permissions), search]);
    return { items: result.rows.slice(0, 25), hasMore: result.rows.length > 25 };
  }, { readOnlySnapshot: true });
  res.json({ ...data, canPropose: hasPermission(auth, 'clients.company.manage'), canReview: hasPermission(auth, 'clients.company.review') });
});

async function assertOwnershipTargets(
  db: PoolClient, tenantId: string, links: z.infer<typeof proposal>['relationships']
) {
  const targets = [...new Set(links.filter(link => link.kind === 'OWNERSHIP').map(link => link.toId))];
  if (!targets.length) return;
  const result = await db.query(
    `SELECT id FROM clients WHERE tenant_id=$1 AND id=ANY($2::uuid[]) AND party_type='COMPANY'`, [tenantId, targets]);
  if (result.rowCount !== targets.length) {
    fail(409, 'ECONOMIC_GROUP_OWNERSHIP_TARGET', 'El vínculo de propiedad debe apuntar a una empresa registrada.');
  }
}

export const proposeEconomicGroup = handler(async (req, res) => {
  const auth = authOf(req);
  const { groupId, expectedVersion, name, validFrom, validUntil, basis, members, relationships } = proposal.parse(req.body);
  const normalized = relationships.map(link => link.kind === 'LINK' && link.fromId > link.toId
    ? { ...link, fromId: link.toId, toId: link.fromId } : link);
  const result = await repository.withTenant(auth.tenantId, async db => {
    await lockGroups(db, auth.tenantId);
    await actor(db, req);
    if (groupId) {
      const { rows: [state] } = await db.query<{ version: number; pending: boolean }>(
        `SELECT max(version) AS version, bool_or(status='PROPOSED') AS pending FROM economic_group_versions
          WHERE tenant_id=$1 AND group_id=$2`, [auth.tenantId, groupId]);
      if (!state?.version) return fail(404, 'ECONOMIC_GROUP_NOT_FOUND', 'Grupo económico no encontrado.');
      if (state.version !== expectedVersion || state.pending) {
        fail(409, 'ECONOMIC_GROUP_VERSION_CONFLICT', 'Actualiza el grupo y resuelve la propuesta pendiente antes de crear otra.');
      }
    } else if (expectedVersion !== 0) {
      fail(409, 'ECONOMIC_GROUP_VERSION_CONFLICT', 'Un grupo nuevo comienza en la versión 1.');
    }
    await assertOwnershipTargets(db, auth.tenantId, normalized);
    const { rows: [row] } = await db.query(
      `INSERT INTO economic_group_versions (tenant_id,group_id,version,name,valid_from,valid_until,members,relationships,basis,prepared_by)
       VALUES ($1,coalesce($2::uuid,gen_random_uuid()),$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING id,group_id AS "groupId",version,status`,
      [auth.tenantId, groupId ?? null, expectedVersion + 1, name, validFrom, validUntil,
        JSON.stringify(members), JSON.stringify(normalized), basis, auth.userId]);
    await audit(db, auth.tenantId, auth.userId, 'ECONOMIC_GROUP_PROPOSED', 'economic_group', row.groupId, { version: row.version });
    return row;
  });
  res.status(201).json(result);
});

async function evidenceFile(db: PoolClient, tenantId: string, source: 'KYB' | 'GROUP', id: string) {
  const table = source === 'KYB' ? 'client_company_documents' : 'economic_group_evidence';
  const { rows: [row] } = await db.query<{ storage_key: string; sha256: string; mime_type: string }>(
    `SELECT f.storage_key, f.mime_type, e.sha256 FROM ${table} e JOIN stored_files f
       ON (f.tenant_id,f.id,f.sha256)=(e.tenant_id,e.file_id,e.sha256)
       WHERE e.tenant_id=$1 AND e.id=$2 AND f.malware_scan_status IN ('CLEAN','SKIPPED_DEVELOPMENT')`,
    [tenantId, id]);
  return row;
}

async function verifiedEvidence(file: Awaited<ReturnType<typeof evidenceFile>>) {
  if (!file) return fail(409, 'ECONOMIC_GROUP_EVIDENCE_INVALID', 'La evidencia no está disponible.');
  const bytes = await readStoredFile(file.storage_key).catch(() =>
    fail(409, 'ECONOMIC_GROUP_EVIDENCE_INVALID', 'No se encuentra el archivo de evidencia.'));
  if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
    fail(409, 'ECONOMIC_GROUP_EVIDENCE_INVALID', 'La evidencia cambió después de registrarse.');
  }
  return bytes;
}

export const reviewEconomicGroup = handler(async (req, res) => {
  const auth = authOf(req);
  const versionId = uuid.parse(req.params.versionId);
  const input = decision.parse(req.body);
  const status = input.action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
  const result = await repository.withTenant(auth.tenantId, async db => {
    await lockGroups(db, auth.tenantId);
    await actor(db, req);
    const { rows: [pending] } = await db.query(
      `SELECT group_id,version,prepared_by,status,relationships FROM economic_group_versions
         WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [auth.tenantId, versionId]);
    if (!pending) fail(404, 'ECONOMIC_GROUP_NOT_FOUND', 'Versión de grupo no encontrada.');
    if (pending.prepared_by === auth.userId) {
      fail(403, 'ECONOMIC_GROUP_FORBIDDEN', 'Otra persona autorizada debe revisar esta propuesta.');
    }
    if (pending.status !== 'PROPOSED') fail(409, 'ECONOMIC_GROUP_VERSION_CONFLICT', 'La propuesta ya fue decidida.');
    if (status === 'APPROVED') {
      const links = pending.relationships as z.infer<typeof proposal>['relationships'];
      await assertOwnershipTargets(db, auth.tenantId, links);
      const checked = new Set<string>();
      for (const link of links) {
        const key = `${link.evidenceSource}:${link.evidenceId}`;
        if (checked.has(key)) continue;
        await verifiedEvidence(await evidenceFile(db, auth.tenantId, link.evidenceSource, link.evidenceId));
        checked.add(key);
      }
    }
    await db.query(
      `UPDATE economic_group_versions SET status=$3,decided_by=$4,decision_reason=$5
        WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, versionId, status, auth.userId, input.reason]);
    await audit(db, auth.tenantId, auth.userId, `ECONOMIC_GROUP_${status}`, 'economic_group', pending.group_id,
      { version: pending.version, versionId });
    return { id: versionId, status };
  });
  res.json(result);
});

export const getEconomicGroupEvidence = handler(async (req, res) => {
  const auth = authOf(req);
  const items = await repository.withTenant(auth.tenantId, async db => (await db.query(
    `SELECT id,title,sha256,uploaded_at AS "uploadedAt" FROM economic_group_evidence
       WHERE tenant_id=$1 ORDER BY uploaded_at DESC,id LIMIT 100`, [auth.tenantId])).rows, { readOnlySnapshot: true });
  res.json({ items });
});

export const uploadEconomicGroupEvidence = handler(async (req, res) => {
  const auth = authOf(req);
  const metadata = (name: string) => {
    try { return decodeURIComponent(req.get(name) ?? ''); }
    catch { return fail(400, 'ECONOMIC_GROUP_EVIDENCE_INVALID', 'Los datos del archivo no son válidos.'); }
  };
  const title = text(3, 180).parse(metadata('X-Document-Title'));
  const file = validateBankDocument(req.body, metadata('X-Original-File-Name'), req.get('content-type') ?? '');
  const stored = await storeSecureFile(auth.tenantId, file);
  let retained = false;
  try {
    const result = await repository.withTenant(auth.tenantId, async db => {
      await lockGroups(db, auth.tenantId);
      await actor(db, req);
      const { rows: [old] } = await db.query(
        'SELECT id,title FROM economic_group_evidence WHERE tenant_id=$1 AND sha256=$2', [auth.tenantId, file.sha256]);
      if (old) return { ...old, replayed: true };
      const { rows: [storedFile] } = await db.query(
        `INSERT INTO stored_files (tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,malware_scan_status,created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [auth.tenantId, stored.storageKey, file.originalName, file.mimeType, file.extension, file.byteSize,
          file.sha256, stored.malwareScanStatus, auth.userId]);
      const { rows: [evidence] } = await db.query(
        `INSERT INTO economic_group_evidence (tenant_id,file_id,title,sha256,uploaded_by)
         VALUES ($1,$2,$3,$4,$5) RETURNING id,title`, [auth.tenantId, storedFile.id, title, file.sha256, auth.userId]);
      await audit(db, auth.tenantId, auth.userId, 'ECONOMIC_GROUP_EVIDENCE_ADDED', 'economic_group_evidence', evidence.id);
      return { ...evidence, replayed: false };
    });
    retained = !result.replayed;
    res.status(retained ? 201 : 200).json(result);
  } finally {
    if (!retained) await removeStoredFile(stored.storageKey);
  }
});

export const downloadEconomicGroupEvidence = handler(async (req, res) => {
  const auth = authOf(req);
  const evidenceId = uuid.parse(req.params.evidenceId);
  const { bytes, mime } = await repository.withTenant(auth.tenantId, async db => {
    const file = await evidenceFile(db, auth.tenantId, 'GROUP', evidenceId);
    if (!file) return fail(404, 'ECONOMIC_GROUP_EVIDENCE_INVALID', 'Evidencia no encontrada.');
    const bytes = await verifiedEvidence(file);
    await audit(db, auth.tenantId, auth.userId, 'ECONOMIC_GROUP_EVIDENCE_DOWNLOADED', 'economic_group_evidence', evidenceId);
    return { bytes, mime: file.mime_type };
  });
  const extension = mime === 'application/pdf' ? 'pdf' : mime === 'image/png' ? 'png' : 'jpg';
  res.set({
    'Content-Type': mime, 'Content-Disposition': `attachment; filename="evidencia.${extension}"`,
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'"
  }).send(bytes);
});

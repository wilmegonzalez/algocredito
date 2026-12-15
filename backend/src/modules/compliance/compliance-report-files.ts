import { createHash } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { authOf } from '../../shared/http/request-helpers.js';
import { branchContextFor, branchContextOf } from '../branches/branch-access.service.js';
import { DETAILED_REPORT_FORMATS } from '../reports/report-catalog.js';
import { renderDetailedReport } from '../reports/report-export.service.js';
import { fail, recordComplianceEvent, withCompliance } from './compliance-context.js';

export const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

export interface ReportSection {
  label: string;
  records: unknown[];
}

export interface ComplianceProjection {
  title: string;
  sections: ReportSection[];
  entityId?: string;
  revision?: number;
  snapshotRevision?: number;
  approvalRevision?: number;
  sourceSha256?: string;
}

const columns = [
  { key: 'section', label: 'Sección', type: 'text' },
  { key: 'field', label: 'Campo o registro', type: 'text' },
  { key: 'part', label: 'Parte', type: 'integer' },
  { key: 'value', label: 'Valor', type: 'text' }
] as const;

export function projectRows(sections: ReportSection[]) {
  const rows: { section: string; field: string; part: number; value: string }[] = [];
  let bytes = 0;
  for (const { label, records } of sections) {
    records.forEach((record, index) => {
      const fields = record && typeof record === 'object' && !Array.isArray(record) && !(record instanceof Date)
        ? Object.entries(record) : [['valor', record]];
      for (const [field, value] of fields) {
        const text = JSON.stringify(value ?? null).replace(/[^\x20-\x7e\xa0-\xff]/gu, char =>
          char.split('').map(unit => '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0')).join(''));
        bytes += Buffer.byteLength(text);
        if (bytes > 2_000_000) fail(422, 'COMPLIANCE_FILE_LIMIT', 'El contenido supera el límite seguro de exportación.');
        const chars = Array.from(text);
        for (let pos = 0; pos < chars.length; pos += 320) {
          if (rows.length >= 18_000) fail(422, 'COMPLIANCE_FILE_LIMIT', 'El contenido supera el límite seguro de exportación.');
          rows.push({ section: label, field: `${index + 1} · ${field}`, part: pos / 320 + 1,
            value: chars.slice(pos, pos + 320).join('') });
        }
      }
    });
  }
  return rows;
}

async function validateSession(db: PoolClient, req: Request) {
  const auth = authOf(req);
  const result = (await db.query<{ permissions: string[]; isTenantOwner: boolean; assignedPortfolioScope: boolean }>(
    `SELECT membership_effective_permissions_058(m.tenant_id,m.id) AS permissions,
      membership_is_owner_237(m.tenant_id,m.id) AS "isTenantOwner",
      m.assigned_portfolio_scope AS "assignedPortfolioScope"
       FROM memberships m JOIN users u ON u.id=m.user_id JOIN organizations o ON o.id=m.tenant_id
       JOIN auth_sessions s ON (s.tenant_id,s.membership_id,s.user_id)=(m.tenant_id,m.id,m.user_id)
      WHERE (m.tenant_id,m.id,m.user_id,s.id)=($1,$2,$3,$4)
        AND m.is_active AND u.is_active AND o.is_active
        AND s.auth_version=u.auth_version AND u.auth_version=$5 AND NOT u.must_change_password
        AND s.revoked_at IS NULL AND s.expires_at>statement_timestamp()
        AND (NOT (m.mfa_enabled OR o.require_mfa_for_all_users) OR s.mfa_verified_at IS NOT NULL)`,
    [auth.tenantId, auth.membershipId, auth.userId, auth.sessionId, auth.authVersion])).rows[0];
  if (!result || result.isTenantOwner !== (auth.isTenantOwner === true)
      || result.assignedPortfolioScope !== (auth.assignedPortfolioScope === true)
      || JSON.stringify([...new Set(result.permissions)].sort()) !==
      JSON.stringify([...new Set(auth.permissions)].sort())) {
    fail(403, 'COMPLIANCE_FILE_SCOPE', 'La autorización de la sesión cambió. Actualiza la vista.');
  }
}

async function validateBranch(req: Request) {
  const before = branchContextOf(req);
  const current = await branchContextFor(authOf(req), before.mode === 'ALL' ? 'ALL' : before.branchId ?? undefined);
  if (before.mode !== current.mode || before.branchId !== current.branchId || before.canViewAll !== current.canViewAll ||
      JSON.stringify([...before.allowedBranchIds].sort()) !== JSON.stringify([...current.allowedBranchIds].sort())) {
    fail(403, 'COMPLIANCE_FILE_SCOPE', 'El alcance de sucursales cambió. Actualiza la vista.');
  }
}

export async function makeComplianceFile(
  req: Request,
  code: string,
  confidential: boolean,
  read: () => Promise<ComplianceProjection>,
  finalCheck?: (db: PoolClient) => Promise<void>
) {
  const { format } = z.object({ format: z.enum(DETAILED_REPORT_FORMATS) }).strict().parse(req.query);
  const auth = authOf(req);
  await validateBranch(req);
  const organization = await withCompliance(req, async db => {
    await validateSession(db, req);
    return (await db.query<{ name: string; timezone: string; currency: string; day: string }>(
      `SELECT name, timezone, currency, (statement_timestamp() AT TIME ZONE timezone)::date::text AS day
         FROM organizations WHERE id=$1`, [auth.tenantId])).rows[0]!;
  }, { readOnlySnapshot: true });
  const projection = await read();
  const digest = sha256(JSON.stringify(projection));
  const sourceSha256 = projection.sourceSha256 ?? digest;
  const rows = projectRows([
    { label: 'Control', records: [{ documento: projection.title, uso: 'Interno y confidencial. Sin formato de presentación oficial.',
      fecha: organization.day, referencia: projection.entityId, revision: projection.revision,
      revisionSellada: projection.snapshotRevision, revisionAprobacion: projection.approvalRevision, sha256Fuente: sourceSha256,
      versionFormato: 1 }] },
    ...projection.sections
  ]);
  const file = await renderDetailedReport({
    definition: { title: projection.title, description: 'Uso interno confidencial.', columns: [...columns], supportsDateRange: false },
    organization, period: { from: organization.day, to: organization.day, operationalDate: organization.day },
    filters: {}, summary: [], rows
  }, format);

  const detail = {
    code, format, sourceSha256, fileSha256: sha256(file.buffer), projectionVersion: 1, ...(confidential ? { rowCount: rows.length } : {}),
    revision: projection.revision, snapshotRevision: projection.snapshotRevision, approvalRevision: projection.approvalRevision
  };
  await validateBranch(req);
  if (sha256(JSON.stringify(await read())) !== digest) {
    fail(409, 'COMPLIANCE_FILE_CHANGED', 'El contenido cambió durante la preparación. Actualiza la vista.');
  }
  await withCompliance(req, async db => {
    await validateSession(db, req);
    await finalCheck?.(db);
    for (const action of ['COMPLIANCE_FILE_GENERATED', 'COMPLIANCE_FILE_DOWNLOADED']) {
      await recordComplianceEvent(db, auth.tenantId, auth.userId, {
        action, entityType: 'compliance-report-file', entityId: confidential ? projection.entityId ?? null : null,
        confidential, recordClass: 'COMPLIANCE_AUDIT', detail
      });
    }
  });
  return { ...file, fileName: `cumplimiento-interno.${format}` };
}

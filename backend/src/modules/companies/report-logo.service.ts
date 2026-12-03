import path from 'node:path';
import { config } from '../../core/config/environment.js';
import { readConfinedReportLogo, REPORT_LOGO_MAX_BYTES } from '../../institution-evidence/confined-reader.js';
import type { RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { withTenant } from '../../core/database/database.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { removeStoredFile, storeSecureFile, validateSecureUpload, SecureFileError } from '../../shared/secure-file-storage.js';
import { audit } from '../../shared/utils.js';

export { REPORT_LOGO_MAX_BYTES };

export function inspectReportJpeg(bytes: Buffer) {
  if (bytes.length > REPORT_LOGO_MAX_BYTES || bytes[0] !== 255 || bytes[1] !== 216
    || bytes.at(-2) !== 255 || bytes.at(-1) !== 217) {
    throw new SecureFileError(415, 'REPORT_LOGO_FORMAT', 'Selecciona un logotipo JPEG de hasta 512 KB.');
  }
  let dimensions: { height: number; width: number } | undefined;
  for (let at = 2; at + 4 < bytes.length;) {
    if (bytes[at++] !== 255) break;
    while (bytes[at] === 255) at++;
    const marker = bytes[at++];
    if (marker === 217 || at + 2 > bytes.length) break;
    const size = bytes.readUInt16BE(at);
    if (size < 2 || at+size > bytes.length) break;
    if (marker === 218 && dimensions && size >= 8 && at + size < bytes.length - 2) return { bytes, ...dimensions };
    if (marker === 192 || marker === 194) {
      if (size !== 17 || bytes[at+2] !== 8 || bytes[at+7] !== 3) break;
      const height = bytes.readUInt16BE(at+3), width = bytes.readUInt16BE(at+5);
      if (dimensions || width < 1 || height < 1 || width > 1024 || height > 1024) break;
      dimensions = { height, width };
    }
    at += size;
  }
  throw new SecureFileError(415, 'REPORT_LOGO_FORMAT', 'El logotipo debe ser JPEG RGB de hasta 1024 × 1024 px.');
}

export async function loadCustodiedReportLogo(client: PoolClient, tenantId: string) {
  const result = await client.query<{ storageKey: string; sha256: string; byteSize: string; mimeType: string }>(
    `SELECT storage_key AS "storageKey",sha256,byte_size AS "byteSize",mime_type AS "mimeType" FROM stored_files
      WHERE tenant_id=$1 AND storage_key LIKE $2 AND mime_type='image/jpeg' AND byte_size<=$3
      ORDER BY created_at DESC,id DESC LIMIT 1`, [tenantId, tenantId + '/institution-logos/%', REPORT_LOGO_MAX_BYTES]);
  const selected = result.rows[0];
  if (!selected) return undefined;
  const bytes = await readConfinedReportLogo(path.resolve(config.FILE_STORAGE_ROOT),
    { ...selected, tenantId, byteSize: Number(selected.byteSize) }).catch(() => {
    throw new SecureFileError(500, 'REPORT_LOGO_INTEGRITY', 'No se pudo verificar la integridad del logotipo.');
  });
  return inspectReportJpeg(bytes);
}

export const uploadReportLogo: RequestHandler = async (req, res, next) => {
  let staged: string | undefined;
  try {
    const auth = authOf(req);
    const file = validateSecureUpload(req.body, 'logotipo-institucional.jpg', req.get('content-type') ?? '');
    inspectReportJpeg(file.buffer);
    const stored = await storeSecureFile(auth.tenantId, file, undefined, 'institution-logos');
    staged = stored.storageKey;
    const id = await withTenant(auth.tenantId, async client => {
      // A new upload is selected by its insertion order within this tenant.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('report-logo:' || $1,0))", [auth.tenantId]);
      const row = await client.query<{ id: string }>(
        `INSERT INTO stored_files (tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,malware_scan_status,created_by,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,clock_timestamp()) RETURNING id`,
        [auth.tenantId, stored.storageKey, file.originalName, file.mimeType, file.extension, file.byteSize,
          file.sha256, stored.malwareScanStatus, auth.userId]);
      const id = row.rows[0]!.id;
      await audit(client, auth.tenantId, auth.userId, 'REPORT_LOGO_UPDATED', 'stored-file', id);
      return id;
    });
    staged = undefined;
    res.status(201).json({ id });
  } catch (error) {
    if (staged) await removeStoredFile(staged).catch(() => undefined);
    next(error);
  }
};

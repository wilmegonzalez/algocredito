import { createHash, randomUUID } from 'node:crypto';
import {
  mkdir,
  readFile,
  rename,
  rm,
  writeFile
} from 'node:fs/promises';
import path from 'node:path';
import { config } from '../core/config/environment.js';
import { scanFileWithClamAv } from './malware-scanner.js';

export type SupportedFile = {
  buffer: Buffer;
  originalName: string;
  mimeType: 'application/pdf' | 'image/jpeg' | 'image/png';
  extension: 'pdf' | 'jpg' | 'png';
  byteSize: number;
  sha256: string;
};

export class SecureFileError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

const storageRoot = path.resolve(config.FILE_STORAGE_ROOT);
const storageKeyPattern =
  /^[0-9a-f-]{36}\/(?:(?:compliance-cases\/[0-9a-f-]{36}|institution-logos|report-risk-evidence)\/)?[0-9a-f]{2}\/[0-9a-f-]{36}\.(?:pdf|jpg|png)$/;

function safeOriginalName(value: string): string {
  const trimmed = value.trim();
  if (
    !trimmed
    || trimmed.length > 255
    || /[\u0000-\u001f\u007f]/.test(trimmed)
    || path.basename(trimmed) !== trimmed
  ) {
    throw new SecureFileError(400, 'INVALID_FILE_NAME', 'El nombre del archivo no es válido.');
  }
  return trimmed;
}

function detectedType(buffer: Buffer): Pick<SupportedFile, 'mimeType' | 'extension'> {
  if (
    buffer.length >= 5
    && buffer.subarray(0, 5).toString('ascii') === '%PDF-'
  ) {
    return { mimeType: 'application/pdf', extension: 'pdf' };
  }
  if (
    buffer.length >= 8
    && buffer.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    )
  ) {
    return { mimeType: 'image/png', extension: 'png' };
  }
  if (
    buffer.length >= 4
    && buffer[0] === 0xff
    && buffer[1] === 0xd8
    && buffer[2] === 0xff
    && buffer[buffer.length - 2] === 0xff
    && buffer[buffer.length - 1] === 0xd9
  ) {
    return { mimeType: 'image/jpeg', extension: 'jpg' };
  }
  throw new SecureFileError(
    415,
    'UNSUPPORTED_FILE_CONTENT',
    'El contenido real no corresponde a PDF, JPEG o PNG.'
  );
}

export function validateSecureUpload(
  body: unknown,
  originalNameValue: string,
  declaredMimeValue: string
): SupportedFile {
  if (!Buffer.isBuffer(body) || body.length === 0) {
    throw new SecureFileError(400, 'EMPTY_FILE', 'Selecciona un archivo con contenido.');
  }
  if (body.length > config.MAX_UPLOAD_BYTES) {
    throw new SecureFileError(
      413,
      'FILE_TOO_LARGE',
      `El archivo supera el límite de ${config.MAX_UPLOAD_BYTES} bytes.`
    );
  }
  const originalName = safeOriginalName(originalNameValue);
  const detected = detectedType(body);
  const declaredMime = declaredMimeValue.split(';')[0]?.trim().toLowerCase();
  if (declaredMime !== detected.mimeType) {
    throw new SecureFileError(
      415,
      'MIME_TYPE_MISMATCH',
      'El tipo MIME declarado no coincide con el contenido real.'
    );
  }
  const declaredExtension = originalName.split('.').pop()?.toLowerCase();
  const acceptedExtensions = detected.extension === 'jpg'
    ? ['jpg', 'jpeg']
    : [detected.extension];
  if (!declaredExtension || !acceptedExtensions.includes(declaredExtension)) {
    throw new SecureFileError(
      415,
      'FILE_EXTENSION_MISMATCH',
      'La extensión no coincide con el contenido real.'
    );
  }
  return {
    buffer: body,
    originalName,
    ...detected,
    byteSize: body.length,
    sha256: createHash('sha256').update(body).digest('hex')
  };
}

export async function storeSecureFile(
  tenantId: string,
  file: SupportedFile,
  investigationId?: string,
  namespace?: 'institution-logos' | 'report-risk-evidence'
): Promise<{
  storageKey: string;
  malwareScanStatus: 'CLEAN' | 'SKIPPED_DEVELOPMENT';
}> {
  const fileId = randomUUID();
  const prefix = investigationId ? `${tenantId}/compliance-cases/${investigationId.toLowerCase()}`
    : namespace ? `${tenantId}/${namespace}` : tenantId;
  const storageKey = `${prefix}/${fileId.slice(0, 2)}/${fileId}.${file.extension}`;
  if (!storageKeyPattern.test(storageKey)) {
    throw new SecureFileError(500, 'STORAGE_KEY_INVALID', 'No se pudo crear la ruta interna.');
  }
  const destination = path.join(storageRoot, storageKey);
  const incomingDirectory = path.join(storageRoot, '.incoming');
  const temporaryPath = path.join(incomingDirectory, `${randomUUID()}.upload`);
  await mkdir(incomingDirectory, { recursive: true, mode: 0o700 });
  await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
  await writeFile(temporaryPath, file.buffer, { flag: 'wx', mode: 0o600 });
  try {
    const malwareScanStatus = config.MALWARE_SCANNER === 'clamdscan'
      ? (await scanFileWithClamAv(temporaryPath)).status
      : 'SKIPPED_DEVELOPMENT' as const;
    await rename(temporaryPath, destination);
    return { storageKey, malwareScanStatus };
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

export async function removeStoredFile(storageKey: string): Promise<void> {
  if (!storageKeyPattern.test(storageKey)) return;
  await rm(path.join(storageRoot, storageKey), { force: true });
}

export async function readStoredFile(storageKey: string): Promise<Buffer> {
  if (!storageKeyPattern.test(storageKey)) {
    throw new SecureFileError(404, 'FILE_NOT_FOUND', 'Archivo no encontrado.');
  }
  const filePath = path.join(storageRoot, storageKey);
  if (!filePath.startsWith(`${storageRoot}${path.sep}`)) {
    throw new SecureFileError(404, 'FILE_NOT_FOUND', 'Archivo no encontrado.');
  }
  try {
    return await readFile(filePath);
  } catch {
    throw new SecureFileError(404, 'FILE_NOT_FOUND', 'Archivo no encontrado.');
  }
}

import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { createHash } from 'node:crypto';

/** Public custodian only. Not a general download helper and never takes browser paths. */
export interface EvidenceFile {
  tenantId: string;
  storageKey: string;
  sha256: string;
  byteSize: number;
  mimeType: string;
}
export class EvidenceReadError extends Error {
  constructor() { super('INSTITUTION_EVIDENCE_UNAVAILABLE'); }
}
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const KEY = new RegExp(`^(${UUID})/[0-9a-f]{2}/${UUID}\\.(pdf|jpg|png)$`);
const REPORT_LOGO_KEY = new RegExp(`^(${UUID})/institution-logos/[0-9a-f]{2}/${UUID}\\.(jpg)$`);
export const REPORT_LOGO_MAX_BYTES = 512 * 1024;
const LIMIT = 10 * 1024 * 1024;

/**
 * Both adapters pin every directory: Linux via procfs, Darwin via openat.
 * lstat + readFile(path) is NOT equivalent (ancestor rename/symlink race).
 * Unsupported systems and unavailable adapters fail closed, without a path fallback.
 */
export function readConfinedEvidence(root: string, file: EvidenceFile): Promise<Buffer> {
  return readConfinedFile(root, file, KEY, LIMIT);
}

export function readConfinedReportLogo(root: string, file: EvidenceFile): Promise<Buffer> {
  return readConfinedFile(root, file, REPORT_LOGO_KEY, REPORT_LOGO_MAX_BYTES);
}

async function readConfinedFile(root: string, file: EvidenceFile, key: RegExp, maxBytes: number): Promise<Buffer> {
  const handles: FileHandle[] = [];
  try {
    const matched = key.exec(file.storageKey);
    if (!['linux','darwin'].includes(process.platform) || !root.startsWith('/') || root === '/'
      || root.split('/').some(part => part === '.' || part === '..')
      || !matched || matched[1] !== file.tenantId || !/^[a-f0-9]{64}$/.test(file.sha256)
      || !Number.isSafeInteger(file.byteSize) || file.byteSize < 1 || file.byteSize > maxBytes) throw new EvidenceReadError();
    const expectedMime = { pdf: 'application/pdf', jpg: 'image/jpeg', png: 'image/png' }[matched[2]!];
    if (file.mimeType !== expectedMime) throw new EvidenceReadError();
    let bytes:Buffer;
    if(process.platform==='darwin'){
      const {darwinDescriptorRead}=await import('./darwin-reader.js');
      bytes=await darwinDescriptorRead({root,storageKey:file.storageKey,byteSize:file.byteSize,sha256:file.sha256});
      if(bytes.length!==file.byteSize)throw new EvidenceReadError();
    }else{
    let directory = await open('/', constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    handles.push(directory);
    const rootParts = root.split('/').filter(Boolean);
    const keyParts = file.storageKey.split('/');
    for (const [index, component] of [...rootParts, ...keyParts.slice(0, -1)].entries()) {
      directory = await open(`/proc/self/fd/${directory.fd}/${component}`,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      handles.push(directory);
      const stat = await directory.stat();
      // The configured root and all its descendants must be private custodian directories.
      if (index >= rootParts.length - 1 && ((stat.mode & 0o077) !== 0 || stat.uid !== process.geteuid!())) throw new EvidenceReadError();
    }
    const handle = await open(`/proc/self/fd/${directory.fd}/${keyParts.at(-1)}`,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    handles.push(handle);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n || before.size !== BigInt(file.byteSize)
      || (before.mode & 0o077n) !== 0n || before.uid !== BigInt(process.geteuid!())) throw new EvidenceReadError();
    // Bounded allocation/read even if a writer grows the file concurrently.
    const buffer = Buffer.alloc(file.byteSize + 1);
    let length = 0;
    while (length < buffer.length) {
      const result = await handle.read(buffer, length, buffer.length - length, length);
      if (!result.bytesRead) break;
      length += result.bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (length !== file.byteSize || before.size !== after.size || before.mtimeNs !== after.mtimeNs
      || before.ctimeNs !== after.ctimeNs || after.nlink !== 1n) throw new EvidenceReadError();
    bytes = buffer.subarray(0, length);
    }
    if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw new EvidenceReadError();
    const pdf = bytes.subarray(0, 5).toString('ascii') === '%PDF-';
    const png = bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    const jpeg = bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      && bytes.at(-2) === 255 && bytes.at(-1) === 217;
    if (!(matched[2] === 'pdf' ? pdf : matched[2] === 'png' ? png : jpeg)) throw new EvidenceReadError();
    return bytes;
  } catch {
    // Do not propagate paths, OS diagnostics, or document content into HTTP/logs.
    throw new EvidenceReadError();
  } finally {
    for (const handle of handles.reverse()) await handle.close().catch(() => undefined);
  }
}

/** Capability must test the adapter, not infer availability from a hostname or UI. */
export async function assertConfinedReaderAvailable():Promise<void>{
  if(process.platform==='linux')return;
  if(process.platform==='darwin'){
    const {darwinDescriptorRead}=await import('./darwin-reader.js');
    if((await darwinDescriptorRead()).toString()==='openat\n')return;
  }
  throw new EvidenceReadError();
}

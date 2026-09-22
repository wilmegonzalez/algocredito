import { constants } from 'node:fs';
import { access, readFile, statfs } from 'node:fs/promises';
import { config } from '../../core/config/environment.js';
import { APPLICATION_VERSION } from '../../core/config/runtime-info.js';
import { pool } from '../../core/database/database.js';
import { checkClamAvHealth } from '../../shared/malware-scanner.js';
import { getJobWorkerHealth } from '../operations/job-worker.service.js';

export type OperationalStatus = 'UP' | 'DEGRADED' | 'DOWN' | 'UNKNOWN';

function worst(statuses: OperationalStatus[]): OperationalStatus {
  if (statuses.includes('DOWN')) return 'DOWN';
  if (statuses.includes('DEGRADED')) return 'DEGRADED';
  if (statuses.includes('UNKNOWN')) return 'UNKNOWN';
  return 'UP';
}

export function aggregateOperationalStatus(
  critical: OperationalStatus[],
  supporting: OperationalStatus[]
): OperationalStatus {
  if (critical.includes('DOWN')) return 'DOWN';
  if (critical.some((value) => value !== 'UP')) return 'DEGRADED';
  if (supporting.some((value) => value !== 'UP')) return 'DEGRADED';
  return 'UP';
}

export type OperationalComponent =
  | 'api' | 'database' | 'scanner' | 'storage'
  | 'internal-services' | 'jobs' | 'backup' | 'release';

async function databaseHealth() {
  const started = performance.now();
  try {
    const result = await pool.query<{
      version: number;
      missing: number;
      baseline_invalid: boolean;
    }>(
      `WITH state AS (
         SELECT coalesce(max(version),0)::int AS version,
                count(*) FILTER (
                  WHERE name ~ '^baseline_v[0-9]{3,}$'
                )::int AS baseline_count,
                max(version) FILTER (
                  WHERE name ~ '^baseline_v[0-9]{3,}$'
                )::int AS baseline_version,
                max(substring(name FROM 'baseline_v([0-9]+)')::int)
                  FILTER (WHERE name ~ '^baseline_v[0-9]{3,}$')::int
                  AS baseline_name_version,
                min(version)::int AS minimum_version
           FROM schema_migrations
       )
       SELECT state.version,
              (SELECT count(*)::int
                 FROM generate_series(
                   CASE WHEN state.baseline_count = 1
                     THEN state.baseline_version ELSE 1 END,
                   state.version
                 ) expected
                WHERE NOT EXISTS (
                  SELECT 1 FROM schema_migrations applied
                   WHERE applied.version = expected
                )) AS missing,
              (state.baseline_count > 1 OR (
                state.baseline_count = 1
                AND (
                  state.baseline_version <> state.baseline_name_version
                  OR state.minimum_version < state.baseline_version
                )
              )) AS baseline_invalid
         FROM state`
    );
    const current = result.rows[0]?.version ?? 0;
    const ledgerValid = (result.rows[0]?.missing ?? 1) === 0
      && !(result.rows[0]?.baseline_invalid ?? true);
    return {
      status: current === config.EXPECTED_SCHEMA_VERSION && ledgerValid ? 'UP' as const
        : current > config.EXPECTED_SCHEMA_VERSION ? 'DEGRADED' as const : 'DOWN' as const,
      latencyMs: Math.max(0, Math.round(performance.now() - started)),
      currentSchemaVersion: current,
      expectedSchemaVersion: config.EXPECTED_SCHEMA_VERSION
    };
  } catch {
    return {
      status: 'DOWN' as const,
      latencyMs: Math.max(0, Math.round(performance.now() - started)),
      currentSchemaVersion: null,
      expectedSchemaVersion: config.EXPECTED_SCHEMA_VERSION
    };
  }
}

async function scannerHealth() {
  if (config.MALWARE_SCANNER !== 'clamdscan') {
    return { status: 'DEGRADED' as const, enabled: false, detailCode: 'DISABLED' as const };
  }
  try {
    const result = await checkClamAvHealth();
    return {
      status: result.status === 'ok' ? 'UP' as const : 'DOWN' as const,
      enabled: true, detailCode: result.status === 'ok' ? 'OK' as const : 'UNAVAILABLE' as const
    };
  } catch {
    return { status: 'DOWN' as const, enabled: true, detailCode: 'CHECK_FAILED' as const };
  }
}

async function storageHealth() {
  try {
    await access(config.FILE_STORAGE_ROOT, constants.R_OK | constants.W_OK);
    const information = await statfs(config.FILE_STORAGE_ROOT, { bigint: true });
    const total = information.blocks * information.bsize;
    const available = information.bavail * information.bsize;
    const usedPercent = total > 0n
      ? Number(((total - available) * 10_000n) / total) / 100
      : null;
    return {
      status: usedPercent === null ? 'DEGRADED' as const
        : usedPercent >= 99 ? 'DOWN' as const
          : usedPercent >= 90 ? 'DEGRADED' as const : 'UP' as const,
      usedPercent,
      detailCode: usedPercent === null ? 'CAPACITY_UNKNOWN' as const : 'OK' as const,
      availableBytes: available > BigInt(Number.MAX_SAFE_INTEGER)
        ? null
        : Number(available)
    };
  } catch (error) {
    const code=(error as NodeJS.ErrnoException).code;
    return {
      status: 'DOWN' as const, usedPercent: null, availableBytes: null,
      detailCode: code==='ENOENT' ? 'NOT_FOUND' as const
        : code==='EACCES'||code==='EPERM' ? 'NOT_ACCESSIBLE' as const : 'CHECK_FAILED' as const
    };
  }
}

interface BackupFile {
  lastBackupAt?: unknown;
  lastBackupOk?: unknown;
  restoreTestedAt?: unknown;
}

async function backupHealth() {
  try {
    const parsed = JSON.parse(await readFile(config.BACKUP_STATUS_PATH, 'utf8')) as BackupFile;
    const lastBackupAt = typeof parsed.lastBackupAt === 'string' ? parsed.lastBackupAt : null;
    const restoreTestedAt = typeof parsed.restoreTestedAt === 'string' ? parsed.restoreTestedAt : null;
    const backupTime = lastBackupAt ? Date.parse(lastBackupAt) : Number.NaN;
    if (!Number.isFinite(backupTime) || typeof parsed.lastBackupOk !== 'boolean') {
      return { status: 'DOWN' as const, lastBackupAt: null, restoreTestedAt: null, detailCode: 'INVALID_REPORT' as const };
    }
    const stale = Date.now() - backupTime > config.BACKUP_MAX_AGE_HOURS * 3_600_000;
    return {
      status: !parsed.lastBackupOk ? 'DOWN' as const
        : stale || !restoreTestedAt ? 'DEGRADED' as const : 'UP' as const,
      lastBackupAt,
      restoreTestedAt,
      detailCode: !parsed.lastBackupOk ? 'LAST_BACKUP_FAILED' as const
        : stale ? 'STALE' as const : !restoreTestedAt ? 'RESTORE_NOT_REPORTED' as const : 'OK' as const
    };
  } catch (error) {
    return {
      status: (error as NodeJS.ErrnoException).code==='ENOENT' ? 'DEGRADED' as const : 'DOWN' as const,
      lastBackupAt: null, restoreTestedAt: null,
      detailCode: (error as NodeJS.ErrnoException).code==='ENOENT' ? 'NOT_REPORTED' as const : 'CHECK_FAILED' as const
    };
  }
}

export async function operationalHealth() {
  const [database, scanner, storage, backup] = await Promise.all([
    databaseHealth(), scannerHealth(), storageHealth(), backupHealth()
  ]);
  const jobs = getJobWorkerHealth();
  const internalServices = {
    status: worst(['UP', jobs.status]),
    m2mGateway: 'UP' as const,
    backgroundJobWorker: jobs.status
  };
  const status = aggregateOperationalStatus(
    ['UP', database.status],
    [scanner.status, storage.status, backup.status, internalServices.status]
  );
  return {
    status,
    checkedAt: new Date().toISOString(),
    activeRelease: APPLICATION_VERSION,
    api: { status: 'UP' as const },
    database,
    scanner,
    storage,
    internalServices,
    jobs,
    backup
  };
}

export async function operationalComponentHealth(component: OperationalComponent) {
  const jobs = getJobWorkerHealth();
  const value = await (async () => {
    switch (component) {
      case 'api': return { status: 'UP' as const };
      case 'database': return databaseHealth();
      case 'scanner': return scannerHealth();
      case 'storage': return storageHealth();
      case 'jobs': return jobs;
      case 'backup': return backupHealth();
      case 'release': return { status: 'UP' as const, activeRelease: APPLICATION_VERSION };
      case 'internal-services': return {
        status: worst(['UP', jobs.status]),
        m2mGateway: 'UP' as const,
        backgroundJobWorker: jobs.status
      };
    }
  })();
  return { component, checkedAt: new Date().toISOString(), value };
}

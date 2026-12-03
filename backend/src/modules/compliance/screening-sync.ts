import { createHash } from 'node:crypto';
import { pool } from '../../core/database/database.js';
import { startWorkerLoop, workersAreStopping } from '../../shared/worker-lifecycle.js';
import { fetchScreeningList, parseScreeningList, screeningSources, type SourceCode } from './screening-sources.js';

export const sourceCodes = Object.keys(screeningSources) as SourceCode[];
export function sourceUrl(code: SourceCode): URL | undefined {
  // Las fuentes ambiguas requieren constancia externa de derechos de reutilización.
  if (code === 'UN' && process.env.COMPLIANCE_SCREENING_UN_REUSE_CONFIRMED !== '1') return;
  if (code === 'EU' && (!process.env.COMPLIANCE_SCREENING_EU_TOKEN || process.env.COMPLIANCE_SCREENING_EU_REUSE_CONFIRMED !== '1')) return;
  if (process.env.COMPLIANCE_SCREENING_SYNC !== '1') return;
  const url = new URL(screeningSources[code]);
  if (code === 'EU') url.searchParams.set('token', process.env.COMPLIANCE_SCREENING_EU_TOKEN!);
  return url;
}

async function synchronize(code: SourceCode, url: URL): Promise<void> {
  // Session lock can cover the download without holding a transaction open.
  const db = await pool.connect();
  let locked = false;
  try {
    locked = (await db.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtextextended('compliance-screening-source:' || $1,199)) AS locked", [code])).rows[0]!.locked;
    if (!locked) return;
    const due = await db.query('SELECT 1 FROM compliance_screening_sources WHERE source=$1 AND next_attempt_at>statement_timestamp()', [code]);
    if (due.rowCount) return;
    try {
      const bytes = await fetchScreeningList(code, url, AbortSignal.timeout(20_000));
      const hash = createHash('sha256').update(bytes).digest('hex');
      const seen = (await db.query<{id:string}>(
        'SELECT id FROM compliance_screening_versions WHERE source=$1 AND sha256=$2',[code,hash])).rows[0];
      if(seen) {
        await db.query(`INSERT INTO compliance_screening_sources(source,version_id,next_attempt_at)
          VALUES ($1,$2,statement_timestamp()+interval '6 hours')
          ON CONFLICT(source) DO UPDATE SET version_id=excluded.version_id, checked_at=statement_timestamp(),
            error=NULL,failures=0,next_attempt_at=excluded.next_attempt_at`,[code,seen.id]);
        return;
      }
      const entries = parseScreeningList(code, bytes);
      await db.query(`WITH written AS (
        INSERT INTO compliance_screening_versions(source,sha256,entries) VALUES ($1,$2,$3)
        ON CONFLICT(source,sha256) DO NOTHING RETURNING id
      ), version AS (
        SELECT id FROM written UNION ALL SELECT id FROM compliance_screening_versions WHERE source=$1 AND sha256=$2
      ) INSERT INTO compliance_screening_sources(source,version_id,next_attempt_at)
        SELECT $1,id,statement_timestamp()+interval '6 hours' FROM version
        ON CONFLICT(source) DO UPDATE SET version_id=excluded.version_id,checked_at=statement_timestamp(),
          next_attempt_at=excluded.next_attempt_at,error=NULL,failures=0`, [code, hash, JSON.stringify(entries)]);
    } catch {
      await db.query(`INSERT INTO compliance_screening_sources(source,error,next_attempt_at,failures)
        VALUES ($1,'SOURCE_UNAVAILABLE',statement_timestamp()+interval '5 minutes',1)
        ON CONFLICT(source) DO UPDATE SET error=excluded.error,
          failures=least(compliance_screening_sources.failures+1,8),
          next_attempt_at=statement_timestamp()+least(120,5 * power(2,compliance_screening_sources.failures))*interval '1 minute'`, [code]);
    }
  } finally {
    let releaseError: Error | undefined;
    try {
      if (locked) await db.query("SELECT pg_advisory_unlock(hashtextextended('compliance-screening-source:' || $1,199))", [code]);
    } catch {
      releaseError = new Error('SCREENING_LOCK_RELEASE_FAILED');
    }
    db.release(releaseError);
  }
}

export function startScreeningSync() {
  return startWorkerLoop({ name: 'screening-sources', intervalMs: 60_000, run: async () => {
    for (const code of sourceCodes) {
      if (workersAreStopping()) break;
      const url = sourceUrl(code);
      if (url) await synchronize(code, url);
    }
  } });
}

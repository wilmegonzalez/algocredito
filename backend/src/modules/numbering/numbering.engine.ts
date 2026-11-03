import type { PoolClient } from 'pg';
import { companyWideRead } from '../../core/database/company-wide-read.js';
import { invalid, modules, period, render, sequencePattern, validateFormat, type Format, type NumberingModule, type SequenceSettings } from './numbering.rules.js';
export interface StoredFormat extends Format, SequenceSettings { revision: number }
export async function configuration(client: PoolClient, tenant: string, module: NumberingModule): Promise<StoredFormat> {
  const result = await client.query<StoredFormat>('SELECT template,reset,revision,sequence_start::text,sequence_period,sequence_generation FROM commercial_numbering_formats WHERE tenant_id=$1 AND module=$2', [tenant, module]);
  return result.rows[0] ?? { template: modules[module].template, reset: modules[module].reset, revision: 0 };
}
export async function formatBarrier(client: PoolClient, tenant: string, module: NumberingModule, exclusive = false) {
  await client.query(exclusive ? 'SELECT pg_advisory_xact_lock(hashtextextended($1, 155))' : 'SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 155))', [`commercial-numbering:${tenant}:${module}`]);
}
export async function nextCandidate(client: PoolClient, tenant: string, module: NumberingModule, date: string, format: Format & SequenceSettings, exact = false, branchCode?: string) {
  const spec = modules[module];
  validateFormat(format, spec.maxLength, module);
  if (module === 'MEMBERS' && format.template.includes('{BRANCH}') && !branchCode) invalid('Selecciona una sucursal válida para numerar al socio.',422,'MEMBER_BRANCH_REQUIRED');
  const bucket = period(format.reset, date);
  const defaultFormat = format.template === spec.template;
  const pattern = sequencePattern(format.template, date, defaultFormat);
  const legacyExclusion = module === 'LOANS' || module === 'RECEIPTS' || module === 'CONTRACTS'
    ? ` AND ${spec.column} !~ '^(PRE|REC|CON)-[0-9]{4}-[0-9A-F]{10}$'` : '';
  // Identifiers come exclusively from the closed module registry, never the request.
  const seeded = !!format.sequence_start && format.sequence_period === bucket;
  // Table modules continue after the highest reference already stored. Cash
  // sequences have no single source table: without reset they continue after
  // the highest ordinal frozen from the retired per-cashier counters (158).
  const source = seeded ? {rows: [{max: '0'}]}
    : spec.table && spec.column ? await companyWideRead(client, () => client.query<{ max: string | null }>(
      `SELECT MAX(substring(${spec.column} FROM $2)::numeric)::text AS max
         FROM ${spec.table} WHERE tenant_id=$1 AND ${spec.column} ~ $2${legacyExclusion}`, [tenant, pattern]))
    : spec.legacyCodes && format.reset === 'NONE' ? await client.query<{ max: string | null }>(
      `SELECT MAX(ordinal)::text AS max FROM ${spec.legacyCodes} WHERE tenant_id=$1 AND module=$2`, [tenant, module])
    : {rows: [{max: '0'}]};
  const issued = seeded ? await client.query<{max: string | null}>(`SELECT MAX(sequence_number)::text AS max
    FROM commercial_numbering_issues WHERE tenant_id=$1 AND module=$2 AND period=$3 AND generation=$4::uuid`,
    [tenant, module, bucket, format.sequence_generation ?? null]) : await client.query<{ max: string | null }>(`SELECT MAX(sequence_number)::text AS max
    FROM commercial_numbering_issues WHERE tenant_id=$1 AND module=$2 AND period=$3`, [tenant, module, bucket]);
  let seq = BigInt(source.rows[0]?.max ?? '0');
  const reserved = BigInt(issued.rows[0]?.max ?? '0');
  if (reserved > seq) seq = reserved;
  if (seeded && BigInt(format.sequence_start!) - 1n > seq) seq = BigInt(format.sequence_start!) - 1n;
  // A format/reset change may reproduce an earlier reference in another bucket.
  // Skip it without rewriting history or accepting a duplicate.
  for (let i = 0; i < 128; i++) {
    seq++;
    // A deliberately lowered start must skip numeric ordinals reserved by older
    // generations too. Find a gap in SQL instead of scanning a large used range.
    if (seeded && !exact) {
      const free = await client.query<{seq: string}>(`SELECT MIN(candidate)::text AS seq FROM (
        SELECT $4::bigint AS candidate UNION ALL
        SELECT sequence_number+1 FROM commercial_numbering_issues
          WHERE tenant_id=$1 AND module=$2 AND period=$3 AND sequence_number >= $4::bigint
      ) candidates WHERE NOT EXISTS(SELECT 1 FROM commercial_numbering_issues i
        WHERE i.tenant_id=$1 AND i.module=$2 AND i.period=$3 AND i.sequence_number=candidate)`,
      [tenant,module,bucket,seq.toString()]);
      seq = BigInt(free.rows[0]!.seq);
    }
    const number = render(format.template, date, seq, branchCode);
    const maximum = defaultFormat && format.reset === spec.reset && 'revision' in format && format.revision === 0 ? 999999999n : 999999999999999999n;
    if (seq > maximum || number.length > spec.maxLength)
      invalid('La numeración alcanzó el límite de caracteres. Amplía o ajusta el formato.', 409, 'NUMBERING_EXHAUSTED');
    // Historical cash codes are checked across both kinds: a format change can
    // never reissue a code printed by the former per-cashier counters.
    const sources = [`SELECT 1 FROM commercial_numbering_issues
      WHERE tenant_id=$1 AND module=$2 AND (number=$3 OR (period=$4 AND sequence_number=$5::bigint))`];
    if (spec.table && spec.column) sources.push(`SELECT 1 FROM ${spec.table} WHERE tenant_id=$1 AND ${spec.column}=$3`);
    if (spec.legacyCodes) sources.push(`SELECT 1 FROM ${spec.legacyCodes} WHERE tenant_id=$1 AND code=$3`);
    const used = await companyWideRead(client, () => client.query(`${sources.join(' UNION ALL ')} LIMIT 1`,
      [tenant, module, number, bucket, seq.toString()]));
    if (!used.rowCount) return { number, seq, bucket };
    if (exact) invalid('Ese consecutivo ya está utilizado. Elige otro número disponible.',409,'NUMBERING_SEQUENCE_USED');
  }
  invalid('El formato coincide con referencias anteriores. Elige un prefijo o período diferente.', 409, 'NUMBERING_COLLISION');
}
export async function withCommercialNumber<T>(client: PoolClient, tenant: string, module: NumberingModule,
  date: string, insert: (number: string) => Promise<T>, context: { branchCode?: string } = {}): Promise<{ number: string; result: T }> {
  // Shared barrier is outside savepoints; settings cannot change mid-issuance.
  await formatBarrier(client, tenant, module);
  const format = await configuration(client, tenant, module);
  const spec = modules[module];
  for (let attempt = 0; attempt < 32; attempt++) {
    await client.query('SAVEPOINT commercial_number_insert');
    try {
      const candidate = await nextCandidate(client, tenant, module, date, format, false, context.branchCode);
      const result = await insert(candidate.number);
      await client.query(`INSERT INTO commercial_numbering_issues
        (tenant_id,module,period,sequence_number,number,issued_on,generation) VALUES($1,$2,$3,$4,$5,$6::date,$7::uuid)`,
      [tenant, module, candidate.bucket, candidate.seq.toString(), candidate.number, date,
        format.sequence_period === candidate.bucket ? format.sequence_generation ?? null : null]);
      await client.query('RELEASE SAVEPOINT commercial_number_insert');
      return { number: candidate.number, result };
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT commercial_number_insert');
      await client.query('RELEASE SAVEPOINT commercial_number_insert');
      const e = error as { code?: string; constraint?: string } | null;
      const own = [...(spec.table ? [`${spec.table}_tenant_id_${spec.column}_key`] : []), 'commercial_numbering_issues_pkey',
        'commercial_numbering_issues_tenant_id_module_period_sequenc_key'];
      // PostgreSQL truncates long automatic constraint identifiers to63 bytes.
      if (e?.code !== '23505' || !own.includes(e.constraint ?? '')) throw error;
    }
  }
  invalid('Otra operación está asignando números. Intenta nuevamente.', 503, 'NUMBERING_BUSY');
}
export async function allocateCommercialNumber(client: PoolClient, tenant: string, module: NumberingModule, date: string) {
  const allocated = await withCommercialNumber(client, tenant, module, date, async number => number);
  return allocated.number;
}

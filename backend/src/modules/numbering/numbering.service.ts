import type { Request } from 'express';
import { randomUUID } from 'node:crypto';
import { numberingRepository as repository } from './numbering.repository.js';
import { config } from '../../core/config/environment.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { dateInTimeZone } from '../../shared/date-time.js';
import { audit } from '../../shared/utils.js';
import { configuration, formatBarrier, nextCandidate, type StoredFormat } from './numbering.engine.js';
import { commandSchema, excluded, invalid, modules, period, validateFormat, type NumberingModule } from './numbering.rules.js';
type Command = ReturnType<typeof commandSchema.parse>;
function proposed(before: StoredFormat, command: Command, date: string): StoredFormat {
  if (command.nextSequence !== undefined && command.sequenceDate !== date)
    invalid('La fecha cambió. Actualiza la página antes de elegir el consecutivo.',409,'NUMBERING_DATE_CHANGED');
  return { template: command.template, reset: command.reset, revision: before.revision + 1,
    ...(command.nextSequence !== undefined ? {
      sequence_start: command.nextSequence, sequence_period: period(command.reset,date), sequence_generation: null
    } : before.reset === command.reset ? {
      sequence_start: before.sequence_start, sequence_period: before.sequence_period, sequence_generation: before.sequence_generation
    } : {}) };
}
function authorize(req: Request) {
  const auth = authOf(req);
  if (config.DEPLOYMENT.deploymentMode !== 'CLOUD') invalid('Disponible en Cloud.', 404);
  if (!hasPermission(auth, 'organization.manage')) invalid('No tienes permiso para administrar las numeraciones.', 403, 'PERMISSION_DENIED');
  return auth;
}
async function memberBranch(client: import('pg').PoolClient, tenant: string, module: NumberingModule) {
  if(module !== 'MEMBERS')return undefined;
  const branch=await client.query<{code:string}>(`SELECT code FROM branches WHERE tenant_id=$1 AND status='ACTIVE' ORDER BY is_main DESC,code LIMIT 1`,[tenant]);
  return branch.rows[0]?.code;
}
async function today(client: import('pg').PoolClient, tenant: string) {
  const org = await client.query<{ timezone: string }>('SELECT timezone FROM organizations WHERE id=$1', [tenant]);
  if (!org.rows[0]) invalid('Empresa no encontrada.', 404);
  return dateInTimeZone(new Date(), org.rows[0].timezone);
}
export async function list(req: Request) {
  const auth = authorize(req);
  return repository.withTenant(auth.tenantId, async client => {
    const date = await today(client, auth.tenantId);
    const items = [];
    for (const module of Object.keys(modules) as NumberingModule[]) {
      const format = await configuration(client, auth.tenantId, module);
      let nextNumber = '', nextSequence = '', warning: string | undefined;
      try { const next = await nextCandidate(client, auth.tenantId, module, date, format, false, await memberBranch(client,auth.tenantId,module)); nextNumber = next.number; nextSequence = next.seq.toString(); }
      catch (error) {
        if (!(error as { code?: string }).code?.startsWith('NUMBERING_')) throw error;
        warning = (error as Error).message;
      }
      items.push({ module, label: modules[module].label, maxLength: modules[module].maxLength,
        template: format.template, reset: format.reset, revision: format.revision,
        nextNumber, nextSequence, nextPeriod: period(format.reset,date), warning });
    }
    return { items, excluded, date };
  });
}
export async function preview(req: Request) {
  const auth = authorize(req), command = commandSchema.parse(req.body);
  validateFormat(command, modules[command.module].maxLength, command.module);
  return repository.withTenant(auth.tenantId, async client => {
    const date = await today(client, auth.tenantId);
    const before = await configuration(client, auth.tenantId, command.module);
    const next = await nextCandidate(client, auth.tenantId, command.module, date, proposed(before,command,date), command.nextSequence !== undefined, await memberBranch(client,auth.tenantId,command.module));
    return { nextNumber: next.number, nextSequence: next.seq.toString(), nextPeriod: next.bucket, date };
  });
}
export async function update(req: Request) {
  const auth = authorize(req), command = commandSchema.parse(req.body);
  validateFormat(command, modules[command.module].maxLength, command.module);
  return repository.withTenant(auth.tenantId, async client => {
    await formatBarrier(client, auth.tenantId, command.module, true);
    const before = await configuration(client, auth.tenantId, command.module);
    const date = await today(client, auth.tenantId);
    const desired = proposed(before, command, date);
    const sameFormat = before.template === command.template && before.reset === command.reset;
    // A duplicate request must never rewind a counter already consumed since save.
    const duplicateSeed = before.revision === command.revision + 1 && before.sequence_start === command.nextSequence
      && before.sequence_period === desired.sequence_period;
    if (sameFormat && (command.nextSequence === undefined || duplicateSeed)) return { revision: before.revision };
    if (before.revision !== command.revision) invalid('La configuración cambió. Actualiza la página antes de guardar.', 409, 'NUMBERING_REVISION_CONFLICT');
    await nextCandidate(client, auth.tenantId, command.module, date, desired, command.nextSequence !== undefined, await memberBranch(client,auth.tenantId,command.module));
    if (command.nextSequence !== undefined) desired.sequence_generation = randomUUID();
    const revision = before.revision + 1;
    await client.query(`INSERT INTO commercial_numbering_formats(tenant_id,module,template,reset,revision,updated_by,sequence_start,sequence_period,sequence_generation)
      VALUES($1,$2,$3,$4,$5,$6,$7::bigint,$8,$9::uuid) ON CONFLICT(tenant_id,module) DO UPDATE
      SET template=EXCLUDED.template,reset=EXCLUDED.reset,revision=EXCLUDED.revision,updated_by=EXCLUDED.updated_by,updated_at=CURRENT_TIMESTAMP,
        sequence_start=EXCLUDED.sequence_start,sequence_period=EXCLUDED.sequence_period,sequence_generation=EXCLUDED.sequence_generation`,
    [auth.tenantId, command.module, command.template, command.reset, revision, auth.userId,
      desired.sequence_start ?? null, desired.sequence_period ?? null, desired.sequence_generation ?? null]);
    await audit(client, auth.tenantId, auth.userId, 'COMMERCIAL_NUMBERING_FORMAT_UPDATED', 'organization', auth.tenantId,
      { module: command.module, before, after: { ...desired, revision } });
    return { revision };
  });
}

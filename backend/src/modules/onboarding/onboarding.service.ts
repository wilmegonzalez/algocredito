import type { Request } from 'express';
import { config } from '../../core/config/environment.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import * as data from './onboarding.repository.js';
import { commandSchema, progressSchema, initialProgress, advanceProgress, requirements } from './onboarding.rules.js';
function authorize(req: Request) {
  if(config.DEPLOYMENT.deploymentMode !== 'CLOUD')
    throw Object.assign(new Error('El asistente está disponible en Cloud.'), { status: 404 });
  const auth = authOf(req);
  if(!hasPermission(auth, 'organization.manage'))
    throw Object.assign(new Error('No tienes permiso para configurar la empresa.'), { status: 403, code: 'PERMISSION_DENIED' });
  return auth;
}
export async function status(req: Request) {
  const auth = authorize(req);
  return data.onboardingRepository.withTenant(auth.tenantId, async (client) => {
    const { progress, ...facts } = await data.readOnboarding(client, auth.tenantId);
    return { progress: progress == null ? null : progressSchema.parse(progress), facts, requirements: requirements(facts) };
  });
}
export async function update(req: Request) {
  const auth = authorize(req), command = commandSchema.parse(req.body);
  return data.onboardingRepository.withTenant(auth.tenantId, async (client) => {
    const { progress, ...facts } = await data.readOnboarding(client, auth.tenantId, true);
    if(progress == null && command.action !== 'START')
      throw Object.assign(new Error('Inicia el asistente para continuar.'), { status: 409 });
    const before = progress == null ? null : progressSchema.parse(progress);
    const next = advanceProgress(before ?? initialProgress(), command, facts);
    if(before == null || JSON.stringify(before) !== JSON.stringify(next)) {
      await data.saveOnboarding(client, auth.tenantId, next);
      await audit(client, auth.tenantId, auth.userId, next.completedAt ? 'TENANT_ONBOARDING_COMPLETED' : 'TENANT_ONBOARDING_PROGRESS', 'organization', auth.tenantId, { action: command.action, step: next.step, revision: next.revision, skipped: next.skipped });
    }
    return { progress: next, facts, requirements: requirements(facts) };
  });
}

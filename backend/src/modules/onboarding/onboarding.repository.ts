import type { PoolClient } from 'pg';
import { financialOperatorSetupReady } from '../../core/policies/financial-operator.js';
import { repository } from '../../core/database/repository.js';
import { initialProgress, type OnboardingFacts, type OnboardingProgress } from './onboarding.rules.js';
export const onboardingRepository = repository;
export async function initializeOnboarding(client: PoolClient, tenantId: string) {
  await client.query('UPDATE organizations SET onboarding_state=$2::jsonb WHERE id=$1 AND onboarding_state IS NULL', [tenantId, JSON.stringify(initialProgress())]);
}
export async function readOnboarding(client: PoolClient, tenantId: string, lock = false) {
  const org = await client.query<OnboardingFacts & {
    progress: unknown;
  }>(`SELECT name,legal_name AS "legalName",contact_email AS "contactEmail",
  contact_phone AS "contactPhone",address,tax_id AS "taxId",onboarding_state AS progress
  FROM organizations WHERE id=$1 ${lock ? 'FOR UPDATE' : ''}`, [tenantId]);
  if(!org.rows[0])
    throw Object.assign(new Error('Empresa no encontrada.'), { status: 404 });
  const counts = await client.query<{
    activeBranches: number;
    mainBranchName: string | null;
    activeMembers: number;
    activeOwners: number;
    roles: number;
  }>(`SELECT
  (SELECT count(*)::int FROM branches WHERE tenant_id=$1 AND status='ACTIVE') AS "activeBranches",
  (SELECT name FROM branches WHERE tenant_id=$1 AND status='ACTIVE' AND is_main=true LIMIT 1) AS "mainBranchName",
  (SELECT count(*)::int FROM memberships WHERE tenant_id=$1 AND is_active) AS "activeMembers",
  (SELECT count(*)::int FROM memberships WHERE tenant_id=$1 AND is_active AND membership_is_owner_237(memberships.tenant_id,memberships.id)) AS "activeOwners",
  (SELECT count(*)::int FROM roles WHERE tenant_id=$1) AS roles`, [tenantId]);
  return { ...org.rows[0], ...counts.rows[0]!, operatorSetupReady:await financialOperatorSetupReady(client,tenantId) };
}
export async function saveOnboarding(client: PoolClient, tenantId: string, state: OnboardingProgress) {
  await client.query('UPDATE organizations SET onboarding_state=$2::jsonb WHERE id=$1', [tenantId, JSON.stringify(state)]);
}

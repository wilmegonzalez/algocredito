import type { PoolClient } from 'pg';
import { config } from '../../core/config/environment.js';
import { refreshSubscriptionAccess } from './subscription-policy.service.js';
import { onPremisesEntitlements, unavailableEntitlements } from './effective-entitlements.policy.js';

/** Resolve under existing tenant/RLS context. Remote refresh belongs before business locks. */
export async function getEffectiveEntitlements(client: PoolClient, tenantId: string) {
  if (!config.DEPLOYMENT.subscriptionsEnabled) return onPremisesEntitlements();
  return (await refreshSubscriptionAccess(client, tenantId, {
    includeUsage: false, includeRecommendations: false
  }))?.entitlements ?? unavailableEntitlements();
}

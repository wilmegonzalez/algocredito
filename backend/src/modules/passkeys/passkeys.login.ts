import { createSession, recordAuthEvent, organizationOptions, issueSelectionToken } from '../auth/auth-flow.service.js';
import { jwkThumbprint, type DpopPublicJwk } from '../auth/dpop.service.js';
import { consumeLoginProof, authenticatePasskey, loginIdentity } from './passkeys.service.js';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import { PasskeyError, invalidPasskey } from './passkeys.config.js';

export async function finishPasskeyLogin(userId: string, tenantId: string, ticketId: string,
  dpopPublicJwk: DpopPublicJwk, deviceName?: string) {
  const session = await createSession(userId, tenantId, {
    dpopPublicJwk, deviceName, authMethod: 'PASSKEY',
    beforeSessionIssue: async (client) => {
      const proof = await consumeLoginProof(client, ticketId, userId, jwkThumbprint(dpopPublicJwk));
      return { passkeyId: proof.passkey_id, verifiedAt: proof.verified_at };
    }
  });
  if (!session) throw new PasskeyError(403, 'MEMBERSHIP_INACTIVE', 'Tu acceso a esa empresa ya no está activo.');
  await recordAuthEvent(tenantId, userId, 'LOGIN_SUCCESS', { method: 'PASSKEY', phishingResistant: true });
  return session;
}

export async function beginPasskeyLogin(challengeId: string, response: AuthenticationResponseJSON,
  publicJwk: DpopPublicJwk, deviceName?: string) {
  const key = jwkThumbprint(publicJwk);
  let proof;
  try { proof = await authenticatePasskey(challengeId, response, key); }
  catch (error) { console.warn('PASSKEY_LOGIN_FAILED'); throw error; }
  const organizations = await organizationOptions(proof.userId);
  if (!organizations.length) throw new PasskeyError(403, 'MEMBERSHIP_INACTIVE', 'Tu cuenta no tiene acceso a ninguna empresa activa.');
  if (proof.counterAnomaly) await recordAuthEvent(organizations[0]!.id, proof.userId, 'PASSKEY_COUNTER_ANOMALY', { syncedCredential: true });
  if (organizations.length === 1) return finishPasskeyLogin(proof.userId, organizations[0]!.id, proof.ticketId, publicJwk, deviceName);
  const user = await loginIdentity(proof.userId);
  if (!user) throw invalidPasskey();
  return { requiresOrganizationSelection: true, user, organizations,
    selectionToken: issueSelectionToken(proof.userId, user.email, proof.authVersion, key, proof.ticketId) };
}

import type { RequestHandler } from 'express';
import { z } from 'zod';
import { authOf } from '../../shared/http/request-helpers.js';
import { recordAuthEvent,
  requireInitialDpop, sendSession } from '../auth/auth-flow.service.js';
import { jwkThumbprint } from '../auth/dpop.service.js';
import * as service from './passkeys.service.js';
import * as schemas from './passkeys.schemas.js';
import { beginPasskeyLogin } from './passkeys.login.js';
import { PasskeyError } from './passkeys.config.js';


function handler(work: RequestHandler): RequestHandler {
  return async (req, res, next) => {
    try { await work(req, res, next); }
    catch (error) {
      const auth = authOf(req);
      if (auth && error instanceof PasskeyError) {
        await recordAuthEvent(auth.tenantId, auth.userId, 'PASSKEY_OPERATION_DENIED',
          { operation: String(req.route?.path ?? 'passkeys'), reason: error.code, result: 'DENIED' })
          .catch(() => console.warn('PASSKEY_AUDIT_UNAVAILABLE'));
      }
      next(error);
    }
  };
}

export const postLoginOptions = handler(async (req,res) => {
  const data = schemas.anonymousOptionsSchema.parse(req.body);
  requireInitialDpop(req, data.dpopPublicJwk);
  res.json(await service.authenticationOptions(jwkThumbprint(data.dpopPublicJwk)));
});

export const postLoginVerify = handler(async (req,res) => {
  const data = schemas.loginVerifySchema.parse(req.body);
  requireInitialDpop(req, data.dpopPublicJwk);
  const result = await beginPasskeyLogin(data.challengeId, data.response, data.dpopPublicJwk, data.deviceName);
  if ('accessToken' in result) sendSession(res, result);
  else res.json(result);
});

export const getPasskeys = handler(async (req,res) => {
  res.json(await service.listPasskeys(authOf(req)));
});

export const postReauthenticate = handler(async (req,res) => {
  const data = schemas.passwordStepUpSchema.parse(req.body);
  await service.passwordTotpStepUp(authOf(req), data.password, data.code); res.json({ verified: true });
});

export const postRegistrationOptions = handler(async (req,res) => {
  res.json(await service.registrationOptions(authOf(req)));
});

export const postRegistrationVerify = handler(async (req,res) => {
  const data = schemas.registerVerifySchema.parse(req.body);
  res.status(201).json(await service.registerPasskey(authOf(req), data.challengeId, data.response, data.name));
});

export const postStepUpOptions = handler(async (req,res) => {
  const auth = authOf(req); res.json(await service.authenticationOptions(auth.cnf.jkt, auth));
});

export const postStepUpVerify = handler(async (req,res) => {
  const auth = authOf(req), data = schemas.stepUpVerifySchema.parse(req.body);
  const proof = await service.authenticatePasskey(data.challengeId, data.response, auth.cnf.jkt, auth);
  await service.finishPasskeyStepUp(auth, proof.ticketId, proof.counterAnomaly); res.json({ verified: true });
});

export const patchPasskey = handler(async (req,res) => {
  await service.renamePasskey(authOf(req), z.string().guid('Invalid uuid').parse(req.params.id), schemas.renameSchema.parse(req.body).name);
  res.json({ renamed: true });
});

export const deletePasskey = handler(async (req,res) => {
  await service.revokePasskey(authOf(req), z.string().guid('Invalid uuid').parse(req.params.id)); res.json({ revoked: true, signInRequired: true });
});

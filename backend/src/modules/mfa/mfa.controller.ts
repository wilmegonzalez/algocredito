import type { RequestHandler } from 'express';
import { sendSession } from '../auth/auth-flow.service.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import {
  confirmEnrollmentSchema,
  mfaPolicySchema,
  preauthSetupSchema,
  preauthVerifySchema,
  resetMfaSchema,
  sensitiveMfaActionSchema,
  startEnrollmentSchema
} from './mfa.schemas.js';
import * as service from './mfa.service.js';

export const postPreauthSetup: RequestHandler = async (req, res, next) => {
  try {
    const data = preauthSetupSchema.parse(req.body);
    res.json(await service.preauthEnrollmentView(
      req,
      data.preAuthToken,
      data.dpopPublicJwk
    ));
  } catch (error) {
    next(error);
  }
};

export const postPreauthVerify: RequestHandler = async (req, res, next) => {
  try {
    const data = preauthVerifySchema.parse(req.body);
    const result = await service.completePreauth(req, data);
    sendSession(res, {
      ...result.session,
      ...(result.recoveryCodes ? { recoveryCodes: result.recoveryCodes } : {})
    });
  } catch (error) {
    next(error);
  }
};

export const getStatus: RequestHandler = async (req, res, next) => {
  try {
    const status = await service.mfaStatus(authOf(req));
    if (!status) {
      res.status(404).json({ message: 'No se encontró tu acceso.' });
      return;
    }
    res.json(status);
  } catch (error) {
    next(error);
  }
};

export const postEnrollmentStart: RequestHandler = async (req, res, next) => {
  try {
    const data = startEnrollmentSchema.parse(req.body);
    res.json(await service.startEnrollment(authOf(req), data.currentPassword));
  } catch (error) {
    next(error);
  }
};

export const postEnrollmentConfirm: RequestHandler = async (req, res, next) => {
  try {
    const data = confirmEnrollmentSchema.parse(req.body);
    res.json(await service.confirmEnrollment(authOf(req), data.code));
  } catch (error) {
    next(error);
  }
};

export const postDisable: RequestHandler = async (req, res, next) => {
  try {
    const data = sensitiveMfaActionSchema.parse(req.body);
    res.json(await service.disableMfa(
      authOf(req),
      data.currentPassword,
      data.code
    ));
  } catch (error) {
    next(error);
  }
};

export const postRecoveryRegenerate: RequestHandler = async (req, res, next) => {
  try {
    const data = sensitiveMfaActionSchema.parse(req.body);
    res.json(await service.regenerateRecoveryCodes(
      authOf(req),
      data.currentPassword,
      data.code
    ));
  } catch (error) {
    next(error);
  }
};

export const postReplacementStart: RequestHandler = async (req, res, next) => {
  try {
    const data = sensitiveMfaActionSchema.parse(req.body);
    res.json(await service.startMfaReplacement(
      authOf(req),
      data.currentPassword,
      data.code
    ));
  } catch (error) {
    next(error);
  }
};

export const postReplacementConfirm: RequestHandler = async (req, res, next) => {
  try {
    const data = confirmEnrollmentSchema.parse(req.body);
    res.json(await service.confirmMfaReplacement(authOf(req), data.code));
  } catch (error) {
    next(error);
  }
};

export const patchPolicy: RequestHandler = async (req, res, next) => {
  try {
    const data = mfaPolicySchema.parse(req.body);
    res.json(await service.updateTenantMfaPolicy(
      authOf(req),
      data.requireMfaForAllUsers,
      data.currentPassword,
      data.code
    ));
  } catch (error) {
    next(error);
  }
};

export const postMemberReset: RequestHandler = async (req, res, next) => {
  try {
    const data = resetMfaSchema.parse(req.body);
    res.json(await service.resetMemberMfa(
      authOf(req),
      uuid.parse(req.params.membershipId),
      data.reason,
      data.currentPassword,
      data.code
    ));
  } catch (error) {
    next(error);
  }
};

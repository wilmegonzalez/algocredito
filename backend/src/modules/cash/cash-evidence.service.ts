import type { Request, Response } from 'express';
import { z } from 'zod';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import {
  readStoredFile,
  removeStoredFile,
  storeSecureFile,
  validateSecureUpload
} from '../../shared/secure-file-storage.js';
import { audit } from '../../shared/utils.js';
import {
  assertAuthorizedBranch,
  operationalBranchId
} from '../branches/branch-access.service.js';
import * as cashRepository from './cash.repository.js';
import * as evidenceRepository from './cash-evidence.repository.js';
import { paymentMethods } from './cash.schemas.js';

const uploadQuerySchema = z.object({
  cashSessionId: z.preprocess(
    (value) => value === '' ? undefined : value,
    uuid.optional()
  ),
  purpose: z.enum([
    'PAYMENT',
    'CLOSURE',
    'MOVEMENT',
    'DIFFERENCE',
    'DEPOSIT',
    'OTHER'
  ]).default('PAYMENT'),
  method: z.enum(paymentMethods).optional()
}).strict().superRefine((data, context) => {
  if (data.purpose === 'CLOSURE' && !data.cashSessionId) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['cashSessionId'],
      message: 'La evidencia de cierre requiere una jornada.'
    });
  }
});

function canOperateDirect(req: Request) {
  const auth = authOf(req);
  return auth.isTenantOwner === true
    || hasPermission(auth, 'cash.reconciliation.bypass');
}

export async function upload(req: Request) {
  const auth = authOf(req);
  const query = uploadQuerySchema.parse(req.query);
  const allowed = auth.isTenantOwner === true || ({
    PAYMENT: hasPermission(auth, 'payments.create'),
    CLOSURE: hasPermission(auth, 'cash.sessions.operate')
      || hasPermission(auth, 'cash.sessions.review'),
    MOVEMENT: hasPermission(auth, 'cash.movements.create'),
    DIFFERENCE: hasPermission(auth, 'cash.sessions.review'),
    DEPOSIT: hasPermission(auth, 'cash.sessions.review'),
    OTHER: hasPermission(auth, 'cash.registers.manage')
  } as const)[query.purpose];
  if (!allowed) {
    throw {
      status: 403,
      code: 'CASH_EVIDENCE_UPLOAD_DENIED',
      message: 'No tienes permiso para adjuntar esta evidencia.'
    };
  }
  const file = validateSecureUpload(
    req.body,
    req.get('X-Original-File-Name') ?? '',
    req.get('content-type') ?? ''
  );
  let branchId = operationalBranchId(req);
  if (query.cashSessionId) {
    const session = await cashRepository.cashRepository.withTenant(
      auth.tenantId,
      (client) => cashRepository.sessionById(
        client, auth.tenantId, query.cashSessionId!, true
      )
    );
    if (!session) {
      throw { status: 404, code: 'CASH_SESSION_NOT_FOUND', message: 'Jornada de caja no encontrada.' };
    }
    assertAuthorizedBranch(req, session.branch_id);
    if (!['OPEN', 'REOPENED'].includes(session.status)) {
      throw { status: 409, code: 'CASH_SESSION_NOT_OPEN', message: 'Esta jornada ya no acepta nuevas evidencias.' };
    }
    if (
      auth.isTenantOwner !== true
      && session.responsible_user_id !== auth.userId
      && !hasPermission(auth, 'cash.sessions.review')
    ) {
      throw { status: 403, code: 'CASH_EVIDENCE_DENIED', message: 'No tienes permiso para adjuntar evidencia a esta jornada.' };
    }
    branchId = session.branch_id;
  } else if (!canOperateDirect(req)) {
    throw {
      status: 422,
      code: 'CASH_SESSION_REQUIRED',
      message: 'Selecciona una jornada antes de adjuntar la evidencia.'
    };
  }

  const stored = await storeSecureFile(auth.tenantId, file);
  try {
    return await cashRepository.cashRepository.withTenant(
      auth.tenantId,
      async (client) => {
        const created = await evidenceRepository.createEvidence(client, {
          tenantId: auth.tenantId,
          branchId,
          sessionId: query.cashSessionId ?? null,
          purpose: query.purpose,
          method: query.method ?? null,
          actorId: auth.userId,
          storageKey: stored.storageKey,
          originalName: file.originalName,
          mimeType: file.mimeType,
          extension: file.extension,
          byteSize: file.byteSize,
          sha256: file.sha256,
          malwareScanStatus: stored.malwareScanStatus
        });
        await audit(
          client,
          auth.tenantId,
          auth.userId,
          'CASH_EVIDENCE_UPLOADED',
          'cash-evidence',
          created.id,
          {
            branchId,
            cashSessionId: query.cashSessionId ?? null,
            purpose: query.purpose,
            method: query.method ?? null,
            sha256: file.sha256,
            malwareScanStatus: stored.malwareScanStatus
          }
        );
        return created;
      }
    );
  } catch (error) {
    await removeStoredFile(stored.storageKey).catch(() => undefined);
    throw error;
  }
}

export async function content(req: Request, res: Response) {
  const auth = authOf(req);
  const evidenceId = uuid.parse(req.params.evidenceId);
  const evidence = await cashRepository.cashRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const current = await evidenceRepository.evidenceById(
        client, auth.tenantId, evidenceId
      );
      if (!current) return null;
      assertAuthorizedBranch(req, current.branchId);
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'CASH_EVIDENCE_VIEWED',
        'cash-evidence',
        evidenceId,
        { branchId: current.branchId, purpose: current.purpose }
      );
      return current;
    }
  );
  if (!evidence) {
    res.status(404).json({ message: 'Evidencia no encontrada.' });
    return;
  }
  const buffer = await readStoredFile(evidence.storageKey);
  res
    .status(200)
    .type(evidence.mimeType)
    .setHeader(
      'Content-Disposition',
      `inline; filename*=UTF-8''${encodeURIComponent(evidence.originalName)}`
    )
    .send(buffer);
}

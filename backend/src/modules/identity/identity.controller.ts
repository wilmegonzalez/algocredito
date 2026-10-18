import type { Request, RequestHandler } from 'express';
import * as service from './identity.service.js';

/** Una base sin la migración 161 responde 503 explícito, no un 500. */
const handle = (action: (req: Request) => Promise<unknown>, status = 200): RequestHandler => async (req, res, next) => {
  try {
    res.status(status).json(await action(req));
  } catch (error) {
    const e = error as { code?: string; message?: string };
    if (['42P01', '42883'].includes(e.code ?? '')
        && /user_client|conflict_declaration|identity_document|user_conflict/.test(e.message ?? '')) {
      next(Object.assign(new Error('Identidad y conflictos requiere actualizar la base de datos. Solicita al administrador aplicar los upgrades pendientes.'),
        { status: 503, code: 'IDENTITY_UPGRADE_REQUIRED' }));
    } else next(error);
  }
};

export const myDeclaration = handle(service.myDeclaration);
export const submitDeclaration = handle(service.submitDeclaration, 201);
export const listConflicts = handle(service.listConflicts);
export const resolveConflict = handle(service.resolveConflict);
export const createLink = handle(service.createLink, 201);
export const listDeclarations = handle(service.listDeclarations);
export const reviewDeclaration = handle(service.reviewDeclaration);

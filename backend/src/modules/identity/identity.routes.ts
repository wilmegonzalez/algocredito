import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './identity.controller.js';

/**
 * Identidad y conflictos de interés (161). La declaración propia la registra
 * cualquier usuario autenticado; investigar y resolver exige
 * identity.conflicts.manage. Ninguna ruta mueve dinero.
 */
export const identityRouter = Router();
const manage = allowPermission('identity.conflicts.manage');
identityRouter.get('/me/conflict-declaration', controller.myDeclaration);
identityRouter.post('/me/conflict-declaration', controller.submitDeclaration);
identityRouter.get('/identity/conflicts', manage, controller.listConflicts);
identityRouter.post('/identity/conflicts/:linkId/resolve', manage, controller.resolveConflict);
identityRouter.post('/identity/links', manage, allowPermission('clients.view'), controller.createLink);
identityRouter.get('/identity/declarations', manage, controller.listDeclarations);
identityRouter.post('/identity/declarations/:declarationId/review', manage, controller.reviewDeclaration);

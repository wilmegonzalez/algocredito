import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './email.controller.js';

export const emailRouter = Router();

/**
 * Configurar el correo saliente es administrar la empresa. La respuesta
 * nunca incluye la contraseña, solo si existe una guardada.
 */
emailRouter.get(
  '/email/settings',
  allowPermission('organization.view'),
  controller.getEmailSettings
);
emailRouter.put(
  '/email/settings',
  allowPermission('organization.manage'),
  controller.putEmailSettings
);
emailRouter.post(
  '/email/settings/test',
  allowPermission('organization.manage'),
  controller.postEmailTest
);

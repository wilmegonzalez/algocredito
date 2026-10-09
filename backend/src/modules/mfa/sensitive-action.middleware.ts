import type { RequestHandler } from 'express';
import { z } from 'zod';
import { authOf } from '../../shared/http/request-helpers.js';
import { confirmSensitiveAction } from './mfa.service.js';

const emptyToUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const credentialsSchema = z.object({
  password: z.string().min(1).max(200),
  totpCode: z.preprocess(
    emptyToUndefined,
    z.string().trim().regex(/^\d{6}$/).optional()
  )
});

/**
 * Exige reautenticación antes de una operación sensible declarada así en el
 * catálogo de transiciones (por ejemplo, revertir un desembolso).
 *
 * Reutiliza la verificación de MFA para acciones sensibles —contraseña vigente
 * y, si el usuario tiene MFA activo, un TOTP fresco que no se reutiliza—; no
 * es un segundo mecanismo. Va después del permiso de la ruta: sin permiso la
 * respuesta sigue siendo 403 y no se piden credenciales. Las credenciales se
 * consumen aquí y se retiran del cuerpo, de modo que el contrato del servicio
 * de la operación no cambia ni las recibe.
 *
 * Sin credenciales responde 403 `REAUTHENTICATION_REQUIRED`; con credenciales
 * incorrectas, 401 `REAUTHENTICATION_FAILED`. Ninguno de los dos invalida la
 * sesión principal.
 */
export function requireSensitiveReauthentication(): RequestHandler {
  return async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const parsed = credentialsSchema.safeParse({
        password: body.password,
        totpCode: body.totpCode
      });
      delete body.password;
      delete body.totpCode;
      if (!parsed.success) {
        res.status(403).json({
          code: 'REAUTHENTICATION_REQUIRED',
          message: 'Confirma tu identidad con tu contraseña y, si tienes MFA activo, '
            + 'el código de verificación.'
        });
        return;
      }
      await confirmSensitiveAction(
        authOf(req), parsed.data.password, parsed.data.totpCode
      );
      next();
    } catch (error) {
      next(error);
    }
  };
}

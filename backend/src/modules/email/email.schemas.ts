import { z } from 'zod';

const emptyToUndefined = (value: unknown) => (
  value === '' || value === null ? undefined : value
);

export const emailSettingsSchema = z.object({
  // Solo un nombre o una IP: nunca una URL, una ruta ni credenciales incrustadas.
  host: z.string().trim().min(1).max(255).regex(/^[A-Za-z0-9.:_-]+$/, 'Escribe solo el nombre del servidor, sin http:// ni rutas.'),
  port: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(65535),
  /** true = TLS implícito (465); false = STARTTLS obligatorio (587). */
  secure: z.boolean(),
  username: z.preprocess(emptyToUndefined, z.string().trim().max(255).optional()),
  /**
   * Solo se envía cuando cambia. Omitirla conserva la contraseña guardada;
   * nunca se devuelve al frontend.
   */
  password: z.preprocess(emptyToUndefined, z.string().min(1).max(400).optional()),
  fromName: z.string().trim().min(1).max(140).regex(/^[^\r\n<>"]+$/, 'El nombre del remitente no admite esos caracteres.'),
  fromEmail: z.string().trim().email().max(254)
}).strict();

export const emailTestSchema = z.object({
  to: z.string().trim().email().max(254)
}).strict();

export const emailEnabledSchema = z.object({ enabled: z.boolean() }).strict();

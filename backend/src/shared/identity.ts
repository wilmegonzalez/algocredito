import { z } from 'zod';

/*
 * Nombres que nadie puede registrar.
 *
 * Están los dos de la aplicación: el actual y el anterior. El viejo sigue
 * reservado en la base por la restricción `users_username_reserved_024`, que
 * no se puede reescribir sin invalidar su huella, y dejar que el backend lo
 * aceptara convertía un mensaje de validación en un error de la base.
 */
export const RESERVED_USERNAMES = new Set([
  'admin',
  'api',
  'postgres',
  'algocredito',
  'prestaflow',
  'root',
  'support',
  'system',
  'www'
]);

export const normalizedEmailSchema = z.string()
  .trim()
  .email('Escribe un correo electrónico válido.')
  .max(254)
  .toLowerCase();

export const usernameSchema = z.string()
  .trim()
  .min(3, 'El nombre de usuario debe tener al menos 3 caracteres.')
  .max(64, 'El nombre de usuario no puede superar 64 caracteres.')
  .regex(
    /^[a-zA-Z0-9._-]+$/,
    'El nombre de usuario solo admite letras, números, puntos, guiones y guion bajo.'
  )
  .refine(
    (value) => !RESERVED_USERNAMES.has(value.toLowerCase()),
    'Este nombre de usuario está reservado.'
  )
  .transform((value) => value.toLowerCase());

export const loginIdentifierSchema = z.string()
  .trim()
  .min(3)
  .max(254)
  .transform((value) => value.toLowerCase());

export function normalizedIdentity(value: string): string {
  return value.trim().toLowerCase();
}

export function isUniqueViolation(
  error: unknown,
  ...constraints: string[]
): boolean {
  const pgError = error as { code?: string; constraint?: string; };
  return pgError.code === '23505'
    && Boolean(pgError.constraint && constraints.includes(pgError.constraint));
}

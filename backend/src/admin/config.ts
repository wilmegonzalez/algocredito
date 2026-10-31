import { z } from 'zod';
import { isLoopbackAddress, parseCidrList, type AdminCidr } from './network.js';

/**
 * Configuración propia del proceso AlgoCrédito Admin. Independiente del API
 * público: otro puerto, otra base de credenciales PostgreSQL (rol técnico del
 * panel), otras cookies y otra clave para los secretos TOTP de administradores.
 */
const booleanValue = z.enum(['true', 'false']).transform((value) => value === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  ADMIN_DEPLOYMENT_MODE: z.enum(['local', 'private']).default('local'),
  ADMIN_BIND_HOST: z.string().trim().default('127.0.0.1'),
  ADMIN_PORT: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1024).max(65_535).default(4310),
  ADMIN_PUBLIC_ORIGIN: z.string().trim().url().default('http://localhost:4320'),
  ADMIN_ALLOWED_CIDRS: z.string().trim().optional(),
  ADMIN_TRUSTED_PROXY: z.string().trim().optional(),
  ADMIN_COOKIE_SECURE: booleanValue.optional(),
  ADMIN_SESSION_IDLE_MINUTES: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(5).max(60).default(20),
  ADMIN_SESSION_ABSOLUTE_HOURS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(12).default(8),
  ADMIN_MFA_PENDING_MINUTES: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(2).max(10).default(5),
  ADMIN_REAUTH_MINUTES: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(15).default(5),
  ADMIN_LOGIN_MAX_FAILURES: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(3).max(20).default(5),
  ADMIN_LOGIN_LOCK_MINUTES: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(5).max(1440).default(15),
  ADMIN_ACTIVATION_HOURS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(72).default(24),
  ADMIN_MFA_ENCRYPTION_KEY: z.string().trim().optional(),
  ADMIN_MFA_ISSUER: z.string().trim().min(3).max(60).default('AlgoCrédito Admin'),
  ADMIN_RATE_LIMIT_MAX: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(5000).default(300),
  ADMIN_AUTH_RATE_LIMIT_MAX: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(3).max(200).default(20),
  ADMIN_DB_POOL_MAX: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(10).default(4),
  ADMIN_TRIAL_MAX_EXTENSION_DAYS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(90).default(30),
  ADMIN_TRIAL_MAX_GRANTS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(10).default(3),
  ADMIN_PASSWORD_RECOVERY_MINUTES: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(120).default(30),
  // Una aprobación crítica no ejecutada caduca: la decisión se toma con la información del momento.
  ADMIN_APPROVAL_TTL_HOURS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(72).default(24),
  // Tras cambiar el correo o usuario de acceso, soporte no envía recuperaciones ni restablece MFA.
  ADMIN_IDENTITY_CHANGE_COOLDOWN_HOURS: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(24).max(720).default(72),
  ADMIN_PUBLIC_WEB_URL: z.string().trim().url().default('http://127.0.0.1:4200')
});

export type AdminConfig = z.infer<typeof schema> & {
  allowedCidrs: AdminCidr[];
  cookieSecure: boolean;
  cookieName: string;
  mfaKey: Buffer;
};

function decodeKey(value: string | undefined, nodeEnv: string): Buffer {
  if (!value) {
    if (nodeEnv !== 'test') {
      throw new Error('ADMIN_MFA_ENCRYPTION_KEY es obligatoria (32 bytes Base64URL; genera una con: node -e "console.log(require(\'node:crypto\').randomBytes(32).toString(\'base64url\'))").');
    }
    // Pruebas: clave efímera por proceso; nunca una constante compartida.
    return cryptoRandom32();
  }
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.length !== 32) throw new Error('ADMIN_MFA_ENCRYPTION_KEY debe contener 32 bytes en Base64URL.');
  return decoded;
}

function cryptoRandom32(): Buffer {
  // Import diferido para que la validación de configuración sea pura en pruebas.
  return Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(32)));
}

export function loadAdminConfig(env: NodeJS.ProcessEnv = process.env): AdminConfig {
  const parsed = schema.parse(env);
  if (!isLoopbackAddress(parsed.ADMIN_BIND_HOST)) {
    // El API del panel nunca escucha fuera de loopback: en despliegue privado
    // el único listener de red es el Nginx del vhost administrativo.
    throw new Error('ADMIN_BIND_HOST debe ser una dirección loopback (127.0.0.1 o ::1).');
  }
  if (parsed.ADMIN_DEPLOYMENT_MODE === 'private' && !parsed.ADMIN_ALLOWED_CIDRS) {
    throw new Error('ADMIN_ALLOWED_CIDRS es obligatorio en despliegue privado; no hay red permitida por omisión.');
  }
  const allowedCidrs = parseCidrList(parsed.ADMIN_ALLOWED_CIDRS ?? '127.0.0.1/32,::1/128');
  if (parsed.ADMIN_TRUSTED_PROXY && !isLoopbackAddress(parsed.ADMIN_TRUSTED_PROXY)) {
    throw new Error('ADMIN_TRUSTED_PROXY solo admite el Nginx local (loopback).');
  }
  const production = parsed.NODE_ENV === 'production';
  const cookieSecure = parsed.ADMIN_COOKIE_SECURE ?? (production || parsed.ADMIN_DEPLOYMENT_MODE === 'private');
  if ((production || parsed.ADMIN_DEPLOYMENT_MODE === 'private') && !cookieSecure) {
    throw new Error('ADMIN_COOKIE_SECURE debe estar activo en despliegue privado/producción.');
  }
  const origin = new URL(parsed.ADMIN_PUBLIC_ORIGIN);
  if ((production || parsed.ADMIN_DEPLOYMENT_MODE === 'private') && origin.protocol !== 'https:') {
    throw new Error('ADMIN_PUBLIC_ORIGIN debe usar HTTPS en despliegue privado/producción.');
  }
  if (parsed.ADMIN_SESSION_IDLE_MINUTES > parsed.ADMIN_SESSION_ABSOLUTE_HOURS * 60) {
    throw new Error('ADMIN_SESSION_IDLE_MINUTES no puede superar la duración absoluta.');
  }
  return {
    ...parsed,
    ADMIN_PUBLIC_ORIGIN: origin.origin,
    allowedCidrs,
    cookieSecure,
    // __Host- exige Secure, Path=/ y sin Domain: no puede compartirse con el vhost público.
    cookieName: cookieSecure ? '__Host-acadm_session' : 'acadm_session',
    mfaKey: decodeKey(parsed.ADMIN_MFA_ENCRYPTION_KEY, parsed.NODE_ENV)
  };
}

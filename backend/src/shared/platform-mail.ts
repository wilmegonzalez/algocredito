import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { SmtpError, sendSmtpMessage, type SmtpMessage } from './smtp-client.js';

/**
 * Correo de plataforma (no de una empresa): recuperación de contraseña y avisos
 * de seguridad de la identidad global. Lo comparten el API público y el panel.
 *
 * - disabled (por omisión): no se envía nada; el resultado lo dice.
 * - spool: escribe el mensaje en un directorio privado (0700/0600). Solo
 *   desarrollo y pruebas: sustituye al correo real sin tráfico externo.
 * - smtp: servidor configurado por variables PLATFORM_SMTP_*.
 *
 * Se envía siempre después del COMMIT de la operación que lo origina.
 */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PLATFORM_MAIL_MODE: z.enum(['disabled', 'spool', 'smtp']).default('disabled'),
  PLATFORM_MAIL_SPOOL_DIR: z.string().trim().optional(),
  PLATFORM_SMTP_HOST: z.string().trim().optional(),
  PLATFORM_SMTP_PORT: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(65_535).default(587),
  PLATFORM_SMTP_SECURE: z.enum(['true', 'false']).default('false'),
  PLATFORM_SMTP_USERNAME: z.string().optional(),
  PLATFORM_SMTP_PASSWORD: z.string().optional(),
  PLATFORM_SMTP_FROM_NAME: z.string().trim().default('AlgoCrédito'),
  PLATFORM_SMTP_FROM_EMAIL: z.string().trim().email().optional()
});

export type PlatformMailResult = 'SENT' | 'SPOOLED' | 'DISABLED' | 'FAILED';

/**
 * Reintentar solo es seguro antes de que el servidor pueda haber aceptado el
 * mensaje: fallos de red al conectar o un saludo rechazado. Un fallo posterior (auth,
 * destinatario, DATA) no se repite: podría duplicar el correo o insistir
 * con credenciales rechazadas.
 */
const TRANSIENT_NETWORK_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN']);
function retryable(error: unknown): boolean {
  if (!(error instanceof SmtpError)) return false;
  // Un certificado inválido o un DNS inexistente no se arreglan reintentando.
  return error.stage === 'greeting' || (error.stage === 'connect' && TRANSIENT_NETWORK_CODES.has(error.code ?? ''));
}
const MAX_ATTEMPTS = 2;
const RETRY_DELAY_MS = 750;

function settings() {
  const parsed = schema.parse(process.env);
  if (parsed.PLATFORM_MAIL_MODE === 'spool' && parsed.NODE_ENV === 'production') {
    throw new Error('PLATFORM_MAIL_MODE=spool no está permitido en producción.');
  }
  return parsed;
}

export function platformMailMode(): 'disabled' | 'spool' | 'smtp' {
  return settings().PLATFORM_MAIL_MODE;
}

/** Configuración de entrega disponible, sin sondeos SMTP ni promesa de entrega. */
export function platformMailAvailable(): boolean {
  const config = settings();
  if (config.PLATFORM_MAIL_MODE === 'spool') {
    return Boolean(config.PLATFORM_MAIL_SPOOL_DIR && path.isAbsolute(config.PLATFORM_MAIL_SPOOL_DIR));
  }
  return config.PLATFORM_MAIL_MODE === 'smtp' && Boolean(config.PLATFORM_SMTP_HOST && config.PLATFORM_SMTP_FROM_EMAIL);
}

export async function sendPlatformMail(message: SmtpMessage): Promise<PlatformMailResult> {
  const config = settings();
  try {
    if (config.PLATFORM_MAIL_MODE === 'disabled') return 'DISABLED';
    if (config.PLATFORM_MAIL_MODE === 'spool') {
      if (!config.PLATFORM_MAIL_SPOOL_DIR || !path.isAbsolute(config.PLATFORM_MAIL_SPOOL_DIR)) return 'FAILED';
      await mkdir(config.PLATFORM_MAIL_SPOOL_DIR, { recursive: true, mode: 0o700 });
      const file = path.join(config.PLATFORM_MAIL_SPOOL_DIR, `${Date.now()}-${randomUUID()}.json`);
      await writeFile(file, JSON.stringify({ ...message, at: new Date().toISOString() }), { mode: 0o600, flag: 'wx' });
      return 'SPOOLED';
    }
    if (!config.PLATFORM_SMTP_HOST || !config.PLATFORM_SMTP_FROM_EMAIL) return 'FAILED';
    const smtp = {
      host: config.PLATFORM_SMTP_HOST, port: config.PLATFORM_SMTP_PORT, secure: config.PLATFORM_SMTP_SECURE === 'true',
      username: config.PLATFORM_SMTP_USERNAME ?? null, password: config.PLATFORM_SMTP_PASSWORD ?? null,
      fromName: config.PLATFORM_SMTP_FROM_NAME, fromEmail: config.PLATFORM_SMTP_FROM_EMAIL
    };
    for (let attempt = 1; ; attempt += 1) {
      try {
        await sendSmtpMessage(smtp, message);
        return 'SENT';
      } catch (error) {
        if (!retryable(error) || attempt >= MAX_ATTEMPTS) throw error;
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      }
    }
  } catch (error) {
    // Sin destinatario, credenciales ni texto del servidor en el registro.
    console.error(JSON.stringify({
      level: 'error', event: 'platform_mail.failed', mode: config.PLATFORM_MAIL_MODE,
      stage: error instanceof SmtpError ? error.stage : 'unknown',
      code: error instanceof SmtpError ? error.code ?? null : null
    }));
    return 'FAILED';
  }
}

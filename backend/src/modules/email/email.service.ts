import type { PoolClient } from 'pg';
import type { Request } from 'express';
import { authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { config } from '../../core/config/environment.js';
import {
  decryptMfaSecret,
  encryptMfaSecret
} from '../mfa/mfa-crypto.service.js';
import {
  SmtpError,
  sendSmtpMessage as deliverSmtpMessage,
  verifySmtpConnection,
  type SmtpConfiguration,
  type SmtpMessage
} from '../../shared/smtp-client.js';
import { SmtpTargetRefused, resolveSmtpTarget } from './smtp-target-policy.js';
import * as repository from './email.repository.js';
import {
  smtpLogLine,
  smtpNetworkAdvice,
  smtpPortAdvice
} from './smtp-diagnosis.js';
import { emailEnabledSchema, emailSettingsSchema, emailTestSchema } from './email.schemas.js';

/** Todo envío de una empresa pasa por aquí: conecta solo a un destino permitido. */
async function allowedTarget(configuration: SmtpConfiguration): Promise<SmtpConfiguration> {
  return { ...configuration, connectAddress: await resolveSmtpTarget(configuration.host, configuration.port) };
}

export async function sendSmtpMessage(configuration: SmtpConfiguration, message: SmtpMessage): Promise<void> {
  await deliverSmtpMessage(await allowedTarget(configuration), message);
}

/** Pruebas por hora: una pantalla no puede usarse para sondear la red. */
const SMTP_TESTS_PER_HOUR = 20;

function controlled(status: number, code: string, message: string) {
  return { status, code, message };
}

/**
 * La contraseña SMTP se guarda cifrada con AES-256-GCM, la misma caja fuerte
 * que protege los secretos de MFA. En la base solo queda el texto cifrado
 * junto a su IV y su etiqueta de autenticación.
 */
function encryptPassword(password: string): string {
  const encrypted = encryptMfaSecret(password);
  return [
    encrypted.keyVersion,
    encrypted.iv.toString('base64'),
    encrypted.authTag.toString('base64'),
    encrypted.ciphertext.toString('base64')
  ].join(':');
}

function decryptPassword(secret: string): string {
  const [keyVersion, iv, authTag, ciphertext] = secret.split(':');
  if (!keyVersion || !iv || !authTag || !ciphertext) {
    throw new Error('El secreto SMTP almacenado no tiene el formato esperado.');
  }
  return decryptMfaSecret({
    keyVersion: Number(keyVersion),
    iv: Buffer.from(iv, 'base64'),
    authTag: Buffer.from(authTag, 'base64'),
    ciphertext: Buffer.from(ciphertext, 'base64')
  });
}

/**
 * Mensaje de error apto para mostrar al usuario: dice qué etapa falló sin
 * revelar credenciales, cabeceras ni la respuesta cruda del servidor.
 */
/**
 * Traduce el fallo a algo que se pueda arreglar, sin filtrar credenciales.
 *
 * Se añade el código con el que respondió el servidor cuando lo hay: sin él,
 * "el servidor rechazó las credenciales" no distingue una contraseña mal
 * escrita de una cuenta que exige contraseña de aplicación, y quien
 * configura el correo se queda sin pista.
 */
function sanitizeSmtpError(
  error: unknown,
  target?: { host: string; port: number }
): string {
  if (error instanceof SmtpTargetRefused) return error.message;
  if (!(error instanceof SmtpError)) return 'No se pudo enviar el correo.';

  /*
   * Un fallo de red se explica por su causa, no por la etapa. «Verifica el
   * host y el puerto» es cierto para todos y no ayuda con ninguno: el nombre
   * inexistente, el puerto cerrado y la red que bloquea la salida se arreglan
   * en tres sitios distintos.
   */
  if (target) {
    const network = smtpNetworkAdvice(error.code, target.host, target.port);
    if (network) return network;
  }

  const byStage: Record<string, string> = {
    connect: 'No se pudo conectar con el servidor de correo. Verifica el host y el puerto.',
    greeting: 'El servidor de correo rechazó la conexión.',
    ehlo: 'El servidor de correo no aceptó el saludo inicial.',
    starttls: 'No se pudo establecer una conexión cifrada con el servidor. '
      + 'Revisa si el puerto usa TLS directo (465) o STARTTLS (587).',
    auth: 'El servidor rechazó las credenciales de correo. Si la cuenta tiene '
      + 'verificación en dos pasos, usa una contraseña de aplicación.',
    'mail-from': 'El servidor rechazó la dirección del remitente. Suele exigir '
      + 'que coincida con la cuenta autenticada.',
    'rcpt-to': 'El servidor rechazó la dirección del destinatario.',
    data: 'El servidor no aceptó el envío del mensaje.',
    body: 'El servidor rechazó el contenido del mensaje.',
    socket: 'Se perdió la conexión con el servidor de correo.'
  };
  const base = byStage[error.stage] ?? 'No se pudo enviar el correo.';
  // `SmtpError` compone su mensaje como "El servidor respondió NNN en etapa".
  const code = /respondi\u00f3 (\d{3})/.exec(error.message)?.[1];
  return code ? `${base} (respuesta ${code})` : base;
}

export async function getSettings(req: Request) {
  const auth = authOf(req);
  return repository.emailRepository.withTenant(auth.tenantId, async (client) => {
    const enabled = await repository.emailEnabled(client, auth.tenantId);
    const settings = await repository.settings(client, auth.tenantId);
    return { enabled, settings: settings ?? null };
  });
}

export async function saveSettings(req: Request) {
  const auth = authOf(req);
  const data = emailSettingsSchema.parse(req.body);
  try {
    await resolveSmtpTarget(data.host, data.port, { dns: false });
  } catch (error) {
    if (error instanceof SmtpTargetRefused) throw controlled(422, 'EMAIL_HOST_NOT_ALLOWED', error.message);
    throw error;
  }
  return repository.emailRepository.withTenant(auth.tenantId, async (client) => {
    const previous = await repository.settings(client, auth.tenantId);
    // Sin contraseña nueva se conserva la anterior; la primera vez es
    // obligatoria si el servidor exige usuario.
    if (data.username && !data.password && !previous?.hasPassword) {
      throw controlled(
        422,
        'EMAIL_PASSWORD_REQUIRED',
        'Indica la contraseña del servidor de correo.'
      );
    }
    const saved = await repository.saveSettings(client, {
      tenantId: auth.tenantId,
      host: data.host,
      port: data.port,
      secure: data.secure,
      username: data.username || null,
      passwordSecret: data.password ? encryptPassword(data.password) : null,
      fromName: data.fromName,
      fromEmail: data.fromEmail,
      actorId: auth.userId
    });
    // La auditoría registra el cambio, nunca el secreto.
    await audit(
      client, auth.tenantId, auth.userId, 'EMAIL_SETTINGS_UPDATED',
      'tenant-email-settings', auth.tenantId,
      {
        host: data.host,
        port: data.port,
        secure: data.secure,
        fromEmail: data.fromEmail,
        passwordChanged: Boolean(data.password)
      }
    );
    return { ...saved, settings: await repository.settings(client, auth.tenantId) };
  });
}

/**
 * Prueba de envío. Es lo que convierte una configuración en "verificada"
 * para el checklist de producción: sin una prueba exitosa, el correo
 * habilitado cuenta como pendiente.
 */
export async function testSettings(req: Request) {
  const auth = authOf(req);
  const data = emailTestSchema.parse(req.body);
  const configuration = await repository.emailRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const enabled = await repository.emailEnabled(client, auth.tenantId);
      if (!enabled) {
        throw controlled(
          409,
          'EMAIL_DISABLED',
          'El correo saliente está deshabilitado para esta empresa.'
        );
      }
      const settings = await repository.settingsWithSecret(client, auth.tenantId);
      if (!settings) {
        throw controlled(
          404,
          'EMAIL_SETTINGS_NOT_FOUND',
          'Configura el servidor de correo antes de probarlo.'
        );
      }
      await assertTestBudget(client, auth.tenantId);
      return settings;
    }
  );

  /*
   * El desajuste entre puerto y cifrado se detecta antes de marcar. Es el
   * fallo más común: el 465 habla TLS desde el primer byte, de modo que
   * conectarse en claro se queda esperando un saludo que no llega y, quince
   * segundos después, aparece un «no se pudo conectar» que señala al host y al
   * puerto, que estaban bien.
   */
  const portAdvice = smtpPortAdvice(configuration.port, configuration.secure);

  let ok = false;
  let failure: string | null = portAdvice.mismatch ? portAdvice.message : null;
  try {
    if (portAdvice.mismatch) throw new SmtpError(portAdvice.message, 'connect');
    await sendSmtpMessage(
      {
        host: configuration.host,
        port: configuration.port,
        secure: configuration.secure,
        username: configuration.username,
        password: configuration.passwordSecret
          ? decryptPassword(configuration.passwordSecret)
          : null,
        fromName: configuration.fromName,
        fromEmail: configuration.fromEmail
      },
      {
        to: data.to,
        subject: `${config.APP_DISPLAY_NAME}: prueba de configuración de correo`,
        text: `Este es un mensaje de prueba de ${config.APP_DISPLAY_NAME}.\n\n`
          + 'Si lo recibiste, el servidor de correo de tu empresa quedó '
          + 'configurado correctamente.\n'
      }
    );
    ok = true;
  } catch (error) {
    failure = portAdvice.mismatch
      ? portAdvice.message
      : sanitizeSmtpError(error, configuration);
    /*
     * El detalle técnico va al registro del servidor, no a la pantalla: sin
     * él, una prueba fallida en casa de un cliente no se puede diagnosticar
     * sin tenerlo delante. No se escribe usuario, contraseña ni destinatario.
     */
    console.error(smtpLogLine({
      host: configuration.host,
      port: configuration.port,
      secure: configuration.secure,
      stage: error instanceof SmtpError ? error.stage : undefined,
      code: error instanceof SmtpError ? error.code : undefined
    }));
  }

  // El resultado se guarda pase lo que pase: una prueba fallida deja
  // constancia y mantiene el correo como pendiente en el checklist.
  await repository.emailRepository.withTenant(auth.tenantId, async (client) => {
    await repository.recordTestResult(client, {
      tenantId: auth.tenantId, ok, error: failure
    });
    await audit(
      client, auth.tenantId, auth.userId, 'EMAIL_SETTINGS_TESTED',
      'tenant-email-settings', auth.tenantId,
      { ok, kind: 'SEND', to: maskAddress(data.to), error: failure }
    );
  });

  if (!ok) {
    throw controlled(502, 'EMAIL_TEST_FAILED', failure ?? 'No se pudo enviar el correo.');
  }
  return { ok: true, to: data.to };
}

function maskAddress(value: string): string {
  const [local = '', domain = ''] = value.split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}

async function assertTestBudget(client: PoolClient, tenantId: string): Promise<void> {
  const recent = await client.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM audit_logs
      WHERE tenant_id = $1 AND action = 'EMAIL_SETTINGS_TESTED'
        AND created_at > CURRENT_TIMESTAMP - interval '1 hour'`,
    [tenantId]
  );
  if ((recent.rows[0]?.total ?? 0) >= SMTP_TESTS_PER_HOUR) {
    throw controlled(429, 'EMAIL_TEST_LIMIT', 'Hiciste muchas pruebas seguidas. Inténtalo dentro de una hora.');
  }
}

/** Prueba de conexión: comprueba servidor, cifrado y credenciales sin enviar nada. */
export async function verifySettings(req: Request) {
  const auth = authOf(req);
  const configuration = await repository.emailRepository.withTenant(auth.tenantId, async (client) => {
    const settings = await repository.settingsWithSecret(client, auth.tenantId);
    if (!settings) {
      throw controlled(404, 'EMAIL_SETTINGS_NOT_FOUND', 'Configura el servidor de correo antes de probarlo.');
    }
    await assertTestBudget(client, auth.tenantId);
    return settings;
  });
  const portAdvice = smtpPortAdvice(configuration.port, configuration.secure);
  let failure: string | null = portAdvice.mismatch ? portAdvice.message : null;
  if (!failure) {
    try {
      await verifySmtpConnection(await allowedTarget({
        host: configuration.host,
        port: configuration.port,
        secure: configuration.secure,
        username: configuration.username,
        password: configuration.passwordSecret ? decryptPassword(configuration.passwordSecret) : null,
        fromName: configuration.fromName,
        fromEmail: configuration.fromEmail
      }));
    } catch (error) {
      failure = sanitizeSmtpError(error, configuration);
      console.error(smtpLogLine({
        host: configuration.host,
        port: configuration.port,
        secure: configuration.secure,
        stage: error instanceof SmtpError ? error.stage : undefined,
        code: error instanceof SmtpError ? error.code : undefined
      }));
    }
  }
  await repository.emailRepository.withTenant(auth.tenantId, (client) => audit(
    client, auth.tenantId, auth.userId, 'EMAIL_SETTINGS_TESTED', 'tenant-email-settings', auth.tenantId,
    { ok: !failure, kind: 'CONNECTION', error: failure }
  ));
  if (failure) throw controlled(502, 'EMAIL_TEST_FAILED', failure);
  return { ok: true };
}

/** Encender o apagar el correo saliente de la empresa, con la misma autoridad que su servidor. */
export async function setEnabled(req: Request) {
  const auth = authOf(req);
  const { enabled } = emailEnabledSchema.parse(req.body);
  return repository.emailRepository.withTenant(auth.tenantId, async (client) => {
    const previous = await repository.emailEnabled(client, auth.tenantId);
    await client.query('UPDATE organizations SET email_enabled = $2 WHERE id = $1', [auth.tenantId, enabled]);
    await audit(client, auth.tenantId, auth.userId, 'EMAIL_SETTINGS_UPDATED', 'tenant-email-settings', auth.tenantId,
      { enabledBefore: previous, enabled });
    return { enabled };
  });
}

/**
 * Configuración SMTP lista para enviar un aviso de seguridad, o `null` si la
 * empresa tiene el correo deshabilitado o sin configurar.
 *
 * Solo lee: el envío lo hace el worker de notificaciones **después** del
 * COMMIT de la operación que lo pidió (la intención viaja en el outbox).
 */
export async function securityEmailConfiguration(
  client: PoolClient,
  tenantId: string
): Promise<SmtpConfiguration | null> {
  if (!await repository.emailEnabled(client, tenantId)) return null;
  const configuration = await repository.settingsWithSecret(client, tenantId);
  if (!configuration) return null;
  return {
    host: configuration.host,
    port: configuration.port,
    secure: configuration.secure,
    username: configuration.username,
    password: configuration.passwordSecret
      ? decryptPassword(configuration.passwordSecret)
      : null,
    fromName: configuration.fromName,
    fromEmail: configuration.fromEmail
  };
}

/** ¿La empresa tiene correo saliente habilitado? (para no encolar en vano). */
export async function securityEmailEnabled(client: PoolClient, tenantId: string): Promise<boolean> {
  return repository.emailEnabled(client, tenantId);
}

/** Texto del aviso de contraseña restablecida por un administrador. */
export function passwordResetEmail(name: string): Omit<SmtpMessage, 'to'> {
  return {
    subject: `${config.APP_DISPLAY_NAME}: tu contraseña fue restablecida`,
    text: `Hola ${name}:\n\n`
      + 'Un administrador restableció la contraseña de tu cuenta de '
      + `${config.APP_DISPLAY_NAME} y todas tus sesiones se cerraron.\n\n`
      + 'Si no esperabas este cambio, comunícate de inmediato con el '
      + 'responsable de tu empresa.\n'
  };
}

/** Mensaje de error de envío apto para guardar: sin credenciales ni destinatario. */
export function securityEmailError(error: unknown): string {
  return sanitizeSmtpError(error);
}

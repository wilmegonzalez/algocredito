import { randomBytes } from 'node:crypto';
import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import { config } from '../core/config/environment.js';

/**
 * Cliente SMTP mínimo sobre `node:net`/`node:tls`.
 *
 * La aplicación envía poco correo —seguridad y comprobantes al cliente— así que no
 * justifica una dependencia externa. Implementa lo estrictamente necesario:
 * EHLO, STARTTLS, AUTH LOGIN/PLAIN, MAIL FROM, RCPT TO y DATA.
 *
 * Reglas de seguridad que este cliente respeta:
 *   - TLS obligatorio: o el puerto es implícitamente TLS (465), o se exige
 *     STARTTLS. Nunca se envían credenciales por un canal en claro.
 *   - El certificado se valida siempre; no hay opción de ignorarlo.
 *   - Los errores devueltos jamás incluyen la contraseña ni el usuario.
 */

export interface SmtpConfiguration {
  host: string;
  port: number;
  /** true = TLS implícito desde el saludo (465); false = STARTTLS (587). */
  secure: boolean;
  username?: string | null;
  password?: string | null;
  fromName: string;
  fromEmail: string;
  /**
   * Dirección ya validada a la que conectar. El certificado se sigue comprobando
   * contra `host`; evita que el DNS cambie entre validar y conectar.
   */
  connectAddress?: string;
}

export interface SmtpMessage {
  to: string;
  subject: string;
  text: string;
  /**
   * Alternativa HTML opcional. Si existe, el mensaje viaja como
   * multipart/alternative con la versión de texto primero; el texto sigue
   * siendo obligatorio para clientes que no muestran HTML.
   */
  html?: string;
  /** Adjuntos: el mensaje viaja como multipart/mixed. */
  attachments?: SmtpAttachment[];
}

export interface SmtpAttachment {
  filename: string;
  contentType: string;
  content: Buffer;
}

export class SmtpError extends Error {
  /**
   * Código del sistema cuando el fallo es de red (`ENOTFOUND`,
   * `ECONNREFUSED`, `ETIMEDOUT`, un error de certificado…).
   *
   * Sin él, todo lo que ocurre antes del saludo se resume en «no se pudo
   * conectar», que no distingue un host mal escrito de un puerto cerrado ni
   * de una red que bloquea la salida. No lleva nada sensible: describe lo que
   * pasó con una dirección que la propia empresa escribió.
   */
  readonly code?: string;

  constructor(message: string, readonly stage: string, code?: string) {
    super(message);
    this.name = 'SmtpError';
    this.code = code;
  }
}

const CONNECTION_TIMEOUT_MS = 15_000;
const COMMAND_TIMEOUT_MS = 15_000;

/**
 * Un servidor SMTP puede responder en varias líneas (`250-` continúa,
 * `250 ` cierra). Esta conversación acumula hasta ver la línea final.
 */
class SmtpConversation {
  private buffer = '';
  private pending: {
    resolve: (value: { code: number; lines: string[] }) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  } | null = null;

  constructor(private socket: Socket | TLSSocket) {
    this.attach(socket);
  }

  private attach(socket: Socket | TLSSocket): void {
    // Deliberadamente **sin** `setEncoding`: tras STARTTLS este mismo socket
    // se envuelve en TLS, y un socket en modo texto entrega cadenas ya
    // decodificadas que corrompen el flujo cifrado. Con eso, cualquier
    // servidor en el puerto 587 —Gmail, Office 365, casi todos— fallaba al
    // negociar. Las respuestas SMTP son ASCII, así que se decodifican aquí.
    socket.on('data', (chunk: Buffer | string) => {
      this.buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      this.drain();
    });
    socket.on('error', (error: Error) => {
      this.fail(new SmtpError(error.message, 'socket'));
    });
    socket.on('close', () => {
      this.fail(new SmtpError('El servidor cerró la conexión.', 'socket'));
    });
  }

  /** Deja de escuchar el socket actual, sin cerrarlo. */
  detach(): void {
    this.socket.removeAllListeners('data');
    this.socket.removeAllListeners('error');
    this.socket.removeAllListeners('close');
  }

  /** Reemplaza el socket tras STARTTLS conservando el estado del diálogo. */
  upgrade(socket: TLSSocket): void {
    this.detach();
    this.socket = socket;
    this.buffer = '';
    this.attach(socket);
  }

  private drain(): void {
    if (!this.pending) return;
    const lines = this.buffer.split(/\r?\n/);
    // La última línea final tiene el formato `NNN ` (espacio, no guion).
    const finalIndex = lines.findIndex((line) => /^\d{3} /.test(line));
    if (finalIndex === -1) return;

    const responseLines = lines.slice(0, finalIndex + 1);
    this.buffer = lines.slice(finalIndex + 1).join('\r\n');
    const code = Number(responseLines[finalIndex]!.slice(0, 3));
    const { resolve, timer } = this.pending;
    clearTimeout(timer);
    this.pending = null;
    resolve({ code, lines: responseLines });
  }

  private fail(error: Error): void {
    if (!this.pending) return;
    const { reject, timer } = this.pending;
    clearTimeout(timer);
    this.pending = null;
    reject(error);
  }

  read(stage: string): Promise<{ code: number; lines: string[] }> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail(new SmtpError('El servidor no respondió a tiempo.', stage));
      }, COMMAND_TIMEOUT_MS);
      this.pending = { resolve, reject, timer };
      this.drain();
    });
  }

  async send(
    command: string,
    stage: string,
    expected: number[]
  ): Promise<{ code: number; lines: string[] }> {
    this.socket.write(`${command}\r\n`);
    const response = await this.read(stage);
    if (!expected.includes(response.code)) {
      throw new SmtpError(
        `El servidor respondió ${response.code} en ${stage}.`,
        stage
      );
    }
    return response;
  }

  close(): void {
    try {
      this.socket.write('QUIT\r\n');
      this.socket.end();
    } catch {
      // Cerrar es best-effort: el mensaje ya fue aceptado o rechazado.
    }
    this.socket.destroy();
  }
}

function openSocket(configuration: SmtpConfiguration): Promise<Socket | TLSSocket> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new SmtpError(
        'No se pudo conectar con el servidor.', 'connect', 'ETIMEDOUT'
      ));
    }, CONNECTION_TIMEOUT_MS);

    const onReady = () => {
      clearTimeout(timer);
      socket.removeListener('error', onError);
      resolve(socket);
    };
    const onError = (error: Error) => {
      clearTimeout(timer);
      reject(new SmtpError(
        error.message, 'connect', (error as NodeJS.ErrnoException).code
      ));
    };

    const socket: Socket | TLSSocket = configuration.secure
      ? tlsConnect(
        { host: configuration.connectAddress ?? configuration.host, port: configuration.port, servername: configuration.host },
        onReady
      )
      : netConnect({ host: configuration.connectAddress ?? configuration.host, port: configuration.port }, onReady);
    socket.once('error', onError);
  });
}

function upgradeToTls(
  socket: Socket,
  host: string
): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    const secure = tlsConnect({ socket, servername: host }, () => {
      // `authorized` es falso si el certificado no valida contra las CA del
      // sistema. No se ofrece forma de continuar igualmente.
      if (!secure.authorized) {
        reject(new SmtpError(
          `El certificado del servidor no es válido: ${secure.authorizationError}`,
          'starttls'
        ));
        return;
      }
      resolve(secure);
    });
    secure.once('error', (error: Error) => {
      reject(new SmtpError(error.message, 'starttls'));
    });
  });
}

/** Una cabecera nunca puede contener saltos de línea: evita inyección. */
function headerValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

/**
 * Texto de cabecera fuera de ASCII (tildes, eñes) se codifica según RFC 2047;
 * sin esto algunos servidores lo rechazan o lo muestran corrupto.
 */
function encodedHeaderText(value: string): string {
  const clean = headerValue(value);
  return /^[\x20-\x7e]*$/.test(clean)
    ? clean
    : `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

/**
 * El punto solitario cierra el cuerpo en SMTP, así que una línea del mensaje
 * que empiece con punto debe duplicarlo (RFC 5321 §4.5.2).
 */
function dotStuff(body: string): string {
  return body
    .split(/\r?\n/)
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join('\r\n');
}

/** Base64 en líneas de 76 caracteres (RFC 2045): sin líneas largas ni puntos. */
function base64Lines(value: string | Buffer): string {
  const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : value;
  return (bytes.toString('base64').match(/.{1,76}/g) ?? []).join('\r\n');
}

/** Nombre de adjunto seguro: sin comillas, rutas ni saltos que rompan la cabecera. */
function attachmentFilename(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120) || 'adjunto';
}

/**
 * Exportada para poder probar la construcción del mensaje —aplanado de
 * cabeceras y escape del punto inicial— sin abrir un socket.
 */
export function buildMessage(
  configuration: SmtpConfiguration,
  message: SmtpMessage
): string {
  const headers = [
    `From: ${encodedHeaderText(configuration.fromName)} <${headerValue(configuration.fromEmail)}>`,
    `To: ${headerValue(message.to)}`,
    `Subject: ${encodedHeaderText(message.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    'MIME-Version: 1.0'
  ];
  if (message.attachments?.length) {
    const mixed = `=_mix_${randomBytes(12).toString('hex')}`;
    headers.push(`Content-Type: multipart/mixed; boundary="${mixed}"`);
    const textPart = (type: string, body: string) => [
      `Content-Type: ${type}; charset=utf-8`, 'Content-Transfer-Encoding: base64', '', base64Lines(body)
    ].join('\r\n');
    let content = textPart('text/plain', message.text);
    if (message.html !== undefined) {
      const alternative = `=_alt_${randomBytes(12).toString('hex')}`;
      content = [
        `Content-Type: multipart/alternative; boundary="${alternative}"`, '',
        `--${alternative}`, textPart('text/plain', message.text),
        `--${alternative}`, textPart('text/html', message.html),
        `--${alternative}--`
      ].join('\r\n');
    }
    const parts = [`--${mixed}\r\n${content}`];
    for (const attachment of message.attachments) {
      const filename = attachmentFilename(attachment.filename);
      parts.push([
        `--${mixed}`,
        `Content-Type: ${headerValue(attachment.contentType)}; name="${filename}"`,
        `Content-Disposition: attachment; filename="${filename}"`,
        'Content-Transfer-Encoding: base64', '',
        base64Lines(attachment.content)
      ].join('\r\n'));
    }
    return `${headers.join('\r\n')}\r\n\r\n${parts.join('\r\n')}\r\n--${mixed}--`;
  }
  if (message.html === undefined) {
    headers.push('Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit');
    return `${headers.join('\r\n')}\r\n\r\n${dotStuff(message.text)}`;
  }
  const boundary = `=_alt_${randomBytes(12).toString('hex')}`;
  headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
  const part = (type: string, body: string) => [
    `--${boundary}`, `Content-Type: ${type}; charset=utf-8`, 'Content-Transfer-Encoding: base64', '', base64Lines(body)
  ].join('\r\n');
  return `${headers.join('\r\n')}\r\n\r\n${part('text/plain', message.text)}\r\n${part('text/html', message.html)}\r\n--${boundary}--`;
}

/** Conecta, cifra y autentica. Quien llama cierra la conversación. */
async function openSession(configuration: SmtpConfiguration): Promise<SmtpConversation> {
  const socket = await openSocket(configuration);
  const conversation = new SmtpConversation(socket);
  try {
    const greeting = await conversation.read('greeting');
    if (greeting.code !== 220) {
      throw new SmtpError(
        `El servidor respondió ${greeting.code} al conectar.`, 'greeting'
      );
    }

    const clientName = configuration.fromEmail.split('@')[1] ?? config.APP_SLUG;
    let capabilities = await conversation.send(
      `EHLO ${clientName}`, 'ehlo', [250]
    );

    if (!configuration.secure) {
      const supportsStartTls = capabilities.lines.some(
        (line) => /STARTTLS/i.test(line)
      );
      if (!supportsStartTls) {
        throw new SmtpError(
          `El servidor no admite STARTTLS; ${config.APP_DISPLAY_NAME} no envía correo sin cifrar.`,
          'starttls'
        );
      }
      await conversation.send('STARTTLS', 'starttls', [220]);
      // Se sueltan los escuchas del socket en claro antes de envolverlo:
      // a partir de aquí los bytes son del canal cifrado y no deben
      // llegar al analizador de respuestas del socket anterior.
      conversation.detach();
      const secureSocket = await upgradeToTls(socket as Socket, configuration.host);
      conversation.upgrade(secureSocket);
      // Tras STARTTLS hay que repetir el saludo sobre el canal cifrado.
      capabilities = await conversation.send(`EHLO ${clientName}`, 'ehlo', [250]);
    }

    if (configuration.username && configuration.password) {
      const supportsPlain = capabilities.lines.some((line) => /AUTH[^\r\n]*PLAIN/i.test(line));
      const supportsLogin = capabilities.lines.some((line) => /AUTH[^\r\n]*LOGIN/i.test(line));
      if (supportsPlain) {
        const token = Buffer.from(
          `\0${configuration.username}\0${configuration.password}`, 'utf8'
        ).toString('base64');
        await conversation.send(`AUTH PLAIN ${token}`, 'auth', [235]);
      } else if (supportsLogin) {
        await conversation.send('AUTH LOGIN', 'auth', [334]);
        await conversation.send(
          Buffer.from(configuration.username, 'utf8').toString('base64'),
          'auth', [334]
        );
        await conversation.send(
          Buffer.from(configuration.password, 'utf8').toString('base64'),
          'auth', [235]
        );
      } else {
        throw new SmtpError(
          'El servidor no admite un método de autenticación compatible.', 'auth'
        );
      }
    }
    return conversation;
  } catch (error) {
    conversation.close();
    throw error;
  }
}

/** Prueba de conexión: llega hasta autenticarse y no envía nada. */
export async function verifySmtpConnection(configuration: SmtpConfiguration): Promise<void> {
  const conversation = await openSession(configuration);
  conversation.close();
}

/**
 * Entrega un mensaje. Lanza `SmtpError` con la etapa que falló, sin incluir
 * nunca credenciales en el texto del error.
 */
export async function sendSmtpMessage(
  configuration: SmtpConfiguration,
  message: SmtpMessage
): Promise<void> {
  const conversation = await openSession(configuration);
  try {
    await conversation.send(
      `MAIL FROM:<${configuration.fromEmail}>`, 'mail-from', [250]
    );
    await conversation.send(`RCPT TO:<${message.to}>`, 'rcpt-to', [250, 251]);
    await conversation.send('DATA', 'data', [354]);
    await conversation.send(
      `${buildMessage(configuration, message)}\r\n.`, 'body', [250]
    );
  } finally {
    conversation.close();
  }
}

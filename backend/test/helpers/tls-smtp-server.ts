import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import tls from 'node:tls';

/**
 * Servidor SMTP de pruebas con TLS implícito y certificado efímero.
 *
 * El cliente SMTP valida siempre el certificado (no hay forma de ignorarlo),
 * así que la prueba genera un certificado propio para localhost/127.0.0.1 y lo
 * añade a las CA de este proceso con tls.setDefaultCACertificates. Solo vive
 * en loopback y en memoria: no hay tráfico externo ni cuentas reales.
 */
export interface ReceivedMail {
  from: string;
  to: string[];
  raw: string;
  /** Cuerpo de texto y HTML decodificados (base64 o 8bit). */
  text: string;
  html: string | null;
  subject: string;
}

export interface TlsSmtpServer {
  port: number;
  mails: ReceivedMail[];
  /** Conexiones TCP recibidas, incluidas las que fallan en TLS o el guion rechaza. */
  connections: number;
  /** Respuesta al saludo de las próximas N conexiones (p. ej. `421 ocupado`). */
  failNextGreetings(count: number, reply?: string): void;
  /** Retraso antes del saludo, para comprobar que la API no espera al correo. */
  greetingDelayMs: number;
  waitForMail(count: number, timeoutMs?: number): Promise<ReceivedMail[]>;
  close(): Promise<void>;
}

export function createTestCertificate(commonName = 'localhost'): { key: string; cert: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), 'algocredito-smtp-cert-'));
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-keyout', key, '-out', cert, '-days', '1', '-subj', `/CN=${commonName}`,
    '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' });
  const result = { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') };
  return { ...result, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Confía en el certificado de prueba solo dentro de este proceso. */
export function trustTestCertificate(cert: string): void {
  tls.setDefaultCACertificates([...tls.getCACertificates('default'), cert]);
}

function decodePart(headers: string, body: string): string {
  return /content-transfer-encoding:\s*base64/i.test(headers)
    ? Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8')
    : body;
}

function parseMail(raw: string): Pick<ReceivedMail, 'text' | 'html' | 'subject'> {
  const split = raw.indexOf('\r\n\r\n');
  const headers = raw.slice(0, split);
  const body = raw.slice(split + 4).replace(/^\.\./gm, '.');
  const rawSubject = /^Subject: (.*)$/m.exec(headers)?.[1] ?? '';
  const encoded = /^=\?UTF-8\?B\?(.+)\?=$/.exec(rawSubject);
  const subject = encoded ? Buffer.from(encoded[1]!, 'base64').toString('utf8') : rawSubject;
  const boundary = /boundary="([^"]+)"/.exec(headers)?.[1];
  if (!boundary) return { subject, text: body, html: null };
  const parts = body.split(`--${boundary}`).slice(1, -1).map((part) => {
    const end = part.indexOf('\r\n\r\n');
    return { headers: part.slice(0, end), body: decodePart(part.slice(0, end), part.slice(end + 4)) };
  });
  return {
    subject,
    text: parts.find((part) => /text\/plain/i.test(part.headers))?.body ?? '',
    html: parts.find((part) => /text\/html/i.test(part.headers))?.body ?? null
  };
}

export async function startTlsSmtpServer(credentials: { key: string; cert: string }): Promise<TlsSmtpServer> {
  const mails: ReceivedMail[] = [];
  let pendingFailures: { count: number; reply: string } = { count: 0, reply: '421 Servicio ocupado' };
  let waiters: Array<() => boolean> = [];
  const sockets = new Set<tls.TLSSocket>();
  const state: TlsSmtpServer = {
    port: 0, mails, connections: 0, greetingDelayMs: 0,
    failNextGreetings: (count, reply = '421 Servicio ocupado') => { pendingFailures = { count, reply }; },
    waitForMail: (count, timeoutMs = 10_000) => new Promise((resolve, reject) => {
      const check = () => { if (mails.length >= count) { clearTimeout(timer); resolve(mails); return true; } return false; };
      const timer = setTimeout(() => reject(new Error(`Se esperaban ${count} correos; llegaron ${mails.length}.`)), timeoutMs);
      if (!check()) waiters.push(check);
    }),
    close: () => new Promise((resolve) => { for (const socket of sockets) socket.destroy(); server.close(() => resolve()); })
  };
  const server = tls.createServer({ key: credentials.key, cert: credentials.cert }, (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    socket.setEncoding('utf8');
    if (pendingFailures.count > 0) {
      pendingFailures.count -= 1;
      socket.end(`${pendingFailures.reply}\r\n`);
      return;
    }
    let buffer = '';
    let data: string[] | null = null;
    let from = '';
    const to: string[] = [];
    const reply = (line: string) => socket.write(`${line}\r\n`);
    setTimeout(() => reply('220 smtp.prueba.local ESMTP'), state.greetingDelayMs);
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let index = buffer.indexOf('\r\n');
      while (index !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (data) {
          if (line === '.') {
            const raw = data.join('\r\n');
            mails.push({ from, to: [...to], raw, ...parseMail(raw) });
            data = null;
            reply('250 Aceptado');
            waiters = waiters.filter((waiter) => !waiter());
          } else {
            data.push(line);
          }
        } else {
          const verb = line.split(/[ :]/)[0]!.toUpperCase();
          if (verb === 'EHLO') reply('250-smtp.prueba.local\r\n250 AUTH PLAIN LOGIN');
          else if (verb === 'AUTH') reply('235 Autenticado');
          else if (verb === 'MAIL') { from = line; reply('250 OK'); }
          else if (verb === 'RCPT') { to.push(/<([^>]+)>/.exec(line)?.[1] ?? ''); reply('250 OK'); }
          else if (verb === 'DATA') { data = []; reply('354 Enviar datos'); }
          else if (verb === 'QUIT') { reply('221 Adiós'); socket.end(); }
          else reply('250 OK');
        }
        index = buffer.indexOf('\r\n');
      }
    });
  });
  server.on('connection', () => { state.connections += 1; });
  server.on('tlsClientError', () => undefined);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  state.port = (server.address() as { port: number }).port;
  return state;
}

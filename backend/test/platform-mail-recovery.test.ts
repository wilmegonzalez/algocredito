import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMessage, sendSmtpMessage, verifySmtpConnection } from '../src/shared/smtp-client.js';
import { sendPlatformMail } from '../src/shared/platform-mail.js';
import { minutesUntil, recoveryCompletedMail, recoveryRequestMail } from '../src/modules/auth/password-recovery-mail.js';
import { recoveryLink } from '../src/modules/auth/password-recovery.service.js';
import { createTestCertificate, startTlsSmtpServer, trustTestCertificate } from './helpers/tls-smtp-server.js';

const smtpConfig = {
  host: 'smtp.prueba.local', port: 465, secure: true, username: null, password: null,
  fromName: 'AlgoCrédito', fromEmail: 'seguridad@prueba.local'
};
const TOKEN = 'T'.repeat(43);
const LINK = `https://credito.prueba.local/recuperar-contrasena#token=${TOKEN}`;

test('el correo con HTML viaja como multipart/alternative con texto primero y cabeceras codificadas', () => {
  const raw = buildMessage(smtpConfig, { to: 'persona@prueba.local', subject: 'AlgoCrédito: restablece', text: 'Línea\n.punto', html: '<p>Hola</p>' });
  assert.match(raw, /^Subject: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/m);
  assert.match(raw, /^From: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= <seguridad@prueba\.local>$/m);
  const boundary = /boundary="([^"]+)"/.exec(raw)?.[1];
  assert.ok(boundary);
  assert.ok(raw.indexOf('text/plain') < raw.indexOf('text/html'), 'texto antes que HTML');
  assert.ok(raw.trimEnd().endsWith(`--${boundary}--`));
  // Base64 en líneas cortas: ninguna línea empieza con punto ni supera 998 octetos.
  assert.ok(raw.split('\r\n').every((line) => line.length <= 998 && !line.startsWith('.')));
});

test('sin HTML se conserva el mensaje de texto anterior', () => {
  const raw = buildMessage({ ...smtpConfig, fromName: 'AlgoCredito' }, { to: 'a@prueba.local', subject: 'Aviso', text: 'Hola' });
  assert.match(raw, /^Content-Type: text\/plain; charset=utf-8$/m);
  assert.match(raw, /^Subject: Aviso$/m);
  assert.doesNotMatch(raw, /multipart/);
});

test('las plantillas no filtran datos sensibles y escapan el nombre', () => {
  const mail = recoveryRequestMail({ to: 'p@prueba.local', name: '<script>alert(1)</script> Ana', link: LINK, minutes: 30, initiatedBy: 'SELF' });
  assert.equal(mail.subject, 'AlgoCrédito: restablece tu contraseña');
  assert.ok(mail.text.includes(LINK) && mail.html!.includes(LINK));
  assert.match(mail.text, /vence en 30 minutos/);
  assert.match(mail.text, /verificación en dos pasos/);
  assert.ok(!mail.html!.includes('<script>'));
  assert.ok(mail.html!.includes('&lt;script&gt;'));
  // Sin recursos remotos: el único destino externo es el enlace del titular.
  assert.doesNotMatch(mail.html!, /<img|src=|@import|url\(/i);
  assert.deepEqual([...new Set(mail.html!.match(/https?:\/\/[^"<\s]+/g))], [LINK]);
  assert.match(recoveryRequestMail({ to: 'p@prueba.local', name: 'Ana', link: LINK, minutes: 30, initiatedBy: 'PLATFORM_ADMIN' }).text, /soporte/);
  const done = recoveryCompletedMail({ to: 'p@prueba.local', name: 'Ana' });
  assert.doesNotMatch(done.text + done.html, /token=|contraseña nueva es/i);
  assert.equal(minutesUntil(new Date(Date.now() + 30 * 60_000 + 500).toISOString()), 30);
  assert.equal(minutesUntil(new Date(Date.now() - 1).toISOString()), 1);
});

test('el enlace usa únicamente el primer origen configurado, nunca un Host de la solicitud', () => {
  assert.equal(recoveryLink('https://credito.prueba.local, https://otro.prueba.local', TOKEN), LINK);
  assert.equal(recoveryLink('https://credito.prueba.local/', TOKEN), LINK);
});

test('SMTP de plataforma con TLS verificado: entrega, reintento acotado y fallos sin falso éxito', async (t) => {
  const certificate = createTestCertificate();
  const untrusted = createTestCertificate();
  trustTestCertificate(certificate.cert);
  const server = await startTlsSmtpServer(certificate);
  const impostor = await startTlsSmtpServer(untrusted);
  const names = ['PLATFORM_MAIL_MODE', 'PLATFORM_SMTP_HOST', 'PLATFORM_SMTP_PORT', 'PLATFORM_SMTP_SECURE', 'PLATFORM_SMTP_FROM_EMAIL'];
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const configure = (port: number) => Object.assign(process.env, {
    PLATFORM_MAIL_MODE: 'smtp', PLATFORM_SMTP_HOST: 'localhost', PLATFORM_SMTP_PORT: String(port),
    PLATFORM_SMTP_SECURE: 'true', PLATFORM_SMTP_FROM_EMAIL: 'seguridad@prueba.local'
  });
  t.after(async () => {
    for (const name of names) { if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name]; }
    await server.close(); await impostor.close(); certificate.cleanup(); untrusted.cleanup();
  });
  const message = recoveryRequestMail({ to: 'persona@prueba.local', name: 'Ana', link: LINK, minutes: 30, initiatedBy: 'SELF' });

  configure(server.port);
  assert.equal(await sendPlatformMail(message), 'SENT');
  const [mail] = await server.waitForMail(1);
  assert.deepEqual(mail!.to, ['persona@prueba.local']);
  assert.equal(mail!.subject, message.subject);
  assert.ok(mail!.text.includes(LINK) && mail!.html?.includes(LINK));

  // Un saludo rechazado es seguro de repetir una vez: el servidor aún no aceptó nada.
  const before = server.connections;
  server.failNextGreetings(1);
  assert.equal(await sendPlatformMail(message), 'SENT');
  assert.equal(server.connections - before, 2);
  assert.equal(server.mails.length, 2);

  // Si persiste, se informa FAILED sin más intentos que el límite.
  const again = server.connections;
  server.failNextGreetings(5);
  assert.equal(await sendPlatformMail(message), 'FAILED');
  assert.equal(server.connections - again, 2);
  assert.equal(server.mails.length, 2);
  server.failNextGreetings(0);

  // Certificado no confiable: nunca se entrega ni se reintenta.
  configure(impostor.port);
  assert.equal(await sendPlatformMail(message), 'FAILED');
  assert.equal(impostor.mails.length, 0);
  assert.equal(impostor.connections, 1);

  // Servidor inexistente.
  configure(1);
  assert.equal(await sendPlatformMail(message), 'FAILED');
});

test('un PDF adjunto llega íntegro por una conexión SMTP con TLS verificado', async (t) => {
  const certificate = createTestCertificate('smtp-adjunto');
  trustTestCertificate(certificate.cert);
  const server = await startTlsSmtpServer(certificate);
  t.after(async () => { await server.close(); certificate.cleanup(); });
  // Mayor que un bloque de socket y con todos los bytes posibles.
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(300_000, Buffer.from(Array.from({ length: 256 }, (_, i) => i)))]);
  await sendSmtpMessage(
    { host: 'localhost', port: server.port, secure: true, username: null, password: null, fromName: 'Empresa', fromEmail: 'avisos@prueba.local' },
    { to: 'cliente@prueba.local', subject: 'Comprobante de pago', text: 'Hola: va adjunto.', html: '<p>Hola</p>',
      attachments: [{ filename: 'REC-2026-000001.pdf', contentType: 'application/pdf', content: pdf }] }
  );
  const [mail] = await server.waitForMail(1);
  assert.deepEqual(mail!.to, ['cliente@prueba.local']);
  assert.match(mail!.raw, /filename="REC-2026-000001\.pdf"/);
  const encoded = /Content-Disposition: attachment[^]*?\r\n\r\n([A-Za-z0-9+/=\r\n]+)\r\n--/.exec(mail!.raw)?.[1];
  assert.ok(encoded);
  assert.deepEqual(Buffer.from(encoded.replace(/\r\n/g, ''), 'base64'), pdf);
});

test('probar la conexión llega hasta el servidor con TLS y no envía nada', async (t) => {
  // Sujetos distintos: con varios CA del mismo nombre, OpenSSL elige uno al azar.
  const certificate = createTestCertificate('smtp-conexion');
  const untrusted = createTestCertificate('smtp-impostor');
  trustTestCertificate(certificate.cert);
  const server = await startTlsSmtpServer(certificate);
  const impostor = await startTlsSmtpServer(untrusted);
  t.after(async () => { await server.close(); await impostor.close(); certificate.cleanup(); untrusted.cleanup(); });
  const target = { host: 'localhost', secure: true, username: null, password: null, fromName: 'Empresa', fromEmail: 'avisos@prueba.local' };
  await verifySmtpConnection({ ...target, port: server.port });
  assert.equal(server.connections, 1);
  assert.equal(server.mails.length, 0);
  await assert.rejects(verifySmtpConnection({ ...target, port: impostor.port }));
  // La dirección validada se usa para conectar y el certificado se comprueba contra el nombre.
  await verifySmtpConnection({ ...target, port: server.port, connectAddress: '127.0.0.1' });
  assert.equal(server.mails.length, 0);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import test from 'node:test';
import {
  SmtpError,
  buildMessage,
  sendSmtpMessage
} from '../src/shared/smtp-client.js';
import { emailSettingsSchema, emailTestSchema } from '../src/modules/email/email.schemas.js';

const root = new URL('../', import.meta.url);
const source = (path: string) => readFileSync(new URL(path, root), 'utf8');

/**
 * Servidor SMTP de prueba: habla el diálogo mínimo sin TLS para poder
 * ejercitar el cliente. Devuelve lo que recibió para comprobar el mensaje.
 */
function fakeSmtpServer(
  script: (command: string) => string | null
): Promise<{ server: Server; port: number; received: string[] }> {
  const received: string[] = [];
  return new Promise((resolve) => {
    const server = createServer((socket) => {
      socket.setEncoding('utf8');
      // El cliente destruye el socket al terminar; el reset es esperado.
      socket.on('error', () => undefined);
      socket.write('220 prueba.local ESMTP\r\n');
      let inData = false;
      let buffer = '';
      socket.on('data', (chunk: string) => {
        buffer += chunk;
        let index = buffer.indexOf('\r\n');
        while (index !== -1) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          received.push(line);
          if (inData) {
            if (line === '.') {
              inData = false;
              socket.write('250 OK\r\n');
            }
          } else {
            const reply = script(line);
            if (line.toUpperCase() === 'DATA') inData = true;
            if (reply) socket.write(reply);
          }
          index = buffer.indexOf('\r\n');
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({ server, port, received });
    });
  });
}

/** Servidor que anuncia STARTTLS y responde correctamente a todo lo demás. */
const permissiveScript = (command: string): string | null => {
  const verb = command.split(' ')[0]?.toUpperCase();
  switch (verb) {
    case 'EHLO': return '250-prueba.local\r\n250-STARTTLS\r\n250 AUTH PLAIN LOGIN\r\n';
    case 'MAIL': return '250 OK\r\n';
    case 'RCPT': return '250 OK\r\n';
    case 'DATA': return '354 Enviar datos\r\n';
    case 'QUIT': return '221 Adiós\r\n';
    default: return '250 OK\r\n';
  }
};

test('the SMTP client refuses to send credentials over an unencrypted channel', async () => {
  // Este servidor NO anuncia STARTTLS: el cliente debe negarse a continuar.
  const noTls = await fakeSmtpServer((command) => {
    const verb = command.split(' ')[0]?.toUpperCase();
    if (verb === 'EHLO') return '250-prueba.local\r\n250 AUTH PLAIN\r\n';
    return '250 OK\r\n';
  });
  try {
    await assert.rejects(
      sendSmtpMessage(
        {
          host: '127.0.0.1',
          port: noTls.port,
          secure: false,
          username: 'usuario',
          password: 'secreto-que-no-debe-viajar',
          fromName: 'AlgoCredito',
          fromEmail: 'no-reply@financiera.do'
        },
        { to: 'destino@financiera.do', subject: 'Prueba', text: 'Hola' }
      ),
      (error: unknown) => error instanceof SmtpError && error.stage === 'starttls'
    );
    // El secreto nunca llegó al servidor.
    assert.ok(
      !noTls.received.some((line) => line.includes('secreto-que-no-debe-viajar')),
      'la contraseña nunca debe enviarse sin cifrado'
    );
    assert.ok(
      !noTls.received.some((line) => line.startsWith('AUTH')),
      'no se intenta autenticar sin canal cifrado'
    );
  } finally {
    noTls.server.close();
  }
});

test('the SMTP client builds a well-formed message and escapes the body', () => {
  const message = buildMessage(
    {
      host: 'smtp.financiera.do',
      port: 587,
      secure: false,
      username: null,
      password: null,
      fromName: 'AlgoCredito',
      fromEmail: 'no-reply@financiera.do'
    },
    {
      to: 'destino@financiera.do',
      // Un asunto con salto de línea intentaría inyectar cabeceras.
      subject: 'Aviso\r\nBcc: atacante@ejemplo.com',
      text: '.linea que empieza con punto\nsegunda linea'
    }
  );

  assert.match(message, /^From: AlgoCredito <no-reply@financiera\.do>$/m);
  assert.match(message, /^To: destino@financiera\.do$/m);
  // La inyección de cabeceras queda aplanada en una sola línea.
  assert.match(message, /^Subject: Aviso Bcc: atacante@ejemplo\.com$/m);
  assert.ok(
    !/^Bcc:/m.test(message),
    'un asunto con saltos de línea no puede añadir cabeceras'
  );
  // El punto inicial se duplica para no cerrar el cuerpo antes de tiempo.
  assert.match(message, /^\.\.linea que empieza con punto$/m);
  assert.match(message, /^Content-Type: text\/plain; charset=utf-8$/m);
});

test('the SMTP client always demands an encrypted channel, even without credentials', async () => {
  // AlgoCredito envía avisos de seguridad: nunca por un canal en claro,
  // tenga o no credenciales que proteger.
  const noTls = await fakeSmtpServer((command) => {
    const verb = command.split(' ')[0]?.toUpperCase();
    if (verb === 'EHLO') return '250 prueba.local\r\n';
    return '250 OK\r\n';
  });
  try {
    await assert.rejects(
      sendSmtpMessage(
        {
          host: '127.0.0.1',
          port: noTls.port,
          secure: false,
          username: null,
          password: null,
          fromName: 'AlgoCredito',
          fromEmail: 'no-reply@financiera.do'
        },
        { to: 'destino@financiera.do', subject: 'Prueba', text: 'Hola' }
      ),
      (error: unknown) => error instanceof SmtpError && error.stage === 'starttls'
    );
    // El mensaje nunca se llegó a entregar.
    assert.ok(
      !noTls.received.some((line) => line.startsWith('MAIL FROM')),
      'sin cifrado no se inicia la entrega'
    );
  } finally {
    noTls.server.close();
  }
});

test('the SMTP client reports the failing stage without leaking credentials', async () => {
  // Un servidor que rechaza el saludo: el error nombra la etapa, no el
  // contenido de la respuesta ni credencial alguna.
  const rejecting = await fakeSmtpServer(() => '500 Comando desconocido\r\n');
  try {
    await assert.rejects(
      sendSmtpMessage(
        {
          host: '127.0.0.1',
          port: rejecting.port,
          secure: false,
          username: 'usuario',
          password: 'secreto-que-no-debe-viajar',
          fromName: 'AlgoCredito',
          fromEmail: 'no-reply@financiera.do'
        },
        { to: 'destino@financiera.do', subject: 'Prueba', text: 'Hola' }
      ),
      (error: unknown) => error instanceof SmtpError
        && error.stage === 'ehlo'
        && !error.message.includes('secreto-que-no-debe-viajar')
    );
    assert.ok(
      !rejecting.received.some((line) => line.includes('secreto-que-no-debe-viajar')),
      'la contraseña nunca sale del proceso'
    );
  } finally {
    rejecting.server.close();
  }
});

test('email settings validate the server and never echo the password back', () => {
  const valid = emailSettingsSchema.safeParse({
    host: 'smtp.financiera.do',
    port: 587,
    secure: false,
    username: 'no-reply@financiera.do',
    password: 'clave-del-servidor',
    fromName: 'Financiera RD',
    fromEmail: 'no-reply@financiera.do'
  });
  assert.equal(valid.success, true);

  // Sin contraseña se conserva la guardada: el campo es opcional.
  const withoutPassword = emailSettingsSchema.safeParse({
    host: 'smtp.financiera.do',
    port: 587,
    secure: false,
    username: 'no-reply@financiera.do',
    fromName: 'Financiera RD',
    fromEmail: 'no-reply@financiera.do'
  });
  assert.equal(withoutPassword.success, true);

  assert.equal(
    emailSettingsSchema.safeParse({
      host: 'smtp.financiera.do', port: 70000, secure: false,
      fromName: 'X', fromEmail: 'no-reply@financiera.do'
    }).success,
    false,
    'un puerto fuera de rango se rechaza'
  );
  assert.equal(
    emailSettingsSchema.safeParse({
      host: 'smtp.financiera.do', port: 587, secure: false,
      fromName: 'X', fromEmail: 'no-es-un-correo'
    }).success,
    false,
    'el remitente debe ser un correo válido'
  );
  assert.equal(emailTestSchema.safeParse({ to: 'destino@financiera.do' }).success, true);
  assert.equal(emailTestSchema.safeParse({ to: 'roto' }).success, false);

  // La consulta que alimenta al frontend nunca selecciona el secreto.
  const repository = source('src/modules/email/email.repository.ts');
  const listing = repository.slice(
    repository.indexOf('export async function settings('),
    repository.indexOf('export async function settingsWithSecret(')
  );
  assert.doesNotMatch(listing, /password_secret AS/);
  assert.match(listing, /password_secret IS NOT NULL AS "hasPassword"/);
});

test('email is optional: disabled means no connection attempt and no queue', () => {
  const service = source('src/modules/email/email.service.ts');
  const repository = source('src/modules/email/email.repository.ts');

  // Con el correo apagado no hay configuración que enviar ni intención que
  // encolar: no se toca la red.
  assert.match(
    service,
    /if \(!await repository\.emailEnabled\(client, tenantId\)\) return null;/
  );
  const users = source('src/modules/users/users.service.ts');
  assert.match(users, /if \(await securityEmailEnabled\(client, auth\.tenantId\)\)/);
  // El servicio de correo no envía ni reintenta por su cuenta: el envío lo
  // hace el worker después del COMMIT (auditoría 13.1), con los intentos del
  // outbox, y un fallo de SMTP ya no puede tumbar la operación que lo pidió.
  assert.doesNotMatch(service, /setTimeout|setInterval/);
  const worker = source('src/modules/notifications/notification-worker.service.ts');
  assert.match(worker, /aggregate_type = 'security_email'[\s\S]*attempts < 8/);

  // El secreto se guarda cifrado, nunca en claro.
  assert.match(service, /encryptMfaSecret/);
  assert.match(service, /decryptMfaSecret/);
  assert.doesNotMatch(repository, /password_secret = \$[0-9]+ *--? *plain/i);

  // Los errores mostrados al usuario se sanitizan por etapa.
  assert.match(service, /function sanitizeSmtpError/);
  assert.match(service, /El servidor rechazó las credenciales de correo\./);

  // Guardar la configuración invalida la prueba anterior.
  assert.match(repository, /last_test_ok = NULL/);

  // Una prueba fallida se registra y mantiene el correo como pendiente.
  assert.match(service, /recordTestResult/);
});

test('email endpoints require organization permissions and are wired', () => {
  const routes = source('src/modules/email/email.routes.ts');
  const api = source('src/modules/api.routes.ts');

  assert.match(routes, /\/email\/settings/);
  assert.match(routes, /\/email\/settings\/test/);
  assert.match(routes, /allowPermission\('organization\.manage'\)/);
  assert.match(api, /apiRouter\.use\(emailRouter\)/);

  // El aviso de restablecimiento de contraseña se guarda como intención en el
  // outbox dentro de la transacción (auditoría 13.1) y lo envía el worker
  // después del COMMIT; el texto vive en el servicio de correo.
  const users = source('src/modules/users/users.service.ts');
  assert.match(users, /aggregateType: 'security_email'/);
  assert.doesNotMatch(users, /sendSmtpMessage|sendSecurityEmail/);
  const service = source('src/modules/email/email.service.ts');
  assert.match(service, /tu contraseña fue restablecida/);
  const worker = source('src/modules/notifications/notification-worker.service.ts');
  assert.match(worker, /export async function processSecurityEmails/);
});

test('los adjuntos viajan como multipart/mixed sin romper el texto ni las cabeceras', () => {
  const pdf = Buffer.from('%PDF-1.4 contenido de prueba');
  const raw = buildMessage(
    { host: 'smtp.example.test', port: 587, secure: false, fromName: 'Empresa', fromEmail: 'avisos@example.test' },
    {
      to: 'cliente@example.test',
      subject: 'Comprobante',
      text: 'Hola: tu comprobante va adjunto.',
      html: '<p>Hola</p>',
      attachments: [{ filename: 'REC "1"\r\nX-Inyectada: si.pdf', contentType: 'application/pdf', content: pdf }]
    }
  );
  const [head] = raw.split('\r\n\r\n');
  assert.match(head!, /Content-Type: multipart\/mixed; boundary="/);
  assert.equal(/^X-Inyectada/m.test(raw), false);
  assert.match(raw, /multipart\/alternative/);
  assert.match(raw, /Content-Disposition: attachment; filename="REC_1_X-Inyectada_si\.pdf"/);
  assert.ok(raw.includes(pdf.toString('base64')));
  assert.ok(raw.includes(Buffer.from('Hola: tu comprobante va adjunto.').toString('base64')));
  assert.ok(raw.trimEnd().endsWith('--'));
});

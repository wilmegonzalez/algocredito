import assert from 'node:assert/strict';
import test from 'node:test';
import {
  smtpLogLine,
  smtpNetworkAdvice,
  smtpPortAdvice
} from '../src/modules/email/smtp-diagnosis.js';

/*
 * «No se pudo conectar con el servidor. Verifica el host y el puerto» es
 * verdad para media docena de fallos que se arreglan en sitios distintos.
 */

test('el 465 sin cifrado se avisa antes de esperar quince segundos', () => {
  const aviso = smtpPortAdvice(465, false);
  assert.equal(aviso.mismatch, true);
  assert.match(aviso.message, /465/);
  assert.match(aviso.message, /587/);
});

test('el 587 con TLS directo también se avisa', () => {
  const aviso = smtpPortAdvice(587, true);
  assert.equal(aviso.mismatch, true);
  assert.match(aviso.message, /STARTTLS/);
});

test('las combinaciones correctas no molestan', () => {
  assert.equal(smtpPortAdvice(465, true).mismatch, false);
  assert.equal(smtpPortAdvice(587, false).mismatch, false);
  assert.equal(smtpPortAdvice(25, false).mismatch, false);
  // Un puerto propio de la empresa no se juzga: no hay regla que aplicarle.
  assert.equal(smtpPortAdvice(10_025, true).mismatch, false);
  assert.equal(smtpPortAdvice(10_025, false).mismatch, false);
});

test('cada fallo de red dice qué revisar, no «el host y el puerto»', () => {
  const noExiste = smtpNetworkAdvice('ENOTFOUND', 'smtp.malescrito.com', 587);
  assert.match(noExiste, /No existe/);
  assert.match(noExiste, /smtp\.malescrito\.com/);

  const rechazada = smtpNetworkAdvice('ECONNREFUSED', 'smtp.empresa.do', 2020);
  assert.match(rechazada, /rechazó la conexión/);
  assert.match(rechazada, /2020/);

  const sinRespuesta = smtpNetworkAdvice('ETIMEDOUT', 'smtp.empresa.do', 465);
  assert.match(sinRespuesta, /quince segundos/);

  const certificado = smtpNetworkAdvice(
    'ERR_TLS_CERT_ALTNAME_INVALID', 'smtp.empresa.do', 465
  );
  assert.match(certificado, /certificado/);
});

/*
 * Comprobado contra Gmail: 587 con «cifrada desde inicio» marcada falla en
 * 176 ms con `ERR_SSL_WRONG_VERSION_NUMBER`, porque el saludo en claro del
 * servidor se lee como un registro TLS roto. El mensaje viejo decía «verifica
 * el host y el puerto», y los dos estaban bien.
 */
test('hablar TLS a un puerto STARTTLS se explica por lo que es', () => {
  const aviso = smtpNetworkAdvice(
    'ERR_SSL_WRONG_VERSION_NUMBER', 'smtp.gmail.com', 587
  );
  assert.match(aviso, /Conexión cifrada desde inicio/);
  assert.match(aviso, /STARTTLS/);
  assert.match(aviso, /465/);
  // Otro puerto propio de la empresa recibe la misma explicación.
  assert.match(
    smtpNetworkAdvice('EPROTO', 'correo.empresa.do', 2525),
    /no habla cifrado desde el primer byte/
  );
});

test('lo que no es de red se deja al mensaje por etapa', () => {
  // Sin código —un rechazo del servidor ya con conversación abierta— no hay
  // consejo de red que dar: el mensaje de la etapa explica mejor qué pasó.
  assert.equal(smtpNetworkAdvice(undefined, 'smtp.empresa.do', 587), '');
  assert.equal(smtpNetworkAdvice('EPERM', 'smtp.empresa.do', 587), '');
});

/*
 * El registro del servidor es lo único que permite diagnosticar una prueba
 * fallida en casa de un cliente. No puede llevar credenciales.
 */
test('el registro lleva host, puerto, etapa y código; nunca credenciales', () => {
  const linea = smtpLogLine({
    host: 'smtp.empresa.do', port: 587, secure: false,
    stage: 'connect', code: 'ETIMEDOUT'
  });
  assert.match(linea, /smtp\.empresa\.do:587/);
  assert.match(linea, /STARTTLS/);
  assert.match(linea, /connect/);
  assert.match(linea, /ETIMEDOUT/);
  assert.doesNotMatch(linea, /contrase|password|usuario|@/i);
});

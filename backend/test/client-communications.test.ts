import assert from 'node:assert/strict';
import test from 'node:test';
import { COMMUNICATION_EVENTS, EVENT_AUDIT_ACTIONS, communicationEvent } from '../src/modules/communications/communications.catalog.js';
import {
  formatAmount, formatLocalDate, maskAccount, maskEmail, renderTemplate, templateProblems, usableEmail
} from '../src/modules/communications/communications.templates.js';
import { SmtpTargetRefused, isInternalAddress, resolveSmtpTarget } from '../src/modules/email/smtp-target-policy.js';

const receipt = communicationEvent('PAYMENT_RECEIPT')!;

test('los textos predeterminados solo usan variables de su evento', () => {
  for (const event of COMMUNICATION_EVENTS) {
    assert.deepEqual(templateProblems(event, event.defaultSubject, event.defaultBody), [], event.code);
    if (event.code !== 'INSTALLMENT_REMINDER') assert.ok(EVENT_AUDIT_ACTIONS[event.code]?.length, event.code);
  }
});

test('una plantilla no admite HTML, variables ajenas ni encabezados inyectados', () => {
  for (const [subject, body] of [
    ['Hola', '<script>alert(1)</script>'], ['Hola', '<a href="x">y</a>'], ['Hola', '{{apiKey}}'],
    ['Hola {{clientName', 'ok'], ['Hola\r\nBcc: otro@x.y', 'ok'], ['', 'ok'], ['ok', ' '], ['ok', 'nulo\u0000']
  ] as const) {
    assert.ok(templateProblems(receipt, subject, body).length > 0, `${subject} / ${body}`);
  }
  assert.deepEqual(templateProblems(receipt, 'Recibo {{reference}}', '2 < 3 y {{ clientName }}'), []);
});

test('al componer se escapa HTML, no se expande dos veces y el asunto queda en una línea', () => {
  const out = renderTemplate('Hola {{clientName}}', 'Hola {{clientName}}\n\nFin', { clientName: '<i>{{amount}}</i>\r\nBcc: x', amount: 'DOP 1' }, 'Inst & Cía');
  assert.equal(/[\r\n]/.test(out.subject), false);
  assert.ok(out.text.includes('{{amount}}'));
  assert.equal(out.html.includes('<i>'), false);
  assert.ok(out.html.includes('Inst &amp; Cía'));
});

test('direcciones, máscaras y formatos', () => {
  assert.equal(usableEmail(' ana@correo.do '), 'ana@correo.do');
  for (const bad of [null, '', '[ANONIMIZADO]', 'ana@correo', 'a b@correo.do', 'ana@correo.do>\r\nRCPT TO:<x@y.z']) {
    assert.equal(usableEmail(bad), null, String(bad));
  }
  assert.equal(maskEmail('ana@correo.do'), 'a***@correo.do');
  assert.equal(maskAccount('AHO-2026-000123'), '****0123');
  assert.equal(formatAmount('DOP', '1250.5'), 'DOP 1,250.50');
  assert.equal(formatAmount(undefined, 1), '—');
  assert.equal(formatLocalDate('2026-11-03'), '03/11/2026');
});

test('SSRF: en producción no se conecta a redes internas, metadatos ni puertos ajenos', async () => {
  const production = { production: true, allowedPrivateHosts: [] as string[] };
  for (const address of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.16.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fe80::1', 'fc00::1', '::ffff:127.0.0.1', 'nada']) {
    assert.equal(isInternalAddress(address), true, address);
  }
  assert.equal(isInternalAddress('8.8.8.8'), false);
  const refused = (host: string, port = 587, options = {}) => assert.rejects(resolveSmtpTarget(host, port, { ...production, ...options }), SmtpTargetRefused, host);
  for (const host of ['127.0.0.1', '169.254.169.254', '[::1]', 'localhost', 'correo.local', 'db.internal', 'intranet']) await refused(host);
  await refused('smtp.proveedor.com', 5432);
  // Un nombre público que resuelve a una IP interna (rebinding).
  await refused('smtp.proveedor.com', 587, { resolver: async () => ['10.0.0.5'] });
  await refused('smtp.proveedor.com', 587, { resolver: async () => ['8.8.8.8', '169.254.169.254'] });
  await refused('no-existe.proveedor.com', 587, { resolver: async () => { throw new Error('ENOTFOUND'); } });
  assert.equal(await resolveSmtpTarget('smtp.proveedor.com', 587, { ...production, resolver: async () => ['8.8.8.8'] }), '8.8.8.8', 'conecta a la IP validada');
  assert.equal(await resolveSmtpTarget('smtp.proveedor.com', 587, { ...production, dns: false }), undefined);
  assert.equal(await resolveSmtpTarget('correo.local', 25, { production: true, allowedPrivateHosts: ['correo.local'] }), undefined, 'lista explícita de la instalación');
  assert.equal(await resolveSmtpTarget('127.0.0.1', 2525, { production: false }), undefined, 'desarrollo');
});

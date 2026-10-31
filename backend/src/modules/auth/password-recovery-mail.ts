import type { SmtpMessage } from '../../shared/smtp-client.js';

/**
 * Plantillas del correo de recuperación de contraseña (texto y HTML).
 *
 * Solo contienen el nombre del titular y el enlace de un uso; nunca la
 * contraseña, el correo de otra persona ni datos de la empresa. El HTML no
 * carga imágenes, fuentes ni recursos externos: un rastreador de apertura o
 * un recurso remoto podría filtrar el enlace a terceros.
 */
const BRAND = 'AlgoCrédito';

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]!);
}

/** Minutos restantes, redondeados hacia abajo y nunca menos de uno. */
export function minutesUntil(expiresAt: string, now = Date.now()): number {
  return Math.max(1, Math.floor((new Date(expiresAt).getTime() - now) / 60_000));
}

function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:#eef6f1;font-family:Arial,Helvetica,sans-serif;color:#17352a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef6f1;padding:24px 12px">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:1px solid #d3e7da;border-radius:16px">
<tr><td style="padding:28px 32px 8px;font-size:17px;font-weight:bold;color:#17352a">${BRAND}</td></tr>
<tr><td style="padding:8px 32px 28px;font-size:15px;line-height:1.6">${body}</td></tr>
</table>
<p style="max-width:520px;margin:16px auto 0;font-size:12px;line-height:1.5;color:#5d7268">
Mensaje automático de seguridad de ${BRAND}. No respondas a este correo.</p>
</td></tr></table></body></html>`;
}

export function recoveryRequestMail(input: {
  to: string;
  name: string;
  link: string;
  minutes: number;
  initiatedBy: 'SELF' | 'PLATFORM_ADMIN';
}): SmtpMessage {
  const origin = input.initiatedBy === 'PLATFORM_ADMIN'
    ? `El equipo de soporte de ${BRAND} inició, a tu solicitud, el restablecimiento de tu contraseña.`
    : 'Recibimos una solicitud para restablecer la contraseña de tu cuenta.';
  const validity = `El enlace vence en ${input.minutes} minutos y solo puede usarse una vez.`;
  const warning = `Nadie de ${BRAND} te pedirá tu contraseña ni este enlace. Si no lo solicitaste, ignora este mensaje: `
    + 'tu contraseña actual seguirá vigente.';
  const mfa = 'Si tu cuenta usa verificación en dos pasos, la seguirás necesitando para ingresar.';
  const text = `Hola ${input.name}:\n\n${origin}\nAbre este enlace para elegir una contraseña nueva. ${validity}\n\n`
    + `${input.link}\n\n${mfa}\n\n${warning}\n`;
  const html = layout('Restablece tu contraseña', `
<p style="margin:0 0 12px">Hola ${escapeHtml(input.name)}:</p>
<p style="margin:0 0 12px">${escapeHtml(origin)}</p>
<p style="margin:0 0 20px">${escapeHtml(validity)}</p>
<p style="margin:0 0 20px"><a href="${escapeHtml(input.link)}" rel="noreferrer noopener"
 style="display:inline-block;padding:12px 22px;border-radius:10px;background:#1f7a4d;color:#ffffff;font-weight:bold;text-decoration:none">Elegir contraseña nueva</a></p>
<p style="margin:0 0 6px;font-size:13px;color:#5d7268">Si el botón no funciona, copia esta dirección en tu navegador:</p>
<p style="margin:0 0 20px;font-size:13px;word-break:break-all"><a href="${escapeHtml(input.link)}" rel="noreferrer noopener" style="color:#1f7a4d">${escapeHtml(input.link)}</a></p>
<p style="margin:0 0 12px;font-size:13px">${escapeHtml(mfa)}</p>
<p style="margin:0;font-size:13px;color:#5d7268">${escapeHtml(warning)}</p>`);
  return { to: input.to, subject: `${BRAND}: restablece tu contraseña`, text, html };
}

export function recoveryCompletedMail(input: { to: string; name: string }): SmtpMessage {
  const done = 'Tu contraseña se cambió con un enlace de recuperación y se cerraron todas tus sesiones abiertas.';
  const action = 'Si no fuiste tú, comunícate de inmediato con el responsable de tu empresa.';
  const text = `Hola ${input.name}:\n\n${done}\n${action}\n`;
  const html = layout('Tu contraseña fue cambiada', `
<p style="margin:0 0 12px">Hola ${escapeHtml(input.name)}:</p>
<p style="margin:0 0 12px">${escapeHtml(done)}</p>
<p style="margin:0">${escapeHtml(action)}</p>`);
  return { to: input.to, subject: `${BRAND}: tu contraseña fue cambiada`, text, html };
}

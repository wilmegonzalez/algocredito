import { escapeHtml } from '../receipts/receipt-html.renderer.js';
import { TEMPLATE_VARIABLE_LABELS, type CommunicationEventDefinition, type TemplateVariable } from './communications.catalog.js';

const PLACEHOLDER = /\{\{\s*([A-Za-z]+)\s*\}\}/g;

export interface TemplateProblem { field: 'subject' | 'body'; message: string }

/**
 * Una plantilla es texto con variables de la lista del evento: nada de HTML ni
 * de expresiones. El contenido nunca se interpreta: se escapa al componer el
 * correo, y una variable sustituida no se vuelve a expandir.
 */
export function templateProblems(event: CommunicationEventDefinition, subject: string, body: string): TemplateProblem[] {
  const problems: TemplateProblem[] = [];
  const check = (field: 'subject' | 'body', text: string) => {
    if (/<[a-z!/][^>]*>/i.test(text)) problems.push({ field, message: 'No se admite HTML: escribe solo texto.' });
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) problems.push({ field, message: 'Hay caracteres no permitidos.' });
    const leftovers = text.replace(PLACEHOLDER, '');
    if (/\{\{|\}\}/.test(leftovers)) problems.push({ field, message: 'Hay una variable mal escrita: usa {{nombre}}.' });
    for (const match of text.matchAll(PLACEHOLDER)) {
      if (!event.variables.includes(match[1] as TemplateVariable)) {
        problems.push({ field, message: `{{${match[1]}}} no está disponible para este aviso.` });
      }
    }
  };
  check('subject', subject);
  check('body', body);
  if (/[\r\n]/.test(subject)) problems.push({ field: 'subject', message: 'El asunto debe ocupar una sola línea.' });
  if (!subject.trim()) problems.push({ field: 'subject', message: 'Escribe el asunto.' });
  if (!body.trim()) problems.push({ field: 'body', message: 'Escribe el contenido.' });
  return problems;
}

export type TemplateValues = Partial<Record<TemplateVariable, string>>;

function fill(text: string, values: TemplateValues): string {
  // Una sola pasada: un nombre que contenga {{...}} se queda como texto.
  return text.replace(PLACEHOLDER, (_all, name: string) => values[name as TemplateVariable] ?? '—');
}

export function renderTemplate(subject: string, body: string, values: TemplateValues, institutionName: string) {
  const renderedBody = fill(body, values);
  const footer = `${institutionName}. Este es un mensaje automático.`;
  return {
    subject: fill(subject, values).replace(/[\r\n]+/g, ' ').trim().slice(0, 240),
    text: `${renderedBody}\n\n${footer}\n`,
    html: '<!doctype html><html lang="es"><body style="font-family:Arial,sans-serif;color:#21302a;line-height:1.5">'
      + renderedBody.split(/\n{2,}/).map((part) => `<p>${escapeHtml(part).replace(/\n/g, '<br>')}</p>`).join('')
      + `<p style="color:#68786f;font-size:12px">${escapeHtml(footer)}</p></body></html>`
  };
}

export const SAMPLE_VALUES: Required<TemplateValues> = {
  clientName: 'María Pérez', institutionName: 'Tu institución', amount: 'DOP 1,250.50', date: '03/11/2026',
  reference: 'REC-2026-000123', loanNumber: 'PRE-2026-000045', accountNumber: '****4821', dueDate: '10/11/2026',
  balanceAfter: 'DOP 8,749.50'
};

export { TEMPLATE_VARIABLE_LABELS };

/** Validación mínima: nunca llega a SMTP una dirección con espacios o ángulos. */
export function usableEmail(value: string | null | undefined): string | null {
  const clean = value?.trim() ?? '';
  return /^[^\s<>"',;@]+@[^\s<>"',;@]+\.[^\s<>"',;@]+$/.test(clean) && clean.length <= 254 ? clean : null;
}

/** `ana@correo.do` → `a***@correo.do`: se guarda y se muestra solo esto. */
export function maskEmail(value: string): string {
  const [local = '', domain = ''] = value.split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}

export function maskAccount(value: string | null | undefined): string {
  return value ? `****${value.slice(-4)}` : '—';
}

export function formatAmount(currency: unknown, amount: unknown): string {
  const value = Number(amount);
  if (typeof currency !== 'string' || !Number.isFinite(value)) return '—';
  return `${currency} ${value.toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatLocalDate(value: unknown): string {
  const [year, month, day] = String(value ?? '').slice(0, 10).split('-');
  return year && month && day ? `${day}/${month}/${year}` : '—';
}

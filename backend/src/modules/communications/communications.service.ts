import type { PoolClient } from 'pg';
import type { Request } from 'express';
import { z } from 'zod';
import { communicationsRepository as repository } from './communications.repository.js';
import { grantsPermission } from '../../core/security/permissions.js';
import { assignedPortfolioOnly, authOf, receiptForAuthorizedPayment, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { securityEmailEnabled } from '../email/email.service.js';
import * as emailRepository from '../email/email.repository.js';
import {
  COMMUNICATION_EVENTS,
  DEFAULT_REMINDER_DAYS,
  TEMPLATE_VARIABLE_LABELS,
  communicationEvent
} from './communications.catalog.js';
import {
  SAMPLE_VALUES,
  maskEmail,
  renderTemplate,
  templateProblems,
  usableEmail
} from './communications.templates.js';
import { MAX_ATTEMPTS, insertCommunication, manualDedupKey } from './communications.worker.js';
import { clientNameSql } from '../../shared/client-display-name.js';

/** Envíos manuales de una misma operación en 24 horas. */
export const MANUAL_SEND_LIMIT = 5;

function controlled(status: number, code: string, message: string) {
  return { status, code, message };
}

const ruleSchema = z.object({
  enabled: z.boolean(),
  reminderDays: z.coerce.number().int().min(0).max(60).nullable().optional(),
  subjectTemplate: z.string().max(200).nullable().optional(),
  bodyTemplate: z.string().max(4000).nullable().optional(),
  expectedVersion: z.coerce.number().int().min(0)
}).strict();

const previewSchema = z.object({ subject: z.string().max(200), body: z.string().max(4000) }).strict();

const historySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(10).max(100).default(25),
  status: z.enum(['PENDING', 'PROCESSING', 'RETRYING', 'ACCEPTED', 'FAILED', 'NO_RECIPIENT', 'OPTED_OUT', 'NOT_CONFIGURED', 'SKIPPED']).optional(),
  eventCode: z.string().regex(/^[A-Z_]{3,40}$/).optional(),
  clientId: z.string().guid('Invalid uuid').optional()
}).strict();

const preferenceSchema = z.object({
  emailOptOut: z.boolean(),
  reason: z.string().trim().max(300).optional()
}).strict();

export async function settings(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, async (client) => {
    const rows = await client.query(
      `SELECT event_code AS "eventCode", enabled, reminder_days AS "reminderDays", subject_template AS "subjectTemplate",
              body_template AS "bodyTemplate", version, updated_at AS "updatedAt"
         FROM client_communication_rules WHERE tenant_id = $1`,
      [auth.tenantId]
    );
    const byCode = new Map(rows.rows.map((row) => [row.eventCode, row]));
    const smtp = await emailRepository.settings(client, auth.tenantId);
    const outboundEmailEnabled = await securityEmailEnabled(client, auth.tenantId);
    return {
      outbound: {
        enabled: outboundEmailEnabled,
        configured: Boolean(smtp),
        lastTestOk: smtp?.lastTestOk ?? null,
        ready: outboundEmailEnabled && Boolean(smtp)
      },
      variables: TEMPLATE_VARIABLE_LABELS,
      events: COMMUNICATION_EVENTS.map((event) => {
        const rule = byCode.get(event.code);
        return {
          code: event.code, group: event.group, label: event.label, description: event.description,
          variables: event.variables, attachesReceipt: Boolean(event.attachesReceipt),
          supportsReminderDays: Boolean(event.supportsReminderDays),
          defaultSubject: event.defaultSubject, defaultBody: event.defaultBody,
          enabled: rule?.enabled ?? Boolean(event.defaultEnabled),
          reminderDays: event.supportsReminderDays ? (rule?.reminderDays ?? DEFAULT_REMINDER_DAYS) : null,
          subjectTemplate: rule?.subjectTemplate ?? null,
          bodyTemplate: rule?.bodyTemplate ?? null,
          version: rule?.version ?? 0,
          updatedAt: rule?.updatedAt ?? null
        };
      })
    };
  });
}

export async function saveRule(req: Request) {
  const auth = authOf(req);
  const event = communicationEvent(String(req.params.eventCode));
  if (!event) throw controlled(404, 'COMMUNICATION_EVENT_NOT_FOUND', 'Ese aviso no existe.');
  const data = ruleSchema.parse(req.body);
  const subject = data.subjectTemplate?.trim() ? data.subjectTemplate.trim() : null;
  const body = data.bodyTemplate?.trim() ? data.bodyTemplate.trim() : null;
  const problems = templateProblems(event, subject ?? event.defaultSubject, body ?? event.defaultBody);
  if (problems.length) throw controlled(422, 'COMMUNICATION_TEMPLATE_INVALID', problems[0]!.message);
  return repository.withTenant(auth.tenantId, async (client) => {
    const previous = (await client.query(
      `SELECT enabled, version, reminder_days AS "reminderDays" FROM client_communication_rules
        WHERE tenant_id = $1 AND event_code = $2 FOR UPDATE`,
      [auth.tenantId, event.code]
    )).rows[0];
    if ((previous?.version ?? 0) !== data.expectedVersion) {
      throw controlled(409, 'COMMUNICATION_RULE_STALE', 'Otra persona cambió este aviso. Recarga la página e inténtalo de nuevo.');
    }
    const days = event.supportsReminderDays ? (data.reminderDays ?? DEFAULT_REMINDER_DAYS) : null;
    const saved = (await client.query(
      `INSERT INTO client_communication_rules AS rule
         (tenant_id,event_code,enabled,enabled_since,scan_cursor,reminder_days,subject_template,body_template,updated_by)
       VALUES ($1,$2,$3,CASE WHEN $3 THEN CURRENT_TIMESTAMP END,CASE WHEN $3 THEN CURRENT_TIMESTAMP END,$4,$5,$6,$7)
       ON CONFLICT (tenant_id,event_code) DO UPDATE SET
         enabled = EXCLUDED.enabled,
         -- Reactivar empieza de nuevo: lo ocurrido mientras estuvo apagado no se envía.
         enabled_since = CASE WHEN EXCLUDED.enabled AND NOT rule.enabled THEN CURRENT_TIMESTAMP WHEN EXCLUDED.enabled THEN rule.enabled_since ELSE rule.enabled_since END,
         scan_cursor = CASE WHEN EXCLUDED.enabled AND NOT rule.enabled THEN CURRENT_TIMESTAMP ELSE rule.scan_cursor END,
         reminder_days = EXCLUDED.reminder_days,
         subject_template = EXCLUDED.subject_template,
         body_template = EXCLUDED.body_template,
         updated_by = EXCLUDED.updated_by,
         updated_at = CURRENT_TIMESTAMP,
         version = rule.version + 1
       RETURNING enabled, version`,
      [auth.tenantId, event.code, data.enabled, days, subject, body, auth.userId]
    )).rows[0];
    await audit(client, auth.tenantId, auth.userId, 'CLIENT_COMMUNICATION_RULE_UPDATED', 'organization', auth.tenantId, {
      eventCode: event.code, enabledBefore: previous?.enabled ?? null, enabled: data.enabled,
      reminderDays: days, customSubject: Boolean(subject), customBody: Boolean(body)
    });
    return { eventCode: event.code, ...saved };
  });
}

export function preview(req: Request) {
  const event = communicationEvent(String(req.params.eventCode));
  if (!event) throw controlled(404, 'COMMUNICATION_EVENT_NOT_FOUND', 'Ese aviso no existe.');
  const data = previewSchema.parse(req.body);
  const problems = templateProblems(event, data.subject, data.body);
  if (problems.length) return { problems, subject: null, text: null };
  const rendered = renderTemplate(data.subject, data.body, SAMPLE_VALUES, SAMPLE_VALUES.institutionName);
  return { problems: [], subject: rendered.subject, text: rendered.text };
}

export async function history(req: Request) {
  const auth = authOf(req);
  const query = historySchema.parse(req.query);
  const canSeeClients = grantsPermission(auth.permissions, 'clients.view');
  const assignedOnly = assignedPortfolioOnly(req);
  return repository.withTenant(auth.tenantId, async (client) => {
    const where = `item.tenant_id = $1
        AND ($2::text IS NULL OR item.status = $2)
        AND ($3::text IS NULL OR item.event_code = $3)
        AND ($4::uuid IS NULL OR item.client_id = $4)
        AND ($5::boolean = false OR customer.assigned_to = $6)`;
    const params = [auth.tenantId, query.status ?? null, query.eventCode ?? null, query.clientId ?? null, assignedOnly, auth.userId];
    const from = `FROM client_communications item LEFT JOIN clients customer ON customer.tenant_id = item.tenant_id AND customer.id = item.client_id`;
    const rows = await client.query(
      `SELECT item.id, item.event_code AS "eventCode", item.status, item.attempts, item.last_error AS "reason",
              item.recipient_masked AS recipient, item.trigger_kind AS trigger, item.entity_type AS "entityType",
              item.client_id AS "clientId", item.created_at AS "createdAt", item.accepted_at AS "acceptedAt",
              CASE WHEN $7::boolean THEN ${clientNameSql('customer')} END AS "clientName"
         ${from} WHERE ${where}
        ORDER BY item.created_at DESC, item.id DESC LIMIT $8 OFFSET $9`,
      [...params, canSeeClients, query.limit, (query.page - 1) * query.limit]
    );
    const counts = await client.query<{ status: string; total: number }>(
      `SELECT item.status, count(*)::int AS total ${from}
        WHERE item.tenant_id = $1 AND ($2::boolean = false OR customer.assigned_to = $3) GROUP BY item.status`,
      [auth.tenantId, assignedOnly, auth.userId]
    );
    const total = await client.query<{ total: number }>(`SELECT count(*)::int AS total ${from} WHERE ${where}`, params);
    return {
      items: rows.rows.map((row) => ({
        ...row,
        label: communicationEvent(row.eventCode)?.label ?? row.eventCode,
        canResend: isResendable(row.status) && Boolean(communicationEvent(row.eventCode))
      })),
      summary: Object.fromEntries(counts.rows.map((row) => [row.status, row.total])),
      pagination: { page: query.page, limit: query.limit, total: total.rows[0]?.total ?? 0 }
    };
  });
}

function isResendable(status: string): boolean {
  return !['PENDING', 'PROCESSING', 'RETRYING'].includes(status);
}

/** Nuevo envío de una comunicación, siempre por decisión de una persona. */
async function requestManual(
  client: PoolClient,
  tenantId: string,
  actorUserId: string,
  source: { eventCode: string; entityType: string; entityId: string; clientId: string | null; branchId: string | null; payload: Record<string, unknown> }
): Promise<void> {
  if (source.eventCode === 'PAYMENT_VOIDED') {
    throw controlled(409, 'COMMUNICATION_NOT_RESENDABLE', 'El aviso de anulación se envía solo una vez.');
  }
  if (source.eventCode === 'INSTALLMENT_REMINDER') {
    throw controlled(409, 'COMMUNICATION_NOT_RESENDABLE', 'Un recordatorio no se reenvía: el siguiente saldrá en su fecha.');
  }
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 186))`,
    [`client-communication:${tenantId}:${source.entityType}:${source.entityId}`]);
  const person = source.clientId ? (await client.query<{ email: string | null; optOut: boolean | null }>(
    `SELECT customer.email, preference.email_opt_out AS "optOut" FROM clients customer
       LEFT JOIN client_communication_preferences preference ON preference.tenant_id = customer.tenant_id AND preference.client_id = customer.id
      WHERE customer.tenant_id = $1 AND customer.id = $2`, [tenantId, source.clientId]
  )).rows[0] : undefined;
  const to = usableEmail(person?.email);
  if (!to) throw controlled(409, 'CLIENT_EMAIL_MISSING', 'El cliente no tiene correo registrado. Agrégalo en su ficha para enviarle el comprobante.');
  if (person?.optOut) throw controlled(409, 'CLIENT_EMAIL_OPTED_OUT', 'El cliente pidió no recibir correos.');
  if (!await securityEmailEnabled(client, tenantId)) {
    throw controlled(409, 'OUTBOUND_EMAIL_DISABLED', 'Activa el correo saliente de la empresa para enviar comprobantes.');
  }
  const busy = await client.query(
    `SELECT 1 FROM client_communications WHERE tenant_id=$1 AND entity_type=$2 AND entity_id=$3
       AND status IN ('PENDING','PROCESSING','RETRYING') AND event_code=$4 LIMIT 1`,
    [tenantId, source.entityType, source.entityId, source.eventCode]
  );
  if (busy.rowCount) throw controlled(409, 'CLIENT_EMAIL_IN_PROGRESS', 'Este correo ya está en camino.');
  const recent = await client.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM client_communications WHERE tenant_id=$1 AND entity_type=$2 AND entity_id=$3
       AND trigger_kind='MANUAL' AND created_at > CURRENT_TIMESTAMP - interval '24 hours'`,
    [tenantId, source.entityType, source.entityId]
  );
  if ((recent.rows[0]?.total ?? 0) >= MANUAL_SEND_LIMIT) {
    throw controlled(429, 'CLIENT_EMAIL_LIMIT', 'Ya se envió varias veces hoy. Inténtalo mañana o comunícate con el cliente.');
  }
  await insertCommunication(client, tenantId, source.eventCode, {
    entityType: source.entityType, entityId: source.entityId, clientId: source.clientId, branchId: source.branchId,
    payload: source.payload, dedupKey: manualDedupKey(source.eventCode, source.entityId)
  }, { manualBy: actorUserId });
  await audit(client, tenantId, actorUserId, 'CLIENT_COMMUNICATION_RESEND_REQUESTED',
    source.entityType === 'payment' ? 'payment' : 'client-communication', source.entityId,
    { eventCode: source.eventCode, recipient: maskEmail(to) });
}

export async function resend(req: Request) {
  const auth = authOf(req);
  const id = uuid.parse(req.params.id);
  const assignedOnly = assignedPortfolioOnly(req);
  await repository.withTenant(auth.tenantId, async (client) => {
    const row = (await client.query(
      `SELECT item.event_code AS "eventCode", item.entity_type AS "entityType", item.entity_id AS "entityId",
              item.client_id AS "clientId", item.branch_id AS "branchId", item.payload, item.status
         FROM client_communications item LEFT JOIN clients customer ON customer.tenant_id=item.tenant_id AND customer.id=item.client_id
        WHERE item.tenant_id=$1 AND item.id=$2 AND ($3::boolean=false OR customer.assigned_to=$4)`,
      [auth.tenantId, id, assignedOnly, auth.userId]
    )).rows[0];
    if (!row) throw controlled(404, 'COMMUNICATION_NOT_FOUND', 'Esa comunicación no existe o está fuera de tu alcance.');
    if (row.entityType === 'payment') await assertPaymentNotVoided(client, auth.tenantId, row.entityId);
    await requestManual(client, auth.tenantId, auth.userId, row);
  });
  return { ok: true };
}

async function assertPaymentNotVoided(client: PoolClient, tenantId: string, paymentId: string): Promise<void> {
  const voided = await client.query(`SELECT 1 FROM payments WHERE tenant_id=$1 AND id=$2 AND status::text='VOIDED'`, [tenantId, paymentId]);
  if (voided.rowCount) throw controlled(409, 'PAYMENT_VOIDED', 'El comprobante de un pago anulado no se envía.');
}

export type ReceiptEmailState = 'NONE' | 'QUEUED' | 'RETRYING' | 'SENT' | 'FAILED' | 'NO_RECIPIENT' | 'OPTED_OUT' | 'NOT_SENT';

async function receiptStatusOf(client: PoolClient, tenantId: string, paymentId: string) {
  const latest = (await client.query<{ status: string; reason: string | null; recipient: string | null; acceptedAt: string | null }>(
    `SELECT status, last_error AS reason, recipient_masked AS recipient, accepted_at AS "acceptedAt"
       FROM client_communications
      WHERE tenant_id=$1 AND entity_type='payment' AND entity_id=$2 AND event_code IN ('PAYMENT_RECEIPT','AUTODEBIT_SUCCESS')
      ORDER BY created_at DESC, id DESC LIMIT 1`, [tenantId, paymentId]
  )).rows[0];
  const sent = (await client.query<{ acceptedAt: string; recipient: string | null }>(
    `SELECT accepted_at AS "acceptedAt", recipient_masked AS recipient FROM client_communications
      WHERE tenant_id=$1 AND entity_type='payment' AND entity_id=$2 AND status='ACCEPTED' AND event_code<>'PAYMENT_VOIDED'
      ORDER BY accepted_at DESC LIMIT 1`, [tenantId, paymentId]
  )).rows[0];
  const context = (await client.query<{ status: string; email: string | null; optOut: boolean | null }>(
    `SELECT payment.status::text AS status, customer.email, preference.email_opt_out AS "optOut"
       FROM payments payment
       JOIN loans loan ON loan.tenant_id=payment.tenant_id AND loan.id=payment.loan_id
       JOIN clients customer ON customer.tenant_id=loan.tenant_id AND customer.id=loan.client_id
       LEFT JOIN client_communication_preferences preference ON preference.tenant_id=customer.tenant_id AND preference.client_id=customer.id
      WHERE payment.tenant_id=$1 AND payment.id=$2`, [tenantId, paymentId]
  )).rows[0];
  const rule = await client.query(`SELECT 1 FROM client_communication_rules WHERE tenant_id=$1 AND event_code='PAYMENT_RECEIPT' AND enabled`, [tenantId]);
  const map: Record<string, ReceiptEmailState> = {
    PENDING: 'QUEUED', PROCESSING: 'QUEUED', RETRYING: 'RETRYING', ACCEPTED: 'SENT', FAILED: 'FAILED',
    NO_RECIPIENT: 'NO_RECIPIENT', OPTED_OUT: 'OPTED_OUT', NOT_CONFIGURED: 'NOT_SENT', SKIPPED: 'NOT_SENT'
  };
  const state: ReceiptEmailState = latest ? (map[latest.status] ?? 'NOT_SENT') : 'NONE';
  const to = usableEmail(context?.email);
  const outboundEmailEnabled = await securityEmailEnabled(client, tenantId);
  return {
    state,
    reason: state === 'SENT' ? null : latest?.reason ?? null,
    recipient: sent?.recipient ?? (to ? maskEmail(to) : null),
    sentAt: sent?.acceptedAt ?? null,
    hasEmail: Boolean(to),
    automaticEnabled: Boolean(rule.rowCount),
    outboundEmailEnabled,
    canSend: Boolean(to) && !context?.optOut && outboundEmailEnabled && context?.status !== 'VOIDED'
      && state !== 'QUEUED' && state !== 'RETRYING'
  };
}

const NOT_FOUND = controlled(404, 'RECEIPT_NOT_FOUND', 'Recibo no encontrado o fuera de tu cartera autorizada.');

export async function receiptEmailStatus(req: Request) {
  const paymentId = uuid.parse(req.params.id);
  if (!await receiptForAuthorizedPayment(req, paymentId)) throw NOT_FOUND;
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, (client) => receiptStatusOf(client, auth.tenantId, paymentId));
}

export async function sendReceiptEmail(req: Request) {
  const paymentId = uuid.parse(req.params.id);
  if (!await receiptForAuthorizedPayment(req, paymentId)) throw NOT_FOUND;
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, async (client) => {
    await assertPaymentNotVoided(client, auth.tenantId, paymentId);
    const owner = (await client.query<{ clientId: string; branchId: string | null }>(
      `SELECT loan.client_id AS "clientId", loan.servicing_branch_id AS "branchId"
         FROM payments payment JOIN loans loan ON loan.tenant_id=payment.tenant_id AND loan.id=payment.loan_id
        WHERE payment.tenant_id=$1 AND payment.id=$2`, [auth.tenantId, paymentId]
    )).rows[0];
    if (!owner) throw NOT_FOUND;
    await requestManual(client, auth.tenantId, auth.userId, {
      eventCode: 'PAYMENT_RECEIPT', entityType: 'payment', entityId: paymentId, ...owner, payload: {}
    });
    return receiptStatusOf(client, auth.tenantId, paymentId);
  });
}

async function visibleClient(req: Request, client: PoolClient, clientId: string) {
  const auth = authOf(req);
  const row = (await client.query<{ email: string | null }>(
    `SELECT email FROM clients WHERE tenant_id=$1 AND id=$2 AND ($3::boolean=false OR assigned_to=$4)`,
    [auth.tenantId, clientId, assignedPortfolioOnly(req), auth.userId]
  )).rows[0];
  if (!row) throw controlled(404, 'CLIENT_NOT_FOUND', 'Cliente no encontrado.');
  return row;
}

export async function clientPreference(req: Request) {
  const auth = authOf(req);
  const clientId = uuid.parse(req.params.clientId);
  return repository.withTenant(auth.tenantId, async (client) => {
    const person = await visibleClient(req, client, clientId);
    const row = (await client.query<{ emailOptOut: boolean; updatedAt: string }>(
      `SELECT email_opt_out AS "emailOptOut", updated_at AS "updatedAt" FROM client_communication_preferences WHERE tenant_id=$1 AND client_id=$2`,
      [auth.tenantId, clientId]
    )).rows[0];
    return { hasEmail: Boolean(usableEmail(person.email)), hasInvalidEmail: Boolean(person.email?.trim()) && !usableEmail(person.email), emailOptOut: row?.emailOptOut ?? false, updatedAt: row?.updatedAt ?? null };
  });
}

export async function saveClientPreference(req: Request) {
  const auth = authOf(req);
  const clientId = uuid.parse(req.params.clientId);
  const data = preferenceSchema.parse(req.body);
  return repository.withTenant(auth.tenantId, async (client) => {
    await visibleClient(req, client, clientId);
    await client.query(
      `INSERT INTO client_communication_preferences(tenant_id,client_id,email_opt_out,reason,updated_by)
       VALUES($1,$2,$3,$4,$5)
       ON CONFLICT (tenant_id,client_id) DO UPDATE SET email_opt_out=EXCLUDED.email_opt_out, reason=EXCLUDED.reason,
         updated_by=EXCLUDED.updated_by, updated_at=CURRENT_TIMESTAMP`,
      [auth.tenantId, clientId, data.emailOptOut, data.reason || null, auth.userId]
    );
    await audit(client, auth.tenantId, auth.userId, 'CLIENT_COMMUNICATION_PREFERENCE_UPDATED', 'client', clientId, { emailOptOut: data.emailOptOut });
    return { emailOptOut: data.emailOptOut };
  });
}

export { MAX_ATTEMPTS };

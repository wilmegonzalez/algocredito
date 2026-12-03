import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { communicationsRepository as repository } from './communications.repository.js';
import { applyReceiptBranding } from '../../shared/http/request-helpers.js';
import { SmtpError, type SmtpConfiguration, type SmtpMessage } from '../../shared/smtp-client.js';
import { AUTODEBIT_EXECUTOR_ID } from '../../shared/system-actors.js';
import { LIVE_LOAN_STATUSES_SQL } from '../../shared/loan-status.js';
import { annotateWorkerContext, workersAreStopping } from '../../shared/worker-lifecycle.js';
import { securityEmailConfiguration, securityEmailError, sendSmtpMessage } from '../email/email.service.js';
import type { ReceiptSnapshot } from '../receipts/receipt-document.js';
import { createReceiptPdf } from '../receipts/receipt-pdf.service.js';
import {
  COMMUNICATION_EVENTS,
  DEFAULT_REMINDER_DAYS,
  EVENT_AUDIT_ACTIONS,
  communicationEvent,
  type CommunicationEventCode
} from './communications.catalog.js';
import {
  formatAmount,
  formatLocalDate,
  maskAccount,
  maskEmail,
  renderTemplate,
  usableEmail,
  type TemplateValues
} from './communications.templates.js';
import { clientNameSql } from '../../shared/client-display-name.js';

/**
 * Comunicaciones a clientes, después del COMMIT.
 *
 * 1. Encolar: lee la auditoría de las operaciones ya confirmadas, que se escribe
 *    en su misma transacción. Así el correo nunca toca la transacción financiera:
 *    no la confirma, no la revierte, no la repite ni la bloquea. Una operación
 *    revertida no deja auditoría y por tanto no produce correo.
 * 2. Enviar: reclama con `SKIP LOCKED`, lee correo y comprobante en una
 *    transacción corta y envía fuera de toda transacción, hasta 8 intentos.
 *
 * `dedup_key` impide duplicar por reintentos, solapes o dos workers. Es «al menos
 * una vez»: si el proceso cae entre aceptar y cerrar, el reclamo vence y el correo
 * puede repetirse. `ACCEPTED` significa que el servidor SMTP lo aceptó, no que el
 * cliente lo recibió ni lo leyó.
 */
let schemaWarningShown = false;
export const MAX_ATTEMPTS = 8;
const CLAIM_SECONDS = 300;
/** Lo escrito justo antes de avanzar el cursor puede confirmarse después. */
const SCAN_OVERLAP_MINUTES = 10;
const SCAN_BATCH = 200;
const REMINDER_BATCH = 200;
/** Freno ante un envío masivo accidental: lo demás espera, no se pierde. */
export const HOURLY_SEND_LIMIT = 500;

export interface CommunicationTransport {
  send(configuration: SmtpConfiguration, message: SmtpMessage): Promise<void>;
}

const NOTES = {
  noRecipient: 'El cliente no tiene correo registrado; no se enviará notificación.',
  optedOut: 'El cliente pidió no recibir correos.',
  notConfigured: 'El correo saliente está apagado o sin configurar.',
  noReceipt: 'La operación no tiene comprobante.',
  voided: 'El pago se anuló antes de enviar el comprobante.',
  notNotified: 'El cliente no había recibido el comprobante de este pago.',
  waiting: 'En espera del comprobante en curso.',
  noContext: 'La operación ya no está disponible.',
  reminderStale: 'La cuota ya no está pendiente.'
};

interface AuditRow {
  id: string;
  action: string;
  actor: string;
  entityId: string;
  metadata: Record<string, any>;
}

interface Planned {
  entityType: string;
  entityId: string;
  dedupKey: string;
  clientId: string | null;
  branchId: string | null;
  payload: Record<string, unknown>;
}

async function paymentOwner(client: PoolClient, tenantId: string, paymentId: string) {
  return (await client.query<{ clientId: string; branchId: string | null }>(
    `SELECT loan.client_id AS "clientId", loan.servicing_branch_id AS "branchId"
       FROM payments payment
       JOIN loans loan ON loan.tenant_id = payment.tenant_id AND loan.id = payment.loan_id
      WHERE payment.tenant_id = $1 AND payment.id = $2`,
    [tenantId, paymentId]
  )).rows[0] ?? null;
}

async function accountOwner(client: PoolClient, tenantId: string, accountId: string) {
  return (await client.query<{ clientId: string; branchId: string | null; accountNumber: string | null }>(
    `SELECT holder.client_id AS "clientId", account.branch_id AS "branchId", account.account_number AS "accountNumber"
       FROM customer_accounts account
       JOIN customer_account_parties holder
         ON holder.tenant_id = account.tenant_id AND holder.account_id = account.id
        AND holder.role = 'PRIMARY_HOLDER' AND holder.valid_until IS NULL
      WHERE account.tenant_id = $1 AND account.id = $2`,
    [tenantId, accountId]
  )).rows[0] ?? null;
}

/** Decide qué comunicación corresponde a un hecho auditado, o ninguna. */
async function plan(client: PoolClient, tenantId: string, code: CommunicationEventCode, log: AuditRow): Promise<Planned | null> {
  const m = log.metadata ?? {};
  if (code === 'PAYMENT_RECEIPT' || code === 'PAYMENT_VOIDED') {
    // El cobro por débito automático ya tiene su propio aviso: un correo por pago.
    if (code === 'PAYMENT_RECEIPT' && log.actor === AUTODEBIT_EXECUTOR_ID) return null;
    const owner = await paymentOwner(client, tenantId, log.entityId);
    return owner && {
      entityType: 'payment', entityId: log.entityId, ...owner, payload: {},
      dedupKey: `${code === 'PAYMENT_VOIDED' ? 'payment-voided' : 'payment-receipt'}:${log.entityId}`
    };
  }
  if (code === 'AUTODEBIT_SUCCESS') {
    if (typeof m.paymentId !== 'string') return null;
    const owner = await paymentOwner(client, tenantId, m.paymentId);
    return owner && { entityType: 'payment', entityId: m.paymentId, ...owner, payload: {}, dedupKey: `payment-receipt:${m.paymentId}` };
  }
  const account = await accountOwner(client, tenantId, log.entityId);
  if (!account) return null;
  const base = { clientId: account.clientId, branchId: account.branchId };
  const accountNumber = maskAccount(account.accountNumber);
  if (code === 'AUTODEBIT_FAILED') {
    // Cada reintento no es un aviso: solo cuando se agotaron.
    if (m.status !== 'FAILED' || typeof m.executionId !== 'string') return null;
    return {
      ...base, entityType: 'autodebit-execution', entityId: m.executionId, dedupKey: `autodebit-failed:${m.executionId}`,
      payload: { accountNumber, dueDate: m.obligationDueDate ?? null, loanId: m.loanId ?? null }
    };
  }
  if (code === 'ACCOUNT_ACTIVATED') {
    return { ...base, entityType: 'customer-account', entityId: log.entityId, dedupKey: `account-activated:${log.entityId}`, payload: { accountNumber } };
  }
  const movement = { amount: m.amount, currency: m.currency, reference: m.voucherNumber, accountNumber };
  if (code === 'ACCOUNT_DEPOSIT' && typeof m.depositId === 'string') {
    return { ...base, entityType: 'account-deposit', entityId: m.depositId, dedupKey: `account-deposit:${m.depositId}`, payload: movement };
  }
  if (code === 'ACCOUNT_DEPOSIT' && typeof m.bankDepositId === 'string') {
    return { ...base, entityType: 'account-bank-deposit', entityId: m.bankDepositId, dedupKey: `account-bank-deposit:${m.bankDepositId}`,
      payload: movement };
  }
  if (code === 'ACCOUNT_WITHDRAWAL' && typeof m.withdrawalId === 'string') {
    return { ...base, entityType: 'account-withdrawal', entityId: m.withdrawalId, dedupKey: `account-withdrawal:${m.withdrawalId}`, payload: movement };
  }
  if (code === 'ACCOUNT_TRANSFER' && typeof m.transferId === 'string') {
    // Por cliente: dos cuentas de la misma persona dan un solo correo.
    return { ...base, entityType: 'account-transfer', entityId: m.transferId, dedupKey: `account-transfer:${m.transferId}:${account.clientId}`, payload: movement };
  }
  return null;
}

export async function insertCommunication(
  client: PoolClient,
  tenantId: string,
  code: string,
  item: Planned,
  extra: { sourceAuditId?: string; manualBy?: string } = {}
): Promise<void> {
  await client.query(
    `INSERT INTO client_communications
       (tenant_id,event_code,dedup_key,client_id,branch_id,entity_type,entity_id,source_audit_id,trigger_kind,requested_by,payload)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)
     ON CONFLICT (tenant_id,dedup_key) DO NOTHING`,
    [tenantId, code, item.dedupKey.slice(0, 240), item.clientId, item.branchId, item.entityType, item.entityId,
      extra.sourceAuditId ?? null, extra.manualBy ? 'MANUAL' : 'AUTOMATIC', extra.manualBy ?? null, JSON.stringify(item.payload)]
  );
}

async function scanAudit(client: PoolClient, tenantId: string, rule: { eventCode: CommunicationEventCode; from: Date }) {
  const actions = EVENT_AUDIT_ACTIONS[rule.eventCode];
  if (!actions) return;
  const logs = await client.query<AuditRow & { createdAt: Date }>(
    `SELECT id, action, user_id AS actor, entity_id AS "entityId", metadata, created_at AS "createdAt"
       FROM audit_logs
      WHERE tenant_id = $1 AND action = ANY($2::text[]) AND created_at >= $3
      ORDER BY created_at, id LIMIT $4`,
    [tenantId, actions, rule.from, SCAN_BATCH]
  );
  for (const log of logs.rows) {
    const item = await plan(client, tenantId, rule.eventCode, log);
    if (item) await insertCommunication(client, tenantId, rule.eventCode, item, { sourceAuditId: log.id });
  }
  // Tope alcanzado: se sigue desde lo último leído. Si no, se avanza hasta ahora.
  const cursor = logs.rows.length === SCAN_BATCH ? logs.rows.at(-1)!.createdAt : null;
  await client.query(
    `UPDATE client_communication_rules SET scan_cursor = COALESCE($3::timestamptz, CURRENT_TIMESTAMP)
      WHERE tenant_id = $1 AND event_code = $2`,
    [tenantId, rule.eventCode, cursor]
  );
}

async function scanReminders(client: PoolClient, tenantId: string, days: number, enabledSince: Date) {
  const due = await client.query<{ id: string; dueDate: string; clientId: string; branchId: string | null; loanId: string }>(
    `SELECT installment.id, to_char(installment.due_date,'YYYY-MM-DD') AS "dueDate",
            loan.client_id AS "clientId", loan.servicing_branch_id AS "branchId", loan.id AS "loanId"
       FROM installments installment
       JOIN loans loan ON loan.tenant_id = installment.tenant_id AND loan.id = installment.loan_id
      WHERE installment.tenant_id = $1
        AND installment.is_active = true AND installment.status <> 'PAID'
        AND installment.total_amount > installment.paid_amount
        AND loan.status::text IN (${LIVE_LOAN_STATUSES_SQL})
        AND installment.due_date = (SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date FROM organizations WHERE id = $1) + $2::integer
        AND $3::timestamptz <= CURRENT_TIMESTAMP
        AND NOT EXISTS (SELECT 1 FROM client_communications sent
                         WHERE sent.tenant_id = $1
                           AND sent.dedup_key = 'installment-reminder:' || installment.id::text || ':' || installment.due_date::text)
      ORDER BY installment.due_date, installment.id LIMIT $4`,
    [tenantId, days, enabledSince, REMINDER_BATCH]
  );
  for (const row of due.rows) {
    await insertCommunication(client, tenantId, 'INSTALLMENT_REMINDER', {
      entityType: 'installment', entityId: row.id, clientId: row.clientId, branchId: row.branchId,
      dedupKey: `installment-reminder:${row.id}:${row.dueDate}`, payload: { dueDate: row.dueDate, loanId: row.loanId }
    });
  }
}

async function enqueueTenant(client: PoolClient, tenantId: string): Promise<void> {
  const rules = await client.query<{ eventCode: string; enabledSince: Date; scanCursor: Date | null; reminderDays: number | null; }>(
    `SELECT event_code AS "eventCode", enabled_since AS "enabledSince", scan_cursor AS "scanCursor", reminder_days AS "reminderDays"
       FROM client_communication_rules WHERE tenant_id = $1 AND enabled`,
    [tenantId]
  );
  if (!rules.rowCount) {
    // Sin reglas ni correos no hay nada que hacer; un envío manual sí puede necesitar su aviso.
    const any = await client.query(`SELECT 1 FROM client_communications WHERE tenant_id = $1 LIMIT 1`, [tenantId]);
    if (!any.rowCount) return;
  }
  const enabled = new Map(rules.rows.map((rule) => [rule.eventCode, rule]));
  // Lo que sale activo sin fila propia: se crea una vez; desde ahí la empresa decide.
  for (const definition of COMMUNICATION_EVENTS.filter((event) => event.defaultEnabled)) {
    const inserted = await client.query<{ enabledSince: Date }>(
      `INSERT INTO client_communication_rules(tenant_id,event_code,enabled,enabled_since,scan_cursor)
       VALUES($1,$2,true,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP) ON CONFLICT DO NOTHING RETURNING enabled_since AS "enabledSince"`,
      [tenantId, definition.code]
    );
    if (inserted.rows[0]) {
      enabled.set(definition.code, { eventCode: definition.code, enabledSince: inserted.rows[0].enabledSince, scanCursor: inserted.rows[0].enabledSince, reminderDays: null });
    }
  }
  for (const rule of enabled.values()) {
    if (rule.eventCode === 'INSTALLMENT_REMINDER') {
      await scanReminders(client, tenantId, rule.reminderDays ?? DEFAULT_REMINDER_DAYS, rule.enabledSince);
      continue;
    }
    const overlap = rule.scanCursor ? new Date(rule.scanCursor.getTime() - SCAN_OVERLAP_MINUTES * 60_000) : rule.enabledSince;
    const from = overlap > rule.enabledSince ? overlap : rule.enabledSince;
    await scanAudit(client, tenantId, { eventCode: rule.eventCode as CommunicationEventCode, from });
  }
}

interface Claimed {
  id: string;
  eventCode: CommunicationEventCode;
  clientId: string | null;
  entityType: string;
  entityId: string;
  payload: Record<string, any>;
  createdAt: Date;
  attempts: number;
}

interface Prepared {
  final?: { status: 'NO_RECIPIENT' | 'OPTED_OUT' | 'NOT_CONFIGURED' | 'SKIPPED'; note: string };
  wait?: string;
  configuration?: SmtpConfiguration;
  to?: string;
  message?: Omit<SmtpMessage, 'to'>;
}

async function institutionName(client: PoolClient, tenantId: string): Promise<string> {
  const result = await client.query<{ name: string }>(
    `SELECT COALESCE(
       (SELECT version.legal_name FROM tenant_operator_versions version WHERE version.tenant_id = organization.id ORDER BY version.version DESC LIMIT 1),
       organization.name) AS name
       FROM organizations organization WHERE organization.id = $1`,
    [tenantId]
  );
  return result.rows[0]?.name ?? '';
}

async function prepare(client: PoolClient, tenantId: string, item: Claimed): Promise<Prepared> {
  const definition = communicationEvent(item.eventCode);
  if (!definition) return { final: { status: 'SKIPPED', note: NOTES.noContext } };
  const person = item.clientId ? (await client.query<{ name: string; email: string | null; optOut: boolean | null }>(
    `SELECT ${clientNameSql('customer')} AS name, customer.email, preference.email_opt_out AS "optOut"
       FROM clients customer
       LEFT JOIN client_communication_preferences preference
         ON preference.tenant_id = customer.tenant_id AND preference.client_id = customer.id
      WHERE customer.tenant_id = $1 AND customer.id = $2`,
    [tenantId, item.clientId]
  )).rows[0] : undefined;
  const to = usableEmail(person?.email);
  if (!person || !to) return { final: { status: 'NO_RECIPIENT', note: NOTES.noRecipient } };
  if (person.optOut) return { final: { status: 'OPTED_OUT', note: NOTES.optedOut } };
  const configuration = await securityEmailConfiguration(client, tenantId);
  if (!configuration) return { final: { status: 'NOT_CONFIGURED', note: NOTES.notConfigured } };

  let institution = await institutionName(client, tenantId);
  const zone = await client.query<{ today: string }>(
    `SELECT to_char($2::timestamptz AT TIME ZONE timezone,'YYYY-MM-DD') AS today FROM organizations WHERE id = $1`, [tenantId, item.createdAt]
  );
  const values: TemplateValues = {
    clientName: person.name,
    date: formatLocalDate(zone.rows[0]?.today),
    amount: formatAmount(item.payload.currency, item.payload.amount),
    reference: typeof item.payload.reference === 'string' ? item.payload.reference : '—',
    accountNumber: typeof item.payload.accountNumber === 'string' ? item.payload.accountNumber : '—',
    dueDate: formatLocalDate(item.payload.dueDate)
  };
  let attachments: SmtpMessage['attachments'];
  if (item.entityType === 'payment') {
    const row = (await client.query<{ snapshot: ReceiptSnapshot | null; status: string }>(
      `SELECT receipt.snapshot, payment.status::text AS status
         FROM payments payment
         LEFT JOIN payment_receipts receipt ON receipt.tenant_id = payment.tenant_id AND receipt.payment_id = payment.id
        WHERE payment.tenant_id = $1 AND payment.id = $2`,
      [tenantId, item.entityId]
    )).rows[0];
    if (!row?.snapshot) return { final: { status: 'SKIPPED', note: NOTES.noReceipt } };
    if (item.eventCode === 'PAYMENT_VOIDED') {
      const sent = await client.query(
        `SELECT 1 FROM client_communications WHERE tenant_id=$1 AND entity_type='payment' AND entity_id=$2
           AND event_code<>'PAYMENT_VOIDED' AND status='ACCEPTED' LIMIT 1`, [tenantId, item.entityId]
      );
      if (!sent.rowCount) {
        const inFlight = await client.query(
          `SELECT 1 FROM client_communications WHERE tenant_id=$1 AND entity_type='payment' AND entity_id=$2
             AND event_code<>'PAYMENT_VOIDED' AND status IN ('PENDING','PROCESSING','RETRYING') LIMIT 1`, [tenantId, item.entityId]
        );
        return inFlight.rowCount ? { wait: NOTES.waiting } : { final: { status: 'SKIPPED', note: NOTES.notNotified } };
      }
    } else if (row.status === 'VOIDED') {
      return { final: { status: 'SKIPPED', note: NOTES.voided } };
    }
    const snapshot = await applyReceiptBranding(client, tenantId, row.snapshot);
    institution = snapshot.company.name || institution;
    Object.assign(values, {
      amount: formatAmount(snapshot.currency, snapshot.amount),
      date: formatLocalDate(snapshot.operationalDate),
      reference: snapshot.receiptNumber,
      loanNumber: snapshot.loan.number,
      balanceAfter: formatAmount(snapshot.currency, snapshot.balanceAfter)
    });
    if (definition.attachesReceipt) {
      attachments = [{ filename: `${snapshot.receiptNumber}.pdf`, contentType: 'application/pdf', content: createReceiptPdf(snapshot) }];
    }
  } else if (item.eventCode === 'INSTALLMENT_REMINDER') {
    const row = (await client.query<{ amount: string; currency: string; loanNumber: string; pending: boolean }>(
      `SELECT installment.total_amount - installment.paid_amount AS amount, loan.currency, loan.loan_number AS "loanNumber",
              (installment.is_active AND installment.status <> 'PAID' AND installment.total_amount > installment.paid_amount
                AND loan.status::text IN (${LIVE_LOAN_STATUSES_SQL})) AS pending
         FROM installments installment
         JOIN loans loan ON loan.tenant_id = installment.tenant_id AND loan.id = installment.loan_id
        WHERE installment.tenant_id = $1 AND installment.id = $2`,
      [tenantId, item.entityId]
    )).rows[0];
    if (!row?.pending) return { final: { status: 'SKIPPED', note: NOTES.reminderStale } };
    values.amount = formatAmount(row.currency, row.amount);
    values.loanNumber = row.loanNumber;
  } else if (item.eventCode === 'AUTODEBIT_FAILED' && typeof item.payload.loanId === 'string') {
    const loan = await client.query<{ loanNumber: string }>(
      `SELECT loan_number AS "loanNumber" FROM loans WHERE tenant_id=$1 AND id=$2`, [tenantId, item.payload.loanId]
    );
    values.loanNumber = loan.rows[0]?.loanNumber ?? '—';
  }
  values.institutionName = institution;
  const rule = (await client.query<{ subject: string | null; body: string | null }>(
    `SELECT subject_template AS subject, body_template AS body FROM client_communication_rules WHERE tenant_id=$1 AND event_code=$2`,
    [tenantId, item.eventCode]
  )).rows[0];
  const rendered = renderTemplate(rule?.subject ?? definition.defaultSubject, rule?.body ?? definition.defaultBody, values, institution);
  return { configuration, to, message: { ...rendered, attachments } };
}

/** El servidor rechazó al destinatario: repetir no lo arregla. */
function isPermanent(error: unknown): boolean {
  return error instanceof SmtpError && error.stage === 'rcpt-to' && /respondió 5\d\d/.test(error.message);
}

async function finish(
  tenantId: string,
  id: string,
  status: 'ACCEPTED' | 'RETRYING' | 'FAILED' | 'NO_RECIPIENT' | 'OPTED_OUT' | 'NOT_CONFIGURED' | 'SKIPPED',
  note: string | null,
  recipient?: string
): Promise<void> {
  await repository.withTenant(tenantId, (client) => client.query(
    `UPDATE client_communications
        SET status = $3::text, last_error = $4, recipient_masked = COALESCE($5, recipient_masked),
            accepted_at = CASE WHEN $3::text = 'ACCEPTED' THEN CURRENT_TIMESTAMP END,
            available_at = CASE WHEN $3::text = 'RETRYING'
              THEN CURRENT_TIMESTAMP + make_interval(secs => LEAST(3600, attempts * 60)) ELSE available_at END
      WHERE tenant_id = $1 AND id = $2 AND status = 'PROCESSING'`,
    [tenantId, id, status, note, recipient ?? null]
  ));
}

export async function processClientCommunications(
  transport: CommunicationTransport = { send: sendSmtpMessage }
): Promise<number> {
  let accepted = 0;
  // Código nuevo sobre una base aún sin 186: no escribe ni llena el registro de errores.
  const ready = await repository.query(`SELECT to_regclass('public.client_communications') IS NOT NULL AS ready`);
  if (!ready.rows[0]?.ready) {
    if (!schemaWarningShown) {
      schemaWarningShown = true;
      console.warn('Comunicaciones a clientes en pausa: falta aplicar la migración 186.');
    }
    return 0;
  }
  const tenants = await repository.query(`SELECT id FROM organizations WHERE is_active = true ORDER BY id`);
  for (const { id: tenantId } of tenants.rows as { id: string }[]) {
    if (workersAreStopping()) break;
    annotateWorkerContext({ tenantId, operation: 'client-communications' });
    const claimed = await repository.withTenant(tenantId, async (client) => {
      await enqueueTenant(client, tenantId);
      await client.query(
        `UPDATE client_communications SET status = CASE WHEN attempts >= $2 THEN 'FAILED' ELSE 'RETRYING' END, last_error = 'Reclamo vencido'
          WHERE tenant_id = $1 AND status = 'PROCESSING' AND available_at <= CURRENT_TIMESTAMP`,
        [tenantId, MAX_ATTEMPTS]
      );
      const recent = await client.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM client_communications
          WHERE tenant_id = $1 AND status = 'ACCEPTED' AND accepted_at > CURRENT_TIMESTAMP - interval '1 hour'`,
        [tenantId]
      );
      const room = HOURLY_SEND_LIMIT - (recent.rows[0]?.total ?? 0);
      if (room <= 0) return [];
      const result = await client.query<Claimed>(
        `UPDATE client_communications AS item
            SET status = 'PROCESSING', attempts = item.attempts + 1, last_error = NULL,
                available_at = CURRENT_TIMESTAMP + make_interval(secs => $2)
          WHERE item.id IN (
            SELECT id FROM client_communications
             WHERE tenant_id = $1 AND status IN ('PENDING','RETRYING') AND attempts < $3
               AND available_at <= CURRENT_TIMESTAMP
             ORDER BY created_at, id LIMIT $4
             FOR UPDATE SKIP LOCKED)
          RETURNING item.id, item.event_code AS "eventCode", item.client_id AS "clientId", item.entity_type AS "entityType",
                    item.entity_id AS "entityId", item.payload, item.created_at AS "createdAt", item.attempts`,
        [tenantId, CLAIM_SECONDS, MAX_ATTEMPTS, Math.min(20, room)]
      );
      return result.rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    });
    for (const item of claimed) {
      let prepared: Prepared;
      try {
        prepared = await repository.withTenant(tenantId, (client) => prepare(client, tenantId, item));
      } catch {
        await finish(tenantId, item.id, item.attempts >= MAX_ATTEMPTS ? 'FAILED' : 'RETRYING', 'No se pudo preparar el mensaje.');
        continue;
      }
      if (prepared.final) {
        await finish(tenantId, item.id, prepared.final.status, prepared.final.note);
        continue;
      }
      if (prepared.wait) {
        await finish(tenantId, item.id, item.attempts >= MAX_ATTEMPTS ? 'FAILED' : 'RETRYING', prepared.wait);
        continue;
      }
      const recipient = maskEmail(prepared.to!);
      try {
        await transport.send(prepared.configuration!, { to: prepared.to!, ...prepared.message! });
      } catch (error) {
        const final = isPermanent(error) || item.attempts >= MAX_ATTEMPTS;
        await finish(tenantId, item.id, final ? 'FAILED' : 'RETRYING', securityEmailError(error).slice(0, 500), recipient);
        continue;
      }
      await finish(tenantId, item.id, 'ACCEPTED', null, recipient);
      accepted += 1;
    }
  }
  return accepted;
}

export function manualDedupKey(eventCode: string, entityId: string): string {
  return `manual:${eventCode}:${entityId}:${randomUUID()}`;
}

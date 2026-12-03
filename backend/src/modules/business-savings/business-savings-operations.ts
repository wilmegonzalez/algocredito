import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { audit } from '../../shared/utils.js';
import { clientNameSql } from '../../shared/client-display-name.js';

/**
 * K5-B · facultades de los firmantes de una empresa sobre sus cuentas de ahorro. El servicio que ejecuta
 * una operación deja aquí la instrucción; PostgreSQL (211) revalida firmantes, poderes, límites, vigencia y
 * modo de firma bajo bloqueo, en la misma transacción, y un débito de la cuenta la consume una sola vez.
 * Registrar firmantes y evidencia documenta la instrucción: no acredita su validez jurídica.
 */
export const businessInstructionSchema = z.object({
  signerInstrumentIds: z.array(z.string().guid('Invalid uuid')).min(1).max(10)
    .refine((ids) => new Set(ids).size === ids.length, 'Un firmante aparece dos veces.'),
  evidenceId: z.string().guid('Invalid uuid')
}).strict();
export type BusinessInstruction = z.infer<typeof businessInstructionSchema>;

export type BusinessAct = 'ACCOUNT_WITHDRAW' | 'ACCOUNT_TRANSFER' | 'ACCOUNT_CLOSE' | 'AUTODEBIT_EXECUTE';

const fail = (status: number, code: string, message: string): never => { throw { status, code, message }; };

/** Titular empresa de la cuenta, o null para cuentas de personas (sin cambios de comportamiento). */
export async function companyHolder(db: PoolClient, tenantId: string, accountId: string): Promise<string | null> {
  return (await db.query<{ id: string | null }>('SELECT business_savings_company_holder_211($1, $2) AS id', [tenantId, accountId])).rows[0]?.id ?? null;
}

export async function businessSavingsEnabled(db: PoolClient, tenantId: string): Promise<boolean> {
  return (await db.query<{ on: boolean }>('SELECT business_savings_enabled_211($1) AS on', [tenantId])).rows[0]!.on;
}

/** Clave estable de la instrucción: misma intención, misma huella. */
export function instructionKey(instruction: BusinessInstruction): string {
  return [...instruction.signerInstrumentIds].sort().join(',') + '|' + instruction.evidenceId;
}

/** Exige la instrucción de firmantes para un débito de una cuenta de empresa. */
export function requireInstruction(instruction: BusinessInstruction | null | undefined): BusinessInstruction {
  if (!instruction) {
    fail(409, 'BUSINESS_SAVINGS_INSTRUCTION_REQUIRED',
      'La cuenta es de una empresa: indica los firmantes autorizados que instruyen la operación y su evidencia.');
  }
  return instruction!;
}

export type AuthorizationInput = {
  tenantId: string; actorId: string; accountId: string; clientId: string; act: BusinessAct; stage: 'REQUEST' | 'EXECUTION';
  operationRef: string; operationFingerprint?: string; amount: string; currency: string; destinationAccountId?: string | null; instruction?: BusinessInstruction | null;
  loanId?: string | null; mandateInstrumentId?: string | null;
};

/**
 * Registra la constancia. En ejecución sin instrucción propia, usa la de la solicitud (misma huella); la base
 * vuelve a comprobar firmantes y poderes vigentes. Un fallo detiene toda la transacción.
 */
export async function authorize(db: PoolClient, input: AuthorizationInput) {
  let instruction = input.instruction ?? null;
  if (!instruction && input.act !== 'AUTODEBIT_EXECUTE') {
    const request = (await db.query<{ signers: string[]; evidence: string }>(`SELECT signer_instrument_ids AS signers, evidence_id AS evidence
        FROM business_savings_authorizations WHERE tenant_id = $1 AND stage = 'REQUEST' AND operation_ref = $2`,
    [input.tenantId, input.operationRef])).rows[0];
    instruction = request ? { signerInstrumentIds: request.signers, evidenceId: request.evidence } : requireInstruction(null);
  }
  const sha = createHash('sha256').update(JSON.stringify([input.act, input.accountId, input.amount, input.currency,
    input.destinationAccountId ?? null, input.operationRef.replace(/^[^:]+:/, ''), instruction ? instructionKey(instruction) : null,
    input.loanId ?? null, input.mandateInstrumentId ?? null])).digest('hex');
  await db.query(`INSERT INTO business_savings_authorizations (tenant_id, account_id, client_id, act, stage, operation_ref, amount, currency,
      destination_account_id, loan_id, mandate_instrument_id, signer_instrument_ids, evidence_id, instruction_sha256, created_by, operation_fingerprint)
    VALUES ($1,$2,$3,$4,$5,$6,$7::numeric,$8,$9,$10,$11,$12::uuid[],$13,$14,$15,$16)`,
  [input.tenantId, input.accountId, input.clientId, input.act, input.stage, input.operationRef, input.amount, input.currency,
    input.destinationAccountId ?? null, input.loanId ?? null, input.mandateInstrumentId ?? null,
    instruction?.signerInstrumentIds ?? [], instruction?.evidenceId ?? null, sha, input.actorId, input.operationFingerprint ?? null]);
  await audit(db, input.tenantId, input.actorId, 'BUSINESS_SAVINGS_OPERATION_AUTHORIZED', 'customer-account', input.accountId,
    { act: input.act, stage: input.stage, operationRef: input.operationRef, amount: input.amount, currency: input.currency,
      signers: instruction?.signerInstrumentIds.length ?? 0 });
}

/** Autoriza si la cuenta es de una empresa; para personas no hace nada. */
export async function authorizeIfCompany(db: PoolClient, input: Omit<AuthorizationInput, 'clientId'>) {
  const company = await companyHolder(db, input.tenantId, input.accountId);
  if (!company) return false;
  await authorize(db, { ...input, clientId: company });
  return true;
}

/** Acto registrado al solicitar (un retiro de cierre conserva ACCOUNT_CLOSE al entregarse). */
export async function requestAct(db: PoolClient, tenantId: string, operationRef: string, fallback: BusinessAct): Promise<BusinessAct> {
  return (await db.query<{ act: BusinessAct }>(`SELECT act FROM business_savings_authorizations WHERE tenant_id = $1 AND stage = 'REQUEST'
    AND operation_ref = $2`, [tenantId, operationRef])).rows[0]?.act ?? fallback;
}

/**
 * Lectura para los formularios de operación: firmantes, mandatos y evidencias de la empresa titular de la
 * cuenta, con la identidad de cumplimiento de quien consulta (sin acceso al expediente no aparece nada).
 * No autoriza: la base vuelve a evaluar cada instrucción al ejecutar.
 */
export async function businessAuthorities(db: PoolClient, tenantId: string, userId: string, accountId: string) {
  const company = await companyHolder(db, tenantId, accountId);
  if (!company) return { company: false, operationsEnabled: false, signers: [], mandates: [], documents: [] };
  await db.query(`SELECT set_config('app.compliance_actor', $1, true)`, [userId]);
  const signers = (await db.query(`SELECT i.id, i.title, i.acts, i.max_amount::text AS "maxAmount", i.currency,
      i.valid_until::text AS "validUntil", p.mode AS "signatureMode", p.required AS "requiredSignatures",
      coalesce(rp.full_name, ${clientNameSql('c')}) AS name
    FROM business_savings_instruments i
    CROSS JOIN LATERAL business_savings_power_210(i.tenant_id, i.client_id, i.power_id, i.acts) p
    JOIN client_representation_powers w ON (w.tenant_id, w.id) = (i.tenant_id, i.power_id)
    JOIN client_company_relationships r ON (r.tenant_id, r.id) = (w.tenant_id, w.relationship_id)
    LEFT JOIN client_related_persons rp ON (rp.tenant_id, rp.id) = (r.tenant_id, r.counterpart_person_id)
    LEFT JOIN clients c ON (c.tenant_id, c.id) = (r.tenant_id, r.counterpart_client_id)
    WHERE i.tenant_id = $1 AND i.client_id = $2 AND i.kind = 'SIGNER' AND i.status = 'APPROVED'
      AND business_savings_signer_valid_210(i)
      AND business_savings_today_211($1) BETWEEN i.valid_from AND coalesce(i.valid_until, 'infinity')
    ORDER BY name, i.id LIMIT 50`, [tenantId, company])).rows;
  const mandates = (await db.query(`SELECT i.id, i.title, i.loan_id AS "loanId", i.max_amount::text AS "maxAmount",
      i.valid_until::text AS "validUntil" FROM business_savings_instruments i
    WHERE i.tenant_id = $1 AND i.client_id = $2 AND i.kind = 'MANDATE' AND i.status = 'APPROVED'
      AND business_savings_signatures_ready_210(i)
      AND business_savings_today_211($1) BETWEEN i.valid_from AND coalesce(i.valid_until, 'infinity')
    ORDER BY i.prepared_at DESC, i.id LIMIT 50`, [tenantId, company])).rows;
  const documents = (await db.query(`SELECT id, title FROM client_company_documents WHERE tenant_id = $1 AND client_id = $2
    ORDER BY created_at DESC, id LIMIT 100`, [tenantId, company])).rows;
  return { company: true, operationsEnabled: await businessSavingsEnabled(db, tenantId), signers, mandates, documents };
}

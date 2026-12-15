/**
 * Historial sintético de arqueos para el E2E de Caja: uno que cuadra, uno con
 * sobrante y otro con faltante, con su desglose por denominación y, cuando
 * hay diferencia, su expediente. No mueve efectivo ni registra asientos.
 */
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import * as audits from '../../src/modules/cash/cash-audits.repository.js';
import { openDifference } from '../../src/modules/cash/cash-differences.service.js';

export async function seedCashAuditsUi(sql: PoolClient, input: {
  tenantId: string; branchId: string; vaultId: string; currency: string; today: string;
  ownerId: string; custodianId: string; closureOnly: boolean;
}) {
  const denomination = (await sql.query(
    `SELECT id FROM currency_denominations WHERE currency=$1 AND face_value=2000.00`, [input.currency]
  )).rows[0].id as string;
  const suffix = randomUUID().slice(0, 4).toUpperCase();
  const codes: Record<'exact' | 'overage' | 'shortage' | 'active', string> = { exact: '', overage: '', shortage: '', active: '' };
  for (const [kind, declared, result] of [
    ['exact', 10, 'APPROVED'], ['overage', 11, 'OBSERVED'], ['shortage', 9, 'ESCALATED']
  ] as const) {
    if (input.closureOnly) break;
    const auditCode = `ARQ-E2E-${kind.toUpperCase()}-${suffix}`;
    const created = await audits.createAudit(sql, {
      tenantId: input.tenantId, auditCode, auditType: 'VAULT', branchId: input.branchId,
      vaultId: input.vaultId, cashRegisterId: null, cashSessionId: null,
      custodianUserId: input.custodianId, currency: input.currency, operationalDate: input.today,
      actorId: input.ownerId, idempotencyKey: randomUUID()
    });
    await audits.addParticipant(sql, { tenantId: input.tenantId, auditId: created.id, userId: input.ownerId, participantRole: 'SUPERVISOR' });
    await audits.addParticipant(sql, { tenantId: input.tenantId, auditId: created.id, userId: input.custodianId, participantRole: 'CUSTODIAN' });
    await audits.insertLines(sql, {
      tenantId: input.tenantId, auditId: created.id, currency: input.currency,
      lines: [{ denominationId: denomination, expectedQuantity: 10, declaredQuantity: declared }]
    });
    const declaredAmount = (declared * 2000).toFixed(2);
    const differenceAmount = ((declared - 10) * 2000).toFixed(2);
    await audits.declareCount(sql, {
      tenantId: input.tenantId, auditId: created.id, actorId: input.ownerId,
      expectedAmount: '20000.00', declaredAmount, differenceAmount, observations: null, evidenceUrls: []
    });
    let differenceId: string | null = null;
    if (declared !== 10) {
      const difference = await openDifference(sql, {
        tenantId: input.tenantId, branchId: input.branchId, origin: 'SURPRISE_AUDIT', custodyKind: 'VAULT',
        vaultId: input.vaultId, auditId: created.id, currency: input.currency,
        expectedAmount: '20000.00', declaredAmount, operationalDate: input.today,
        explanation: `Diferencia detectada en el arqueo ${auditCode}`, responsibleUserId: input.custodianId,
        denominationLines: [{ denominationId: denomination, expectedQuantity: 10, declaredQuantity: declared }],
        actorId: input.ownerId
      });
      differenceId = difference?.id ?? null;
    }
    await audits.resolveAudit(sql, {
      tenantId: input.tenantId, auditId: created.id, actorId: input.ownerId, result,
      resolutionNotes: 'Arqueo sintético de prueba', differenceId
    });
    codes[kind] = auditCode;
  }
  // Un arqueo de bóveda todavía en conteo: el cierre del día debe esperarlo.
  const active = await audits.createAudit(sql, {
    tenantId: input.tenantId, auditCode: `ARQ-E2E-ACTIVE-${suffix}`, auditType: 'VAULT', branchId: input.branchId,
    vaultId: input.vaultId, cashRegisterId: null, cashSessionId: null,
    custodianUserId: input.custodianId, currency: input.currency, operationalDate: input.today,
    actorId: input.ownerId, idempotencyKey: randomUUID()
  });
  await audits.addParticipant(sql, { tenantId: input.tenantId, auditId: active.id, userId: input.ownerId, participantRole: 'SUPERVISOR' });
  codes.active = active.auditCode;
  return codes;
}

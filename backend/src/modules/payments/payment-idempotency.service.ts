import { createHash } from 'node:crypto';
import {
  minorToMoneyText,
  moneyToMinor
} from '../../shared/money.js';

export interface PaymentFingerprintInput {
  actorUserId: string;
  collectionBranchId?: string | null;
  loanId: string;
  collectionActionId?: string;
  amount: number;
  method: string;
  paymentType: string;
  principalStrategy?: string | null;
  reference?: string | null;
  notes?: string | null;
  collectedByUserId?: string | null;
  collectorIsRecorder?: boolean;
  deviceId?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  evidenceUrls?: string[];
  evidenceIds?: string[];
  cashSessionId?: string | null;
  paymentChannel?: string | null;
}

/*
 * La fecha del pago no entra en la huella.
 *
 * Desde que la fija el servidor ya no es una decisión de quien cobra, y
 * meterla aquí haría que dos intentos del mismo cobro —con la misma clave
 * idempotente— produjeran huellas distintas por unos segundos de diferencia:
 * el reintento se rechazaría como conflicto en vez de devolver el pago ya
 * registrado. La huella compara lo que la persona eligió, nada más.
 */
export function paymentRequestFingerprint(input: PaymentFingerprintInput): string {
  const canonical = JSON.stringify({
    actorUserId: input.actorUserId,
    collectionBranchId: input.collectionBranchId ?? null,
    loanId: input.loanId,
    ...(input.collectionActionId ? { collectionActionId: input.collectionActionId.toLowerCase() } : {}),
    amount: minorToMoneyText(moneyToMinor(input.amount)),
    method: input.method,
    paymentType: input.paymentType,
    principalStrategy: input.principalStrategy ?? null,
    reference: input.reference?.trim() || null,
    notes: input.notes?.trim() || null,
    collectedByUserId: input.collectedByUserId ?? null,
    collectorIsRecorder: input.collectorIsRecorder ?? false,
    deviceId: input.deviceId?.trim() || null,
    latitude: input.latitude ?? null,
    longitude: input.longitude ?? null,
    // Ambas listas se ordenan. Sin ordenar las direcciones, el mismo reintento
    // con las evidencias en otro orden producía una huella distinta y el pago
    // se rechazaba con un conflicto de idempotencia en lugar de responder con
    // el pago ya registrado. No duplicaba el cobro —el conflicto lo impide—,
    // pero dejaba a quien cobra sin poder reintentar.
    evidenceUrls: [...(input.evidenceUrls ?? [])].sort(),
    evidenceIds: [...(input.evidenceIds ?? [])].sort(),
    cashSessionId: input.cashSessionId ?? null,
    paymentChannel: input.paymentChannel ?? null
  });
  return createHash('sha256').update(canonical).digest('hex');
}

export function paymentIdempotencyLockKey(
  tenantId: string,
  idempotencyKey: string
): string {
  return `${tenantId}:${idempotencyKey}`;
}

export function isSameIdempotentRequest(
  storedFingerprint: string,
  requestedFingerprint: string
): boolean {
  return storedFingerprint === requestedFingerprint;
}

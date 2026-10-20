import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { operationDecisionSchema, operationExecuteSchema, operationRequestSchema } from '../src/modules/accounts/account-operation.rules.js';
const base = () => ({ kind: 'DEPOSIT_APPROVAL', holderClientId: randomUUID(), amount: '1000.00', reason: 'Revisión de depósito', evidence: 'Referencia documental verificada', idempotencyKey: randomUUID() });
test('Cuentas165: contratos de solicitud, evidencia y segregación no aceptan orígenes del navegador', () => {
    assert.equal(operationRequestSchema.parse(base()).kind, 'DEPOSIT_APPROVAL');
    for (const extra of [{ sourceType: 'cash_movement' }, { tenantId: randomUUID() }, { approvedBy: randomUUID() }, { reviewOnly: true }, { evidence: '' }])
        assert.throws(() => operationRequestSchema.parse({ ...base(), ...extra }));
    assert.throws(() => operationRequestSchema.parse({ ...base(), kind: 'DEPOSIT_REVERSAL' }));
    assert.equal(operationRequestSchema.parse({ ...base(), kind: 'WITHDRAWAL_REVERSAL', originalId: randomUUID(), reviewOnly: true }).reviewOnly, true);
    assert.throws(() => operationDecisionSchema.parse({ version: 1, reason: 'x' }));
    assert.throws(() => operationExecuteSchema.parse({ version: 1, idempotencyKey: randomUUID(), lines: [{ denominationId: randomUUID(), quantity: 1 }], cashConfirmed: false, evidence: 'No llegó el dinero' }));
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isSameIdempotentRequest,
  paymentIdempotencyLockKey,
  paymentRequestFingerprint
} from '../src/modules/payments/payment-idempotency.service.js';

const payment = {
  actorUserId: 'collector-a',
  loanId: 'loan-a',
  amount: 1500,
  paymentDate: '2026-07-25T14:00:00.000Z',
  method: 'CASH',
  paymentType: 'INSTALLMENT',
  deviceId: 'mobile-a'
};

test('identical offline retries produce the same payment fingerprint', () => {
  const first = paymentRequestFingerprint(payment);
  const retry = paymentRequestFingerprint({ ...payment });
  assert.equal(isSameIdempotentRequest(first, retry), true);
});

test('reusing an idempotency key with a different payment is rejected', () => {
  const first = paymentRequestFingerprint(payment);
  const changed = paymentRequestFingerprint({ ...payment, amount: 1600 });
  assert.equal(isSameIdempotentRequest(first, changed), false);
});

test('idempotency locks are isolated by tenant', () => {
  const key = 'f94bb58d-e6cf-4fca-aedd-58c8104d1d28';
  assert.notEqual(
    paymentIdempotencyLockKey('tenant-a', key),
    paymentIdempotencyLockKey('tenant-b', key)
  );
});

test('equivalent ISO offsets produce the same idempotency fingerprint', () => {
  const first = paymentRequestFingerprint(payment);
  const equivalent = paymentRequestFingerprint({
    ...payment,
    paymentDate: '2026-07-25T10:00:00-04:00'
  });
  assert.equal(first, equivalent);
});

/**
 * Un reintento con las mismas evidencias en otro orden es el mismo pago.
 *
 * Las direcciones de evidencia no se ordenaban, así que el navegador podía
 * mandarlas en otro orden y producir una huella distinta. No duplicaba el
 * cobro —el conflicto de idempotencia lo impide—, pero rechazaba con 409 un
 * reintento legítimo y dejaba a quien cobra sin poder reintentar.
 */
test('el orden de las evidencias no cambia la huella del pago', () => {
  const base = {
    actorUserId: '11111111-1111-4111-8111-111111111111',
    loanId: '22222222-2222-4222-8222-222222222222',
    amount: 5000,
    paymentDate: '2026-08-20T10:00:00.000Z',
    method: 'CASH',
    paymentType: 'INSTALLMENT'
  };
  const uno = paymentRequestFingerprint({
    ...base,
    evidenceUrls: ['https://a.example/1.pdf', 'https://b.example/2.pdf'],
    evidenceIds: ['id-a', 'id-b']
  });
  const otro = paymentRequestFingerprint({
    ...base,
    evidenceUrls: ['https://b.example/2.pdf', 'https://a.example/1.pdf'],
    evidenceIds: ['id-b', 'id-a']
  });
  assert.equal(uno, otro);
});

test('una evidencia distinta sí cambia la huella', () => {
  const base = {
    actorUserId: '11111111-1111-4111-8111-111111111111',
    loanId: '22222222-2222-4222-8222-222222222222',
    amount: 5000,
    paymentDate: '2026-08-20T10:00:00.000Z',
    method: 'CASH',
    paymentType: 'INSTALLMENT'
  };
  assert.notEqual(
    paymentRequestFingerprint({ ...base, evidenceUrls: ['https://a.example/1.pdf'] }),
    paymentRequestFingerprint({ ...base, evidenceUrls: ['https://c.example/9.pdf'] })
  );
});

test('la gestión vinculada distingue reintentos y conserva la huella de recibos sin gestión', () => {
  const id = 'fccfde85-a54a-47fe-bd68-764cf7c73304';
  const previous = paymentRequestFingerprint(payment);
  assert.equal(paymentRequestFingerprint({ ...payment, collectionActionId: undefined }), previous);
  const linked = paymentRequestFingerprint({ ...payment, collectionActionId: id });
  assert.notEqual(previous, linked);
  assert.equal(paymentRequestFingerprint({ ...payment, collectionActionId: id.toUpperCase() }), linked);
});

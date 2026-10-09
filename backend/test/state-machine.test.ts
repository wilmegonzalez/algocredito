import assert from 'node:assert/strict';
import test from 'node:test';
import {
  STATE_MACHINE,
  availableTransitions,
  canTransition,
  isFinalState,
  knownStates,
  type EntityKind
} from '../src/core/workflow/state-machine.js';
import { PERMISSION_KEYS } from '../src/core/security/permissions.js';

test('las transiciones prohibidas del enunciado quedan rechazadas', () => {
  // Un préstamo desembolsado no vuelve a borrador.
  const toDraft = canTransition('loan', 'DISBURSED', 'DRAFT');
  assert.equal(toDraft.allowed, false);
  assert.equal(
    toDraft.allowed === false && toDraft.code, 'INVALID_TRANSITION'
  );

  // Un pago confirmado no se elimina: se anula con un reverso.
  assert.equal(canTransition('payment', 'CONFIRMED', 'DELETED').allowed, false);

  // Un desembolso confirmado no vuelve a pendiente.
  assert.equal(
    canTransition('disbursement', 'CONFIRMED', 'PENDING').allowed, false
  );

  // Un contrato firmado no vuelve a plantilla editable.
  assert.equal(canTransition('contract', 'SIGNED', 'GENERATED').allowed, false);
});

test('una sesión cerrada solo reabre por la transición autorizada', () => {
  const direct = canTransition('cash-session', 'CLOSED', 'OPEN');
  assert.equal(direct.allowed, false, 'No se pasa de cerrada a abierta.');

  const reopen = canTransition('cash-session', 'CLOSED', 'REOPENED');
  assert.equal(reopen.allowed, false, 'CLOSED es definitivo para la jornada.');
});

test('un estado definitivo lo dice con sus palabras', () => {
  const voided = canTransition('payment', 'VOIDED', 'CONFIRMED');
  assert.equal(voided.allowed, false);
  assert.equal(voided.allowed === false && voided.code, 'FINAL_STATE');
  assert.match(
    voided.allowed === false ? voided.message : '',
    /movimiento compensatorio/
  );
});

test('el mismo estado no es una transición', () => {
  const same = canTransition('loan', 'ACTIVE', 'ACTIVE');
  assert.equal(same.allowed, false);
  assert.equal(same.allowed === false && same.code, 'ALREADY_IN_STATE');
});

test('el ciclo completo del préstamo es transitable de principio a fin', () => {
  const path = [
    'DRAFT', 'PENDING_APPROVAL', 'APPROVED_PENDING_DOCUMENTS',
    'READY_FOR_DISBURSEMENT', 'DISBURSED', 'ACTIVE', 'PAID'
  ];
  for (let index = 0; index < path.length - 1; index += 1) {
    const step = canTransition('loan', path[index]!, path[index + 1]!);
    assert.equal(
      step.allowed, true,
      `Debe poder pasarse de ${path[index]} a ${path[index + 1]}.`
    );
  }
  assert.equal(isFinalState('loan', 'PAID'), true);
});

test('las operaciones sensibles exigen motivo y reautenticación', () => {
  const reversal = canTransition('disbursement', 'CONFIRMED', 'REVERSED');
  assert.equal(reversal.allowed, true);
  assert.equal(reversal.allowed === true && reversal.transition.requiresReason, true);
  assert.equal(
    reversal.allowed === true && reversal.transition.requiresReauthentication,
    true
  );
  // El permiso propio del reverso, no el de desembolsar.
  assert.equal(
    reversal.allowed === true && reversal.transition.permission,
    'financial.disbursements.reverse'
  );

  // Reabrir la fecha operativa: permiso propio y motivo, sin reautenticación.
  const reopen = canTransition('operational-day', 'CLOSED', 'REOPENED');
  assert.equal(reopen.allowed === true && reopen.transition.requiresReason, true);
  assert.equal(
    reopen.allowed === true && reopen.transition.permission,
    'operational-day.reopen'
  );
  assert.equal(
    reopen.allowed === true && Boolean(reopen.transition.requiresReauthentication),
    false
  );
});

test('anular un pago exige motivo y conserva el original', () => {
  const voiding = canTransition('payment', 'CONFIRMED', 'VOIDED');
  assert.equal(voiding.allowed, true);
  assert.equal(voiding.allowed === true && voiding.transition.requiresReason, true);
  assert.match(
    voiding.allowed === true
      ? voiding.transition.preconditions!.join(' ')
      : '',
    /se conservan/
  );
});

test('desde un estado definitivo no se ofrece ninguna acción', () => {
  assert.deepEqual(availableTransitions('payment', 'VOIDED'), []);
  assert.deepEqual(availableTransitions('loan', 'PAID'), []);
  assert.ok(availableTransitions('loan', 'ACTIVE').length > 0);
});

test('cada permiso del catálogo de transiciones existe de verdad', () => {
  const known = new Set<string>(PERMISSION_KEYS as readonly string[]);
  for (const [kind, transitions] of Object.entries(STATE_MACHINE)) {
    for (const transition of transitions) {
      if (transition.permission === null) continue;
      assert.ok(
        known.has(transition.permission),
        `${kind}: ${transition.from} → ${transition.to} exige el permiso `
        + `"${transition.permission}", que no existe en el catálogo.`
      );
    }
  }
});

test('ninguna transición sale de un estado definitivo', () => {
  for (const kind of Object.keys(STATE_MACHINE) as EntityKind[]) {
    for (const transition of STATE_MACHINE[kind]) {
      assert.equal(
        isFinalState(kind, transition.from), false,
        `${kind}: ${transition.from} es definitivo y no debería tener salidas.`
      );
    }
  }
});

test('los estados del catálogo coinciden con los del esquema', () => {
  // Si alguien añade un estado en PostgreSQL y olvida el catálogo, esta
  // comprobación lo delata antes de que llegue a producción.
  assert.deepEqual(
    knownStates('loan').filter((state) => state !== 'DEFAULTED').sort(),
    [
      'ACTIVE', 'APPROVED_PENDING_DOCUMENTS', 'CANCELED', 'DISBURSED',
      'DRAFT', 'PAID', 'PENDING_APPROVAL', 'READY_FOR_DISBURSEMENT', 'REJECTED'
    ]
  );
  assert.deepEqual(knownStates('payment'), ['CONFIRMED', 'VOIDED']);
  assert.deepEqual(
    knownStates('contract'), ['GENERATED', 'SIGNED', 'SUPERSEDED']
  );
  assert.deepEqual(
    knownStates('promise'), ['BROKEN', 'CANCELED', 'KEPT', 'OPEN']
  );
});

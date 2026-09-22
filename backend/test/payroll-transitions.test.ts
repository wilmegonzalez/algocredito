import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canTransition,
  nextStatus,
  transitionRefusal,
  type PayrollStatus
} from '../src/modules/payroll/payroll-transitions.js';

/**
 * La máquina de estados de la nómina.
 *
 * Es la regla que más importa del módulo: una nómina cerrada ya se pagó y ya
 * se declaró. Estas comprobaciones fijan que ninguna acción la reabre.
 */

const EVERY_STATUS: PayrollStatus[] = [
  'DRAFT', 'CALCULATED', 'IN_REVIEW', 'APPROVED', 'CLOSED', 'CANCELED'
];

test('una nómina cerrada no admite ninguna acción', () => {
  for (const action of ['CALCULATE', 'REVIEW', 'APPROVE', 'CANCEL', 'EDIT'] as const) {
    assert.equal(
      canTransition('CLOSED', action), false,
      `CLOSED no puede aceptar ${action}`
    );
  }
  // Ni siquiera cerrarse otra vez.
  assert.equal(canTransition('CLOSED', 'CLOSE'), false);
});

test('una nómina anulada tampoco revive', () => {
  for (const action of ['CALCULATE', 'REVIEW', 'APPROVE', 'CLOSE', 'CANCEL', 'EDIT'] as const) {
    assert.equal(canTransition('CANCELED', action), false);
  }
  assert.equal(transitionRefusal('CANCELED', 'CALCULATE'), 'Esta nómina está anulada.');
});

test('solo se cierra lo aprobado', () => {
  for (const status of EVERY_STATUS) {
    assert.equal(canTransition(status, 'CLOSE'), status === 'APPROVED');
  }
});

test('se puede aprobar directo desde calculada', () => {
  // En una empresa de tres personas, exigir un paso de revisión formal
  // sería teatro; el paso existe para quien lo necesita.
  assert.equal(canTransition('CALCULATED', 'APPROVE'), true);
  assert.equal(canTransition('IN_REVIEW', 'APPROVE'), true);
  assert.equal(canTransition('DRAFT', 'APPROVE'), false);
});

test('recalcular en revisión es legítimo; después de aprobar, no', () => {
  // Recalcular es lo que se hace al corregir algo que la revisión detectó.
  assert.equal(canTransition('IN_REVIEW', 'CALCULATE'), true);
  assert.equal(canTransition('APPROVED', 'CALCULATE'), false);
});

test('anular es posible mientras la nómina esté viva', () => {
  for (const status of ['DRAFT', 'CALCULATED', 'IN_REVIEW', 'APPROVED'] as const) {
    assert.equal(canTransition(status, 'CANCEL'), true);
  }
  assert.equal(canTransition('CLOSED', 'CANCEL'), false);
});

test('el rechazo explica el motivo en lugar de decir «no se puede»', () => {
  assert.equal(transitionRefusal('APPROVED', 'CALCULATE'), 
    'Solo se calcula una nómina que no esté aprobada ni cerrada.');
  assert.equal(
    transitionRefusal('CLOSED', 'EDIT'),
    'Esta nómina está cerrada y no admite cambios.'
  );
  assert.equal(
    transitionRefusal('CLOSED', 'CANCEL'),
    'Una nómina cerrada no se anula: corrígela con una nómina nueva.'
  );
  // Lo permitido no lleva mensaje.
  assert.equal(transitionRefusal('APPROVED', 'CLOSE'), null);
});

test('cada acción lleva a un estado concreto', () => {
  assert.equal(nextStatus('CALCULATE'), 'CALCULATED');
  assert.equal(nextStatus('REVIEW'), 'IN_REVIEW');
  assert.equal(nextStatus('APPROVE'), 'APPROVED');
  assert.equal(nextStatus('CLOSE'), 'CLOSED');
  assert.equal(nextStatus('CANCEL'), 'CANCELED');
  // Editar no mueve el estado: cambia el contenido.
  assert.equal(nextStatus('EDIT'), null);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {institutionIdentityProblems,institutionLinkSchema,INSTITUTION_LINK_TERMS_VERSION} from '../src/modules/accounts/account-enablement.rules.js';

const company = {legalName: 'Institución SRL', entityType: 'COMPANY', taxIdType: 'RNC', rncValid: true, identityLocked: true};

test('identidad institucional: empresa con RNC válido no tiene problemas, aunque esté bloqueada por facturación', () => {
  assert.deepEqual(institutionIdentityProblems(company), []);
});

test('identidad institucional: suscriptor persona física nunca recibe la indicación de cambiar su tipo ni un RNC', () => {
  for (const identityLocked of [true, false]) {
    const problems = institutionIdentityProblems({...company, entityType: 'PERSON', taxIdType: 'CEDULA', rncValid: false, identityLocked});
    assert.deepEqual(problems.map(p => [p.code, p.editable]), [['SUBSCRIBER_IS_PERSON', false]]);
    assert.doesNotMatch(problems[0]!.message, /Empresa y políticas|Registra el RNC|Corrige/);
  }
});

test('identidad institucional: RNC bloqueado por facturación no se presenta como editable', () => {
  const problems = institutionIdentityProblems({...company, rncValid: false});
  assert.deepEqual(problems.map(p => [p.code, p.field, p.editable]), [['PROTECTED_FISCAL_ID', 'taxId', false]]);
});

test('identidad institucional: datos de empresa sin vincular y razón social corta son editables', () => {
  const problems = institutionIdentityProblems({...company, legalName: ' a ', taxIdType: null, rncValid: false, identityLocked: false});
  assert.deepEqual(problems.map(p => [p.code, p.field, p.editable]),
    [['INSTITUTION_DATA_INCOMPLETE', 'taxId', true], ['INSTITUTION_DATA_INCOMPLETE', 'legalName', true]]);
  // La razón social sigue siendo editable aunque la identidad fiscal esté bloqueada.
  assert.deepEqual(institutionIdentityProblems({...company, legalName: null}).map(p => [p.field, p.editable]), [['legalName', true]]);
});

test('identidad institucional: una institución vinculada aprobada resuelve el problema del suscriptor persona', () => {
  const person = {...company, entityType: 'PERSON', taxIdType: 'CEDULA', rncValid: false};
  assert.deepEqual(institutionIdentityProblems({...person, effective: true}), []);
  assert.deepEqual(institutionIdentityProblems({...person, linkPending: true}).map(p => [p.code, p.editable]), [['INSTITUTION_LINK_PENDING', false]]);
  assert.match(institutionIdentityProblems(person)[0]!.message, /institución que representas/);
});

test('vinculación: RNC con dígito verificador, confirmación explícita y al menos un documento', () => {
  const base = {legalName: 'Cooperativa Sintética', taxId: '401007551', representativeRole: 'Presidente', documentIds: ['3f1d1a4e-2b7c-4a5e-9a1f-0c2d3e4f5a6b'],
    ownerConfirmed: true, termsVersion: INSTITUTION_LINK_TERMS_VERSION, idempotencyKey: '7c9e6679-7425-40de-944b-e07fc1f90ae7', password: 'x'};
  assert.equal(institutionLinkSchema.safeParse(base).success, true);
  assert.equal(institutionLinkSchema.safeParse({...base, taxId: '401007552'}).success, false);
  assert.equal(institutionLinkSchema.safeParse({...base, ownerConfirmed: false}).success, false);
  assert.equal(institutionLinkSchema.safeParse({...base, documentIds: []}).success, false);
  assert.equal(institutionLinkSchema.safeParse({...base, status: 'APPROVED'}).success, false, 'el estado nunca viene del cliente');
});

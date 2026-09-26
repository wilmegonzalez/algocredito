import assert from 'node:assert/strict';
import test from 'node:test';
import { registerSchema, normalizeDocumentNumber, registrationNames } from '../src/modules/auth/auth-flow.service.js';
import { resolveIdentityUpdate } from '../src/modules/companies/companies.service.js';

/**
 * Identidad del titular al registrarse: quién contrata es una persona
 * física (cédula) o una empresa (RNC), nunca «sin identificación». Estas
 * pruebas cubren el contrato del registro —combinaciones válidas, imposibles,
 * normalización y mensajes— y la regla de edición posterior.
 */
const publicJwk = { kty: 'EC' as const, crv: 'P-256' as const, x: 'A'.repeat(43), y: 'B'.repeat(43) };
const base = {
  username: 'titular', email: 'titular@example.test', password: 'Una-clave-segura-123', dpopPublicJwk: publicJwk
};

function issues(input: Record<string, unknown>): Record<string, string> {
  const result = registerSchema.safeParse({ ...base, ...input });
  if (result.success) return {};
  return Object.fromEntries(result.error.issues.map((issue) => [issue.path.join('.'), issue.message]));
}

test('PERSON válido: nombre, apellidos y cédula; el documento se normaliza a dígitos', () => {
  const parsed = registerSchema.parse({
    ...base, customerType: 'PERSON', documentType: 'CEDULA', documentNumber: '001-1234567-3',
    firstName: 'María', lastName: 'Pérez'
  });
  assert.equal(normalizeDocumentNumber(parsed.documentNumber), '00112345673');
  assert.deepEqual(registrationNames(parsed), { legalName: 'María Pérez', organizationName: 'María Pérez', ownerName: 'María Pérez' });
  // Con o sin guiones es el mismo documento.
  assert.equal(normalizeDocumentNumber('00112345673'), normalizeDocumentNumber('001-1234567-3'));
});

test('COMPANY válido: razón social y RNC; el nombre comercial es opcional y la persona de contacto obligatoria', () => {
  const parsed = registerSchema.parse({
    ...base, customerType: 'COMPANY', documentType: 'RNC', documentNumber: '130-86234-6',
    legalName: 'Inversiones Ejemplo, S.R.L.', tradeName: 'Ejemplo', name: 'Luis Gómez'
  });
  assert.deepEqual(registrationNames(parsed), { legalName: 'Inversiones Ejemplo, S.R.L.', organizationName: 'Ejemplo', ownerName: 'Luis Gómez' });
  assert.equal(issues({ customerType: 'COMPANY', documentType: 'RNC', documentNumber: '130862346', legalName: 'Empresa Prueba' })['name'],
    'Indica la persona de contacto de la empresa.');
});

test('sin tipo de cliente se rechaza con su mensaje', () => {
  assert.equal(issues({ documentType: 'CEDULA', documentNumber: '00112345673' })['customerType'], 'Selecciona el tipo de cliente.');
});

test('PERSON sin cédula, COMPANY sin RNC y documento vacío se rechazan diciendo para quién', () => {
  assert.equal(issues({ customerType: 'PERSON', documentType: 'CEDULA', firstName: 'Ana', lastName: 'Reyes' })['documentNumber'],
    'La cédula es obligatoria para una persona física.');
  assert.equal(issues({ customerType: 'PERSON', documentType: 'CEDULA', documentNumber: '   ', firstName: 'Ana', lastName: 'Reyes' })['documentNumber'],
    'La cédula es obligatoria para una persona física.');
  assert.equal(issues({ customerType: 'COMPANY', documentType: 'RNC', legalName: 'Empresa', name: 'Luis' })['documentNumber'],
    'El RNC es obligatorio para una empresa.');
  assert.equal(issues({ customerType: 'PERSON', documentType: 'CEDULA', documentNumber: '00112345673' })['firstName'],
    'El nombre es obligatorio para una persona física.');
  assert.equal(issues({ customerType: 'COMPANY', documentType: 'RNC', documentNumber: '130862346', name: 'Luis' })['legalName'],
    'La razón social es obligatoria para una empresa.');
});

test('las combinaciones imposibles se rechazan: PERSON+RNC y COMPANY+CEDULA', () => {
  assert.equal(issues({ customerType: 'PERSON', documentType: 'RNC', documentNumber: '130862346', firstName: 'Ana', lastName: 'Reyes' })['documentType'],
    'Una persona física se identifica con su cédula, no con un RNC.');
  assert.equal(issues({ customerType: 'COMPANY', documentType: 'CEDULA', documentNumber: '00112345673', legalName: 'Empresa', name: 'Luis' })['documentType'],
    'Una empresa se identifica con su RNC, no con una cédula.');
});

test('un documento inválido se explica; uno normalizable se acepta', () => {
  assert.equal(issues({ customerType: 'PERSON', documentType: 'CEDULA', documentNumber: '001-1234567-8', firstName: 'Ana', lastName: 'Reyes' })['documentNumber'],
    'La cédula no es válida. Verifica los 11 dígitos y su verificador.');
  assert.equal(issues({ customerType: 'COMPANY', documentType: 'RNC', documentNumber: '130862347', legalName: 'Empresa', name: 'Luis' })['documentNumber'],
    'El RNC no es válido. Verifica los 9 dígitos y su verificador.');
  assert.deepEqual(issues({ customerType: 'COMPANY', documentType: 'RNC', documentNumber: ' 130-86234-6 ', legalName: 'Empresa', name: 'Luis' }), {});
  assert.equal(issues({ customerType: 'PERSON', documentType: 'CEDULA', documentNumber: '00112345673', firstName: 'Ana', lastName: 'Reyes', phone: '555-0199' })['phone'],
    'Indica un teléfono dominicano válido (809, 829 u 849).');
});

test('edición posterior: declarada y vinculada no cambia; declarada sin vincular sigue coherente; legacy conserva su libertad', () => {
  const declared = { entityType: 'PERSON', taxIdType: 'CEDULA', taxId: '00112345673', identityDeclaredAt: '2026-09-18T00:00:00Z', identityLocked: true };
  const legalName = 'María Pérez';
  // Mismos datos (aunque lleguen con guiones): no es un cambio.
  assert.deepEqual(resolveIdentityUpdate(declared, { entityType: 'PERSON', taxIdType: 'CEDULA', taxId: '001-1234567-3', legalName }),
    { entityType: 'PERSON', taxIdType: 'CEDULA', taxId: '00112345673', declare: true });
  // Persona física ↔ empresa, cédula ↔ RNC o el número: bloqueado.
  assert.deepEqual(resolveIdentityUpdate(declared, { entityType: 'COMPANY', taxIdType: 'RNC', taxId: '130862346', legalName }), { error: 'TENANT_IDENTITY_LOCKED' });
  assert.deepEqual(resolveIdentityUpdate(declared, { entityType: 'PERSON', taxIdType: 'CEDULA', taxId: '40200000005', legalName }), { error: 'TENANT_IDENTITY_LOCKED' });
  assert.deepEqual(resolveIdentityUpdate(declared, { entityType: 'PERSON', taxIdType: '', taxId: '', legalName }), { error: 'TENANT_IDENTITY_LOCKED' });

  // Declarada pero aún sin facturación: puede corregirse, nunca quedar sin identificación ni incoherente.
  const unlocked = { ...declared, identityLocked: false };
  assert.deepEqual(resolveIdentityUpdate(unlocked, { entityType: 'COMPANY', taxIdType: 'RNC', taxId: '130-86234-6', legalName }),
    { entityType: 'COMPANY', taxIdType: 'RNC', taxId: '130862346', declare: true });
  assert.equal((resolveIdentityUpdate(unlocked, { entityType: 'PERSON', taxIdType: '', taxId: '', legalName }) as { error: string }).error, 'TENANT_IDENTITY_INVALID');
  assert.equal((resolveIdentityUpdate(unlocked, { entityType: 'COMPANY', taxIdType: 'CEDULA', taxId: '00112345673', legalName }) as { error: string }).error, 'TENANT_IDENTITY_INVALID');
  assert.equal((resolveIdentityUpdate(unlocked, { entityType: 'PERSON', taxIdType: 'CEDULA', taxId: '00112345673', legalName: '' }) as { error: string }).error, 'TENANT_LEGAL_NAME_REQUIRED');

  // Tenant anterior a 133: sin identificación sigue siendo válido y no se declara nada.
  const legacy = { entityType: 'COMPANY', taxIdType: null, taxId: null, identityDeclaredAt: null, identityLocked: false };
  assert.deepEqual(resolveIdentityUpdate(legacy, { entityType: 'COMPANY', taxIdType: '', taxId: '' }),
    { entityType: 'COMPANY', taxIdType: '', taxId: '', declare: false });
  // Y si completa una identidad coherente, queda declarada desde ese momento (normalizada).
  assert.deepEqual(resolveIdentityUpdate(legacy, { entityType: 'COMPANY', taxIdType: 'RNC', taxId: '130-86234-6', legalName: 'Empresa de Prueba' }),
    { entityType: 'COMPANY', taxIdType: 'RNC', taxId: '130862346', declare: true });
  assert.equal((resolveIdentityUpdate(legacy, { entityType: 'COMPANY', taxIdType: 'RNC', taxId: '130-86234-6', legalName: ' ' }) as { error: string }).error, 'TENANT_LEGAL_NAME_REQUIRED');
});

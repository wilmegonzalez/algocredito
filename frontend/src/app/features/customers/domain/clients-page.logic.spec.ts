import { formatMoneyBreakdown } from '../../../shared/utils/currency';
import {
  REASON_MIN_LENGTH
} from '../../../shared/utils/reason';
import type { Client } from '../models/customers.models';
import {
  canAssignLoanToClient,
  canReopenClient,
  canReviewClient,
  clientActiveCreditLabel,
  clientApiErrorMessage,
  clientApprovalLabel,
  clientDestructiveConfirmation,
  clientDestructiveErrorMessage,
  clientDestructiveRequirement,
  clientDestructiveSuccessMessage,
  clientFormFullName,
  clientInitials,
  clientLifecycleReasonRequirement,
  clientReviewSuccessMessage,
  clientsAfterSave,
  clientsWithChanges,
  clientSaveErrorMessage,
  clientSaveSuccessMessage,
  createClientDestructivePayload,
  createClientForm,
  createClientPayload,
  createEmptyClientForm,
  normalizeClientDocumentFields,
  normalizeClientLifecycleReason,
  updateClientPayload
} from './clients-page.logic';
import type { ClientForm } from './clients-page.types';

describe('clients page domain', () => {
  it('crea formularios nuevos y de edición con los valores vigentes', () => {
    const first = createEmptyClientForm();
    const second = createEmptyClientForm();

    expect(first).toEqual({
      partyType: 'PERSON',
      legalName: '',
      tradeName: '',
      firstName: '',
      lastName: '',
      documentType: 'CEDULA',
      documentNumber: '',
      issuingCountry: '',
      phone: '',
      email: '',
      occupation: '',
      address: '',
      province: '',
      municipality: '',
      sector: '',
      notes: '',
      status: 'ACTIVE'
    });
    expect(first).not.toBe(second);

    expect(createClientForm(buildClient({
      firstName: 'Ana',
      lastName: 'Pérez',
      documentType: 'PASSPORT',
      documentNumber: undefined,
      issuingCountry: undefined,
      email: undefined,
      address: undefined,
      province: undefined,
      municipality: undefined,
      sector: undefined,
      occupation: undefined,
      notes: undefined,
      status: 'INACTIVE'
    }))).toEqual({
      partyType: 'PERSON',
      legalName: '',
      tradeName: '',
      firstName: 'Ana',
      lastName: 'Pérez',
      documentType: 'PASSPORT',
      documentNumber: '',
      issuingCountry: '',
      phone: '809-555-0101',
      email: '',
      occupation: '',
      address: '',
      province: '',
      municipality: '',
      sector: '',
      notes: '',
      status: 'INACTIVE'
    });
  });

  it('normaliza documento y construye payloads sin mutar el formulario', () => {
    const form = populatedForm();
    const passport = normalizeClientDocumentFields(form);

    expect(passport).toEqual({
      documentNumber: '',
      issuingCountry: 'DO'
    });
    expect(form.documentNumber).toBe('001-0000000-1');

    const cedula = normalizeClientDocumentFields({
      ...form,
      documentType: 'CEDULA'
    });
    expect(cedula.documentNumber).toBe('');
    expect(cedula.issuingCountry).toBe('');

    const createPayload = createClientPayload(form);
    expect(createPayload).toEqual({
      firstName: 'Ana',
      lastName: 'Pérez',
      documentType: 'PASSPORT',
      documentNumber: '001-0000000-1',
      issuingCountry: 'DO',
      phone: '809-555-0101',
      email: 'ana@example.com',
      occupation: 'Comerciante',
      address: 'Calle 1',
      province: 'Santo Domingo',
      municipality: 'Santo Domingo Este',
      sector: 'Ensanche Ozama',
      notes: 'Cliente preferente'
    });
    expect('status' in createPayload).toBeFalse();
    // Una persona envía el mismo cuerpo de siempre, sin campos de empresa.
    const { partyType: _party, legalName: _legal, tradeName: _trade, ...personFields } = form;
    expect(updateClientPayload(form)).toEqual(personFields);
    expect(updateClientPayload(form) as unknown).not.toBe(form);
  });

  it('K1: una empresa envía RNC, razón social y contacto, sin nombre de persona', () => {
    const company: ClientForm = {
      ...createEmptyClientForm('COMPANY'),
      legalName: 'Distribuidora Caribe, S.R.L.', tradeName: 'Caribe Express',
      documentNumber: '1-01-00001-5', phone: '809-555-0111', email: 'empresa@example.com',
      firstName: 'ignorado', lastName: 'ignorado', occupation: 'ignorada'
    };
    expect(company.documentType).toBe('RNC');
    const created = createClientPayload(company);
    expect(created).toEqual(jasmine.objectContaining({
      partyType: 'COMPANY', documentType: 'RNC', documentNumber: '1-01-00001-5',
      legalName: 'Distribuidora Caribe, S.R.L.', tradeName: 'Caribe Express'
    }));
    expect('firstName' in created || 'lastName' in created || 'occupation' in created).toBeFalse();
    const updated = updateClientPayload(company);
    expect('partyType' in updated || 'firstName' in updated).toBeFalse();
    expect(updated['status']).toBe('ACTIVE');
  });

  it('actualiza la lista con el mismo orden al guardar', () => {
    // La busqueda ya no se filtra aqui: la resuelve PostgreSQL sobre la
    // tabla entera, no sobre la pagina que llego.
    const ana = buildClient({
      id: 'client-1',
      firstName: 'Ana',
      lastName: 'Pérez',
      documentNumber: '001-0000000-1'
    });
    const luis = buildClient({
      id: 'client-2',
      firstName: 'Luis',
      lastName: 'Díaz',
      phone: '829-555-0202'
    });

    const created = buildClient({ id: 'client-3', firstName: 'Marta' });
    expect(clientsAfterSave([ana, luis], created, false))
      .toEqual([created, ana, luis]);

    const saved = buildClient({ ...ana, firstName: 'Ana María' });
    expect(clientsAfterSave([ana, luis], saved, true))
      .toEqual([saved, luis]);
    expect(clientsWithChanges([ana, luis], luis.id, {
      assignedToId: 'collector-1',
      assignedToName: 'Cobrador Uno'
    })[1]).toEqual(jasmine.objectContaining({
      id: luis.id,
      assignedToId: 'collector-1',
      assignedToName: 'Cobrador Uno'
    }));
  });

  it('mantiene la elegibilidad visual para asignar préstamos', () => {
    const eligible = buildClient({
      status: 'ACTIVE',
      approvalStatus: 'APPROVED',
      documentNumber: undefined,
      email: undefined,
      address: undefined
    });
    const optionalPolicies = {
      requireClientDocument: false,
      requireClientEmail: false,
      requireClientAddress: false
    };

    expect(canAssignLoanToClient(eligible, true)).toBeTrue();
    expect(canAssignLoanToClient(eligible, true, optionalPolicies)).toBeTrue();
    expect(canAssignLoanToClient(eligible, false, optionalPolicies)).toBeFalse();
    expect(canAssignLoanToClient(eligible, true, {
      ...optionalPolicies,
      requireClientDocument: true
    })).toBeFalse();
    expect(canAssignLoanToClient({
      ...eligible,
      documentNumber: '001',
      email: 'ana@example.com',
      address: 'Calle 1'
    }, true, {
      requireClientDocument: true,
      requireClientEmail: true,
      requireClientAddress: true
    })).toBeTrue();
    expect(canAssignLoanToClient({
      ...eligible,
      isArchived: true
    }, true, optionalPolicies)).toBeFalse();
    expect(canAssignLoanToClient({
      ...eligible,
      approvalStatus: 'REJECTED'
    }, true, optionalPolicies)).toBeFalse();
  });

  it('mantiene las reglas de revisión y reapertura', () => {
    const pending = buildClient({
      approvalStatus: 'PENDING_APPROVAL',
      createdById: 'creator-1'
    });

    expect(canReviewClient(pending, false, 'ADMIN', 'reviewer-1')).toBeFalse();
    expect(canReviewClient(pending, true, 'ADMIN', 'creator-1')).toBeFalse();
    expect(canReviewClient(pending, true, 'ADMIN', 'reviewer-1')).toBeTrue();
    expect(canReviewClient(pending, true, 'OWNER', 'creator-1')).toBeTrue();
    expect(canReviewClient({
      ...pending,
      approvalStatus: 'APPROVED'
    }, true, 'OWNER', 'creator-1')).toBeFalse();
    expect(canReviewClient({
      ...pending,
      isAnonymized: true
    }, true, 'OWNER', 'creator-1')).toBeFalse();

    const rejected = buildClient({ approvalStatus: 'REJECTED' });
    expect(canReopenClient(rejected, true)).toBeTrue();
    expect(canReopenClient(rejected, false)).toBeFalse();
    expect(canReopenClient({ ...rejected, isArchived: true }, true)).toBeFalse();
  });

  it('normaliza y valida los motivos de ciclo de vida', () => {
    expect(normalizeClientLifecycleReason('  corrección  '))
      .toBe('corrección');
    expect(normalizeClientLifecycleReason(null)).toBe('');
    expect(clientLifecycleReasonRequirement('')).toBe(
      `Escribe un motivo de al menos ${REASON_MIN_LENGTH} caracteres.`
    );
    expect(clientLifecycleReasonRequirement('12')).toBe(
      `Escribe un motivo de al menos ${REASON_MIN_LENGTH} caracteres.`
    );
    expect(clientLifecycleReasonRequirement('12345')).toBe('');
  });

  it('valida y normaliza las acciones destructivas sin cambiar sus frases', () => {
    expect(clientDestructiveConfirmation('ANONYMIZE')).toBe('ANONIMIZAR');
    expect(clientDestructiveConfirmation('PURGE'))
      .toBe('ELIMINAR DEFINITIVAMENTE');

    const input = {
      reason: '  corrección duplicada  ',
      currentPassword: 'secret',
      confirmation: ' ANONIMIZAR '
    };
    expect(clientDestructiveRequirement('ANONYMIZE', input)).toBe('');
    expect(createClientDestructivePayload('ANONYMIZE', input)).toEqual({
      reason: 'corrección duplicada',
      currentPassword: 'secret',
      confirmation: 'ANONIMIZAR'
    });
    expect(clientDestructiveRequirement('PURGE', input)).toBe(
      'Completa los datos y escribe exactamente “ELIMINAR DEFINITIVAMENTE”.'
    );
    expect(clientDestructiveRequirement('ANONYMIZE', {
      ...input,
      reason: 'corto'
    })).toBe(
      'Completa los datos y escribe exactamente “ANONIMIZAR”.'
    );
  });

  it('conserva nombres, iniciales, importes y etiquetas de resultado', () => {
    const client = buildClient({
      firstName: 'Ana',
      lastName: 'Pérez',
      activeCreditByCurrency: [{ currency: 'USD', amount: 1250 }]
    });
    expect(clientFormFullName(populatedForm())).toBe('Ana Pérez');
    expect(clientInitials(client)).toBe('AP');
    expect(clientApprovalLabel('RETURNED_FOR_CORRECTION'))
      .toBe('Devuelto para corrección');
    expect(clientActiveCreditLabel(client, 'DOP')).toBe(
      formatMoneyBreakdown(client.activeCreditByCurrency, 'DOP')
    );
    expect(clientSaveSuccessMessage(true, 'PENDING_APPROVAL'))
      .toBe('Cliente corregido y enviado nuevamente a aprobación.');
    expect(clientSaveSuccessMessage(false, 'APPROVED'))
      .toBe('Cliente creado y aprobado automáticamente como propietario.');
    expect(clientReviewSuccessMessage('APPROVE'))
      .toBe('Cliente aprobado y habilitado correctamente.');
    expect(clientReviewSuccessMessage('REJECT')).toBe('Cliente rechazado.');
    expect(clientDestructiveSuccessMessage('PURGE'))
      .toBe('Cliente eliminado definitivamente.');
  });

  it('prioriza los errores del API en el mismo orden', () => {
    expect(clientApiErrorMessage(
      { error: { message: 'No autorizado.' } },
      'Error alterno.'
    )).toBe('No autorizado.');
    expect(clientApiErrorMessage({}, 'Error alterno.')).toBe('Error alterno.');

    expect(clientSaveErrorMessage({
      error: {
        errors: { firstName: ['Nombre inválido.'] },
        globalErrors: ['Error global.'],
        message: 'Error general.'
      }
    })).toBe('Nombre inválido.');
    expect(clientSaveErrorMessage({
      error: { globalErrors: ['Error global.'], message: 'Error general.' }
    })).toBe('Error global.');
    expect(clientSaveErrorMessage({ error: { message: 'Error general.' } }))
      .toBe('Error general.');
    expect(clientSaveErrorMessage({}))
      .toBe('No pudimos guardar el cliente.');

    expect(clientDestructiveErrorMessage({
      error: { reasons: ['Tiene préstamos.', 'Tiene pagos.'] }
    })).toBe('Tiene préstamos. Tiene pagos.');
    expect(clientDestructiveErrorMessage({ error: { message: 'Bloqueado.' } }))
      .toBe('Bloqueado.');
    expect(clientDestructiveErrorMessage({}))
      .toBe('No pudimos completar la operación.');
  });
});

function populatedForm(): ClientForm {
  return {
    partyType: 'PERSON',
    legalName: '',
    tradeName: '',
    firstName: 'Ana',
    lastName: 'Pérez',
    documentType: 'PASSPORT',
    documentNumber: '001-0000000-1',
    issuingCountry: 'DO',
    phone: '809-555-0101',
    email: 'ana@example.com',
    occupation: 'Comerciante',
    address: 'Calle 1',
    province: 'Santo Domingo',
    municipality: 'Santo Domingo Este',
    sector: 'Ensanche Ozama',
    notes: 'Cliente preferente',
    status: 'ACTIVE'
  };
}

function buildClient(overrides: Partial<Client> = {}): Client {
  return {
    id: 'client-1',
    documentType: 'CEDULA',
    documentNumber: '001-0000000-1',
    firstName: 'Ana',
    lastName: 'Pérez',
    phone: '809-555-0101',
    email: 'ana@example.com',
    address: 'Calle 1',
    status: 'ACTIVE',
    approvalStatus: 'APPROVED',
    createdById: 'creator-1',
    createdAt: '2026-07-30T12:00:00.000Z',
    loanCount: 0,
    activeCreditByCurrency: [],
    ...overrides
  };
}

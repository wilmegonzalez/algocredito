import type { Branch } from '../../organization/models/organization.models';
import {
  REASON_MIN_LENGTH
} from '../../../shared/utils/reason';
import type {
  GeolocationCaptureDraft,
  GeolocationRecord
} from '../../geolocation/models/geolocation.models';
import {
  createClientLocationState,
  createDisabledClientGeolocationResponse,
  createEmptyClientLoansResponse
} from './client-detail.factories';
import {
  clientApprovalActionLabel,
  clientApprovalStatusLabel,
  clientDefaultLocationName,
  clientDetailDate,
  clientDetailDateTime,
  clientDocumentFileSize,
  clientDocumentLabel,
  clientLoanStatusLabel,
  clientLocationAddress,
  clientLocationStatusLabel,
  clientLocationTypeLabel
} from './client-detail.labels';
import {
  activeClientBranches,
  clientDocumentUploadMetadata,
  clientGeolocationRecordsQuery,
  clientLocationCapturePayload,
  clientLocationCorrectionPayload,
  clientLocationSelection
} from './client-detail.mappers';
import {
  clientDetailApiErrorMessage,
  normalizeClientDetailReason,
  normalizeClientLocationName
} from './client-detail.normalizers';
import {
  clientBranchTransferRequirement,
  clientLocationCorrectionRequirement,
  currentClientLocation,
  isMatchingCurrentClientLocation,
  selectedClientBranch
} from './client-detail.predicates';

describe('client detail domain', () => {
  it('crea estados iniciales independientes con la paginación vigente', () => {
    const loans = createEmptyClientLoansResponse();
    const secondLoans = createEmptyClientLoansResponse();
    expect(loans).toEqual({
      items: [],
      pagination: { page: 1, limit: 20, total: 0, totalPages: 1 }
    });
    expect(loans.items).not.toBe(secondLoans.items);
    expect(loans.pagination).not.toBe(secondLoans.pagination);

    const geolocation = createDisabledClientGeolocationResponse();
    const secondGeolocation = createDisabledClientGeolocationResponse();
    expect(geolocation).toEqual({
      enabled: false,
      purpose: '',
      coordinatePrecision: 'APPROXIMATE',
      map: {
        enabled: false,
        provider: 'NONE',
        externalLinksEnabled: false
      },
      disclaimer: '',
      items: [],
      pagination: { page: 1, limit: 100, total: 0, totalPages: 1 }
    });
    expect(geolocation.items).not.toBe(secondGeolocation.items);
    expect(geolocation.map).not.toBe(secondGeolocation.map);
  });

  it('crea el estado de ubicación con su nombre funcional', () => {
    expect(createClientLocationState()).toEqual({
      locationType: 'PRIMARY_ADDRESS',
      locationName: 'Casa',
      locationCorrectionReason: ''
    });
    expect(createClientLocationState('WORK_ADDRESS')).toEqual({
      locationType: 'WORK_ADDRESS',
      locationName: 'Trabajo',
      locationCorrectionReason: ''
    });
    expect(createClientLocationState('GUARANTEE').locationName)
      .toBe('Ubicación');
  });

  it('normaliza nombres y motivos sin modificar el texto de payload original', () => {
    expect(normalizeClientLocationName('  Casa   Principal  '))
      .toBe('casa principal');
    expect(normalizeClientDetailReason('  Corrección autorizada  '))
      .toBe('Corrección autorizada');
    expect(clientDetailApiErrorMessage(
      { error: { message: 'Acceso rechazado.' } },
      'Error alterno.'
    )).toBe('Acceso rechazado.');
    expect(clientDetailApiErrorMessage({}, 'Error alterno.'))
      .toBe('Error alterno.');
  });

  it('encuentra solo la versión vigente del tipo y nombre seleccionados', () => {
    const historical = buildLocation({
      id: 'historical',
      isCurrent: false,
      locationLabel: 'Casa Principal'
    });
    const work = buildLocation({
      id: 'work',
      locationType: 'WORK_ADDRESS',
      locationLabel: 'Casa Principal'
    });
    const current = buildLocation({
      id: 'current',
      locationLabel: 'CASA PRINCIPAL'
    });

    expect(currentClientLocation(
      [historical, work, current],
      'PRIMARY_ADDRESS',
      '  Casa   Principal '
    )).toBe(current);
    expect(isMatchingCurrentClientLocation(
      historical,
      'PRIMARY_ADDRESS',
      'casa principal'
    )).toBeFalse();
    expect(currentClientLocation(
      [current],
      'PRIMARY_ADDRESS',
      'Otra casa'
    )).toBeUndefined();
  });

  it('valida transferencia y resuelve la sucursal elegida', () => {
    const active = buildBranch({ id: 'active', status: 'ACTIVE' });
    const inactive = buildBranch({ id: 'inactive', status: 'INACTIVE' });
    const branches = [active, inactive];

    expect(activeClientBranches(branches)).toEqual([active]);
    expect(branches).toEqual([active, inactive]);
    expect(clientBranchTransferRequirement('', 'Motivo válido'))
      .toBe('Selecciona la nueva sucursal responsable.');
    expect(clientBranchTransferRequirement('active', ' 12 '))
      .toBe(`Indica un motivo de al menos ${REASON_MIN_LENGTH} caracteres.`);
    expect(clientBranchTransferRequirement('active', ' Cambio ')).toBe('');
    expect(selectedClientBranch(branches, 'active')).toBe(active);
    expect(selectedClientBranch(branches, 'missing')).toBeUndefined();
  });

  it('construye consultas y payloads de geolocalización exactos', () => {
    const draft = buildLocationDraft();

    expect(clientGeolocationRecordsQuery('client-1')).toEqual({
      clientId: 'client-1',
      currentOnly: false,
      page: 1,
      limit: 100
    });
    expect(clientLocationCapturePayload(draft, 'client-1')).toEqual({
      ...draft,
      subjectType: 'CLIENT',
      clientId: 'client-1'
    });
    expect(clientLocationCorrectionPayload(
      draft,
      'client-1',
      '  Dirección actualizada  '
    )).toEqual({
      ...draft,
      subjectType: 'CLIENT',
      clientId: 'client-1',
      reason: 'Dirección actualizada'
    });
    expect(draft).toEqual(buildLocationDraft());
  });

  it('exige motivo únicamente al corregir una ubicación vigente', () => {
    const current = buildLocation();
    expect(clientLocationCorrectionRequirement(undefined, '')).toBe('');
    expect(clientLocationCorrectionRequirement(current, ' 12 '))
      .toBe('Indica el motivo de la corrección.');
    expect(clientLocationCorrectionRequirement(current, ' Cambio ')).toBe('');
  });

  it('mapea selección y metadatos documentales sin inventar campos', () => {
    const location = buildLocation({
      locationType: 'DOCUMENT_DELIVERY',
      locationLabel: 'Oficina principal'
    });
    expect(clientLocationSelection(location)).toEqual({
      locationType: 'DOCUMENT_DELIVERY',
      locationName: 'Oficina principal',
      locationCorrectionReason: ''
    });

    expect(clientDocumentUploadMetadata({
      documentType: 'PASSPORT',
      issuingCountry: 'DO'
    }, '')).toEqual({
      documentType: 'PASSPORT',
      issuingCountry: 'DO',
      expiresOn: undefined
    });
    expect(clientDocumentUploadMetadata({
      documentType: 'CEDULA',
      issuingCountry: undefined
    }, '2030-08-01').expiresOn).toBe('2030-08-01');
  });

  it('conserva etiquetas de documento, préstamo y aprobación', () => {
    expect(clientDocumentLabel(null)).toBe('Sin documento');
    expect(clientDocumentLabel({
      documentType: 'PASSPORT',
      documentNumber: 'RD123'
    })).toBe('Pasaporte RD123');
    expect(clientDocumentLabel({
      documentType: 'CEDULA',
      documentNumber: '001'
    })).toBe('Cédula 001');
    expect(clientLoanStatusLabel('APPROVED_PENDING_DOCUMENTS'))
      .toBe('FALTAN DOCUMENTOS');
    expect(clientLoanStatusLabel('ACTIVE')).toBe('DESEMBOLSADO');
    expect(clientLoanStatusLabel('CUSTOM')).toBe('CUSTOM');
    expect(clientApprovalActionLabel('AUTO_APPROVED'))
      .toBe('Aprobación automática del propietario');
    expect(clientApprovalActionLabel('CUSTOM')).toBe('CUSTOM');
    expect(clientApprovalStatusLabel('RETURNED_FOR_CORRECTION'))
      .toBe('Devuelto');
  });

  it('conserva etiquetas y direcciones de geolocalización', () => {
    expect(clientDefaultLocationName('DOCUMENT_DELIVERY'))
      .toBe('Entrega de documentos');
    expect(clientLocationTypeLabel('WORK_ADDRESS')).toBe('Dirección laboral');
    expect(clientLocationTypeLabel('VEHICLE')).toBe('VEHICLE');
    expect(clientLocationStatusLabel('VERIFIED_IN_PERSON'))
      .toBe('Verificada presencialmente');
    expect(clientLocationStatusLabel('CUSTOM')).toBe('CUSTOM');

    expect(clientLocationAddress({
      writtenAddress: 'Calle 1',
      sector: 'Sector',
      municipality: 'Municipio',
      province: 'Provincia'
    })).toBe('Calle 1');
    expect(clientLocationAddress({
      sector: 'Sector',
      municipality: 'Municipio',
      province: 'Provincia'
    })).toBe('Sector, Municipio, Provincia');
    expect(clientLocationAddress({})).toBe('Sin dirección escrita');
  });

  it('formatea fechas y tamaños con los umbrales vigentes', () => {
    expect(clientDetailDate(null)).toBe('—');
    expect(clientDetailDate('2026-08-01')).toBe(
      new Intl.DateTimeFormat('es-DO', {
        day: 'numeric',
        month: 'short',
        year: 'numeric'
      }).format(new Date('2026-08-01T12:00:00'))
    );
    const timestamp = '2026-08-01T16:30:00.000Z';
    expect(clientDetailDateTime(timestamp)).toBe(
      new Intl.DateTimeFormat('es-DO', {
        dateStyle: 'medium',
        timeStyle: 'short'
      }).format(new Date(timestamp))
    );
    expect(clientDocumentFileSize(0)).toBe('0 KB');
    expect(clientDocumentFileSize(1)).toBe('1 KB');
    expect(clientDocumentFileSize(1_048_575)).toBe('1024 KB');
    expect(clientDocumentFileSize(1_048_576)).toBe('1.0 MB');
  });
});

function buildBranch(overrides: Partial<Branch> = {}): Branch {
  return {
    id: 'branch-1',
    code: 'MAIN',
    name: 'Principal',
    isMain: true,
    isPrimary: true,
    currency: 'DOP',
    status: 'ACTIVE',
    timezone: 'America/Santo_Domingo',
    createdAt: '2026-08-01T12:00:00.000Z',
    updatedAt: '2026-08-01T12:00:00.000Z',
    ...overrides
  };
}

function buildLocation(
  overrides: Partial<GeolocationRecord> = {}
): GeolocationRecord {
  return {
    id: 'location-1',
    clientId: 'client-1',
    subjectType: 'CLIENT',
    locationType: 'PRIMARY_ADDRESS',
    locationLabel: 'Casa',
    latitude: 18.48,
    longitude: -69.9,
    accuracyMeters: 20,
    capturedAt: '2026-08-01T12:00:00.000Z',
    receivedAt: '2026-08-01T12:00:01.000Z',
    source: 'BROWSER_GEOLOCATION',
    consentObtained: true,
    verificationStatus: 'RECORDED_BY_USER',
    riskFlags: [],
    isCurrent: true,
    clientName: 'Ana Pérez',
    capturedBy: 'Operador',
    coordinatesRestricted: false,
    ...overrides
  };
}

function buildLocationDraft(): GeolocationCaptureDraft {
  return {
    locationType: 'PRIMARY_ADDRESS',
    locationLabel: 'Casa',
    latitude: 18.48,
    longitude: -69.9,
    accuracyMeters: 20,
    capturedAt: '2026-08-01T12:00:00.000Z',
    source: 'BROWSER_GEOLOCATION',
    writtenAddress: 'Calle 1',
    province: 'Santo Domingo',
    municipality: 'Santo Domingo Este',
    sector: 'Ensanche Ozama',
    consentObtained: true,
    consentBasis: 'Consentimiento explícito',
    observations: '',
    evidenceIds: [],
    offlineId: 'offline-1'
  };
}

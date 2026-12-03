import type { Branch } from '../../organization/models/organization.models';
import type { Client } from '../models/customers.models';
import type {
  GeolocationCaptureDraft,
  GeolocationRecord
} from '../../geolocation/models/geolocation.models';
import { normalizeClientDetailReason } from './client-detail.normalizers';
import type {
  ClientDocumentUploadMetadata,
  ClientGeolocationRecordsQuery,
  ClientLocationCapturePayload,
  ClientLocationCorrectionPayload,
  ClientLocationState
} from './client-detail.types';

export function activeClientBranches(
  branches: readonly Branch[]
): Branch[] {
  return branches.filter((branch) => branch.status === 'ACTIVE');
}

export function clientGeolocationRecordsQuery(
  clientId: string
): ClientGeolocationRecordsQuery {
  return { clientId, currentOnly: false, page: 1, limit: 100 };
}

export function clientLocationCapturePayload(
  draft: GeolocationCaptureDraft,
  clientId: string
): ClientLocationCapturePayload {
  return { ...draft, subjectType: 'CLIENT', clientId };
}

export function clientLocationCorrectionPayload(
  draft: GeolocationCaptureDraft,
  clientId: string,
  reason: string
): ClientLocationCorrectionPayload {
  return {
    ...clientLocationCapturePayload(draft, clientId),
    reason: normalizeClientDetailReason(reason)
  };
}

export function clientDocumentUploadMetadata(
  client: Pick<Client, 'documentType' | 'issuingCountry'>,
  expiresOn: string
): ClientDocumentUploadMetadata {
  return {
    documentType: client.documentType === 'PASSPORT' ? 'PASSPORT' : 'CEDULA',
    issuingCountry: client.issuingCountry,
    expiresOn: expiresOn || undefined
  };
}

export function clientLocationSelection(
  location: Pick<GeolocationRecord, 'locationType' | 'locationLabel'>
): ClientLocationState {
  return {
    locationType: location.locationType,
    locationName: location.locationLabel,
    locationCorrectionReason: ''
  };
}

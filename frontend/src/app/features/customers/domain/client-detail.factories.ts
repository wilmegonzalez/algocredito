import type {
  ClientLoansResponse
} from '../models/customers.models';
import type {
  GeolocationRecordsResponse,
  GeolocationType
} from '../../geolocation/models/geolocation.models';
import { clientDefaultLocationName } from './client-detail.labels';
import type { ClientLocationState } from './client-detail.types';

export function createEmptyClientLoansResponse(): ClientLoansResponse {
  return {
    items: [],
    pagination: { page: 1, limit: 20, total: 0, totalPages: 1 }
  };
}

export function createDisabledClientGeolocationResponse(): GeolocationRecordsResponse {
  return {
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
  };
}

export function createClientLocationState(
  locationType: GeolocationType = 'PRIMARY_ADDRESS'
): ClientLocationState {
  return {
    locationType,
    locationName: clientDefaultLocationName(locationType),
    locationCorrectionReason: ''
  };
}

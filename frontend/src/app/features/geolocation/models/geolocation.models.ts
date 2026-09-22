export type GeolocationSubjectType = 'CLIENT' | 'COLLATERAL' | 'COLLECTION_ACTION';

export type GeolocationType =
  | 'PRIMARY_ADDRESS'
  | 'WORK_ADDRESS'
  | 'GUARANTEE'
  | 'VEHICLE'
  | 'COLLECTION_VISIT'
  | 'DOCUMENT_DELIVERY'
  | 'IN_PERSON_VERIFICATION';

export type GeolocationStatus =
  | 'RECORDED_BY_USER'
  | 'CAPTURED_DURING_VISIT'
  | 'PENDING_VERIFICATION'
  | 'VERIFIED_IN_PERSON'
  | 'INCONSISTENT'
  | 'REQUIRES_REVIEW';

export interface GeolocationSettings {
  isEnabled: boolean;
  purpose: string;
  retentionDays: number;
  warnAccuracyMeters: number;
  rejectAccuracyMeters: number;
  requireConsent: boolean;
  mapProvider: 'NONE' | 'OPENSTREETMAP' | 'CUSTOM';
  geocodingProvider: 'NONE' | 'NOMINATIM' | 'CUSTOM';
  configuredAt?: string;
  updatedAt: string;
  map?: {
    enabled: boolean;
    provider?: string;
    externalLinksEnabled?: boolean;
    message?: string;
  };
}

export interface GeolocationCaptureDraft {
  locationType: GeolocationType;
  locationLabel: string;
  latitude: number;
  longitude: number;
  accuracyMeters: number;
  capturedAt: string;
  source: 'BROWSER_GEOLOCATION' | 'MOBILE_GPS' | 'MANUAL_COORDINATES' | 'IMPORTED';
  writtenAddress?: string;
  province?: string;
  municipality?: string;
  sector?: string;
  consentObtained: boolean;
  consentBasis?: string;
  observations?: string;
  evidenceIds: string[];
  offlineId: string;
}

export interface GeolocationRecord {
  id: string;
  clientId: string;
  loanId?: string;
  collateralId?: string;
  collectionActionId?: string;
  subjectType: GeolocationSubjectType;
  locationType: GeolocationType;
  locationLabel: string;
  latitude: number | null;
  longitude: number | null;
  accuracyMeters: number | null;
  capturedAt: string;
  receivedAt: string;
  source: string;
  writtenAddress?: string;
  province?: string;
  municipality?: string;
  sector?: string;
  consentObtained: boolean;
  verificationStatus: GeolocationStatus;
  riskFlags: string[];
  isCurrent: boolean;
  supersedesId?: string;
  clientName: string;
  loanNumber?: string;
  capturedBy: string;
  coordinatesRestricted: boolean;
}

export interface GeolocationRecordsResponse {
  enabled: boolean;
  purpose: string;
  coordinatePrecision: 'EXACT' | 'APPROXIMATE';
  map?: {
    enabled: boolean;
    provider?: string;
    externalLinksEnabled?: boolean;
    message?: string;
  };
  disclaimer: string;
  items: GeolocationRecord[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

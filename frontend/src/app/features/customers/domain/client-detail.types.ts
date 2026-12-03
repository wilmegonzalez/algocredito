import type {
  GeolocationCaptureDraft,
  GeolocationType
} from '../../geolocation/models/geolocation.models';

export type ClientDetailTab =
  | 'general'
  | 'loans'
  | 'documents'
  | 'locations'
  | 'approval'
  | 'accounts'
  | 'guarantees'
  | 'company'
  | 'structure'
  | 'representation'
  | 'beneficial'
  | 'financing'
  | 'activity';

export type ClientDocumentSide = 'FRONT' | 'BACK';

export interface ClientLocationState {
  locationType: GeolocationType;
  locationName: string;
  locationCorrectionReason: string;
}

export interface ClientGeolocationRecordsQuery {
  clientId: string;
  currentOnly: false;
  page: 1;
  limit: 100;
}

export type ClientLocationCapturePayload = GeolocationCaptureDraft & {
  subjectType: 'CLIENT';
  clientId: string;
};

export type ClientLocationCorrectionPayload = ClientLocationCapturePayload & {
  reason: string;
};

export interface ClientDocumentUploadMetadata {
  /** Documento de identidad de una persona; una empresa usa su expediente societario. */
  documentType: 'CEDULA' | 'PASSPORT';
  issuingCountry?: string;
  expiresOn?: string;
}

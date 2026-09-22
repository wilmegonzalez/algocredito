import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type { GeolocationCaptureDraft, GeolocationRecord, GeolocationRecordsResponse, GeolocationSettings, GeolocationStatus, GeolocationSubjectType } from '../models/geolocation.models';

@Injectable({ providedIn: 'root' })
export class GeolocationApiService extends ApiClient {
  geolocationSettings() {
      return this.http.get<GeolocationSettings>(`${this.base}/geolocation/settings`);
    }

  updateGeolocationSettings(
      body: Omit<GeolocationSettings, 'configuredAt' | 'updatedAt' | 'map'>
    ) {
      return this.http.put<GeolocationSettings>(
        `${this.base}/geolocation/settings`,
        body
      );
    }

  geolocationRecords(filters: {
      clientId?: string;
      loanId?: string;
      locationType?: string;
      verificationStatus?: string;
      province?: string;
      municipality?: string;
      sector?: string;
      currentOnly?: boolean;
      page?: number;
      limit?: number;
    } = {}) {
      return this.http.get<GeolocationRecordsResponse>(
        `${this.base}/geolocation/records`,
        { params: this.optionalParams(filters) }
      );
    }

  captureGeolocation(body: GeolocationCaptureDraft & {
      subjectType: GeolocationSubjectType;
      clientId: string;
      loanId?: string;
      collateralId?: string;
      collectionActionId?: string;
    }) {
      return this.http.post<GeolocationRecord & {
        warning?: string;
        disclaimer: string;
      }>(`${this.base}/geolocation/records`, body);
    }

  correctGeolocation(
      id: string,
      body: GeolocationCaptureDraft & {
        subjectType: GeolocationSubjectType;
        clientId: string;
        loanId?: string;
        collateralId?: string;
        collectionActionId?: string;
        reason: string;
      }
    ) {
      return this.http.post<GeolocationRecord & {
        warning?: string;
        disclaimer: string;
      }>(`${this.base}/geolocation/records/${id}/corrections`, body);
    }

  verifyGeolocation(id: string, status: GeolocationStatus, notes: string) {
      return this.http.post<{
        id: string;
        verificationStatus: GeolocationStatus;
        verifiedAt: string;
        disclaimer: string;
      }>(`${this.base}/geolocation/records/${id}/verification`, { status, notes });
    }
}

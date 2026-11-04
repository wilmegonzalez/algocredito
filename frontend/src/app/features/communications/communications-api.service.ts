import { Injectable } from '@angular/core';
import { ApiClient } from '../../core/http/api-client';
import type { ClientCommunicationPreference, CommunicationHistory, CommunicationSettings, CommunicationStatus } from './communications.models';

@Injectable({ providedIn: 'root' })
export class CommunicationsApiService extends ApiClient {
  settings() {
    return this.http.get<CommunicationSettings>(`${this.base}/communications/settings`);
  }

  saveRule(eventCode: string, body: { enabled: boolean; reminderDays?: number | null; subjectTemplate?: string | null; bodyTemplate?: string | null; expectedVersion: number }) {
    return this.http.put<{ eventCode: string; enabled: boolean; version: number }>(`${this.base}/communications/rules/${eventCode}`, body);
  }

  preview(eventCode: string, subject: string, body: string) {
    return this.http.post<{ problems: Array<{ field: string; message: string }>; subject: string | null; text: string | null }>(
      `${this.base}/communications/rules/${eventCode}/preview`, { subject, body });
  }

  history(filters: { page: number; status?: CommunicationStatus | ''; eventCode?: string }) {
    const params: Record<string, string> = { page: String(filters.page), limit: '25' };
    if (filters.status) params['status'] = filters.status;
    if (filters.eventCode) params['eventCode'] = filters.eventCode;
    return this.http.get<CommunicationHistory>(`${this.base}/communications/history`, { params });
  }

  resend(id: string) {
    return this.http.post<{ ok: boolean }>(`${this.base}/communications/${id}/resend`, {});
  }

  clientPreference(clientId: string) {
    return this.http.get<ClientCommunicationPreference>(`${this.base}/clients/${clientId}/communication-preference`);
  }

  saveClientPreference(clientId: string, emailOptOut: boolean) {
    return this.http.put<{ emailOptOut: boolean }>(`${this.base}/clients/${clientId}/communication-preference`, { emailOptOut });
  }
}

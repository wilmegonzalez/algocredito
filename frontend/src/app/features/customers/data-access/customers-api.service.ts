import { HttpHeaders, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type { Client, ClientApprovalEvent, ClientAssignee, ClientIdentityDocument, ClientLifecycleEligibility, ClientGuaranteesPage, ClientsPage } from '../models/customers.models';
import { LoansApiService } from '../../loans/data-access/loans-api.service';

@Injectable({ providedIn: 'root' })
export class CustomersApiService extends ApiClient {
  private readonly loansApi = inject(LoansApiService);

  clients(
    search = '', includeArchived = false, approval = '', page = 1, limit = 25
  ) {
      return this.http.get<ClientsPage>(`${this.base}/clients`, {
        params: new HttpParams()
          .set('search', search)
          .set('includeArchived', includeArchived)
          // El estado de aprobación se filtra en PostgreSQL: hacerlo aquí solo
          // acotaría la página descargada.
          .set('approval', approval)
          .set('page', page)
          .set('limit', limit)
      });
    }

  client(clientId: string) {
      return this.http.get<Client>(`${this.base}/clients/${clientId}`);
    }

  clientLoans(clientId: string, status = '', page = 1, limit = 20) {
    return this.loansApi.clientLoans(clientId, status, page, limit);
  }

  clientGuarantees(clientId: string, page: number) {
    return this.http.get<ClientGuaranteesPage>(`${this.base}/clients/${clientId}/guarantees`, { params: { page } });
  }

  clientDocuments(clientId: string, includeHistory = true) {
      return this.http.get<ClientIdentityDocument[]>(
        `${this.base}/clients/${clientId}/documents`,
        { params: new HttpParams().set('includeHistory', includeHistory) }
      );
    }

  uploadClientDocument(
      clientId: string,
      side: 'FRONT' | 'BACK',
      file: File,
      metadata: {
        documentType: 'CEDULA' | 'PASSPORT';
        issuingCountry?: string;
        expiresOn?: string;
      }
    ) {
      const headers = new HttpHeaders({
        'Content-Type': file.type,
        'X-Original-File-Name': file.name,
        'X-Document-Type': metadata.documentType,
        ...(metadata.issuingCountry
          ? { 'X-Issuing-Country': metadata.issuingCountry }
          : {}),
        ...(metadata.expiresOn ? { 'X-Expires-On': metadata.expiresOn } : {})
      });
      return this.http.put<ClientIdentityDocument>(
        `${this.base}/clients/${clientId}/documents/${side}`,
        file,
        { headers }
      );
    }

  clientDocumentContent(documentId: string, download = false) {
      return this.http.get(
        `${this.base}/client-documents/${documentId}/content`,
        {
          params: new HttpParams().set('download', download ? '1' : '0'),
          responseType: 'blob'
        }
      );
    }

  createClient(body: Record<string, unknown>) {
      return this.http.post<Client>(`${this.base}/clients`, body);
    }

  updateClient(clientId: string, body: Record<string, unknown>) {
      return this.http.patch<Client>(`${this.base}/clients/${clientId}`, body);
    }

  reviewClient(
      clientId: string,
      action: 'APPROVE' | 'REJECT' | 'RETURN',
      notes?: string
    ) {
      return this.http.post<Partial<Client>>(
        `${this.base}/clients/${clientId}/review`,
        { action, notes }
      );
    }

  reopenClient(clientId: string, reason: string) {
      return this.http.post<Partial<Client>>(
        `${this.base}/clients/${clientId}/reopen`,
        { reason }
      );
    }

  clientLifecycle(clientId: string) {
      return this.http.get<ClientLifecycleEligibility>(
        `${this.base}/clients/${clientId}/lifecycle`
      );
    }

  archiveClient(clientId: string, reason: string) {
      return this.http.post<{ archived: true; isArchived: true }>(
        `${this.base}/clients/${clientId}/archive`,
        { reason }
      );
    }

  restoreClient(clientId: string, reason: string) {
      return this.http.post<{ restored: true; isArchived: false }>(
        `${this.base}/clients/${clientId}/restore`,
        { reason }
      );
    }

  anonymizeClient(
      clientId: string,
      body: { reason: string; currentPassword: string; confirmation: string }
    ) {
      return this.http.post(
        `${this.base}/clients/${clientId}/anonymize`,
        body
      );
    }

  purgeClient(
      clientId: string,
      body: { reason: string; currentPassword: string; confirmation: string }
    ) {
      return this.http.post(
        `${this.base}/clients/${clientId}/purge`,
        body
      );
    }

  clientApprovalHistory(clientId: string) {
      return this.http.get<ClientApprovalEvent[]>(
        `${this.base}/clients/${clientId}/approval-history`
      );
    }

  /**
   * Comprueba si una identificación ya está registrada, antes de enviar.
   * La validación definitiva sigue siendo la del backend al crear.
   */
  clientDocumentAvailability(params: {
      documentType: string;
      documentNumber: string;
      issuingCountry?: string;
      excludeClientId?: string;
    }) {
      const query = new URLSearchParams({
        documentType: params.documentType,
        documentNumber: params.documentNumber
      });
      if (params.issuingCountry) query.set('issuingCountry', params.issuingCountry);
      if (params.excludeClientId) query.set('excludeClientId', params.excludeClientId);
      return this.http.get<{
        available: boolean;
        existing: {
          id: string; name: string; status: string; isArchived: boolean;
        } | null;
      }>(`${this.base}/clients/document-availability?${query.toString()}`);
    }

  clientAssignees() {
      return this.http.get<ClientAssignee[]>(`${this.base}/client-assignees`);
    }

  assignClient(clientId: string, assignedToId: string | null) {
      return this.http.patch<Partial<Client>>(
        `${this.base}/clients/${clientId}/assignment`,
        { assignedToId }
      );
    }
}

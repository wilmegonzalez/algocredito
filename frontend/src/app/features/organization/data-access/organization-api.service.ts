import { HttpParams } from '@angular/common/http';
import { tap } from 'rxjs';
import { Injectable, inject } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import { CatalogCacheService } from '../../../shared/services/catalog-cache.service';
import type { Branch, BranchContextResponse, BranchMetric, BranchesResponse, CompanySettings, EmailSettingsResponse } from '../models/organization.models';

@Injectable({ providedIn: 'root' })
export class OrganizationApiService extends ApiClient {
  private readonly catalogs = inject(CatalogCacheService);

  branchContext() {
      return this.http.get<BranchContextResponse>(`${this.base}/branches/context`);
    }

  /**
   * Configuración del correo saliente. La respuesta nunca trae la
   * contraseña, solo `hasPassword` para saber si hay una guardada.
   */
  emailSettings() {
      return this.http.get<EmailSettingsResponse>(`${this.base}/email/settings`);
    }

  saveEmailSettings(body: Record<string, unknown>) {
      return this.http.put<EmailSettingsResponse>(`${this.base}/email/settings`, body);
    }

  verifyEmailSettings() {
      return this.http.post<{ ok: boolean }>(`${this.base}/email/settings/verify`, {});
    }

  setEmailEnabled(enabled: boolean) {
      return this.http.put<{ enabled: boolean }>(`${this.base}/email/enabled`, { enabled });
    }

  testEmailSettings(to: string) {
      return this.http.post<{ ok: boolean; to: string }>(
        `${this.base}/email/settings/test`, { to }
      );
    }

  /**
   * Sucursales. Es un catálogo: casi cada pantalla lo pide y cambia una vez
   * al mes, así que se sirve desde la caché durante unos minutos. Cualquier
   * alta o cambio la invalida más abajo.
   */
  branches(includeArchived = false, page = 1, limit = 50) {
      return this.catalogs.read<BranchesResponse>({
        catalog: 'branches',
        params: { includeArchived, page, limit },
        load: () => this.http.get<BranchesResponse>(`${this.base}/branches`, {
          params: new HttpParams()
            .set('includeArchived', includeArchived)
            .set('page', page)
            .set('limit', limit)
        })
      });
    }

  createBranch(body: Record<string, unknown>) {
      return this.http.post<Branch>(`${this.base}/branches`, body)
        .pipe(tap(() => this.catalogs.invalidate('branches')));
    }

  updateBranch(branchId: string, body: Record<string, unknown>) {
      return this.http.patch<Branch>(`${this.base}/branches/${branchId}`, body)
        .pipe(tap(() => this.catalogs.invalidate('branches')));
    }

  changeBranchStatus(
      branchId: string,
      action: 'ACTIVATE' | 'DEACTIVATE' | 'ARCHIVE',
      reason: string
    ) {
      return this.http.post<Branch>(
        `${this.base}/branches/${branchId}/status`,
        { action, reason }
      ).pipe(tap(() => this.catalogs.invalidate('branches')));
    }

  makeMainBranch(branchId: string, reason: string) {
      return this.http.post<Branch>(
        `${this.base}/branches/${branchId}/main`,
        { reason }
      ).pipe(tap(() => this.catalogs.invalidate('branches')));
    }

  branchMetrics() {
      return this.http.get<BranchMetric[]>(`${this.base}/branches/metrics`);
    }

  memberBranches(membershipId: string) {
      return this.http.get<{
        membershipId: string;
        userId: string;
        userName: string;
        assignments: Array<{
          branchId: string;
          branchCode: string;
          branchName: string;
          isPrimary: boolean;
          revokedAt?: string;
        }>;
      }>(`${this.base}/users/${membershipId}/branches`);
    }

  updateMemberBranches(
      membershipId: string,
      body: {
        branchIds: string[];
        primaryBranchId: string;
        reason: string;
      }
    ) {
      return this.http.put(
        `${this.base}/users/${membershipId}/branches`,
        body
      );
    }

  transferClientBranch(clientId: string, newBranchId: string, reason: string) {
      return this.http.post(
        `${this.base}/clients/${clientId}/branch-transfer`,
        { newBranchId, reason }
      );
    }

  transferLoanBranch(loanId: string, newBranchId: string, reason: string) {
      return this.http.post(
        `${this.base}/loans/${loanId}/branch-transfer`,
        { newBranchId, reason }
      );
    }

  organizationSettings() {
      return this.http.get<CompanySettings>(`${this.base}/organization-settings`);
    }

  uploadReportLogo(file: File) {
    return this.http.post<{ id: string }>(`${this.base}/organization-settings/report-logo`, file,
      { headers: { 'Content-Type': 'image/jpeg' } });
  }

  updateOrganizationSettings(body: Omit<CompanySettings, 'id' | 'updatedAt'>) {
      return this.http.patch<CompanySettings>(`${this.base}/organization-settings`, body);
    }
}

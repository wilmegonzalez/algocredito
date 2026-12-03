import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type {
  ComplianceCatalog, ComplianceEvent, ComplianceOverview, ComplianceProfile, CompliancePolicy, ConfidentialAccess,
  Designation, EvidenceItem, GovernanceSummary, RetentionRule, RetentionStatus
} from '../domain/compliance.models';

import type { RiskDossier, RiskFollowUp } from '../domain/risk.models';

export type EvidenceTarget = 'PROFILE' | 'DESIGNATION' | 'POLICY_VERSION' | 'KYC_INCOME' | 'KYC_FUNDS' | 'KYC_ACTIVITY' | 'KYC_DUE_DILIGENCE' | 'INVESTIGATION' | 'PROGRAM_ITEM';

@Injectable({ providedIn: 'root' })
export class ComplianceApiService extends ApiClient {
  private readonly root = `${this.base}/compliance`;

  riskDossier(clientId: string, beforeVersion?: number) {
    return this.http.get<RiskDossier>(`${this.base}/clients/${clientId}/compliance/risk`, {
      params: beforeVersion ? { beforeVersion } : {}
    });
  }
  prepareRisk(clientId: string, body: Record<string, unknown>) {
    return this.http.post<{id: string}>(`${this.base}/clients/${clientId}/compliance/risk`, body);
  }
  reviewRisk(clientId: string, assessmentId: string, decision: 'APPROVED' | 'RETURNED', reason: string) {
    return this.http.post(`${this.base}/clients/${clientId}/compliance/risk/${assessmentId}/review`, { decision, reason });
  }
  riskFollowUp(page: number) {
    return this.http.get<{items: RiskFollowUp[]; hasMore: boolean}>(`${this.root}/risk-follow-up`, { params: { page } });
  }

  overview() { return this.http.get<ComplianceOverview>(`${this.root}/overview`); }
  catalog(jurisdiction = 'DO') { return this.http.get<ComplianceCatalog>(`${this.root}/catalog`, { params: { jurisdiction } }); }

  profiles() { return this.http.get<{ items: ComplianceProfile[] }>(`${this.root}/profiles`); }
  proposeProfile(body: Record<string, unknown>) { return this.http.post<{ id: string; version: number }>(`${this.root}/profiles`, body); }
  decideProfile(id: string, action: 'approve' | 'reject' | 'withdraw', reason: string, expectedVersion: number) {
    return this.http.post<{ id: string }>(`${this.root}/profiles/${id}/${action}`, { reason, expectedVersion });
  }

  designations() {
    return this.http.get<{ items: Designation[]; members: Array<{ userId: string; name: string; canConfirm: boolean; canPropose?: boolean }>; summary: GovernanceSummary }>(`${this.root}/designations`);
  }
  proposeDesignation(body: Record<string, unknown>) { return this.http.post<{ id: string }>(`${this.root}/designations`, body); }
  transitionDesignation(id: string, action: 'confirm' | 'reject' | 'withdraw' | 'revoke', reason: string, expectedVersion: number) {
    return this.http.post<{ id: string; confirmerRecentlyAdded?: boolean }>(`${this.root}/designations/${id}/${action}`, { reason, expectedVersion });
  }
  confidentialStatus() { return this.http.get<ConfidentialAccess>(`${this.root}/confidential/status`); }
  confidentialWorkspace() {
    return this.http.get<ConfidentialAccess & { cases: unknown[]; reports: unknown[]; availableFrom: Record<string, string> }>(`${this.root}/confidential/workspace`);
  }

  policies() { return this.http.get<{ items: CompliancePolicy[]; canPrepare: boolean }>(`${this.root}/policies`); }
  createPolicy(body: Record<string, unknown>) { return this.http.post<{ id: string }>(`${this.root}/policies`, body); }
  draftPolicyVersion(policyId: string, body: Record<string, unknown>) { return this.http.post<{ id: string }>(`${this.root}/policies/${policyId}/versions`, body); }
  transitionPolicyVersion(id: string, action: 'approve' | 'reject' | 'withdraw' | 'revoke', reason: string, expectedVersion: number) {
    return this.http.post<{ id: string }>(`${this.root}/policy-versions/${id}/${action}`, { reason, expectedVersion });
  }

  evidence(target: EvidenceTarget, id: string) { return this.http.get<{ items: EvidenceItem[]; canUpload: boolean }>(`${this.root}/evidence/${target}/${id}`); }
  uploadEvidence(target: EvidenceTarget, id: string, file: File, title: string, key: string) {
    return this.http.post<{ id: string }>(`${this.root}/evidence/${target}/${id}`, file, {
      headers: {
        'Content-Type': file.type, 'X-Document-Title': encodeURIComponent(title),
        'X-Original-File-Name': encodeURIComponent(file.name), 'Idempotency-Key': key
      }
    });
  }
  evidenceContent(target: EvidenceTarget, id: string, evidenceId: string, download = false) {
    return this.http.get(`${this.root}/evidence/${target}/${id}/${evidenceId}/content`, {
      params: download ? { download: '1' } : {}, responseType: 'blob'
    });
  }

  retention() { return this.http.get<{ status: RetentionStatus; rules: RetentionRule[] }>(`${this.root}/retention`); }
  events(page: number, pageSize = 25) {
    return this.http.get<{ items: ComplianceEvent[]; total: number; page: number; pageSize: number }>(`${this.root}/events`, { params: { page, pageSize } });
  }
}

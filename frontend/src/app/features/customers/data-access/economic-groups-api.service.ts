import { HttpHeaders } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';

export const RELATIONSHIPS = {
  OWNERSHIP: 'Propiedad', CONTROL: 'Control', LINK: 'Vinculación', DEPENDENCY: 'Dependencia económica'
};
export type RelationshipKind = keyof typeof RELATIONSHIPS;
export interface GroupMember {
  clientId: string;
  name: string;
  partyType: 'PERSON' | 'COMPANY' | null;
  sector: string | null;
}
export interface GroupRelationship {
  fromId: string;
  toId: string;
  kind: RelationshipKind;
  ownership: string | null;
  evidenceId: string;
  evidenceSource: 'GROUP' | 'KYB';
  note: string;
}
export interface GroupProposal {
  groupId?: string;
  expectedVersion: number;
  name: string;
  validFrom: string;
  validUntil: string | null;
  basis: string;
  members: Array<Pick<GroupMember, 'clientId' | 'sector'>>;
  relationships: GroupRelationship[];
}
export interface GroupVersion extends Omit<GroupProposal, 'expectedVersion' | 'members' | 'groupId'> {
  id: string;
  groupId: string;
  version: number;
  members: GroupMember[];
  status: 'PROPOSED' | 'APPROVED' | 'REJECTED';
  isEffective: boolean;
  independentReviewer: boolean;
  preparedBy: string;
  preparedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
}
export interface GroupEvidence { id: string; title: string; sha256: string; uploadedAt: string }

@Injectable({ providedIn: 'root' })
export class EconomicGroupsApiService extends ApiClient {
  private readonly url = `${this.base}/economic-groups`;
  list(params: Record<string, string | number>) {
    return this.http.get<{ items: GroupVersion[]; hasMore: boolean; canPropose: boolean; canReview: boolean }>(this.url, { params });
  }
  propose(body: GroupProposal) {
    return this.http.post<{ groupId: string }>(this.url, body);
  }
  review(id: string, action: 'APPROVE' | 'REJECT', reason: string) {
    return this.http.post(`${this.url}/${id}/review`, { action, reason });
  }
  evidence() {
    return this.http.get<{ items: GroupEvidence[] }>(`${this.url}/evidence`);
  }
  upload(file: File, title: string) {
    const headers = new HttpHeaders({
      'Content-Type': file.type, 'X-Original-File-Name': encodeURIComponent(file.name),
      'X-Document-Title': encodeURIComponent(title)
    });
    return this.http.post<{ id: string; title: string }>(`${this.url}/evidence`, file, { headers });
  }
  download(id: string) {
    return this.http.get(`${this.url}/evidence/${id}`, { responseType: 'blob' });
  }
}

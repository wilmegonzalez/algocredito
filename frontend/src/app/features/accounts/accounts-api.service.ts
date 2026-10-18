import { HttpParams } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { ApiClient } from '../../core/http/api-client';
import type {
  AccountList, AccountProduct, AccountProductVersionInput, AccountRestriction, AccountsAvailability, AccountStatus,
  AccountTerminology, ApprovedClientOption, ComplianceProfile, DeclarationInput, DeclarationReviewItem, IdentityLink, MyAccount, MyDeclaration, ComplianceProfileInput, CustomerAccount, CustomerAccountDetail, PartyAffiliation
} from './accounts.models';

/** Cliente HTTP de Cuentas de Clientes. No existe ninguna llamada monetaria. */
@Injectable({ providedIn: 'root' })
export class AccountsApi extends ApiClient {
  availability() { return this.http.get<AccountsAvailability>(`${this.base}/accounts/availability`); }
  terminology() { return this.http.get<AccountTerminology>(`${this.base}/accounts/terminology`); }
  saveTerminology(labels: Record<string, string>) {
    return this.http.put<AccountTerminology>(`${this.base}/accounts/terminology`, { labels });
  }
  products() { return this.http.get<{ items: AccountProduct[] }>(`${this.base}/accounts/products`); }
  product(id: string) { return this.http.get<AccountProduct>(`${this.base}/accounts/products/${id}`); }
  createProduct(code: string, productType: string, version: AccountProductVersionInput) {
    return this.http.post<AccountProduct>(`${this.base}/accounts/products`, { code, productType, version });
  }
  publishVersion(id: string, version: AccountProductVersionInput) {
    return this.http.post<AccountProduct>(`${this.base}/accounts/products/${id}/versions`, version);
  }
  changeProductStatus(id: string, status: 'ACTIVE' | 'INACTIVE', reason: string) {
    return this.http.post<AccountProduct>(`${this.base}/accounts/products/${id}/status`, { status, reason });
  }
  accounts(filters: { status?: AccountStatus | ''; search?: string; page?: number; pageSize?: number; clientId?: string } = {}) {
    return this.http.get<AccountList>(`${this.base}/accounts`, { params: this.optionalParams(filters) });
  }
  account(id: string) { return this.http.get<CustomerAccountDetail>(`${this.base}/accounts/${id}`); }
  requestOpening(productId: string, clientId: string, idempotencyKey: string, reason: string | null) {
    return this.http.post<CustomerAccountDetail>(`${this.base}/accounts`, { productId, clientId, idempotencyKey, reason });
  }
  decide(id: string, action: 'approve' | 'reject' | 'suspend' | 'reactivate' | 'close', version: number, reason: string) {
    return this.http.post<CustomerAccountDetail>(`${this.base}/accounts/${id}/${action}`, { version, reason });
  }
  restrict(id: string, version: number, restriction: AccountRestriction, reason: string) {
    return this.http.post<CustomerAccountDetail>(`${this.base}/accounts/${id}/restriction`, { version, restriction, reason });
  }
  /** Clientes aprobados para elegir titular; usa el listado autorizado existente de clientes. */
  approvedClients(search: string) {
    return this.http.get<{ items: ApprovedClientOption[] }>(`${this.base}/clients`, { params: new HttpParams()
      .set('search', search).set('includeArchived', false).set('approval', 'APPROVED').set('page', 1).set('limit', 10) });
  }
  // --- 161: cuentas propias, declaración y conflictos de interés -------------
  myAccounts() { return this.http.get<{ items: MyAccount[] }>(`${this.base}/me/accounts`); }
  myDeclaration() { return this.http.get<MyDeclaration>(`${this.base}/me/conflict-declaration`); }
  submitDeclaration(input: DeclarationInput) { return this.http.post<MyDeclaration>(`${this.base}/me/conflict-declaration`, input); }
  conflicts(status = '') {
    return this.http.get<{ items: IdentityLink[] }>(`${this.base}/identity/conflicts`, { params: this.optionalParams({ status }) });
  }
  resolveConflict(linkId: string, decision: 'CONFIRMED' | 'DISMISSED' | 'ENDED', version: number, reason: string) {
    return this.http.post<{ items: IdentityLink[] }>(`${this.base}/identity/conflicts/${linkId}/resolve`, { decision, version, reason });
  }
  createLink(userId: string, clientId: string, reason: string) {
    return this.http.post<{ items: IdentityLink[] }>(`${this.base}/identity/links`, { userId, clientId, reason });
  }
  declarations() { return this.http.get<{ items: DeclarationReviewItem[] }>(`${this.base}/identity/declarations`); }
  reviewDeclaration(id: string, decision: 'ACCEPTED' | 'RETURNED', reason: string) {
    return this.http.post<{ items: DeclarationReviewItem[] }>(`${this.base}/identity/declarations/${id}/review`, { decision, reason });
  }
  clientAccounts(clientId: string) {
    return this.http.get<{ items: CustomerAccount[] }>(`${this.base}/clients/${clientId}/accounts`);
  }
  affiliations(clientId: string) {
    return this.http.get<{ items: PartyAffiliation[] }>(`${this.base}/clients/${clientId}/affiliations`);
  }
  createAffiliation(clientId: string, startedOn: string, memberReference: string | null) {
    return this.http.post<PartyAffiliation>(`${this.base}/clients/${clientId}/affiliations`, { startedOn, memberReference });
  }
  endAffiliation(clientId: string, affiliationId: string, endedOn: string, reason: string) {
    return this.http.post<PartyAffiliation>(`${this.base}/clients/${clientId}/affiliations/${affiliationId}/end`, { endedOn, reason });
  }
  compliance(clientId: string) { return this.http.get<ComplianceProfile>(`${this.base}/clients/${clientId}/compliance-profile`); }
  prepareCompliance(clientId: string, profile: ComplianceProfileInput) {
    return this.http.post<ComplianceProfile>(`${this.base}/clients/${clientId}/compliance-profile`, profile);
  }
  reviewCompliance(clientId: string, profileId: string, decision: 'APPROVED' | 'RETURNED', reason: string) {
    return this.http.post<ComplianceProfile>(`${this.base}/clients/${clientId}/compliance-profile/${profileId}/review`, { decision, reason });
  }
}

import { HttpHeaders, HttpParams } from '@angular/common/http';
import { Injectable } from '@angular/core';
import type { EnablementView } from './account-enablement.models';
import { ApiClient } from '../../core/http/api-client';
import type { BusinessAuthorities,
  ComplianceSelfReviewPolicy,
  AccountOperation, AccountDeposit, AccountVoucher, DepositContext, DepositInput, DepositPage,
  AccountTransfer, TransferContext, TransferDestination, TransferInput, TransferPage, TransferReversal, TransferReversalPage,
  AutoDebitContext, AutoDebitExecutionPage, AutoDebitMandate, AutoDebitMandateDetail, AutoDebitMandateInput, AutoDebitMandatePage,
  AutoDebitSettings, AutoDebitSettingsInput, AutoDebitAlert, AutoDebitAlertDetail, AutoDebitAlertPage, AutoDebitAlertView,
  AutoDebitExceptionDetail, AutoDebitExceptionFilters, AutoDebitExceptionNote, AutoDebitExceptionPage,
  AutoDebitAlertPriority, AccountInterestSummary, InterestTerms, InterestTermsInput, InterestVoucher, PendingInterestReversal,
  ProductInterestTermsView, AccountOpeningContext,
  AccountFeesView, FeeTerms, FeeTermsInput, FeeVoucherDocument, PendingFeeRefund, ProductFeeTermsView,
  AccountBankDepositsView, BankDeposit, BankDepositContext, BankDepositInput, BankDepositVoucherDocument, PendingBankDepositReversal,
  AccountClosing, ClosingCompleteInput, ClosingContext, ClosingInput,
  TransferVoucher, AccountLoanPayment, LoanPaymentContext, LoanPaymentInput, LoanPaymentPage, LoanPaymentVoucher, AccountWithdrawal, WithdrawalContext, WithdrawalExecuteInput, WithdrawalInput, WithdrawalPage, WithdrawalVoucher,
  AccountBalance, AccountHold, AccountList, AccountsSummary, AccountMovementsFilters, AccountMovementsSummary, AccountsDashboard, AccountsDashboardFilters, AccountMovementsDetail, AccountMovementsDetailFilters, AccountActivityState, AccountProduct, AccountProductVersionInput, AccountRestriction, AccountsAvailability, AccountStatus,
  AccountTerminology, ApprovedClientOption, IssuedStatement, IssuedStatementPage, StatementFilters, StatementView, ComplianceProfile, DeclarationInput, DeclarationReviewItem, IdentityLink, MyAccount, MyDeclaration, ComplianceProfileInput, CustomerAccount, CustomerAccountDetail, MovementFilters, MovementPage, PartyAffiliation
} from './accounts.models';

/** Cliente HTTP de Cuentas de Clientes: saldos, retenciones, depósitos (163), retiros (164), estados de cuenta (168), transferencias internas (169), pagos de préstamos desde cuentas (170), sus débitos automáticos (171) e intereses de ahorro (173). */
@Injectable({ providedIn: 'root' })
export class AccountsApi extends ApiClient {
  enablementOverview(){return this.http.get<EnablementView>(`${this.base}/accounts/enablement`);}
  updateOperatorName(body:unknown){return this.http.post<{version:number}>(`${this.base}/accounts/enablement/operator-name`,body);}
  saveEnablement(type:string,body:unknown){return this.http.post(`${this.base}/accounts/enablement/${encodeURIComponent(type)}`,body);}
  requestInstitutionLink(body:unknown){return this.http.post<{id:string;status:string;version:number}>(`${this.base}/accounts/enablement/institution`,body);}
  endInstitutionLink(id:string,kind:'withdraw'|'revoke',body:unknown){return this.http.post(`${this.base}/accounts/enablement/institution/${encodeURIComponent(id)}/${kind==='withdraw'?'retract':'revoke'}`,body);}
  uploadEnablementDocument(file:File,kind:string,reference:string,key:string){return this.http.post<{id:string}>(`${this.base}/accounts/enablement-documents`,file,{headers:new HttpHeaders({'Content-Type':file.type,'X-File-Name':encodeURIComponent(file.name),'X-Document-Kind':kind,'X-Document-Reference':encodeURIComponent(reference),'X-Upload-Key':key})});}
  enablementDocument(id:string){return this.http.get(`${this.base}/accounts/enablement-documents/${id}/content`,{responseType:'blob'});}

  operations(accountId?:string,page=1){return this.http.get<{items:AccountOperation[];total?:number}>(`${this.base}/accounts/${accountId?accountId+'/':''}operations?page=${page}&pageSize=20`);}
  operation(id:string,print=false){return this.http.get<AccountOperation>(`${this.base}/accounts/operations/${id}${print?'?print=1':''}`);}
  operationContext(id:string){return this.http.get<DepositContext>(`${this.base}/accounts/${id}/operations/context`);}
  requestOperation(id:string,payload:unknown){return this.http.post<AccountOperation>(`${this.base}/accounts/${id}/operations`,payload);}
  decideOperation(id:string,action:'approve'|'reject'|'cancel',payload:unknown){return this.http.post<AccountOperation>(`${this.base}/accounts/operations/${id}/${action}`,payload);}
  executeOperation(id:string,payload:unknown){return this.http.post<AccountOperation>(`${this.base}/accounts/operations/${id}/execute`,payload);}
  availability() { return this.http.get<AccountsAvailability>(`${this.base}/accounts/availability`); }
  terminology() { return this.http.get<AccountTerminology>(`${this.base}/accounts/terminology`); }
  saveTerminology(labels: Record<string, string>) {
    return this.http.put<AccountTerminology>(`${this.base}/accounts/terminology`, { labels });
  }
  openingContext(clientId: string) {
    return this.http.get<AccountOpeningContext>(`${this.base}/accounts/opening-context`, { params: new HttpParams().set('clientId', clientId) });
  }
  products() { return this.http.get<{ items: AccountProduct[] }>(`${this.base}/accounts/products`); }
  product(id: string) { return this.http.get<AccountProduct>(`${this.base}/accounts/products/${id}`); }
  createProduct(code: string, productType: string, version: AccountProductVersionInput) {
    return this.http.post<AccountProduct>(`${this.base}/accounts/products`, { code, productType, version });
  }
  /** `expectedVersion`: versión vigente de la que se partió; si otra persona publicó antes, el backend responde 409. */
  publishVersion(id: string, version: AccountProductVersionInput, expectedVersion?: number) {
    return this.http.post<AccountProduct>(`${this.base}/accounts/products/${id}/versions`,
      expectedVersion === undefined ? version : { ...version, expectedVersion });
  }
  changeProductStatus(id: string, status: 'ACTIVE' | 'INACTIVE', reason: string) {
    return this.http.post<AccountProduct>(`${this.base}/accounts/products/${id}/status`, { status, reason });
  }
  accounts(filters: { status?: AccountStatus | ''; search?: string; page?: number; pageSize?: number; clientId?: string; activity?: AccountActivityState | '' } = {}) {
    return this.http.get<AccountList>(`${this.base}/accounts`, { params: this.optionalParams({ ...filters }) });
  }
  /** Totales por moneda del mismo conjunto filtrado del listado (sin paginación). */
  accountsSummary(filters: { clientId?: string; status?: AccountStatus | ''; search?: string; activity?: AccountActivityState | '' } = {}) {
    return this.http.get<AccountsSummary>(`${this.base}/accounts/summary`, { params: this.optionalParams({ ...filters }) });
  }
  /** Reporte de saldos en CSV: todo el resultado filtrado; el servidor rechaza un conjunto demasiado grande. */
  exportAccounts(filters: { status?: AccountStatus | ''; search?: string; activity?: AccountActivityState | '' } = {}) {
    return this.http.get(`${this.base}/accounts/export`, { params: this.optionalParams({ ...filters }), responseType: 'blob' });
  }
  /** Panel de cuentas: indicadores y series del período, agregados en el servidor (solo consulta). */
  accountsDashboard(filters: AccountsDashboardFilters) {
    return this.http.get<AccountsDashboard>(`${this.base}/accounts/dashboard`, { params: this.optionalParams({ ...filters }) });
  }
  /** Reporte de movimientos del período: totales por tipo y moneda, con saldo inicial y final. */
  accountMovementsSummary(filters: AccountMovementsFilters) {
    return this.http.get<AccountMovementsSummary>(`${this.base}/accounts/movements/summary`, { params: this.optionalParams({ ...filters }) });
  }
  /** Cada movimiento del período en CSV; el servidor rechaza un archivo demasiado grande. */
  /** Reporte consolidado: detalle paginado en el servidor con los mismos filtros que el archivo. */
  accountMovementsDetail(filters: AccountMovementsDetailFilters) {
    return this.http.get<AccountMovementsDetail>(`${this.base}/accounts/movements/detail`, { params: this.optionalParams({ ...filters }) });
  }
  exportAccountMovements(filters: AccountMovementsDetailFilters) {
    return this.http.get(`${this.base}/accounts/movements/export`, { params: this.optionalParams({ ...filters }), responseType: 'blob' });
  }
  account(id: string) { return this.http.get<CustomerAccountDetail>(`${this.base}/accounts/${id}`); }
  requestOpening(productId: string, clientId: string, idempotencyKey: string, reason: string | null, businessContractId: string | null = null) {
    return this.http.post<CustomerAccountDetail>(`${this.base}/accounts`, { productId, clientId, idempotencyKey, reason,
      ...(businessContractId ? { businessContractId } : {}) });
  }
  /** K5-B: contratos de apertura aprobados de una empresa que aún no tienen cuenta. */
  businessContracts(clientId: string) {
    return this.http.get<{ items: { id: string; kind: string; title: string; status: string; suspended: boolean; accountId: string | null }[];
      financialOperationsEnabled: boolean }>(`${this.base}/clients/${clientId}/business-savings`);
  }
  decide(id: string, action: 'approve' | 'reject' | 'suspend' | 'reactivate' | 'close', version: number, reason: string) {
    return this.http.post<CustomerAccountDetail>(`${this.base}/accounts/${id}/${action}`, { version, reason });
  }
  restrict(id: string, version: number, restriction: AccountRestriction, reason: string) {
    return this.http.post<CustomerAccountDetail>(`${this.base}/accounts/${id}/restriction`, { version, restriction, reason });
  }
  // --- 162: subledger, historial y retenciones --------------------------------
  balance(id: string, asOf?: string) {
    return this.http.get<AccountBalance>(`${this.base}/accounts/${id}/balance`, { params: this.optionalParams({ asOf }) });
  }
  movements(id: string, filters: MovementFilters = {}) {
    return this.http.get<MovementPage>(`${this.base}/accounts/${id}/movements`, { params: this.optionalParams({ ...filters }) });
  }
  holds(id: string) { return this.http.get<{ items: AccountHold[] }>(`${this.base}/accounts/${id}/holds`); }
  placeHold(id: string, amount: string, reason: string, expiresAt: string | null, idempotencyKey: string) {
    return this.http.post<AccountHold>(`${this.base}/accounts/${id}/holds`, { amount, reason, expiresAt, idempotencyKey });
  }
  releaseHold(id: string, holdId: string, version: number, reason: string) {
    return this.http.post<AccountHold>(`${this.base}/accounts/${id}/holds/${holdId}/release`, { version, reason });
  }
  depositContext(id: string) { return this.http.get<DepositContext>(`${this.base}/accounts/${id}/deposits/context`); }
  deposits(id: string, page = 1) {
    return this.http.get<DepositPage>(`${this.base}/accounts/${id}/deposits`, { params: { page, pageSize: 10 } });
  }
  createDeposit(id: string, input: DepositInput) {
    return this.http.post<AccountDeposit>(`${this.base}/accounts/${id}/deposits`, input);
  }
  voucher(depositId: string) { return this.http.get<AccountVoucher>(`${this.base}/accounts/deposits/${depositId}/voucher`); }
  // 187: cierre con saldo en un paso.
  closingContext(id: string) { return this.http.get<ClosingContext>(`${this.base}/accounts/${id}/closing/context`); }
  closings(id: string) { return this.http.get<{ items: AccountClosing[] }>(`${this.base}/accounts/${id}/closings`); }
  createClosing(id: string, input: ClosingInput) { return this.http.post<AccountClosing>(`${this.base}/accounts/${id}/closings`, input); }
  completeClosing(closingId: string, input: ClosingCompleteInput) {
    return this.http.post<AccountClosing>(`${this.base}/accounts/closings/${closingId}/complete`, input);
  }
  cancelClosing(closingId: string, version: number, reason: string) {
    return this.http.post<AccountClosing>(`${this.base}/accounts/closings/${closingId}/cancel`, { version, reason });
  }
  withdrawalContext(id: string) { return this.http.get<WithdrawalContext>(`${this.base}/accounts/${id}/withdrawals/context`); }
  withdrawals(id: string, page = 1) {
    return this.http.get<WithdrawalPage>(`${this.base}/accounts/${id}/withdrawals`, { params: { page, pageSize: 10 } });
  }
  pendingWithdrawals(page = 1) {
    return this.http.get<WithdrawalPage>(`${this.base}/accounts/withdrawals/pending`, { params: { page, pageSize: 20 } });
  }
  businessAuthorities(id: string) {
    return this.http.get<BusinessAuthorities>(`${this.base}/accounts/${id}/business-authorities`);
  }
  createWithdrawal(id: string, input: WithdrawalInput) {
    return this.http.post<AccountWithdrawal>(`${this.base}/accounts/${id}/withdrawals`, input);
  }
  approveWithdrawal(id: string, version: number, reason: string | null = null) {
    return this.http.post<AccountWithdrawal>(`${this.base}/accounts/withdrawals/${id}/approve`, { version, reason });
  }
  rejectWithdrawal(id: string, version: number, reason: string) {
    return this.http.post<AccountWithdrawal>(`${this.base}/accounts/withdrawals/${id}/reject`, { version, reason });
  }
  cancelWithdrawal(id: string, version: number, reason: string) {
    return this.http.post<AccountWithdrawal>(`${this.base}/accounts/withdrawals/${id}/cancel`, { version, reason });
  }
  executeWithdrawal(id: string, input: WithdrawalExecuteInput) {
    return this.http.post<AccountWithdrawal>(`${this.base}/accounts/withdrawals/${id}/execute`, input);
  }
  withdrawalVoucher(id: string) {
    return this.http.get<WithdrawalVoucher>(`${this.base}/accounts/withdrawals/${id}/voucher`);
  }
  // --- 169: transferencias internas entre cuentas y sus reversos ---------------------
  transferContext(id: string) { return this.http.get<TransferContext>(`${this.base}/accounts/${id}/transfers/context`); }
  transferDestination(id: string, accountNumber: string) {
    return this.http.get<TransferDestination>(`${this.base}/accounts/${id}/transfers/destination`, { params: { accountNumber } });
  }
  transfers(id: string, page = 1) {
    return this.http.get<TransferPage>(`${this.base}/accounts/${id}/transfers`, { params: { page, pageSize: 10 } });
  }
  pendingTransfers(page = 1) {
    return this.http.get<TransferPage>(`${this.base}/accounts/transfers/pending`, { params: { page, pageSize: 20 } });
  }
  createTransfer(id: string, input: TransferInput) {
    return this.http.post<AccountTransfer>(`${this.base}/accounts/${id}/transfers`, input);
  }
  decideTransfer(id: string, action: 'approve' | 'reject' | 'cancel', version: number, reason: string | null) {
    return this.http.post<AccountTransfer>(`${this.base}/accounts/transfers/${id}/${action}`, { version, reason });
  }
  transferVoucher(id: string) { return this.http.get<TransferVoucher>(`${this.base}/accounts/transfers/${id}/voucher`); }
  requestTransferReversal(id: string, reason: string, evidence: string, idempotencyKey: string) {
    return this.http.post<TransferReversal>(`${this.base}/accounts/transfers/${id}/reversals`, { reason, evidence, idempotencyKey });
  }
  pendingTransferReversals(page = 1) {
    return this.http.get<TransferReversalPage>(`${this.base}/accounts/transfer-reversals/pending`, { params: { page, pageSize: 20 } });
  }
  decideTransferReversal(id: string, action: 'approve' | 'reject' | 'cancel', version: number, reason: string | null) {
    return this.http.post<TransferReversal>(`${this.base}/accounts/transfer-reversals/${id}/${action}`, { version, reason });
  }
  transferReversalVoucher(id: string) {
    return this.http.get<TransferVoucher>(`${this.base}/accounts/transfer-reversals/${id}/voucher`);
  }

  // --- 170: pagos de préstamos desde cuentas (cobro canónico con la cuenta como fuente) ---
  loanPaymentContext(loanId: string) {
    return this.http.get<LoanPaymentContext>(`${this.base}/accounts/loan-payments/context`, { params: { loanId } });
  }
  createLoanPayment(accountId: string, input: LoanPaymentInput) {
    return this.http.post<AccountLoanPayment>(`${this.base}/accounts/${accountId}/loan-payments`, input);
  }
  accountLoanPayments(accountId: string, page = 1) {
    return this.http.get<LoanPaymentPage>(`${this.base}/accounts/${accountId}/loan-payments`, { params: { page, pageSize: 10 } });
  }
  pendingLoanPayments(page = 1) {
    return this.http.get<LoanPaymentPage>(`${this.base}/accounts/loan-payments/pending`, { params: { page, pageSize: 20 } });
  }
  decideLoanPayment(id: string, action: 'approve' | 'reject' | 'cancel', version: number, reason: string | null) {
    return this.http.post<AccountLoanPayment>(`${this.base}/accounts/loan-payments/${id}/${action}`, { version, reason });
  }
  loanPaymentVoucher(id: string, reversal = false) {
    return this.http.get<LoanPaymentVoucher>(`${this.base}/accounts/loan-payments/${id}/${reversal ? 'reversal-voucher' : 'voucher'}`);
  }
  // --- 171: débitos automáticos de cuotas (mandato presencial; el cobro lo hace el servidor) ---
  autoDebitSettings() { return this.http.get<AutoDebitSettings>(`${this.base}/accounts/autodebit/settings`); }
  saveAutoDebitSettings(input: AutoDebitSettingsInput) {
    return this.http.put<AutoDebitSettings>(`${this.base}/accounts/autodebit/settings`, input);
  }
  autoDebitContext(loanId: string) {
    return this.http.get<AutoDebitContext>(`${this.base}/accounts/autodebit/context`, { params: { loanId } });
  }
  autoDebitMandates(filters: { status?: string; loanId?: string; accountId?: string; page?: number } = {}) {
    return this.http.get<AutoDebitMandatePage>(`${this.base}/accounts/autodebit/mandates`,
      { params: this.optionalParams({ pageSize: 20, ...filters }) });
  }
  autoDebitMandate(id: string) { return this.http.get<AutoDebitMandateDetail>(`${this.base}/accounts/autodebit/mandates/${id}`); }
  createAutoDebitMandate(input: AutoDebitMandateInput) {
    return this.http.post<AutoDebitMandate>(`${this.base}/accounts/autodebit/mandates`, input);
  }
  transitionAutoDebitMandate(id: string, action: 'approve' | 'reject' | 'suspend' | 'reactivate' | 'revoke', version: number,
    reason: string | null) {
    return this.http.post<AutoDebitMandate>(`${this.base}/accounts/autodebit/mandates/${id}/${action}`, { version, reason });
  }
  autoDebitExecutions(filters: { view?: 'FAILED' | 'OPEN' | 'ALL'; mandateId?: string; status?: string; page?: number } = {}) {
    return this.http.get<AutoDebitExecutionPage>(`${this.base}/accounts/autodebit/executions`,
      { params: this.optionalParams({ pageSize: 20, ...filters }) });
  }
  /** Excepciones de débitos automáticos: consulta y observaciones. No cobran ni reintentan. */
  autoDebitExceptions(filters: AutoDebitExceptionFilters = {}) {
    return this.http.get<AutoDebitExceptionPage>(`${this.base}/accounts/autodebit/exceptions`,
      { params: this.optionalParams({ pageSize: 20, ...filters }) });
  }
  autoDebitException(id: string) { return this.http.get<AutoDebitExceptionDetail>(`${this.base}/accounts/autodebit/exceptions/${id}`); }
  retryAutoDebit(id:string,body:{reason:string;idempotencyKey:string;expectedVersion:number}) {
    return this.http.post<{executionId:string;attemptNo:number;outcome:string;replayed:boolean}>(`${this.base}/accounts/autodebit/exceptions/${id}/retry`,body);
  }
  addAutoDebitExceptionNote(id: string, note: string, idempotencyKey: string) {
    return this.http.post<{ notes: AutoDebitExceptionNote[]; replayed: boolean }>(
      `${this.base}/accounts/autodebit/exceptions/${id}/notes`, { note, idempotencyKey });
  }
  /** 172: bandeja de alertas operativas de débitos automáticos. Reconocer o atender no cobra ni reintenta. */
  autoDebitAlerts(filters: { view?: AutoDebitAlertView; priority?: AutoDebitAlertPriority; loanId?: string; page?: number;
    pageSize?: number } = {}) {
    return this.http.get<AutoDebitAlertPage>(`${this.base}/accounts/autodebit/alerts`,
      { params: this.optionalParams({ pageSize: 20, ...filters }) });
  }
  autoDebitAlert(id: string) { return this.http.get<AutoDebitAlertDetail>(`${this.base}/accounts/autodebit/alerts/${id}`); }
  decideAutoDebitAlert(id: string, action: 'acknowledge' | 'resolve', version: number, note: string | null) {
    return this.http.post<AutoDebitAlert>(`${this.base}/accounts/autodebit/alerts/${id}/${action}`, { version, note });
  }
  myAccountMovements(id: string, filters: MovementFilters = {}) {
    return this.http.get<MovementPage>(`${this.base}/me/accounts/${id}/movements`, { params: this.optionalParams({ ...filters }) });
  }
  // --- 168: estados de cuenta (personal autorizado o titular con vínculo confirmado) ---
  statement(id: string, filters: StatementFilters = {}, self = false) {
    return this.http.get<StatementView>(`${this.base}/${self ? 'me/' : ''}accounts/${id}/statement`, { params: this.optionalParams({ ...filters }) });
  }
  issuedStatements(id: string, page = 1, self = false) {
    return this.http.get<IssuedStatementPage>(`${this.base}/${self ? 'me/' : ''}accounts/${id}/statements`, { params: this.optionalParams({ page, pageSize: 10 }) });
  }
  issueStatement(id: string, from: string, to: string, idempotencyKey: string, self = false) {
    return this.http.post<IssuedStatement>(`${this.base}/${self ? 'me/' : ''}accounts/${id}/statements`, { from, to, idempotencyKey });
  }
  /** PDF reconstruido y verificado por el servidor contra la huella del original. */
  statementPdf(accountId: string, statementId: string, disposition: 'attachment' | 'inline', self = false) {
    const path = self ? `me/accounts/${accountId}/statements/${statementId}/pdf` : `accounts/statements/${statementId}/pdf`;
    return this.http.get(`${this.base}/${path}`, { params: this.optionalParams({ disposition }), responseType: 'blob' });
  }
  statementData(statementId: string, format: 'csv' | 'xlsx') {
    return this.http.get(`${this.base}/accounts/statements/${statementId}/export`, { params: { format }, responseType: 'blob' });
  }
  /** Clientes aprobados para elegir titular; usa el listado autorizado existente de clientes. */
  approvedClients(search: string) {
    return this.http.get<{ items: ApprovedClientOption[] }>(`${this.base}/clients`, { params: new HttpParams()
      .set('search', search).set('includeArchived', false).set('approval', 'APPROVED').set('page', 1).set('limit', 10)
      // K1: una empresa aún no puede ser titular de una cuenta; no se ofrece.
      .set('partyType', 'PERSON') });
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
  createAffiliation(clientId: string, startedOn: string, memberReference: string | null, idempotencyKey?:string) {
    return this.http.post<PartyAffiliation>(`${this.base}/clients/${clientId}/affiliations`, { startedOn, memberReference,...(idempotencyKey?{idempotencyKey}:{}) });
  }
  endAffiliation(clientId: string, affiliationId: string, endedOn: string, reason: string) {
    return this.http.post<PartyAffiliation>(`${this.base}/clients/${clientId}/affiliations/${affiliationId}/end`, { endedOn, reason });
  }
  /** Bandeja de cumplimiento: búsqueda, filtros, orden y paginación los resuelve el servidor. */
  complianceQueue(filters: ComplianceQueueFilters = {}) {
    const { search = '', page = 1, pageSize = 20, ...rest } = filters;
    return this.http.get<ComplianceQueue>(`${this.base}/clients/compliance-reviews`, { params: this.optionalParams({ search, page, pageSize, ...rest }) });
  }
  compliance(clientId: string) { return this.http.get<ComplianceProfile>(`${this.base}/clients/${clientId}/compliance-profile`); }
  prepareCompliance(clientId: string, profile: ComplianceProfileInput) {
    return this.http.post<ComplianceProfile>(`${this.base}/clients/${clientId}/compliance-profile`, profile);
  }
  reviewCompliance(clientId: string, profileId: string, decision: 'APPROVED' | 'RETURNED', reason: string) {
    return this.http.post<ComplianceProfile>(`${this.base}/clients/${clientId}/compliance-profile/${profileId}/review`, { decision, reason });
  }
  // --- 173: intereses de ahorro ---------------------------------------------------
  productInterestTerms(productId: string) {
    return this.http.get<ProductInterestTermsView>(`${this.base}/accounts/products/${productId}/interest-terms`);
  }
  requestInterestTerms(productId: string, input: InterestTermsInput) {
    return this.http.post<{ id: string; replayed: boolean }>(`${this.base}/accounts/products/${productId}/interest-terms`, input);
  }
  pendingInterestTerms() { return this.http.get<{ items: InterestTerms[] }>(`${this.base}/accounts/interest-terms/pending`); }
  decideInterestTerms(termsId: string, action: 'approve' | 'reject' | 'cancel', version: number, reason: string | null) {
    return this.http.post<{ id: string; status: string }>(`${this.base}/accounts/interest-terms/${termsId}/${action}`,
      reason === null ? { version } : { version, reason });
  }
  accountInterest(accountId: string, page = 1) {
    return this.http.get<AccountInterestSummary>(`${this.base}/accounts/${accountId}/interest`, { params: { page, pageSize: 12 } });
  }
  settleInterest(accountId: string, reason: string, idempotencyKey: string) {
    return this.http.post<{ replayed: boolean; postingId: string; amount?: string; voucherNumber?: string | null }>(
      `${this.base}/accounts/${accountId}/interest/settle`, { reason, idempotencyKey });
  }
  requestInterestReversal(postingId: string, reason: string, idempotencyKey: string) {
    return this.http.post<{ id: string; replayed: boolean }>(`${this.base}/accounts/interest-postings/${postingId}/reversals`,
      { reason, idempotencyKey });
  }
  pendingInterestReversals() {
    return this.http.get<{ items: PendingInterestReversal[] }>(`${this.base}/accounts/interest-reversals/pending`);
  }
  decideInterestReversal(reversalId: string, action: 'approve' | 'reject' | 'cancel', version: number, reason: string | null) {
    return this.http.post<{ id: string; status: string }>(`${this.base}/accounts/interest-reversals/${reversalId}/${action}`,
      reason === null ? { version } : { version, reason });
  }
  interestVoucher(postingId: string, reversal = false) {
    return this.http.get<InterestVoucher>(`${this.base}/accounts/interest-postings/${postingId}/voucher`,
      { params: reversal ? { type: 'reversal' } : {} });
  }

  // 188: comisión de mantenimiento mensual. El cobro lo hace solo el proceso automático.
  productFeeTerms(productId: string) {
    return this.http.get<ProductFeeTermsView>(`${this.base}/accounts/products/${productId}/fee-terms`);
  }
  requestFeeTerms(productId: string, input: FeeTermsInput) {
    return this.http.post<{ id: string; replayed: boolean }>(`${this.base}/accounts/products/${productId}/fee-terms`, input);
  }
  pendingFeeTerms() { return this.http.get<{ items: FeeTerms[] }>(`${this.base}/accounts/fee-terms/pending`); }
  decideFeeTerms(termsId: string, action: 'approve' | 'reject' | 'cancel', version: number, reason: string | null) {
    return this.http.post<{ id: string; status: string }>(`${this.base}/accounts/fee-terms/${termsId}/${action}`,
      reason === null ? { version } : { version, reason });
  }
  accountFees(accountId: string, page = 1) {
    return this.http.get<AccountFeesView>(`${this.base}/accounts/${accountId}/fees`, { params: { page, pageSize: 12 } });
  }
  requestFeeRefund(chargeId: string, reason: string, idempotencyKey: string) {
    return this.http.post<{ id: string; replayed: boolean; status: string }>(`${this.base}/accounts/fee-charges/${chargeId}/refunds`,
      { reason, idempotencyKey });
  }
  pendingFeeRefunds() { return this.http.get<{ items: PendingFeeRefund[] }>(`${this.base}/accounts/fee-refunds/pending`); }
  decideFeeRefund(refundId: string, action: 'approve' | 'reject' | 'cancel', version: number, reason: string | null) {
    return this.http.post<{ id: string; status: string; voucherNumber?: string }>(`${this.base}/accounts/fee-refunds/${refundId}/${action}`,
      reason === null ? { version } : { version, reason });
  }
  feeVoucher(chargeId: string) {
    return this.http.get<{ items: FeeVoucherDocument[] }>(`${this.base}/accounts/fee-charges/${chargeId}/voucher`);
  }
  // 189: depósitos por transferencia bancaria y cheque.
  bankDepositContext(accountId: string) {
    return this.http.get<BankDepositContext>(`${this.base}/accounts/${accountId}/bank-deposits/context`);
  }
  accountBankDeposits(accountId: string, page = 1) {
    return this.http.get<AccountBankDepositsView>(`${this.base}/accounts/${accountId}/bank-deposits`, { params: { page, pageSize: 10 } });
  }
  registerBankDeposit(accountId: string, input: BankDepositInput) {
    return this.http.post<BankDeposit & { replayed: boolean }>(`${this.base}/accounts/${accountId}/bank-deposits`, input);
  }
  pendingBankDeposits() { return this.http.get<{ items: BankDeposit[] }>(`${this.base}/accounts/bank-deposits/pending`); }
  confirmBankDeposit(id: string, version: number, bankConfirmation: string) {
    return this.http.post<BankDeposit & { replayed: boolean }>(`${this.base}/accounts/bank-deposits/${id}/confirm`, { version, bankConfirmation });
  }
  closeBankDeposit(id: string, action: 'reject' | 'return', version: number, reason: string) {
    return this.http.post<BankDeposit>(`${this.base}/accounts/bank-deposits/${id}/${action}`, { version, reason });
  }
  requestBankDepositReversal(id: string, reason: string, evidence: string, idempotencyKey: string) {
    return this.http.post<{ id: string; status: string; reviewReason: string | null; replayed: boolean }>(
      `${this.base}/accounts/bank-deposits/${id}/reversals`, { reason, evidence, idempotencyKey });
  }
  pendingBankDepositReversals() {
    return this.http.get<{ items: PendingBankDepositReversal[] }>(`${this.base}/accounts/bank-deposit-reversals/pending`);
  }
  decideBankDepositReversal(id: string, action: 'approve' | 'reject' | 'cancel', version: number, reason: string | null) {
    return this.http.post<{ id: string; status: string; voucherNumber?: string }>(`${this.base}/accounts/bank-deposit-reversals/${id}/${action}`,
      { version, reason });
  }
  bankDepositVoucher(id: string) {
    return this.http.get<{ items: BankDepositVoucherDocument[] }>(`${this.base}/accounts/bank-deposits/${id}/voucher`);
  }
  importBankStatement(bankAccountId:string,csv:string){return this.http.post<{id:string;replayed:boolean}>(`${this.base}/accounts/bank-statements`,{bankAccountId,csv});}
  reviewBankStatement(id:string){return this.http.get<import('./accounts.models').StatementReview>(`${this.base}/accounts/bank-statements/${id}`);}
  confirmBankDepositFromStatement(id:string,version:number,bankConfirmation:string,statementCreditId:string){return this.http.post<unknown>(`${this.base}/accounts/bank-deposits/${id}/confirm`,{version,bankConfirmation,statementCreditId});}
  statementBanks(){return this.http.get<{id:string;name:string;currency:string}[]>(`${this.base}/accounting/bank-accounts`);}
}

export type ComplianceQueueSort = 'preparedAt' | 'client' | 'risk' | 'preparedBy' | 'branch';
export interface ComplianceQueueFilters {
  search?: string; page?: number; pageSize?: number;
  risk?: 'LOW' | 'MEDIUM' | 'HIGH' | ''; branchId?: string; preparedBy?: string;
  sort?: ComplianceQueueSort; order?: 'asc' | 'desc';
}
export interface ComplianceQueueItem {
  id: string; clientId: string; clientName: string; version: number; preparedAt: string;
  preparedById: string; preparedByName: string; riskRating: string; preparedByMe: boolean;
  branchId: string | null; branchName: string | null;
}
export interface ComplianceQueue {
  items: ComplianceQueueItem[]; total: number; page: number; pageSize: number;
  sort: ComplianceQueueSort; order: 'asc' | 'desc';
  selfReviewPolicy?: ComplianceSelfReviewPolicy;
  /** Opciones de filtro del alcance de quien consulta. Los datos de asignación de revisor no existen. */
  filters: { preparers: Array<{ id: string; name: string }>; branches: Array<{ id: string; name: string }> };
}

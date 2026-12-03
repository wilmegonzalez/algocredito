import { HttpHeaders, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { tap } from 'rxjs';
import { ApiClient, type AuditFilters } from '../../../core/http/api-client';
import type { LoansPage, LoanContractTemplate, AmortizationResponse, AmortizationStatus, AmortizationView, Loan, LoanClientOptionsResponse, LoanContract, LoanDetail, LoanDocument, LoanGuarantees, LoanProduct, LoanProductEligibility, BusinessGatesReadiness, BusinessContractSignatures, LoanWorkout, LoanInterestRateChange, LoanInterestRateChangeResult,
  LoanSimulation,
  LoanSimulationRequest, GuaranteeKind, GuaranteeOption, GuaranteeObligation, GuaranteePage
} from '../models/loans.models';
import type { CreditAssessmentHeader, CreditAssessmentInput, CreditAssessmentVersion } from '../models/credit-assessment.models';
import type { AuditResponse } from '../../../shared/models/audit.models';
import { CatalogCacheService } from '../../../shared/services/catalog-cache.service';

@Injectable({ providedIn: 'root' })
export class LoansApiService extends ApiClient {
  private readonly catalogs = inject(CatalogCacheService);

  loans(status = '', q = '', page = 1, limit = 25) {
      return this.http.get<LoansPage>(`${this.base}/loans`, {
        params: new HttpParams()
          .set('status', status === 'OVERDUE' ? '' : status)
          .set('delinquency', status === 'OVERDUE' ? 'OVERDUE' : '')
          .set('q', q)
          .set('page', page)
          .set('limit', limit)
      });
    }

  clientLoans(clientId: string, status = '', page = 1, limit = 20) {
      return this.http.get<LoansPage>(
        `${this.base}/clients/${clientId}/loans`,
        {
          params: new HttpParams()
            .set('status', status)
            .set('page', page)
            .set('limit', limit)
        }
      );
    }

  loanClientOptions(
      search = '',
      page = 1,
      pageSize = 15,
      selectedId?: string
    ) {
      let params = new HttpParams()
        .set('q', search)
        .set('page', page)
        .set('pageSize', pageSize);
      if (selectedId) params = params.set('selectedId', selectedId);
      return this.http.get<LoanClientOptionsResponse>(
        `${this.base}/loan-client-options`,
        { params }
      );
    }

  /**
   * Productos de préstamo. Catálogo: se consulta en cada alta y cambia
   * rara vez, así que se sirve de la caché unos minutos. Crear, editar o
   * desactivar un producto la invalida.
   */
  /** K4-A: elegibilidad por tipo de cliente; no cambia el producto ni las solicitudes. */
  loanProductEligibility(productId: string) {
    return this.http.get<LoanProductEligibility>(`${this.base}/loan-products/${productId}/party-eligibility`);
  }
  /** K4-B: requisitos de una empresa para el producto, monto y plazo; su huella acompaña la solicitud. */
  businessLendingReadiness(clientId: string, query: { productId: string; amount: string; currency: string; termMonths: number }) {
    return this.http.get<BusinessGatesReadiness>(`${this.base}/clients/${clientId}/business-lending/readiness`,
      { params: { ...query, termMonths: String(query.termMonths) } });
  }
  setLoanProductEligibility(productId: string, partyTypes: ('PERSON' | 'COMPANY')[], expectedRevision: number, reason: string) {
    return this.http.post(`${this.base}/loan-products/${productId}/party-eligibility`, { partyTypes, expectedRevision, reason });
  }

  loanProducts(includeInactive = false) {
      return this.catalogs.read<LoanProduct[]>({
        catalog: 'loan-products',
        params: { includeInactive },
        load: () => this.http.get<LoanProduct[]>(
          `${this.base}/loan-products`,
          { params: new HttpParams().set('includeInactive', includeInactive) }
        )
      });
    }

  createLoanProduct(body: Record<string, unknown>) {
      return this.http.post<LoanProduct>(`${this.base}/loan-products`, body)
        .pipe(tap(() => this.catalogs.invalidate('loan-products')));
    }

  updateLoanProduct(productId: string, body: Record<string, unknown>) {
      return this.http.patch<LoanProduct>(
        `${this.base}/loan-products/${productId}`,
        body
      ).pipe(tap(() => this.catalogs.invalidate('loan-products')));
    }

  deactivateLoanProduct(productId: string, reason: string) {
      return this.http.post<{ id: string; isActive: false }>(
        `${this.base}/loan-products/${productId}/deactivate`,
        { reason }
      ).pipe(tap(() => this.catalogs.invalidate('loan-products')));
    }

  loanDetail(loanId: string) {
      return this.http.get<LoanDetail>(`${this.base}/loans/${loanId}`);
    }

  loanAmortization(
      loanId: string,
      filters: {
        view: AmortizationView;
        status?: AmortizationStatus | '';
        from?: string;
        to?: string;
      }
    ) {
      let params = new HttpParams().set('view', filters.view);
      if (filters.status) params = params.set('status', filters.status);
      if (filters.from) params = params.set('from', filters.from);
      if (filters.to) params = params.set('to', filters.to);
      return this.http.get<AmortizationResponse>(
        `${this.base}/loans/${loanId}/amortization`,
        { params }
      );
    }

  loanAmortizationPdf(
      loanId: string,
      filters: {
        view: AmortizationView;
        status?: AmortizationStatus | '';
        from?: string;
        to?: string;
      },
      download = false
    ) {
      let params = new HttpParams()
        .set('view', filters.view)
        .set('download', download ? '1' : '0');
      if (filters.status) params = params.set('status', filters.status);
      if (filters.from) params = params.set('from', filters.from);
      if (filters.to) params = params.set('to', filters.to);
      return this.http.get(
        `${this.base}/loans/${loanId}/amortization.pdf`,
        { params, responseType: 'blob' }
      );
    }

  /**
   * Simulación del alta con el motor del servidor. Cuota, interés y total
   * salen de aquí, no de una fórmula de la pantalla: si difirieran, el
   * cliente vería una cifra y firmaría otra.
   */
  simulateLoan(body: LoanSimulationRequest) {
      return this.http.post<LoanSimulation>(`${this.base}/loans/simulate`, body);
    }

  creditAssessments(loanId: string, page = 1) {
    return this.http.get<{ items: CreditAssessmentHeader[]; hasMore: boolean }>(
      `${this.base}/loans/${loanId}/credit-assessments`, { params: { page } }
    );
  }

  creditAssessment(loanId: string, version: number) {
    return this.http.get<CreditAssessmentVersion>(`${this.base}/loans/${loanId}/credit-assessments/${version}`);
  }

  recordCreditAssessment(loanId: string, input: CreditAssessmentInput) {
    return this.http.post<CreditAssessmentVersion>(`${this.base}/loans/${loanId}/credit-assessments`, input);
  }

  createLoan(body: Record<string, unknown>) {
      return this.http.post<Loan & { schedule: unknown[] }>(`${this.base}/loans`, body);
    }

  updateLoan(loanId: string, body: Record<string, unknown>) {
      return this.http.patch<{
        id: string;
        status: string;
        termsRevision: number;
        approvalInvalidated: boolean;
      }>(`${this.base}/loans/${loanId}`, body);
    }

  reviewLoan(loanId: string, action: 'APPROVE' | 'REJECT', reason: string) {
      return this.http.post<Partial<LoanDetail> & {
        approvalProgress?: {
          approvals: number;
          required: number;
          ownerApprovalRequired: boolean;
          hasOwnerApproval: boolean;
        };
      }>(
        `${this.base}/loans/${loanId}/review`,
        { action, reason }
      );
    }

  disburseLoan(
      loanId: string,
      reason = '',
      options: {
        method?: 'CASH' | 'TRANSFER' | 'CHECK';
        denominationLines?: Array<{ denominationId: string; quantity: number }>;
        /** Estable entre reintentos: la pone quien abre la operación. */
        idempotencyKey?: string;
      } = {}
    ) {
      return this.http.post<Partial<LoanDetail>>(
        `${this.base}/loans/${loanId}/disburse`,
        {
          reason,
          expectedLoanId: loanId,
          method: options.method ?? 'TRANSFER',
          // El esquema del servidor es estricto: un desembolso que no es en
          // efectivo no puede llevar billetes ni caja.
          denominationLines: options.method === 'CASH'
            ? options.denominationLines ?? []
            : []
        },
        { headers: new HttpHeaders({ 'Idempotency-Key': options.idempotencyKey ?? crypto.randomUUID() }) }
      );
    }

  loanContracts(loanId: string) {
      return this.http.get<LoanContract[]>(
        `${this.base}/loans/${loanId}/contracts`
      );
    }

  generateLoanContract(loanId: string) {
      return this.http.post<LoanContract>(
        `${this.base}/loans/${loanId}/contracts`,
        {}
      );
    }

  signLoanContract(
      contractId: string,
      body: { signedByName: string; method: string; reason: string }
    ) {
      return this.http.post<LoanContract>(
        `${this.base}/loan-contracts/${contractId}/sign`,
        body
      );
    }

  loanContractPdf(contractId: string, download = false) {
      return this.http.get(
        `${this.base}/loan-contracts/${contractId}/pdf`,
        {
          params: new HttpParams().set('download', download ? '1' : '0'),
          responseType: 'blob'
        }
      );
    }

  /**
   * Plantilla de contrato vigente de la empresa. `null` cuando aún no hay
   * ninguna: sin plantilla no se puede generar ningún contrato.
   */
  contractTemplate() {
      return this.http.get<LoanContractTemplate | null>(
        `${this.base}/loan-contract-template`
      );
    }

  /** K4-B: firmas de los representantes de una empresa sobre la versión vigente de su contrato. */
  businessSignatures(contractId: string) {
    return this.http.get<BusinessContractSignatures>(`${this.base}/loan-contracts/${contractId}/business-signatures`);
  }
  recordBusinessSignature(contractId: string, input: { powerId: string; method: string; signedAt: string; idempotencyKey: string }, file: File) {
    return this.http.put<{ signatureId: string; contractSigned: boolean; signers: number; required: number }>(
      `${this.base}/loan-contracts/${contractId}/business-signatures`, file, {
        params: { powerId: input.powerId, method: input.method, signedAt: input.signedAt },
        headers: new HttpHeaders({ 'Content-Type': file.type, 'X-Original-File-Name': file.name, 'Idempotency-Key': input.idempotencyKey })
      });
  }

  uploadSignedContractCopy(contractId: string, file: File) {
      return this.http.put(
        `${this.base}/loan-contracts/${contractId}/signed-copy`,
        file,
        {
          headers: new HttpHeaders({
            'Content-Type': file.type,
            'X-Original-File-Name': file.name
          })
        }
      );
    }

  signedContractCopy(contractId: string) {
      return this.http.get(
        `${this.base}/loan-contracts/${contractId}/signed-copy`,
        { responseType: 'blob' }
      );
    }

  loanDocuments(loanId: string) {
      return this.http.get<LoanDocument[]>(
        `${this.base}/loans/${loanId}/documents`
      );
    }

  uploadLoanDocument(
      loanId: string,
      file: File,
      metadata: {
        documentType: 'ADDENDUM' | 'ADDITIONAL';
        title: string;
        signatureStatus: 'NOT_APPLICABLE' | 'PENDING' | 'SIGNED';
      }
    ) {
      return this.http.post<LoanDocument>(
        `${this.base}/loans/${loanId}/documents`,
        file,
        {
          headers: new HttpHeaders({
            'Content-Type': file.type,
            'X-Original-File-Name': file.name,
            'X-Document-Type': metadata.documentType,
            'X-Document-Title': encodeURIComponent(metadata.title),
            'X-Signature-Status': metadata.signatureStatus
          })
        }
      );
    }

  loanDocumentContent(documentId: string, download = false) {
      return this.http.get(
        `${this.base}/loan-documents/${documentId}/content`,
        {
          params: new HttpParams().set('download', download ? '1' : '0'),
          responseType: 'blob'
        }
      );
    }

  archiveLoanContract(contractId: string, reason: string) {
      return this.http.post<{ id: string; isArchived: true }>(
        `${this.base}/loan-contracts/${contractId}/archive`,
        { reason }
      );
    }

  archiveLoanDocument(documentId: string, reason: string) {
      return this.http.post<{ id: string; isArchived: true }>(
        `${this.base}/loan-documents/${documentId}/archive`,
        { reason }
      );
    }

  loanGuarantees(loanId: string) {
      return this.http.get<LoanGuarantees>(
        `${this.base}/loans/${loanId}/guarantees`
      );
    }

  guaranteeOptions(loanId: string, kind: GuaranteeKind, search: string, page: number) {
    return this.http.get<GuaranteePage<GuaranteeOption>>(`${this.base}/loans/${loanId}/guarantees/options`,
      { params: { kind, search, page } });
  }

  guaranteeObligations(loanId: string, kind: GuaranteeKind, targetId: string, page: number) {
    return this.http.get<GuaranteePage<GuaranteeObligation>>(`${this.base}/loans/${loanId}/guarantees/obligations`,
      { params: { kind, targetId, page } });
  }

  updateGuarantorContact(id: string, contact: { phone: string; email: string | null; address: string; occupation: string }) {
    return this.http.patch<{ id: string }>(`${this.base}/guarantors/${id}/contact`, contact);
  }

  /** K4-B (FC-5): aval corporativo de una empresa cliente. */
  createCompanyGuarantor(clientId: string, companyClientId: string) {
    return this.http.post<{ id: string }>(`${this.base}/clients/${clientId}/company-guarantors`, { companyClientId });
  }

  createGuarantor(clientId: string, body: Record<string, unknown>) {
      return this.http.post<{ id: string }>(
        `${this.base}/clients/${clientId}/guarantors`,
        body
      );
    }

  linkLoanGuarantor(
      loanId: string,
      guarantorId: string,
      body: Record<string, unknown>
    ) {
      return this.http.post(
        `${this.base}/loans/${loanId}/guarantors/${guarantorId}`,
        body
      );
    }

  createCollateral(clientId: string, body: Record<string, unknown>) {
      return this.http.post<{ id: string }>(
        `${this.base}/clients/${clientId}/collateral`,
        body
      );
    }

  linkLoanCollateral(
      loanId: string,
      collateralId: string,
      body: Record<string, unknown>
    ) {
      return this.http.post(
        `${this.base}/loans/${loanId}/collateral/${collateralId}`,
        body
      );
    }

  validateGuarantor(id: string, status: 'VALIDATED' | 'REJECTED', notes: string) {
      return this.http.post(`${this.base}/guarantors/${id}/validate`, { status, notes });
    }

  validateCollateral(id: string, status: 'VALIDATED' | 'REJECTED', notes: string) {
      return this.http.post(`${this.base}/collateral/${id}/validate`, { status, notes });
    }

  uploadGuaranteeDocument(
      file: File,
      metadata: {
        targetType: 'GUARANTOR' | 'COLLATERAL';
        targetId: string;
        documentType: string;
        title: string;
      }
    ) {
      return this.http.post<{ id: string }>(
        `${this.base}/guarantee-documents`,
        file,
        {
          headers: new HttpHeaders({
            'Content-Type': file.type,
            'X-Original-File-Name': file.name,
            'X-Guarantee-Target-Type': metadata.targetType,
            'X-Guarantee-Target-Id': metadata.targetId,
            'X-Document-Type': metadata.documentType,
            'X-Document-Title': encodeURIComponent(metadata.title)
          })
        }
      );
    }

  guaranteeDocumentContent(documentId: string, download = false) {
      return this.http.get(
        `${this.base}/guarantee-documents/${documentId}/content`,
        {
          params: new HttpParams().set('download', download ? '1' : '0'),
          responseType: 'blob'
        }
      );
    }

  archiveGuaranteeDocument(id: string, reason: string) {
      return this.http.post(
        `${this.base}/guarantee-documents/${id}/archive`,
        { reason }
      );
    }

  archiveLoanGuarantor(id: string, reason: string) {
      return this.http.post(`${this.base}/loan-guarantors/${id}/archive`, { reason });
    }

  archiveLoanCollateral(id: string, reason: string) {
      return this.http.post(`${this.base}/loan-collateral/${id}/archive`, { reason });
    }

  loanWorkouts(loanId: string) {
      return this.http.get<LoanWorkout[]>(`${this.base}/loans/${loanId}/workouts`);
    }

  createLoanWorkout(loanId: string, body: Record<string, unknown>) {
      return this.http.post<LoanWorkout>(
        `${this.base}/loans/${loanId}/workouts`,
        body
      );
    }

  /**
   * Condona mora de una cuota.
   *
   * No se puede deshacer: una condonación equivocada se corrige con otra en
   * sentido contrario, no borrando el rastro.
   */
  waiveLateFee(loanId: string, body: {
    installmentId: string;
    amount: number;
    reason: string;
    idempotencyKey: string;
  }) {
    return this.http.post<{
      installmentNumber: number;
      waivedAmount: number;
      lateFeeBefore: number;
      lateFeeAfter: number;
    }>(`${this.base}/loans/${loanId}/collections/late-fee-waivers`, body);
  }

  /** Historial de cambios de tasa del préstamo, del más reciente al más viejo. */
  interestRateChanges(loanId: string) {
    return this.http.get<{ items: LoanInterestRateChange[] }>(
      `${this.base}/loans/${loanId}/interest-rate-changes`
    );
  }

  /**
   * Cambia la tasa desde una fecha. No toca las cuotas anteriores a ella.
   *
   * La clave de idempotencia va en el cuerpo: si la petición se repite por un
   * doble clic o una red inestable, el servidor no vuelve a rehacer el
   * calendario.
   */
  changeInterestRate(loanId: string, body: {
    annualInterestRate: number;
    effectiveFrom: string;
    reason: string;
    idempotencyKey: string;
  }) {
    return this.http.post<LoanInterestRateChangeResult>(
      `${this.base}/loans/${loanId}/interest-rate-changes`,
      body
    );
  }

  generateWorkoutDocument(workoutId: string) {
      return this.http.post<{
        documentNumber: string;
        documentVersion: number;
        documentSha256: string;
        documentGeneratedAt: string;
      }>(`${this.base}/workouts/${workoutId}/document`, {});
    }

  workoutDocumentPdf(workoutId: string) {
      return this.http.get(`${this.base}/workouts/${workoutId}/document.pdf`, {
        responseType: 'blob'
      });
    }

  reviewLoanWorkout(
      workoutId: string,
      body: {
        action: 'APPROVE' | 'REJECT';
        reason: string;
        signedDocumentId?: string | null;
      }
    ) {
      return this.http.post<LoanWorkout>(
        `${this.base}/workouts/${workoutId}/review`,
        body
      );
    }

  applyLoanWorkout(workoutId: string, idempotencyKey = crypto.randomUUID()) {
      return this.http.post(
        `${this.base}/workouts/${workoutId}/apply`,
        { expectedWorkoutId: workoutId },
        { headers: new HttpHeaders({ 'Idempotency-Key': idempotencyKey }) }
      );
    }

  /**
   * Revertir un desembolso exige reautenticación: contraseña actual y, con MFA
   * activo, el código TOTP. El backend las consume antes de la operación.
   */
  reverseDisbursement(
    disbursementId: string,
    reason: string,
    credentials: { password: string; totpCode: string }
  ) {
      return this.http.post(
        `${this.base}/disbursements/${disbursementId}/reverse`,
        {
          reason,
          password: credentials.password,
          ...(credentials.totpCode ? { totpCode: credentials.totpCode } : {})
        }
      );
    }

  loanAuditLogs(loanId: string, filters: Omit<AuditFilters, 'actorId'>) {
      return this.http.get<AuditResponse>(
        `${this.base}/loans/${loanId}/audit`,
        { params: this.auditParams(filters) }
      );
    }
}

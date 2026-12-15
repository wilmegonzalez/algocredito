import { HttpHeaders, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { defer, finalize, shareReplay, type Observable } from 'rxjs';
import { DenominationsApiService } from '../../../shared/data-access/denominations-api.service';
import { ApiClient } from '../../../core/http/api-client';
import type { CashCashierAssignment, CashCustodyDetail, CashCustodyPolicy, CashDailySummary, CashDenomination, CashEffectiveLimits, CashFundDelivery, CashFundDeliveryDetail, CashLimitExceptionRequest, CashLimitPolicy, CashOfficerAssignment, CashOfficerCustody, CashOfficerProfile, CashPaymentMethod, CashRegister, CashSessionDetail, CashSessionSubmissionResult, CashAudit, CashAuditDetail, CashListPage, CashSessionsResponse, CashDifference, CashDifferenceDetail, CashDifferenceReport, CashDifferenceTolerancePolicy, CashTransfer, CashTransferDetail, CashTransferReceipt, CashVault, CashVaultDayDetail, CashVaultDayRequest, CashVaultDayResult, CashierCodeChange, CashierProfile, EligibleCashSessions } from '../models/cash.models';

export interface CashFundDeliveryConfirmationResult extends CashFundDelivery {
  matched: boolean;
}

@Injectable({ providedIn: 'root' })
export class CashApiService extends ApiClient {
  private readonly denominations = inject(DenominationsApiService);
  private readonly denominationRequests = new Map<string, Observable<CashDenomination[]>>();

  cashSettings() {
      return this.http.get<{
        requireSessionForNonPrivileged: boolean;
        requireReview: boolean;
        ownerDirectClose: boolean;
        latePaymentPolicy: string;
      }>(`${this.base}/cash/settings`);
    }

  updateCashSettings(body: Record<string, unknown>) {
      return this.http.patch(`${this.base}/cash/settings`, body);
    }

  cashPaymentMethods() {
      return this.http.get<CashPaymentMethod[]>(`${this.base}/cash/payment-methods`);
    }

  updateCashPaymentMethod(code: string, body: Record<string, unknown>) {
      return this.http.patch<CashPaymentMethod>(
        `${this.base}/cash/payment-methods/${code}`,
        body
      );
    }

  updateCashConfiguration(body: Record<string, unknown>) {
      return this.http.patch(`${this.base}/cash/configuration`, body);
    }

  cashiers(filters: Record<string, string | null | undefined> = {}) {
      return this.http.get<CashCashierAssignment[]>(`${this.base}/cash/cashiers`, {
        params: this.optionalParams(filters)
      });
    }

  /** Crea una relación explícita cajero-caja; el precio/efectivo no interviene. */
  assignCashier(body: {
      branchId: string;
      cashRegisterId: string;
      cashierUserId: string;
      reason: string;
      effectiveFrom?: string;
      effectiveUntil?: string;
    }) {
      return this.http.post<CashCashierAssignment>(`${this.base}/cash/cashiers`, body);
    }

  /**
   * Cambia al cajero de caja, dentro de su misma sucursal.
   *
   * Una sola llamada: el backend deshabilita la asignación vigente y crea la
   * nueva dentro de la misma transacción. Encadenarlo desde aquí dejaría al
   * cajero fuera de Caja si la segunda llamada fallara.
   *
   * No admite sucursal: cambiar de sucursal se decide en Usuarios.
   */
  transferCashier(
      assignmentId: string,
      body: { cashRegisterId: string; reason: string }
    ) {
      return this.http.post<CashCashierAssignment>(
        `${this.base}/cash/cashiers/${assignmentId}/transfer`,
        body
      );
    }

  changeCashierStatus(
      assignmentId: string,
      action: 'DISABLE',
      reason: string
    ) {
      return this.http.post<CashCashierAssignment>(
        `${this.base}/cash/cashiers/${assignmentId}/status`,
        { action, reason }
      );
    }

  cashRegisters(includeArchived = false) {
      return this.http.get<CashRegister[]>(`${this.base}/cash/registers`, {
        params: { includeArchived }
      });
    }

  createCashRegister(body: Record<string, unknown>) {
      return this.http.post<CashRegister>(`${this.base}/cash/registers`, body);
    }

  /**
   * Cambia los datos de una caja.
   *
   * El backend rechaza el cambio de moneda mientras queden jornadas
   * pendientes: una jornada abierta ya cuenta billetes de esa moneda y
   * cambiarla dejaría el arqueo sin sentido.
   */
  updateCashRegister(registerId: string, body: Record<string, unknown>) {
      return this.http.patch<CashRegister>(
        `${this.base}/cash/registers/${registerId}`,
        body
      );
    }

  /**
   * Activa, desactiva o archiva una caja.
   *
   * Nunca se borra: sesiones, movimientos, entregas y cuadres históricos
   * cuelgan de ella. Archivar la retira de la operación conservando su
   * historia.
   */
  changeCashRegisterStatus(
      registerId: string,
      action: 'ACTIVATE' | 'DEACTIVATE' | 'ARCHIVE',
      reason: string
    ) {
      return this.http.post<CashRegister>(
        `${this.base}/cash/registers/${registerId}/status`,
        { action, reason }
      );
    }

  cashSessions(filters: Record<string, string | number | boolean | null | undefined> = {}) {
      return this.http.get<CashSessionsResponse>(`${this.base}/cash/sessions`, {
        params: this.optionalParams(filters)
      });
    }

  eligibleCashSessions(currency: string, method: string) {
      return this.http.get<EligibleCashSessions>(
        `${this.base}/cash/sessions/eligible`,
        { params: { currency, method } }
      );
    }

  openCashSession(body: Record<string, unknown>) {
      return this.http.post(`${this.base}/cash/sessions`, body);
    }

  cashSessionDetail(sessionId: string) {
      return this.http.get<CashSessionDetail>(`${this.base}/cash/sessions/${sessionId}`);
    }

  addCashMovement(sessionId: string, body: Record<string, unknown>) {
      return this.http.post(
        `${this.base}/cash/sessions/${sessionId}/movements`,
        body
      );
    }

  reverseCashMovement(movementId: string, reason: string) {
      return this.http.post(
        `${this.base}/cash/movements/${movementId}/reverse`,
        { reason }
      );
    }

  submitCashSession(sessionId: string, body: Record<string, unknown>) {
      return this.http.post<CashSessionSubmissionResult>(
        `${this.base}/cash/sessions/${sessionId}/submit`,
        body
      );
    }

  reviewCashSession(sessionId: string, reason: string) {
      return this.http.post(`${this.base}/cash/sessions/${sessionId}/review`, { reason });
    }

  decideCashSession(
      sessionId: string,
      decision: 'APPROVE' | 'REJECT',
      reason: string,
      allowDifferenceException = false
    ) {
      return this.http.post(`${this.base}/cash/sessions/${sessionId}/decision`, {
        decision,
        reason,
        allowDifferenceException
      });
    }

  closeCashSession(sessionId: string, reason: string) {
      return this.http.post(`${this.base}/cash/sessions/${sessionId}/close`, { reason });
    }

  reopenCashSession(sessionId: string, reason: string) {
      return this.http.post(`${this.base}/cash/sessions/${sessionId}/reopen`, { reason });
    }

  cashDailySummary(date?: string) {
      return this.http.get<CashDailySummary>(`${this.base}/cash/daily-summary`, {
        params: date ? { date } : {}
      });
    }

  cashDailyReportCsv(date?: string) {
      return this.http.get(`${this.base}/cash/reports.csv`, {
        params: date ? { date } : {},
        responseType: 'blob'
      });
    }

  uploadCashEvidence(
      file: File,
      options: {
        cashSessionId?: string;
        purpose: 'PAYMENT' | 'CLOSURE' | 'MOVEMENT' | 'DIFFERENCE' | 'DEPOSIT' | 'OTHER';
        method?: string;
      }
    ) {
      let params = new HttpParams().set('purpose', options.purpose);
      if (options.cashSessionId) {
        params = params.set('cashSessionId', options.cashSessionId);
      }
      if (options.method) params = params.set('method', options.method);
      return this.http.put<{
        id: string;
        originalName: string;
        mimeType: string;
        byteSize: number;
        malwareScanStatus: string;
      }>(
        `${this.base}/cash/evidence`,
        file,
        {
          params,
          headers: new HttpHeaders({
            'Content-Type': file.type,
            'X-Original-File-Name': file.name
          })
        }
      );
    }

  cashEvidenceContent(evidenceId: string) {
      return this.http.get(`${this.base}/cash/evidence/${evidenceId}/content`, {
        responseType: 'blob'
      });
    }

  // --- Bóveda, custodia del oficial, denominaciones y entregas -----------

  /** Delegado en el servicio compartido: la ruta se define en un solo sitio. */
  cashDenominations(currency: string): Observable<CashDenomination[]> {
    return defer(() => {
      const pending = this.denominationRequests.get(currency);
      if (pending) return pending;
      const source = this.denominations.forCurrency(currency) as unknown as Observable<CashDenomination[]>;
      const request = source.pipe(
        finalize(() => this.denominationRequests.delete(currency)),
        shareReplay({ bufferSize: 1, refCount: true })
      );
      this.denominationRequests.set(currency, request);
      return request;
    });
  }

  custodyPolicy() {
      return this.http.get<CashCustodyPolicy>(`${this.base}/cash/custody-policy`);
    }

  updateCustodyPolicy(body: { officerAllocationPercent: number; reason: string }) {
      return this.http.patch<CashCustodyPolicy>(`${this.base}/cash/custody-policy`, body);
    }

  vaults() {
      return this.http.get<CashVault[]>(`${this.base}/cash/vaults`);
    }

  fundVault(body: {
      branchId: string; currency: string; amount: number; reason: string;
      lines: { denominationId: string; quantity: number }[];
      idempotencyKey: string;
    }) {
      return this.http.post(`${this.base}/cash/vaults/fund`, body);
    }

  withdrawVault(body: {
      branchId: string; currency: string; amount: number; reason: string;
      lines: { denominationId: string; quantity: number }[];
      idempotencyKey: string;
    }) {
      return this.http.post(`${this.base}/cash/vaults/withdraw`, body);
    }

  /**
   * El día de la bóveda.
   *
   * El detalle devuelve qué denominaciones hay que contar, nunca cuántas se
   * esperan: decirlo convertiría el conteo a ciegas en un dictado.
   */
  cashVaultDay(vaultId: string) {
      return this.http.get<CashVaultDayDetail>(
        `${this.base}/cash/vaults/${vaultId}/day`
      );
    }

  openCashVaultDay(body: CashVaultDayRequest) {
      return this.http.post<CashVaultDayResult>(
        `${this.base}/cash/vaults/day/open`, body
      );
    }

  closeCashVaultDay(body: CashVaultDayRequest) {
      return this.http.post<CashVaultDayResult>(
        `${this.base}/cash/vaults/day/close`, body
      );
    }

  custodies(filters: Record<string, string | undefined> = {}) {
      return this.http.get<CashOfficerCustody[]>(`${this.base}/cash/custodies`, {
        params: this.optionalParams(filters)
      });
    }

  openCustody(body: {
      branchId: string; currency: string;
      lines: { denominationId: string; quantity: number }[];
      idempotencyKey: string;
    }) {
      return this.http.post<CashOfficerCustody>(`${this.base}/cash/custodies`, body);
    }

  custodyDetail(custodyId: string) {
      return this.http.get<CashCustodyDetail>(`${this.base}/cash/custodies/${custodyId}`);
    }

  submitCustody(custodyId: string, body: Record<string, unknown>) {
      return this.http.post(`${this.base}/cash/custodies/${custodyId}/submit`, body);
    }

  reviewCustody(custodyId: string, reason: string) {
      return this.http.post(`${this.base}/cash/custodies/${custodyId}/review`, { reason });
    }

  decideCustody(custodyId: string, decision: 'APPROVE' | 'REJECT', reason: string, allowDifferenceException = false) {
      return this.http.post(`${this.base}/cash/custodies/${custodyId}/decision`, {
        decision, reason, allowDifferenceException
      });
    }

  closeCustody(custodyId: string, reason: string) {
      return this.http.post(`${this.base}/cash/custodies/${custodyId}/close`, { reason });
    }

  reopenCustody(custodyId: string, reason: string) {
      return this.http.post(`${this.base}/cash/custodies/${custodyId}/reopen`, { reason });
    }

  fundDeliveries(filters: Record<string, string | undefined> = {}) {
      return this.http.get<CashFundDeliveryDetail[]>(`${this.base}/cash/fund-deliveries`, {
        params: this.optionalParams(filters)
      });
    }

  registerDelivery(body: Record<string, unknown>) {
      return this.http.post<CashFundDeliveryDetail>(`${this.base}/cash/fund-deliveries`, body);
    }

  registerReturn(body: Record<string, unknown>) {
      return this.http.post<CashFundDeliveryDetail>(`${this.base}/cash/fund-deliveries/returns`, body);
    }

  deliveryDetail(deliveryId: string) {
      return this.http.get<CashFundDeliveryDetail>(`${this.base}/cash/fund-deliveries/${deliveryId}`);
    }

  confirmDelivery(deliveryId: string, body: Record<string, unknown>) {
      return this.http.post<CashFundDeliveryConfirmationResult>(
        `${this.base}/cash/fund-deliveries/${deliveryId}/confirm`, body
      );
    }

  cancelDelivery(deliveryId: string, reason: string) {
      return this.http.post(`${this.base}/cash/fund-deliveries/${deliveryId}/cancel`, { reason });
    }

  cashierProfile(cashierUserId: string) {
      return this.http.get<CashierProfile>(`${this.base}/cash/cashiers/${cashierUserId}/profile`);
    }

  updateCashierCode(cashierUserId: string, body: { code: string; reason: string }) {
      return this.http.patch<CashierCodeChange>(
        `${this.base}/cash/cashiers/${cashierUserId}/code`,
        body
      );
    }

  // --- Oficial de caja (asignación operativa, independiente de RBAC) -----

  officers(filters: Record<string, string | null | undefined> = {}) {
      return this.http.get<CashOfficerAssignment[]>(`${this.base}/cash/officers`, {
        params: this.optionalParams(filters)
      });
    }

  assignOfficer(body: {
      branchId: string;
      currency: string;
      officerUserId: string;
      reason: string;
      effectiveFrom?: string;
      effectiveUntil?: string;
    }) {
      return this.http.post<CashOfficerAssignment>(`${this.base}/cash/officers`, body);
    }

  changeOfficerStatus(
      assignmentId: string,
      action: 'ENABLE' | 'DISABLE',
      reason: string
    ) {
      return this.http.post<CashOfficerAssignment>(
        `${this.base}/cash/officers/${assignmentId}/status`,
        { action, reason }
      );
    }

  officerProfile(officerUserId: string) {
      return this.http.get<CashOfficerProfile>(`${this.base}/cash/officers/${officerUserId}/profile`);
    }

  // --- Límites operativos configurables y excepciones autorizadas -------
  //
  // Los topes y montos viajan como texto decimal exacto tal cual los escribe
  // el usuario o los devuelve el backend: nunca se convierten a number aquí.

  cashLimitPolicies(filters: Record<string, string | null | undefined> = {}) {
      return this.http.get<CashLimitPolicy[]>(`${this.base}/cash/limits/policies`, {
        params: this.optionalParams(filters)
      });
    }

  saveCashLimitPolicy(body: Record<string, unknown>) {
      return this.http.post<CashLimitPolicy>(`${this.base}/cash/limits/policies`, body);
    }

  retireCashLimitPolicy(policyId: string, reason: string) {
      return this.http.post<CashLimitPolicy>(
        `${this.base}/cash/limits/policies/${policyId}/retire`,
        { reason }
      );
    }

  cashEffectiveLimits(query: {
      branchId: string;
      currency: string;
      subjectUserId?: string;
      vaultId?: string;
    }) {
      return this.http.get<CashEffectiveLimits>(`${this.base}/cash/limits/effective`, {
        params: this.optionalParams(query)
      });
    }

  cashLimitExceptions(filters: Record<string, string | null | undefined> = {}) {
      return this.http.get<CashLimitExceptionRequest[]>(
        `${this.base}/cash/limits/exceptions`,
        { params: this.optionalParams(filters) }
      );
    }

  requestCashLimitException(body: Record<string, unknown>) {
      return this.http.post<CashLimitExceptionRequest>(
        `${this.base}/cash/limits/exceptions`,
        body
      );
    }

  /**
   * La contraseña y el código TOTP viajan solo en este cuerpo y nunca se
   * guardan: quien decide se reautentica en cada aprobación o rechazo.
   */
  decideCashLimitException(
      requestId: string,
      body: {
        decision: 'APPROVED' | 'REJECTED';
        reason: string;
        password: string;
        totpCode?: string;
      }
    ) {
      return this.http.post<CashLimitExceptionRequest>(
        `${this.base}/cash/limits/exceptions/${requestId}/decision`,
        body
      );
    }

  // --- Transferencias formales de efectivo -----------------------------

  cashTransfers(filters: Record<string, string | null | undefined> = {}) {
      return this.http.get<CashTransfer[]>(`${this.base}/cash/transfers`, {
        params: this.optionalParams(filters)
      });
    }

  cashTransfer(transferId: string) {
      return this.http.get<CashTransferDetail>(`${this.base}/cash/transfers/${transferId}`);
    }

  requestCashTransfer(body: Record<string, unknown>) {
      return this.http.post<CashTransfer>(`${this.base}/cash/transfers`, body);
    }

  decideCashTransfer(transferId: string, decision: 'APPROVE' | 'REJECT', reason: string) {
      return this.http.post<CashTransfer>(
        `${this.base}/cash/transfers/${transferId}/decision`,
        { decision, reason }
      );
    }

  dispatchCashTransfer(
      transferId: string,
      lines: { denominationId: string; quantity: number }[]
    ) {
      return this.http.post<CashTransfer>(
        `${this.base}/cash/transfers/${transferId}/dispatch`,
        { lines }
      );
    }

  receiveCashTransfer(
      transferId: string,
      lines: { denominationId: string; quantity: number }[]
    ) {
      return this.http.post<CashTransferReceipt>(
        `${this.base}/cash/transfers/${transferId}/receive`,
        { lines }
      );
    }

  reconcileCashTransfer(transferId: string) {
      return this.http.post<CashTransfer>(
        `${this.base}/cash/transfers/${transferId}/reconcile`, {}
      );
    }

  cancelCashTransfer(transferId: string) {
      return this.http.post<CashTransfer>(
        `${this.base}/cash/transfers/${transferId}/cancel`, {}
      );
    }

  reverseCashTransfer(transferId: string, reason: string, idempotencyKey: string) {
      return this.http.post<{ original: CashTransfer; reversal: CashTransfer }>(
        `${this.base}/cash/transfers/${transferId}/reverse`,
        { reason, idempotencyKey }
      );
    }

  // --- Arqueos sorpresa -------------------------------------------------

  cashAudits(filters: Record<string, string | null | undefined> = {}) {
      return this.http.get<CashAudit[]>(`${this.base}/cash/audits`, {
        params: this.optionalParams(filters)
      });
    }

  /** Historial paginado: con `page` el servidor devuelve una página y su total. */
  cashAuditsPage(filters: Record<string, string | number | null | undefined>) {
      return this.http.get<CashListPage<CashAudit>>(`${this.base}/cash/audits`, {
        params: this.optionalParams(filters)
      });
    }

  /**
   * Detalle del arqueo. Solo se usan el desglose y los participantes: el
   * resumen viene del listado, que ya llega con nombres y en el formato de la
   * pantalla.
   */
  cashAudit(auditId: string) {
      return this.http.get<Pick<CashAuditDetail, 'lines' | 'participants'>>(`${this.base}/cash/audits/${auditId}`);
    }

  /** Solicitar un arqueo abre un bloqueo operativo: exige reautenticación. */
  requestCashAudit(body: Record<string, unknown>) {
      return this.http.post<CashAudit>(`${this.base}/cash/audits`, body);
    }

  declareCashAudit(
      auditId: string,
      body: {
        lines: { denominationId: string; quantity: number }[];
        observations?: string;
        evidenceUrls: string[];
      }
    ) {
      return this.http.post<CashAudit>(
        `${this.base}/cash/audits/${auditId}/declaration`, body
      );
    }

  signCashAudit(auditId: string, note?: string) {
      return this.http.post<{ userId: string; acceptedAt: string }>(
        `${this.base}/cash/audits/${auditId}/signature`, { note }
      );
    }

  resolveCashAudit(
      auditId: string,
      body: {
        result: 'APPROVED' | 'OBSERVED' | 'ESCALATED';
        resolutionNotes: string;
        password: string;
        totpCode?: string;
      }
    ) {
      return this.http.post<CashAudit>(
        `${this.base}/cash/audits/${auditId}/resolution`, body
      );
    }

  cancelCashAudit(auditId: string) {
      return this.http.post<CashAudit>(
        `${this.base}/cash/audits/${auditId}/cancel`, {}
      );
    }

  cashDifferences(filters: Record<string, string | null | undefined> = {}) {
      return this.http.get<CashDifference[]>(`${this.base}/cash/differences`, {
        params: this.optionalParams(filters)
      });
    }

  cashDifferencesPage(filters: Record<string, string | number | null | undefined>) {
      return this.http.get<CashListPage<CashDifference>>(`${this.base}/cash/differences`, {
        params: this.optionalParams(filters)
      });
    }

  cashDifference(differenceId: string) {
      return this.http.get<CashDifferenceDetail>(
        `${this.base}/cash/differences/${differenceId}`
      );
    }

  explainCashDifference(
      differenceId: string,
      body: {
        classification: string;
        explanation: string;
        evidenceUrls?: string[];
      }
    ) {
      return this.http.post<CashDifference>(
        `${this.base}/cash/differences/${differenceId}/explanation`, body
      );
    }

  decideCashDifference(
      differenceId: string,
      body: {
        decision: 'JUSTIFY' | 'APPROVED' | 'REJECTED' | 'ESCALATED';
        notes: string;
        escalatedTo?: string;
      }
    ) {
      return this.http.post<CashDifference>(
        `${this.base}/cash/differences/${differenceId}/decision`, body
      );
    }

  approveCashDifferenceAdditionally(differenceId: string) {
      return this.http.post<CashDifference>(
        `${this.base}/cash/differences/${differenceId}/additional-approval`, {}
      );
    }

  closeCashDifference(
      differenceId: string,
      body: { resolution: string; registerCompensation: boolean }
    ) {
      return this.http.post<CashDifference>(
        `${this.base}/cash/differences/${differenceId}/closure`, body
      );
    }

  cashDifferenceReport(params: {
      branchId?: string;
      from: string;
      to: string;
      groupBy: 'BRANCH' | 'USER' | 'ORIGIN' | 'TYPE';
    }) {
      return this.http.get<CashDifferenceReport>(
        `${this.base}/cash/differences/report`,
        { params: this.optionalParams(params as Record<string, string>) }
      );
    }

  cashDifferenceTolerancePolicies() {
      return this.http.get<CashDifferenceTolerancePolicy[]>(
        `${this.base}/cash/differences/tolerance-policies`
      );
    }

  saveCashDifferenceTolerancePolicy(body: Record<string, unknown>) {
      return this.http.put<CashDifferenceTolerancePolicy>(
        `${this.base}/cash/differences/tolerance-policies`, body
      );
    }

  countCashVault(
      vaultId: string,
      body: {
        declaredTotal: string;
        // Solo lo contado: la cantidad esperada por denominación no se envía
        // porque el servidor no puede contrastarla —la bóveda todavía no
        // lleva inventario por denominación— y aceptarla convertía el control
        // en una afirmación de quien cuenta.
        denominationLines: {
          denominationId: string;
          declaredQuantity: number;
        }[];
        observations: string;
        evidenceUrls?: string[];
      }
    ) {
      return this.http.post<{
        balanced: boolean;
        expectedTotal: number;
        declaredTotal: number;
        totalDifference: CashDifference | null;
        /** Falso mientras la bóveda no tenga inventario por denominación. */
        denominationComparisonAvailable: boolean;
        denominationDifference: CashDifference | null;
      }>(`${this.base}/cash/vaults/${vaultId}/count`, body);
    }

  cancelCashLimitException(requestId: string) {
      return this.http.post<CashLimitExceptionRequest>(
        `${this.base}/cash/limits/exceptions/${requestId}/cancel`,
        {}
      );
    }
}

import { ChangeDetectorRef, Component, DestroyRef, inject, Injector, OnInit } from '@angular/core';
import { ListStateService, pickListState } from '../../../shared/services/list-state.service';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { NgForm } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Subject, catchError, debounceTime, finalize, forkJoin, of, switchMap } from 'rxjs';
import { ConfirmationService } from '../../../core/confirmation.service';
import { BrandService } from '../../../core/brand.service';
import { OperationalContextService } from '../../../core/operational-context.service';
import { DenominationsApiService, type Denomination } from '../../../shared/data-access/denominations-api.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import type { EligibleCashSessions } from '../../cash/models/cash.models';
import type { Loan, LoanDetail } from '../../loans/models/loans.models';
import type {
  Payment,
  PaymentDueContext,
  PaymentPreview,
  PaymentReceipt
} from '../models/payments.models';
import {
  PAYMENT_FORM_MODE_STORAGE_KEY,
  applyQuickModeDefaults,
  canPreview,
  quickModeAvailable,
  quickModeUnavailableReason,
  resolveInitialMode,
  type PaymentFormMode
} from '../domain/payment-form-mode';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { formatMoney } from '../../../shared/utils/currency';
import type { CurrencyAmount } from '../../../shared/models/common.models';
import { CashApiService } from '../../cash/data-access/cash-api.service';
import { CollectionGoalsApiService } from '../../collection-goals/data-access/collection-goals-api.service';
import { LoansApiService } from '../../loans/data-access/loans-api.service';
import { PaymentReceiptPrinterService } from '../application/payment-receipt-printer.service';
import { PaymentFormDialogComponent } from '../components/payment-form-dialog.component';
import { PaymentReceiptDialogComponent } from '../components/payment-receipt-dialog.component';
import { PaymentVoidDialogComponent } from '../components/payment-void-dialog.component';
import { PaymentsOverviewComponent } from '../components/payments-overview.component';
import { PaymentsApiService } from '../data-access/payments-api.service';
import { AccountsApi } from '../../accounts/accounts-api.service';
import { LOAN_PAYMENT_AUTHORIZATION_LABELS, formatMoneyText } from '../../accounts/accounts.labels';
import type { AccountLoanPayment, LoanPaymentContext } from '../../accounts/accounts.models';
import {
  accountFundingOffered, accountFundingRequirement, accountLoanPaymentInput, createEmptyAccountFunding,
  eligibleFundingAccounts, selectedFundingAccount, type AccountFundingForm, type PaymentFundingSource
} from '../domain/account-funding';
import {
  amountForSelection,
  defaultInstallmentSelection,
  expectedSettledInstallments,
  selectionForAmount,
  type InstallmentSelection
} from '../domain/payment-installment-selection';
import {
  PAYMENT_PAGE_SIZE_STORAGE_KEY,
  readPaymentPageSize,
  type PaymentStatusFilter
} from '../domain/payments-list.logic';
import {
  apiErrorMessage,
  confirmedPaymentTotals,
  createEmptyPaymentForm,
  createPaymentPayload,
  confirmedIntent,
  intentChangeMessage,
  staleIntentFromError,
  loanCurrencyForPayment,
  loansWithOutstandingBalance,
  nextPendingLoanInstallment,
  operationalTodayPaymentTotals,
  paymentConfirmationSummary,
  paymentErrorMessage,
  paymentMethodLabel,
  paymentReceiptCount,
  paymentRequirementMessage,
  principalPaymentBlockMessage
} from '../domain/payments-page.logic';
import type {
  PaymentCollectorOption,
  PaymentForm,
  PaymentFormType,
  PrincipalPaymentStrategy
} from '../domain/payments-page.types';

/*
 * El almacenamiento del navegador puede fallar —modo privado, permisos del
 * sitio— y perder una preferencia de presentación no es motivo para tumbar la
 * pantalla.
 */
function leerPreferencia(clave: string): string | null {
  try {
    return localStorage.getItem(clave);
  } catch {
    return null;
  }
}

function guardarPreferencia(clave: string, valor: string): void {
  try {
    localStorage.setItem(clave, valor);
  } catch {
    // Preferencia de presentación: perderla no cambia ningún dato.
  }
}

@Component({
  standalone: true,
  imports: [
    PaymentsOverviewComponent,
    PaymentFormDialogComponent,
    PaymentReceiptDialogComponent,
    PaymentVoidDialogComponent
  ],
  templateUrl: './payments.page.html',
  styleUrl: './payments.page.scss'
})
export class PaymentsPage implements OnInit {
  private readonly cashApi = inject(CashApiService);
  private readonly denominationsApi = inject(DenominationsApiService);
  private readonly collectionGoalsApi = inject(CollectionGoalsApiService);
  private readonly loansApi = inject(LoansApiService);
  private readonly paymentsApi = inject(PaymentsApiService);
  /**
   * Cuentas se resuelve solo al usarse: el cobro de siempre no depende del
   * módulo de Cuentas ni de su cliente HTTP.
   */
  private readonly injector = inject(Injector);
  private get accountsApi(): AccountsApi { return this.injector.get(AccountsApi); }
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly confirmation = inject(ConfirmationService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  /**
   * La vista ya no existe: los `finalize` de las consultas canceladas no la vuelven a pintar. Se registra en
   * el constructor, antes que cualquier `takeUntilDestroyed`, así ya vale cuando esos `finalize` corren.
   */
  private destroyed = false;
  private readonly browserFiles = inject(BrowserFileService);
  private readonly brand = inject(BrandService);
  private readonly receiptPrinter = inject(PaymentReceiptPrinterService);
  private readonly operational = inject(OperationalContextService);
  private readonly deviceId = this.resolveDeviceId();
  payments: Payment[] = [];
  loans: Loan[] = [];
  private readonly listState = inject(ListStateService);
  page = 1;
  pageSize = readPaymentPageSize(leerPreferencia(PAYMENT_PAGE_SIZE_STORAGE_KEY));
  /** Confirmados, anulados o ambos. Viaja al servidor con cada consulta. */
  statusFilter: PaymentStatusFilter = '';
  /**
   * «Mis recibos»: solo lo que atendió quien entra. El cajero entra aquí por
   * defecto, en el día de hoy; cualquiera puede cambiarlo.
   */
  mine = false;
  dateFilter = '';
  get operationalToday(): string {
    const context = this.operational.context()?.operationalDate;
    if (context) return context;
    const timeZone = this.session.session()?.organization.timezone ?? 'America/Santo_Domingo';
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }
  totalPages = 1;
  total = 0;
  /** Cuántos préstamos caben en el desplegable del formulario. */
  readonly loanOptionsLimit = 50;
  loanSearch = '';
  /** Hay más préstamos que los que caben: hay que afinar la búsqueda. */
  loanOptionsTruncated = false;
  exporting = false;
  private readonly searchInput = new Subject<string>();
  private readonly loanSearchInput = new Subject<string>();
  collectors: PaymentCollectorOption[] = [];
  selectedLoanDetail: LoanDetail | null = null;
  paymentDueContext: PaymentDueContext | null = null;
  /** Cuánto cobrar en un pago de cuotas: N cuotas exigibles o monto libre. */
  installmentSelection: InstallmentSelection = { kind: 'CUSTOM' };
  eligibleCash: EligibleCashSessions | null = null;
  paymentDenominations: Denomination[] = [];
  loadingCashContext = false;
  uploadingEvidence = false;
  loading = true;
  loadingLoanDetail = false;
  search = '';
  showForm = false;
  showReceipt = false;
  receiptLoading = false;
  receiptDownloading = false;
  receiptError = '';
  activeReceipt: PaymentReceipt | null = null;
  /**
   * Recibo ya compuesto por el backend. Es el mismo documento que el PDF y
   * alimenta tanto la vista previa como la impresión.
   */
  activeReceiptHtml = '';
  activeReceiptPaymentId = '';
  voidTarget: Payment | null = null;
  voidReason = '';
  voidError = '';
  voidSaving = false;
  saving = false;
  /** Entre pulsar y confirmar: un segundo clic no abre otra confirmación. */
  confirming = false;
  /** Pago que se acaba de registrar; el recibo se abre en modo «resultado». */
  justRegistered: Payment | null = null;
  error = '';
  /** Cierre 2H: qué cambió en el préstamo tras un 409 de intención. */
  intentChange = '';
  loadError = '';
  model: PaymentForm = this.emptyModel();
  /**
   * Modo del formulario. El completo es el de siempre; el rápido es un
   * atajo para quien atiende solo. Se recuerda por navegador.
   */
  formMode: PaymentFormMode = 'FULL';
  paymentPreview: PaymentPreview | null = null;
  paymentPreviewLoading = false;
  /** El monto se teclea: no se pide un resumen por cada pulsación. */
  private readonly previewRequests = new Subject<void>();
  private lastPaymentFingerprint = '';
  /**
   * Fuente de los fondos (170): el cobro de siempre o una cuenta del prestatario
   * con la autorización presencial del titular. Las cuentas y su disponible los
   * da el servidor; si no responde, el cobro sigue siendo el de siempre.
   */
  fundingSource: PaymentFundingSource = 'METHOD';
  accountContext: LoanPaymentContext | null = null;
  loadingAccountContext = false;
  accountFunding: AccountFundingForm = createEmptyAccountFunding(crypto.randomUUID());
  private lastAccountFingerprint = '';
  private requestedLoanId = this.route.snapshot.queryParamMap.get('loanId') ?? '';
  private readonly requestedCollectionActionId = this.route.snapshot.queryParamMap.get('collectionActionId');
  private requestedNewPayment = this.route.snapshot.queryParamMap.get('accion') === 'nuevo';

  get quickModeAvailable(): boolean {
    return quickModeAvailable({
      eligibleCashSessionCount: this.eligibleCash?.items.length ?? 0,
      collectorCount: this.collectors.length
    });
  }

  get quickModeUnavailableReason(): string {
    return quickModeUnavailableReason({
      eligibleCashSessionCount: this.eligibleCash?.items.length ?? 0,
      collectorCount: this.collectors.length
    });
  }

  setFormMode(mode: PaymentFormMode): void {
    this.formMode = mode;
    localStorage.setItem(PAYMENT_FORM_MODE_STORAGE_KEY, mode);
    if (mode === 'QUICK') {
      // El modo rápido asume lo que deja de preguntar.
      this.model = applyQuickModeDefaults(this.model);
      this.paymentMethodChanged();
    }
    this.requestPreview();
  }

  /**
   * Pide al backend el resumen del cobro.
   *
   * El cálculo es suyo: aquí no se reparte ni se redondea nada. Si el
   * formulario todavía no tiene préstamo y monto, se limpia el resumen en
   * vez de mostrar cifras de un estado anterior.
   */
  requestPreview(): void {
    if (!canPreview(this.model)) {
      this.paymentPreview = null;
      this.paymentPreviewLoading = false;
      return;
    }
    this.paymentPreviewLoading = true;
    this.previewRequests.next();
  }

  constructor() {
    this.destroyRef.onDestroy(() => { this.destroyed = true; });
  }

  ngOnInit(): void {
    this.search = this.route.snapshot.queryParamMap.get('search') ?? '';
    const saved = this.search ? null : this.listState.restore<{
      search: string; status: string; mine: boolean; date: string; page: number;
    }>('payments');
    if (saved) {
      // Volver de un recibo o de un préstamo conserva la consulta anterior.
      const state = pickListState({ search: '', status: '', mine: false, date: '', page: 1 }, saved);
      this.search = state.search;
      this.statusFilter = (['', 'CONFIRMED', 'VOIDED'] as const).find(value => value === state.status) ?? '';
      this.mine = state.mine;
      this.dateFilter = /^\d{4}-\d{2}-\d{2}$/.test(state.date) ? state.date : '';
      this.page = Math.max(1, Math.trunc(state.page));
    } else if (this.operational.functionCode() === 'CASHIER' && !this.search) {
      this.mine = true;
      this.dateFilter = this.operationalToday;
    }
    this.formMode = resolveInitialMode(
      localStorage.getItem(PAYMENT_FORM_MODE_STORAGE_KEY),
      true
    );
    // `switchMap` descarta la respuesta de un monto ya superado: si se
    // teclean 1000 y luego 1500, nunca se muestra el resumen de 1000.
    this.previewRequests.pipe(
      debounceTime(300),
      switchMap(() => this.paymentsApi.previewPayment({
        loanId: this.model.loanId,
        amount: Number(this.model.amount),
        paymentType: this.model.paymentType
      }).pipe(catchError(() => of(null)))),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe((preview) => {
      this.paymentPreview = preview;
      this.paymentPreviewLoading = false;
      this.cdr.detectChanges();
    });
    this.searchInput.pipe(
      debounceTime(350),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe(() => {
      this.page = 1;
      this.load();
    });
    this.loanSearchInput.pipe(
      debounceTime(350),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe((term) => this.loadLoans(term));
    this.loadInitial();
  }
  get canCreate(): boolean { return this.session.hasPermission('payments.create'); }
  get canVoid(): boolean { return this.session.hasPermission('payments.void'); }
  /** Pagar con una cuenta exige además el permiso de Cuentas; el servidor lo vuelve a comprobar. */
  get canPayFromAccounts(): boolean {
    return this.canCreate && this.session.hasPermission('accounts.loan-payments.create');
  }
  get allowPrincipalPrepayments(): boolean {
    return this.session.session()?.organization.policies.allowPrincipalPrepayments ?? true;
  }
  /**
   * La página que llegó, sin volver a filtrarla.
   *
   * El servidor buscó sobre los 120 000 pagos de la empresa y contó con ese
   * mismo filtro. Repetir la búsqueda aquí solo podría enseñar menos filas de
   * las que el contador anuncia.
   */
  get filtered(): Payment[] {
    return this.payments;
  }
  get totalByCurrency(): CurrencyAmount[] {
    return confirmedPaymentTotals(this.payments);
  }

  get availableReceiptCount(): number {
    return paymentReceiptCount(this.payments);
  }
  get todayTotalByCurrency(): CurrencyAmount[] {
    return operationalTodayPaymentTotals(this.payments);
  }
  loadInitial(): void {
    this.loading = true;
    this.loadError = '';
    forkJoin({
      payments: this.paymentsApi.payments(this.search, 1, this.pageSize, this.statusFilter, { date: this.dateFilter, mine: this.mine }),
      loans: this.canCreate
        ? this.loansApi.loans('DISBURSED', '', 1, this.loanOptionsLimit)
        : of(null),
      collectors: this.canCreate ? this.collectionGoalsApi.paymentCollectors() : of([])
    }).pipe(
      // Al salir de Pagos la consulta se cancela (2H-09): no queda viva ni pinta una vista destruida.
      takeUntilDestroyed(this.destroyRef),
      finalize(() => {
        this.loading = false;
        if (!this.destroyed) this.cdr.detectChanges();
      })
    ).subscribe({
      next: ({ payments, loans, collectors }) => {
        this.payments = payments.items;
        this.total = payments.pagination.total;
        this.totalPages = payments.pagination.totalPages;
        this.loans = loansWithOutstandingBalance(loans?.items ?? []);
        this.collectors = collectors;
        if (this.canCreate && this.requestedNewPayment) {
          // «Registrar pago» desde Inicio: el formulario ya abierto, sin
          // buscar el botón. Solo una vez; recargar no lo vuelve a abrir.
          this.requestedNewPayment = false;
          this.openForm();
        } else if (this.canCreate && this.requestedLoanId) {
          const selected = this.loans.find((loan) => loan.id === this.requestedLoanId);
          if (selected) {
            this.model = { ...this.emptyModel(), loanId: selected.id };
            this.error = '';
            this.showForm = true;
            this.selectLoan(selected.id);
            if (this.requestedCollectionActionId) this.model.collectionActionId = this.requestedCollectionActionId;
          } else {
            this.toast.info('El préstamo ya no está activo o no tiene saldo pendiente.');
          }
          this.requestedLoanId = '';
        }
      },
      error: (error: unknown) => {
        this.loadError = apiErrorMessage(error, 'No pudimos cargar los pagos.');
      }
    });
  }
  load(): void {
    this.loading = true;
    this.loadError = '';
    this.listState.remember('payments', {
      search: this.search, status: this.statusFilter, mine: this.mine, date: this.dateFilter, page: this.page
    });
    this.paymentsApi.payments(
      this.search, this.page, this.pageSize, this.statusFilter, { date: this.dateFilter, mine: this.mine }
    ).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => {
        this.loading = false;
        if (!this.destroyed) this.cdr.detectChanges();
      })
    ).subscribe({
      next: (response) => {
        this.payments = response.items;
        this.total = response.pagination.total;
        this.totalPages = response.pagination.totalPages;
        if (this.page > this.totalPages) {
          this.page = this.totalPages;
          this.load();
        }
      },
      error: (error: unknown) => {
        this.loadError = apiErrorMessage(error, 'No pudimos cargar los pagos.');
      }
    });
  }
  updateSearch(term: string): void {
    this.search = term;
    this.searchInput.next(term);
  }
  goToPage(page: number): void {
    if (page < 1 || page > this.totalPages || page === this.page) return;
    this.page = page;
    this.load();
  }

  /*
   * El estado se resuelve en PostgreSQL. Recortarlo aquí solo acotaría la
   * página descargada, y «qué se anuló este mes» es una pregunta sobre el
   * historial entero.
   */
  updateStatus(status: PaymentStatusFilter): void {
    if (status === this.statusFilter) return;
    this.statusFilter = status;
    this.page = 1;
    this.load();
  }

  updateMine(mine: boolean): void {
    if (mine === this.mine) return;
    this.mine = mine;
    this.page = 1;
    this.load();
  }

  updateDate(date: string): void {
    if (date === this.dateFilter) return;
    this.dateFilter = date;
    this.page = 1;
    this.load();
  }

  /** Reimprimir desde la lista: mismo documento inmutable, sin abrir el diálogo. */
  printing = '';
  printPayment(payment: Payment): void {
    if (!payment.hasReceipt || this.printing) return;
    this.printing = payment.id;
    this.paymentsApi.paymentReceiptHtml(payment.id).pipe(
      finalize(() => { this.printing = ''; this.cdr.detectChanges(); })
    ).subscribe({
      next: (html) => {
        if (!this.receiptPrinter.print(html)) this.toast.error('El navegador bloqueó la ventana de impresión.');
      },
      error: (error: unknown) => {
        this.toast.error(apiErrorMessage(error, 'No pudimos cargar el recibo para imprimirlo.'));
      }
    });
  }

  updatePageSize(size: number): void {
    if (size === this.pageSize) return;
    this.pageSize = size;
    guardarPreferencia(PAYMENT_PAGE_SIZE_STORAGE_KEY, String(size));
    // Se vuelve a la primera: la página tres de 25 en 25 no es la de 50 en 50.
    this.page = 1;
    this.load();
  }
  /**
   * Préstamos que puede elegir quien registra el cobro.
   *
   * Ya no llegan todos. En una empresa con 22 000 créditos vivos, un
   * desplegable con 22 000 opciones no es una lista: es un sitio donde no se
   * encuentra nada, y además obligaba al servidor a calcular 22 000 saldos
   * para que la persona eligiera uno. Se busca por nombre, documento o
   * número de préstamo y llegan los primeros que coincidan.
   */
  loadLoans(term = this.loanSearch): void {
    this.loansApi.loans('DISBURSED', term, 1, this.loanOptionsLimit).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (response) => {
        this.loans = loansWithOutstandingBalance(response.items);
        this.loanOptionsTruncated =
          response.pagination.total > response.items.length;
        this.cdr.detectChanges();
      },
      // Un fallo real se dice; antes quedaba como error sin manejar en la consola (2H-09).
      error: (error: unknown) => this.toast.error(apiErrorMessage(error, 'No pudimos buscar los préstamos.'))
    });
  }
  updateLoanSearch(term: string): void {
    this.loanSearch = term;
    this.loanSearchInput.next(term);
  }
  openForm(): void {
    if (!this.canCreate) return;
    this.model = this.emptyModel();
    this.lastPaymentFingerprint = '';
    this.selectedLoanDetail = null;
    this.paymentDueContext = null;
    this.installmentSelection = { kind: 'CUSTOM' };
    this.eligibleCash = null;
    this.loadingLoanDetail = false;
    this.resetAccountFunding();
    this.error = '';
    this.intentChange = '';
    this.showForm = true;
  }
  async save(form: NgForm): Promise<void> {
    if (form.invalid || this.saving || this.confirming) {
      if (!this.saving && !this.confirming) {
        form.control.markAllAsTouched();
        this.error = 'Revisa los campos marcados antes de continuar.';
      }
      return;
    }
    if (this.fundingSource === 'ACCOUNT') {
      if (this.model.collectionActionId) {
        this.error = 'Para continuar con Ahorros, quita el vínculo con la gestión de cobranza.';
        return;
      }
      await this.saveFromAccount();
      return;
    }
    const requirementMessage = paymentRequirementMessage(this.model, {
      cashSessionRequired: this.eligibleCash?.sessionRequired ?? false,
      evidenceRequired: this.eligibleCash?.method?.requiresEvidence ?? false,
      principalBlockMessage: this.principalBlockMessage
    });
    if (requirementMessage) {
      this.error = requirementMessage;
      return;
    }
    if (this.paymentPreview?.blockers.length) {
      this.error = this.paymentPreview.blockers[0];
      return;
    }
    // Si el importe elegido ya no completa las cuotas que promete (otro
    // cobro, una condonación o un cambio de fecha), se actualiza y se pide
    // revisar antes de confirmar: nunca se registra con una promesa vieja.
    const expected = this.model.paymentType === 'INSTALLMENT'
      ? expectedSettledInstallments(this.installmentSelection)
      : null;
    if (expected !== null && this.paymentPreview
      && this.paymentPreview.installmentsSettled < expected) {
      this.error = 'El importe del préstamo cambió. Revisa el nuevo monto antes de confirmar.';
      this.refreshDueContext();
      return;
    }
    const intent = this.reviewedIntent();
    if (!intent) return;
    const loan = this.loans.find((item) => item.id === this.model.loanId);
    const total = this.money(Number(this.model.amount));
    const cashSession = this.eligibleCash?.items.find((item) => item.id === this.model.cashSessionId);
    this.confirming = true;
    let confirmed = false;
    try {
      confirmed = await this.confirmation.ask({
        title: this.model.paymentType === 'PRINCIPAL' ? 'Registrar abono a capital' : 'Registrar pago',
        message: this.paymentPreview
          ? 'Revisa cómo se aplicará antes de registrarlo. Después solo podrá anularse, no editarse.'
          : 'Revisa los datos antes de registrarlo. Después solo podrá anularse, no editarse.',
        summary: paymentConfirmationSummary({
          form: this.model,
          preview: this.paymentPreview,
          clientName: this.paymentPreview?.clientName ?? loan?.clientName ?? 'Cliente',
          loanNumber: this.paymentPreview?.loanNumber ?? loan?.loanNumber ?? '',
          currency: this.selectedCurrency,
          dueContext: this.paymentDueContext,
          cashSessionLabel: cashSession ? `${cashSession.cashRegisterName} · ${cashSession.branchName}` : ''
        }),
        confirmLabel: `${this.model.paymentType === 'PRINCIPAL' ? 'Abonar' : 'Registrar'} ${total}`
      });
    } finally {
      this.confirming = false;
    }
    if (!confirmed) return;

    this.saving = true;
    // La huella confirmada viaja con el cobro: otra huella es otro contenido y lleva otra clave.
    let payload = { ...createPaymentPayload(this.model), expectedIntent: intent };
    const fingerprint = JSON.stringify({ ...payload, idempotencyKey: '' });
    if (this.lastPaymentFingerprint && this.lastPaymentFingerprint !== fingerprint) {
      this.model.idempotencyKey = crypto.randomUUID();
      payload = { ...createPaymentPayload(this.model), expectedIntent: intent };
    }
    this.lastPaymentFingerprint = JSON.stringify({ ...payload, idempotencyKey: '' });
    this.paymentsApi.createPayment(payload).pipe(
      finalize(() => {
        this.saving = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (created) => {
        this.payments = [created, ...this.payments];
        this.showForm = false;
        this.selectedLoanDetail = null;
        this.paymentDueContext = null;
        this.loadLoans();
        if (created.idempotentReplay) {
          this.toast.info(`El pago ${created.receiptNumber} ya estaba registrado; no se duplicó.`);
        } else if (created.paymentType === 'PRINCIPAL' && created.scheduleChange) {
          const change = created.scheduleChange;
          const result = change.newRemainingInstallments === 0
            ? 'El préstamo quedó saldado.'
            : created.principalStrategy === 'REDUCE_TERM'
              ? `Ahora quedan ${change.newRemainingInstallments} cuotas.`
              : `La nueva cuota aproximada es ${this.money(change.newInstallmentAmount)}.`;
          this.toast.success(`Abono ${created.receiptNumber} registrado. ${result}`);
        }
        // El resultado lleva su siguiente paso: imprimir, otro pago o volver.
        this.justRegistered = created;
        this.openReceipt(created);
      },
      error: (error: unknown) => {
        this.error = paymentErrorMessage(error);
        this.noteStaleIntent(error);
        // El servidor rechazó el cobro por el estado del préstamo: se vuelven
        // a pedir los importes para que la siguiente confirmación sea sobre
        // cifras actuales.
        const status = (error as { status?: number } | null)?.status;
        if (status === 409 || status === 422) this.refreshDueContext();
      }
    });
  }

  /**
   * Cierre 2H (2H-01): solo se confirma sobre la previsualización vigente de este
   * préstamo, modalidad e importe; su huella viaja con el cobro y el servidor la
   * vuelve a calcular con el préstamo bloqueado.
   */
  private reviewedIntent(): string | null {
    const intent = this.paymentPreviewLoading ? null : confirmedIntent(this.paymentPreview, this.model);
    if (intent) return intent;
    this.error = this.paymentPreviewLoading
      ? 'Espera el resumen del pago antes de confirmar.'
      : 'Revisa el resumen actualizado del pago antes de confirmar.';
    this.requestPreview();
    return null;
  }

  /**
   * 409 de intención: nada se registró. Se muestra qué cambió, se piden los importes
   * actuales y la siguiente confirmación vuelve a preguntar. Nunca se reenvía sola.
   */
  private noteStaleIntent(error: unknown): void {
    const stale = staleIntentFromError(error);
    if (!stale) return;
    this.intentChange = intentChangeMessage(this.paymentPreview?.intentTargets, stale, (value) => this.money(value));
    this.requestPreview();
  }

  /** «Registrar otro pago» desde el resultado: formulario limpio, misma pantalla. */
  registerAnother(): void {
    this.closeReceipt();
    this.openForm();
  }

  goHome(): void {
    this.closeReceipt();
    void this.router.navigate(['/inicio']);
  }
  methodLabel(value: string): string {
    return paymentMethodLabel(value);
  }
  selectLoan(loanId: string): void {
    delete this.model.collectionActionId;
    this.selectedLoanDetail = null;
    this.paymentDueContext = null;
    this.resetAccountFunding();
    this.error = '';
    this.intentChange = '';
    if (!loanId) return;
    this.loadAccountContext(loanId);
    this.loadingLoanDetail = true;
    forkJoin({
      loan: this.loansApi.loanDetail(loanId),
      due: this.paymentsApi.dueContext(loanId)
    }).pipe(
      finalize(() => {
        this.loadingLoanDetail = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: ({ loan, due }) => {
        this.selectedLoanDetail = loan;
        this.paymentDueContext = due;
        this.installmentSelection = defaultInstallmentSelection(due);
        this.setPaymentType(this.model.paymentType);
        this.loadEligibleCash();
      },
      error: (error: unknown) => {
        this.error = apiErrorMessage(
          error,
          'No pudimos consultar las cuotas del préstamo.'
        );
      }
    });
  }
  paymentMethodChanged(): void {
    this.model.cashSessionId = '';
    this.model.evidenceIds = [];
    this.loadEligibleCash();
  }
  cashSessionChanged(): void {
    this.model.evidenceIds = [];
  }
  uploadPaymentEvidence(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file || this.uploadingEvidence) return;
    if (this.eligibleCash?.sessionRequired && !this.model.cashSessionId) {
      this.error = 'Selecciona una jornada antes de adjuntar la evidencia.';
      input.value = '';
      return;
    }
    this.uploadingEvidence = true;
    this.error = '';
    this.cashApi.uploadCashEvidence(file, {
      cashSessionId: this.model.cashSessionId || undefined,
      purpose: 'PAYMENT',
      method: this.model.method
    }).pipe(finalize(() => {
      this.uploadingEvidence = false;
      input.value = '';
      this.cdr.detectChanges();
    })).subscribe({
      next: (evidence) => {
        this.model.evidenceIds = [evidence.id];
        this.toast.success('Evidencia validada y protegida correctamente.');
      },
      error: (error: unknown) => {
        this.model.evidenceIds = [];
        this.error = apiErrorMessage(
          error,
          'No pudimos validar la evidencia. Verifica el archivo.'
        );
      }
    });
  }
  private loadEligibleCash(): void {
    if (!this.model.loanId || !this.selectedCurrency || !this.model.method) {
      this.eligibleCash = null;
      return;
    }
    this.paymentDenominations = [];
    this.model.receivedDenominationLines = [];
    this.model.changeDenominationLines = [];
    const currency = this.selectedCurrency;
    const method = this.model.method;
    const loanId = this.model.loanId;
    const isCurrentContext = () => currency === this.selectedCurrency
      && method === this.model.method && loanId === this.model.loanId;
    this.loadingCashContext = true;
    this.cashApi.eligibleCashSessions(currency, method).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => {
        if (!isCurrentContext()) return;
        this.loadingCashContext = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (context) => {
        if (!isCurrentContext()) return;
        this.eligibleCash = context;
        if (context.items.length === 1 && context.sessionRequired) {
          this.model.cashSessionId = context.items[0].id;
        }
        // El backend decide si hay Caja física. Un cobro directo sin Caja no
        // necesita denominaciones ni debe consultar su endpoint deshabilitado.
        if (method === 'CASH' && context.sessionRequired) {
          this.denominationsApi.forCurrency(currency).pipe(
            takeUntilDestroyed(this.destroyRef)
          ).subscribe({
            next: (rows) => {
              if (!isCurrentContext()) return;
              this.paymentDenominations = rows;
              this.cdr.detectChanges();
            },
            error: () => {
              if (!isCurrentContext()) return;
              this.error = 'No pudimos consultar los billetes y monedas. Vuelve a seleccionar la forma de pago para reintentar.';
              this.cdr.detectChanges();
            }
          });
        }
      },
      error: (error: unknown) => {
        if (!isCurrentContext()) return;
        this.eligibleCash = null;
        this.error = apiErrorMessage(
          error,
          'No pudimos consultar las jornadas de caja.'
        );
      }
    });
  }
  setPaymentType(type: PaymentFormType): void {
    if (type === 'PRINCIPAL' && !this.allowPrincipalPrepayments) return;
    this.model.paymentType = type;
    this.error = '';
    this.paymentPreview = null;
    if (type === 'INSTALLMENT') {
      this.model.principalStrategy = null;
      this.usePendingInstallmentAmount();
    } else {
      this.model.principalStrategy = 'REDUCE_TERM';
      this.model.amount = null;
      this.installmentSelection = { kind: 'CUSTOM' };
    }
    this.requestPreview();
  }
  setPrincipalStrategy(strategy: PrincipalPaymentStrategy): void {
    this.model.principalStrategy = strategy;
  }
  /**
   * El monto cambió: el resumen deja de valer hasta que llegue el nuevo. Un
   * importe escrito a mano solo sigue contando como «N cuotas» si coincide al
   * centavo con el del servidor; si no, pasa a monto libre.
   */
  amountChanged(): void {
    if (this.model.paymentType === 'INSTALLMENT') {
      const amount = this.model.amount === null || this.model.amount === undefined
        ? null : Number(this.model.amount);
      this.installmentSelection = selectionForAmount(this.paymentDueContext, amount);
    }
    this.requestPreview();
  }

  /** Cuota más antigua, varias, todo lo vencido u otro importe. */
  selectInstallments(selection: InstallmentSelection): void {
    if (this.model.paymentType !== 'INSTALLMENT') return;
    this.error = '';
    this.applyInstallmentSelection(selection);
  }

  private applyInstallmentSelection(selection: InstallmentSelection): void {
    this.installmentSelection = selection;
    this.model.amount = selection.kind === 'INSTALLMENTS'
      ? amountForSelection(this.paymentDueContext, selection)
      : null;
    this.requestPreview();
  }

  /** Vuelve a pedir los importes exigibles conservando la selección. */
  refreshDueContext(): void {
    const loanId = this.model.loanId;
    if (!loanId) return;
    const selection = this.installmentSelection;
    this.paymentsApi.dueContext(loanId).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      error: (error: unknown) => this.toast.error(apiErrorMessage(error, 'No pudimos actualizar los importes del préstamo.')),
      next: (due) => {
        if (this.model.loanId !== loanId) return;
        this.paymentDueContext = due;
        if (this.model.paymentType === 'INSTALLMENT' && selection.kind === 'INSTALLMENTS') {
          const count = Math.min(selection.count, due.installments.length);
          // Conserva el aviso: quien cobra debe revisar el importe nuevo.
          this.applyInstallmentSelection(count > 0 ? { kind: 'INSTALLMENTS', count } : { kind: 'CUSTOM' });
        } else {
          this.requestPreview();
        }
        this.cdr.detectChanges();
      }
    });
  }
  collectorModeChanged(): void {
    this.model.collectedByUserId = '';
  }
  usePendingInstallmentAmount(): void {
    this.installmentSelection = defaultInstallmentSelection(this.paymentDueContext);
    this.model.amount = amountForSelection(this.paymentDueContext, this.installmentSelection)
      ?? this.paymentDueContext?.amount ?? null;
    this.requestPreview();
  }
  get nextInstallment() {
    return nextPendingLoanInstallment(this.selectedLoanDetail);
  }
  get principalBlockMessage(): string {
    return principalPaymentBlockMessage(
      this.model.paymentType,
      this.selectedLoanDetail
    );
  }
  get selectedCurrency(): string {
    return loanCurrencyForPayment(
      this.selectedLoanDetail,
      this.loans,
      this.model.loanId,
      this.session.session()?.organization.currency
    );
  }
  money(value: number, currency = this.selectedCurrency): string {
    return formatMoney(value, currency);
  }
  get defaultCurrency(): string {
    return this.session.session()?.organization.currency ?? 'DOP';
  }
  /**
   * Exporta **todos** los pagos, no los de la página.
   *
   * Cuando la pantalla traía 250 filas, armar el CSV con lo que había en
   * memoria daba casi lo mismo. Con 25 por página no: sería un archivo de 25
   * filas llamado «pagos», y nadie que lo abra sabe que le faltan los otros
   * 119 975. El servidor ya sabe hacerlo con el mismo permiso y el mismo
   * alcance de cartera.
   */
  exportCsv(): void {
    if (this.exporting) return;
    this.exporting = true;
    this.paymentsApi.exportPayments().pipe(
      finalize(() => {
        this.exporting = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (blob) => {
        this.browserFiles.download(
          blob,
          `${this.brand.fileSlug()}-pagos-${new Date().toISOString().slice(0, 10)}.csv`
        );
      },
      error: (error: unknown) => {
        this.toast.error(
          apiErrorMessage(error, 'No pudimos exportar los pagos.')
        );
      }
    });
  }
  /** Cambiar la fuente conserva préstamo, tipo e importe; el reparto lo sigue dando el servidor. */
  setFundingSource(source: PaymentFundingSource): void {
    if (source === 'ACCOUNT' && !accountFundingOffered(this.accountContext)) return;
    this.fundingSource = source;
    this.error = '';
    if (source === 'ACCOUNT' && !this.accountFunding.accountId) {
      const eligible = eligibleFundingAccounts(this.accountContext);
      if (eligible.length === 1) this.accountFunding.accountId = eligible[0]!.accountId;
    }
  }

  selectFundingAccount(accountId: string): void {
    const account = selectedFundingAccount(this.accountContext, { ...this.accountFunding, accountId });
    if (!account?.eligible) return;
    this.accountFunding.accountId = accountId;
    this.error = '';
  }

  private resetAccountFunding(): void {
    this.fundingSource = 'METHOD';
    this.accountContext = null;
    this.loadingAccountContext = false;
    this.accountFunding = createEmptyAccountFunding(crypto.randomUUID());
    this.lastAccountFingerprint = '';
  }

  /**
   * Cuentas del prestatario para este préstamo. Si Cuentas no está disponible
   * (módulo apagado, sin permiso o sin conexión), el cobro de siempre no cambia.
   */
  private loadAccountContext(loanId: string): void {
    if (!this.canPayFromAccounts) return;
    this.loadingAccountContext = true;
    this.accountsApi.loanPaymentContext(loanId).pipe(
      catchError(() => of(null)),
      finalize(() => { this.loadingAccountContext = false; this.cdr.detectChanges(); }),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe(context => {
      if (this.model.loanId !== loanId) return;
      this.accountContext = context;
    });
  }

  /** Pago o abono a capital con fondos de una cuenta del prestatario (170). */
  private async saveFromAccount(): Promise<void> {
    const requirement = accountFundingRequirement(this.model, this.accountFunding, this.accountContext)
      || (this.model.paymentType === 'PRINCIPAL' && this.principalBlockMessage) || '';
    if (requirement) {
      this.error = requirement;
      return;
    }
    if (this.paymentPreview?.blockers.length) {
      this.error = this.paymentPreview.blockers[0];
      return;
    }
    const expected = this.model.paymentType === 'INSTALLMENT'
      ? expectedSettledInstallments(this.installmentSelection)
      : null;
    if (expected !== null && this.paymentPreview && this.paymentPreview.installmentsSettled < expected) {
      this.error = 'El importe del préstamo cambió. Revisa el nuevo monto antes de confirmar.';
      this.refreshDueContext();
      return;
    }
    const intent = this.reviewedIntent();
    if (!intent) return;
    const account = selectedFundingAccount(this.accountContext, this.accountFunding)!;
    const loan = this.loans.find((item) => item.id === this.model.loanId);
    const total = this.money(Number(this.model.amount));
    const summary = paymentConfirmationSummary({
      form: { ...this.model, method: 'CUSTOMER_ACCOUNT', reference: '' },
      preview: this.paymentPreview,
      clientName: this.paymentPreview?.clientName ?? loan?.clientName ?? 'Cliente',
      loanNumber: this.paymentPreview?.loanNumber ?? loan?.loanNumber ?? '',
      currency: this.selectedCurrency,
      dueContext: this.paymentDueContext,
      cashSessionLabel: ''
    });
    summary.push(
      { label: 'Cuenta', value: `${account.accountNumber} · ${account.productName}` },
      { label: 'Disponible', value: `${formatMoneyText(account.availableBalance)} ${account.currency}` },
      { label: 'Autorización', value: `${LOAN_PAYMENT_AUTHORIZATION_LABELS[this.accountFunding.authorizationMethod]} · ${this.accountFunding.authorizationReference.trim()}` }
    );
    this.confirming = true;
    let confirmed = false;
    try {
      confirmed = await this.confirmation.ask({
        title: this.model.paymentType === 'PRINCIPAL' ? 'Abonar a capital con la cuenta' : 'Pagar cuotas con la cuenta',
        message: 'Se debitará la cuenta del cliente y se aplicará al préstamo en una sola operación. Después solo podrá anularse.',
        summary,
        confirmLabel: `${this.model.paymentType === 'PRINCIPAL' ? 'Abonar' : 'Pagar'} ${total}`
      });
    } finally {
      this.confirming = false;
    }
    if (!confirmed) return;
    // Mismo contenido, misma clave: un reintento no paga dos veces. Otro contenido, otra clave.
    let input = accountLoanPaymentInput(this.model, this.accountFunding, intent);
    const fingerprint = JSON.stringify({ accountId: this.accountFunding.accountId, ...input, idempotencyKey: '' });
    if (this.lastAccountFingerprint && this.lastAccountFingerprint !== fingerprint) {
      this.accountFunding.idempotencyKey = crypto.randomUUID();
      input = accountLoanPaymentInput(this.model, this.accountFunding, intent);
    }
    this.lastAccountFingerprint = fingerprint;
    this.saving = true;
    this.accountsApi.createLoanPayment(this.accountFunding.accountId, input).pipe(
      finalize(() => { this.saving = false; this.cdr.detectChanges(); })
    ).subscribe({
      next: (created) => this.accountPaymentRegistered(created),
      error: (error: unknown) => {
        this.error = paymentErrorMessage(error);
        this.noteStaleIntent(error);
        const status = (error as { status?: number } | null)?.status;
        if (status === 409 || status === 422) {
          this.refreshDueContext();
          if (this.model.loanId) this.loadAccountContext(this.model.loanId);
        }
      }
    });
  }

  private accountPaymentRegistered(created: AccountLoanPayment): void {
    this.showForm = false;
    this.selectedLoanDetail = null;
    this.paymentDueContext = null;
    this.loadLoans();
    if (created.status === 'PENDING') {
      this.toast.info('Solicitud registrada con los fondos reservados: otra persona debe aprobarla en Cuentas.');
      this.resetAccountFunding();
      return;
    }
    if (created.replayed) {
      this.toast.info(`El pago ${created.receiptNumber} ya estaba registrado; no se duplicó.`);
    } else {
      this.toast.success(`Pago ${created.receiptNumber} registrado. Comprobante de la cuenta: ${created.voucherNumber}.`);
    }
    this.resetAccountFunding();
    if (!created.receiptNumber) return;
    // El recibo REC es el mismo del cobro de siempre e incluye la cuenta debitada y el MOV.
    this.paymentsApi.payments(created.receiptNumber, 1, 1).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (page) => {
        const payment = page.items.find((item) => item.id === created.paymentId);
        if (!payment) return;
        this.payments = [payment, ...this.payments.filter((item) => item.id !== payment.id)];
        this.justRegistered = payment;
        this.openReceipt(payment);
      },
      error: () => this.toast.info('El pago quedó registrado; consulta su recibo en la lista.')
    });
  }

  closeForm(): void {
    this.showForm = false;
    this.paymentPreview = null;
    this.paymentPreviewLoading = false;
  }
  private emptyModel(): PaymentForm {
    return createEmptyPaymentForm({
      idempotencyKey: crypto.randomUUID(),
      deviceId: this.deviceId
    });
  }
  private resolveDeviceId(): string {
    const key = 'algocredito_device_id';
    try {
      const existing = localStorage.getItem(key);
      if (existing) return existing;
      const created = crypto.randomUUID();
      localStorage.setItem(key, created);
      return created;
    } catch {
      return crypto.randomUUID();
    }
  }
  openVoid(payment: Payment): void {
    if (!this.canVoid || payment.status !== 'CONFIRMED') return;
    this.voidTarget = payment;
    this.voidReason = '';
    this.voidError = '';
  }
  closeVoid(): void {
    if (this.voidSaving) return;
    this.voidTarget = null;
    this.voidReason = '';
    this.voidError = '';
  }
  async confirmVoid(form: NgForm): Promise<void> {
    if (!this.voidTarget || this.voidSaving || form.invalid) {
      form.control.markAllAsTouched();
      this.voidError = 'Indica un motivo válido para continuar.';
      return;
    }
    const payment = this.voidTarget;
    const confirmed = await this.confirmation.ask({
      title: 'Confirmar anulación',
      message: `Se anulará el recibo ${payment.receiptNumber} sin borrar su historial.`,
      summary: [
        { label: 'Cliente', value: payment.clientName },
        { label: 'Préstamo', value: payment.loanNumber },
        { label: 'Importe que vuelve al saldo', value: formatMoney(payment.amount, payment.currency), emphasis: true },
        { label: 'Fecha del pago', value: payment.paymentDate.slice(0, 10) }
      ],
      detail: 'El saldo y el cronograma del préstamo se restaurarán dentro de una única transacción.',
      confirmLabel: 'Anular pago',
      tone: 'danger'
    });
    if (!confirmed || !this.voidTarget) return;

    this.voidSaving = true;
    this.voidError = '';
    this.paymentsApi.voidPayment(payment.id, this.voidReason.trim()).pipe(
      finalize(() => {
        this.voidSaving = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: () => {
        this.voidTarget = null;
        this.voidReason = '';
        this.toast.success(`El pago ${payment.receiptNumber} fue anulado y el préstamo fue recalculado.`);
        this.loadInitial();
      },
      error: (error: unknown) => {
        this.voidError = apiErrorMessage(error, 'No pudimos anular el pago.');
      }
    });
  }
  openReceipt(payment: Payment): void {
    this.showReceipt = true;
    this.activeReceipt = null;
    this.activeReceiptPaymentId = payment.id;
    this.receiptError = '';
    this.receiptLoading = true;
    this.activeReceiptHtml = '';
    // Los datos alimentan las acciones de la pantalla; el HTML es el
    // documento que se ve y se imprime. Los dos salen del mismo
    // comprobante inmutable del backend.
    forkJoin({
      receipt: this.paymentsApi.paymentReceipt(payment.id),
      html: this.paymentsApi.paymentReceiptHtml(payment.id)
    }).pipe(
      finalize(() => {
        this.receiptLoading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: ({ receipt, html }) => {
        this.activeReceipt = receipt;
        this.activeReceiptHtml = html;
      },
      error: (error: unknown) => {
        this.receiptError = apiErrorMessage(
          error,
          'No pudimos cargar el recibo histórico.'
        );
      }
    });
  }
  closeReceipt(): void {
    this.justRegistered = null;
    this.showReceipt = false;
    this.activeReceipt = null;
    this.activeReceiptHtml = '';
    this.activeReceiptPaymentId = '';
    this.receiptError = '';
  }
  downloadReceipt(): void {
    if (!this.activeReceipt || !this.activeReceiptPaymentId || this.receiptDownloading) return;
    this.receiptDownloading = true;
    this.paymentsApi.paymentReceiptPdf(this.activeReceiptPaymentId).pipe(
      finalize(() => {
        this.receiptDownloading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (blob) => {
        this.browserFiles.download(
          blob,
          `${this.activeReceipt?.receiptNumber ?? 'recibo'}.pdf`
        );
      },
      error: () => { this.receiptError = 'No pudimos descargar el PDF del recibo.'; }
    });
  }
  printReceipt(): void {
    if (!this.activeReceiptHtml) return;
    if (!this.receiptPrinter.print(this.activeReceiptHtml)) {
      this.receiptError = 'El navegador bloqueó la ventana de impresión.';
    }
  }
}

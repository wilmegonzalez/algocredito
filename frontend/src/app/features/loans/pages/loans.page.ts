import { ClientLookupComponent } from '../../search/components/client-lookup.component';
import { clientScopeIsAssigned } from '../../../shared/utils/client-access';
import { CollateralValuationLinkComponent } from '../../../shared/components/collateral-valuation-link.component';
import { EconomicGroupLinkComponent } from '../../../shared/components/economic-group-link.component';
import { DraftStorageService } from '../../../shared/services/draft-storage.service';
import { ListStateService, pickListState } from '../../../shared/services/list-state.service';
import { FormDraftSession } from '../../../shared/services/form-draft';
import { UnsavedChangesService } from '../../../shared/services/unsaved-changes.service';
import { UnsavedChangesDirective } from '../../../shared/ui/unsaved-changes.directive';
import { DraftBannerComponent } from '../../../shared/ui/draft-banner.component';
import { ValidationFocusDirective } from '../../../shared/ui/validation-focus.directive';
import { FormErrorSummaryComponent } from '../../../shared/ui/form-error-summary.component';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, inject, OnInit, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule, NgForm } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { catchError, debounceTime, distinctUntilChanged, finalize, firstValueFrom, map, of, Subject, switchMap, timer } from 'rxjs';
import {
  LucidePlus as Plus, LucideLandmark as Landmark, LucideX as X,
  LucideCalendarDays as CalendarDays, LucidePercent as Percent,
  LucideClock3 as Clock3, LucideArrowUpRight as ArrowUpRight,
  LucideUserRound as UserRound, LucideSearch as Search,
  LucideChevronDown as ChevronDown,
  LucideLayoutGrid as LayoutGrid, LucideTable2 as Table2,
  LucideRows3 as Rows3, LucideCircleAlert as CircleAlert,
  LucideRefreshCw as RefreshCw
} from '@lucide/angular';
import { ConfirmationService } from '../../../core/confirmation.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { InputFilterDirective } from '../../../shared/ui/input-filter.directive';
import { AmountInputDirective } from '../../../shared/ui/amount-input.directive';
import type {
  Loan,
  LoanClientOption,
  LoanClientOptionsResponse,
  LoanProduct,
  LoanSimulation,
  BusinessGateCheck
} from '../models/loans.models';
import type { LoanListView, LoanRateStanding } from '../domain/loans-page.logic';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { formatMoney } from '../../../shared/utils/currency';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { LoansApiService } from '../data-access/loans-api.service';
import {
  LOAN_STATUS_FILTERS,
  allowedLoanReturnPath,
  createEmptyLoanForm,
  loanApiErrorMessage,
  loanBorrowerInitials,
  loanClientInitials as clientOptionInitials,
  loanCreatePayload,
  loanSimulationRequest,
  loanFormForProduct,
  loanFrequencyLabel,
  loanProductById,
  loanProgress,
  loanStatusLabel,
  loansAfterCreate,
  maximumLoanAmount as resolveMaximumLoanAmount,
  minimumLoanAmount as resolveMinimumLoanAmount,
  projectLoanClientOptions,
  loanHasMoneyOut,
  pendingLoanStepLabel,
  loanProductAllowsRateChoice,
  loanRateStanding,
  LOAN_LIST_VIEWS,
  LOAN_LIST_VIEW_STORAGE_KEY,
  loanHeadlineAmount,
  loanSecondaryLine,
  readLoanListView
} from '../domain/loans-page.logic';
import type { LoanForm } from '../domain/loans-page.types';
import { LoanCreditAssessmentComponent } from '../components/loan-credit-assessment.component';
import { LoanScenariosComponent } from '../components/loan-scenarios.component';
import { clientDisplayName, ClientNamePipe } from '../../../shared/format/client-name';

/** Plazo en meses equivalente, como lo calcula la API para comparar con los límites de los poderes. */
const businessTermMonths = (installments: number, frequency: string) =>
  frequency === 'WEEKLY' ? Math.ceil(installments * 12 / 52) : frequency === 'BIWEEKLY' ? Math.ceil(installments * 12 / 26) : installments;

@Component({
  standalone: true,
  imports: [ClientLookupComponent, CollateralValuationLinkComponent, EconomicGroupLinkComponent, ClientNamePipe, UnsavedChangesDirective, DraftBannerComponent, ValidationFocusDirective, FormErrorSummaryComponent,
    CommonModule, FormsModule, RouterLink, IconComponent, AccessibleDialogDirective,
    InputFilterDirective, AmountInputDirective, PaginationBarComponent, StatusBadgeComponent,
    LoanCreditAssessmentComponent, LoanScenariosComponent
  ],
  templateUrl: './loans.page.html',
  styleUrl: './loans.page.scss'
})
export class LoansPage implements OnInit {
  private readonly loansApi = inject(LoansApiService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly unsaved = inject(UnsavedChangesService);
  /**
   * La solicitud se guarda como borrador en el navegador mientras se
   * captura; se retira al crearla. Es borrador, no un préstamo: nada llega
   * al servidor hasta confirmar.
   */
  private readonly draft = new FormDraftSession<LoanForm>(inject(DraftStorageService), 'loan', {
    ignoreFields: ['frequency', 'installmentCount', 'annualInterestRate']
  });
  get recoveredDraftAge(): string { return this.draft.recoveredAge; }
  private readonly session = inject(SessionService);
  private readonly branchSelection = inject(BranchSelectionService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly clientSearchChanges = new Subject<string>();
  private clientRequestId = 0;
  private returnPath = '';
  readonly icons = {
    Plus, Landmark, X, CalendarDays, Percent, Clock3, ArrowUpRight,
    UserRound, Search, ChevronDown, LayoutGrid, Table2, Rows3,
    CircleAlert, RefreshCw
  };
  readonly listViews = LOAN_LIST_VIEWS;
  /*
   * Cada icono de Lucide tiene su propio tipo, así que el mapa se declara con
   * la unión de los tres. Un `Record<..., unknown>` obligaría a `$any` en la
   * plantilla y dejaría de avisar si algún día se pone ahí algo que no es un
   * icono.
   */
  readonly viewIcons: Record<
    LoanListView, typeof LayoutGrid | typeof Table2 | typeof Rows3
  > = {
    CARDS: LayoutGrid, TABLE: Table2, COMPACT: Rows3
  };
  listView: LoanListView = 'CARDS';
  readonly filters = LOAN_STATUS_FILTERS;
  private readonly listState = inject(ListStateService);
  loans: Loan[] = [];
  loanSearch = '';
  page = 1;
  readonly pageSize = 25;
  totalPages = 1;
  total = 0;
  private readonly loanSearchInput = new Subject<string>();
  private readonly simulationRequests = new Subject<void>();
  simulation: LoanSimulation | null = null;
  simulationLoading = false;
  simulationError = '';
  reviewOpen = false;
  reviewStarted = false;
  persistReview = false;
  reviewReason = '';
  private readonly assessment = viewChild(LoanCreditAssessmentComponent);
  private readonly scenarios = viewChild(LoanScenariosComponent);

  products: LoanProduct[] = [];
  selectedProduct: LoanProduct | null = null;
  selectedClient: LoanClientOption | null = null;
  /** K4-B: requisitos de empresa pendientes del último intento. */
  businessChecks: BusinessGateCheck[] = [];
  clientOptions: LoanClientOption[] = [];
  clientSearch = '';
  clientOptionsPage = 1;
  clientOptionsHasMore = false;
  clientOptionsLoading = false;
  clientPickerOpen = false;
  operationalDate = '';
  filterStatus = '';
  loading = true;
  showForm = false;
  saving = false;
  error = '';
  loadError = '';
  model: LoanForm = this.newLoanForm();

  ngOnInit(): void {
    this.listView = readLoanListView(this.readStoredView());
    this.clientSearchChanges.pipe(
      debounceTime(300),
      distinctUntilChanged(),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe((term) => this.fetchClientOptions(term, 1));
    this.loanSearchInput.pipe(
      debounceTime(350),
      distinctUntilChanged(),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe(() => {
      this.page = 1;
      this.fetchLoans();
    });
    this.simulationRequests.pipe(
      map(() => this.showForm
        ? loanSimulationRequest(this.model, this.selectedProduct, this.canOverrideRate) : null),
      distinctUntilChanged((previous, current) => JSON.stringify(previous) === JSON.stringify(current)),
      switchMap((request) => {
        this.simulation = null;
        this.simulationError = '';
        this.simulationLoading = !!request;
        if (!request) return of(null);
        // Cancela el HTTP anterior al editar. El retardo pertenece a la nueva solicitud.
        return timer(350).pipe(
          switchMap(() => this.loansApi.simulateLoan(request)),
          catchError((error: unknown) => {
            this.simulationError = loanApiErrorMessage(error, 'No pudimos calcular la simulación.');
            return of(null);
          })
        );
      }),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe((simulation) => {
      this.simulation = simulation;
      this.simulationLoading = false;
      this.cdr.markForCheck();
    });
    // ------------------------------------------------------------------
    // El estado llega en la URL cuando se entra desde el panel de trabajo
    // pendiente: «2 préstamos aprobados esperan documentos» abre
    // /prestamos?estado=APPROVED_PENDING_DOCUMENTS.
    //
    // Se aplica **antes** de la primera carga. Aplicarlo después haría dos
    // peticiones y enseñaría un instante la lista completa, que es justo lo
    // que el aviso venía a evitar.
    //
    // Solo se acepta un estado que la pantalla ofrezca de verdad: una URL
    // manipulada no puede pedir un filtro que no existe.
    const requestedStatus = this.route.snapshot.queryParamMap.get('estado');
    // Sin un estado pedido por la URL, volver de una ficha conserva filtro,
    // búsqueda y página.
    const saved = pickListState({ status: '', search: '', page: 1 }, this.listState.restore('loans'));
    const status = requestedStatus ?? saved.status;
    if (this.filters.some((option) => option.value === status)) {
      this.filterStatus = status;
    }
    if (requestedStatus === null) {
      this.loanSearch = saved.search;
      this.page = Math.max(1, Math.trunc(saved.page));
    }
    this.loadInitial();
    const requestedClientId = this.route.snapshot.queryParamMap.get('clientId') ?? '';
    const requestedReturn = this.route.snapshot.queryParamMap.get('returnTo') ?? '';
    this.returnPath = allowedLoanReturnPath(
      requestedClientId,
      requestedReturn
    );
    if (requestedClientId && this.canCreate) this.openForm(requestedClientId);
    // «Nuevo préstamo» desde Inicio abre el formulario directamente; sin el
    // permiso, la URL solo muestra la lista.
    else if (this.route.snapshot.queryParamMap.get('accion') === 'nuevo' && this.canCreate) this.openForm();
  }
  get canViewAllowanceBalance(): boolean {
    return this.branchSelection.selected() === 'ALL' && this.branchSelection.context()?.canViewAll === true
      && this.session.hasPermission('reports.view') && this.session.hasPermission('accounting.view') && !clientScopeIsAssigned(this.session.session()?.permissions);
  }

  get canCreate(): boolean { return this.session.hasPermission('loans.create'); }
  /** El producto declara un rango: la tasa se puede elegir dentro de él. */
  get canChooseRate(): boolean {
    return loanProductAllowsRateChoice(this.selectedProduct);
  }
  /** Permiso para pactar una tasa fuera de lo que admite el producto. */
  get canOverrideRate(): boolean {
    return this.session.hasPermission('loans.interest-rate.override');
  }
  get rateStanding(): LoanRateStanding {
    return loanRateStanding(this.selectedProduct, this.model.annualInterestRate);
  }
  get minimumLoanAmount(): number {
    return resolveMinimumLoanAmount(
      this.selectedProduct,
      this.session.session()?.organization.policies
    );
  }
  get maximumLoanAmount(): number {
    return resolveMaximumLoanAmount(
      this.selectedProduct,
      this.session.session()?.organization.policies
    );
  }
  /**
   * Trae una página de préstamos.
   *
   * Antes esta pantalla pedía **todos** los préstamos de la empresa sin tope
   * y el servidor los unía con todos los pagos para calcular el saldo: 30 000
   * préstamos contra 120 000 pagos, 1 091 ms, en cada carga. Ahora pide 25 y
   * el saldo se calcula solo para esos 25.
   */
  private fetchLoans(): void {
    this.loading = true;
    this.loadError = '';
    this.listState.remember('loans', { status: this.filterStatus, search: this.loanSearch, page: this.page });
    this.loansApi.loans(
      this.filterStatus,
      this.loanSearch,
      this.page,
      this.pageSize
    ).pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (response) => {
        this.loans = response.items;
        this.total = response.pagination.total;
        this.totalPages = response.pagination.totalPages;
        if (this.page > this.totalPages) {
          this.page = this.totalPages;
          this.fetchLoans();
        }
      },
      error: (error) => {
        this.loadError = loanApiErrorMessage(
          error,
          'No pudimos cargar los préstamos.'
        );
      }
    });
  }
  loadInitial(): void {
    this.fetchLoans();
    this.loansApi.loanProducts().subscribe({
      next: (products) => {
        this.products = products;
        if (!this.model.productId && products.length === 1) {
          this.selectProduct(products[0].id);
        }
      },
      error: () => {
        this.error = 'No pudimos cargar productos de préstamo.';
      }
    });
  }
  load(): void {
    this.fetchLoans();
  }
  /** Cambiar de filtro devuelve a la primera página. */
  setFilter(value: string): void {
    this.filterStatus = value;
    this.page = 1;
    this.fetchLoans();
  }
  updateLoanSearch(term: string): void {
    this.loanSearch = term;
    this.loanSearchInput.next(term);
  }
  goToPage(page: number): void {
    if (page < 1 || page > this.totalPages || page === this.page) return;
    this.page = page;
    this.fetchLoans();
  }
  openForm(preselectedClientId = ''): void {
    if (!this.canCreate) return;
    this.model = this.draft.open(this.newLoanForm());
    // Un borrador con cliente elegido vuelve con ese cliente seleccionado.
    if (!preselectedClientId && this.model.clientId) preselectedClientId = this.model.clientId;
    this.selectedClient = null;
    this.selectedProduct = null;
    this.clientOptions = [];
    this.clientSearch = '';
    this.clientPickerOpen = !preselectedClientId;
    this.operationalDate = '';
    this.error = '';
    this.showForm = true;
    this.resetReview();
    this.simulationRequests.next();
    const restoredProduct = this.model.productId;
    if (!this.products.length) {
      this.loansApi.loanProducts().subscribe({
        next: (products) => {
          this.products = products;
          if (restoredProduct && products.some((product) => product.id === restoredProduct)) this.selectProduct(restoredProduct);
          else if (products.length === 1) this.selectProduct(products[0].id);
        }
      });
    } else if (restoredProduct && this.products.some((product) => product.id === restoredProduct)) {
      this.selectProduct(restoredProduct);
    } else if (this.products.length === 1) {
      this.selectProduct(this.products[0].id);
    }
    this.fetchClientOptions('', 1, false, preselectedClientId);
  }
  /** En cada cambio del formulario. Es borrador local: no toca el servidor. */
  saveDraft(): void {
    if (this.showForm) this.draft.save(this.model);
    this.simulationRequests.next();
  }
  discardDraft(): void {
    this.draft.discard();
    this.resetReview();
    this.model = this.newLoanForm();
    this.selectedClient = null;
    this.selectedProduct = null;
    this.simulationRequests.next();
    if (this.products.length === 1) this.selectProduct(this.products[0].id);
  }
  async closeForm(): Promise<void> {
    if (this.saving) return;
    // Con cambios se pregunta; el borrador local se conserva para volver.
    if (!(await this.unsaved.confirmDiscard('lo que no esté en el borrador'))) return;
    this.showForm = false;
    this.resetReview();
    this.simulationRequests.next();
    this.error = '';
    this.clientPickerOpen = false;
    if (this.returnPath) {
      const returnPath = this.returnPath;
      this.returnPath = '';
      void this.router.navigateByUrl(returnPath);
    }
  }
  selectLocatedClient(id: string | undefined): void {
    if (id && this.canCreate) this.fetchClientOptions('', 1, false, id);
  }

  openClientPicker(): void {
    this.clientPickerOpen = true;
    if (!this.clientOptions.length && !this.clientOptionsLoading) {
      this.fetchClientOptions(this.clientSearch, 1);
    }
  }
  onClientSearch(value: string): void {
    this.clientSearch = value;
    this.clientPickerOpen = true;
    this.clientSearchChanges.next(value.trim());
  }
  selectClient(client: LoanClientOption): void {
    if (this.selectedClient?.id !== client.id) this.resetReview();
    this.selectedClient = client;
    this.model.clientId = client.id;
    this.clientPickerOpen = false;
    this.clientSearch = '';
  }
  toggleReview(): void {
    this.reviewOpen = !this.reviewOpen;
    this.reviewStarted = true;
  }

  private resetReview(): void {
    this.reviewOpen = false;
    this.reviewStarted = false;
    this.persistReview = false;
    this.reviewReason = '';
  }

  clearClient(): void {
    this.resetReview();
    this.selectedClient = null;
    this.model.clientId = '';
    this.clientSearch = '';
    this.clientPickerOpen = true;
    this.fetchClientOptions('', 1);
  }
  selectProduct(productId: string): void {
    const product = loanProductById(this.products, productId);
    this.selectedProduct = product;
    Object.assign(
      this.model,
      loanFormForProduct(this.model, product, this.operationalDate)
    );
    this.simulationRequests.next();
  }
  loadMoreClients(): void {
    if (!this.clientOptionsHasMore || this.clientOptionsLoading) return;
    this.fetchClientOptions(this.clientSearch.trim(), this.clientOptionsPage + 1, true);
  }
  private fetchClientOptions(
    term: string,
    page: number,
    append = false,
    selectedId = ''
  ): void {
    const requestId = ++this.clientRequestId;
    this.clientOptionsLoading = true;
    this.loansApi.loanClientOptions(term, page, 15, selectedId).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => {
        if (requestId === this.clientRequestId) {
          this.clientOptionsLoading = false;
          this.cdr.detectChanges();
        }
      })
    ).subscribe({
      next: (response) => {
        if (requestId !== this.clientRequestId) return;
        this.applyClientOptions(response, append);
        if (selectedId) {
          if (response.selected) {
            this.selectClient(response.selected);
          } else {
            this.error = 'El cliente no existe en esta empresa o no está habilitado para recibir préstamos.';
            this.clientPickerOpen = true;
          }
        }
      },
      error: (error) => {
        if (requestId !== this.clientRequestId) return;
        this.error = loanApiErrorMessage(
          error,
          'No pudimos buscar los clientes habilitados.'
        );
        this.clientOptions = [];
        this.clientOptionsHasMore = false;
      }
    });
  }
  private applyClientOptions(response: LoanClientOptionsResponse, append: boolean): void {
    const projection = projectLoanClientOptions(
      this.clientOptions,
      this.model.firstPaymentDate,
      response,
      append,
      this.selectedProduct?.gracePeriodDays
    );
    this.clientOptions = projection.clientOptions;
    this.clientOptionsPage = projection.page;
    this.clientOptionsHasMore = projection.hasMore;
    this.operationalDate = projection.operationalDate;
    this.model.firstPaymentDate = projection.firstPaymentDate;
  }
  async save(form: NgForm): Promise<void> {
    if (form.invalid || this.saving) { form.control.markAllAsTouched(); return; }
    const client = this.selectedClient;
    const worksheet = this.assessment();
    if (this.persistReview && worksheet && !worksheet.canSaveDraft) {
      this.error = 'Actualiza la consulta del sueldo antes de guardar la evaluación.';
      this.reviewOpen = true;
      return;
    }
    const evaluation = this.persistReview ? worksheet?.draft() : null;
    if (this.persistReview && (!evaluation || this.reviewReason.trim().length < 3)) {
      this.error = 'Indica el motivo para guardar la evaluación con esta solicitud.';
      this.reviewOpen = true;
      return;
    }
    const assessment = evaluation ? {
      ...evaluation, ...this.scenarios()?.recordedSelection(), reason: this.reviewReason.trim(),
      expectedVersion: 0, idempotencyKey: crypto.randomUUID(), documentIds: []
    } : null;
    const simulation = this.simulation?.firstPaymentDate === this.model.firstPaymentDate ? this.simulation : null;
    // K4-B: una empresa solo solicita si sus requisitos se cumplen; su huella viaja con la solicitud.
    let businessLending: { checksSha256: string } | null = null;
    this.businessChecks = [];
    if (client?.partyType === 'COMPANY') {
      try {
        const gates = await firstValueFrom(this.loansApi.businessLendingReadiness(client.id, {
          productId: this.model.productId, amount: Number(this.model.principal).toFixed(2), currency: this.organizationCurrency,
          termMonths: businessTermMonths(Number(this.model.installmentCount), this.model.frequency)
        }));
        if (!gates.ready) {
          this.businessChecks = gates.checks.filter((c) => c.status === 'FAIL');
          this.error = 'La empresa todavía no cumple los requisitos para solicitar este préstamo.';
          this.cdr.markForCheck();
          return;
        }
        businessLending = { checksSha256: gates.checksSha256 };
      } catch (error) {
        this.error = loanApiErrorMessage(error, 'No pudimos comprobar los requisitos de la empresa.');
        this.cdr.markForCheck();
        return;
      }
    }
    const confirmed = await this.confirmation.ask({
      title: 'Confirmar nuevo préstamo',
      message: `Se registrará un préstamo para ${client ? clientDisplayName(client) : 'el cliente seleccionado'}.`,
      detail: `${this.money(Number(this.model.principal))} de capital · ${this.model.installmentCount} cuotas ${this.frequencyLabel(this.model.frequency).toLowerCase()}es`
        + (simulation ? ` · Total estimado ${this.money(simulation.summary.totalPayable, simulation.currency)}` : ''),
      confirmLabel: 'Crear préstamo'
    });
    if (!confirmed) return;

    this.saving = true;
    this.loansApi.createLoan({
      ...loanCreatePayload(this.model), ...(assessment ? { creditAssessment: assessment } : {}),
      ...(businessLending ? { businessLending } : {})
    }).pipe(
      finalize(() => {
        this.saving = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (created) => {
        this.draft.completed();
        this.filterStatus = '';
        this.loans = loansAfterCreate(this.loans, created);
        this.showForm = false;
        this.resetReview();
        this.simulationRequests.next();
        this.toast.success('Solicitud creada; el cronograma iniciará al desembolsar.');
        if (this.returnPath) {
          const returnPath = this.returnPath;
          this.returnPath = '';
          void this.router.navigateByUrl(returnPath);
        }
      },
      error: (error) => {
        this.error = loanApiErrorMessage(
          error,
          'No pudimos crear el préstamo.'
        );
      }
    });
  }
  /**
   * Cambia entre fichas, tabla y lista.
   *
   * No vuelve a pedir los préstamos: son los mismos datos dibujados de otra
   * forma, y una recarga aquí solo añadiría una espera sin ninguna fila nueva.
   */
  setListView(view: LoanListView): void {
    if (view === this.listView) return;
    this.listView = view;
    this.storeView(view);
    /*
     * Si la última carga falló no hay nada que redibujar: cambiar de vista
     * dejaba la pantalla igual, con el mismo aviso de error, y parecía que el
     * botón no hacía nada. Se reintenta, que es lo que se está pidiendo.
     */
    if (this.loadError) this.loadInitial();
  }

  /*
   * El almacenamiento del navegador puede fallar —modo privado, permisos del
   * sitio— y quedarse sin recordar la vista no es motivo para tumbar la
   * pantalla: se sigue con fichas.
   */
  private readStoredView(): string | null {
    try {
      return localStorage.getItem(LOAN_LIST_VIEW_STORAGE_KEY);
    } catch {
      return null;
    }
  }

  private storeView(view: LoanListView): void {
    try {
      localStorage.setItem(LOAN_LIST_VIEW_STORAGE_KEY, view);
    } catch {
      // Preferencia de presentación: perderla no cambia ningún dato.
    }
  }

  /** Importe que encabeza el préstamo, igual en las tres vistas. */
  headline(loan: Loan) { return loanHeadlineAmount(loan); }

  /** Línea de apoyo en la lista compacta. */
  secondaryLine(loan: Loan): string { return loanSecondaryLine(loan); }

  hasMoneyOut(loan: { status: string }): boolean {
    return loanHasMoneyOut(loan.status);
  }

  /** Qué se espera del préstamo mientras no haya desembolso. */
  pendingStep(loan: { status: string }): string {
    return pendingLoanStepLabel(loan.status);
  }

  progress(loan: Loan): number { return loanProgress(loan); }
  statusLabel(value: string): string {
    return loanStatusLabel(value);
  }
  frequencyLabel(value: string): string { return loanFrequencyLabel(value); }
  initials(name: string): string { return loanBorrowerInitials(name); }
  get organizationCurrency(): string {
    return this.session.session()?.organization.currency ?? 'DOP';
  }

  money(value: number, currency = this.organizationCurrency): string {
    return formatMoney(value, currency);
  }
  backdrop(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) this.closeForm();
  }
  clientInitials(client: LoanClientOption): string {
    return clientOptionInitials(client);
  }
  private newLoanForm(): LoanForm {
    const policies = this.session.session()?.organization.policies;
    return createEmptyLoanForm({
      minimumAmount: this.minimumLoanAmount,
      maximumAmount: this.maximumLoanAmount,
      defaultInterestRate: policies?.defaultInterestRate,
      defaultFrequency: policies?.defaultPaymentFrequency
    });
  }
}

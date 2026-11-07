import { OpeningNavigationService } from '../../../shared/services/opening-navigation.service';
import { accountOpeningNavigation } from '../../../shared/utils/account-opening-navigation';
import { ClientAccountsPanelComponent } from '../components/client-accounts-panel.component';
import { AccountEnablementComponent } from '../components/account-enablement.component';
import { AccountOperationsComponent } from '../components/account-operations.component';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, inject, OnInit } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { debounceTime, finalize, forkJoin, of, Subject } from 'rxjs';
import {
  LucideBadgeCheck as BadgeCheck, LucidePlus as Plus, LucideShieldCheck as ShieldCheck,
  LucideWallet as Wallet, LucideX as X
} from '@lucide/angular';
import { UnsavedChangesService } from '../../../shared/services/unsaved-changes.service';
import { UnsavedChangesDirective } from '../../../shared/ui/unsaved-changes.directive';
import { ConfirmationService } from '../../../core/confirmation.service';
import { AutoDebitAdminComponent } from '../components/autodebit-admin.component';
import { AutoDebitAlertsComponent } from '../components/autodebit-alerts.component';
import { AutoDebitExceptionsComponent } from '../components/autodebit-exceptions.component';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { IconComponent } from '../../../shared/ui/icon.component';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import { IdentityConflictsComponent } from '../components/identity-conflicts.component';
import { ProductInterestTermsComponent } from '../components/product-interest-terms.component';
import {
  ACCOUNT_RESTRICTION_LABELS, ACCOUNT_STATUS_LABELS, AUTHORIZATION_ACTION_LABELS, commercialNotice,
  DILIGENCE_LABELS, LOAN_PAYMENT_AUTHORIZATION_LABELS, LOAN_PAYMENT_TYPE_LABELS, TRANSFER_REVIEW_REASON_LABELS,
  TRANSFER_STATUS_LABELS, accountStatusTone, formatCalendarDate, formatMoneyText, formatRateText, holderName,
  newIdempotencyKey
} from '../accounts.labels';
import type {
  AccountList, AccountProduct, AccountProductVersionInput, ApprovedClientOption, AccountsAvailability, AccountStatus, AccountWithdrawal,
  AccountTransfer, TransferReversal, AccountLoanPayment,
  CustomerAccount, DueDiligenceLevel, InterestTerms, PendingInterestReversal, AccountOpeningContext, ProductInterestTermsView
} from '../accounts.models';

export type AccountsTab = 'accounts' | 'requests' | 'alerts' | 'products' | 'configuration' | 'names' | 'autodebit' | 'conflicts';
const TABS: AccountsTab[] = ['accounts', 'requests', 'alerts', 'products', 'configuration', 'names', 'autodebit', 'conflicts'];

interface ProductForm {
  code: string; productType: string; name: string; description: string; requiresAffiliation: boolean;
  minDueDiligenceLevel: DueDiligenceLevel | ''; requiresIdentityDocument: boolean; maxAccountsPerClient: number | null;
  changeReason: string;
  /** 169: transferencias internas y sus límites (texto decimal exacto). */
  transfersEnabled: boolean; transferApprovalThreshold: string; maxTransferPerOperation: string; maxTransferPerDay: string;
  /** 170: pagos de préstamos del titular con fondos de la cuenta y su umbral de aprobación. */
  loanPaymentsEnabled: boolean; loanPaymentApprovalThreshold: string;
  /** 171: débitos automáticos de cuotas (exige pagos de préstamos). */
  loanAutodebitEnabled: boolean;
}

/**
 * Consulta y apertura presencial de Cuentas de Clientes.
 *
 * Toda decisión (llaves técnica/comercial/legal, permisos, separación de
 * funciones, numeración) la toma el backend; la pantalla solo refleja sus
 * capacidades. La apertura no genera operaciones monetarias.
 */
@Component({
  selector: 'app-accounts-page',
  standalone: true,
  imports: [ClientAccountsPanelComponent, UnsavedChangesDirective, AccountEnablementComponent, AccountOperationsComponent, AutoDebitAdminComponent, AutoDebitAlertsComponent, AutoDebitExceptionsComponent, ProductInterestTermsComponent, CommonModule, FormsModule, RouterLink, PageHeaderComponent, IconComponent, StatusBadgeComponent,
    EmptyStateComponent, AccessibleDialogDirective, IdentityConflictsComponent],
  templateUrl: './accounts.page.html',
  styleUrl: './accounts.page.scss'
})
export class AccountsPage implements OnInit {
  readonly openingNavigation=inject(OpeningNavigationService);

  private readonly api = inject(AccountsApi);
  private readonly session = inject(SessionService);
  private readonly unsaved = inject(UnsavedChangesService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  readonly icons = { BadgeCheck, Plus, ShieldCheck, Wallet, X };
  readonly statusLabels = ACCOUNT_STATUS_LABELS;
  readonly restrictionLabels = ACCOUNT_RESTRICTION_LABELS;
  readonly diligenceLabels = DILIGENCE_LABELS;
  readonly authorizationLabels = AUTHORIZATION_ACTION_LABELS;
  readonly statuses = Object.keys(ACCOUNT_STATUS_LABELS) as AccountStatus[];
  readonly reasonMin = REASON_MIN_LENGTH;
  readonly tone = accountStatusTone;
  readonly holder = holderName;
  readonly money = formatMoneyText;
  readonly termGroups = [
    { key: 'client', title: 'Cliente', help: 'Persona o institución registrada en tu empresa.' },
    { key: 'account', title: 'Cuenta', help: 'Cuenta que se abre para un cliente.' },
    { key: 'holder', title: 'Titular', help: 'Persona a cuyo nombre está la cuenta.' },
    { key: 'authorized', title: 'Persona autorizada', help: 'Persona con autorización para actuar sobre una cuenta.' }
  ];

  settingsMode = this.route.snapshot?.data?.['accountsSettings'] === true;
  tab: AccountsTab = 'accounts';
  get canConfigureAutoDebit() { return this.session.hasPermission('accounts.autodebit.configure'); }
  get canReviewEnablement() { return this.canManageTerms || this.session.hasPermission('audit.view'); }
  get settingsSections(): { tab: AccountsTab; section: string; label: string; help: string }[] {
    return [
      ...(this.canManageProducts ? [{tab: 'products' as const, section: 'productos', label: 'Productos de cuentas', help: 'Condiciones y versiones'}] : []),
      ...(this.canReviewEnablement ? [{tab: 'configuration' as const, section: 'habilitacion', label: 'Habilitación de tipos de cuenta', help: 'Declaraciones y respaldo legal'}] : []),
      ...(this.canConfigureAutoDebit ? [{tab: 'autodebit' as const, section: 'debitos', label: 'Débitos automáticos', help: 'Horario y reglas de cobro'}] : []),
      ...(this.canManageTerms ? [{tab: 'names' as const, section: 'nombres', label: 'Personalización de nombres', help: 'El lenguaje de tu institución'}] : [])
    ];
  }
  get canAccessSettings() { return this.settingsSections.length > 0; }

  /** 172: alertas de débitos automáticos pendientes, con el alcance de quien consulta. */
  alertCount = 0;
  /** Pestaña de alertas: alertas abiertas o seguimiento de todos los débitos. */
  autoDebitPanel: 'alerts' | 'debits' = 'alerts';
  autoDebitFollowId: string | null = null;
  availability: AccountsAvailability | null = null;
  terms: Record<string, string> = {};
  termDefaults: Record<string, string> = {};
  termDraft: Record<string, string> = {};
  accounts: AccountList | null = null;
  requests: CustomerAccount[] = [];
  /** 164: solicitudes de retiro vigentes para quien aprueba o rechaza. */
  pendingWithdrawals: AccountWithdrawal[] = [];
  /** 169: transferencias por aprobar y reversos por decidir (o incidencias abiertas). */
  pendingTransfers: AccountTransfer[] = [];
  pendingReversals: TransferReversal[] = [];
  /** 170: pagos de préstamos desde cuentas que esperan la decisión de otra persona. */
  pendingLoanPayments: AccountLoanPayment[] = [];
  /** 173: condiciones de interés por aprobar y reversos de intereses por decidir (o en revisión). */
  pendingInterestTerms: InterestTerms[] = [];
  pendingInterestReversals: PendingInterestReversal[] = [];
  /** 173: producto cuyas condiciones de interés se consultan en la pestaña de productos. */
  interestProductId: string | null = null;
  readonly rate = formatRateText;
  readonly calendar = formatCalendarDate;
  readonly loanPaymentTypeLabels = LOAN_PAYMENT_TYPE_LABELS;
  readonly loanPaymentAuthorizationLabels = LOAN_PAYMENT_AUTHORIZATION_LABELS;
  readonly transferStatusLabels = TRANSFER_STATUS_LABELS;
  readonly reviewReasonLabels = TRANSFER_REVIEW_REASON_LABELS;
  products: AccountProduct[] = [];
  filters = { status: '' as AccountStatus | '', search: '', page: 1 };
  loading = false; busy = false; error = '';

  opening: { open: boolean; productId: string; clientSearch: string; clients: ApprovedClientOption[]; clientId: string;
    reason: string; key: string; error: string } = this.emptyOpening();
  productForm: ProductForm | null = null;
  productError = '';

  get canOpen() { return this.session.hasPermission('accounts.open') && this.session.hasPermission('clients.view'); }
  get canApprove() { return this.session.hasPermission('accounts.approve'); }
  get canManageProducts() { return this.session.hasPermission('accounts.products.manage'); }
  get canManageTerms() { return this.session.hasPermission('organization.manage'); }
  get canManageConflicts() { return this.session.hasPermission('identity.conflicts.manage'); }
  get canDecideWithdrawals() {
    return this.session.hasPermission('accounts.withdrawals.approve') || this.session.hasPermission('accounts.withdrawals.reject');
  }
  get canDecideTransfers() { return this.session.hasPermission('accounts.transfers.approve'); }
  get canDecideLoanPayments() { return this.session.hasPermission('accounts.loan-payments.approve'); }
  /** 173: intereses de ahorro. */
  get canSeeInterestTerms() {
    return this.session.hasPermission('accounts.interest.approve') || this.session.hasPermission('accounts.interest.manage');
  }
  get canSeeInterestReversals() {
    return this.session.hasPermission('accounts.interest.approve') || this.session.hasPermission('accounts.interest.reverse');
  }
  /** 171: débitos automáticos (bandeja y configuración). */
  get canViewAutoDebit() { return this.session.hasPermission('accounts.view'); }
  get canSeeTransferReversals() {
    return this.session.hasPermission('accounts.reversals.approve') || this.session.hasPermission('accounts.reversals.request');
  }
  get pendingCount() {
    return this.requests.length + this.pendingWithdrawals.length + this.pendingTransfers.length + this.pendingReversals.length
      + this.pendingLoanPayments.length + this.pendingInterestTerms.length + this.pendingInterestReversals.length;
  }
  get declarationMissing() { return this.requests.some(account => account.capabilities?.declarationRequired); }
  get commercialAvailable() { return this.availability?.commercial.available === true; }
  /** Estado comercial real del backend; nunca se infiere que el plan excluya el módulo. */
  get commercialNotice() { return commercialNotice(this.availability?.commercial.reason ?? null); }
  /** Tipos ofrecidos por la plataforma sin autorización regulatoria vigente (llave legal, aparte de la comercial). */
  get unauthorizedTypes() {
    return (this.availability?.types ?? []).filter(type => type.isAvailable && !type.authorized).map(type => type.label);
  }
  get openableProducts() {
    return this.products.filter(product => product.status === 'ACTIVE' && this.availability?.types.some(
      type => type.code === product.productType && type.isAvailable && type.authorized));
  }
  get canCreateOpeningClient() { return this.session.hasPermission('clients.create'); }
  get openingClientName(){const client=this.opening.clients.find(c=>c.id===this.opening.clientId);return this.openingContext?.clientName ?? (client ? `${client.firstName} ${client.lastName}` : 'Cliente seleccionado');}
  get selectedOpeningProduct() { return this.openableProducts.find(p => p.id === this.opening.productId); }
  get eligibleOpeningProducts() {
    return this.openableProducts.filter(p => this.openingContext?.items.some(i => i.productId === p.id && i.eligible));
  }
  get blockedOpeningProducts() { return this.openingContext?.items.filter(i => !i.eligible) ?? []; }
  openingContext: AccountOpeningContext | null = null;
  private restoredOpening=false;
  private openingDesiredProductId='';
  openingCompletion: 'affiliations' | 'compliance' | null = null;
  private openingCheckVersion=0;
  get canCompleteDocuments(){return this.session.hasPermission('clients.documents.upload');}
  get canPrepareCompliance(){return this.session.hasPermission('clients.compliance.edit');}
  get canCompleteMembership(){return this.session.hasPermission('accounts.manage');}
  get canCompleteCompliance(){return this.session.hasPermission('clients.compliance.view');}
  get openingReturnContext(){return accountOpeningNavigation({clientId:this.opening.clientId,productId:this.openingDesiredProductId||this.opening.productId,reason:this.opening.reason,key:this.opening.key});}
  completeOpeningRequirement(code:string|null,productId=''){
    this.openingDesiredProductId=productId;
    if(code==='ACCOUNT_AFFILIATION_REQUIRED' && this.canCompleteMembership)this.openingCompletion='affiliations';
    if(code==='ACCOUNT_COMPLIANCE_REQUIRED' && this.canCompleteCompliance)this.openingCompletion='compliance';
  }
  async openClientRequirement(code:string|null,productId=''){
    if(this.busy || !this.opening.clientId || !await this.unsaved.confirmDiscard('los datos del requisito sin guardar'))return;
    await this.router.navigate(['/clientes',this.opening.clientId],{
      queryParams:{seccion:code==='ACCOUNT_IDENTITY_DOCUMENT_REQUIRED'?'documents':code==='ACCOUNT_HOLDER_NOT_ELIGIBLE'?'approval':'accounts',continuarApertura:1},
      state:this.openingNavigation.encode({clientId:this.opening.clientId,productId:productId||this.opening.productId,reason:this.opening.reason,key:this.opening.key})
    });
  }
  async returnFromOpeningCompletion(){
    if(this.busy || !await this.unsaved.confirmDiscard('los datos del requisito sin guardar'))return;
    this.openingCompletion=null;this.selectOpeningClient(this.opening.clientId);
  }
  openingChecking = false;
  creatingOpeningClient = false;
  pendingOpeningClient: { id: string; firstName: string; lastName: string; documentNumber?: string | null; approvalStatus: string } | null = null;
  openingInterest: ProductInterestTermsView | null = null;
  openingInterestError = '';
  requestSearch = '';
  requestPage = 1;
  requestsTotal = 0;
  private readonly requestSearchChanges = new Subject<void>();
  get requestLastPage() { return Math.max(1, Math.ceil(this.requestsTotal / 100)); }
  filterRequests() { this.requestSearchChanges.next(); }
  loadRequests(delta = 0) {
    this.requestPage = Math.min(this.requestLastPage, Math.max(1, this.requestPage + delta));
    const page = this.requestPage, search = this.requestSearch.trim();
    this.api.accounts({status: 'PENDING_APPROVAL', search, page, pageSize: 100}).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: result => { if (page !== this.requestPage || search !== this.requestSearch.trim()) return;
        this.requests = result.items; this.requestsTotal = result.total; this.cdr.markForCheck(); },
      error: e => { this.toast.error(apiErrorMessage(e, 'No pudimos consultar las solicitudes.')); this.cdr.markForCheck(); }
    });
  }
  get filteredRequests() {
    const search = this.requestSearch.trim().toLocaleLowerCase();
    return this.requests.filter(a => !search || [holderName(a), a.productName, a.productCode, a.branchName, a.requestedByName ?? '']
      .some(value => value.toLocaleLowerCase().includes(search)));
  }
  openingProductName(id: string) { return this.products.find(p => p.id === id)?.name ?? 'Producto'; }
  selectOpeningClient(id: string) {
    if (this.pendingOpeningClient?.id !== id) this.pendingOpeningClient = null;
    if(this.opening.clientId!==id)this.openingDesiredProductId='';
    const key = this.opening.key, checkVersion=++this.openingCheckVersion;
    this.opening.clientId = id; this.openingContext = null; this.opening.error = ''; this.openingChecking = true;
    this.api.openingContext(id).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: context => {
        if (!this.opening.open || this.opening.key !== key || this.opening.clientId !== id || checkVersion!==this.openingCheckVersion) return;
        this.openingContext = context; this.openingChecking = false;
        if(this.eligibleOpeningProducts.some(p=>p.id===this.openingDesiredProductId))this.opening.productId=this.openingDesiredProductId;
        if (!this.eligibleOpeningProducts.some(p => p.id === this.opening.productId)) {
          this.opening.productId = this.eligibleOpeningProducts.length === 1 ? this.eligibleOpeningProducts[0]!.id : '';
        }
        this.openingProductChanged(); this.cdr.markForCheck();
      }, error: e => {
        if (!this.opening.open || this.opening.key !== key || this.opening.clientId !== id || checkVersion!==this.openingCheckVersion) return;
        this.openingChecking = false; this.opening.error = apiErrorMessage(e, 'No pudimos validar los requisitos.'); this.cdr.markForCheck();
      }
    });
  }
  openingProductChanged() {
    const id = this.opening.productId;
    this.openingInterest = null; this.openingInterestError = '';
    if (!id) return;
    this.api.productInterestTerms(id).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: terms => { if (this.opening.productId === id) { this.openingInterest = terms; this.cdr.markForCheck(); } },
      error: () => { if (this.opening.productId === id) { this.openingInterestError = 'No pudimos consultar las condiciones de remuneración. Intenta seleccionar el producto nuevamente.'; this.cdr.markForCheck(); } }
    });
  }
  returnToOpening() { this.creatingOpeningClient = false; this.cdr.markForCheck(); }
  openingClientCreated(client: { id: string; firstName: string; lastName: string; documentNumber?: string | null; approvalStatus: string }) {
    this.returnToOpening();
    this.opening.clientId = ''; this.opening.productId = ''; this.opening.clients = []; this.opening.error = '';
    this.openingContext = null; this.openingInterest = null; this.openingChecking = false;
    if (client.approvalStatus !== 'APPROVED') {
      this.pendingOpeningClient = client; this.opening.clientSearch = client.documentNumber || `${client.firstName} ${client.lastName}`;
      return;
    }
    this.opening.clients = [{id:client.id,firstName:client.firstName,lastName:client.lastName,documentNumber:client.documentNumber ?? undefined}]; this.pendingOpeningClient = null; this.selectOpeningClient(client.id);
  }
  refreshOpeningClient() {
    const pending = this.pendingOpeningClient;
    if (!pending) return;
    this.api.approvedClients(pending.documentNumber || `${pending.firstName} ${pending.lastName}`)
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({ next: result => {
        if (this.pendingOpeningClient?.id !== pending.id) return;
        const client = result.items.find(c => c.id === pending.id);
        if (client) { this.pendingOpeningClient = null; this.opening.clients = [client]; this.selectOpeningClient(client.id); }
        else this.opening.error = 'El cliente todavía no figura aprobado. Solicita la revisión de su expediente.';
        this.cdr.markForCheck();
      }, error: e => { this.opening.error = apiErrorMessage(e, 'No pudimos consultar el cliente.'); this.cdr.markForCheck(); } });
  }
  get configurableTypes() { return this.availability?.types.filter(type => type.canConfigure) ?? []; }
  term(key: string) { return this.terms[key] ?? this.termDefaults[key] ?? ''; }

  ngOnInit() {
    this.requestSearchChanges.pipe(debounceTime(300), takeUntilDestroyed(this.destroy)).subscribe(() => { this.requestPage = 1; this.loadRequests(); });
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroy)).subscribe(params => {
      const tab = params.get('pestana') as AccountsTab | null;
      if (this.settingsMode) {
        const section = params.get('seccion');
        this.tab = (this.settingsSections.find(s => s.section === section) ?? this.settingsSections.find(s => s.tab === tab))?.tab
          ?? this.settingsSections[0]?.tab ?? 'accounts';
      } else if (tab && ['configuration', 'products', 'names', 'autodebit'].includes(tab)) {
        const target = this.settingsSections.find(s => s.tab === tab);
        void this.router.navigate(target ? ['/configuracion/cuentas'] : ['/cuentas'], {
          queryParams: {...params.keys.reduce((query, key) => ({...query, [key]: params.get(key)}), {}),
            pestana: null, seccion: target?.section ?? null}, replaceUrl: true
        });
        this.tab = 'accounts';
      } else {
        this.tab = tab && TABS.includes(tab) && (tab !== 'conflicts' || this.canManageConflicts)
          && (tab !== 'alerts' || this.canViewAutoDebit) ? tab : 'accounts';
      }
      this.cdr.markForCheck();
    });
    this.load();
  }

  select(tab: AccountsTab) {
    if (this.settingsMode) {
      const section = this.settingsSections.find(s => s.tab === tab);
      if (section) void this.router.navigate([], {relativeTo: this.route,
        queryParams: {seccion: section.section, pestana: null}, queryParamsHandling: 'merge'});
      return;
    }
    void this.router.navigate([], { relativeTo: this.route, queryParams: { pestana: tab === 'accounts' ? null : tab },
      queryParamsHandling: 'merge' });
  }

  load() {
    this.loading = true; this.error = '';
    forkJoin({
      availability: this.api.availability(),
      terminology: this.api.terminology(),
      products: this.api.products(),
      requests: this.settingsMode ? of({items: [] as CustomerAccount[], total: 0}) : this.api.accounts({ status: 'PENDING_APPROVAL', search: this.requestSearch.trim(), page: this.requestPage, pageSize: 100 })
    }).pipe(finalize(() => { this.loading = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: data => {
          this.availability = data.availability;
          this.terms = data.terminology.labels; this.termDefaults = data.terminology.defaults;
          this.termDraft = { ...data.terminology.labels };
          this.products = data.products.items;
          this.requests = data.requests.items; this.requestsTotal = data.requests.total;
          if (this.settingsMode) return;
          this.loadAccounts();
          this.loadPendingWithdrawals();
          this.loadPendingTransfers();
          this.loadPendingInterest();
          this.loadAlertCount();
          const draft=this.openingNavigation.read()?.opening ?? null;
          if(draft && !this.restoredOpening){
            this.restoredOpening=true;this.startOpening();
            if(this.opening.open){Object.assign(this.opening,draft);this.selectOpeningClient(draft.clientId);}
          }
        },
        error: e => this.error = apiErrorMessage(e, 'No pudimos consultar Cuentas de Clientes.')
      });
  }

  loadAccounts() {
    this.api.accounts({ status: this.filters.status, search: this.filters.search.trim(), page: this.filters.page, pageSize: 25 })
      .pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: list => this.accounts = list, error: e => this.error = apiErrorMessage(e, 'No pudimos consultar las cuentas.') });
  }

  /** Contador de la pestaña de alertas; la bandeja lo actualiza al decidir. */
  loadAlertCount() {
    if (!this.canViewAutoDebit) return;
    this.api.autoDebitAlerts({ view: 'PENDING', pageSize: 1 }).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => this.alertCount = page.summary.pending, error: () => this.alertCount = 0 });
  }
  onAlertCount(count: number) { this.alertCount = count; this.cdr.markForCheck(); }
  showAutoDebitPanel(panel: 'alerts' | 'debits') { this.autoDebitPanel = panel; this.autoDebitFollowId = null; }
  followAutoDebit(executionId: string) { this.autoDebitFollowId = executionId; this.autoDebitPanel = 'debits'; this.cdr.markForCheck(); }

  loadPendingWithdrawals() {
    if (!this.canDecideWithdrawals) return;
    this.api.pendingWithdrawals().pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => this.pendingWithdrawals = page.items, error: () => this.pendingWithdrawals = [] });
  }

  loadPendingTransfers() {
    if (this.canDecideTransfers) {
      this.api.pendingTransfers().pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
        .subscribe({ next: page => this.pendingTransfers = page.items, error: () => this.pendingTransfers = [] });
    }
    if (this.canSeeTransferReversals) {
      this.api.pendingTransferReversals().pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
        .subscribe({ next: page => this.pendingReversals = page.items, error: () => this.pendingReversals = [] });
    }
    if (this.canDecideLoanPayments) {
      this.api.pendingLoanPayments().pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
        .subscribe({ next: page => this.pendingLoanPayments = page.items, error: () => this.pendingLoanPayments = [] });
    }
  }
  /** 173: lo que espera la decisión de otra persona en intereses. Una base sin 173 responde 503: no hay pendientes. */
  loadPendingInterest() {
    if (this.canSeeInterestTerms) {
      this.api.pendingInterestTerms().pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
        .subscribe({ next: page => this.pendingInterestTerms = page.items, error: () => this.pendingInterestTerms = [] });
    }
    if (this.canSeeInterestReversals) {
      this.api.pendingInterestReversals().pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
        .subscribe({ next: page => this.pendingInterestReversals = page.items, error: () => this.pendingInterestReversals = [] });
    }
  }
  /** Las condiciones se revisan con su producto: tasa vigente, programadas e historia. */
  reviewInterestTerms(terms: InterestTerms) {
    this.interestProductId = terms.productId;

  }
  openInterestTerms(product: AccountProduct) { this.interestProductId = product.id; }
  /** Decidir un reverso de intereses: otra persona lo aprueba (debita la cuenta y revierte los asientos) o lo rechaza. */
  async decideInterestReversal(item: PendingInterestReversal, action: 'approve' | 'reject' | 'cancel') {
    if (this.busy) return;
    let reason: string | null = null;
    if (action === 'approve') {
      const ok = await this.confirmation.ask({ title: 'Aprobar reverso de intereses', confirmLabel: 'Aprobar y revertir', tone: 'danger',
        message: `Se debitarán ${this.money(item.amount)} ${item.currency} de ${item.accountNumber} y se revertirán la acreditación ${item.voucherNumber} y su devengo. Sin disponible suficiente queda en revisión, sin mover dinero.` });
      if (!ok) return;
    } else {
      reason = await this.confirmation.askReason({ title: action === 'reject' ? 'Rechazar reverso de intereses' : 'Cancelar reverso de intereses',
        message: 'La acreditación se conserva. No se mueve dinero.', confirmLabel: action === 'reject' ? 'Rechazar' : 'Cancelar reverso',
        tone: 'primary', reason: { label: 'Motivo', minLength: this.reasonMin, maxLength: 1000 } });
      if (reason === null) return;
    }
    this.busy = true;
    this.api.decideInterestReversal(item.id, action, item.version, reason)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: result => {
          this.toast.success(result.status === 'EXECUTED' ? 'Intereses revertidos.'
            : result.status === 'REVIEW_REQUIRED' ? 'La cuenta no tiene el disponible: el reverso queda en revisión, sin mover dinero.'
              : 'Solicitud actualizada.');
          this.loadPendingInterest();
        },
        error: e => { this.toast.error(apiErrorMessage(e, 'No pudimos registrar la decisión.')); this.loadPendingInterest(); }
      });
  }
  /**
   * Decidir un pago de préstamo desde cuenta: otra persona lo aprueba (ejecuta el
   * cobro canónico y el débito, consumiendo la reserva) o lo rechaza (la libera).
   */
  async decideLoanPayment(item: AccountLoanPayment, action: 'approve' | 'reject') {
    if (this.busy) return;
    const reason = await this.confirmation.askReason({
      title: action === 'approve' ? 'Aprobar pago desde cuenta' : 'Rechazar pago desde cuenta',
      message: action === 'approve'
        ? `Se debitarán ${this.money(item.amount)} ${item.currency} de ${item.accountNumber} y se aplicarán al préstamo ${item.loanNumber} con el reparto vigente.`
        : 'La reserva de fondos de la cuenta se liberará. No se mueve dinero ni se paga el préstamo.',
      confirmLabel: action === 'approve' ? 'Aprobar y aplicar' : 'Rechazar',
      tone: action === 'approve' ? 'primary' : 'danger',
      reason: { label: 'Motivo', minLength: this.reasonMin, maxLength: 1000 }
    });
    if (reason === null) return;
    this.busy = true;
    this.api.decideLoanPayment(item.id, action, item.version, reason)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: result => {
          this.toast.success(action === 'approve'
            ? `Pago aplicado: recibo ${result.receiptNumber} y comprobante ${result.voucherNumber}.` : 'Pago rechazado: la reserva se liberó.');
          this.loadPendingTransfers();
        },
        error: e => this.toast.error(apiErrorMessage(e, 'No pudimos registrar la decisión.'))
      });
  }
  /** Decidir un reverso: otra persona aprueba (ejecuta la compensación) o rechaza; quien lo pidió puede cancelarlo. */
  async decideReversal(item: TransferReversal, action: 'approve' | 'reject' | 'cancel') {
    if (this.busy) return;
    const reason = await this.confirmation.askReason({
      title: action === 'approve' ? 'Aprobar reverso' : action === 'reject' ? 'Rechazar reverso' : 'Cancelar reverso',
      message: action === 'approve'
        ? `Se devolverán ${this.money(item.amount)} ${item.currency} de ${item.destinationAccountNumber} a ${item.originAccountNumber} con el asiento inverso.`
        : 'La reserva de fondos del destino, si la hay, se liberará. No se mueve dinero.',
      confirmLabel: action === 'approve' ? 'Aprobar y revertir' : action === 'reject' ? 'Rechazar' : 'Cancelar reverso',
      tone: action === 'approve' ? 'primary' : 'danger',
      reason: { label: 'Motivo', minLength: this.reasonMin, maxLength: 1000 }
    });
    if (reason === null) return;
    this.busy = true;
    this.api.decideTransferReversal(item.id, action, item.version, reason)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: () => {
          this.toast.success(action === 'approve' ? 'Reverso ejecutado: ambas cuentas quedaron compensadas.'
            : action === 'reject' ? 'Reverso rechazado.' : 'Reverso cancelado.');
          this.loadPendingTransfers();
        },
        error: e => this.toast.error(apiErrorMessage(e, 'No pudimos registrar la decisión.'))
      });
  }

  applyFilters() { this.filters.page = 1; this.loadAccounts(); }
  page(delta: number) { this.filters.page = Math.max(1, this.filters.page + delta); this.loadAccounts(); }
  get lastPage() { return this.accounts ? Math.max(1, Math.ceil(this.accounts.total / this.accounts.pageSize)) : 1; }

  // --- Apertura ---------------------------------------------------------------
  private emptyOpening() {
    return { open: false, productId: '', clientSearch: '', clients: [] as ApprovedClientOption[], clientId: '', reason: '', key: '', error: '' };
  }
  startOpening() {
    if (!this.canOpen || !this.commercialAvailable || this.availability?.capacity?.canRequest === false) return;
    this.openingContext = null; this.openingCompletion=null;this.openingDesiredProductId=''; this.pendingOpeningClient = null; this.creatingOpeningClient = false;
    this.openingInterest = null; this.openingInterestError = '';
    this.opening = { ...this.emptyOpening(), open: true, key: newIdempotencyKey(),
      productId: this.openableProducts.length === 1 ? this.openableProducts[0]!.id : '' };
  }
  async closeOpening() { if (!this.busy && await this.unsaved.confirmDiscard('los datos sin guardar')) {this.openingCompletion=null;this.opening = this.emptyOpening();} }
  searchClients() {
    const search = this.opening.clientSearch.trim();
    if (search.length < 2 || this.busy) return;
    const key = this.opening.key; this.opening.error = '';
    this.api.approvedClients(search).pipe(takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => { if (this.opening.key !== key || this.opening.clientSearch.trim() !== search) return;
          this.opening.clients = page.items; if (!page.items.length) this.opening.error = 'No encontramos clientes aprobados con esos datos. Puedes registrar uno nuevo o revisar su expediente en Clientes.'; this.cdr.markForCheck(); },
        error: e => { this.opening.error = apiErrorMessage(e, 'No pudimos buscar clientes.'); this.cdr.markForCheck(); } });
  }
  submitOpening() {
    if (this.busy || this.openingChecking || !this.openingContext?.capacity.canRequest
      || !this.eligibleOpeningProducts.some(p => p.id === this.opening.productId) || !this.opening.clientId) return;
    this.busy = true; this.opening.error = '';
    this.api.requestOpening(this.opening.productId, this.opening.clientId, this.opening.key, this.opening.reason.trim() || null)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: account => {
          this.toast.success(account.status === 'ACTIVE'
            ? `Cuenta ${account.accountNumber} activada.` : 'Solicitud de apertura registrada. Otra persona debe aprobarla.');
          this.opening = this.emptyOpening();
          void this.router.navigate(['/cuentas', account.id]);
        },
        // La misma clave se conserva: un reintento no crea otra solicitud.
        error: e => this.opening.error = apiErrorMessage(e, 'No pudimos registrar la solicitud.')
      });
  }

  // --- Solicitudes ------------------------------------------------------------
  async decide(account: CustomerAccount, approve: boolean) {
    if (this.busy) return;
    const reason = await this.confirmation.askReason({
      title: approve ? 'Aprobar apertura' : 'Rechazar apertura',
      message: approve
        ? `Se activará la cuenta de ${holderName(account)} y se le asignará su número definitivo.`
        : `La solicitud de ${holderName(account)} quedará rechazada. No consume número.`,
      confirmLabel: approve ? 'Aprobar y activar' : 'Rechazar',
      tone: approve ? 'primary' : 'danger',
      reason: { label: 'Motivo', minLength: this.reasonMin, maxLength: 1000 }
    });
    if (reason === null) return;
    this.busy = true;
    this.api.decide(account.id, approve ? 'approve' : 'reject', account.version, reason)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: result => {
          this.toast.success(approve ? `Cuenta ${result.accountNumber} activada.` : 'Solicitud rechazada.');
          this.load();
        },
        error: e => this.toast.error(apiErrorMessage(e, 'No pudimos registrar la decisión.'))
      });
  }

  // --- Productos --------------------------------------------------------------
  newProduct() {
    const type = this.configurableTypes[0];
    if (!type) return;
    this.productError = '';
    this.productForm = { code: '', productType: type.code, name: '', description: '', requiresAffiliation: false,
      minDueDiligenceLevel: '', requiresIdentityDocument: true, maxAccountsPerClient: null,
      changeReason: 'Configuración inicial del producto', transfersEnabled: false, transferApprovalThreshold: '',
      maxTransferPerOperation: '', maxTransferPerDay: '', loanPaymentsEnabled: false, loanPaymentApprovalThreshold: '',
      loanAutodebitEnabled: false };
  }
  closeProduct() { if (!this.busy) this.productForm = null; }
  private versionInput(form: ProductForm): AccountProductVersionInput {
    return {
      name: form.name.trim(), description: form.description.trim() || null,
      requiresAffiliation: form.requiresAffiliation, affiliationType: form.requiresAffiliation ? 'MEMBER' : null,
      minDueDiligenceLevel: form.minDueDiligenceLevel || null, requiresIdentityDocument: form.requiresIdentityDocument,
      // Captación siempre exige aprobación independiente; el backend lo valida.
      requiresOpeningApproval: true, maxAccountsPerClient: form.maxAccountsPerClient || null,
      changeReason: form.changeReason.trim(),
      transfersEnabled: form.transfersEnabled,
      transferApprovalThreshold: form.transfersEnabled && form.transferApprovalThreshold.trim() ? form.transferApprovalThreshold.trim() : null,
      maxTransferPerOperation: form.transfersEnabled && form.maxTransferPerOperation.trim() ? form.maxTransferPerOperation.trim() : null,
      maxTransferPerDay: form.transfersEnabled && form.maxTransferPerDay.trim() ? form.maxTransferPerDay.trim() : null,
      loanPaymentsEnabled: form.loanPaymentsEnabled,
      loanPaymentApprovalThreshold: form.loanPaymentsEnabled && form.loanPaymentApprovalThreshold.trim()
        ? form.loanPaymentApprovalThreshold.trim() : null,
      loanAutodebitEnabled: form.loanPaymentsEnabled && form.loanAutodebitEnabled
    };
  }
  saveProduct() {
    const form = this.productForm;
    if (!form || this.busy) return;
    this.busy = true; this.productError = '';
    this.api.createProduct(form.code.trim(), form.productType, this.versionInput(form))
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: product => { this.toast.success(`Producto ${product.code} creado.`); this.productForm = null; this.load(); },
        error: e => this.productError = apiErrorMessage(e, 'No pudimos crear el producto.')
      });
  }
  async toggleProduct(product: AccountProduct) {
    const next = product.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
    const reason = await this.confirmation.askReason({
      title: next === 'ACTIVE' ? 'Activar producto' : 'Desactivar producto',
      message: next === 'ACTIVE' ? 'El producto volverá a admitir aperturas.'
        : 'El producto dejará de admitir aperturas nuevas. Las cuentas existentes no cambian.',
      confirmLabel: next === 'ACTIVE' ? 'Activar' : 'Desactivar', tone: next === 'ACTIVE' ? 'primary' : 'danger',
      reason: { label: 'Motivo', minLength: this.reasonMin, maxLength: 1000 }
    });
    if (reason === null) return;
    this.api.changeProductStatus(product.id, next, reason).pipe(takeUntilDestroyed(this.destroy))
      .subscribe({ next: () => this.load(), error: e => this.toast.error(apiErrorMessage(e, 'No pudimos cambiar el producto.')) });
  }

  // --- Nomenclatura -----------------------------------------------------------
  productAvailabilityLabel(type: AccountsAvailability['types'][number]) {
    if (!type.isAvailable) return 'No disponible';
    if (!type.authorized) return 'Sin autorización legal';
    return type.canConfigure ? 'Habilitado' : 'No habilitado';
  }
  productAvailabilityHelp(type: AccountsAvailability['types'][number]) {
    if (!type.isAvailable) return 'Esta versión no permite operar este producto. No se habilita cambiando permisos o contratando otro plan.';
    const reasons: string[] = [];
    if (!type.authorized) reasons.push('Requiere una autorización vigente. Reúne la documentación y coordina su revisión con un administrador independiente de la plataforma.');
    if (!this.commercialAvailable) reasons.push(this.commercialNotice);
    if (type.canConfigure) reasons.push(this.canManageProducts
      ? 'Puedes configurarlo en la pestaña Productos. Cada apertura conserva sus requisitos y aprobación.'
      : 'Un administrador con permiso para gestionar productos puede configurarlo en la pestaña Productos.');
    if (!reasons.length) reasons.push('Solicita al administrador de la plataforma revisar la disponibilidad de este producto.');
    return reasons.join(' ');
  }
  get termKeys() { return Object.keys(this.termDefaults); }
  get termsDirty() { return this.termKeys.some(key => (this.termDraft[key] ?? '') !== (this.terms[key] ?? '')); }
  saveTerms() {
    if (!this.canManageTerms || this.busy || !this.termsDirty) return;
    const labels: Record<string, string> = {};
    for (const key of this.termKeys) labels[key] = (this.termDraft[key] ?? '').trim() || this.termDefaults[key]!;
    this.busy = true;
    this.api.saveTerminology(labels).pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: result => { this.unsaved.markAllSaved(); this.terms = result.labels; this.termDraft = { ...result.labels }; this.toast.success('Nombres guardados.'); },
        error: e => this.toast.error(apiErrorMessage(e, 'No pudimos guardar los nombres.'))
      });
  }

  backdrop(event: MouseEvent, close: () => void) {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) close();
  }
}

export const ACCOUNTS_PAGE_TABS = TABS;

import { ClientLookupComponent } from '../../search/components/client-lookup.component';
import { clientScopeIsAssigned } from '../../../shared/utils/client-access';
import {BankEvidenceComponent} from '../../documents/components/bank-evidence.component';
import { ListStateService, pickListState } from '../../../shared/services/list-state.service';
import {BankStatementReviewComponent} from '../components/bank-statement-review.component';
import { OpeningNavigationService } from '../../../shared/services/opening-navigation.service';
import { accountOpeningNavigation } from '../../../shared/utils/account-opening-navigation';
import { ClientAccountsPanelComponent } from '../components/client-accounts-panel.component';
import { AccountEnablementComponent } from '../components/account-enablement.component';
import { AccountOperationsComponent } from '../components/account-operations.component';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, HostListener, inject, OnInit } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { debounceTime, finalize, forkJoin, of, Subject, type Subscription } from 'rxjs';
import {
  LucideBadgeCheck as BadgeCheck, LucidePlus as Plus, LucideShieldCheck as ShieldCheck,
  LucideInfo as Info, LucideSearch as Search, LucideWallet as Wallet, LucideX as X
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
import { ProductFeeTermsComponent } from '../components/product-fee-terms.component';
import { AccountMovementsReportComponent } from '../components/account-movements-report.component';
import { AccountsDashboardComponent } from '../components/accounts-dashboard.component';
import {
  ACCOUNT_ACTIVITY_LABELS, ACCOUNT_RESTRICTION_LABELS, ACCOUNT_STATUS_LABELS, AUTHORIZATION_ACTION_LABELS, commercialNotice,
  DILIGENCE_LABELS, LOAN_PAYMENT_AUTHORIZATION_LABELS, LOAN_PAYMENT_TYPE_LABELS, TRANSFER_REVIEW_REASON_LABELS,
  TRANSFER_STATUS_LABELS, accountStatusTone, formatCalendarDate, formatMoneyText, formatRateText, holderName,
  newIdempotencyKey
} from '../accounts.labels';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { blobErrorBody } from '../../../shared/utils/blob-error';
import type {
  AccountActivityState, AccountList, AccountsTotal, AccountProduct, AccountProductVersionInput, ApprovedClientOption, AccountsAvailability, AccountStatus, AccountWithdrawal,
  AccountTransfer, TransferReversal, AccountLoanPayment,
  CustomerAccount, DueDiligenceLevel, InterestTerms, PendingInterestReversal, AccountOpeningContext, ProductInterestTermsView,
  FeeTerms, PendingFeeRefund, BankDeposit, PendingBankDepositReversal
} from '../accounts.models';
import { clientDisplayName, ClientNamePipe } from '../../../shared/format/client-name';

export type AccountsTab = 'dashboard' | 'accounts' | 'movements' | 'requests' | 'alerts' | 'products' | 'configuration' | 'names' | 'autodebit' | 'conflicts';
const TABS: AccountsTab[] = ['dashboard', 'accounts', 'movements', 'requests', 'alerts', 'products', 'configuration', 'names', 'autodebit', 'conflicts'];

interface ProductForm {
  /** Crear un producto o publicar una versión nueva de uno existente. */
  mode: 'create' | 'version';
  /** Solo en versión nueva: producto, versión vigente de la que se parte y su rótulo. */
  productId?: string; expectedVersion?: number; productLabel?: string;
  code: string; productType: string; name: string; description: string; requiresAffiliation: boolean;
  /** Captación exige aprobación independiente; se conserva el valor vigente al versionar. */
  requiresOpeningApproval: boolean;
  /** Saldos y retiros (texto decimal exacto; vacío = sin límite). */
  minOpeningAmount: string; minBalance: string; maxWithdrawalPerOperation: string; maxWithdrawalPerDay: string;
  dualControlThreshold: string;
  minDueDiligenceLevel: DueDiligenceLevel | ''; requiresIdentityDocument: boolean; maxAccountsPerClient: number | null;
  /** Días sin actividad del titular para marcar la cuenta inactiva (solo marca y avisa). */
  dormancyDays: number | null;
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
  imports: [ClientLookupComponent, ClientNamePipe, BankEvidenceComponent,BankStatementReviewComponent, AccountMovementsReportComponent, AccountsDashboardComponent, ClientAccountsPanelComponent, UnsavedChangesDirective, AccountEnablementComponent, AccountOperationsComponent, AutoDebitAdminComponent, AutoDebitAlertsComponent, AutoDebitExceptionsComponent, ProductInterestTermsComponent, ProductFeeTermsComponent, CommonModule, FormsModule, RouterLink, PageHeaderComponent, IconComponent, StatusBadgeComponent,
    EmptyStateComponent, AccessibleDialogDirective, IdentityConflictsComponent],
  templateUrl: './accounts.page.html',
  styleUrl: './accounts.page.scss'
})
export class AccountsPage implements OnInit {
  readonly openingNavigation=inject(OpeningNavigationService);

  private readonly api = inject(AccountsApi);
  private readonly files = inject(BrowserFileService);
  private readonly session = inject(SessionService);
  private readonly unsaved = inject(UnsavedChangesService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  readonly icons = { BadgeCheck, Info, Plus, Search, ShieldCheck, Wallet, X };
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
  /** Totales por moneda del listado filtrado (reporte de saldos); no dependen de la página. */
  totals: AccountsTotal[] = [];
  exporting = false; exportError = '';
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
  /** 188: comisión de mantenimiento por aprobar, devoluciones por decidir y producto cuya comisión se consulta. */
  pendingFeeTerms: FeeTerms[] = [];
  pendingFeeRefunds: PendingFeeRefund[] = [];
  /** 189: depósitos bancarios por confirmar y sus reversos. */
  pendingBankDeposits: BankDeposit[] = [];
  pendingBankReversals: PendingBankDepositReversal[] = [];
  feeProduct: { id: string; name: string } | null = null;
  readonly rate = formatRateText;
  readonly calendar = formatCalendarDate;
  readonly loanPaymentTypeLabels = LOAN_PAYMENT_TYPE_LABELS;
  readonly loanPaymentAuthorizationLabels = LOAN_PAYMENT_AUTHORIZATION_LABELS;
  readonly transferStatusLabels = TRANSFER_STATUS_LABELS;
  readonly reviewReasonLabels = TRANSFER_REVIEW_REASON_LABELS;
  products: AccountProduct[] = [];
  private readonly listState = inject(ListStateService);
  filters = { status: '' as AccountStatus | '', activity: '' as AccountActivityState | '', search: '', page: 1 };
  readonly activityLabels = ACCOUNT_ACTIVITY_LABELS;
  loading = false; busy = false; error = '';

  opening: { open: boolean; productId: string; clientSearch: string; clients: ApprovedClientOption[]; clientId: string;
    reason: string; key: string; error: string; searching: boolean; searched: boolean; searchedTerm: string } = this.emptyOpening();
  productForm: ProductForm | null = null;
  /** Versión nueva: configuración vigente para detectar si hay cambios y su historial. */
  private productBaseline = '';
  productVersions: NonNullable<AccountProduct['versions']> | null = null;
  productVersionsError = false;
  productStale = false;
  productError = '';

  get canViewSavingsHistory() {
    return this.session.hasPermission('reports.view') && this.session.hasPermission('accounts.view') && !clientScopeIsAssigned(this.session.session()?.permissions);
  }

  get canViewSavingsGroupConcentration() {
    return this.canViewSavingsHistory && this.session.hasPermission('clients.view')
      && this.session.hasPermission('clients.compliance.view') && this.session.hasPermission('branches.view-all');
  }
  get canViewSavingsConcentration() { return this.canViewSavingsHistory && this.session.hasPermission('clients.view'); }
  get canViewDepositCoverage() {
    return this.canViewSavingsHistory && this.session.hasPermission('clients.view')
      && this.session.hasPermission('accounting.view') && this.session.hasPermission('branches.view-all');
  }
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
  /** 188: comisión de mantenimiento. */
  get canSeeFees() {
    return this.session.hasPermission('accounts.fees.approve') || this.session.hasPermission('accounts.fees.manage');
  }
  get canReviewBankStatement(){return this.session.hasPermission('accounts.deposits.approve')&&this.session.hasPermission('accounting.view');}
  get canSeeBankDeposits() {
    return this.session.hasPermission('accounts.deposits.approve') || this.session.hasPermission('accounts.deposits.create');
  }
  /** 171: débitos automáticos (bandeja y configuración). */
  get canViewAutoDebit() { return this.session.hasPermission('accounts.view'); }
  get canSeeTransferReversals() {
    return this.session.hasPermission('accounts.reversals.approve') || this.session.hasPermission('accounts.reversals.request');
  }
  get pendingCount() {
    return this.requests.length + this.pendingWithdrawals.length + this.pendingTransfers.length + this.pendingReversals.length
      + this.pendingLoanPayments.length + this.pendingInterestTerms.length + this.pendingInterestReversals.length
      + this.pendingFeeTerms.length + this.pendingFeeRefunds.length + this.pendingBankDeposits.length + this.pendingBankReversals.length;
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
  get openingClientName(){const client=this.opening.clients.find(c=>c.id===this.opening.clientId);return this.openingContext?.clientName ?? (client ? clientDisplayName(client) : 'Cliente seleccionado');}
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
      this.pendingOpeningClient = client; this.opening.clientSearch = client.documentNumber || clientDisplayName(client);
      return;
    }
    this.opening.clients = [{id:client.id,firstName:client.firstName,lastName:client.lastName,documentNumber:client.documentNumber ?? undefined}]; this.pendingOpeningClient = null; this.selectOpeningClient(client.id);
  }
  refreshOpeningClient() {
    const pending = this.pendingOpeningClient;
    if (!pending) return;
    this.api.approvedClients(pending.documentNumber || clientDisplayName(pending))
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
    if (!this.settingsMode) {
      // Volver de una cuenta conserva búsqueda, estado, actividad y página; un estado pedido por la URL prevalece.
      const saved = pickListState({ search: '', status: '', activity: '', page: 1 }, this.listState.restore('accounts'));
      this.filters = {
        search: saved.search.slice(0, 60),
        status: (['PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'CLOSED', 'REJECTED'] as const).find(value => value === saved.status) ?? '',
        activity: (['ACTIVE', 'APPROACHING', 'DORMANT'] as const).find(value => value === saved.activity) ?? '',
        page: Math.max(1, Math.trunc(saved.page))
      };
    }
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
      // Enlaces del panel de cuentas: estado e inactividad del listado se aplican desde la dirección, solo con valores conocidos.
      if (!this.settingsMode && this.tab === 'accounts') {
        const status = params.get('estado'), activity = params.get('actividad');
        const nextStatus = (['PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'CLOSED', 'REJECTED'] as const).find(value => value === status) ?? '';
        const nextActivity = (['ACTIVE', 'APPROACHING', 'DORMANT'] as const).find(value => value === activity) ?? '';
        if ((status || activity) && (nextStatus !== this.filters.status || nextActivity !== this.filters.activity)) {
          this.filters = { ...this.filters, status: nextStatus, activity: nextActivity, page: 1 };
          if (this.availability) this.loadAccounts();
        }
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
    void this.router.navigate([], { relativeTo: this.route, queryParams: { pestana: tab === 'accounts' ? null : tab, estado: null, actividad: null },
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
          this.loadPendingFees();
          this.loadPendingBankDeposits();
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

  /** Consultas en curso del listado y de sus totales: una nueva descarta la anterior para que no la pise al llegar tarde. */
  private accountsRequest?: Subscription;
  private totalsRequest?: Subscription;
  loadAccounts(withTotals = true) {
    const filters = { status: this.filters.status, activity: this.filters.activity, search: this.filters.search.trim() };
    this.listState.remember('accounts', { ...filters, page: this.filters.page });
    this.accountsRequest?.unsubscribe();
    this.accountsRequest = this.api.accounts({ ...filters, page: this.filters.page, pageSize: 25 })
      .pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: list => {
        // Una página recordada que ya no existe (otro filtro, cuentas cerradas) vuelve a la primera.
        if (!list.items.length && list.total > 0 && this.filters.page > 1) { this.filters.page = 1; this.loadAccounts(false); return; }
        this.accounts = list;
      }, error: e => this.error = apiErrorMessage(e, 'No pudimos consultar las cuentas.') });
    if (!withTotals) return;
    this.exportError = '';
    this.totalsRequest?.unsubscribe();
    this.totalsRequest = this.api.accountsSummary(filters).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: summary => this.totals = summary.totals, error: () => this.totals = [] });
  }

  get canExportAccounts() { return this.session.hasPermission('reports.export'); }

  /** Reporte de saldos: el mismo conjunto filtrado, completo, en CSV. */
  exportAccounts() {
    if (this.exporting) return;
    this.exporting = true; this.exportError = '';
    this.api.exportAccounts({ status: this.filters.status, activity: this.filters.activity, search: this.filters.search.trim() })
      .pipe(finalize(() => { this.exporting = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: blob => this.files.download(blob, `saldos-cuentas-${new Date().toISOString().slice(0, 10)}.csv`),
        error: async (error: unknown) => {
          const body = await blobErrorBody(error);
          this.exportError = body?.code === 'ACCOUNTS_EXPORT_TOO_LARGE'
            ? 'Hay demasiadas cuentas para un archivo. Acota la búsqueda o el estado.'
            : body?.message ?? 'No se pudo exportar el reporte de saldos.';
          this.cdr.markForCheck();
        }
      });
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
    this.feeProduct = null;
    this.interestProductId = terms.productId;

  }
  openInterestTerms(product: AccountProduct) { this.feeProduct = null; this.interestProductId = product.id; }
  /** 188: lo que espera la decisión de otra persona en comisiones. Una base sin 188 responde 503: no hay pendientes. */
  loadPendingFees() {
    if (!this.canSeeFees) return;
    this.api.pendingFeeTerms().pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => this.pendingFeeTerms = page.items, error: () => this.pendingFeeTerms = [] });
    this.api.pendingFeeRefunds().pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => this.pendingFeeRefunds = page.items, error: () => this.pendingFeeRefunds = [] });
  }
  openFeeTerms(product: AccountProduct) { this.interestProductId = null; this.feeProduct = { id: product.id, name: product.name }; }
  /** La comisión se revisa con su producto: vigente, programada e historia. */
  reviewFeeTerms(terms: FeeTerms) {
    this.interestProductId = null;
    this.feeProduct = { id: terms.productId, name: terms.productName ?? '' };
  }
  feeMonth(day: string) {
    const [year, month] = day.split('-').map(Number) as [number, number];
    return new Intl.DateTimeFormat('es-DO', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, 1)));
  }
  /** Decidir una devolución de comisión: otra persona la aprueba (acredita la cuenta y revierte el asiento) o la rechaza. */
  async decideFeeRefund(item: PendingFeeRefund, action: 'approve' | 'reject') {
    if (this.busy) return;
    let reason: string | null = null;
    if (action === 'approve') {
      const ok = await this.confirmation.ask({ title: 'Aprobar devolución de comisión', confirmLabel: 'Aprobar y devolver', tone: 'primary',
        message: `Se acreditarán ${this.money(item.amount)} ${item.currency} a ${item.accountNumber} y se revertirá la comisión ${item.voucherNumber}.` });
      if (!ok) return;
    } else {
      reason = await this.confirmation.askReason({ title: 'Rechazar devolución de comisión', message: 'La comisión cobrada se conserva.',
        confirmLabel: 'Rechazar', tone: 'primary', reason: { label: 'Motivo', minLength: this.reasonMin, maxLength: 1000 } });
      if (reason === null) return;
    }
    this.busy = true;
    this.api.decideFeeRefund(item.id, action, item.version, reason)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: result => {
          this.toast.success(result.status === 'EXECUTED' ? `Comisión devuelta: ${result.voucherNumber}.` : 'Solicitud actualizada.');
          this.loadPendingFees();
        },
        error: e => { this.toast.error(apiErrorMessage(e, 'No pudimos registrar la decisión.')); this.loadPendingFees(); }
      });
  }
  /** 189: depósitos por transferencia o cheque por confirmar y sus reversos. Una base sin 189 responde 503: no hay pendientes. */
  loadPendingBankDeposits() {
    if (this.canSeeBankDeposits) {
      this.api.pendingBankDeposits().pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
        .subscribe({ next: page => this.pendingBankDeposits = page.items, error: () => this.pendingBankDeposits = [] });
    }
    if (this.canSeeTransferReversals) {
      this.api.pendingBankDepositReversals().pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
        .subscribe({ next: page => this.pendingBankReversals = page.items, error: () => this.pendingBankReversals = [] });
    }
  }
  bankOrigin(item: BankDeposit) {
    return item.channel === 'TRANSFER' ? `Transferencia · ref. ${item.bankReference}` : `Cheque ${item.checkNumber} · ${item.payerBank}`;
  }
  /** Confirmar en el banco acredita la cuenta; solo otra persona distinta de quien registró. */
  async confirmBankDeposit(item: BankDeposit) {
    if (this.busy) return;
    const evidence = await this.confirmation.askReason({ title: 'Confirmar depósito en el banco', confirmLabel: 'Confirmar y acreditar', tone: 'primary',
      message: `Se acreditarán ${this.money(item.amount)} ${item.currency} a ${item.accountNumber}. Hazlo solo si viste el dinero en ${item.bankName}.`,
      reason: { label: 'Dónde lo verificaste (extracto, línea o aviso del banco)', minLength: 5, maxLength: 1000 } });
    if (evidence === null) return;
    this.busy = true;
    this.api.confirmBankDeposit(item.id, item.version, evidence)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: result => { this.toast.success(`Depósito acreditado: ${result.voucherNumber}.`); this.loadPendingBankDeposits(); },
        error: e => { this.toast.error(apiErrorMessage(e, 'No pudimos confirmar el depósito.')); this.loadPendingBankDeposits(); } });
  }
  async closeBankDeposit(item: BankDeposit, action: 'reject' | 'return') {
    if (this.busy) return;
    const reason = await this.confirmation.askReason({ title: action === 'return' ? 'Registrar cheque devuelto' : 'Rechazar depósito',
      message: 'No se acredita nada; el registro queda en el historial.', confirmLabel: action === 'return' ? 'Registrar devolución' : 'Rechazar',
      tone: 'primary', reason: { label: 'Motivo', minLength: this.reasonMin, maxLength: 1000 } });
    if (reason === null) return;
    this.busy = true;
    this.api.closeBankDeposit(item.id, action, item.version, reason)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: () => { this.toast.success('Depósito actualizado.'); this.loadPendingBankDeposits(); },
        error: e => { this.toast.error(apiErrorMessage(e, 'No pudimos registrar el cambio.')); this.loadPendingBankDeposits(); } });
  }
  async decideBankReversal(item: PendingBankDepositReversal, action: 'approve' | 'reject' | 'cancel') {
    if (this.busy) return;
    let reason: string | null = null;
    if (action === 'approve') {
      if (!await this.confirmation.ask({ title: 'Aprobar reverso de depósito bancario', confirmLabel: 'Aprobar y revertir', tone: 'primary',
        message: `Se debitarán ${this.money(item.amount)} ${item.currency} de ${item.accountNumber} y se revertirá el depósito ${item.voucherNumber}.` })) return;
    } else {
      reason = await this.confirmation.askReason({ title: action === 'reject' ? 'Rechazar reverso' : 'Cancelar reverso',
        message: 'El depósito acreditado se conserva.', confirmLabel: action === 'reject' ? 'Rechazar' : 'Cancelar reverso', tone: 'primary',
        reason: { label: 'Motivo', minLength: this.reasonMin, maxLength: 1000 } });
      if (reason === null) return;
    }
    this.busy = true;
    this.api.decideBankDepositReversal(item.id, action, item.version, reason)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: result => {
          this.toast.success(result.status === 'EXECUTED' ? `Depósito revertido: ${result.voucherNumber}.` : 'Reverso actualizado.');
          this.loadPendingBankDeposits();
        },
        error: e => { this.toast.error(apiErrorMessage(e, 'No pudimos registrar la decisión.')); this.loadPendingBankDeposits(); } });
  }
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
  page(delta: number) { this.filters.page = Math.max(1, this.filters.page + delta); this.loadAccounts(false); }
  get lastPage() { return this.accounts ? Math.max(1, Math.ceil(this.accounts.total / this.accounts.pageSize)) : 1; }

  // --- Apertura ---------------------------------------------------------------
  private emptyOpening() {
    return { open: false, productId: '', clientSearch: '', clients: [] as ApprovedClientOption[], clientId: '', reason: '', key: '', error: '',
      searching: false, searched: false, searchedTerm: '' };
  }
  startOpening() {
    if (!this.canOpen || !this.commercialAvailable || this.availability?.capacity?.canRequest === false) return;
    this.openingContext = null; this.openingCompletion=null;this.openingDesiredProductId=''; this.pendingOpeningClient = null; this.creatingOpeningClient = false;
    this.openingInterest = null; this.openingInterestError = '';
    this.opening = { ...this.emptyOpening(), open: true, key: newIdempotencyKey(),
      productId: this.openableProducts.length === 1 ? this.openableProducts[0]!.id : '' };
  }
  async closeOpening() { if (!this.busy && await this.unsaved.confirmDiscard('los datos sin guardar')) {this.openingCompletion=null;this.opening = this.emptyOpening();} }
  selectLocatedClient(id: string | undefined, name: string): void {
    if (!id || !this.opening.open || !this.canOpen || this.busy) return;
    this.opening.clients = [{ id, firstName: name, lastName: '' }];
    this.selectOpeningClient(id);
  }
  searchClients() {
    const search = this.opening.clientSearch.trim();
    if (search.length < 2 || this.busy || this.opening.searching) return;
    const key = this.opening.key; this.opening.error = ''; this.opening.searching = true;
    this.api.approvedClients(search).pipe(takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => { if (this.opening.key !== key) return; this.opening.searching = false;
          if (this.opening.clientSearch.trim() !== search) { this.cdr.markForCheck(); return; }
          this.opening.clients = page.items; this.opening.searched = true; this.opening.searchedTerm = search; this.cdr.markForCheck(); },
        error: e => { if (this.opening.key !== key) return; this.opening.searching = false; this.opening.error = apiErrorMessage(e, 'No pudimos buscar clientes.'); this.cdr.markForCheck(); } });
  }
  /** Vuelve a la búsqueda conservando los resultados para elegir a otra persona sin repetirla. */
  changeOpeningClient() {
    if (this.busy) return;
    this.opening.clientId = ''; this.opening.productId = ''; this.opening.error = '';
    this.openingContext = null; this.openingInterest = null; this.openingChecking = false; this.openingDesiredProductId = '';
    this.openingCheckVersion++; this.cdr.markForCheck();
  }
  /** Por qué todavía no se puede enviar; vacío cuando la solicitud procede. */
  get openingSubmitHint(): string {
    if (!this.opening.clientId) return 'Elige al titular para continuar.';
    if (this.openingChecking || !this.openingContext) return 'Comprobando requisitos…';
    if (!this.openingContext.capacity.canRequest) return 'Se alcanzó el límite de cuentas del plan.';
    if (!this.eligibleOpeningProducts.length) return 'Completa los requisitos pendientes del titular.';
    if (!this.opening.productId) return 'Elige un producto.';
    return '';
  }
  /** Al volver de completar un requisito en otra pestaña o ventana, el estado se actualiza solo. */
  @HostListener('window:focus')
  refreshOpeningOnFocus() {
    if (!this.opening.open || this.creatingOpeningClient || this.openingCompletion || this.busy || this.openingChecking) return;
    if (this.opening.clientId && this.blockedOpeningProducts.length) this.selectOpeningClient(this.opening.clientId);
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

  historyProductId: string | null = null;
  productHistory: AccountProduct['versions'] | null = null;
  historyLoading = false;
  historyError = '';
  private historyGeneration = 0;
  showProductHistory(product: AccountProduct) {
    const generation = ++this.historyGeneration;
    this.historyProductId = product.id; this.productHistory = null; this.historyError = ''; this.historyLoading = true;
    this.api.product(product.id).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: detail => { if (generation !== this.historyGeneration) return;
        this.productHistory = detail.versions ?? []; this.historyLoading = false; this.cdr.markForCheck(); },
      error: e => { if (generation !== this.historyGeneration) return;
        this.historyError = apiErrorMessage(e, 'No pudimos consultar el historial.'); this.historyLoading = false; this.cdr.markForCheck(); }
    });
  }
  closeProductHistory() { ++this.historyGeneration; this.historyProductId = null; }
  get productComparison(): Array<{ label: string; before: string; after: string }> {
    if (!this.productForm || this.productForm.mode !== 'version' || !this.productBaseline) return [];
    const previous = JSON.parse(this.productBaseline) as Record<string, unknown>;
    const proposed = JSON.parse(this.settingsKey(this.productForm)) as Record<string, unknown>;
    const labels: Record<string, string> = {
      name: 'Nombre', description: 'Descripción', requiresAffiliation: 'Afiliación vigente',
      minDueDiligenceLevel: 'Debida diligencia mínima', requiresIdentityDocument: 'Documento vigente',
      requiresOpeningApproval: 'Aprobación de apertura', maxAccountsPerClient: 'Cuentas por cliente',
      minOpeningAmount: 'Importe mínimo de apertura', minBalance: 'Saldo mínimo',
      maxWithdrawalPerOperation: 'Retiro máximo por operación', maxWithdrawalPerDay: 'Retiro máximo diario',
      dualControlThreshold: 'Doble control desde', dormancyDays: 'Días para inactividad',
      transfersEnabled: 'Transferencias internas', transferApprovalThreshold: 'Aprobación de transferencia desde',
      maxTransferPerOperation: 'Transferencia máxima por operación', maxTransferPerDay: 'Transferencia máxima diaria',
      loanPaymentsEnabled: 'Pagos de préstamos', loanPaymentApprovalThreshold: 'Aprobación de pago desde',
      loanAutodebitEnabled: 'Débitos automáticos'
    };
    const display = (key: string, value: unknown): string => {
      if (value == null || value === '') return 'Sin configurar';
      if (typeof value === 'boolean') return value ? 'Sí' : 'No';
      if (key === 'minDueDiligenceLevel') return this.diligenceLabels[value as DueDiligenceLevel];
      return String(value);
    };
    return Object.entries(labels).filter(([key]) => previous[key] !== proposed[key])
      .map(([key, label]) => ({ label, before: display(key, previous[key]), after: display(key, proposed[key]) }));
  }

  // --- Productos --------------------------------------------------------------
  newProduct() {
    const type = this.configurableTypes[0];
    if (!type) return;
    this.resetProductDialog();
    this.productForm = { mode: 'create', code: '', productType: type.code, name: '', description: '', requiresAffiliation: false,
      requiresOpeningApproval: true, minOpeningAmount: '', minBalance: '', maxWithdrawalPerOperation: '', maxWithdrawalPerDay: '',
      dualControlThreshold: '',
      minDueDiligenceLevel: '', requiresIdentityDocument: true, maxAccountsPerClient: null, dormancyDays: null,
      changeReason: 'Configuración inicial del producto', transfersEnabled: false, transferApprovalThreshold: '',
      maxTransferPerOperation: '', maxTransferPerDay: '', loanPaymentsEnabled: false, loanPaymentApprovalThreshold: '',
      loanAutodebitEnabled: false };
  }
  /** Solo los tipos que hoy se pueden configurar admiten una versión nueva (el backend lo vuelve a comprobar). */
  canVersion(product: AccountProduct) {
    return this.canManageProducts && this.commercialAvailable && this.configurableTypes.some(type => type.code === product.productType);
  }
  /**
   * Versión nueva a partir de la vigente. Solo afecta a las aperturas que se soliciten después: cada cuenta (y cada
   * solicitud pendiente) conserva la versión con la que se pidió. El motivo se pide en blanco para que diga qué cambia.
   */
  newVersion(product: AccountProduct) {
    if (!this.canVersion(product)) return;
    this.resetProductDialog();
    const text = (value: string | null | undefined) => value ?? '';
    this.productForm = { mode: 'version', productId: product.id, expectedVersion: product.currentVersion,
      productLabel: `${product.code} · ${product.productTypeLabel}`,
      code: product.code, productType: product.productType, name: product.name, description: product.description ?? '',
      requiresAffiliation: product.requiresAffiliation, requiresOpeningApproval: product.requiresOpeningApproval,
      minOpeningAmount: text(product.minOpeningAmount), minBalance: text(product.minBalance),
      maxWithdrawalPerOperation: text(product.maxWithdrawalPerOperation), maxWithdrawalPerDay: text(product.maxWithdrawalPerDay),
      dualControlThreshold: text(product.dualControlThreshold),
      minDueDiligenceLevel: product.minDueDiligenceLevel ?? '', requiresIdentityDocument: product.requiresIdentityDocument,
      maxAccountsPerClient: product.maxAccountsPerClient, dormancyDays: product.dormancyDays, changeReason: '',
      transfersEnabled: product.transfersEnabled === true, transferApprovalThreshold: text(product.transferApprovalThreshold),
      maxTransferPerOperation: text(product.maxTransferPerOperation), maxTransferPerDay: text(product.maxTransferPerDay),
      loanPaymentsEnabled: product.loanPaymentsEnabled === true, loanPaymentApprovalThreshold: text(product.loanPaymentApprovalThreshold),
      loanAutodebitEnabled: product.loanAutodebitEnabled === true };
    this.productBaseline = this.settingsKey(this.productForm);
    this.api.product(product.id).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: detail => {
        if (this.productForm?.productId !== product.id) return;
        this.productVersions = detail.versions ?? [];
        this.cdr.markForCheck();
      },
      error: () => { this.productVersionsError = true; this.cdr.markForCheck(); }
    });
  }
  private resetProductDialog() {
    this.productError = ''; this.productBaseline = ''; this.productVersions = null;
    this.productVersionsError = false; this.productStale = false;
  }
  /** Configuración comparable de un formulario (todo menos el motivo). */
  private settingsKey(form: ProductForm) {
    const { changeReason: _reason, ...settings } = this.versionInput(form);
    return JSON.stringify(settings);
  }
  /** En una versión nueva, nada que publicar si la configuración es igual a la vigente. */
  get productUnchanged() {
    const form = this.productForm;
    return !!form && form.mode === 'version' && this.settingsKey(form) === this.productBaseline;
  }
  private get productDirty() {
    const form = this.productForm;
    if (!form) return false;
    if (form.mode === 'version') return !this.productUnchanged || form.changeReason.trim() !== '';
    return !!(form.code.trim() || form.name.trim() || form.description.trim());
  }
  async closeProduct() {
    if (this.busy || !this.productForm) return;
    if (this.productDirty && !(await this.confirmation.ask({
      title: 'Descartar cambios', message: 'Los cambios del producto no se guardarán.',
      confirmLabel: 'Descartar', cancelLabel: 'Seguir editando', tone: 'danger'
    }))) return;
    this.productForm = null; this.resetProductDialog(); this.cdr.markForCheck();
  }
  private amount(enabled: boolean, value: string) { return enabled && value.trim() ? value.trim() : null; }
  private versionInput(form: ProductForm): AccountProductVersionInput {
    return {
      name: form.name.trim(), description: form.description.trim() || null,
      requiresAffiliation: form.requiresAffiliation, affiliationType: form.requiresAffiliation ? 'MEMBER' : null,
      minDueDiligenceLevel: form.minDueDiligenceLevel || null, requiresIdentityDocument: form.requiresIdentityDocument,
      // Captación siempre exige aprobación independiente; el backend lo valida.
      requiresOpeningApproval: form.requiresOpeningApproval, maxAccountsPerClient: form.maxAccountsPerClient || null,
      minOpeningAmount: this.amount(true, form.minOpeningAmount), minBalance: this.amount(true, form.minBalance),
      maxWithdrawalPerOperation: this.amount(true, form.maxWithdrawalPerOperation),
      maxWithdrawalPerDay: this.amount(true, form.maxWithdrawalPerDay),
      dualControlThreshold: this.amount(true, form.dualControlThreshold),
      dormancyDays: form.dormancyDays || null,
      changeReason: form.changeReason.trim(),
      transfersEnabled: form.transfersEnabled,
      transferApprovalThreshold: this.amount(form.transfersEnabled, form.transferApprovalThreshold),
      maxTransferPerOperation: this.amount(form.transfersEnabled, form.maxTransferPerOperation),
      maxTransferPerDay: this.amount(form.transfersEnabled, form.maxTransferPerDay),
      loanPaymentsEnabled: form.loanPaymentsEnabled,
      loanPaymentApprovalThreshold: this.amount(form.loanPaymentsEnabled, form.loanPaymentApprovalThreshold),
      loanAutodebitEnabled: form.loanPaymentsEnabled && form.loanAutodebitEnabled
    };
  }
  saveProduct() {
    const form = this.productForm;
    if (!form || this.busy || this.productUnchanged || this.productStale) return;
    this.busy = true; this.productError = '';
    const request = form.mode === 'version'
      ? this.api.publishVersion(form.productId!, this.versionInput(form), form.expectedVersion)
      : this.api.createProduct(form.code.trim(), form.productType, this.versionInput(form));
    request.pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: product => {
          this.toast.success(form.mode === 'version'
            ? `Versión ${product.currentVersion} de ${product.code} publicada. Las cuentas abiertas y las solicitudes pendientes conservan su versión.`
            : `Producto ${product.code} creado.`);
          this.productForm = null; this.resetProductDialog(); this.load();
        },
        error: e => {
          if (e?.error?.code === 'ACCOUNT_PRODUCT_VERSION_STALE') { this.productStale = true; this.load(); }
          this.productError = apiErrorMessage(e, form.mode === 'version' ? 'No pudimos publicar la versión.' : 'No pudimos crear el producto.');
        }
      });
  }
  /** Tras un conflicto, vuelve a partir de la versión vigente (descarta lo editado). */
  reloadVersion() {
    const id = this.productForm?.productId;
    if (!id || this.busy) return;
    this.busy = true;
    this.api.product(id).pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: product => this.newVersion(product),
        error: e => this.productError = apiErrorMessage(e, 'No pudimos cargar la versión vigente.')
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

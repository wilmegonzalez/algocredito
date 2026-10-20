import { AccountOperationsComponent } from '../components/account-operations.component';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, inject, OnInit } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { finalize, forkJoin } from 'rxjs';
import {
  LucideBadgeCheck as BadgeCheck, LucideInfo as Info, LucidePlus as Plus, LucideShieldCheck as ShieldCheck,
  LucideWallet as Wallet, LucideX as X
} from '@lucide/angular';
import { ConfirmationService } from '../../../core/confirmation.service';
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
import {
  ACCOUNT_RESTRICTION_LABELS, ACCOUNT_STATUS_LABELS, AUTHORIZATION_ACTION_LABELS, COMMERCIAL_REASON_LABELS,
  DILIGENCE_LABELS, accountStatusTone, formatMoneyText, holderName, newIdempotencyKey
} from '../accounts.labels';
import type {
  AccountList, AccountProduct, AccountProductVersionInput, ApprovedClientOption, AccountsAvailability, AccountStatus, AccountWithdrawal,
  CustomerAccount, DueDiligenceLevel
} from '../accounts.models';

export type AccountsTab = 'accounts' | 'requests' | 'products' | 'configuration' | 'conflicts';
const TABS: AccountsTab[] = ['accounts', 'requests', 'products', 'configuration', 'conflicts'];

interface ProductForm {
  code: string; productType: string; name: string; description: string; requiresAffiliation: boolean;
  minDueDiligenceLevel: DueDiligenceLevel | ''; requiresIdentityDocument: boolean; maxAccountsPerClient: number | null;
  changeReason: string;
}

/**
 * Cuentas de Clientes, fase 1: infraestructura sin dinero.
 *
 * Toda decisión (llaves técnica/comercial/legal, permisos, separación de
 * funciones, numeración) la toma el backend; la pantalla solo refleja sus
 * capacidades. No existe ninguna acción de depósito, retiro ni transferencia.
 */
@Component({
  standalone: true,
  imports: [AccountOperationsComponent, CommonModule, FormsModule, RouterLink, PageHeaderComponent, IconComponent, StatusBadgeComponent,
    EmptyStateComponent, AccessibleDialogDirective, IdentityConflictsComponent],
  templateUrl: './accounts.page.html',
  styleUrl: './accounts.page.scss'
})
export class AccountsPage implements OnInit {
  private readonly api = inject(AccountsApi);
  private readonly session = inject(SessionService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  readonly icons = { BadgeCheck, Info, Plus, ShieldCheck, Wallet, X };
  readonly statusLabels = ACCOUNT_STATUS_LABELS;
  readonly restrictionLabels = ACCOUNT_RESTRICTION_LABELS;
  readonly diligenceLabels = DILIGENCE_LABELS;
  readonly authorizationLabels = AUTHORIZATION_ACTION_LABELS;
  readonly commercialLabels = COMMERCIAL_REASON_LABELS;
  readonly statuses = Object.keys(ACCOUNT_STATUS_LABELS) as AccountStatus[];
  readonly reasonMin = REASON_MIN_LENGTH;
  readonly tone = accountStatusTone;
  readonly holder = holderName;
  readonly money = formatMoneyText;

  tab: AccountsTab = 'accounts';
  availability: AccountsAvailability | null = null;
  terms: Record<string, string> = {};
  termDefaults: Record<string, string> = {};
  termDraft: Record<string, string> = {};
  accounts: AccountList | null = null;
  requests: CustomerAccount[] = [];
  /** 164: solicitudes de retiro vigentes para quien aprueba o rechaza. */
  pendingWithdrawals: AccountWithdrawal[] = [];
  products: AccountProduct[] = [];
  filters = { status: '' as AccountStatus | '', search: '', page: 1 };
  loading = false; busy = false; error = '';

  opening: { open: boolean; productId: string; clientSearch: string; clients: ApprovedClientOption[]; clientId: string;
    reason: string; key: string; error: string } = this.emptyOpening();
  productForm: ProductForm | null = null;
  productError = '';

  get canOpen() { return this.session.hasPermission('accounts.open'); }
  get canApprove() { return this.session.hasPermission('accounts.approve'); }
  get canManageProducts() { return this.session.hasPermission('accounts.products.manage'); }
  get canManageTerms() { return this.session.hasPermission('organization.manage'); }
  get canManageConflicts() { return this.session.hasPermission('identity.conflicts.manage'); }
  get canDecideWithdrawals() {
    return this.session.hasPermission('accounts.withdrawals.approve') || this.session.hasPermission('accounts.withdrawals.reject');
  }
  get declarationMissing() { return this.requests.some(account => account.capabilities?.declarationRequired); }
  get commercialAvailable() { return this.availability?.commercial.available === true; }
  get openableProducts() { return this.products.filter(product => product.status === 'ACTIVE'); }
  get configurableTypes() { return this.availability?.types.filter(type => type.canConfigure) ?? []; }
  term(key: string) { return this.terms[key] ?? this.termDefaults[key] ?? ''; }

  ngOnInit() {
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroy)).subscribe(params => {
      const tab = params.get('pestana') as AccountsTab | null;
      this.tab = tab && TABS.includes(tab) && (tab !== 'conflicts' || this.canManageConflicts) ? tab : 'accounts';
      this.cdr.markForCheck();
    });
    this.load();
  }

  select(tab: AccountsTab) {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { pestana: tab === 'accounts' ? null : tab },
      queryParamsHandling: 'merge' });
  }

  load() {
    this.loading = true; this.error = '';
    forkJoin({
      availability: this.api.availability(),
      terminology: this.api.terminology(),
      products: this.api.products(),
      requests: this.api.accounts({ status: 'PENDING_APPROVAL', pageSize: 100 })
    }).pipe(finalize(() => { this.loading = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: data => {
          this.availability = data.availability;
          this.terms = data.terminology.labels; this.termDefaults = data.terminology.defaults;
          this.termDraft = { ...data.terminology.labels };
          this.products = data.products.items;
          this.requests = data.requests.items;
          this.loadAccounts();
          this.loadPendingWithdrawals();
        },
        error: e => this.error = apiErrorMessage(e, 'No pudimos consultar Cuentas de Clientes.')
      });
  }

  loadAccounts() {
    this.api.accounts({ status: this.filters.status, search: this.filters.search.trim(), page: this.filters.page, pageSize: 25 })
      .pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: list => this.accounts = list, error: e => this.error = apiErrorMessage(e, 'No pudimos consultar las cuentas.') });
  }

  loadPendingWithdrawals() {
    if (!this.canDecideWithdrawals) return;
    this.api.pendingWithdrawals().pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => this.pendingWithdrawals = page.items, error: () => this.pendingWithdrawals = [] });
  }

  applyFilters() { this.filters.page = 1; this.loadAccounts(); }
  page(delta: number) { this.filters.page = Math.max(1, this.filters.page + delta); this.loadAccounts(); }
  get lastPage() { return this.accounts ? Math.max(1, Math.ceil(this.accounts.total / this.accounts.pageSize)) : 1; }

  // --- Apertura ---------------------------------------------------------------
  private emptyOpening() {
    return { open: false, productId: '', clientSearch: '', clients: [] as ApprovedClientOption[], clientId: '', reason: '', key: '', error: '' };
  }
  startOpening() {
    this.opening = { ...this.emptyOpening(), open: true, key: newIdempotencyKey(),
      productId: this.openableProducts.length === 1 ? this.openableProducts[0]!.id : '' };
  }
  closeOpening() { if (!this.busy) this.opening = this.emptyOpening(); }
  searchClients() {
    const search = this.opening.clientSearch.trim();
    if (search.length < 2) return;
    this.api.approvedClients(search).pipe(takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => { this.opening.clients = page.items; this.cdr.markForCheck(); },
        error: e => { this.opening.error = apiErrorMessage(e, 'No pudimos buscar clientes.'); this.cdr.markForCheck(); } });
  }
  submitOpening() {
    if (this.busy || !this.opening.productId || !this.opening.clientId) return;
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
      changeReason: 'Configuración inicial del producto' };
  }
  closeProduct() { if (!this.busy) this.productForm = null; }
  private versionInput(form: ProductForm): AccountProductVersionInput {
    return {
      name: form.name.trim(), description: form.description.trim() || null,
      requiresAffiliation: form.requiresAffiliation, affiliationType: form.requiresAffiliation ? 'MEMBER' : null,
      minDueDiligenceLevel: form.minDueDiligenceLevel || null, requiresIdentityDocument: form.requiresIdentityDocument,
      // Captación siempre exige aprobación independiente; el backend lo valida.
      requiresOpeningApproval: true, maxAccountsPerClient: form.maxAccountsPerClient || null,
      changeReason: form.changeReason.trim()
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
  get termKeys() { return Object.keys(this.termDefaults); }
  get termsDirty() { return this.termKeys.some(key => (this.termDraft[key] ?? '') !== (this.terms[key] ?? '')); }
  saveTerms() {
    if (this.busy || !this.termsDirty) return;
    const labels: Record<string, string> = {};
    for (const key of this.termKeys) labels[key] = (this.termDraft[key] ?? '').trim() || this.termDefaults[key]!;
    this.busy = true;
    this.api.saveTerminology(labels).pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: result => { this.terms = result.labels; this.termDraft = { ...result.labels }; this.toast.success('Nomenclatura guardada.'); },
        error: e => this.toast.error(apiErrorMessage(e, 'No pudimos guardar la nomenclatura.'))
      });
  }

  backdrop(event: MouseEvent, close: () => void) {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) close();
  }
}

export const ACCOUNTS_PAGE_TABS = TABS;

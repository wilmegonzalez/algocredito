import { MoneyPipe, MoneyAmountPipe } from '../../../shared/format/format.pipes';
import { ListStateService } from '../../../shared/services/list-state.service';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, OnInit, inject } from '@angular/core';
import { OperationalContextService } from '../../../core/operational-context.service';
import { shiftCalendarDate } from '../../../shared/utils/calendar-date';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { IconComponent } from '../../../shared/ui/icon.component';
import {
  LucideLandmark as Landmark,
  LucideCalendarClock as CalendarClock,
  LucideArrowLeftRight as ArrowLeftRight,
  LucideCircleAlert as CircleAlert,
  LucideRefreshCw as RefreshCw,
  LucideX as X,
  LucideChevronRight as ChevronRight,
  LucideChevronDown as ChevronDown,
  LucidePlus as Plus,
  LucideTrash2 as Trash2,
  LucideSettings as Settings
} from '@lucide/angular';
import { AccountingBooksComponent } from '../components/accounting-books.component';
import { ManualJournalComponent } from '../components/manual-journal.component';
import { PortfolioAccountingComponent } from '../components/portfolio-accounting.component';
import { OperationalAccountingComponent } from '../components/operational-accounting.component';
import { FiscalLayerComponent } from '../components/fiscal-layer.component';
import { AccountingCloseComponent } from '../components/accounting-close.component';
import { NativeAccountingReportComponent } from '../components/native-accounting-report.component';
import { FinancialStatementsComponent } from '../components/financial-statements.component';
import { accountingPeriodStatusLabel } from '../domain/accounting-ledger.logic';
import { ACCOUNTING_GROUPS, accountingGroupForTab, type AccountingTab } from '../domain/accounting-navigation';
import { AccountingOverviewFacade } from '../application/accounting-overview.facade';
import {
  ACCOUNTING_POSTING_OPERATION_TYPES,
  accountingAccountRoleLabel,
  accountingAccountTypeLabel,
  accountingOperationTypeLabel,
  accountingSourceTypeLabel,
  accountingClassLabel,
  accountingFrameworkLabel,
  accountingNaturalSide,
  accountingNormalSideLabel,
  accountingParentOptions,
  accountingPostableOptions,
  buildAccountTree,
  isContraAccount,
  isDeletableAccount,
  isPostableAccount,
  MONTH_LABELS,
  type AccountTreeRow
} from '../domain/accounting-page.logic';
import type {
  AccountingAccount,
  AccountingChartTemplate,
  AccountingPeriod
} from '../models/accounting.models';
import { ACCOUNTING_ACCOUNT_ROLES } from '../models/accounting.models';

import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ModuleWriteAccessDirective } from '../../../shared/ui/module-write-access.directive';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';

/** A partir de este tamaño el plan de cuentas abre con los grupos plegados. */
const LARGE_CHART_THRESHOLD = 30;

@Component({
  standalone: true,
  imports: [StatusBadgeComponent, MoneyPipe, MoneyAmountPipe,PageHeaderComponent, CommonModule, FormsModule, IconComponent, ModuleWriteAccessDirective,
    AccountingBooksComponent, ManualJournalComponent, PortfolioAccountingComponent, OperationalAccountingComponent, FiscalLayerComponent, FinancialStatementsComponent,
    AccountingCloseComponent, NativeAccountingReportComponent],
  templateUrl: './accounting.page.html',
  styleUrls: ['./accounting.page.scss', './accounting-dialogs.scss']
})
export class AccountingPage implements OnInit {
  private readonly operationalContext = inject(OperationalContextService);
  readonly overview = inject(AccountingOverviewFacade);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly confirmation = inject(ConfirmationService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  readonly icons = {
    Landmark, CalendarClock, ArrowLeftRight, CircleAlert, RefreshCw, X,
    ChevronRight, ChevronDown, Plus, Trash2, Settings
  };

  readonly postingOperationTypes = ACCOUNTING_POSTING_OPERATION_TYPES;

  activeTab: AccountingTab = 'CUENTAS';
  get activeGroup() { return accountingGroupForTab(this.activeTab) ?? ACCOUNTING_GROUPS[0]; }

  get activeAccounts(): number {
    return this.overview.accounts.filter((account) => account.isActive).length;
  }

  get activeMappings(): number {
    return this.overview.mappings.filter((mapping) => mapping.status === 'ACTIVE').length;
  }

  get openPeriods(): number {
    return this.overview.periods.filter((period) => period.status === 'OPEN' || period.status === 'REOPENED').length;
  }

  /** Estado global del control contable, en una palabra que se entiende. */
  get controlStatus(): 'OK' | 'ATTENTION' | 'UNKNOWN' {
    const loans = this.overview.loanReconciliation;
    const cash = this.overview.cashReconciliation;
    if (!loans || !cash) return 'UNKNOWN';
    const issues = this.overview.unaccounted.length + loans.exceptions.length
      + (cash.cashModuleEnabled ? cash.exceptions.length : 0) + this.overview.unmapped.length;
    return issues === 0 ? 'OK' : 'ATTENTION';
  }

  periodStatusLabel(status: string): string {
    return accountingPeriodStatusLabel(status);
  }

  controlStatusLabel(status: string): string {
    return ({
      OK: 'OK', PENDING_EVENTS: 'Pendiente', ROLE_NOT_CONFIGURED: 'Sin cuenta',
      MISMATCH: 'Descuadre', MISSING_EVENT: 'Sin hecho contable', UNEXPECTED_STATUS: 'Estado inesperado',
      UNMAPPED: 'Sin cuenta'
    } as Record<string, string>)[status] ?? status;
  }

  custodyLabel(custody: string): string {
    return ({ VAULT: 'Bóveda', CASHIER: 'Gavetas', OFFICER: 'Oficiales' } as Record<string, string>)[custody] ?? custody;
  }

  blockerLabel(code: string): string {
    return ({
      UNMAPPED_EVENTS: 'Hechos sin cuenta',
      UNRESOLVED_EVENTS: 'Hechos sin asentar',
      ORPHAN_ACCOUNTING_EVENTS: 'Hechos contables sin hecho de negocio',
      MISSING_ACCOUNTING_EVENTS: 'Hechos de negocio sin contabilizar',
      INCONSISTENT_REVERSALS: 'Reversos inconsistentes',
      INVALID_JOURNALS: 'Asientos inválidos',
      PENDING_PAYROLL_ACCOUNTING: 'Nóminas sin devengar',
      LOAN_RECONCILIATION_MISMATCH: 'Cartera descuadrada',
      LOAN_RECONCILIATION_BRANCH_MISMATCH: 'Cartera descuadrada por sucursal',
      CASH_RECONCILIATION_MISMATCH: 'Caja descuadrada',
      OPEN_VAULT_DAYS: 'Días de bóveda abiertos',
      PENDING_LEGACY_CASH: 'Efectivo histórico sin reconocer',
      CASH_IN_TRANSIT_MISMATCH: 'Efectivo en tránsito descuadrado',
      CASH_MODULE_DISABLED: 'Módulo de Caja apagado',
      BANK_RECONCILIATION_PENDING: 'Banco sin conciliar'
    } as Record<string, string>)[code] ?? code;
  }

  get loadingOverview(): boolean {
    return this.overview.loadingAccounts || this.overview.loadingMappings
      || this.overview.loadingPeriods || this.overview.loadingEntries
      || this.overview.loadingUnmapped || this.overview.loadingExports;
  }

  ngOnInit(): void {
    this.overview.load();
    this.route.queryParamMap
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => {
        const requested = params.get('tab');
        const groupFromTab = accountingGroupForTab(requested);
        const requestedGroup = params.get('grupo');
        const group = groupFromTab ?? ACCOUNTING_GROUPS.find((entry) => entry.id === requestedGroup)
          ?? ACCOUNTING_GROUPS[0];
        const tab = groupFromTab ? requested as AccountingTab : group.tabs[0].id;
        this.setTab(tab);
        this.cdr.markForCheck();
      });
    this.overview.viewChanges$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.cdr.detectChanges());
  }

  setTab(tab: AccountingTab): void {
    this.activeTab = tab;
    if (tab === 'SIN_CONTABILIZAR' && !this.overview.unaccounted.length) {
      this.loadUnaccountedDefaultRange();
    }
    if (tab === 'CONTROL') this.runControl();
  }

  selectTab(tab: AccountingTab): void {
    const group = accountingGroupForTab(tab);
    if (!group) return;
    void this.router.navigate(['/contabilidad'], { queryParams: { grupo: group.id, tab } });
  }

  // --- Control contable ----------------------------------------------------

  controlFrom = '';
  controlTo = '';

  runControl(): void {
    if (!this.controlFrom || !this.controlTo) {
      const today = this.operationalContext.operationalDate();
      this.controlFrom = `${today.slice(0, 7)}-01`;
      this.controlTo = today;
    }
    this.overview.loadControl(this.controlFrom, this.controlTo);
  }

  refresh(): void {
    this.overview.load();
  }

  operationTypeLabel(type: string): string {
    return accountingOperationTypeLabel(type);
  }

  accountTypeLabel(type: string): string {
    return accountingAccountTypeLabel(type);
  }

  sourceTypeLabel(type: string): string {
    return accountingSourceTypeLabel(type);
  }

  // --- Plan de cuentas (138) ------------------------------------------------

  readonly monthLabels = MONTH_LABELS;
  readonly frameworkOptions = ['IFRS_FOR_SMES', 'IFRS', 'OTHER'] as const;
  accountQuery = '';
  private readonly collapsedAccounts = new Set<string>();
  private chartStateReady = false;
  private descendantCounts: { source: readonly AccountingAccount[]; counts: Map<string, number> } | null = null;
  private readonly listState = inject(ListStateService);

  get accountTreeRows(): AccountTreeRow[] {
    this.prepareChartState();
    return buildAccountTree(this.overview.accounts, this.collapsedAccounts, this.accountQuery);
  }

  /**
   * Un catálogo grande abre con las clases y sus grupos plegados: recorrer cien cuentas desplegadas para
   * llegar a una no es navegar. Uno pequeño se muestra entero. Al volver a la pestaña se recupera lo que
   * la persona dejó abierto (solo en memoria de la sesión) y se descartan identificadores que ya no existen.
   */
  private prepareChartState(): void {
    const accounts = this.overview.accounts;
    if (this.chartStateReady || !accounts.length) return;
    this.chartStateReady = true;
    const groups = new Set(accounts.filter(account => account.hasChildren).map(account => account.id));
    const saved = this.listState.restore<{ collapsed: string[] }>('accounting-chart')?.collapsed;
    if (Array.isArray(saved)) {
      for (const id of saved) if (typeof id === 'string' && groups.has(id)) this.collapsedAccounts.add(id);
      return;
    }
    if (accounts.length <= LARGE_CHART_THRESHOLD) return;
    for (const account of accounts) {
      if (account.parentId !== null && account.hasChildren) this.collapsedAccounts.add(account.id);
    }
  }

  private rememberChartState(): void {
    this.listState.remember('accounting-chart', { collapsed: [...this.collapsedAccounts] });
  }

  /** Cuentas ocultas bajo un grupo plegado, para saber qué hay dentro sin abrirlo. */
  hiddenAccounts(row: AccountTreeRow): number {
    const accounts = this.overview.accounts;
    if (this.descendantCounts?.source !== accounts) {
      const children = new Map<string, string[]>();
      for (const account of accounts) {
        if (!account.parentId) continue;
        children.set(account.parentId, [...(children.get(account.parentId) ?? []), account.id]);
      }
      const counts = new Map<string, number>();
      const count = (id: string): number => {
        const known = counts.get(id);
        if (known !== undefined) return known;
        const total = (children.get(id) ?? []).reduce((sum, child) => sum + 1 + count(child), 0);
        counts.set(id, total);
        return total;
      };
      for (const account of accounts) count(account.id);
      this.descendantCounts = { source: accounts, counts };
    }
    return this.descendantCounts.counts.get(row.account.id) ?? 0;
  }

  /** Solo hojas activas reciben mapeos y roles: los grupos no son opciones. */
  get postableAccounts(): AccountingAccount[] {
    return accountingPostableOptions(this.overview.accounts);
  }

  get parentOptions(): AccountingAccount[] {
    return accountingParentOptions(this.overview.accounts);
  }

  toggleAccount(row: AccountTreeRow): void {
    if (!row.hasChildren) return;
    if (this.collapsedAccounts.has(row.account.id)) this.collapsedAccounts.delete(row.account.id);
    else this.collapsedAccounts.add(row.account.id);
    this.rememberChartState();
  }

  /** Pliega todos los grupos: quedan solo las clases; al abrir una se ven sus grupos plegados. */
  collapseAllAccounts(): void {
    for (const account of this.overview.accounts) {
      if (account.hasChildren) this.collapsedAccounts.add(account.id);
    }
    this.rememberChartState();
  }

  expandAllAccounts(): void {
    this.collapsedAccounts.clear();
    this.rememberChartState();
  }

  classLabel(type: string): string {
    return accountingClassLabel(type);
  }

  normalSideLabel(side: string): string {
    return accountingNormalSideLabel(side);
  }

  frameworkLabel(framework: string): string {
    return accountingFrameworkLabel(framework);
  }

  isContra(account: AccountingAccount): boolean {
    return isContraAccount(account);
  }

  isPostable(account: AccountingAccount): boolean {
    return isPostableAccount(account);
  }

  isDeletable(account: AccountingAccount): boolean {
    return isDeletableAccount(account);
  }

  showAccountDialog = false;
  editingAccount: AccountingAccount | null = null;
  accountParent: AccountingAccount | null = null;
  accountForm = {
    parentId: '', code: '', name: '', normalSide: 'DEBIT', isPostable: true,
    currencyRestriction: '', description: '', isActive: true
  };

  /** Nueva subcuenta; sin padre elegido, se elige en el diálogo. */
  openAccountCreate(parent: AccountingAccount | null = null): void {
    if (!this.overview.canManageAccounts) return;
    this.editingAccount = null;
    this.accountParent = parent;
    this.accountForm = {
      parentId: parent?.id ?? '',
      code: parent ? parent.code : '',
      name: '',
      normalSide: parent ? accountingNaturalSide(parent.accountType) : 'DEBIT',
      isPostable: true,
      currencyRestriction: '',
      description: '',
      isActive: true
    };
    this.overview.modalError = '';
    this.showAccountDialog = true;
  }

  onAccountParentChange(): void {
    const parent = this.overview.accounts.find((account) => account.id === this.accountForm.parentId) ?? null;
    this.accountParent = parent;
    if (parent) {
      if (!this.accountForm.code.startsWith(parent.code)) this.accountForm.code = parent.code;
      this.accountForm.normalSide = accountingNaturalSide(parent.accountType);
    }
  }

  openAccountEdit(account: AccountingAccount): void {
    if (!this.overview.canManageAccounts) return;
    this.editingAccount = account;
    this.accountParent = this.overview.accounts.find((row) => row.id === account.parentId) ?? null;
    this.accountForm = {
      parentId: account.parentId ?? '',
      code: account.code,
      name: account.name,
      normalSide: account.normalSide ?? account.normalBalance,
      isPostable: isPostableAccount(account),
      currencyRestriction: account.currencyRestriction ?? '',
      description: account.description ?? '',
      isActive: account.isActive
    };
    this.overview.modalError = '';
    this.showAccountDialog = true;
  }

  /** Estructura editable: cuenta propia, no raíz; la naturaleza, sin asientos. */
  get accountStructureLocked(): boolean {
    return Boolean(this.editingAccount?.isSystem || (this.editingAccount && !this.editingAccount.parentId));
  }

  closeAccountDialog(): void {
    this.showAccountDialog = false;
  }

  submitAccount(): void {
    if (!this.overview.canManageAccounts) return;
    const form = this.accountForm;
    if (this.editingAccount) {
      const body: Record<string, unknown> = {
        name: form.name,
        description: form.description || undefined,
        isActive: form.isActive
      };
      if (!this.accountStructureLocked) {
        body['parentId'] = form.parentId || undefined;
        body['isPostable'] = form.isPostable;
        body['currencyRestriction'] = form.isPostable && form.currencyRestriction ? form.currencyRestriction : null;
        if (!this.editingAccount.hasMovements) body['normalSide'] = form.normalSide;
      }
      this.overview.saveAccount(body, this.editingAccount.id, () => this.closeAccountDialog());
    } else {
      this.overview.saveAccount(
        {
          parentId: form.parentId,
          code: form.code.trim(),
          name: form.name,
          normalSide: form.normalSide,
          isPostable: form.isPostable,
          currencyRestriction: form.isPostable && form.currencyRestriction ? form.currencyRestriction : undefined,
          description: form.description || undefined
        },
        null,
        () => this.closeAccountDialog()
      );
    }
  }

  async deleteAccount(account: AccountingAccount): Promise<void> {
    if (!this.overview.canManageAccounts || !isDeletableAccount(account)) return;
    const confirmed = await this.confirmation.ask({
      title: 'Eliminar cuenta',
      message: `La cuenta ${account.code} · ${account.name} nunca se usó y se eliminará del plan.`,
      confirmLabel: 'Eliminar',
      tone: 'danger'
    });
    if (!confirmed) return;
    this.overview.deleteAccount(account.id, () => undefined);
  }

  // --- Configuración contable -------------------------------------------------

  showSettingsDialog = false;
  initializingSettings = false;
  settingsForm = {
    accountingProfile: 'RD_LENDING_SME', baseCurrency: 'DOP', fiscalYearStartMonth: 1,
    accountingFramework: 'IFRS_FOR_SMES', accountingFrameworkEdition: '2015',
    timezone: 'America/Santo_Domingo'
  };

  openSettings(): void {
    if (!this.overview.canManageSettings) return;
    const view = this.overview.settingsView;
    const current = view?.settings;
    const template = view?.templates.find((row: AccountingChartTemplate) => row.profile === 'RD_LENDING_SME');
    this.initializingSettings = !view?.initialized;
    this.settingsForm = {
      accountingProfile: current?.accountingProfile ?? 'RD_LENDING_SME',
      baseCurrency: current?.baseCurrency ?? template?.defaultBaseCurrency ?? 'DOP',
      fiscalYearStartMonth: current?.fiscalYearStartMonth ?? 1,
      accountingFramework: current?.accountingFramework ?? template?.defaultFramework ?? 'IFRS_FOR_SMES',
      accountingFrameworkEdition: current?.accountingFrameworkEdition ?? template?.defaultFrameworkEdition ?? '2015',
      timezone: current?.timezone ?? 'America/Santo_Domingo'
    };
    this.overview.modalError = '';
    this.showSettingsDialog = true;
  }

  closeSettingsDialog(): void {
    this.showSettingsDialog = false;
  }

  submitSettings(): void {
    if (!this.overview.canManageSettings) return;
    const form = this.settingsForm;
    const body: Record<string, unknown> = {
      baseCurrency: form.baseCurrency,
      fiscalYearStartMonth: Number(form.fiscalYearStartMonth),
      accountingFramework: form.accountingFramework,
      accountingFrameworkEdition: form.accountingFrameworkEdition.trim(),
      timezone: form.timezone.trim()
    };
    if (this.initializingSettings) body['accountingProfile'] = form.accountingProfile;
    this.overview.saveSettings(body, this.initializingSettings, () => this.closeSettingsDialog());
  }

  profileLabel(profile: string | null | undefined): string {
    return this.overview.settingsView?.profiles.find((row: { profile: string; label: string }) => row.profile === profile)?.label ?? profile ?? '—';
  }

  monthLabel(month: number | null | undefined): string {
    return month ? MONTH_LABELS[month - 1] ?? String(month) : '—';
  }

  // --- Mapeo de operaciones ---------------------------------------------

  showMappingDialog = false;
  mappingForm = {
    branchId: '', operationType: 'VAULT_FUNDING', currency: '',
    debitAccountId: '', creditAccountId: '', changeReason: ''
  };

  openMappingCreate(): void {
    if (!this.overview.canManageMappings) return;
    this.mappingForm = {
      branchId: '', operationType: 'VAULT_FUNDING', currency: '',
      debitAccountId: '', creditAccountId: '', changeReason: ''
    };
    this.overview.modalError = '';
    this.showMappingDialog = true;
  }

  closeMappingDialog(): void {
    this.showMappingDialog = false;
  }

  submitMapping(): void {
    if (!this.overview.canManageMappings) return;
    this.overview.saveMapping(
      {
        branchId: this.mappingForm.branchId || undefined,
        operationType: this.mappingForm.operationType,
        currency: this.mappingForm.currency.toUpperCase(),
        debitAccountId: this.mappingForm.debitAccountId,
        creditAccountId: this.mappingForm.creditAccountId,
        changeReason: this.mappingForm.changeReason
      },
      () => this.closeMappingDialog()
    );
  }

  // --- Roles de cuenta -----------------------------------------------------

  /** Roles asignables: el de adelantos está bloqueado (su hecho no está modelado). */
  readonly accountRoles = ACCOUNTING_ACCOUNT_ROLES.filter((role) => role !== 'EMPLOYEE_ADVANCES_RECEIVABLE');

  /** Cuentas activas y posteables, para elegir por código y nombre. */
  showRoleDialog = false;
  roleForm = { branchId: '', roleCode: 'LOAN_PRINCIPAL_RECEIVABLE', currency: '', accountId: '', changeReason: '' };

  accountRoleLabel(role: string): string {
    return accountingAccountRoleLabel(role);
  }

  openRoleCreate(): void {
    if (!this.overview.canManageMappings) return;
    this.roleForm = { branchId: '', roleCode: 'LOAN_PRINCIPAL_RECEIVABLE', currency: '', accountId: '', changeReason: '' };
    this.overview.modalError = '';
    this.showRoleDialog = true;
  }

  closeRoleDialog(): void {
    this.showRoleDialog = false;
  }

  submitRole(): void {
    if (!this.overview.canManageMappings) return;
    this.overview.saveAccountRole(
      {
        branchId: this.roleForm.branchId || undefined,
        roleCode: this.roleForm.roleCode,
        currency: this.roleForm.currency.toUpperCase(),
        accountId: this.roleForm.accountId,
        changeReason: this.roleForm.changeReason
      },
      () => this.closeRoleDialog()
    );
  }

  // --- Períodos ------------------------------------------------------------

  closingPeriod: AccountingPeriod | null = null;
  closePeriodReason = '';

  startClosePeriod(period: AccountingPeriod): void {
    if (!this.overview.canClosePeriods) return;
    this.closingPeriod = period;
    this.closePeriodReason = '';
    this.overview.modalError = '';
    // El backend decide si se puede cerrar: se muestra antes de pedir el motivo.
    this.overview.loadPreflight(period);
  }

  reopeningPeriod: AccountingPeriod | null = null;
  reopenPeriodReason = '';

  startReopenPeriod(period: AccountingPeriod): void {
    if (!this.overview.canReopenPeriods) return;
    this.reopeningPeriod = period;
    this.reopenPeriodReason = '';
    this.overview.modalError = '';
  }

  cancelReopenPeriod(): void {
    this.reopeningPeriod = null;
  }

  submitReopenPeriod(): void {
    if (!this.overview.canReopenPeriods || !this.reopeningPeriod) return;
    this.overview.reopenPeriod(this.reopeningPeriod, this.reopenPeriodReason, () => {
      this.reopeningPeriod = null;
    });
  }

  /** Cierre blando (139): solo ajustes manuales y de apertura; se deshace con motivo. */
  async softClosePeriod(period: AccountingPeriod): Promise<void> {
    if (!this.overview.canClosePeriods) return;
    const reason = await this.confirmation.askReason({
      title: `Cierre blando ${period.periodStart} — ${period.periodEnd}`,
      message: 'El período deja de admitir operaciones de Caja, Cobros y Préstamos; los asientos manuales y de apertura sí entran.',
      confirmLabel: 'Cerrar en blando',
      reason: { label: 'Motivo', minLength: 3, maxLength: 500 }
    });
    if (!reason) return;
    this.overview.softClosePeriod(period, reason);
  }

  async softReopenPeriod(period: AccountingPeriod): Promise<void> {
    if (!this.overview.canClosePeriods) return;
    const reason = await this.confirmation.askReason({
      title: `Deshacer el cierre blando ${period.periodStart} — ${period.periodEnd}`,
      message: 'El período vuelve a admitir todas las operaciones.',
      confirmLabel: 'Deshacer',
      reason: { label: 'Motivo', minLength: 3, maxLength: 500 }
    });
    if (!reason) return;
    this.overview.softReopenPeriod(period, reason);
  }

  cancelClosePeriod(): void {
    this.closingPeriod = null;
  }

  /*
   * Cerrar un período contable congela sus asientos. Reabrirlo existe y deja
   * rastro, pero no es rutina: el aviso va antes, no después.
   */
  async submitClosePeriod(): Promise<void> {
    if (!this.overview.canClosePeriods) return;
    const period = this.closingPeriod;
    if (!period) return;
    const confirmado = await this.confirmation.ask({
      title: 'Confirmar cierre del período contable',
      message: 'Los asientos del período quedarán congelados.',
      detail: 'No se podrán registrar ni modificar asientos con fechas de ese '
        + 'período. Reabrirlo queda registrado en la auditoría.',
      confirmLabel: 'Cerrar período',
      tone: 'danger'
    });
    if (!confirmado) return;
    this.overview.closePeriod(period, this.closePeriodReason, () => {
      this.closingPeriod = null;
    });
  }

  // --- Reportes --------------------------------------------------------------

  unaccountedFrom = '';
  unaccountedTo = '';
  reportFrom = '';
  reportTo = '';
  reportGroupBy: 'BRANCH' | 'OPERATION_TYPE' | 'CURRENCY' = 'BRANCH';

  private loadUnaccountedDefaultRange(): void {
    const today = this.operationalContext.operationalDate();
    const monthAgo = shiftCalendarDate(today, -30);
    this.unaccountedFrom = monthAgo;
    this.unaccountedTo = today;
    this.overview.loadUnaccounted(monthAgo, today);
  }

  runUnaccountedReport(): void {
    if (!this.unaccountedFrom || !this.unaccountedTo) return;
    this.overview.loadUnaccounted(this.unaccountedFrom, this.unaccountedTo);
  }

  runReport(): void {
    if (!this.reportFrom || !this.reportTo) return;
    this.overview.loadReport(this.reportFrom, this.reportTo, this.reportGroupBy);
  }

  // --- Exportación -----------------------------------------------------------

  showExportDialog = false;
  exportForm = { branchId: '', format: 'CSV' as 'CSV' | 'JSON', from: '', to: '', currency: '' };

  openExportCreate(): void {
    if (!this.overview.canExport) return;
    this.exportForm = { branchId: '', format: 'CSV', from: '', to: '', currency: '' };
    this.overview.modalError = '';
    this.showExportDialog = true;
  }

  closeExportDialog(): void {
    this.showExportDialog = false;
  }

  submitExport(): void {
    if (!this.overview.canExport) return;
    this.overview.createExport(
      {
        branchId: this.exportForm.branchId || undefined,
        format: this.exportForm.format,
        from: this.exportForm.from,
        to: this.exportForm.to,
        currency: this.exportForm.currency || undefined
      },
      () => this.closeExportDialog()
    );
  }
}

import { LabelPipe } from '../../../shared/format/format.pipes';
import { MoneyPipe, MoneyAmountPipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, OnInit, inject } from '@angular/core';
import { OperationalContextService } from '../../../core/operational-context.service';
import { shiftCalendarDate } from '../../../shared/utils/calendar-date';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { IconComponent } from '../../../shared/ui/icon.component';
import {
  LucideBookOpen as BookOpen,
  LucideLandmark as Landmark,
  LucideCalendarClock as CalendarClock,
  LucideArrowLeftRight as ArrowLeftRight,
  LucideCircleAlert as CircleAlert,
  LucideFileDown as FileDown,
  LucideRefreshCw as RefreshCw,
  LucideShieldCheck as ShieldCheck,
  LucideX as X
} from '@lucide/angular';
import { AccountingOverviewFacade } from '../application/accounting-overview.facade';
import {
  ACCOUNTING_ENTRY_OPERATION_TYPES,
  ACCOUNTING_POSTING_OPERATION_TYPES,
  accountingAccountRoleLabel,
  accountingAccountTypeLabel,
  accountingOperationTypeLabel,
  accountingSourceTypeLabel
} from '../domain/accounting-page.logic';
import type {
  AccountingAccount,
  AccountingEntry,
  AccountingPeriod
} from '../models/accounting.models';
import { ACCOUNTING_ACCOUNT_ROLES } from '../models/accounting.models';

type AccountingTab = 'CUENTAS' | 'MAPEO' | 'PERIODOS' | 'LIBRO' | 'SIN_CONTABILIZAR' | 'CONTROL' | 'REPORTES';

import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ModuleWriteAccessDirective } from '../../../shared/ui/module-write-access.directive';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';

@Component({
  standalone: true,
  imports: [StatusBadgeComponent,  LabelPipe, MoneyPipe, MoneyAmountPipe,PageHeaderComponent, CommonModule, FormsModule, IconComponent, ModuleWriteAccessDirective],
  templateUrl: './accounting.page.html',
  styleUrls: ['./accounting.page.scss', './accounting-dialogs.scss']
})
export class AccountingPage implements OnInit {
  private readonly operationalContext = inject(OperationalContextService);
  readonly overview = inject(AccountingOverviewFacade);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly confirmation = inject(ConfirmationService);
  private readonly destroyRef = inject(DestroyRef);

  readonly icons = {
    BookOpen, Landmark, CalendarClock, ArrowLeftRight, CircleAlert, FileDown, RefreshCw, ShieldCheck, X
  };

  readonly postingOperationTypes = ACCOUNTING_POSTING_OPERATION_TYPES;
  readonly entryOperationTypes = ACCOUNTING_ENTRY_OPERATION_TYPES;

  activeTab: AccountingTab = 'CUENTAS';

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
    return ({
      OPEN: 'Abierto', CLOSING: 'En cierre', CLOSED: 'Cerrado', REOPENED: 'Reabierto'
    } as Record<string, string>)[status] ?? status;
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
      BANK_RECONCILIATION_NOT_AVAILABLE: 'Sin conciliación bancaria'
    } as Record<string, string>)[code] ?? code;
  }

  get loadingOverview(): boolean {
    return this.overview.loadingAccounts || this.overview.loadingMappings
      || this.overview.loadingPeriods || this.overview.loadingEntries
      || this.overview.loadingUnmapped || this.overview.loadingExports;
  }

  ngOnInit(): void {
    this.overview.load();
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

  // --- Catálogo de cuentas --------------------------------------------------

  showAccountDialog = false;
  editingAccount: AccountingAccount | null = null;
  accountForm = {
    code: '', name: '', accountType: 'ASSET', normalBalance: 'DEBIT',
    description: '', isActive: true
  };

  openAccountCreate(): void {
    if (!this.overview.canManageAccounts) return;
    this.editingAccount = null;
    this.accountForm = {
      code: '', name: '', accountType: 'ASSET', normalBalance: 'DEBIT',
      description: '', isActive: true
    };
    this.overview.modalError = '';
    this.showAccountDialog = true;
  }

  openAccountEdit(account: AccountingAccount): void {
    if (!this.overview.canManageAccounts) return;
    this.editingAccount = account;
    this.accountForm = {
      code: account.code, name: account.name, accountType: account.accountType,
      normalBalance: account.normalBalance, description: account.description ?? '',
      isActive: account.isActive
    };
    this.overview.modalError = '';
    this.showAccountDialog = true;
  }

  closeAccountDialog(): void {
    this.showAccountDialog = false;
  }

  submitAccount(): void {
    if (!this.overview.canManageAccounts) return;
    if (this.editingAccount) {
      this.overview.saveAccount(
        {
          name: this.accountForm.name,
          description: this.accountForm.description || undefined,
          isActive: this.accountForm.isActive
        },
        this.editingAccount.id,
        () => this.closeAccountDialog()
      );
    } else {
      this.overview.saveAccount(
        {
          code: this.accountForm.code,
          name: this.accountForm.name,
          accountType: this.accountForm.accountType,
          normalBalance: this.accountForm.normalBalance,
          description: this.accountForm.description || undefined
        },
        null,
        () => this.closeAccountDialog()
      );
    }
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
  get postableAccounts(): AccountingAccount[] {
    return this.overview.accounts.filter((account) => account.isActive);
  }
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
    if (!this.overview.canManagePeriods) return;
    this.closingPeriod = period;
    this.closePeriodReason = '';
    this.overview.modalError = '';
    // El backend decide si se puede cerrar: se muestra antes de pedir el motivo.
    this.overview.loadPreflight(period);
  }

  reopeningPeriod: AccountingPeriod | null = null;
  reopenPeriodReason = '';

  startReopenPeriod(period: AccountingPeriod): void {
    if (!this.overview.canManagePeriods) return;
    this.reopeningPeriod = period;
    this.reopenPeriodReason = '';
    this.overview.modalError = '';
  }

  cancelReopenPeriod(): void {
    this.reopeningPeriod = null;
  }

  submitReopenPeriod(): void {
    if (!this.overview.canManagePeriods || !this.reopeningPeriod) return;
    this.overview.reopenPeriod(this.reopeningPeriod, this.reopenPeriodReason, () => {
      this.reopeningPeriod = null;
    });
  }

  cancelClosePeriod(): void {
    this.closingPeriod = null;
  }

  /*
   * Cerrar un período contable congela sus asientos. Reabrirlo existe y deja
   * rastro, pero no es rutina: el aviso va antes, no después.
   */
  async submitClosePeriod(): Promise<void> {
    if (!this.overview.canManagePeriods) return;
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

  // --- Libro diario --------------------------------------------------------

  onEntryFilterChange(): void {
    this.overview.loadEntries();
  }

  openEntry(entry: AccountingEntry): void {
    this.overview.openEntryDetail(entry);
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

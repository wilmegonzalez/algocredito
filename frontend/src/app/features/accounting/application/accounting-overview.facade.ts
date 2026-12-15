import { Injectable, inject } from '@angular/core';
import { Subject, finalize } from 'rxjs';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountingApiService } from '../data-access/accounting-api.service';
import { OrganizationApiService } from '../../organization/data-access/organization-api.service';
import type { BranchSummary } from '../../../shared/models/branch-context.models';
import type {
  AccountingAccount,
  AccountingSettingsView,
  AccountingCashReconciliation,
  AccountingLoanReconciliation,
  AccountingPeriodPreflight,
  AccountingTrialBalance,
  AccountingEntry,
  AccountingEntryDetail,
  AccountingExportBatch,
  AccountingAccountRoleMapping,
  AccountingMapping,
  AccountingPeriod,
  AccountingReconciliation,
  AccountingReport,
  AccountingUnaccountedOperation,
  AccountingUnmappedOperation
} from '../models/accounting.models';

/**
 * Estado y acciones de toda la sección de Contabilidad. Sigue el mismo
 * patrón de facade única que Caja: las páginas y componentes leen señales
 * simples y disparan métodos, sin tocar HTTP directamente.
 */
@Injectable({ providedIn: 'root' })
export class AccountingOverviewFacade {
  private readonly api = inject(AccountingApiService);
  private readonly session = inject(SessionService);
  private readonly branchSelection = inject(BranchSelectionService);
  private readonly toast = inject(ToastService);
  private readonly browserFiles = inject(BrowserFileService);
  private readonly organizationApi = inject(OrganizationApiService);

  /** Sucursales visibles, para elegir por nombre (nunca por UUID escrito a mano). */
  branches: BranchSummary[] = [];

  loadBranches(): void {
    this.organizationApi.branchContext().subscribe({
      next: (context) => { this.branches = context.branches; this.notifyViewChange(); },
      error: () => { this.branches = []; }
    });
  }

  private readonly viewChanges = new Subject<void>();
  readonly viewChanges$ = this.viewChanges.asObservable();

  saving = false;
  modalError = '';

  get isOwner(): boolean {
    return this.session.session()?.isTenantOwner === true;
  }

  get canWriteAccounting(): boolean {
    return this.session.canWriteModule('accounting');
  }

  private may(permission: string): boolean {
    return this.isOwner || this.session.hasRolePermission(permission);
  }

  get mayManageSettings(): boolean { return this.may('accounting.settings.manage'); }
  get mayManageAccounts(): boolean { return this.may('accounting.accounts.manage'); }
  get mayManageMappings(): boolean { return this.may('accounting.mappings.manage'); }
  get mayManagePeriods(): boolean { return this.may('accounting.period.manage'); }
  get mayResolveUnmapped(): boolean { return this.may('accounting.unmapped.resolve'); }
  get mayExport(): boolean { return this.may('accounting.export'); }
  /** C-07: pagar una cuenta por pagar (también al registrar un gasto ya pagado) exige asentar. El backend lo exige. */
  get mayPayPayables(): boolean { return this.may('accounting.journal.post'); }

  get canManageSettings(): boolean {
    return this.canWriteAccounting && this.mayManageSettings;
  }

  get canManageAccounts(): boolean {
    return this.canWriteAccounting && this.mayManageAccounts;
  }

  get canManageMappings(): boolean {
    return this.canWriteAccounting && this.mayManageMappings;
  }

  get canManagePeriods(): boolean {
    return this.canWriteAccounting && this.mayManagePeriods;
  }

  /** Cerrar o reabrir afecta a toda la empresa. El backend lo exige; aquí solo se evita ofrecerlo. */
  private get hasCompanyScope(): boolean {
    return this.branchSelection.context()?.canViewAll !== false;
  }

  /** Quién cerró y por qué es de toda la empresa (C-12): sin ese alcance el backend no lo entrega. */
  get canSeePeriodDetails(): boolean {
    return this.hasCompanyScope;
  }

  get mayClosePeriods(): boolean {
    return this.mayManagePeriods && this.hasCompanyScope;
  }

  get canClosePeriods(): boolean {
    return this.canWriteAccounting && this.mayClosePeriods;
  }

  /** 144: reabrir un período cerrado es excepcional y tiene permiso propio. */
  get canReopenPeriods(): boolean {
    return this.canWriteAccounting && this.may('accounting.period.reopen') && this.hasCompanyScope;
  }

  get canResolveUnmapped(): boolean {
    return this.canWriteAccounting && this.mayResolveUnmapped;
  }

  get canExport(): boolean {
    return this.canWriteAccounting && this.mayExport;
  }

  // --- Catálogo de cuentas -------------------------------------------------

  accounts: AccountingAccount[] = [];
  loadingAccounts = false;
  accountsError = '';

  loadAccounts(): void {
    this.loadingAccounts = true;
    this.accountsError = '';
    this.api.accounts().pipe(finalize(() => {
      this.loadingAccounts = false;
      this.notifyViewChange();
    })).subscribe({
      next: (rows) => { this.accounts = rows; },
      error: (error: unknown) => {
        this.accountsError = apiErrorMessage(error, 'No fue posible cargar el catálogo de cuentas.');
      }
    });
  }

  saveAccount(
    body: Record<string, unknown>,
    accountId: string | null,
    onSuccess: () => void
  ): void {
    if (this.saving || !this.canManageAccounts) return;
    this.saving = true;
    this.modalError = '';
    const request = accountId
      ? this.api.updateAccount(accountId, body)
      : this.api.createAccount(body);
    request.pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.toast.success(accountId ? 'Cuenta actualizada.' : 'Cuenta creada.');
        this.loadAccounts();
        onSuccess();
      },
      error: (error: unknown) => {
        this.modalError = apiErrorMessage(error, 'No fue posible guardar la cuenta.');
      }
    });
  }

  deleteAccount(accountId: string, onSuccess: () => void): void {
    if (this.saving || !this.canManageAccounts) return;
    this.saving = true;
    this.modalError = '';
    this.api.deleteAccount(accountId).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.toast.success('Cuenta eliminada.');
        this.loadAccounts();
        onSuccess();
      },
      error: (error: unknown) => {
        this.modalError = apiErrorMessage(error, 'No fue posible eliminar la cuenta.');
      }
    });
  }

  // --- Configuración contable (138) -----------------------------------------

  settingsView: AccountingSettingsView | null = null;
  loadingSettings = false;
  settingsError = '';

  loadSettings(): void {
    this.loadingSettings = true;
    this.settingsError = '';
    this.api.settings().pipe(finalize(() => {
      this.loadingSettings = false;
      this.notifyViewChange();
    })).subscribe({
      next: (view) => { this.settingsView = view; },
      error: (error: unknown) => {
        this.settingsError = apiErrorMessage(error, 'No fue posible cargar la configuración contable.');
      }
    });
  }

  saveSettings(body: Record<string, unknown>, initialize: boolean, onSuccess: () => void): void {
    if (this.saving || !this.canManageSettings) return;
    this.saving = true;
    this.modalError = '';
    const request = initialize ? this.api.initializeSettings(body) : this.api.updateSettings(body);
    request.pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.toast.success(initialize ? 'Contabilidad inicializada.' : 'Configuración contable actualizada.');
        this.loadSettings();
        if (initialize) this.loadAccounts();
        onSuccess();
      },
      error: (error: unknown) => {
        this.modalError = apiErrorMessage(error, 'No fue posible guardar la configuración contable.');
      }
    });
  }

  // --- Períodos --------------------------------------------------------------

  periods: AccountingPeriod[] = [];
  loadingPeriods = false;
  periodsError = '';

  loadPeriods(): void {
    this.loadingPeriods = true;
    this.periodsError = '';
    this.api.periods().pipe(finalize(() => {
      this.loadingPeriods = false;
      this.notifyViewChange();
    })).subscribe({
      next: (rows) => { this.periods = rows; },
      error: (error: unknown) => {
        this.periodsError = apiErrorMessage(error, 'No fue posible cargar los períodos.');
      }
    });
  }

  closePeriod(period: AccountingPeriod, reason: string, onSuccess: () => void): void {
    if (this.saving || !this.canClosePeriods) return;
    this.saving = true;
    this.modalError = '';
    this.api.closePeriod(period.id, reason).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.toast.success('Período cerrado.');
        this.loadPeriods();
        onSuccess();
      },
      error: (error: unknown) => {
        this.modalError = apiErrorMessage(error, 'No fue posible cerrar el período.');
      }
    });
  }

  reopenPeriod(period: AccountingPeriod, reason: string, onSuccess: () => void): void {
    if (this.saving || !this.canReopenPeriods) return;
    this.saving = true;
    this.modalError = '';
    this.api.reopenPeriod(period.id, reason).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.toast.success('Período reabierto.');
        this.loadPeriods();
        onSuccess();
      },
      error: (error: unknown) => {
        this.modalError = apiErrorMessage(error, 'No fue posible reabrir el período.');
      }
    });
  }

  /** Cierre blando (139) y su reversa: el período no cambia de dueño ni de rastro. */
  softClosePeriod(period: AccountingPeriod, reason: string): void {
    this.periodTransition(this.api.softClosePeriod(period.id, reason), 'Período cerrado en blando.', 'No fue posible cerrar en blando el período.');
  }

  softReopenPeriod(period: AccountingPeriod, reason: string): void {
    this.periodTransition(this.api.softReopenPeriod(period.id, reason), 'Cierre blando deshecho.', 'No fue posible deshacer el cierre blando.');
  }

  private periodTransition(request: import('rxjs').Observable<unknown>, success: string, failure: string): void {
    if (this.saving || !this.canClosePeriods) return;
    this.saving = true;
    request.pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.toast.success(success);
        this.loadPeriods();
      },
      error: (error: unknown) => {
        this.periodsError = apiErrorMessage(error, failure);
      }
    });
  }

  // --- Preflight del cierre: lo calcula el backend ----------------------

  preflight: AccountingPeriodPreflight | null = null;
  loadingPreflight = false;

  loadPreflight(period: AccountingPeriod): void {
    this.loadingPreflight = true;
    this.preflight = null;
    this.api.periodPreflight(period.id).pipe(finalize(() => {
      this.loadingPreflight = false;
      this.notifyViewChange();
    })).subscribe({
      next: (result) => { this.preflight = result; },
      error: (error: unknown) => {
        this.modalError = apiErrorMessage(error, 'No fue posible comprobar el período.');
      }
    });
  }

  // --- Control contable: cobertura, cartera y caja ------------------------

  loanReconciliation: AccountingLoanReconciliation | null = null;
  cashReconciliation: AccountingCashReconciliation | null = null;
  trialBalance: AccountingTrialBalance | null = null;
  loadingControl = false;
  controlError = '';

  loadControl(from: string, to: string): void {
    this.loadingControl = true;
    this.controlError = '';
    let pending = 4;
    const done = () => {
      pending -= 1;
      if (pending === 0) {
        this.loadingControl = false;
        this.notifyViewChange();
      }
    };
    const fail = (error: unknown) => {
      this.controlError = apiErrorMessage(error, 'No fue posible cargar el control contable.');
      done();
    };
    this.api.unaccounted(from, to).subscribe({ next: (rows) => { this.unaccounted = rows; done(); }, error: fail });
    this.api.loanReconciliation().subscribe({ next: (result) => { this.loanReconciliation = result; done(); }, error: fail });
    this.api.cashReconciliation().subscribe({ next: (result) => { this.cashReconciliation = result; done(); }, error: fail });
    this.api.trialBalance({ from, to }).subscribe({ next: (result) => { this.trialBalance = result; done(); }, error: fail });
  }

  // --- Mapeo de operaciones ----------------------------------------------

  mappings: AccountingMapping[] = [];
  loadingMappings = false;
  mappingsError = '';

  loadMappings(): void {
    this.loadingMappings = true;
    this.mappingsError = '';
    this.api.mappings().pipe(finalize(() => {
      this.loadingMappings = false;
      this.notifyViewChange();
    })).subscribe({
      next: (rows) => { this.mappings = rows; },
      error: (error: unknown) => {
        this.mappingsError = apiErrorMessage(error, 'No fue posible cargar el mapeo contable.');
      }
    });
  }

  accountRoles: AccountingAccountRoleMapping[] = [];
  loadingRoles = false;
  rolesError = '';

  loadAccountRoles(): void {
    this.loadingRoles = true;
    this.rolesError = '';
    this.api.accountRoles().pipe(finalize(() => {
      this.loadingRoles = false;
      this.notifyViewChange();
    })).subscribe({
      next: (rows) => { this.accountRoles = rows; },
      error: (error: unknown) => {
        this.rolesError = apiErrorMessage(error, 'No fue posible cargar los roles de cuenta.');
      }
    });
  }

  saveAccountRole(body: Record<string, unknown>, onSuccess: () => void): void {
    if (this.saving || !this.canManageMappings) return;
    this.saving = true;
    this.modalError = '';
    this.api.saveAccountRole(body).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.toast.success('Rol de cuenta guardado.');
        this.loadAccountRoles();
        onSuccess();
      },
      error: (error: unknown) => {
        this.modalError = apiErrorMessage(error, 'No fue posible guardar el rol de cuenta.');
      }
    });
  }

  saveMapping(body: Record<string, unknown>, onSuccess: () => void): void {
    if (this.saving || !this.canManageMappings) return;
    this.saving = true;
    this.modalError = '';
    this.api.saveMapping(body).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.toast.success('Mapeo guardado.');
        this.loadMappings();
        onSuccess();
      },
      error: (error: unknown) => {
        this.modalError = apiErrorMessage(error, 'No fue posible guardar el mapeo.');
      }
    });
  }

  // --- Libro diario -----------------------------------------------------

  entries: AccountingEntry[] = [];
  loadingEntries = false;
  entriesError = '';
  entryOperationTypeFilter = '';
  entryStatusFilter = '';

  entryDetail: AccountingEntryDetail | null = null;
  loadingEntryDetail = false;

  loadEntries(): void {
    this.loadingEntries = true;
    this.entriesError = '';
    this.api.entries({
      operationType: this.entryOperationTypeFilter || undefined,
      status: this.entryStatusFilter || undefined
    }).pipe(finalize(() => {
      this.loadingEntries = false;
      this.notifyViewChange();
    })).subscribe({
      next: (rows) => { this.entries = rows; },
      error: (error: unknown) => {
        this.entriesError = apiErrorMessage(error, 'No fue posible cargar el libro diario.');
      }
    });
  }

  openEntryDetail(entry: AccountingEntry): void {
    this.loadingEntryDetail = true;
    this.entryDetail = null;
    this.api.entry(entry.id).pipe(finalize(() => {
      this.loadingEntryDetail = false;
      this.notifyViewChange();
    })).subscribe({
      next: (detail) => { this.entryDetail = detail; },
      error: (error: unknown) => {
        this.entriesError = apiErrorMessage(error, 'No fue posible cargar el asiento.');
      }
    });
  }

  closeEntryDetail(): void {
    this.entryDetail = null;
    this.notifyViewChange();
  }

  // --- Operaciones sin cuenta configurada ---------------------------------

  unmapped: AccountingUnmappedOperation[] = [];
  loadingUnmapped = false;
  unmappedError = '';

  loadUnmapped(): void {
    this.loadingUnmapped = true;
    this.unmappedError = '';
    this.api.unmapped({ status: 'PENDING' }).pipe(finalize(() => {
      this.loadingUnmapped = false;
      this.notifyViewChange();
    })).subscribe({
      next: (rows) => { this.unmapped = rows; },
      error: (error: unknown) => {
        this.unmappedError = apiErrorMessage(
          error, 'No fue posible cargar las operaciones sin cuenta configurada.'
        );
      }
    });
  }

  resolveUnmapped(row: AccountingUnmappedOperation): void {
    if (this.saving || !this.canResolveUnmapped) return;
    this.saving = true;
    this.api.resolveUnmapped(row.id).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.toast.success('Operación reprocesada y contabilizada.');
        this.loadUnmapped();
        this.loadEntries();
      },
      error: (error: unknown) => {
        this.unmappedError = apiErrorMessage(
          error,
          'Todavía no hay una cuenta configurada para esta combinación; configura el mapeo primero.'
        );
      }
    });
  }

  // --- Reportes: sin contabilizar, conciliación, resumen -------------------

  unaccounted: AccountingUnaccountedOperation[] = [];
  loadingUnaccounted = false;

  loadUnaccounted(from: string, to: string): void {
    this.loadingUnaccounted = true;
    this.api.unaccounted(from, to).pipe(finalize(() => {
      this.loadingUnaccounted = false;
      this.notifyViewChange();
    })).subscribe({
      next: (rows) => { this.unaccounted = rows; },
      error: (error: unknown) => {
        this.toast.error(apiErrorMessage(error, 'No fue posible generar el reporte.'));
      }
    });
  }

  reconciliation: AccountingReconciliation | null = null;
  loadingReconciliation = false;

  loadReconciliation(branchId: string, currency: string): void {
    this.loadingReconciliation = true;
    this.api.reconciliation(branchId, currency).pipe(finalize(() => {
      this.loadingReconciliation = false;
      this.notifyViewChange();
    })).subscribe({
      next: (result) => { this.reconciliation = result; },
      error: (error: unknown) => {
        this.toast.error(apiErrorMessage(error, 'No fue posible conciliar Caja con contabilidad.'));
      }
    });
  }

  report: AccountingReport | null = null;
  loadingReport = false;

  loadReport(from: string, to: string, groupBy: 'BRANCH' | 'OPERATION_TYPE' | 'CURRENCY'): void {
    this.loadingReport = true;
    this.api.report({ from, to, groupBy }).pipe(finalize(() => {
      this.loadingReport = false;
      this.notifyViewChange();
    })).subscribe({
      next: (result) => { this.report = result; },
      error: (error: unknown) => {
        this.toast.error(apiErrorMessage(error, 'No fue posible generar el resumen.'));
      }
    });
  }

  // --- Exportación hacia sistemas contables externos ----------------------

  exportBatches: AccountingExportBatch[] = [];
  loadingExports = false;

  loadExports(): void {
    this.loadingExports = true;
    this.api.exports().pipe(finalize(() => {
      this.loadingExports = false;
      this.notifyViewChange();
    })).subscribe({
      next: (rows) => { this.exportBatches = rows; },
      error: (error: unknown) => {
        this.toast.error(apiErrorMessage(error, 'No fue posible cargar las exportaciones.'));
      }
    });
  }

  createExport(body: Record<string, unknown>, onSuccess: () => void): void {
    if (this.saving || !this.canExport) return;
    this.saving = true;
    this.modalError = '';
    this.api.createExport(body).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.toast.success('Lote de exportación generado.');
        this.loadExports();
        onSuccess();
      },
      error: (error: unknown) => {
        this.modalError = apiErrorMessage(error, 'No hay asientos pendientes de exportar en ese rango.');
      }
    });
  }

  downloadExport(batch: AccountingExportBatch): void {
    this.api.downloadExport(batch.id).subscribe({
      next: (blob) => {
        this.browserFiles.download(
          blob, `contabilidad-${batch.fromDate}-${batch.toDate}.csv`
        );
      },
      error: (error: unknown) => {
        this.toast.error(apiErrorMessage(error, 'No fue posible descargar la exportación.'));
      }
    });
  }

  // --- Orquestación --------------------------------------------------------

  notifyViewChange(): void {
    this.viewChanges.next();
  }

  load(): void {
    this.loadBranches();
    this.loadSettings();
    this.loadAccounts();
    this.loadPeriods();
    this.loadMappings();
    this.loadAccountRoles();
    this.loadEntries();
    this.loadUnmapped();
    if (this.canExport) this.loadExports();
  }
}

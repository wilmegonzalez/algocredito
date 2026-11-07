import { CommonModule } from '@angular/common';
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ConfirmationService } from '../../../core/confirmation.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { MoneyPipe } from '../../../shared/format/format.pipes';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { AccountingOverviewFacade } from '../application/accounting-overview.facade';
import { AccountingApiService } from '../data-access/accounting-api.service';
import { AccountingCloseApiService } from '../data-access/accounting-close-api.service';
import {
  ADOPTION_LINE_LABELS, ADOPTION_STATUS_LABELS, HEALTH_LABELS, SEVERITY_LABELS, STRATEGY_LABELS, SUPPORT_KIND_LABELS,
  lastEndedFiscalYear, orderedChecks, severityTone, sideTotal
} from '../domain/accounting-close.logic';
import type {
  AccountingHealth, AdoptionStrategy, AdoptionsOverview, EntryAudit, IntegrityReport, ReconciliationDashboard,
  RetentionOverview, YearClosePreview, YearEndOverview
} from '../models/accounting-close.models';

type Section = 'CONTROL' | 'CIERRE' | 'ADOPCION' | 'AUDITORIA' | 'RETENCION';

/**
 * Cierre y control contable (144): salud y tablero de conciliación, cierre
 * anual, adopción de la contabilidad en una empresa con historia, auditoría
 * de asientos con su soporte documental y política de conservación. La
 * pantalla solo muestra y pide: cada regla la decide la base.
 */
@Component({
  selector: 'app-accounting-close',
  standalone: true,
  imports: [CommonModule, FormsModule, MoneyPipe],
  templateUrl: './accounting-close.component.html',
  styleUrls: ['../pages/accounting.page.scss', './fiscal-layer.component.scss', './accounting-close.component.scss']
})
export class AccountingCloseComponent {
  private readonly api = inject(AccountingCloseApiService);
  private readonly accounting = inject(AccountingApiService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly confirmation = inject(ConfirmationService);
  readonly overview = inject(AccountingOverviewFacade);

  readonly severityLabels = SEVERITY_LABELS;
  readonly strategyLabels = STRATEGY_LABELS;
  readonly adoptionStatusLabels = ADOPTION_STATUS_LABELS;
  readonly lineLabels = ADOPTION_LINE_LABELS;
  readonly healthLabels = HEALTH_LABELS;
  readonly supportKinds = Object.entries(SUPPORT_KIND_LABELS);
  readonly supportLabel = (kind: string) => SUPPORT_KIND_LABELS[kind] ?? kind;
  readonly tone = severityTone;
  readonly sideTotal = sideTotal;

  readonly section = signal<Section>('CONTROL');
  readonly busy = signal(false);
  readonly error = signal('');
  readonly health = signal<AccountingHealth | null>(null);
  readonly dashboard = signal<ReconciliationDashboard | null>(null);
  readonly yearEnd = signal<YearEndOverview | null>(null);
  readonly preview = signal<YearClosePreview | null>(null);
  readonly adoptions = signal<AdoptionsOverview | null>(null);
  readonly integrityReport = signal<IntegrityReport | null>(null);
  readonly audit = signal<EntryAudit | null>(null);
  readonly retention = signal<RetentionOverview | null>(null);

  fiscalYear = 0;
  settingsForm = { resultAccountId: '', retainedEarningsAccountId: '' };
  adoptionForm = {
    strategy: 'OPENING_BALANCE_DATE' as AdoptionStrategy, cutoverDate: '', openingOffsetAccountId: '', notes: '',
    bankBalances: [] as Array<{ bankAccountId: string; balance: string; evidence: string }>,
    manualLines: [] as Array<{ accountId: string; branchId: string; direction: 'DEBIT' | 'CREDIT'; amount: string; evidence: string }>
  };
  entryId = '';
  supportForm = { kind: 'RECEIPT', reference: '', description: '', contentSha256: '' };
  retentionForm = { retentionYears: 10, legalBasis: '' };

  readonly checks = computed(() => {
    const report = this.integrityReport();
    return report ? orderedChecks(report.checks, report.strategy) : [];
  });

  private may(permission: string): boolean {
    return this.overview.canWriteAccounting && (this.overview.isOwner || this.session.hasRolePermission(permission));
  }
  get canRunReconciliation(): boolean { return this.may('accounting.period.manage'); }
  get canCloseYear(): boolean { return this.may('accounting.year_close'); }
  get canPrepareAdoption(): boolean { return this.may('accounting.adoption.prepare'); }
  get canApproveAdoption(): boolean { return this.may('accounting.adoption.approve'); }
  get canAddSupport(): boolean { return this.may('accounting.journal.create'); }
  get canManageRetention(): boolean { return this.may('accounting.retention.manage'); }
  get currentUserId(): string | undefined { return this.session.session()?.user?.id; }

  /** Hojas de patrimonio activas: las únicas que reciben el resultado o la apertura. */
  get equityAccounts() {
    return this.overview.accounts.filter((account) => account.isActive && account.allowsPosting
      && account.accountType === 'EQUITY' && !account.controlledBy);
  }
  /** Saldos declarados: cuentas de balance que ningún subledger controla. */
  get balanceAccounts() {
    return this.overview.accounts.filter((account) => account.isActive && account.allowsPosting && !account.controlledBy
      && ['ASSET', 'LIABILITY', 'EQUITY'].includes(account.accountType));
  }
  accountLabel(accountId: string | null | undefined): string {
    const account = this.overview.accounts.find((item) => item.id === accountId);
    return account ? `${account.code} · ${account.name}` : (accountId ?? '');
  }
  branchLabel(branchId: string): string {
    return this.overview.branches.find((branch) => branch.id === branchId)?.name ?? branchId;
  }

  /** Todo lo de esta pantalla es de la empresa entera: el backend lo niega con acceso limitado. */
  private readonly branchSelection = inject(BranchSelectionService);
  get hasCompanyScope(): boolean {
    return this.branchSelection.context()?.canViewAll !== false;
  }

  // Al abrir por URL el contexto aún no ha llegado: se espera a conocerlo para no pedir lo que se negará.
  private started = false;
  constructor() {
    effect(() => {
      if (this.started || !this.branchSelection.context()?.canViewAll) return;
      this.started = true;
      untracked(() => this.setSection('CONTROL'));
    });
  }

  setSection(section: Section): void {
    this.section.set(section);
    this.error.set('');
    if (section === 'CONTROL') {
      this.api.health().subscribe({ next: (value) => this.health.set(value), error: (error) => this.fail(error) });
      this.api.latestReconciliation().subscribe({
        next: (run) => this.dashboard.set(run ? { asOf: run.asOf, status: run.status, sections: run.summary.sections, runAt: run.runAt } : null),
        error: (error) => this.fail(error)
      });
    }
    if (section === 'CIERRE') this.loadYearEnd();
    if (section === 'ADOPCION') this.loadAdoptions();
    if (section === 'RETENCION') this.loadRetention();
  }

  private fail(error: unknown): void {
    this.busy.set(false);
    this.error.set(apiErrorMessage(error, 'La contabilidad rechazó la operación.'));
  }
  private done(message: string, reload: () => void) {
    return () => { this.busy.set(false); this.toast.success(message); reload(); };
  }

  // --- Control ------------------------------------------------------------------
  runReconciliation(): void {
    if (!this.canRunReconciliation) return;
    this.busy.set(true);
    this.api.runReconciliation().subscribe({
      next: (value) => { this.busy.set(false); this.dashboard.set(value); this.api.health().subscribe((health) => this.health.set(health)); },
      error: (error) => this.fail(error)
    });
  }

  // --- Cierre anual -------------------------------------------------------------
  loadYearEnd(): void {
    this.api.yearEnd().subscribe({
      next: (value) => {
        this.yearEnd.set(value);
        this.settingsForm = { resultAccountId: value.settings?.resultAccountId ?? '', retainedEarningsAccountId: value.settings?.retainedEarningsAccountId ?? '' };
        if (!this.fiscalYear) this.fiscalYear = lastEndedFiscalYear(value.today, value.fiscalYearStartMonth);
        this.loadPreview();
      },
      error: (error) => this.fail(error)
    });
  }
  loadPreview(): void {
    if (!this.fiscalYear) return;
    this.api.previewYearClose(this.fiscalYear).subscribe({ next: (value) => this.preview.set(value), error: (error) => this.fail(error) });
  }
  saveSettings(): void {
    if (!this.canCloseYear) return;
    this.busy.set(true);
    this.api.saveYearEndSettings(this.settingsForm).subscribe({
      next: this.done('Cuentas de cierre guardadas.', () => this.loadYearEnd()), error: (error) => this.fail(error)
    });
  }
  async closeYear(): Promise<void> {
    const plan = this.preview();
    if (!this.canCloseYear || !plan?.canClose) return;
    const reason = await this.confirmation.askReason({
      title: `Cerrar el ejercicio ${plan.fiscalYear}`,
      message: 'Ingresos y gastos pasan a resultado del ejercicio el último día y el resultado se traslada a resultados acumulados el primer día del siguiente. Desde entonces el ejercicio no admite asientos ni hechos nuevos.',
      summary: [
        { label: 'Ingresos', value: plan.incomeTotal }, { label: 'Gastos', value: plan.expenseTotal },
        { label: 'Resultado', value: plan.result }
      ],
      confirmLabel: 'Cerrar ejercicio',
      reason: { label: 'Motivo o acta de aprobación', minLength: 10, maxLength: 1000 }
    });
    if (!reason) return;
    this.busy.set(true);
    this.api.closeYear(plan.fiscalYear, reason).subscribe({
      next: this.done(`Ejercicio ${plan.fiscalYear} cerrado.`, () => this.loadYearEnd()), error: (error) => this.fail(error)
    });
  }
  async reverseClose(id: string, fiscalYear: number): Promise<void> {
    if (!this.canCloseYear) return;
    const reason = await this.confirmation.askReason({
      title: `Revertir el cierre de ${fiscalYear}`,
      message: 'Los asientos de cierre y traslado se reversan con enlace; nada se borra. El período final debe estar abierto o en cierre blando.',
      confirmLabel: 'Revertir cierre',
      reason: { label: 'Motivo', minLength: 10, maxLength: 1000 }
    });
    if (!reason) return;
    this.busy.set(true);
    this.api.reverseYearClose(id, reason).subscribe({
      next: this.done('Cierre revertido.', () => this.loadYearEnd()), error: (error) => this.fail(error)
    });
  }

  // --- Adopción -----------------------------------------------------------------
  loadAdoptions(): void {
    this.api.adoptions().subscribe({
      next: (value) => {
        this.adoptions.set(value);
        if (!this.adoptionForm.cutoverDate) this.adoptionForm.cutoverDate = value.today;
      },
      error: (error) => this.fail(error)
    });
    // Cada banco activo declara su saldo de extracto al corte, con evidencia.
    this.accounting.bankAccounts().subscribe({
      next: (banks) => {
        const known = new Map(this.adoptionForm.bankBalances.map((row) => [row.bankAccountId, row]));
        this.bankNames = new Map(banks.map((bank) => [bank.id, bank.name]));
        this.adoptionForm.bankBalances = banks.filter((bank) => bank.isActive)
          .map((bank) => known.get(bank.id) ?? { bankAccountId: bank.id, balance: '', evidence: '' });
      },
      error: () => undefined
    });
  }
  bankNames = new Map<string, string>();
  checkIntegrity(): void {
    this.busy.set(true);
    this.api.integrity({ strategy: this.adoptionForm.strategy, cutoverDate: this.adoptionForm.cutoverDate }).subscribe({
      next: (value) => { this.busy.set(false); this.integrityReport.set(value); },
      error: (error) => this.fail(error)
    });
  }
  addManualLine(): void {
    this.adoptionForm.manualLines.push({ accountId: '', branchId: this.overview.branches[0]?.id ?? '', direction: 'DEBIT', amount: '', evidence: '' });
  }
  removeManualLine(index: number): void {
    this.adoptionForm.manualLines.splice(index, 1);
  }
  prepareAdoption(): void {
    if (!this.canPrepareAdoption) return;
    const opening = this.adoptionForm.strategy === 'OPENING_BALANCE_DATE';
    this.busy.set(true);
    this.api.prepareAdoption({
      strategy: this.adoptionForm.strategy, cutoverDate: this.adoptionForm.cutoverDate, notes: this.adoptionForm.notes || undefined,
      ...(opening ? {
        openingOffsetAccountId: this.adoptionForm.openingOffsetAccountId,
        bankBalances: this.adoptionForm.bankBalances, manualLines: this.adoptionForm.manualLines
      } : {})
    }).subscribe({ next: this.done('Adopción preparada: la aprueba otra persona.', () => this.loadAdoptions()), error: (error) => this.fail(error) });
  }
  approveAdoption(id: string): void {
    if (!this.canApproveAdoption) return;
    this.busy.set(true);
    this.api.approveAdoption(id).subscribe({ next: this.done('Adopción aprobada.', () => this.loadAdoptions()), error: (error) => this.fail(error) });
  }
  replayAdoption(id: string): void {
    if (!this.canApproveAdoption) return;
    this.busy.set(true);
    this.api.replayAdoption(id).subscribe({ next: this.done('Lote de reconstrucción ejecutado.', () => this.loadAdoptions()), error: (error) => this.fail(error) });
  }
  async cancelAdoption(id: string): Promise<void> {
    if (!this.canPrepareAdoption) return;
    const reason = await this.confirmation.askReason({
      title: 'Anular la adopción', message: 'La adopción en borrador se anula con su motivo; nada se asienta.',
      confirmLabel: 'Anular', reason: { label: 'Motivo', minLength: 10, maxLength: 1000 }
    });
    if (!reason) return;
    this.busy.set(true);
    this.api.cancelAdoption(id, reason).subscribe({ next: this.done('Adopción anulada.', () => this.loadAdoptions()), error: (error) => this.fail(error) });
  }

  // --- Auditoría ----------------------------------------------------------------
  loadAudit(): void {
    const id = this.entryId.trim();
    if (!id) return;
    this.api.entryAudit(id).subscribe({ next: (value) => { this.error.set(''); this.audit.set(value); }, error: (error) => this.fail(error) });
  }
  addSupport(): void {
    const entry = this.audit()?.entry;
    if (!this.canAddSupport || !entry) return;
    this.busy.set(true);
    this.api.addSupport(entry.id, { ...this.supportForm, contentSha256: this.supportForm.contentSha256 || undefined }).subscribe({
      next: this.done('Soporte añadido.', () => { this.supportForm = { kind: 'RECEIPT', reference: '', description: '', contentSha256: '' }; this.loadAudit(); }),
      error: (error) => this.fail(error)
    });
  }

  // --- Retención ----------------------------------------------------------------
  loadRetention(): void {
    this.api.retention().subscribe({
      next: (value) => { this.retention.set(value); this.retentionForm = { retentionYears: value.policy.retentionYears, legalBasis: value.policy.legalBasis }; },
      error: (error) => this.fail(error)
    });
  }
  saveRetention(): void {
    if (!this.canManageRetention) return;
    this.busy.set(true);
    this.api.saveRetention(this.retentionForm).subscribe({
      next: this.done('Política de conservación guardada.', () => this.loadRetention()), error: (error) => this.fail(error)
    });
  }
}

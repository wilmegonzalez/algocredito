import { CommonModule } from '@angular/common';
import { Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideArrowLeft as ArrowLeft, LucidePlus as Plus, LucideTrash2 as Trash2 } from '@lucide/angular';
import { ConfirmationService } from '../../../core/confirmation.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { MoneyPipe } from '../../../shared/format/format.pipes';
import { IconComponent } from '../../../shared/ui/icon.component';
import { ModuleWriteAccessDirective } from '../../../shared/ui/module-write-access.directive';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountingOverviewFacade } from '../application/accounting-overview.facade';
import { AccountingApiService } from '../data-access/accounting-api.service';
import { accountingOperationTypeLabel } from '../domain/accounting-page.logic';
import {
  accrualMethodLabel,
  adjustmentKindLabel,
  chargeCategoryLabel,
  feeTreatmentLabel,
  portfolioComponentLabel,
  recognitionBasisLabel
} from '../domain/accounting-ledger.logic';
import {
  FEE_TREATMENTS,
  PRODUCT_CHARGE_CATEGORIES,
  type FeeTreatment,
  type LoanAccountingRun,
  type LoanChargeOff,
  type LoanPolicyView,
  type PortfolioComponent,
  type PortfolioLoanDetail,
  type PortfolioReconciliation,
  type PortfolioReconciliationLoanRow,
  type ProductChargeCategory
} from '../models/accounting.models';

type Section = 'CONCILIACION' | 'EJECUCIONES' | 'CASTIGOS' | 'POLITICAS';

/**
 * Cartera integrada con el mayor (140). La cartera operacional sigue siendo
 * la autoridad de lo que se debe; aquí se ve cómo la refleja el mayor, qué
 * falta devengar, qué está reconocido sin asentar y qué no se explica, préstamo
 * por préstamo y hasta la línea del asiento. También las políticas de la
 * empresa (sin reglas regulatorias por defecto), el devengo y la provisión por
 * lote, y los castigos con maker-checker.
 */
@Component({
  selector: 'app-portfolio-accounting',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent, StatusBadgeComponent, MoneyPipe, ModuleWriteAccessDirective],
  templateUrl: './portfolio-accounting.component.html',
  styleUrls: ['../pages/accounting.page.scss', './accounting-books.component.scss', './portfolio-accounting.component.scss']
})
export class PortfolioAccountingComponent implements OnInit {
  private readonly api = inject(AccountingApiService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly confirmation = inject(ConfirmationService);
  readonly overview = inject(AccountingOverviewFacade);

  readonly icons = { ArrowLeft, Plus, Trash2 };
  readonly componentLabel = portfolioComponentLabel;
  readonly kindLabel = adjustmentKindLabel;
  readonly treatmentLabel = feeTreatmentLabel;
  readonly categoryLabel = chargeCategoryLabel;
  readonly basisLabel = recognitionBasisLabel;
  readonly methodLabel = accrualMethodLabel;
  readonly operationLabel = accountingOperationTypeLabel;
  readonly categories = PRODUCT_CHARGE_CATEGORIES;
  readonly treatments = FEE_TREATMENTS;

  readonly section = signal<Section>('CONCILIACION');
  readonly error = signal('');
  readonly loading = signal(false);

  readonly summary = signal<PortfolioReconciliation | null>(null);
  readonly selectedComponent = signal<PortfolioComponent | null>(null);
  readonly loanRows = signal<PortfolioReconciliationLoanRow[]>([]);
  readonly loanDetail = signal<PortfolioLoanDetail | null>(null);

  readonly runs = signal<LoanAccountingRun[]>([]);
  readonly chargeOffs = signal<LoanChargeOff[]>([]);
  readonly policyView = signal<LoanPolicyView | null>(null);

  policyForm = {
    recognitionBasis: 'ACCRUAL' as 'ACCRUAL' | 'CASH',
    interestAccrualMethod: 'DAILY' as 'DAILY' | 'DUE_DATE',
    accrualSuspensionDays: '' as string | number,
    feeTreatments: {} as Record<ProductChargeCategory, FeeTreatment>,
    changeReason: ''
  };
  creditLossForm = {
    exposureBase: 'PRINCIPAL' as 'PRINCIPAL' | 'PRINCIPAL_AND_ACCRUED',
    buckets: [{ minDaysPastDue: 0, ratePercent: 0 }] as Array<{ minDaysPastDue: number; ratePercent: number }>,
    changeReason: ''
  };

  private may(permission: string): boolean {
    return this.overview.isOwner || this.session.hasRolePermission(permission);
  }

  get canRunAccrual(): boolean { return this.overview.canWriteAccounting && this.may('accounting.accrual.run'); }
  get canProvision(): boolean { return this.overview.canWriteAccounting && this.may('accounting.provision.manage'); }
  get canRequestChargeOff(): boolean { return this.overview.canWriteAccounting && this.may('accounting.charge_off.request'); }
  get canApproveChargeOff(): boolean { return this.overview.canWriteAccounting && this.may('accounting.charge_off.approve'); }
  get canManagePolicy(): boolean { return this.overview.canManageSettings; }
  get userId(): string | undefined { return this.session.session()?.user.id; }

  ngOnInit(): void {
    this.loadSummary();
  }

  setSection(section: Section): void {
    this.section.set(section);
    this.error.set('');
    if (section === 'CONCILIACION') this.loadSummary();
    if (section === 'EJECUCIONES') this.loadRuns();
    if (section === 'CASTIGOS') this.loadChargeOffs();
    if (section === 'POLITICAS') this.loadPolicy();
  }

  private fail(message: string) {
    return (error: unknown) => {
      this.loading.set(false);
      this.error.set(apiErrorMessage(error, message));
    };
  }

  // --- Conciliación -----------------------------------------------------------------

  loadSummary(): void {
    this.loading.set(true);
    this.loanDetail.set(null);
    this.api.portfolioReconciliation().subscribe({
      next: (summary) => { this.summary.set(summary); this.loading.set(false); },
      error: this.fail('No fue posible conciliar la cartera con el mayor.')
    });
  }

  openComponent(component: PortfolioComponent): void {
    this.selectedComponent.set(component);
    this.loanDetail.set(null);
    this.loading.set(true);
    this.api.portfolioReconciliationLoans(component).subscribe({
      next: (result) => { this.loanRows.set(result.rows); this.loading.set(false); },
      error: this.fail('No fue posible listar los préstamos con diferencia.')
    });
  }

  openLoan(loanId: string): void {
    this.loading.set(true);
    this.api.portfolioReconciliationLoan(loanId).subscribe({
      next: (detail) => { this.loanDetail.set(detail); this.loading.set(false); },
      error: this.fail('No fue posible abrir el préstamo.')
    });
  }

  closeLoan(): void {
    this.loanDetail.set(null);
  }

  /** Por qué no cuadra, en palabras. */
  explanation(row: { pendingAccrual: string; unposted: string; unexplained: string }): string {
    const parts: string[] = [];
    if (+row.pendingAccrual) parts.push('falta devengar');
    if (+row.unposted) parts.push('reconocido sin asentar');
    if (+row.unexplained) parts.push('sin explicar');
    return parts.join(' · ') || 'cuadra';
  }

  syncLoan(loanId: string): void {
    if (!this.canRunAccrual) return;
    this.api.syncLoan(loanId).subscribe({
      next: () => { this.toast.success('Préstamo llevado a hoy.'); this.openLoan(loanId); },
      error: this.fail('No fue posible recalcular el préstamo.')
    });
  }

  async requestChargeOff(loanId: string, loanNumber: string): Promise<void> {
    if (!this.canRequestChargeOff) return;
    const reason = await this.confirmation.askReason({
      title: `Solicitar castigo del préstamo ${loanNumber}`,
      message: 'Otra persona con permiso lo aplica o lo rechaza. Aplicado, la cartera sale del mayor contra la provisión y la pérdida.',
      confirmLabel: 'Solicitar', tone: 'danger',
      reason: { label: 'Motivo', minLength: 3, maxLength: 1000 }
    });
    if (!reason) return;
    this.api.requestChargeOff(loanId, reason).subscribe({
      next: () => { this.toast.success('Castigo solicitado.'); this.openLoan(loanId); },
      error: this.fail('No fue posible solicitar el castigo.')
    });
  }

  // --- Ejecuciones --------------------------------------------------------------------

  loadRuns(): void {
    this.loading.set(true);
    this.api.loanAccountingRuns().subscribe({
      next: (runs) => { this.runs.set(runs); this.loading.set(false); },
      error: this.fail('No fue posible cargar las ejecuciones.')
    });
  }

  startRun(kind: 'ACCRUAL' | 'PROVISION'): void {
    const request = kind === 'ACCRUAL' ? this.api.startAccrualRun() : this.api.startProvisionRun();
    request.subscribe({
      next: () => {
        this.toast.success(kind === 'ACCRUAL' ? 'Devengo en cola: se procesa préstamo por préstamo.' : 'Provisión en cola.');
        this.loadRuns();
      },
      error: this.fail('No fue posible iniciar la ejecución.')
    });
  }

  // --- Castigos --------------------------------------------------------------------------

  loadChargeOffs(): void {
    this.loading.set(true);
    this.api.chargeOffs().subscribe({
      next: (rows) => { this.chargeOffs.set(rows); this.loading.set(false); },
      error: this.fail('No fue posible cargar los castigos.')
    });
  }

  async decide(chargeOff: LoanChargeOff, approve: boolean): Promise<void> {
    if (!this.canApproveChargeOff || chargeOff.requestedByUserId === this.userId) return;
    const reason = await this.confirmation.askReason({
      title: `${approve ? 'Aplicar' : 'Rechazar'} castigo del préstamo ${chargeOff.loanNumber}`,
      message: approve
        ? 'Se asienta la baja de la cartera y de lo reconocido por cobrar, primero contra la provisión y el resto contra la pérdida.'
        : 'La solicitud queda rechazada con su motivo.',
      confirmLabel: approve ? 'Aplicar castigo' : 'Rechazar', tone: approve ? 'danger' : 'primary',
      reason: { label: 'Motivo de la decisión', minLength: 3, maxLength: 1000 }
    });
    if (!reason) return;
    const request = approve ? this.api.approveChargeOff(chargeOff.id, reason) : this.api.rejectChargeOff(chargeOff.id, reason);
    request.subscribe({
      next: () => { this.toast.success(approve ? 'Castigo aplicado.' : 'Castigo rechazado.'); this.loadChargeOffs(); },
      error: this.fail('No fue posible decidir el castigo.')
    });
  }

  // --- Políticas ---------------------------------------------------------------------------

  loadPolicy(): void {
    this.loading.set(true);
    this.api.loanPolicy().subscribe({
      next: (view) => {
        this.policyView.set(view);
        this.policyForm = {
          recognitionBasis: view.policy.recognitionBasis,
          interestAccrualMethod: view.policy.interestAccrualMethod,
          accrualSuspensionDays: view.policy.accrualSuspensionDays ?? '',
          feeTreatments: { ...view.policy.feeTreatments },
          changeReason: ''
        };
        this.creditLossForm = {
          exposureBase: view.creditLoss?.exposureBase ?? 'PRINCIPAL',
          buckets: view.creditLoss?.buckets.map((bucket) => ({ minDaysPastDue: bucket.minDaysPastDue, ratePercent: Number(bucket.ratePercent) }))
            ?? [{ minDaysPastDue: 0, ratePercent: 0 }],
          changeReason: ''
        };
        this.loading.set(false);
      },
      error: this.fail('No fue posible cargar las políticas.')
    });
  }

  savePolicy(): void {
    if (!this.canManagePolicy) return;
    const days = String(this.policyForm.accrualSuspensionDays).trim();
    this.api.saveLoanPolicy({
      recognitionBasis: this.policyForm.recognitionBasis,
      interestAccrualMethod: this.policyForm.interestAccrualMethod,
      accrualSuspensionDays: days ? Number(days) : null,
      feeTreatments: PRODUCT_CHARGE_CATEGORIES.map((category) => ({ category, treatment: this.policyForm.feeTreatments[category] })),
      changeReason: this.policyForm.changeReason
    }).subscribe({
      next: () => { this.toast.success('Política publicada: rige desde ahora.'); this.loadPolicy(); },
      error: this.fail('No fue posible publicar la política.')
    });
  }

  addBucket(): void {
    const last = this.creditLossForm.buckets.at(-1);
    this.creditLossForm.buckets = [...this.creditLossForm.buckets, { minDaysPastDue: (last?.minDaysPastDue ?? 0) + 30, ratePercent: 0 }];
  }

  removeBucket(index: number): void {
    if (this.creditLossForm.buckets.length <= 1) return;
    this.creditLossForm.buckets = this.creditLossForm.buckets.filter((_, position) => position !== index);
  }

  saveCreditLoss(): void {
    if (!this.canProvision) return;
    this.api.saveCreditLossPolicy({
      exposureBase: this.creditLossForm.exposureBase,
      buckets: this.creditLossForm.buckets.map((bucket) => ({
        minDaysPastDue: Number(bucket.minDaysPastDue), ratePercent: Number(bucket.ratePercent)
      })),
      changeReason: this.creditLossForm.changeReason
    }).subscribe({
      next: () => { this.toast.success('Política de provisión publicada.'); this.loadPolicy(); },
      error: this.fail('No fue posible publicar la política de provisión.')
    });
  }
}

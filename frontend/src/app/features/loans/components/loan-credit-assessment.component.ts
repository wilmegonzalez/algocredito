import { ChangeDetectorRef, Component, DestroyRef, Input, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { SessionService } from '../../../core/session.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { AppDatePipe, MoneyPipe, QuantityPipe } from '../../../shared/format/format.pipes';
import { AccessibleTablesDirective } from '../../../shared/ui/accessible-tables.directive';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { frequencyLabel } from '../../../shared/utils/ui-language';
import { LoansApiService } from '../data-access/loans-api.service';
import { assessMonthlyEntries, compareMonthlyCapacity, peakScheduledMonth } from '../domain/loan-credit-assessment';
import type { MonthlyEntry, MonthlyEntryKind } from '../domain/loan-credit-assessment';
import { loanApiErrorMessage } from '../domain/loans-page.logic';
import type { CreditAssessmentDraft } from '../models/credit-assessment.models';
import type { LoanClientOption, LoansPage, LoanSimulation } from '../models/loans.models';

@Component({
  selector: 'app-loan-credit-assessment',
  standalone: true,
  imports: [FormsModule, RouterLink, AppDatePipe, MoneyPipe, QuantityPipe, AccessibleTablesDirective, StatusBadgeComponent],
  host: {
    '(input)': '$event.stopPropagation()',
    '(change)': '$event.stopPropagation()',
    '(keydown.enter)': 'preventImplicitSubmit($event)'
  },
  templateUrl: './loan-credit-assessment.component.html',
  styleUrl: './loan-credit-assessment.component.scss'
})
export class LoanCreditAssessmentComponent {
  @Input({ required: true }) client!: LoanClientOption;
  @Input() currency = '';
  @Input() initial: CreditAssessmentDraft | null = null;
  @Input() inExpedient = false;
  @Input() firstPaymentDate = '';
  @Input() set simulation(value: LoanSimulation | null) {
    this.currentSimulation = value;
    this.peak = value ? peakScheduledMonth(value.schedule) : null;
  }

  private readonly loans = inject(LoansApiService);
  private readonly session = inject(SessionService);
  private readonly files = inject(BrowserFileService);
  private readonly destroy = inject(DestroyRef);
  private readonly cdr = inject(ChangeDetectorRef);
  private nextEntry = 0;

  protected currentSimulation: LoanSimulation | null = null;
  protected peak: ReturnType<typeof peakScheduledMonth> = null;
  protected entries: MonthlyEntry[] = [];
  protected report = assessMonthlyEntries([]);
  protected reviewDate = '';
  protected sources = '';
  protected observations = '';
  protected obligations: LoansPage | null = null;
  protected loading = false;
  protected loadError = '';
  protected readonly kinds = { income: 'Ingreso', expenses: 'Gasto', obligations: 'Obligación' };
  protected readonly fieldOptions = { standalone: true };
  protected readonly rowLimit = 24;

  ngOnInit(): void {
    if (this.initial) {
      this.reviewDate = this.initial.reviewDate ?? '';
      this.sources = this.initial.sources;
      this.observations = this.initial.observations;
      this.entries = this.initial.entries.map(row => ({ ...row, id: ++this.nextEntry }));
      this.updateTotals();
      if (this.entries.length) return;
    }
    this.addEntry('income');
    this.addEntry('expenses');
    this.addEntry();
  }

  draft(): CreditAssessmentDraft {
    return {
      entries: this.entries.map(({ kind, currency, amount }) => ({ kind, currency, amount })),
      reviewDate: this.reviewDate || null, sources: this.sources.trim(), observations: this.observations.trim()
    };
  }

  protected preventImplicitSubmit(event: Event): void {
    if (event.target instanceof HTMLInputElement) event.preventDefault();
  }

  protected get canViewLoans(): boolean {
    return this.session.hasPermission('loans.view');
  }

  protected get comparisonBlock(): string {
    if (!this.currentSimulation || !this.peak) return 'Calcula una simulación para comparar la cuota con la disponibilidad.';
    if (this.report.incomplete || !this.report.currencies.some(row => row.currency === this.currentSimulation?.currency)) {
      return 'Completa ingresos, gastos y obligaciones por moneda e incluye la moneda del préstamo. Registra 0 si confirmaste que no aplica.';
    }
    if (!this.reviewDate || !this.sources.trim()) return 'Indica la fecha de revisión y las fuentes consultadas.';
    if (this.reviewDate !== this.currentSimulation.operationalDate) return 'Verifica los datos para la fecha operativa de la simulación antes de comparar.';
    if (this.firstPaymentDate !== this.currentSimulation.firstPaymentDate) {
      return 'La comparación requiere que la primera cuota de la solicitud coincida con la del cronograma simulado.';
    }
    return '';
  }

  protected get comparison() {
    if (this.comparisonBlock || !this.currentSimulation || !this.peak) return null;
    return compareMonthlyCapacity(
      this.report.currencies.find(row => row.currency === this.currentSimulation?.currency), this.peak.amount
    );
  }

  protected addEntry(kind: MonthlyEntryKind = 'obligations'): void {
    if (this.entries.length >= this.rowLimit) return;
    this.entries = [...this.entries, { id: ++this.nextEntry, kind, currency: this.currentSimulation?.currency ?? this.currency, amount: null }];
    this.updateTotals();
  }

  protected removeEntry(entry: MonthlyEntry): void {
    this.entries = this.entries.filter(row => row.id !== entry.id);
    this.updateTotals();
  }

  protected updateTotals(): void {
    this.report = assessMonthlyEntries(this.entries);
  }

  protected loadLoans(page = 1): void {
    if (!this.canViewLoans || this.loading) return;
    this.loading = true;
    this.loadError = '';
    this.loans.clientLoans(this.client.id, '', page, 5).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: result => {
        this.obligations = result;
        this.loading = false;
        this.cdr.markForCheck();
      },
      error: error => {
        this.loadError = loanApiErrorMessage(error, 'No pudimos consultar los préstamos visibles.');
        this.loading = false;
        this.cdr.markForCheck();
      }
    });
  }

  protected downloadReview(): void {
    const simulation = this.currentSimulation;
    const comparison = this.comparison;
    if (!simulation || !comparison || !this.peak) return;
    const amount = (value: number | null, currency: string) => value === null ? 'Sin dato' : currency + ' ' + value.toFixed(2);
    const ratio = (value: number | null) => value === null ? 'Sin ingreso positivo' : value.toFixed(2) + ' %';
    const lines = [
      'Evaluación de capacidad de pago',
      'Solicitante ' + this.client.firstName + ' ' + this.client.lastName + ' (' + this.client.id + ')',
      'Revisión ' + this.reviewDate,
      'Fuentes declaradas · ' + this.sources.trim(),
      '',
      'Importes mensuales declarados por el evaluador',
      ...this.entries.map(row => this.kinds[row.kind] + ' · ' + amount(row.amount, row.currency.trim().toUpperCase())),
      ...this.report.currencies.map(row => 'Disponible (ingresos − gastos − obligaciones) · ' + amount(row.available, row.currency)),
      '',
      'Simulación · ' + simulation.product.name,
      amount(simulation.principal, simulation.currency) + ' · ' + simulation.annualInterestRate + ' % anual · '
        + simulation.installmentCount + ' cuotas · ' + frequencyLabel(simulation.frequency),
      'Primera cuota simulada · ' + simulation.firstPaymentDate,
      'Mayor suma de cuotas por mes del cronograma · ' + this.peak.month + ' · ' + amount(this.peak.amount, simulation.currency),
      'Disponible después de las cuotas de ese mes · ' + amount(comparison.remaining, simulation.currency),
      'Cuotas propuestas del mes / ingresos · ' + ratio(comparison.proposedRatio),
      '(Obligaciones declaradas + cuotas del mes) / ingresos · ' + ratio(comparison.combinedRatio),
      'Cada moneda se analiza por separado. La información declarada y la simulación apoyan la revisión del evaluador.',
      '',
      'Observaciones · ' + (this.observations.trim() || 'Sin observaciones')
    ];
    this.files.download(new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' }), 'evaluacion-crediticia.txt');
  }
}

import { AmountInputDirective } from '../../../shared/ui/amount-input.directive';
import { ChangeDetectorRef, Component, DestroyRef, Input, OnChanges, type SimpleChanges, inject } from '@angular/core';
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
import { ClientIncomeApi, incomeFrequencies, type ClientIncome } from '../../../core/http/client-income-api.service';
import type { CreditAssessmentDraft } from '../models/credit-assessment.models';
import type { LoanClientOption, LoansPage, LoanSimulation } from '../models/loans.models';
import { clientDisplayName, ClientNamePipe } from '../../../shared/format/client-name';

@Component({
  selector: 'app-loan-credit-assessment',
  standalone: true,
  imports: [AmountInputDirective, ClientNamePipe, FormsModule, RouterLink, AppDatePipe, MoneyPipe, QuantityPipe, AccessibleTablesDirective, StatusBadgeComponent],
  host: {
    '(input)': '$event.stopPropagation()',
    '(change)': '$event.stopPropagation()',
    '(keydown.enter)': 'preventImplicitSubmit($event)'
  },
  templateUrl: './loan-credit-assessment.component.html',
  styleUrl: './loan-credit-assessment.component.scss'
})
export class LoanCreditAssessmentComponent implements OnChanges {
  @Input({ required: true }) client!: LoanClientOption;
  @Input() currency = '';
  @Input() initial: CreditAssessmentDraft | null = null;
  @Input() inExpedient = false;
  @Input() firstPaymentDate = '';
  @Input() set simulation(value: LoanSimulation | null) {
    this.currentSimulation = value;
    this.peak = value ? peakScheduledMonth(value.schedule) : null;
  }

  private readonly incomeApi = inject(ClientIncomeApi);
  private readonly loans = inject(LoansApiService);
  private readonly session = inject(SessionService);
  private readonly files = inject(BrowserFileService);
  private readonly destroy = inject(DestroyRef);
  private readonly cdr = inject(ChangeDetectorRef);
  private nextEntry = 0;
  private incomeRequest = 0;
  protected readonly incomeFrequencies = incomeFrequencies;
  protected profileIncome: ClientIncome | null = null;
  protected incomeState: 'legacy' | 'loading' | 'ready' | 'error' | 'forbidden' = 'legacy';

  protected get managesSalaryFromProfile(): boolean { return this.incomeState !== 'legacy'; }

  get canSaveDraft(): boolean { return this.incomeState !== 'loading' && this.incomeState !== 'error'; }

  ngOnChanges(changes: SimpleChanges): void {
    if (!changes['client'] || changes['client'].previousValue?.id === this.client.id) return;
    if (!changes['client'].firstChange) {
      this.entries = [];
      this.obligations = null;
      this.addEntry('expenses');
      this.addEntry();
    }
    this.refreshIncome();
  }

  protected refreshIncome(): void {
    const request = ++this.incomeRequest;
    this.profileIncome = null;
    if (this.client.partyType === 'COMPANY') {
      this.incomeState = 'legacy';
    } else {
      this.incomeState = 'loading';
      this.incomeApi.income(this.client.id, 'assessment').pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: result => {
          if (request !== this.incomeRequest) return;
          this.incomeState = !result.available ? 'legacy' : result.canRead ? 'ready' : 'forbidden';
          this.profileIncome = result.current;
          if (!result.available && !this.entries.some(entry => entry.kind === 'income')) {
            this.entries = [{ id: ++this.nextEntry, kind: 'income', currency: this.currentSimulation?.currency ?? this.currency, amount: null }, ...this.entries];
          }
          this.updateTotals();
          this.cdr.markForCheck();
        },
        error: () => {
          if (request !== this.incomeRequest) return;
          this.incomeState = 'error';
          this.updateTotals();
          this.cdr.markForCheck();
        }
      });
    }
    this.updateTotals();
  }

  protected get editableEntries(): MonthlyEntry[] {
    return this.managesSalaryFromProfile ? this.entries.filter(row => row.kind !== 'income') : this.entries;
  }

  private get evaluationEntries(): MonthlyEntry[] {
    const salary = this.profileIncome;
    if (!salary?.monthlyAmount || !salary.currency) return this.editableEntries;
    return [{ id: 0, kind: 'income', currency: salary.currency, amount: Number(salary.monthlyAmount) }, ...this.editableEntries];
  }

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
  protected get rowLimit(): number { return this.managesSalaryFromProfile ? 23 : 24; }

  ngOnInit(): void {
    if (this.initial) {
      this.reviewDate = this.initial.reviewDate ?? '';
      this.sources = this.initial.sources;
      this.observations = this.initial.observations;
      this.entries = this.initial.entries.map(row => ({ ...row, id: ++this.nextEntry }));
      this.updateTotals();
      if (this.entries.length) return;
    }
    if (!this.managesSalaryFromProfile && !this.entries.length) this.addEntry('income');
    this.addEntry('expenses');
    this.addEntry();
  }

  draft(): CreditAssessmentDraft {
    return {
      entries: this.editableEntries.map(({ kind, currency, amount }) => ({ kind, currency, amount })),
      ...(this.incomeState === 'ready'
        ? { profileIncomeRef: { clientId: this.client.id, version: this.profileIncome?.version ?? null } } : {}),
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
    if (this.editableEntries.length >= this.rowLimit) return;
    this.entries = [...this.entries, { id: ++this.nextEntry, kind, currency: this.currentSimulation?.currency ?? this.currency, amount: null }];
    this.updateTotals();
  }

  protected removeEntry(entry: MonthlyEntry): void {
    this.entries = this.entries.filter(row => row.id !== entry.id);
    this.updateTotals();
  }

  protected updateTotals(): void {
    this.report = assessMonthlyEntries(this.evaluationEntries);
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
      'Solicitante ' + clientDisplayName(this.client) + ' (' + this.client.id + ')',
      'Revisión ' + this.reviewDate,
      'Fuentes declaradas · ' + this.sources.trim(),
      '',
      'Importes mensuales de la evaluación',
      ...this.evaluationEntries.map(row => this.kinds[row.kind] + ' · ' + amount(row.amount, row.currency.trim().toUpperCase())),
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

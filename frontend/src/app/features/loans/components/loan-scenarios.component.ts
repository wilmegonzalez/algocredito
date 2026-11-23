import { Component, Input } from '@angular/core';
import { AccessibleTablesDirective } from '../../../shared/ui/accessible-tables.directive';
import { MoneyPipe } from '../../../shared/format/format.pipes';
import { frequencyLabel } from '../../../shared/utils/ui-language';
import { peakScheduledMonth } from '../domain/loan-credit-assessment';
import type { LoanSimulation } from '../models/loans.models';

type SavedScenario = Omit<LoanSimulation, 'schedule' | 'charges'> & { peak: ReturnType<typeof peakScheduledMonth> };

@Component({
  selector: 'app-loan-scenarios',
  standalone: true,
  imports: [MoneyPipe, AccessibleTablesDirective],
  templateUrl: './loan-scenarios.component.html',
  styleUrl: './loan-scenarios.component.scss'
})
export class LoanScenariosComponent {
  @Input() simulation: LoanSimulation | null = null;
  @Input() loading = false;
  @Input() error = '';
  @Input() firstPaymentDate = '';

  readonly frequency = frequencyLabel;
  readonly maximumScenarios = 3;
  saved: SavedScenario[] = [];
  selectedIndex = 0;

  recordedSelection() {
    const captures = this.saved.length ? this.saved : this.simulation ? [this.simulation] : [];
    const scenarios = captures.flatMap(item => item.assessmentCapture ? [{ capture: item.assessmentCapture }] : []);
    return { scenarios, selectedScenario: scenarios.length ? Math.min(this.selectedIndex, scenarios.length - 1) : null };
  }

  get alreadySaved(): boolean {
    const current = this.simulation;
    return !!current && this.saved.some(item =>
      item.product.id === current.product.id && item.principal === current.principal
      && item.annualInterestRate === current.annualInterestRate && item.frequency === current.frequency
      && item.installmentCount === current.installmentCount && item.firstPaymentDate === current.firstPaymentDate
      && item.summary.totalPayable === current.summary.totalPayable && item.currency === current.currency
    );
  }

  addScenario(): void {
    if (this.simulation && !this.loading && !this.alreadySaved && this.saved.length < this.maximumScenarios) {
      const { schedule, charges: _charges, ...scenario } = this.simulation;
      this.saved = [...this.saved, { ...scenario, peak: peakScheduledMonth(schedule) }];
    }
  }

  removeScenario(index: number): void {
    this.saved = this.saved.filter((_, position) => position !== index);
    if (index < this.selectedIndex) this.selectedIndex--;
    if (this.selectedIndex >= this.saved.length) this.selectedIndex = 0;
  }
}

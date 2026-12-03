import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, Input, inject, type OnChanges } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule, NgForm } from '@angular/forms';
import { finalize } from 'rxjs';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { LoansApiService } from '../../loans/data-access/loans-api.service';
import type { LoanProduct } from '../../loans/models/loans.models';
import { BusinessLendingApiService } from '../data-access/business-lending-api.service';
import {
  COMPARISON_LABELS, READINESS_LABELS, READINESS_STATUS_LABELS,
  type BusinessLendingReadiness, type FinancialAnalysesView, type FinancialPeriodInput, type DebtInput, type CashFlowInput
} from '../models/business-lending.models';

const emptyPeriod = (): FinancialPeriodInput => ({ label: '', endDate: '', months: 12, audited: false, revenue: '', costOfSales: '',
  operatingExpenses: '', depreciation: '0', interestExpense: '0', taxes: '0', currentAssets: '', currentLiabilities: '',
  totalAssets: '', totalLiabilities: '', equity: '' });
const emptyDebt = (): DebtInput => ({ creditor: '', balance: '', monthlyPayment: '', maturityDate: null });
const emptyCashFlow = (): CashFlowInput => ({ label: '', endDate: '', months: 12, kind: 'HISTORICAL', operating: '', investing: '0', financing: '0' });

/**
 * K4-A · Financiamiento de una empresa en Cliente 360°: qué falta para financiarla y su análisis financiero.
 * Solo prepara: el préstamo a empresas sigue bloqueado y la pantalla lo dice.
 */
@Component({
  selector: 'app-client-business-financing',
  standalone: true,
  imports: [CommonModule, FormsModule, ApiErrorComponent],
  templateUrl: './client-business-financing.component.html',
  styleUrl: './client-business-financing.component.scss'
})
export class ClientBusinessFinancingComponent implements OnChanges {
  @Input({ required: true }) clientId = '';
  @Input() readOnly = false;
  private readonly api = inject(BusinessLendingApiService);
  private readonly loansApi = inject(LoansApiService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  readonly labels = READINESS_LABELS;
  readonly statusLabels = READINESS_STATUS_LABELS;
  readonly comparisonLabels = COMPARISON_LABELS;
  readonly canViewProducts = this.session.hasPermission('loan-products.view');
  products: LoanProduct[] = [];
  query = { productId: '', amount: '', currency: 'DOP', termMonths: null as number | null };
  readiness: BusinessLendingReadiness | null = null;
  analyses: FinancialAnalysesView | null = null;
  loading = false;
  checking = false;
  error = '';
  preparing = false;
  saving = false;
  saveError: unknown = null;
  draft = { currency: 'DOP', reason: '', periods: [emptyPeriod()], debts: [] as DebtInput[], cashFlows: [] as CashFlowInput[],
    withProposal: false, proposal: { amount: '', termMonths: 12, estimatedMonthlyPayment: '' } };
  private draftKey = '';

  ngOnChanges(): void {
    if (!this.clientId) return;
    if (this.canViewProducts) {
      this.loansApi.loanProducts().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({ next: (items) => { this.products = items; this.cdr.markForCheck(); } });
    }
    this.load();
  }

  load(): void {
    this.loading = true;
    this.error = '';
    this.api.analyses(this.clientId).pipe(takeUntilDestroyed(this.destroyRef), finalize(() => { this.loading = false; this.cdr.markForCheck(); }))
      .subscribe({ next: (view) => { this.analyses = view; }, error: () => { this.error = 'No pudimos consultar el análisis financiero.'; } });
    this.check();
  }

  check(): void {
    this.checking = true;
    this.api.readiness(this.clientId, { productId: this.query.productId || undefined, amount: this.query.amount.trim() || undefined,
      currency: this.query.currency.trim().toUpperCase() || undefined, termMonths: this.query.termMonths ?? undefined })
      .pipe(takeUntilDestroyed(this.destroyRef), finalize(() => { this.checking = false; this.cdr.markForCheck(); }))
      .subscribe({ next: (r) => { this.readiness = r; }, error: () => { this.error = 'No pudimos comprobar los requisitos.'; } });
  }

  get latest() { return this.analyses?.versions[0] ?? null; }
  get latestPeriod() { return this.latest?.indicators.periods.at(-1) ?? null; }
  percent(value: string | null): string { return value === null ? '—' : `${(Number(value) * 100).toFixed(2)} %`; }
  times(value: string | null): string { return value === null ? '—' : `${Number(value).toFixed(2)} ×`; }
  tone(status: string): string { return status === 'PASS' ? 'ok' : status === 'FAIL' ? 'fail' : status === 'WARN' ? 'warn' : 'muted'; }

  startPreparation(): void {
    const latest = this.latest;
    this.draft = latest
      ? { currency: latest.currency, reason: '', periods: latest.periods.map((p) => ({ ...p })), debts: latest.debts.map((d) => ({ ...d })),
          cashFlows: latest.cashFlows.map((c) => ({ ...c })), withProposal: !!latest.proposal,
          proposal: latest.proposal ? { ...latest.proposal } : { amount: '', termMonths: 12, estimatedMonthlyPayment: '' } }
      : { currency: 'DOP', reason: '', periods: [emptyPeriod()], debts: [], cashFlows: [], withProposal: false,
          proposal: { amount: '', termMonths: 12, estimatedMonthlyPayment: '' } };
    this.draftKey = crypto.randomUUID();
    this.saveError = null;
    this.preparing = true;
  }
  addPeriod(): void { if (this.draft.periods.length < 10) this.draft.periods.push(emptyPeriod()); }
  addDebt(): void { if (this.draft.debts.length < 50) this.draft.debts.push(emptyDebt()); }
  addCashFlow(): void { if (this.draft.cashFlows.length < 10) this.draft.cashFlows.push(emptyCashFlow()); }
  remove<T>(list: T[], index: number): void { list.splice(index, 1); }

  submit(form: NgForm): void {
    if (form.invalid || this.saving || !this.analyses) { form.control.markAllAsTouched(); return; }
    this.saving = true;
    this.saveError = null;
    const clean = (v: string) => v.trim().replace(/,/g, '');
    this.api.prepareAnalysis(this.clientId, {
      expectedVersion: this.analyses.latestVersion, idempotencyKey: this.draftKey, currency: this.draft.currency.trim().toUpperCase(),
      periods: this.draft.periods.map((p) => ({ ...p, revenue: clean(p.revenue), costOfSales: clean(p.costOfSales),
        operatingExpenses: clean(p.operatingExpenses), depreciation: clean(p.depreciation), interestExpense: clean(p.interestExpense),
        taxes: clean(p.taxes), currentAssets: clean(p.currentAssets), currentLiabilities: clean(p.currentLiabilities),
        totalAssets: clean(p.totalAssets), totalLiabilities: clean(p.totalLiabilities), equity: clean(p.equity), months: Number(p.months) })),
      cashFlows: this.draft.cashFlows.map((c) => ({ ...c, operating: clean(c.operating), investing: clean(c.investing),
        financing: clean(c.financing), months: Number(c.months) })),
      debts: this.draft.debts.map((d) => ({ creditor: d.creditor.trim(), balance: clean(d.balance), monthlyPayment: clean(d.monthlyPayment),
        maturityDate: d.maturityDate || null })),
      proposal: this.draft.withProposal ? { amount: clean(this.draft.proposal.amount), termMonths: Number(this.draft.proposal.termMonths),
        estimatedMonthlyPayment: clean(this.draft.proposal.estimatedMonthlyPayment) } : null,
      documentIds: [], reason: this.draft.reason.trim()
    }).pipe(finalize(() => { this.saving = false; this.cdr.markForCheck(); })).subscribe({
      next: () => { this.preparing = false; this.toast.success('Análisis financiero registrado.'); this.load(); },
      error: (error) => { this.saveError = error; }
    });
  }
}

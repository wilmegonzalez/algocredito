import { AppDatePipe } from '../../../shared/format/format.pipes';
import { CurrencyNamePipe } from '../../../shared/format/format.pipes';
import { percent } from '../../../shared/format/number-format';
import { CommonModule } from '@angular/common';
import {
  ChangeDetectorRef,
  Component,
  inject,
  OnInit
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import {
  LucideChartNoAxesCombined as Chart,
  LucideCircleAlert as CircleAlert,
  LucideInfo as Info,
  LucideLandmark as Landmark,
  LucideRefreshCw as RefreshCw,
  LucideScale as Scale,
  LucideTrendingUp as TrendingUp
} from '@lucide/angular';
import { finalize, forkJoin } from 'rxjs';
import { formatMoney } from '../../../shared/utils/currency';
import { IconComponent } from '../../../shared/ui/icon.component';
import type {
  PortfolioRateFilters,
  PortfolioRateHistory,
  PortfolioRateOptions,
  PortfolioRateSummary
} from '../models/portfolio.models';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { statusLabel } from '../../../shared/utils/ui-language';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { PortfolioApiService } from '../data-access/portfolio-api.service';

import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { DISBURSED_LOAN_STATUSES } from '../../../shared/utils/loan-status';

@Component({
  standalone: true,
  imports: [AppDatePipe,  CurrencyNamePipe,PageHeaderComponent, CommonModule, FormsModule, RouterLink, IconComponent],
  templateUrl: './portfolio-rates.page.html',
  styleUrl: './portfolio-rates.page.scss'
})
export class PortfolioRatesPage implements OnInit {
  private readonly portfolioApi = inject(PortfolioApiService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  readonly icons = { Chart, CircleAlert, Info, Landmark, RefreshCw, Scale, TrendingUp };
  readonly statusLabel = statusLabel;
  readonly loanStatuses = DISBURSED_LOAN_STATUSES;

  options: PortfolioRateOptions | null = null;
  summary: PortfolioRateSummary | null = null;
  history: PortfolioRateHistory | null = null;
  loading = true;
  snapshotting = false;
  error = '';
  filters: PortfolioRateFilters = this.defaultFilters();

  get canManage(): boolean {
    return this.session.canWriteModule('portfolio')
      && this.session.hasPermission('organization.manage');
  }
  get weightingLabel(): string {
    return this.filters.weightingBasis === 'OUTSTANDING_PRINCIPAL'
      ? 'Saldo de capital pendiente'
      : 'Monto originalmente desembolsado';
  }

  ngOnInit(): void {
    this.loadOptions();
  }

  private defaultFilters(): PortfolioRateFilters {
    return {
      weightingBasis: 'OUTSTANDING_PRINCIPAL',
      includePaid: false,
      currency: '',
      productId: '',
      collectorId: '',
      status: '',
      riskLevel: '',
      agingBucketCode: '',
      guaranteeType: '',
      disbursedFrom: '',
      disbursedTo: '',
      branchId: '',
      segmentId: ''
    };
  }

  loadOptions(): void {
    this.loading = true;
    this.portfolioApi.portfolioRateOptions().subscribe({
      next: (options) => {
        this.options = options;
        this.loadAnalysis();
      },
      error: (error) => {
        this.loading = false;
        this.error = apiErrorMessage(error, 'No pudimos cargar los filtros de cartera.');
        this.cdr.detectChanges();
      }
    });
  }

  loadAnalysis(): void {
    this.loading = true;
    this.error = '';
    forkJoin({
      summary: this.portfolioApi.portfolioRateSummary(this.filters),
      history: this.portfolioApi.portfolioRateHistory(this.filters, 12)
    }).pipe(finalize(() => {
      this.loading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: ({ summary, history }) => {
        this.summary = summary;
        this.history = history;
      },
      error: (error) => {
        this.summary = null;
        this.history = null;
        this.error = apiErrorMessage(error, 'Ocurrió un error inesperado al calcular las tasas.');
      }
    });
  }

  weightingChanged(): void {
    if (this.filters.weightingBasis === 'OUTSTANDING_PRINCIPAL') {
      this.filters.includePaid = false;
    }
  }

  reset(): void {
    this.filters = this.defaultFilters();
    this.loadAnalysis();
  }

  captureSnapshot(): void {
    if (!this.canManage) return;
    this.snapshotting = true;
    this.portfolioApi.createPortfolioRateSnapshot().pipe(finalize(() => {
      this.snapshotting = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (result) => {
        this.toast.success(result.created
          ? `Corte creado con ${result.loanCount} préstamos.`
          : 'El corte de hoy ya existía; no se duplicó.');
        this.loadAnalysis();
      },
      error: (error) => this.toast.error(
        apiErrorMessage(error, 'No pudimos crear el corte de tasas.')
      )
    });
  }

  percent(value: number): string {
    // Una tasa ponderada de cartera se compara entre productos, y dos
    // decimales no bastan para distinguir 18.25 de 18.2537.
    return percent(value, 4);
  }
  money(value: number, currency: string): string {
    return formatMoney(value, currency);
  }
  methodLabel(value: string): string {
    return value === 'FLAT_INTEREST' ? 'Interés plano' : 'Amortización francesa';
  }
  basisLabel(value: string): string {
    return ({
      NOMINAL_ANNUAL: 'Nominal anual',
      EFFECTIVE_ANNUAL: 'Efectiva anual',
      FLAT_ANNUAL: 'Plana anual'
    } as Record<string, string>)[value] ?? value;
  }
  periodicityLabel(value: string): string {
    return value === 'ANNUAL' ? 'Anual' : value;
  }
  dayCountLabel(value: string): string {
    return ({
      ACTUAL_365: 'Base 365 días',
      ACTUAL_360: 'Base 360 días',
      THIRTY_360: 'Base 30/360'
    } as Record<string, string>)[value] ?? value;
  }
  guaranteeLabel(value: string): string {
    return value === 'PERSONAL_GUARANTOR'
      ? 'Garante personal'
      : value.replaceAll('_', ' ').toLocaleLowerCase('es');
  }
  exclusionLabel(value: string): string {
    return ({
      NOT_DISBURSED: 'Sin desembolso confirmado',
      STATUS_NOT_ELIGIBLE: 'Estado no elegible',
      SUPERSEDED_LOAN: 'Sustituido por refinanciamiento',
      PAID_EXCLUDED: 'Préstamo pagado',
      VARIABLE_RATE_NOT_SUPPORTED: 'Tasa variable sin fijación comparable',
      RATE_PERIOD_NOT_COMPARABLE: 'Periodicidad no comparable',
      RATE_BASIS_NOT_COMPARABLE: 'Base de tasa no comparable',
      CALCULATION_METHOD_NOT_COMPARABLE: 'Método de cálculo no comparable',
      ZERO_WEIGHT: 'Saldo ponderador en cero'
    } as Record<string, string>)[value] ?? 'No comparable';
  }
}

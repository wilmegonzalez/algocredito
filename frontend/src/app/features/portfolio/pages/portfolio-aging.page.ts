import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { QuantityPipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import {
  REASON_MIN_LENGTH
} from '../../../shared/utils/reason';
import {
  ChangeDetectorRef,
  Component,
  DestroyRef,
  inject,
  OnInit
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  LucideChartNoAxesCombined as Chart,
  LucideChevronLeft as ChevronLeft,
  LucideChevronRight as ChevronRight,
  LucideCircleAlert as CircleAlert,
  LucideLandmark as Landmark,
  LucideRefreshCw as RefreshCw,
  LucideSave as Save,
  LucideSettings2 as Settings2,
  LucideTrendingDown as TrendingDown,
  LucideUsers as Users,
  LucideX as X
} from '@lucide/angular';
import {
  catchError,
  debounceTime,
  distinctUntilChanged,
  finalize,
  forkJoin,
  of,
  Subject,
  switchMap
} from 'rxjs';
import { formatMoney } from '../../../shared/utils/currency';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { Branch } from '../../organization/models/organization.models';
import type { LoanProduct } from '../../loans/models/loans.models';
import type {
  PortfolioAgingBucket,
  PortfolioAgingHistory,
  PortfolioAgingLoan,
  PortfolioAgingMetric,
  PortfolioAgingSummary
} from '../models/portfolio.models';
import type { TeamMember } from '../../security/models/security.models';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { LoansApiService } from '../../loans/data-access/loans-api.service';
import { OrganizationApiService } from '../../organization/data-access/organization-api.service';
import { PortfolioApiService } from '../data-access/portfolio-api.service';
import { SecurityApiService } from '../../security/data-access/security-api.service';
import {
  createEditablePortfolioBuckets,
  createPortfolioAgingFilters
} from '../domain/portfolio-aging.factories';
import {
  activePortfolioCollectors,
  latestPortfolioAgingMigrations,
  latestPortfolioAgingRecovery,
  latestPortfolioAgingSeries,
  portfolioAgingBucketMetrics,
  portfolioAgingCurrencies,
  portfolioAgingCurrencyTotals,
  portfolioAgingLoansQuery
} from '../domain/portfolio-aging.mappers';
import {
  normalizePortfolioAgingBuckets,
  normalizeSelectedPortfolioCurrency,
  portfolioCollectionStatusLabel
} from '../domain/portfolio-aging.normalizers';
import { isPortfolioSettingsReasonValid } from '../domain/portfolio-aging.predicates';
import type { PortfolioAgingFilters } from '../domain/portfolio-aging.types';

import { PageHeaderComponent } from '../../../shared/ui/page-header.component';

/** Las tres cosas que se vienen a mirar aquí, cada una por su lado. */
export type AgingSection = 'distribucion' | 'prestamos' | 'evolucion';

export interface AgingNavigationItem {
  id: AgingSection;
  label: string;
  description: string;
}

@Component({
  standalone: true,
  imports: [PaginationBarComponent, EmptyStateComponent,  QuantityPipe,PageHeaderComponent, CommonModule, FormsModule, RouterLink, IconComponent],
  templateUrl: './portfolio-aging.page.html',
  styleUrl: './portfolio-aging.page.scss'
})
export class PortfolioAgingPage implements OnInit {
  private readonly loansApi = inject(LoansApiService);
  private readonly organizationApi = inject(OrganizationApiService);
  private readonly portfolioApi = inject(PortfolioApiService);
  private readonly securityApi = inject(SecurityApiService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  readonly searchChanges = new Subject<string>();
  readonly icons = {
    Chart, ChevronLeft, ChevronRight, CircleAlert, Landmark, RefreshCw,
    Save, Settings2, TrendingDown, Users, X
  };

  /*
   * La pantalla se recorre por secciones, no de un tirón.
   *
   * Antes eran mil líneas seguidas: distribución, listado paginado e
   * histórico, todo apilado. Quien venía a mirar la evolución tenía que pasar
   * por delante de una tabla de préstamos que no le interesaba, y el listado
   * quedaba tan abajo que costaba encontrarlo.
   *
   * Los datos se cargan igual —una sola llamada por recurso—: cambiar de
   * sección no vuelve a pedir nada, solo cambia lo que se enseña.
   */
  activeSection: AgingSection = 'distribucion';

  readonly sections: readonly AgingNavigationItem[] = [
    {
      id: 'distribucion',
      label: 'Distribución',
      description: 'Cartera por rango de antigüedad'
    },
    {
      id: 'prestamos',
      label: 'Préstamos',
      description: 'Detalle del rango seleccionado'
    },
    {
      id: 'evolucion',
      label: 'Evolución',
      description: 'Cortes diarios por moneda'
    }
  ];

  get activeSectionDescription(): string {
    return this.sections.find((s) => s.id === this.activeSection)?.description ?? '';
  }

  summary: PortfolioAgingSummary | null = null;
  history: PortfolioAgingHistory | null = null;
  products: LoanProduct[] = [];
  team: TeamMember[] = [];
  branches: Branch[] = [];
  loans: PortfolioAgingLoan[] = [];
  selectedCurrency = '';
  page = 1;
  total = 0;
  totalPages = 1;
  loading = true;
  loansLoading = true;
  error = '';
  snapshotting = false;
  settingsOpen = false;
  savingSettings = false;
  settingsReason = '';
  settingsError = '';
  editableBuckets: PortfolioAgingBucket[] = [];
  filters: PortfolioAgingFilters = createPortfolioAgingFilters();

  get canManage(): boolean {
    return this.session.canWriteModule('portfolio')
      && this.session.hasPermission('organization.manage');
  }
  get currencies(): string[] {
    return portfolioAgingCurrencies(this.summary);
  }
  get collectors(): TeamMember[] {
    return activePortfolioCollectors(this.team);
  }
  get bucketMetrics(): PortfolioAgingMetric[] {
    return portfolioAgingBucketMetrics(this.summary, this.selectedCurrency);
  }
  get currencyTotals() {
    return portfolioAgingCurrencyTotals(this.bucketMetrics);
  }
  get latestHistory() {
    return latestPortfolioAgingSeries(this.history);
  }
  get latestMigrations() {
    return latestPortfolioAgingMigrations(this.history);
  }
  get latestRecovery() {
    return latestPortfolioAgingRecovery(this.history);
  }

  selectSection(section: AgingSection): void {
    if (!this.sections.some((item) => item.id === section)) return;
    this.activeSection = section;
    void this.router.navigate([], {
      relativeTo: this.route,
      // La sección por defecto no ensucia la URL.
      queryParams: { vista: section === 'distribucion' ? null : section },
      queryParamsHandling: 'merge'
    });
  }

  ngOnInit(): void {
    this.searchChanges.pipe(
      debounceTime(300),
      distinctUntilChanged(),
      switchMap(() => {
        this.page = 1;
        return this.loadLoansRequest();
      }),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe();
    /*
     * La sección viene de la URL, no de un estado suelto: así un enlace
     * compartido abre lo que quien lo mandó estaba mirando, y volver atrás
     * en el navegador funciona.
     */
    this.route.queryParamMap.pipe(
      takeUntilDestroyed(this.destroyRef)
    ).subscribe((params) => {
      const vista = params.get('vista') as AgingSection | null;
      this.activeSection = vista && this.sections.some((s) => s.id === vista)
        ? vista
        : 'distribucion';
      this.cdr.markForCheck();
    });
    this.loadAll();
  }

  loadAll(): void {
    this.loading = true;
    this.error = '';
    forkJoin({
      summary: this.portfolioApi.portfolioAgingSummary(),
      products: this.loansApi.loanProducts(false).pipe(catchError(() => of([]))),
      team: this.securityApi.users().pipe(catchError(() => of([]))),
      branches: this.organizationApi.branches(false, 1, 100).pipe(catchError(() => of({
        items: [],
        pagination: { page: 1, limit: 100, total: 0, totalPages: 1 }
      })))
    }).pipe(finalize(() => {
      this.loading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: ({ summary, products, team, branches }) => {
        this.summary = summary;
        this.products = products;
        this.team = team;
        this.branches = branches.items;
        this.selectedCurrency = normalizeSelectedPortfolioCurrency(
          this.selectedCurrency,
          this.currencies
        );
        this.loadHistory();
        this.loadLoans();
      },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos cargar el análisis de cartera.');
      }
    });
  }

  loadLoans(): void {
    this.loadLoansRequest().subscribe();
  }

  private loadLoansRequest() {
    this.loansLoading = true;
    this.error = '';
    return this.portfolioApi.portfolioAgingLoans(portfolioAgingLoansQuery(
      this.filters,
      this.selectedCurrency,
      this.page
    )).pipe(finalize(() => {
      this.loansLoading = false;
      this.cdr.detectChanges();
    }), catchError((error) => {
      this.loans = [];
      this.total = 0;
      this.totalPages = 1;
      this.error = apiErrorMessage(error, 'No pudimos cargar los préstamos de este rango.');
      return of(null);
    }), switchMap((response) => {
      if (response) {
        this.loans = response.items;
        this.total = response.pagination.total;
        this.totalPages = response.pagination.totalPages;
      }
      return of(response);
    }));
  }

  loadHistory(): void {
    this.portfolioApi.portfolioAgingHistory(this.selectedCurrency, 12).subscribe({
      next: (history) => {
        this.history = history;
        this.cdr.detectChanges();
      },
      error: () => this.history = null
    });
  }

  selectCurrency(currency: string): void {
    this.selectedCurrency = currency;
    this.page = 1;
    this.loadHistory();
    this.loadLoans();
  }
  selectBucket(code: string): void {
    this.filters.bucketCode = code;
    this.page = 1;
    this.loadLoans();
  }
  applyFilters(): void {
    this.page = 1;
    this.loadLoans();
  }
  go(page: number): void {
    this.page = page;
    this.loadLoans();
  }
  money(value: number, currency: string): string {
    return formatMoney(value, currency);
  }
  collectionLabel(status: string): string {
    return portfolioCollectionStatusLabel(status);
  }

  captureSnapshot(): void {
    this.snapshotting = true;
    this.portfolioApi.createPortfolioAgingSnapshot().pipe(finalize(() => {
      this.snapshotting = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (result) => {
        this.toast.success(result.created
          ? `Corte creado con ${result.loanCount ?? 0} préstamos.`
          : 'El corte de hoy ya existía; no se duplicó.');
        this.loadHistory();
      },
      error: (error) => this.toast.error(
        apiErrorMessage(error, 'No pudimos crear el corte de cartera.')
      )
    });
  }

  openSettings(): void {
    if (!this.canManage) return;
    this.editableBuckets = createEditablePortfolioBuckets(
      this.summary?.buckets ?? []
    );
    this.settingsReason = '';
    this.settingsError = '';
    this.settingsOpen = true;
  }
  closeOnBackdrop(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) {
      this.settingsOpen = false;
    }
  }
  saveSettings(): void {
    if (!this.canManage) return;
    if (!isPortfolioSettingsReasonValid(this.settingsReason)) {
      this.settingsError = `Escribe un motivo de al menos ${REASON_MIN_LENGTH} caracteres.`;
      return;
    }
    this.editableBuckets = normalizePortfolioAgingBuckets(
      this.editableBuckets
    );
    this.savingSettings = true;
    this.settingsError = '';
    this.portfolioApi.updatePortfolioAgingBuckets(
      this.editableBuckets,
      this.settingsReason
    ).pipe(finalize(() => {
      this.savingSettings = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.toast.success('Rangos actualizados y auditados.');
        this.settingsOpen = false;
        this.loadAll();
      },
      error: (error) => {
        const fieldErrors = error.error?.errors?.buckets;
        this.settingsError = fieldErrors?.[0]
          ?? apiErrorMessage(error, 'No pudimos guardar los rangos.');
      }
    });
  }
}

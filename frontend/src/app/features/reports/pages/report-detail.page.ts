import { ReportGovernanceComponent } from '../../../shared/components/report-governance.component';
import { CommonModule } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectorRef,
  Component,
  DestroyRef,
  OnInit,
  inject
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, Subscription, combineLatest, debounceTime, exhaustMap, map, takeWhile, timer } from 'rxjs';
import {
  LucideArrowLeft as ArrowLeft,
  LucideChartNoAxesCombined as ChartNoAxesCombined,
  LucideFileSpreadsheet as FileSpreadsheet,
  LucideFileText as FileText,
  LucideSearch as Search,
  LucideSlidersHorizontal as SlidersHorizontal,
  LucideX as X
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import { FavoriteToggleComponent } from '../../../shared/ui/favorite-toggle.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { RecentItemsService } from '../../../shared/services/recent-items.service';
import { ToastService } from '../../../core/toast.service';
import { BrandService } from '../../../core/brand.service';
import { SessionService } from '../../../core/session.service';
import { ListStateService } from '../../../shared/services/list-state.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { ReportRiskEvidenceComponent } from '../components/report-risk-evidence.component';
import { CollectionMethodologyComponent } from '../components/collection-methodology.component';
import { ProfitabilityMethodologyComponent } from '../components/profitability-methodology.component';
import { ReportsApiService } from '../data-access/reports-api.service';
import {
  type DetailedReport,
  type DetailedReportFilters,
  type DetailedReportFormat,
  type ReportColumn,
  type ReportDefinition,
  type ReportExportJob,
  type ReportSummaryValue,
  emptyDetailedReportFilters
} from '../models/reports.models';
import {
  activeFilterFields,
  appliedFilterCount,
  reportFromSlug,
  reportSlug
} from '../domain/reports-catalog.logic';
import { reportIconFor } from '../domain/report-icons';
import {
  REPORT_PAGE_SIZES,
  type ReportFilterChip,
  calendarDate,
  dateRangeError,
  dropUnavailableFilters,
  formatReportValue,
  reportStatusLabel,
  isNumericType,
  relatedRoute,
  reportFilterChips,
  restoreReportFilters,
  withoutFilter
} from '../domain/report-detail.logic';

/**
 * Un reporte, en su propia pantalla.
 *
 * Antes todos los bloques compartían una sola vista y un solo juego de
 * filtros: cambiar el rango de fechas para mirar cobros recalculaba también
 * la cartera, los desembolsos y las reversiones. Aquí cada reporte trae los
 * filtros que **él** admite —el catálogo lo declara— y nada más.
 *
 * La paginación y la exportación las resuelve el servidor. La exportación
 * ignora la página a propósito: un archivo llamado «reporte» con las
 * veinticinco filas que había en pantalla es un archivo incompleto que nadie
 * sabe que lo está.
 */
@Component({
  standalone: true,
  imports: [
    ReportGovernanceComponent,
    CommonModule, FormsModule, RouterLink, IconComponent,
    EmptyStateComponent, PageHeaderComponent, PaginationBarComponent,
    FavoriteToggleComponent, StatusBadgeComponent, ProfitabilityMethodologyComponent, CollectionMethodologyComponent, ReportRiskEvidenceComponent
  ],
  templateUrl: './report-detail.page.html',
  styleUrl: './report-detail.page.scss'
})
export class ReportDetailPage implements OnInit {
  private readonly reportsApi = inject(ReportsApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly recents = inject(RecentItemsService);
  private readonly recentLease = this.recents.capture();
  private readonly browserFiles = inject(BrowserFileService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly brand = inject(BrandService);
  private readonly session = inject(SessionService);
  private readonly lists = inject(ListStateService);
  private readonly destroyRef = inject(DestroyRef);

  readonly icons = {
    ArrowLeft, ChartNoAxesCombined, FileSpreadsheet, FileText,
    Search, SlidersHorizontal, X
  };
  readonly pageSizes = REPORT_PAGE_SIZES;

  code = '';
  data: DetailedReport | null = null;
  definition: ReportDefinition | null = null;
  /**
   * Lo que se consultó: tabla, resumen y exportación salen siempre de aquí.
   * El panel edita `draft`; mientras no se aplique, el archivo exportado no
   * puede llevar filtros distintos de los que se ven en pantalla.
   */
  filters: DetailedReportFilters = emptyDetailedReportFilters();
  draft: DetailedReportFilters = emptyDetailedReportFilters();
  searchText = '';
  loading = true;
  loadError = '';
  notFound = false;
  exporting = '';
  filtersOpen = false;
  clientSearch = '';
  clientOptions: { id: string; name: string }[] = [];
  clientPage = 1;
  moreClients = false;
  clientLoading = false;
  clientSearched = false;
  clientError = '';
  draftClientName = '';
  private readonly searchInput = new Subject<{ code: string; term: string }>();
  private request?: Subscription;
  private exportRequest?: Subscription;
  private exportWatch?: Subscription;
  private exportAction?: Subscription;
  exportJob: (ReportExportJob & { format: DetailedReportFormat }) | null = null;
  readonly hiddenColumns = new Set<string>();
  private clientRequest?: Subscription;

  ngOnInit(): void {
    this.destroyRef.onDestroy(() => this.request?.unsubscribe());
    this.searchInput.pipe(
      debounceTime(350),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe(({ code, term }) => {
      if (code !== this.code || term === this.filters.search) return;
      this.filters = { ...this.filters, search: term, page: 1 };
      this.draft = { ...this.draft, search: this.filters.search };
      this.load();
    });
    /*
     * La dirección se resuelve contra el catálogo, no invirtiendo el texto:
     * así `/reportes/inventado` enseña «no existe» sin llegar a pedirle al
     * servidor un código que no reconoce.
     */
    // La misma pantalla sirve a todos los reportes: al ir de uno a otro
    // (favoritos, recientes) Angular reutiliza el componente, así que el
    // código se lee de cada cambio de dirección, no solo al iniciar.
    combineLatest([
      this.reportsApi.catalog(),
      this.route.paramMap.pipe(map((params) => params.get('code') ?? ''))
    ]).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: ([catalog, slug]) => this.open(reportFromSlug(catalog.reports, slug)),
      error: (error: unknown) => {
        this.loadError = apiErrorMessage(
          error, 'No pudimos cargar el reporte.'
        );
        this.loading = false;
        this.cdr.detectChanges();
      }
    });
  }

  private open(found: ReportDefinition | null): void {
    this.request?.unsubscribe();
    this.exportRequest?.unsubscribe();
    this.exportWatch?.unsubscribe();
    this.exportAction?.unsubscribe();
    this.exportJob = null;
    this.exporting = '';
    this.hiddenColumns.clear();
    this.updateClientSearch('');
    this.draftClientName = '';
    this.data = null;
    this.loadError = '';
    this.filtersOpen = false;
    if (!found) {
      this.notFound = true;
      this.definition = null;
      this.code = '';
      this.loading = false;
      this.cdr.detectChanges();
      return;
    }
    this.notFound = false;
    this.definition = found;
    this.code = found.code;
    const exportJob = this.lists.restore<ReportExportJob & { format: DetailedReportFormat }>(this.exportStateKey);
    if (exportJob?.id && exportJob.status && exportJob.format && exportJob.expiresAt && Date.parse(exportJob.expiresAt) > Date.now()) {
      this.watchReportExport({ id: exportJob.id, status: exportJob.status, expiresAt: exportJob.expiresAt,
        message: exportJob.message ?? null }, exportJob.format);
    }
    // Al volver de una ficha, el reporte aparece como se dejó (solo en
    // memoria de esta sesión; nunca en la URL ni en el navegador).
    const saved = this.lists.restore<DetailedReportFilters>(this.stateKey);
    this.filters = restoreReportFilters(saved);
    if (saved?.sortBy && found.columns.some(column => column.sortable && column.key === saved.sortBy)) {
      this.filters.sortBy = saved.sortBy;
      this.filters.sortDirection = saved.sortDirection === 'desc' ? 'desc' : 'asc';
    }
    this.draft = { ...this.filters };
    this.searchText = this.filters.search;
    this.recents.visit({
      kind: 'REPORT',
      id: found.code,
      label: found.title,
      route: `/reportes/${reportSlug(found.code)}`
    }, this.recentLease);
    this.load();
  }

  /**
   * Consulta con los filtros aplicados. Una consulta nueva cancela la
   * anterior: si la respuesta vieja llegara después, pintaría filas de otro
   * filtro bajo los filtros nuevos.
   */
  load(): void {
    if (!this.code) return;
    this.request?.unsubscribe();
    this.loading = true;
    this.loadError = '';
    const filters = { ...this.filters };
    this.request = this.reportsApi.detailedReport(this.code, filters).subscribe({
      next: (data) => {
        this.data = data;
        // El servidor manda sobre lo que el reporte admite y sobre si esta
        // persona puede exportarlo: se toma su versión, no la del catálogo.
        this.definition = data.report;
        const scoped = dropUnavailableFilters(this.filters, data.options);
        if (scoped.changed) {
          this.filters = { ...scoped.filters, page: 1 };
          this.draft = { ...this.filters };
          this.load();
          return;
        }
        if (this.filters.page > data.pagination.totalPages) {
          this.filters = { ...this.filters, page: data.pagination.totalPages };
          this.load();
          return;
        }
        this.lists.remember(this.stateKey, this.filters);
        this.loading = false;
        this.cdr.detectChanges();
      },
      error: (error: unknown) => {
        this.loadError = apiErrorMessage(
          error, 'No pudimos cargar el reporte.'
        );
        this.loading = false;
        this.cdr.detectChanges();
      }
    });
  }

  get draftDateError(): string {
    return dateRangeError(this.draft.from, this.draft.to);
  }

  applyFilters(): void {
    if (this.draftDateError) return;
    this.filters = { ...this.draft, search: this.filters.search, page: 1 };
    this.load();
  }

  get canFindClients(): boolean {
    return this.session.hasPermission('clients.view') && [
      'LOANS', 'PORTFOLIO', 'OVERDUE_LOANS', 'ENDING_SOON', 'COMPLETED_LOANS',
      'INSTALLMENTS', 'COLLECTION_PROJECTION'
    ].includes(this.code);
  }

  get selectedClientName(): string {
    return this.data?.options.clients?.find(client => client.id === this.draft.clientId)?.name ?? '';
  }

  updateClientSearch(value: string): void {
    this.clientRequest?.unsubscribe();
    this.clientSearch = value;
    this.clientOptions = [];
    this.clientPage = 1;
    this.moreClients = false;
    this.clientLoading = false;
    this.clientSearched = false;
    this.clientError = '';
  }

  findClients(page = 1): void {
    const search = this.clientSearch.trim();
    if (!this.canFindClients || search.length < 2 || page < 1) return;
    this.clientRequest?.unsubscribe();
    this.clientLoading = true;
    this.clientSearched = false;
    this.clientError = '';
    this.clientOptions = [];
    this.clientRequest = this.reportsApi.clientOptions(search, page)
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: result => {
          this.clientOptions = result.items;
          this.clientPage = result.page;
          this.moreClients = result.hasMore;
          this.clientLoading = false;
          this.clientSearched = true;
          this.cdr.markForCheck();
        },
        error: error => {
          this.clientLoading = false;
          this.clientError = apiErrorMessage(error, 'No pudimos buscar clientes.');
          this.cdr.markForCheck();
        }
      });
  }

  chooseClient(id: string): void {
    this.draft.clientId = id;
    this.draftClientName = this.clientOptions.find(client => client.id === id)?.name ?? '';
  }

  sortBy(column: ReportColumn): void {
    if (!column.sortable || this.loading) return;
    const sortDirection = this.filters.sortBy === column.key && this.filters.sortDirection === 'asc' ? 'desc' : 'asc';
    this.filters = { ...this.filters, sortBy: column.key, sortDirection, page: 1 };
    this.draft = { ...this.draft, sortBy: column.key, sortDirection };
    this.load();
  }

  columnSort(column: ReportColumn): 'ascending' | 'descending' | null {
    if (this.loading || this.loadError || this.filters.sortBy !== column.key) return null;
    return this.filters.sortDirection === 'desc' ? 'descending' : 'ascending';
  }

  updateSearch(term: string): void {
    this.searchText = term;
    this.searchInput.next({ code: this.code, term: term.trim() });
  }

  clearFilters(): void {
    const { pageSize } = this.filters;
    this.filters = { ...emptyDetailedReportFilters(), pageSize };
    this.draft = { ...this.filters };
    this.updateSearch('');
    this.draftClientName = '';
    this.updateClientSearch('');
    this.load();
  }

  removeFilter(field: ReportFilterChip['field']): void {
    this.filters = withoutFilter(this.filters, field);
    this.draft = { ...this.filters };
    if (field === 'search') this.updateSearch('');
    if (field === 'client') this.draftClientName = '';
    this.load();
  }

  changePageSize(size: number): void {
    if (!this.pageSizes.includes(size as never) || size === this.filters.pageSize) return;
    this.filters = { ...this.filters, pageSize: size, page: 1 };
    this.draft = { ...this.draft, pageSize: size };
    this.load();
  }

  goToPage(page: number): void {
    if (page < 1 || page === this.filters.page) return;
    this.filters = { ...this.filters, page };
    this.load();
  }

  get canExportCurrentResult(): boolean {
    return Boolean(this.definition?.canExport && !this.exporting && !this.loading && !this.loadError && this.rows.length
      && this.exportJob?.status !== 'PENDING' && this.exportJob?.status !== 'RUNNING');
  }

  export(format: DetailedReportFormat): void {
    if (!this.canExportCurrentResult) return;
    this.exporting = format;
    // Los mismos filtros que la tabla en pantalla, sin la página.
    const columns = this.hiddenColumns.size ? this.columns.map(column => column.key).join(',') : undefined;
    const { from, to } = this.data!.period;
    if (this.data!.pagination.total > 5000 && this.definition?.canExportAsync) {
      this.exportRequest = this.reportsApi.queueDetailedReport(this.code, format, { ...this.filters, from, to }, columns)
        .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
          next: job => { this.exporting = ''; this.watchReportExport(job, format); },
          error: error => this.recoverExport(error)
        });
      return;
    }
    this.exportRequest = this.reportsApi.exportDetailedReport(this.code, format, { ...this.filters, from, to }, columns)
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (blob) => {
        const stamp = new Date().toISOString().slice(0, 10);
        this.browserFiles.download(
          blob,
          `${this.brand.fileSlug()}-${reportSlug(this.code)}-${stamp}.${format}`
        );
        this.exporting = '';
        this.cdr.detectChanges();
      },
      error: (error: unknown) => {
        this.toast.error(
          error instanceof HttpErrorResponse && error.status === 413
            ? 'La exportación admite hasta 5.000 filas. Acota los filtros y vuelve a intentarlo.'
            : apiErrorMessage(error, 'No pudimos exportar el reporte.')
        );
        this.exporting = '';
        this.cdr.detectChanges();
      }
    });
  }

  private get exportStateKey(): string { return `report-export.${this.code}`; }

  private showExportJob(job: ReportExportJob, format: DetailedReportFormat): void {
    this.exportJob = { ...job, format };
    this.lists.remember(this.exportStateKey, this.exportJob);
    this.cdr.markForCheck();
  }

  private watchReportExport(job: ReportExportJob, format: DetailedReportFormat): void {
    this.showExportJob(job, format);
    this.exportWatch?.unsubscribe();
    this.exportWatch = timer(0, 3500).pipe(
      exhaustMap(() => this.reportsApi.reportJob(job.id)),
      takeWhile(current => current.status === 'PENDING' || current.status === 'RUNNING', true),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe({
      next: current => {
        if (current.status === 'SUCCEEDED' && this.exportJob?.status !== 'SUCCEEDED') {
          this.toast.success('La exportación está lista para descargar.');
        }
        this.showExportJob(current, format);
      },
      error: error => {
        this.exportJob = null;
        this.recoverExport(error);
      }
    });
  }

  cancelQueuedExport(): void {
    const job = this.exportJob;
    if (!job || this.exporting) return;
    this.exporting = job.format;
    this.exportAction = this.reportsApi.cancelReportJob(job.id).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: canceled => {
        this.exportWatch?.unsubscribe();
        this.exporting = '';
        this.showExportJob(canceled, job.format);
      },
      error: error => this.recoverExport(error)
    });
  }

  downloadQueuedExport(): void {
    const job = this.exportJob;
    if (job?.status !== 'SUCCEEDED' || this.exporting) return;
    this.exporting = job.format;
    this.exportAction = this.reportsApi.downloadReportJob(job.id).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: blob => {
        this.browserFiles.download(blob, `${this.brand.fileSlug()}-${reportSlug(this.code)}.${job.format}`);
        this.exporting = '';
        this.cdr.markForCheck();
      },
      error: error => this.recoverExport(error)
    });
  }

  private recoverExport(error: unknown): void {
    this.exporting = '';
    this.toast.error(apiErrorMessage(error, 'No pudimos completar la exportación. Verifica tu acceso y el plazo de descarga.'));
    this.cdr.markForCheck();
  }

  // --- Presentación -------------------------------------------------------

  private get stateKey(): string {
    return `report.${this.code}`;
  }

  setColumnVisible(key: string, visible: boolean): void {
    if (visible) this.hiddenColumns.delete(key);
    else if (this.columns.length > 1) this.hiddenColumns.add(key);
  }

  get columns(): ReportColumn[] {
    return this.definition?.columns.filter(column => !this.hiddenColumns.has(column.key)) ?? [];
  }

  get rows(): Record<string, unknown>[] {
    return this.data?.rows ?? [];
  }

  get summary(): ReportSummaryValue[] {
    return this.data?.summary ?? [];
  }

  get currency(): string {
    return this.data?.organization.currency ?? 'DOP';
  }

  get chips(): ReportFilterChip[] {
    return this.definition
      ? reportFilterChips(this.definition, this.filters, this.data?.options ?? null)
      : [];
  }

  get periodLabel(): string {
    return this.data ? `${calendarDate(this.data.period.from)} – ${calendarDate(this.data.period.to)}` : '';
  }

  /** Estados que el servidor ofrece; sin ellos el selector no filtraría nada. */
  get statusOptions(): string[] {
    return this.data?.options?.statuses ?? this.definition?.statusFilter?.values ?? [];
  }

  get statusFilterLabel(): string {
    return this.definition?.statusFilter?.label ?? 'Estado';
  }

  /** Texto para lectores de pantalla tras cada consulta. */
  get resultAnnouncement(): string {
    if (this.loading || !this.data) return '';
    const total = this.data.pagination.total;
    return total === 1 ? '1 fila encontrada' : `${total.toLocaleString('es-DO')} filas encontradas`;
  }

  shows(field: string): boolean {
    return this.definition ? activeFilterFields(this.definition).includes(field) : false;
  }

  get appliedCount(): number {
    return this.definition
      ? appliedFilterCount(this.definition, this.filters as unknown as Record<string, unknown>)
      : 0;
  }

  get icon() {
    return reportIconFor(this.definition?.icon ?? '');
  }

  get slug(): string {
    return this.code ? reportSlug(this.code) : '';
  }

  /**
   * Da formato a una celda según lo que el catálogo dice que es.
   *
   * El tipo llega del servidor con la definición de la columna, así que la
   * pantalla no adivina si un número es dinero o una cantidad: alinear mal
   * una columna de importes hace que las cifras dejen de compararse de un
   * vistazo, que es para lo que sirve una tabla.
   */
  cell(row: Record<string, unknown>, column: ReportColumn): string {
    return formatReportValue(row[column.key], column.type, this.rowCurrency(row));
  }

  link(row: Record<string, unknown>, column: ReportColumn): string[] | null {
    return relatedRoute(row, column.key, {
      loans: this.session.hasPermission('loans.view'),
      clients: this.session.hasPermission('clients.view'),
      accounts: this.session.hasPermission('accounts.view')
    });
  }

  /** Una fila puede traer su propia moneda; si no, la de la empresa. */
  private rowCurrency(row: Record<string, unknown>): string {
    const own = row['currency'];
    return typeof own === 'string' && own ? own : this.currency;
  }

  summaryValue(item: ReportSummaryValue): string {
    return formatReportValue(item.value, item.type, item.currency ?? this.currency);
  }

  isStatus(column: ReportColumn): boolean {
    return column.type === 'status';
  }

  statusOf(row: Record<string, unknown>, column: ReportColumn): string {
    return String(row[column.key] ?? '');
  }

  label(status: string): string {
    return reportStatusLabel(status);
  }

  /** Cifras a la derecha: así se comparan en columna. */
  alignRight(column: ReportColumn): boolean {
    return isNumericType(column.type);
  }
}

import { percent, quantity } from '../../../shared/format/number-format';
import { CommonModule } from '@angular/common';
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
import { Subject, debounceTime, finalize } from 'rxjs';
import {
  LucideArrowLeft as ArrowLeft,
  LucideChartNoAxesCombined as ChartNoAxesCombined,
  LucideFileSpreadsheet as FileSpreadsheet,
  LucideFileText as FileText,
  LucideSearch as Search,
  LucideSlidersHorizontal as SlidersHorizontal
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
import { formatMoney } from '../../../shared/utils/currency';
import { statusLabel } from '../../../shared/utils/ui-language';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { ReportsApiService } from '../data-access/reports-api.service';
import {
  type DetailedReport,
  type DetailedReportFilters,
  type ReportColumn,
  type ReportDefinition,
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
    CommonModule, FormsModule, RouterLink, IconComponent,
    EmptyStateComponent, PageHeaderComponent, PaginationBarComponent,
    FavoriteToggleComponent, StatusBadgeComponent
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
  private readonly destroyRef = inject(DestroyRef);

  readonly icons = {
    ArrowLeft, ChartNoAxesCombined, FileSpreadsheet, FileText,
    Search, SlidersHorizontal
  };

  code = '';
  data: DetailedReport | null = null;
  definition: ReportDefinition | null = null;
  filters: DetailedReportFilters = emptyDetailedReportFilters();
  loading = true;
  loadError = '';
  notFound = false;
  exporting = '';
  filtersOpen = false;
  private readonly searchInput = new Subject<string>();

  ngOnInit(): void {
    this.searchInput.pipe(
      debounceTime(350),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe(() => {
      this.filters.page = 1;
      this.load();
    });
    /*
     * La dirección se resuelve contra el catálogo, no invirtiendo el texto:
     * así `/reportes/inventado` enseña «no existe» sin llegar a pedirle al
     * servidor un código que no reconoce.
     */
    this.reportsApi.catalog().subscribe({
      next: (catalog) => {
        const slug = this.route.snapshot.paramMap.get('code') ?? '';
        const found = reportFromSlug(catalog.reports, slug);
        if (!found) {
          this.notFound = true;
          this.loading = false;
          this.cdr.detectChanges();
          return;
        }
        this.definition = found;
        this.code = found.code;
        this.recents.visit({
          kind: 'REPORT',
          id: found.code,
          label: found.title,
          route: `/reportes/${reportSlug(found.code)}`
        }, this.recentLease);
        this.load();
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

  load(): void {
    if (!this.code) return;
    this.loading = true;
    this.loadError = '';
    this.reportsApi.detailedReport(this.code, this.filters).pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (data) => {
        this.data = data;
        // El servidor manda sobre lo que el reporte admite y sobre si esta
        // persona puede exportarlo: se toma su versión, no la del catálogo.
        this.definition = data.report;
        if (this.filters.page > data.pagination.totalPages) {
          this.filters.page = data.pagination.totalPages;
          this.load();
        }
      },
      error: (error: unknown) => {
        this.loadError = apiErrorMessage(
          error, 'No pudimos cargar el reporte.'
        );
      }
    });
  }

  applyFilters(): void {
    this.filters.page = 1;
    this.load();
  }

  updateSearch(term: string): void {
    this.filters.search = term;
    this.searchInput.next(term);
  }

  clearFilters(): void {
    const { pageSize } = this.filters;
    this.filters = { ...emptyDetailedReportFilters(), pageSize };
    this.load();
  }

  goToPage(page: number): void {
    if (page < 1 || page === this.filters.page) return;
    this.filters.page = page;
    this.load();
  }

  export(format: 'pdf' | 'xlsx'): void {
    if (!this.definition?.canExport || this.exporting) return;
    this.exporting = format;
    this.reportsApi.exportDetailedReport(this.code, format, this.filters).pipe(
      finalize(() => {
        this.exporting = '';
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (blob) => {
        const stamp = new Date().toISOString().slice(0, 10);
        this.browserFiles.download(
          blob,
          `${this.brand.fileSlug()}-${reportSlug(this.code)}-${stamp}.${format}`
        );
      },
      error: (error: unknown) => {
        this.toast.error(
          apiErrorMessage(error, 'No pudimos exportar el reporte.')
        );
      }
    });
  }

  // --- Presentación -------------------------------------------------------

  get columns(): ReportColumn[] {
    return this.definition?.columns ?? [];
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
    const value = row[column.key];
    if (value === null || value === undefined || value === '') return '—';
    if (column.type === 'money') {
      return formatMoney(Number(value), this.rowCurrency(row));
    }
    if (column.type === 'percent') return percent(Number(value));
    // `number` es una cuenta —clientes, cuotas, gestiones—, no un importe:
    // se agrupan los miles pero no se le ponen centavos.
    if (column.type === 'number') return quantity(Number(value), 2);
    return String(value);
  }

  /** Una fila puede traer su propia moneda; si no, la de la empresa. */
  private rowCurrency(row: Record<string, unknown>): string {
    const own = row['currency'];
    return typeof own === 'string' && own ? own : this.currency;
  }

  summaryValue(item: ReportSummaryValue): string {
    if (item.value === null || item.value === undefined) return '—';
    if (item.type === 'money') {
      return formatMoney(Number(item.value), item.currency ?? this.currency);
    }
    if (item.type === 'percent') return percent(Number(item.value));
    if (item.type === 'number') return quantity(Number(item.value), 2);
    return String(item.value);
  }

  isStatus(column: ReportColumn): boolean {
    return column.type === 'status';
  }

  statusOf(row: Record<string, unknown>, column: ReportColumn): string {
    return String(row[column.key] ?? '');
  }

  label(status: string): string {
    return statusLabel(status);
  }

  /** `money` y `number` a la derecha: así las cifras se comparan en columna. */
  alignRight(column: ReportColumn): boolean {
    return column.type === 'money' || column.type === 'number'
      || column.type === 'percent';
  }
}

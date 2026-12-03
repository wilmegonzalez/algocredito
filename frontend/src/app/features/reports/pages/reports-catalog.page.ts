import { CommonModule } from '@angular/common';
import {
  ChangeDetectorRef,
  Component,
  DestroyRef,
  OnInit,
  inject
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, debounceTime, finalize } from 'rxjs';
import {
  LucideChartNoAxesCombined as ChartNoAxesCombined,
  LucideLayoutGrid as LayoutGrid,
  LucideRows3 as Rows3,
  LucideSearch as Search,
  LucideStar as Star,
  LucideTable2 as Table2
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { FavoriteToggleComponent } from '../../../shared/ui/favorite-toggle.component';
import { SessionService } from '../../../core/session.service';
import { RecentItemsService } from '../../../shared/services/recent-items.service';
import { ReportsApiService } from '../data-access/reports-api.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import type { ReportCatalog, ReportDefinition } from '../models/reports.models';
import {
  type CatalogGroup,
  type CatalogTab,
  groupByCategory,
  reportSlug,
  visibleReports
} from '../domain/reports-catalog.logic';
import { reportIconFor } from '../domain/report-icons';
import {
  REPORT_TIER_FILTERS,
  filterByTier,
  readReportTierFilter,
  reportTier,
  reportTierHint,
  reportTierLabel,
  tierCounts,
  type ReportTierFilter
} from '../domain/report-tiers';

/** Formas de ver el catálogo, las mismas del resto de listados. */
export type CatalogView = 'CARDS' | 'TABLE' | 'COMPACT';

export const CATALOG_VIEWS: readonly {
  value: CatalogView; label: string; hint: string;
}[] = [
  { value: 'CARDS', label: 'Fichas', hint: 'Ver los reportes en fichas' },
  { value: 'TABLE', label: 'Tabla', hint: 'Ver los reportes en tabla comparable' },
  { value: 'COMPACT', label: 'Lista', hint: 'Ver los reportes en lista compacta' }
];

export const CATALOG_VIEW_STORAGE_KEY = 'algocredito.reports.view';
export const CATALOG_TIER_STORAGE_KEY = 'algocredito.reports.tier';

export function readCatalogView(raw: string | null | undefined): CatalogView {
  return CATALOG_VIEWS.some((view) => view.value === raw)
    ? raw as CatalogView
    : 'CARDS';
}

/**
 * Catálogo de reportes.
 *
 * Sustituye a la pantalla única que apilaba todos los bloques uno debajo de
 * otro: para llegar a la cartera por cobrador había que desplazarse por
 * encima de todo lo demás, y añadir un reporte nuevo empeoraba la pantalla
 * para quien no lo usaba.
 *
 * Aquí cada reporte es una tarjeta dentro de su categoría, y su contenido
 * vive en su propia vista. El catálogo se pinta con **metadatos**, no con
 * datos: llega de `/reports/catalog` sin ejecutar ninguno, así que abrir esta
 * pantalla no cuesta ninguna consulta pesada.
 */
@Component({
  standalone: true,
  imports: [
    CommonModule, FormsModule, RouterLink, IconComponent,
    EmptyStateComponent, PageHeaderComponent, FavoriteToggleComponent
  ],
  templateUrl: './reports-catalog.page.html',
  styleUrl: './reports-catalog.page.scss'
})
export class ReportsCatalogPage implements OnInit {
  readonly session = inject(SessionService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly reportsApi = inject(ReportsApiService);
  private readonly recents = inject(RecentItemsService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);

  readonly icons = {
    ChartNoAxesCombined, Search, Star, LayoutGrid, Table2, Rows3
  };
  readonly listViews = CATALOG_VIEWS;
  readonly viewIcons: Record<
    CatalogView, typeof LayoutGrid | typeof Table2 | typeof Rows3
  > = { CARDS: LayoutGrid, TABLE: Table2, COMPACT: Rows3 };
  readonly tierFilters = REPORT_TIER_FILTERS;
  readonly tierLabel = reportTierLabel;
  readonly tierHint = reportTierHint;
  readonly tierOf = reportTier;
  readonly tabs: { value: CatalogTab; label: string }[] = [
    { value: 'ALL', label: 'Todos' },
    { value: 'FAVORITES', label: 'Favoritos' },
    { value: 'RECENT', label: 'Recientes' }
  ];

  catalog: ReportCatalog = { categories: [], reports: [] };
  tab: CatalogTab = 'ALL';
  /** Básicos, avanzados o ambos. Vacío es «todos». */
  tier: ReportTierFilter = '';
  listView: CatalogView = 'CARDS';
  search = '';
  category = '';
  loading = true;
  loadError = '';
  private readonly searchInput = new Subject<string>();

  ngOnInit(): void {
    /*
     * La búsqueda no llama al servidor: el catálogo entero ya está en
     * memoria —son metadatos de veinticinco reportes, no datos— y filtrar
     * aquí responde mientras se teclea. El retardo existe solo para no
     * repintar en cada pulsación.
     */
    this.searchInput.pipe(
      debounceTime(120),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe(() => this.cdr.detectChanges());
    this.listView = readCatalogView(this.leerPreferencia(CATALOG_VIEW_STORAGE_KEY));
    this.tier = readReportTierFilter(this.leerPreferencia(CATALOG_TIER_STORAGE_KEY));
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(params => {
      this.category = params.get('categoria') ?? '';
      this.cdr.markForCheck();
    });
    this.load();
  }

  load(): void {
    this.loading = true;
    this.loadError = '';
    this.reportsApi.catalog().pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (catalog) => { this.catalog = catalog; },
      error: (error: unknown) => {
        this.loadError = apiErrorMessage(
          error, 'No pudimos cargar el catálogo de reportes.'
        );
      }
    });
  }

  updateSearch(term: string): void {
    this.search = term;
    this.searchInput.next(term);
  }

  setCategory(value: string): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { categoria: value || null }, queryParamsHandling: 'merge' });
  }

  get visibleModuleReports() {
    const search = this.search.trim().toLocaleLowerCase('es');
    return (this.catalog.moduleReports ?? []).filter(report =>
      `${report.title} ${report.module}`.toLocaleLowerCase('es').includes(search)
    );
  }

  get activeCategory(): string {
    return this.catalog.categories.some(item => item.code === this.category) ? this.category : '';
  }

  get showIssuedStatements(): boolean {
    const term = this.search.trim().toLocaleLowerCase('es');
    return this.tab === 'ALL' && this.activeCategory === 'SAVINGS' && !this.tier
      && this.catalog.reports.some(report => report.code === 'ACCOUNT_MOVEMENTS')
      && (!term || 'estados de cuenta emitidos ahorros extractos pdf excel csv'.includes(term));
  }

  setTab(tab: CatalogTab): void {
    this.tab = tab;
  }

  setTier(tier: ReportTierFilter): void {
    if (tier === this.tier) return;
    this.tier = tier;
    this.guardarPreferencia(CATALOG_TIER_STORAGE_KEY, tier);
  }

  setListView(view: CatalogView): void {
    if (view === this.listView) return;
    this.listView = view;
    this.guardarPreferencia(CATALOG_VIEW_STORAGE_KEY, view);
  }

  /*
   * El almacenamiento del navegador puede fallar —modo privado, permisos del
   * sitio— y perder una preferencia de presentación no es motivo para tumbar
   * la pantalla.
   */
  private leerPreferencia(clave: string): string | null {
    try {
      return localStorage.getItem(clave);
    } catch {
      return null;
    }
  }

  private guardarPreferencia(clave: string, valor: string): void {
    try {
      localStorage.setItem(clave, valor);
    } catch {
      // Preferencia de presentación: perderla no cambia ningún dato.
    }
  }

  /** Códigos marcados como favoritos por esta persona, en esta empresa. */
  private get favoriteCodes(): string[] {
    return this.recents.favorites()
      .filter((item) => item.kind === 'REPORT')
      .map((item) => item.id);
  }

  private get recentCodes(): string[] {
    return this.recents.recent()
      .filter((item) => item.kind === 'REPORT')
      .map((item) => item.id);
  }

  get groups(): CatalogGroup[] {
    const category = this.activeCategory;
    const visible = filterByTier(visibleReports(
      this.catalog, this.tab, this.search,
      this.favoriteCodes, this.recentCodes
    ), this.tier).filter(report => !category || report.category === category);
    /*
     * Los recientes no se agrupan por categoría: su valor es el orden de
     * uso, y repartirlos en secciones lo destruye.
     */
    if (this.tab === 'RECENT') {
      return visible.length
        ? [{ category: { code: 'RECENT', name: 'Usados recientemente' }, reports: visible }]
        : [];
    }
    return groupByCategory(this.catalog, visible);
  }

  get visibleCount(): number {
    return this.groups.reduce((total, group) => total + group.reports.length, 0);
  }

  get totalCount(): number {
    return this.catalog.reports.length;
  }

  /** Cuántos hay de cada nivel en todo el catálogo, no en lo filtrado. */
  get tierTotals(): { basic: number; advanced: number } {
    return tierCounts(this.catalog.reports);
  }

  /** Todos los reportes visibles en una sola lista, para tabla y lista. */
  get flatReports(): ReportDefinition[] {
    return this.groups.flatMap((group) => group.reports);
  }

  categoryNameOf(report: ReportDefinition): string {
    return this.catalog.categories
      .find((item) => item.code === report.category)?.name ?? report.category;
  }

  routeFor(report: ReportDefinition): string {
    return `/reportes/${reportSlug(report.code)}`;
  }

  iconFor(report: ReportDefinition) {
    return reportIconFor(report.icon);
  }

  /** Mensaje del estado vacío: distingue «no hay» de «no encontramos». */
  get emptyTitle(): string {
    if (this.search) return 'No encontramos reportes con esa búsqueda';
    if (this.tier) {
      return this.tier === 'BASIC'
        ? 'No hay reportes básicos para tu acceso'
        : 'No hay reportes avanzados para tu acceso';
    }
    if (this.tab === 'FAVORITES') return 'Todavía no marcaste reportes favoritos';
    if (this.tab === 'RECENT') return 'Aún no abriste ningún reporte';
    return 'No hay reportes disponibles para tu acceso';
  }

  get emptyMessage(): string {
    if (this.search) return 'Prueba con otra palabra, o mira el catálogo completo.';
    if (this.tab === 'FAVORITES') {
      return 'Marca con la estrella los que uses a diario y aparecerán aquí.';
    }
    if (this.tab === 'RECENT') {
      return 'Los últimos reportes que abras quedarán a mano en esta pestaña.';
    }
    return 'El catálogo depende de tus permisos y de los módulos activos.';
  }
}

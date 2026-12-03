import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, inject, OnInit } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  LucideArrowDown as ArrowDown, LucideArrowUp as ArrowUp, LucideLayoutGrid as LayoutGrid, LucideRotateCcw as RotateCcw,
  LucideRows3 as Rows3, LucideSearch as Search, LucideTable2 as Table2
} from '@lucide/angular';
import { finalize } from 'rxjs';
import { SessionService } from '../../../core/session.service';
import { FORMAT_PIPES } from '../../../shared/format/format.pipes';
import { OpeningNavigationService } from '../../../shared/services/opening-navigation.service';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { IconComponent } from '../../../shared/ui/icon.component';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import { StatusBadgeComponent, type StatusTone } from '../../../shared/ui/status-badge.component';
import { AccountsApi, type ComplianceQueue, type ComplianceQueueSort } from '../accounts-api.service';
import { RISK_LABELS } from '../accounts.labels';


type ReviewView = 'CARDS' | 'TABLE' | 'COMPACT';
const VIEW_STORAGE_KEY = 'algocredito.compliance-reviews.view';

/**
 * Bandeja de revisión de cumplimiento: tabla estándar con búsqueda y paginación en el servidor.
 * El API solo admite búsqueda por nombre y paginación; no se filtran páginas en el navegador.
 * El expediente se abre en su propia vista (`/cumplimiento/expedientes/:clienteId`).
 */
@Component({
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, ...FORMAT_PIPES, IconComponent, PageHeaderComponent, PaginationBarComponent, EmptyStateComponent, StatusBadgeComponent],
  templateUrl: './compliance-reviews.page.html',
  styleUrl: './compliance-reviews.page.scss'
})
export class ComplianceReviewsPage implements OnInit {
  readonly openingNavigation = inject(OpeningNavigationService);
  readonly openingReturn = this.openingNavigation.read()?.opening ?? null;
  private readonly api = inject(AccountsApi);
  private readonly destroy = inject(DestroyRef);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  readonly icons = { Search, RotateCcw, ArrowUp, ArrowDown };
  /** Las mismas tres formas de ver que Usuarios y Roles; la elegida se recuerda en el navegador. */
  readonly listViews: readonly { value: ReviewView; label: string; hint: string }[] = [
    { value: 'CARDS', label: 'Fichas', hint: 'Ver los expedientes en fichas' },
    { value: 'TABLE', label: 'Tabla', hint: 'Ver los expedientes en tabla comparable' },
    { value: 'COMPACT', label: 'Lista', hint: 'Ver los expedientes en lista compacta' }
  ];
  readonly viewIcons: Record<ReviewView, typeof LayoutGrid | typeof Table2 | typeof Rows3> = { CARDS: LayoutGrid, TABLE: Table2, COMPACT: Rows3 };
  readonly riskTabs: readonly { value: '' | 'LOW' | 'MEDIUM' | 'HIGH'; label: string }[] = [
    { value: '', label: 'Todos' }, { value: 'LOW', label: 'Bajo' }, { value: 'MEDIUM', label: 'Medio' }, { value: 'HIGH', label: 'Alto' }
  ];
  private readonly allSortOptions: readonly { value: ComplianceQueueSort; label: string }[] = [
    { value: 'preparedAt', label: 'Fecha de preparación' }, { value: 'client', label: 'Cliente' }, { value: 'risk', label: 'Riesgo' },
    { value: 'preparedBy', label: 'Preparado por' }, { value: 'branch', label: 'Sucursal' }
  ];
  /** Con una sola sucursal, ordenar por sucursal no aporta. */
  get sortOptions() { return this.showBranch ? this.allSortOptions : this.allSortOptions.filter(o => o.value !== 'branch'); }
  listView: ReviewView = 'TABLE';
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  constructor() { this.destroy.onDestroy(() => { if (this.searchTimer) clearTimeout(this.searchTimer); }); }
  readonly riskLabels = RISK_LABELS;
  readonly pageSizes = [10, 20, 50];
  readonly riskOptions = Object.entries(RISK_LABELS);

  search = '';
  risk: '' | 'LOW' | 'MEDIUM' | 'HIGH' = '';
  branchId = '';
  preparedBy = '';
  sort: ComplianceQueueSort = 'preparedAt';
  order: 'asc' | 'desc' = 'asc';
  page = 1;
  pageSize = 20;
  error = '';
  selectionError = '';
  loading = false;
  data: ComplianceQueue | null = null;
  private generation = 0;

  get hasFilters(): boolean { return !!(this.search.trim() || this.risk || this.branchId || this.preparedBy); }
  get branches() { return this.data?.filters.branches ?? []; }
  get preparers() { return this.data?.filters.preparers ?? []; }
  /** Con una sola sucursal el filtro y la columna no aportan. */
  get showBranch(): boolean { return this.branches.length > 1; }
  ariaSort(column: ComplianceQueueSort): 'ascending' | 'descending' | 'none' {
    return this.sort === column ? (this.order === 'asc' ? 'ascending' : 'descending') : 'none';
  }
  get totalPages(): number { return Math.max(1, Math.ceil((this.data?.total ?? 0) / this.pageSize)); }
  get canViewComplianceHome(): boolean { return this.session.hasPermission('compliance.view'); }
  get canReviewPermission(): boolean { return this.session.hasPermission('clients.compliance.review'); }
  canReview(item: { preparedByMe: boolean }): boolean { return this.canReviewPermission && !item.preparedByMe; }
  /** «Revisar» solo cuando esta persona puede decidir; si no, el expediente se consulta. */
  actionLabel(item: { preparedByMe: boolean }): string { return this.canReview(item) ? 'Revisar' : 'Consultar'; }
  riskTone(risk: string): StatusTone { return risk === 'HIGH' ? 'NEGATIVE' : risk === 'MEDIUM' ? 'WARNING' : 'POSITIVE'; }
  private validId(id: string) { return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id); }

  ngOnInit() {
    this.listView = this.readStoredView();
    const selected = this.route.snapshot.queryParamMap.get('cliente');
    if (selected) {
      if (this.validId(selected)) {
        void this.router.navigate(['/cumplimiento/expedientes', selected], { replaceUrl: true, state: this.openingNavigation.encode(this.openingReturn) });
        return;
      }
      this.selectionError = 'La referencia del cliente no es válida. Busca y selecciona el expediente en la bandeja.';
    }
    this.load();
  }

  initials(name: string): string { return name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join('') || '?'; }
  setListView(view: ReviewView) { if (view === this.listView) return; this.listView = view; this.cdr.markForCheck(); try { localStorage.setItem(VIEW_STORAGE_KEY, view); } catch { /* preferencia de presentación */ } }
  private readStoredView(): ReviewView {
    try { const raw = localStorage.getItem(VIEW_STORAGE_KEY); return raw === 'CARDS' || raw === 'COMPACT' || raw === 'TABLE' ? raw : 'TABLE'; } catch { return 'TABLE'; }
  }
  setRisk(value: '' | 'LOW' | 'MEDIUM' | 'HIGH') { if (value === this.risk) return; this.risk = value; this.changeFilter(); }
  /** Escribir busca en el servidor tras una breve pausa; Enter busca de inmediato. */
  onSearchInput() { if (this.searchTimer) clearTimeout(this.searchTimer); this.searchTimer = setTimeout(() => this.applySearch(), 350); }
  toggleOrder() { this.order = this.order === 'asc' ? 'desc' : 'asc'; this.page = 1; this.load(); }
  changeSort() { this.page = 1; this.load(); }
  applySearch() { if (this.searchTimer) { clearTimeout(this.searchTimer); this.searchTimer = null; } this.page = 1; this.load(); }
  resetSearch() { this.search = ''; this.risk = ''; this.branchId = ''; this.preparedBy = ''; this.sort = 'preparedAt'; this.order = 'asc'; this.page = 1; this.load(); }
  changeFilter() { this.page = 1; this.load(); }
  /** Un clic ordena de forma ascendente; otro clic sobre la misma columna invierte el orden. */
  sortBy(column: ComplianceQueueSort) {
    if (this.sort === column) this.order = this.order === 'asc' ? 'desc' : 'asc'; else { this.sort = column; this.order = 'asc'; }
    this.page = 1; this.load();
  }
  changePageSize() { this.page = 1; this.load(); }
  goToPage(page: number) { this.page = page; this.load(); }

  load() {
    const generation = ++this.generation;
    this.loading = true; this.error = '';
    this.api.complianceQueue({ search: this.search.trim(), page: this.page, pageSize: this.pageSize, risk: this.risk, branchId: this.branchId,
      preparedBy: this.preparedBy, sort: this.sort, order: this.order }).pipe(
      finalize(() => { if (generation === this.generation) { this.loading = false; this.cdr.markForCheck(); } }),
      takeUntilDestroyed(this.destroy)
    ).subscribe({
      next: data => { if (generation === this.generation) this.data = data; },
      error: () => { if (generation === this.generation) { this.data = null; this.error = 'No pudimos consultar las revisiones. Inténtalo de nuevo. Si continúa, contacta al administrador.'; } }
    });
  }
}

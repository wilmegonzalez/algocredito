import { ClientLookupComponent } from '../../search/components/client-lookup.component';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ListStateService, pickListState } from '../../../shared/services/list-state.service';
import { CollectionHistoryComponent } from '../components/collection-history.component';
import { QuantityPipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, inject, OnInit } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import {
  LucideCalendarClock as CalendarClock,
  LucideCircleAlert as CircleAlert,
  LucideClipboardPen as ClipboardPen,
  LucideLayoutGrid as LayoutGrid,
  LucidePhoneCall as PhoneCall,
  LucideRefreshCw as RefreshCw,
  LucideRows3 as Rows3,
  LucideSearch as Search,
  LucideTable2 as Table2,
  LucideX as X
} from '@lucide/angular';
import { debounceTime, finalize, Subject, type Subscription } from 'rxjs';
import { formatMoney } from '../../../shared/utils/currency';
import { IconComponent } from '../../../shared/ui/icon.component';
import { AccessibleTablesDirective } from '../../../shared/ui/accessible-tables.directive';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { GeolocationCaptureComponent } from '../../geolocation/components/geolocation-capture.component';
import type { CollectionHistory, DailyCollectionSummary, DelinquencyItem } from '../models/collections.models';
import type { GeolocationCaptureDraft } from '../../geolocation/models/geolocation.models';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { BrandService } from '../../../core/brand.service';
import { CollectionsApiService } from '../data-access/collections-api.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';

import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import {
  COLLECTION_LIST_VIEWS,
  COLLECTION_LIST_VIEW_STORAGE_KEY,
  COLLECTION_PAGE_SIZES,
  COLLECTION_PAGE_SIZE_STORAGE_KEY,
  chargesTotal,
  isPastDue,
  overdueLabel,
  readCollectionListView,
  readCollectionPageSize,
  riskHint,
  riskLabel,
  totalDueNow,
  type CollectionListView
} from '../domain/collections-page.logic';

@Component({
  standalone: true,
  imports: [ClientLookupComponent,  CollectionHistoryComponent,QuantityPipe,PageHeaderComponent,
    CommonModule,
    FormsModule,
    RouterLink,
    IconComponent,
    AccessibleDialogDirective,
    AccessibleTablesDirective,
    GeolocationCaptureComponent,
    PaginationBarComponent
  ],
  templateUrl: './collections.page.html',
  styleUrl: './collections.page.scss'
})
export class CollectionsPage implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly collectionsApi = inject(CollectionsApiService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly brand = inject(BrandService);
  readonly icons = {
    CalendarClock, ClipboardPen, PhoneCall, X,
    LayoutGrid, Table2, Rows3, Search, CircleAlert, RefreshCw
  };
  readonly listViews = COLLECTION_LIST_VIEWS;
  readonly viewIcons: Record<
    CollectionListView, typeof LayoutGrid | typeof Table2 | typeof Rows3
  > = { CARDS: LayoutGrid, TABLE: Table2, COMPACT: Rows3 };
  readonly pageSizes = COLLECTION_PAGE_SIZES;
  private readonly listState = inject(ListStateService);
  readonly filters = [
    { value: '', label: 'Todos' },
    { value: 'TODAY', label: 'Vencen hoy' },
    { value: 'UPCOMING', label: 'Próximos' },
    { value: 'OVERDUE', label: 'Vencidos' }
  ];
  private readonly destroyRef = inject(DestroyRef);
  private portfolioRequest?: Subscription;
  private historyRequest?: Subscription;
  private dailyRequest?: Subscription;
  daily: DailyCollectionSummary | null = null;
  dailyLoading = true;
  dailyError = '';
  historyItem: DelinquencyItem | null = null;
  history: CollectionHistory | null = null;
  historyLoading = false;
  historyError = '';
  get canViewActionReport(): boolean {
    return this.session.hasPermission('reports.view') && this.session.hasPermission('collections.view');
  }
  get canViewEffectiveness(): boolean {
    return this.session.hasPermission('reports.view') && this.session.hasPermission('payments.view');
  }
  get canViewLoans(): boolean { return this.session.hasPermission('loans.view'); }
  get canViewClients(): boolean { return this.session.hasPermission('clients.view'); }
  get canLinkPayment(): boolean { return this.session.hasPermission('payments.create') && this.session.hasPermission('collections.view'); }
  items: DelinquencyItem[] = [];
  status = '';
  listView: CollectionListView = 'TABLE';
  search = '';
  pageSize = 25;
  private readonly searchTerm = new Subject<string>();
  page = 1;
  total = 0;
  totalPages = 1;
  loading = true;
  error = '';
  formError = '';
  saving = false;
  selected: Pick<DelinquencyItem, 'id' | 'clientName' | 'loanNumber'> | null = null;
  model = this.emptyModel();

  get canCreate(): boolean { return this.session.hasPermission('collections.create'); }
  get canCaptureGeolocation(): boolean {
    return this.session.hasPermission('geolocation.capture');
  }

  /**
   * Filtros que el panel de trabajo pendiente sabe pedir por URL.
   *
   * Se traduce el nombre del aviso al valor que entiende esta pantalla. Las
   * promesas incumplidas y próximas no aparecen aquí a propósito: esta lista
   * filtra por vencimiento de cuota, no por estado de promesa, y hacerlas
   * pasar por «vencidos» mostraría un conjunto distinto del que anunció el
   * aviso. Prefiero abrir sin filtrar a filtrar por lo que no es.
   */
  private readonly filtrosPorNombre: Record<string, string> = {
    vencidas: 'OVERDUE',
    proximas: 'UPCOMING',
    hoy: 'TODAY'
  };

  ngOnInit(): void {
    // El filtro llega en la URL al entrar desde el panel de trabajo
    // pendiente. Se aplica antes de la primera carga: hacerlo después
    // enseñaría un instante la lista entera.
    const pedido = this.route.snapshot.queryParamMap.get('filtro') ?? '';
    const traducido: string | undefined = this.filtrosPorNombre[pedido];
    const buscarPedido = this.route.snapshot.queryParamMap.get('buscar') ?? '';
    if (traducido) this.status = traducido;
    else if (!buscarPedido) {
      // Sin filtro pedido por la URL, volver de una ficha conserva la vista.
      const saved = pickListState({ status: '', search: '', page: 1 }, this.listState.restore('collections'));
      if (this.filters.some(option => option.value === saved.status)) this.status = saved.status;
      this.search = saved.search;
      this.page = Math.max(1, Math.trunc(saved.page));
    }
    this.listView = readCollectionListView(this.leerPreferencia(
      COLLECTION_LIST_VIEW_STORAGE_KEY
    ));
    this.pageSize = readCollectionPageSize(this.leerPreferencia(
      COLLECTION_PAGE_SIZE_STORAGE_KEY
    ));
    /*
     * La búsqueda va al servidor, así que se espera a que la persona deje de
     * escribir: una consulta por tecla son ocho consultas para «altagracia»,
     * y las respuestas pueden llegar desordenadas.
     */
    this.searchTerm.pipe(
      debounceTime(300),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe((term) => {
      if (term === this.search) return;
      this.search = term;
      this.page = 1;
      this.load();
    });
    // Desde Mis tareas se llega con el préstamo ya escrito en la búsqueda:
    // la fila aparece sola, sin volver a buscarla.
    const buscar = this.route.snapshot.queryParamMap.get('buscar') ?? '';
    if (buscar) this.search = buscar;
    this.load();
    this.loadDaily();
  }

  onSearch(term: string): void { this.searchTerm.next(term); }

  setListView(view: CollectionListView): void {
    if (view === this.listView) return;
    this.listView = view;
    this.guardarPreferencia(COLLECTION_LIST_VIEW_STORAGE_KEY, view);
    // Cambiar de vista con la carga fallida es un intento de ver los datos:
    // se aprovecha para reintentar en vez de repintar el mismo error.
    if (this.error) this.load();
  }

  setPageSize(size: number): void {
    if (size === this.pageSize) return;
    this.pageSize = size;
    this.guardarPreferencia(COLLECTION_PAGE_SIZE_STORAGE_KEY, String(size));
    // Se vuelve a la primera: la página siete de veinticinco en veinticinco
    // no es la página siete de cien en cien.
    this.page = 1;
    this.load();
  }

  resetFilters(): void {
    this.searchTerm.next('');
    this.search = '';
    this.status = '';
    this.page = 1;
    this.load();
  }

  get hasFilters(): boolean {
    return Boolean(this.search.trim()) || Boolean(this.status);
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

  load(): void {
    this.portfolioRequest?.unsubscribe();
    this.loading = true;
    this.error = '';
    this.listState.remember('collections', { status: this.status, search: this.search, page: this.page });
    this.portfolioRequest = this.collectionsApi.delinquencyPortfolio(
      this.status, this.page, this.pageSize, this.search.trim()
    ).pipe(takeUntilDestroyed(this.destroyRef), finalize(() => {
      this.loading = false;
      if (!this.destroyRef.destroyed) this.cdr.detectChanges();
    })).subscribe({
      next: (response) => {
        this.items = response.items;
        this.total = response.pagination.total;
        this.totalPages = response.pagination.totalPages || 1;
      },
      error: (error) => this.error = apiErrorMessage(error, 'No pudimos cargar cobranza.')
    });
  }

  loadDaily(): void {
    this.dailyRequest?.unsubscribe();
    this.dailyLoading = true;
    this.dailyError = '';
    this.dailyRequest = this.collectionsApi.dailySummary().pipe(takeUntilDestroyed(this.destroyRef), finalize(() => {
      this.dailyLoading = false; this.cdr.markForCheck();
    })).subscribe({next: daily => { this.daily = daily; },error: error => {
      this.dailyError = apiErrorMessage(error,'No pudimos cargar el resumen diario.');
    }});
  }
  openHistory(item: DelinquencyItem): void {
    this.historyRequest?.unsubscribe();
    this.historyItem = item;
    this.history = null;
    this.historyError = '';
    this.historyLoading = true;
    this.historyRequest = this.collectionsApi.loanCollectionHistory(item.id).pipe(takeUntilDestroyed(this.destroyRef), finalize(() => {
      this.historyLoading = false; this.cdr.markForCheck();
    })).subscribe({next: history => { this.history = history; }, error: error => {
      this.historyError = apiErrorMessage(error,'No pudimos cargar el historial de cobranza.');
    }});
  }
  closeHistory(): void { this.historyRequest?.unsubscribe(); this.historyItem = null; this.history = null; }
  setStatus(status: string): void { this.status = status; this.page = 1; this.load(); }
  go(page: number): void {
    if (page < 1 || page > this.totalPages || page === this.page) return;
    this.page = page;
    this.load();
  }
  openAction(item: Pick<DelinquencyItem, 'id' | 'clientName' | 'loanNumber'>): void {
    if (!this.canCreate) return;
    this.selected = item;
    this.model = this.emptyModel();
    this.formError = '';
  }
  close(): void { if (!this.saving) this.selected = null; }
  backdrop(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) this.close();
  }
  saveAction(form: NgForm): void {
    if (!this.canCreate || !this.selected || form.invalid || this.saving) {
      form.control.markAllAsTouched();
      this.formError = 'Completa tipo y resultado.';
      return;
    }
    this.saving = true;
    const { location, ...model } = this.model;
    this.collectionsApi.createCollectionAction(this.selected.id, {
      ...model,
      nextFollowUpDate: this.model.nextFollowUpDate || null,
      evidenceIds: [],
      deviceId: `${this.brand.fileSlug()}-web`,
      ...(location ? { location } : {})
    }).pipe(finalize(() => {
      this.saving = false;
      if (!this.destroyRef.destroyed) this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.toast.success('Gestión registrada y auditada.');
        this.loadDaily();
        this.selected = null;
        this.load();
      },
      error: (error) => this.formError = apiErrorMessage(error, 'No pudimos registrar gestión.')
    });
  }
  money(value: number, currency: string): string { return formatMoney(value, currency); }
  risk(value: string): string { return riskLabel(value); }
  riskHint(value: string): string { return riskHint(value); }
  overdue(days: number): string { return overdueLabel(days); }
  charges(item: DelinquencyItem): number { return chargesTotal(item); }
  totalDue(item: DelinquencyItem): number { return totalDueNow(item); }
  pastDue(item: DelinquencyItem): boolean { return isPastDue(item); }
  private emptyModel() {
    return {
      actionType: 'CALL',
      outcome: '',
      nextFollowUpDate: '',
      notes: '',
      offlineId: crypto.randomUUID(),
      location: null as GeolocationCaptureDraft | null
    };
  }
}

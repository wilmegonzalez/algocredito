import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, inject, Input, OnInit } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { finalize, type Subscription } from 'rxjs';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { OperationalContextService } from '../../../core/operational-context.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { blobErrorBody } from '../../../shared/utils/blob-error';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import { MOVEMENT_STATE_LABELS, MOVEMENT_TYPE_FILTER_LABELS, formatCalendarDate, formatMoneyText } from '../accounts.labels';
import type {
  AccountMovementState, AccountMovementsDetail, AccountMovementsDetailFilters, AccountMovementsFilters, AccountMovementsSummary,
  AccountProduct
} from '../accounts.models';

const PAGE_SIZE = 25;

/**
 * Reporte de movimientos de cuentas por período (2026-11-10, decisión del propietario).
 *
 * Totales por tipo de movimiento y moneda, con el saldo contable de la cartera al inicio y al final, el detalle de
 * cada movimiento paginado en el servidor y un CSV del resultado. Cada movimiento cuenta en su fecha; un reverso
 * aparece como corrección en la fecha en que se hizo, así un período ya revisado no cambia. Los filtros de cuenta
 * (producto, sucursal, cuenta y moneda) valen para todo; el tipo y el estado solo acotan el detalle y el archivo, para
 * que el saldo inicial + neto = saldo final del resumen siga valiendo. Solo lectura: el servidor decide alcance
 * (sucursal y cartera) y permisos.
 */
@Component({
  selector: 'app-account-movements-report',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  templateUrl: './account-movements-report.component.html',
  styleUrl: './account-movements-report.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AccountMovementsReportComponent implements OnInit {
  private readonly api = inject(AccountsApi);
  private readonly files = inject(BrowserFileService);
  private readonly context = inject(OperationalContextService);
  private readonly branchSelection = inject(BranchSelectionService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  private readonly route = inject(ActivatedRoute);

  @Input() products: AccountProduct[] = [];
  @Input() canExport = false;

  readonly money = formatMoneyText;
  readonly calendar = formatCalendarDate;
  readonly typeOptions = Object.entries(MOVEMENT_TYPE_FILTER_LABELS);
  readonly stateOptions = Object.entries(MOVEMENT_STATE_LABELS) as Array<[AccountMovementState, string]>;
  filters = { from: '', to: '', productId: '', branchId: '', account: '', currency: '' };
  detailFilters: { type: string; state: '' | AccountMovementState } = { type: '', state: '' };
  summary: AccountMovementsSummary | null = null;
  detail: AccountMovementsDetail | null = null;
  page = 1;
  loading = false;
  detailLoading = false;
  error = '';
  detailError = '';
  exporting = false;
  exportError = '';
  private request?: Subscription;
  private detailRequest?: Subscription;

  ngOnInit() {
    const today = this.context.operationalDate();
    this.filters = { ...this.filters, from: `${today.slice(0, 8)}01`, to: today };
    this.applyLinkedFilters();
    this.load();
  }

  /**
   * Enlaces del panel de cuentas: período, producto, sucursal, moneda y tipo llegan por la dirección. Solo se aceptan
   * valores con la forma esperada; el servidor vuelve a validar y decide el alcance.
   */
  private applyLinkedFilters() {
    const query = this.route.snapshot.queryParamMap;
    const date = (key: string) => { const value = query.get(key); return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null; };
    const guid = (key: string) => { const value = query.get(key); return value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : ''; };
    const from = date('desde'), to = date('hasta'), currency = query.get('moneda'), type = query.get('tipo');
    this.filters = { ...this.filters, ...(from ? { from } : {}), ...(to ? { to } : {}), productId: guid('producto') || this.filters.productId,
      branchId: guid('sucursal') || this.filters.branchId, currency: currency && /^[A-Z]{3}$/.test(currency) ? currency : this.filters.currency };
    if (type && this.typeOptions.some(([code]) => code === type)) this.detailFilters = { ...this.detailFilters, type };
  }

  get branchOptions() { return this.branchSelection.context()?.branches ?? []; }
  /** Monedas de los productos: no se ofrece una moneda que ninguna cuenta puede tener. */
  get currencyOptions() { return [...new Set(this.products.map(product => product.currency))].sort(); }
  get accountInvalid() { return !!this.filters.account.trim() && !/^[A-Za-z0-9-]{1,40}$/.test(this.filters.account.trim()); }

  private query(): AccountMovementsFilters {
    const f = this.filters, account = f.account.trim();
    return { from: f.from, to: f.to, ...(f.productId ? { productId: f.productId } : {}), ...(f.branchId ? { branchId: f.branchId } : {}),
      ...(account ? { account } : {}), ...(f.currency ? { currency: f.currency } : {}) };
  }
  private detailQuery(): AccountMovementsDetailFilters {
    return { ...this.query(), ...(this.detailFilters.type ? { type: this.detailFilters.type } : {}),
      ...(this.detailFilters.state ? { state: this.detailFilters.state } : {}) };
  }
  get periodInvalid() { return !this.filters.from || !this.filters.to || this.filters.from > this.filters.to; }
  get lastPage() { return this.detail ? Math.max(1, Math.ceil(this.detail.total / this.detail.pageSize)) : 1; }
  get detailFiltered() { return !!this.detailFilters.type || !!this.detailFilters.state; }

  load() {
    if (this.periodInvalid) { this.error = 'Indica un período válido: la fecha inicial no puede ser posterior a la final.'; return; }
    if (this.accountInvalid) { this.error = 'El número de cuenta solo admite letras, números y guiones.'; return; }
    this.request?.unsubscribe();
    this.loading = true; this.error = ''; this.exportError = '';
    this.request = this.api.accountMovementsSummary(this.query())
      .pipe(finalize(() => { this.loading = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: summary => { this.summary = summary; },
        error: error => { this.summary = null; this.error = apiErrorMessage(error, 'No pudimos consultar los movimientos.'); }
      });
    this.loadDetail(1);
  }

  /** Detalle: una consulta nueva descarta la anterior, así una respuesta tardía no pisa la página vigente. */
  loadDetail(page = this.page) {
    if (this.periodInvalid || this.accountInvalid) return;
    this.detailRequest?.unsubscribe();
    this.page = page;
    this.detailLoading = true; this.detailError = ''; this.exportError = '';
    this.detailRequest = this.api.accountMovementsDetail({ ...this.detailQuery(), page, pageSize: PAGE_SIZE })
      .pipe(finalize(() => { this.detailLoading = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: detail => { this.detail = detail; },
        error: error => { this.detail = null; this.detailError = apiErrorMessage(error, 'No pudimos consultar el detalle de movimientos.'); }
      });
  }
  go(delta: number) { this.loadDetail(Math.min(this.lastPage, Math.max(1, this.page + delta))); }
  clearDetailFilters() { this.detailFilters = { type: '', state: '' }; this.loadDetail(1); }

  groupsOf(currency: string) { return this.summary?.groups.filter(group => group.currency === currency) ?? []; }
  get empty() { return !!this.summary && this.summary.totals.every(total => total.movements === 0); }
  plural(count: number, one: string, many: string) { return `${count} ${count === 1 ? one : many}`; }

  exportFile() {
    if (this.exporting || !this.canExport || this.periodInvalid || this.accountInvalid) return;
    this.exporting = true; this.exportError = '';
    const filters = this.detailQuery();
    this.api.exportAccountMovements(filters)
      .pipe(finalize(() => { this.exporting = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: blob => this.files.download(blob, `movimientos-cuentas-${filters.from}-a-${filters.to}.csv`),
        error: async (error: unknown) => {
          const body = await blobErrorBody(error);
          this.exportError = body?.code === 'ACCOUNT_MOVEMENTS_EXPORT_TOO_LARGE'
            ? `${body.message ?? 'El resultado tiene demasiados movimientos para un archivo.'}`
            : body?.message ?? 'No se pudo exportar el reporte de movimientos.';
          this.cdr.markForCheck();
        }
      });
  }
}

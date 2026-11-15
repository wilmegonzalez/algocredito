import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, inject, Input, OnInit } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import {
  LucideBadgePercent as BadgePercent, LucideClock3 as Clock3, LucidePiggyBank as PiggyBank, LucideReceipt as Receipt,
  LucideTrendingDown as TrendingDown, LucideTrendingUp as TrendingUp, LucideUserPlus as UserPlus, LucideUserRound as UserRound,
  LucideWallet as Wallet, LucideArrowDownToLine as ArrowDownToLine, LucideArrowUpFromLine as ArrowUpFromLine
} from '@lucide/angular';
import { finalize, type Subscription } from 'rxjs';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { OperationalContextService } from '../../../core/operational-context.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import { formatCalendarDate, formatMoneyText } from '../accounts.labels';
import type { AccountProduct, AccountsDashboard, AccountsDashboardBlock } from '../accounts.models';
import {
  CHART_HEIGHT, CHART_WIDTH, DASHBOARD_PRESETS, barChart, chartNumber, compactMoney, lineChart, matchingPreset, pointRange, presetRange,
  shareOf, signOf, type DashboardPreset
} from '../accounts-dashboard.logic';

/**
 * Panel de Cuentas de ahorro (2026-11-13): vista ejecutiva y operativa, propia del módulo y separada del inicio de la
 * aplicación. Solo consulta: el servidor agrega todo en PostgreSQL (saldos a la fecha de corte, movimientos del período,
 * puente del saldo, distribución por producto y sucursal) y decide el alcance del usuario. Cada moneda tiene su bloque;
 * nunca se suman monedas distintas. Los gráficos son SVG propios: sin dependencias nuevas.
 */
@Component({
  selector: 'app-accounts-dashboard',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, IconComponent],
  templateUrl: './accounts-dashboard.component.html',
  styleUrl: './accounts-dashboard.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AccountsDashboardComponent implements OnInit {
  private readonly api = inject(AccountsApi);
  private readonly context = inject(OperationalContextService);
  private readonly branchSelection = inject(BranchSelectionService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);

  @Input() products: AccountProduct[] = [];

  readonly icons = { Wallet, TrendingUp, TrendingDown, UserRound, UserPlus, Clock3, BadgePercent, Receipt, PiggyBank, ArrowDownToLine, ArrowUpFromLine };
  readonly presets = DASHBOARD_PRESETS;
  readonly money = formatMoneyText;
  readonly date = formatCalendarDate;
  readonly width = CHART_WIDTH;
  readonly height = CHART_HEIGHT;
  readonly sign = signOf;

  filters = { from: '', to: '', productId: '', branchId: '', currency: '' };
  data: AccountsDashboard | null = null;
  currencyIndex = 0;
  loading = false;
  error = '';
  private request?: Subscription;

  ngOnInit() {
    const today = this.context.operationalDate();
    this.filters = { ...this.filters, ...presetRange(today, 'MONTH') };
    this.load();
  }

  get branchOptions() { return this.branchSelection.context()?.branches ?? []; }
  get currencyOptions() { return [...new Set(this.products.map(product => product.currency))].sort(); }
  get periodInvalid() { return !this.filters.from || !this.filters.to || this.filters.from > this.filters.to; }
  get activePreset(): DashboardPreset | null { return matchingPreset(this.context.operationalDate(), this.filters.from, this.filters.to); }
  get block(): AccountsDashboardBlock | null { return this.data?.blocks[Math.min(this.currencyIndex, (this.data?.blocks.length ?? 1) - 1)] ?? null; }

  applyPreset(preset: DashboardPreset) {
    this.filters = { ...this.filters, ...presetRange(this.context.operationalDate(), preset) };
    this.load();
  }

  load() {
    if (this.periodInvalid) { this.error = 'Indica un período válido: la fecha inicial no puede ser posterior a la final.'; return; }
    this.request?.unsubscribe();
    this.loading = true; this.error = '';
    const f = this.filters;
    this.request = this.api.accountsDashboard({ from: f.from, to: f.to, ...(f.productId ? { productId: f.productId } : {}),
      ...(f.branchId ? { branchId: f.branchId } : {}), ...(f.currency ? { currency: f.currency } : {}) })
      .pipe(finalize(() => { this.loading = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: data => { this.data = data; this.currencyIndex = Math.min(this.currencyIndex, Math.max(0, data.blocks.length - 1)); this.cdr.markForCheck(); },
        error: error => { this.data = null; this.error = apiErrorMessage(error, 'No pudimos consultar el panel de cuentas.'); this.cdr.markForCheck(); }
      });
  }

  selectCurrency(index: number) { this.currencyIndex = index; this.cdr.markForCheck(); }

  /** Una cuenta puede ser nueva y sin movimientos: el panel distingue «sin datos» de «sin cuentas en el alcance». */
  get empty() { return !!this.data && this.data.blocks.length === 0; }

  // ---- Gráficos (derivados del bloque elegido; se recalculan solo cuando cambia) ----
  private cache?: { block: AccountsDashboardBlock; view: ReturnType<AccountsDashboardComponent['buildView']> };
  get view() {
    const block = this.block;
    if (!block) return null;
    if (this.cache?.block !== block) this.cache = { block, view: this.buildView(block) };
    return this.cache.view;
  }
  private buildView(block: AccountsDashboardBlock) {
    const labelOf = (index: number) => pointRange(block.series[index]!, formatCalendarDate);
    const balance = lineChart(block.series.map(p => chartNumber(p.balance)));
    const flows = barChart([
      { values: block.series.map(p => chartNumber(p.deposits)), labels: block.series.map(p => formatMoneyText(p.deposits)) },
      { values: block.series.map(p => chartNumber(p.withdrawals)), labels: block.series.map(p => formatMoneyText(p.withdrawals)) }
    ], labelOf);
    const net = barChart([{ values: block.series.map(p => chartNumber(p.netCapture)), labels: block.series.map(p => formatMoneyText(p.netCapture)) }], labelOf);
    const openings = barChart([{ values: block.series.map(p => p.newAccounts), labels: block.series.map(p => String(p.newAccounts)) }], labelOf);
    const first = block.series[0], last = block.series.at(-1);
    return {
      balance, flows, net, openings, products: shareOf(block.byProduct),
      branches: block.byBranch, branchMax: Math.max(1, ...block.byBranch.map(row => Math.abs(chartNumber(row.balance)))),
      openedTotal: block.series.reduce((sum, p) => sum + p.newAccounts, 0),
      axisStart: first ? formatCalendarDate(first.start) : '', axisEnd: last ? formatCalendarDate(last.end) : '',
      compact: compactMoney,
      hasFlows: block.series.some(p => chartNumber(p.deposits) > 0 || chartNumber(p.withdrawals) > 0)
    };
  }
  ratio(value: string, max: number) { return Math.min(100, Math.abs(chartNumber(value)) / max * 100); }
  range = pointRange;
  trackIndex = (index: number) => index;

  // ---- Enlaces a los reportes y listados existentes (conservan los filtros del panel) ----
  movementsLink(type?: string): Record<string, string> {
    const f = this.filters, b = this.block;
    return { pestana: 'movements', desde: f.from, hasta: f.to, ...(f.productId ? { producto: f.productId } : {}),
      ...(f.branchId ? { sucursal: f.branchId } : {}), ...(b ? { moneda: b.currency } : {}), ...(type ? { tipo: type } : {}) };
  }
  accountsLink(extra: Record<string, string>): Record<string, string | null> {
    return { pestana: null, ...extra };
  }
}

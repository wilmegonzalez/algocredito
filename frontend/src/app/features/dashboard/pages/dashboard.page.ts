import { AppDatePipe } from '../../../shared/format/format.pipes';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { quantity } from '../../../shared/format/number-format';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, inject, OnDestroy, OnInit } from '@angular/core';
import { finalize, Subscription } from 'rxjs';
import { Router, RouterLink } from '@angular/router';
import {
  LucideBanknote as Banknote, LucideCircleAlert as CircleAlert,
  LucideLandmark as Landmark, LucideTrendingUp as TrendingUp,
  LucideUsers as Users, LucideChevronRight as ChevronRight,
  LucideWallet as Wallet, LucideSettings2 as Settings2, LucideArrowUp as ArrowUp,
  LucideArrowDown as ArrowDown, LucideEye as Eye, LucideEyeOff as EyeOff,
  LucideClipboardCheck as ClipboardCheck, LucideHandshake as Handshake,
  LucideListTodo as ListTodo, LucideReceiptText as ReceiptText, LucideVault as Vault
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { SessionService } from '../../../core/session.service';
import { formatMoney, formatMoneyBreakdown } from '../../../shared/utils/currency';
import type { CurrencyAmount } from '../../../shared/models/common.models';
import { StatusBadgeComponent, type StatusTone } from '../../../shared/ui/status-badge.component';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { shortMonthLabel, statusLabel } from '../../../shared/utils/ui-language';
import { DashboardApiService } from '../data-access/dashboard-api.service';
import { OperationsApiService } from '../../operations/data-access/operations-api.service';
import { PendingWorkBannerComponent } from '../../operations/components/pending-work-banner.component';
import { CashierWorkspaceComponent } from '../components/cashier-workspace.component';
import type { PendingWork } from '../../operations/models/operations.models';
import type {
  DashboardData, DashboardRecentLoan, HomeData, HomeFunctionCode, HomeRegisterState
} from '../models/dashboard.models';
import {
  homeLayoutStorageKey, moveHomeWidget, parseStoredLayout, resolveHomeLayout,
  serializeHomeLayout, toggleHomeWidget, type HomeWidgetLayout
} from '../domain/home-widgets';
import { greeting } from '../../../shared/utils/greeting';
import { apiErrorMessage } from '../../../shared/utils/ui-error';

/**
 * Inicio orientado al trabajo de quien entra.
 *
 * El servidor decide la función operativa y las acciones (con sus motivos
 * cuando están bloqueadas); esta pantalla solo las ordena. Cuatro preguntas
 * en este orden: dónde estoy, qué tengo pendiente, qué requiere atención y
 * qué puedo hacer ahora.
 *
 * El resumen numérico general (`/dashboard`) solo se pide para la función
 * General: un cajero no necesita la cartera de la empresa para trabajar.
 */
@Component({
  standalone: true,
  imports: [AppDatePipe, PageHeaderComponent,
    CommonModule, RouterLink, IconComponent, StatusBadgeComponent, EmptyStateComponent,
    PendingWorkBannerComponent, CashierWorkspaceComponent
  ],
  templateUrl: './dashboard.page.html',
  styleUrl: './dashboard.page.scss'
})
export class DashboardPage implements OnInit, OnDestroy {
  private readonly dashboardApi = inject(DashboardApiService);
  private readonly operationsApi = inject(OperationsApiService);
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  readonly icons = {
    Banknote, CircleAlert, Landmark, TrendingUp, Users, ChevronRight,
    Wallet, Settings2, ArrowUp, ArrowDown, Eye, EyeOff, ClipboardCheck, Handshake,
    ListTodo, ReceiptText, Vault
  };
  loading = true;
  error = '';
  metricsLoading = false;
  metricsError = '';
  pendingError = '';
  private reads = new Subscription();
  home: HomeData | null = null;
  data: DashboardData | null = null;
  collectionMonths: 3 | 6 = 6;
  monthlyCollectionScale = 0;
  /**
   * Trabajo que espera acción para la función General. Se carga aparte del
   * resto del panorama: si una consulta pesada tarda, lo urgente ya está en
   * pantalla.
   */
  pendingWork: PendingWork | null = null;
  layout: HomeWidgetLayout[] = [];
  customizing = false;

  get firstName(): string { return this.session.session()?.user?.name?.split(' ')[0] ?? ''; }
  get userName(): string { return this.session.session()?.user?.name ?? ''; }
  get greeting(): string { return greeting(this.session.session()?.organization?.timezone); }
  get currency(): string { return this.session.session()?.organization?.currency ?? 'DOP'; }
  get functionCode(): HomeFunctionCode { return this.home?.functionCode ?? 'GENERAL'; }

  /** «Buenos días, María · CJ-000027». */
  get title(): string {
    const code = this.home?.identity.cashierCode;
    return `${this.greeting}, ${this.firstName}${code ? ` · ${code}` : ''}`;
  }

  get eyebrow(): string {
    return ({
      CASHIER: 'CAJERO',
      CASH_OFFICER: 'OFICIAL DE CAJA',
      BUSINESS_OFFICER: 'OFICIAL DE NEGOCIOS',
      GENERAL: 'PANORAMA GENERAL'
    } as const)[this.functionCode];
  }

  /** Dónde está: sucursal y caja, o sucursal, o el día. */
  get context(): string {
    const home = this.home;
    if (!home) return '';
    const parts: string[] = [];
    if (home.functionCode === 'CASHIER') {
      // El puesto ya dice sucursal, caja y fecha; el encabezado no lo repite.
      return 'Tu puesto de caja, tal como está ahora.';
    } else if (home.functionCode === 'CASH_OFFICER') {
      parts.push(home.cashOfficer?.branchName ?? home.identity.branchName ?? 'Sin sucursal habilitada');
    } else if (home.identity.branchName) {
      parts.push(home.identity.branchName);
    }
    parts.push(`Fecha operativa ${this.dateLabel(home.operationalDate)}`);
    return parts.join(' · ');
  }

  get attention(): number {
    return (this.home?.pending ?? []).filter((item) => item.severity === 'CRITICAL').length;
  }

  get hasSecondaryWidgets(): boolean {
    return this.layout.some((widget) => !widget.locked);
  }

  ngOnInit(): void { this.load(); }
  ngOnDestroy(): void { this.reads.unsubscribe(); }

  load(): void {
    this.reads.unsubscribe();
    this.reads = new Subscription();
    this.home = null;
    this.data = null;
    this.pendingWork = null;
    this.metricsLoading = false;
    this.metricsError = '';
    this.pendingError = '';
    this.loading = true;
    this.error = '';
    this.reads.add(this.dashboardApi.home().pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (home) => {
        this.home = home;
        this.layout = this.loadLayout(home.functionCode);
        if (home.functionCode === 'GENERAL') this.loadGeneral();
      },
      error: (error) => { this.error = apiErrorMessage(error, 'Inténtalo nuevamente.'); }
    }));
  }

  /** Solo la función General necesita el resumen y el centro de tareas. */
  private loadGeneral(): void {
    this.loadPendingWork();
    this.loadMetrics();
  }

  loadPendingWork(): void {
    if (this.home?.functionCode !== 'GENERAL') return;
    this.pendingError = '';
    this.reads.add(this.operationsApi.pendingWork().subscribe({
      next: (work) => {
        this.pendingWork = work;
        this.cdr.detectChanges();
      },
      error: (error) => {
        this.pendingError = apiErrorMessage(error, 'Inténtalo nuevamente.');
        this.cdr.detectChanges();
      }
    }));
  }

  loadMetrics(): void {
    if (this.home?.functionCode !== 'GENERAL' || !this.canSeeGeneralNumbers || this.metricsLoading) return;
    this.metricsError = '';
    this.metricsLoading = true;
    this.reads.add(this.dashboardApi.dashboard().pipe(finalize(() => {
      this.metricsLoading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (data) => {
        this.data = data;
        this.monthlyCollectionScale = Math.max(0, ...data.monthlyCollections.map(month => month.amount));
        this.cdr.detectChanges();
      },
      error: (error) => { this.metricsError = apiErrorMessage(error, 'Inténtalo nuevamente.'); }
    }));
  }

  // --- Permisos que gobiernan los bloques generales -------------------------
  get canSeeGeneralNumbers(): boolean {
    return this.session.hasPermission('loans.view') || this.session.hasPermission('collections.view')
      || this.session.hasPermission('payments.view');
  }
  get canSeeLoans(): boolean { return this.session.hasPermission('loans.view'); }
  get canSeeCollections(): boolean {
    return this.session.hasPermission('collections.view') || this.session.hasPermission('loans.view');
  }
  get canOpenCollections(): boolean { return this.session.hasPermission('collections.view'); }
  get canSeeClients(): boolean { return this.session.hasPermission('clients.view'); }
  get canSeePayments(): boolean { return this.session.hasPermission('payments.view'); }

  // --- Bloques ---------------------------------------------------------------
  visible(id: string): boolean {
    const widget = this.layout.find((item) => item.id === id);
    return widget ? !widget.hidden : false;
  }

  toggleWidget(id: string): void {
    this.layout = toggleHomeWidget(this.layout, id);
    this.saveLayout();
  }

  moveWidget(id: string, direction: -1 | 1): void {
    this.layout = moveHomeWidget(this.layout, id, direction);
    this.saveLayout();
  }

  private loadLayout(functionCode: HomeFunctionCode): HomeWidgetLayout[] {
    let raw: string | null = null;
    try { raw = localStorage.getItem(homeLayoutStorageKey(functionCode)); } catch { raw = null; }
    return resolveHomeLayout(functionCode, parseStoredLayout(raw));
  }

  private saveLayout(): void {
    try {
      localStorage.setItem(
        homeLayoutStorageKey(this.functionCode),
        JSON.stringify(serializeHomeLayout(this.layout))
      );
    } catch {
      // Sin almacenamiento la preferencia dura lo que dura la pantalla.
    }
  }

  // --- Presentación ----------------------------------------------------------
  money(value: number | string, currency = this.currency): string {
    return formatMoney(Number(value), currency);
  }
  moneyBreakdown(values: CurrencyAmount[]): string {
    return formatMoneyBreakdown(values, this.currency);
  }
  /** Importes por moneda tal como llegan del servidor (texto exacto). */
  amounts(values: { currency: string; amount: string }[]): string {
    if (!values.length) return this.money(0);
    return values.map((item) => this.money(item.amount, item.currency)).join(' · ');
  }
  collectionWidth(amount: number): number {
    return this.monthlyCollectionScale > 0 ? amount / this.monthlyCollectionScale * 100 : 0;
  }
  progress(loan: DashboardRecentLoan): number | null {
    return loan.capitalRepayment?.state === 'AVAILABLE' ? loan.capitalRepayment.percentage : null;
  }
  capitalProgressText(loan: DashboardRecentLoan): string {
    if (loan.capitalRepayment?.state === 'INCONSISTENT') return 'Datos inconsistentes';
    const value = this.progress(loan);
    return value === null ? 'No disponible' : `${quantity(value, 4)} %`;
  }
  openLoan(loanId: string, event: Event): void {
    const target = event.target;
    if (target instanceof Element && target.closest(
      'a, button, input, select, textarea, [role="button"], [data-row-action]'
    )) return;
    event.preventDefault();
    void this.router.navigate(['/prestamos', loanId]);
  }
  initials(name: string): string { return name.split(' ').slice(0, 2).map((x) => x[0]).join('').toUpperCase(); }
  status(value: string): string {
    return statusLabel(value);
  }
  isOverdue(date: string): boolean {
    return date.slice(0, 10) < (this.data?.operationalDate ?? this.home?.operationalDate ?? this.operationalDate());
  }
  day(date: string): string { return new Date(`${date}T12:00:00`).toLocaleDateString('es-DO', { day: '2-digit' }); }
  month(date: string): string { return new Date(`${date}T12:00:00`).toLocaleDateString('es-DO', { month: 'short' }); }
  monthLabel(value: string): string {
    return shortMonthLabel(value);
  }
  dateLabel(date: string): string {
    return new Date(`${date}T12:00:00`).toLocaleDateString('es-DO', { day: 'numeric', month: 'long' });
  }

  /** Estado de una caja para el oficial, con texto y tono. */
  registerState(state: HomeRegisterState): { label: string; tone: StatusTone } {
    return ({
      NOT_OPENED: { label: 'Sin abrir', tone: 'NEUTRAL' },
      PENDING_FUNDING: { label: 'Espera fondo', tone: 'WARNING' },
      OPEN: { label: 'Abierta', tone: 'POSITIVE' },
      CLOSURE_PENDING: { label: 'Cierre por revisar', tone: 'WARNING' },
      APPROVED: { label: 'Aprobada, por cerrar', tone: 'INFO' },
      REJECTED: { label: 'Cierre rechazado', tone: 'NEGATIVE' },
      CLOSED: { label: 'Cerrada', tone: 'NEUTRAL' }
    } as const)[state];
  }

  severityTone(severity: 'INFO' | 'WARNING' | 'CRITICAL'): StatusTone {
    return severity === 'CRITICAL' ? 'NEGATIVE' : severity === 'WARNING' ? 'WARNING' : 'INFO';
  }

  private operationalDate(): string {
    const timeZone = this.session.session()?.organization.timezone
      ?? 'America/Santo_Domingo';
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${values['year']}-${values['month']}-${values['day']}`;
  }
}

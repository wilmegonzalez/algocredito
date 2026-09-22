import { CommonModule } from '@angular/common';
import { IdempotencyKeysService } from '../../../shared/services/idempotency-keys.service';
import { ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { finalize, forkJoin } from 'rxjs';
import {
  LucideBadgePercent as BadgePercent, LucideHistory as History,
  LucideCircleAlert as CircleAlert, LucideCheck as Check,
  LucideLayers as Layers, LucideRefreshCw as RefreshCw,
  LucideSearch as Search, LucideTable2 as Table2
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import {
  WAIVER_TABS,
  WAIVER_TAB_STORAGE_KEY,
  WAIVER_VIEWS,
  WAIVER_VIEW_STORAGE_KEY,
  readWaiverTab,
  readWaiverView,
  visibleLateFeeTotal,
  visibleWaiverLoans,
  waiverInstallmentCount,
  waiverRows,
  type WaiverRow,
  type WaiverTab,
  type WaiverView
} from '../domain/late-fee-waivers.logic';
import { ConfirmationService } from '../../../core/confirmation.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { money } from '../../../shared/format/number-format';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { CollectionsApiService } from '../data-access/collections-api.service';
import type {
  LateFeeInstallment, LateFeeLoan, LateFeeWaiver, LateFeeWorkbench
} from '../models/collections.models';

/** Lo mínimo que hay que escribir para justificar una condonación. */
const MOTIVO_MINIMO = 10;

@Component({
  standalone: true,
  imports: [
    CommonModule, FormsModule, IconComponent,
    PageHeaderComponent, PaginationBarComponent
  ],
  templateUrl: './late-fee-waivers.page.html',
  styleUrl: './late-fee-waivers.page.scss'
})
export class LateFeeWaiversPage implements OnInit {
  private readonly api = inject(CollectionsApiService);
  private readonly keys = inject(IdempotencyKeysService);
  private readonly session = inject(SessionService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  readonly icons = {
    BadgePercent, History, CircleAlert, Check, Layers, Table2, Search, RefreshCw
  };
  readonly money = money;
  readonly motivoMinimo = MOTIVO_MINIMO;
  readonly tabs = WAIVER_TABS;
  readonly views = WAIVER_VIEWS;
  readonly viewIcons: Record<WaiverView, typeof Layers | typeof Table2> = {
    BY_LOAN: Layers, ALL: Table2
  };

  loading = true;
  error = '';
  workbench: LateFeeWorkbench | null = null;
  waivers: LateFeeWaiver[] = [];
  /** Qué mitad de la pantalla se está mirando. */
  tab: WaiverTab = 'PENDING';
  view: WaiverView = 'BY_LOAN';
  search = '';
  /*
   * El historial se pagina en el servidor. Antes se pedía la primera página y
   * se enseñaba tal cual: con más de veinte condonaciones, el resto no existía
   * para quien mirara esta pantalla.
   */
  waiverPage = 1;
  readonly waiverPageSize = 20;
  waiverTotal = 0;
  waiverTotalPages = 1;

  /** Cuota que se está condonando, o `null` si no hay ninguna abierta. */
  seleccion: { loan: LateFeeLoan; installment: LateFeeInstallment } | null = null;
  importe = 0;
  motivo = '';
  guardando = false;

  ngOnInit(): void {
    this.tab = readWaiverTab(this.leerPreferencia(WAIVER_TAB_STORAGE_KEY));
    this.view = readWaiverView(this.leerPreferencia(WAIVER_VIEW_STORAGE_KEY));
    this.load();
  }

  setTab(tab: WaiverTab): void {
    if (tab === this.tab) return;
    this.tab = tab;
    this.guardarPreferencia(WAIVER_TAB_STORAGE_KEY, tab);
  }

  setView(view: WaiverView): void {
    if (view === this.view) return;
    this.view = view;
    this.guardarPreferencia(WAIVER_VIEW_STORAGE_KEY, view);
  }

  /** Los préstamos con mora que pasan la búsqueda. */
  get loans(): LateFeeLoan[] {
    return visibleWaiverLoans(this.workbench?.items ?? [], this.search);
  }

  /** Todas las cuotas de esos préstamos, la de más mora primero. */
  get rows(): WaiverRow[] {
    return waiverRows(this.loans);
  }

  get visibleInstallments(): number {
    return waiverInstallmentCount(this.loans);
  }

  /** La mora de lo que se ve, que con búsqueda no es la de la cartera. */
  get visibleTotal(): number {
    return visibleLateFeeTotal(this.loans);
  }

  get filtrando(): boolean { return Boolean(this.search.trim()); }

  limpiarBusqueda(): void { this.search = ''; }

  irAPagina(page: number): void {
    if (page < 1 || page > this.waiverTotalPages || page === this.waiverPage) return;
    this.waiverPage = page;
    this.load();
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
    this.loading = true;
    this.error = '';
    forkJoin({
      workbench: this.api.lateFeeWorkbench(),
      waivers: this.api.lateFeeWaivers(this.waiverPage, this.waiverPageSize)
    }).pipe(finalize(() => { this.loading = false; this.cdr.markForCheck(); }))
      .subscribe({
        next: ({ workbench, waivers }) => {
          this.workbench = workbench;
          this.waivers = waivers.items;
          this.waiverTotal = waivers.pagination.total;
          this.waiverTotalPages = waivers.pagination.totalPages || 1;
        },
        error: (e) => {
          this.error = apiErrorMessage(e, 'No pudimos cargar la mora pendiente.');
        }
      });
  }

  get puedeCondonar(): boolean {
    return this.session.hasPermission('collections.late-fee.waive');
  }

  abrir(loan: LateFeeLoan, installment: LateFeeInstallment): void {
    // Se propone el total: condonar de más no se puede, y condonar el saldo
    // entero es lo que se hace casi siempre.
    this.seleccion = { loan, installment };
    this.importe = installment.lateFeeOutstanding;
    this.motivo = '';
  }

  cerrar(): void { this.seleccion = null; this.motivo = ''; }

  get motivoValido(): boolean {
    return this.motivo.trim().length >= MOTIVO_MINIMO;
  }

  get importeValido(): boolean {
    const s = this.seleccion;
    if (!s) return false;
    return this.importe > 0 && this.importe <= s.installment.lateFeeOutstanding;
  }

  /*
   * Condonar perdona dinero y no se puede deshacer, así que el último paso es
   * una confirmación aparte, con la cifra y la cuota delante. El formulario
   * recoge la decisión; esto la ejecuta.
   */
  async confirmar(): Promise<void> {
    const s = this.seleccion;
    if (!s || !this.motivoValido || !this.importeValido || this.guardando) return;
    const total = this.importe >= s.installment.lateFeeOutstanding;
    const confirmado = await this.confirmation.ask({
      title: 'Confirmar condonación de mora',
      message: `Se perdonará ${money(this.importe)} de mora en la cuota `
        + `#${s.installment.installmentNumber} de ${s.loan.clientName}.`,
      /*
       * «Toda la mora pendiente» es toda la de hoy. Decir solo eso hace
       * esperar una cuota limpia, y la mora del día siguiente se lee como un
       * fallo. El importe diario va delante para que la sorpresa no exista.
       */
      detail: (total
        ? `${s.loan.loanNumber} · condona toda la mora acumulada hasta hoy.`
        : `${s.loan.loanNumber} · quedarán `
          + `${money(s.installment.lateFeeOutstanding - this.importe)} de mora.`)
        + (s.installment.lateFeeDaily > 0
          ? ` Seguirá sumando ${money(s.installment.lateFeeDaily)} por día`
            + ' mientras la cuota siga vencida.'
          : '')
        + ' No se puede deshacer ni editar.',
      confirmLabel: 'Condonar mora',
      tone: 'danger'
    });
    if (!confirmado) return;
    this.guardando = true;
    // Misma clave mientras dure este intento sobre esta cuota: reintentar
    // tras un corte de red no condona dos veces. Se libera al confirmar.
    const waiverScope = `late-fee-waiver:${s.installment.id}`;
    this.api.waiveLateFee(s.loan.loanId, {
      installmentId: s.installment.id,
      amount: this.importe,
      reason: this.motivo.trim(),
      idempotencyKey: this.keys.keyFor(waiverScope)
    }).pipe(finalize(() => { this.guardando = false; this.cdr.markForCheck(); }))
      .subscribe({
        next: () => {
          this.keys.release(waiverScope);
          this.toast.success(
            `Mora condonada: ${money(this.importe)} en la cuota `
            + `#${s.installment.installmentNumber}.`
          );
          this.cerrar();
          this.load();
        },
        error: (e) => {
          this.toast.error(apiErrorMessage(e, 'No pudimos condonar la mora.'));
        }
      });
  }

  /** Si la condonación cubrió toda la mora que había en ese momento. */
  fueTotal(waiver: LateFeeWaiver): boolean {
    return waiver.amount >= waiver.accruedAtWaiver;
  }
}

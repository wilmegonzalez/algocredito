import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  LucideLayoutGrid as LayoutGrid,
  LucideRows3 as Rows3,
  LucideTable2 as Table2,
  LucideBan as Ban,
  LucideCheckCircle2 as CheckCircle2,
  LucideDownload as Download,
  LucideEye as Eye,
  LucidePrinter as Printer,
  LucideHandCoins as HandCoins,
  LucidePlus as Plus,
  LucideReceiptText as ReceiptText,
  LucideSearch as Search
} from '@lucide/angular';
import type { CurrencyAmount } from '../../../shared/models/common.models';
import { IconComponent } from '../../../shared/ui/icon.component';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import { formatMoney, formatMoneyBreakdown } from '../../../shared/utils/currency';
import {
  paymentAttributionNote,
  paymentCollectorName,
  paymentKindTone,
  paymentListTypeLabel,
  paymentMethodLabel,
  personInitials
} from '../domain/payments-page.logic';
import type { Payment } from '../models/payments.models';
import {
  PAYMENT_LIST_VIEWS,
  PAYMENT_LIST_VIEW_STORAGE_KEY,
  PAYMENT_PAGE_SIZES,
  PAYMENT_STATUS_FILTERS,
  readPaymentListView,
  type PaymentListView,
  type PaymentStatusFilter
} from '../domain/payments-list.logic';

@Component({
  selector: 'app-payments-overview',
  standalone: true,
  imports: [EmptyStateComponent, AppDatePipe, StatusBadgeComponent, 
    CommonModule, FormsModule, IconComponent,
    PageHeaderComponent, PaginationBarComponent
  ],
  templateUrl: './payments-overview.component.html',
  styleUrl: './payments-overview.component.scss'
})
export class PaymentsOverviewComponent {
  @Input({ required: true }) payments: readonly Payment[] = [];
  @Input({ required: true }) loading = false;
  @Input({ required: true }) loadError = '';
  @Input({ required: true }) search = '';
  @Input({ required: true }) canCreate = false;
  @Input({ required: true }) canVoid = false;
  @Input({ required: true }) totalByCurrency: readonly CurrencyAmount[] = [];
  @Input({ required: true }) todayTotalByCurrency: readonly CurrencyAmount[] = [];
  @Input({ required: true }) availableReceiptCount = 0;
  @Input({ required: true }) defaultCurrency = 'DOP';
  @Input() page = 1;
  @Input() totalPages = 1;
  /** Pagos que cumplen el filtro, no los de esta página. */
  @Input() total = 0;
  @Input() pageSize = 25;
  @Input() status: PaymentStatusFilter = '';
  /** «Mis recibos»: solo lo que atendió quien entra, en una vista simple. */
  @Input() mine = false;
  /** Día operativo elegido (YYYY-MM-DD) o vacío para todos. */
  @Input() date = '';
  /** Día operativo de hoy, para el atajo «Hoy». */
  @Input() today = '';

  @Output() readonly pageChange = new EventEmitter<number>();
  @Output() readonly searchChange = new EventEmitter<string>();
  @Output() readonly createRequested = new EventEmitter<void>();
  @Output() readonly retryRequested = new EventEmitter<void>();
  @Output() readonly exportRequested = new EventEmitter<void>();
  @Output() readonly receiptRequested = new EventEmitter<Payment>();
  @Output() readonly voidRequested = new EventEmitter<Payment>();
  @Output() readonly statusChange = new EventEmitter<PaymentStatusFilter>();
  @Output() readonly pageSizeChange = new EventEmitter<number>();
  @Output() readonly mineChange = new EventEmitter<boolean>();
  @Output() readonly dateChange = new EventEmitter<string>();
  @Output() readonly printRequested = new EventEmitter<Payment>();

  get isToday(): boolean { return Boolean(this.today) && this.date === this.today; }

  readonly statusFilters = PAYMENT_STATUS_FILTERS;
  readonly listViews = PAYMENT_LIST_VIEWS;
  readonly pageSizes = PAYMENT_PAGE_SIZES;
  listView: PaymentListView = readPaymentListView(this.leerVista());

  setListView(view: PaymentListView): void {
    if (view === this.listView) return;
    this.listView = view;
    try {
      localStorage.setItem(PAYMENT_LIST_VIEW_STORAGE_KEY, view);
    } catch {
      // Preferencia de presentación: perderla no cambia ningún dato.
    }
  }

  /*
   * El almacenamiento del navegador puede fallar —modo privado, permisos del
   * sitio— y quedarse sin recordar la vista no es motivo para no dibujar la
   * pantalla: se sigue con la tabla.
   */
  private leerVista(): string | null {
    try {
      return localStorage.getItem(PAYMENT_LIST_VIEW_STORAGE_KEY);
    } catch {
      return null;
    }
  }

  readonly icons = {
    Ban,
    CheckCircle2,
    Download,
    Eye,
    Printer,
    HandCoins,
    Plus,
    ReceiptText,
    Search,
    LayoutGrid,
    Table2,
    Rows3
  };
  readonly initials = personInitials;
  readonly methodLabel = paymentMethodLabel;
  readonly paymentTypeLabel = paymentListTypeLabel;
  readonly kindTone = paymentKindTone;
  readonly viewIcons: Record<
    PaymentListView, typeof LayoutGrid | typeof Table2 | typeof Rows3
  > = { CARDS: LayoutGrid, TABLE: Table2, COMPACT: Rows3 };
  readonly collectorName = paymentCollectorName;
  readonly attributionNote = paymentAttributionNote;

  money(value: number, currency: string): string {
    return formatMoney(value, currency);
  }

  moneyBreakdown(values: readonly CurrencyAmount[]): string {
    return formatMoneyBreakdown([...values], this.defaultCurrency);
  }
}

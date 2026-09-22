import { CommonModule } from '@angular/common';
import { IdempotencyKeysService } from '../../../shared/services/idempotency-keys.service';
import {
  ChangeDetectorRef,
  Component,
  inject,
  Input,
  OnChanges,
  SimpleChanges
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { finalize } from 'rxjs';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { formatMoney } from '../../../shared/utils/currency';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import type { AmortizationResponse, AmortizationStatus, AmortizationView } from '../models/loans.models';
import { ConfirmationService } from '../../../core/confirmation.service';
import { SessionService } from '../../../core/session.service';
import { LoansApiService } from '../data-access/loans-api.service';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';

@Component({
  selector: 'app-amortization-schedule',
  standalone: true,
  imports: [StatusBadgeComponent, CommonModule, FormsModule, RouterLink],
  templateUrl: './amortization-schedule.component.html',
  styleUrl: './amortization-schedule.component.scss'
})
export class AmortizationScheduleComponent implements OnChanges {
  private readonly loansApi = inject(LoansApiService);
  private readonly keys = inject(IdempotencyKeysService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly session = inject(SessionService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly browserFiles = inject(BrowserFileService);

  @Input({ required: true }) loanId = '';
  @Input() currency = 'DOP';

  data: AmortizationResponse | null = null;
  loading = true;
  exporting = false;
  error = '';
  view: AmortizationView = 'EXECUTION';
  status: AmortizationStatus | '' = '';
  from = '';
  to = '';
  expanded = new Set<string>();

  /*
   * Condonación de mora.
   *
   * Vive aquí y no en una pantalla aparte porque es donde se ve la mora: pedir
   * que alguien vaya a otro sitio a escribir el número de cuota que acaba de
   * leer es invitar a equivocarse de cuota.
   */
  waiving: { id: string; number: number; accrued: number } | null = null;
  waiveAmount: number | null = null;
  waiveReason = '';
  waiveError = '';
  savingWaiver = false;

  get canWaiveLateFee(): boolean {
    return this.session.hasPermission('collections.late-fee.waive');
  }

  /**
   * Lo que queda por cobrar o condonar de mora en esta cuota.
   *
   * Lo calcula el backend con el mismo motor que aplica el cobro: aquí solo
   * se lee. Restarlo en la pantalla dejaba fuera lo condonado desde el banco
   * de condonaciones, y la tabla seguía ofreciendo «Condonar» sobre una mora
   * que ya estaba perdonada.
   */
  outstandingLateFee(item: { lateFeeOutstanding: number }): number {
    return Math.max(0, Number(item.lateFeeOutstanding));
  }

  openWaiver(item: {
    id: string; installmentNumber: number; lateFeeOutstanding: number;
  }): void {
    const pendiente = this.outstandingLateFee(item);
    this.waiving = {
      id: item.id, number: item.installmentNumber, accrued: pendiente
    };
    // Se propone el total pendiente: condonar la mora entera es el caso
    // habitual, y dejar el campo vacío obliga a teclear una cifra que ya está
    // en pantalla.
    this.waiveAmount = pendiente;
    this.waiveReason = '';
    this.waiveError = '';
  }

  closeWaiver(): void {
    this.waiving = null;
    this.waiveError = '';
  }

  async confirmWaiver(): Promise<void> {
    if (!this.waiving || this.savingWaiver) return;
    const monto = Number(this.waiveAmount);
    if (!Number.isFinite(monto) || monto <= 0) {
      this.waiveError = 'Indica cuánta mora se condona.';
      return;
    }
    if (monto > this.waiving.accrued) {
      this.waiveError = 'No puedes condonar más mora de la que la cuota debe.';
      return;
    }
    if (this.waiveReason.trim().length < 10) {
      this.waiveError = 'Explica en al menos diez caracteres por qué se condona.';
      return;
    }
    // Mismo último paso que en la pantalla de condonaciones: perdonar dinero
    // se confirma aparte, con la cifra delante, y no se puede deshacer.
    const restante = this.waiving.accrued - monto;
    const confirmado = await this.confirmation.ask({
      title: 'Confirmar condonación de mora',
      message: `Se perdonará ${this.money(monto)} de mora en la cuota `
        + `#${this.waiving.number}.`,
      detail: restante > 0
        ? `Quedarán ${this.money(restante)} de mora. No se puede deshacer.`
        : 'Condona toda la mora pendiente. No se puede deshacer.',
      confirmLabel: 'Condonar mora',
      tone: 'danger'
    });
    if (!confirmado) return;
    this.savingWaiver = true;
    // Misma clave mientras dure este intento sobre esta cuota: si la
    // respuesta se pierde y se reintenta, no se condona dos veces. Se libera
    // al confirmar; una condonación nueva sobre la misma cuota es otra clave.
    const waiverScope = `late-fee-waiver:${this.waiving.id}`;
    this.loansApi.waiveLateFee(this.loanId, {
      installmentId: this.waiving.id,
      amount: monto,
      reason: this.waiveReason.trim(),
      idempotencyKey: this.keys.keyFor(waiverScope)
    }).pipe(finalize(() => {
      this.savingWaiver = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.keys.release(waiverScope);
        this.closeWaiver();
        this.load();
      },
      error: (error: unknown) => {
        this.waiveError = apiErrorMessage(error, 'No pudimos condonar la mora.');
      }
    });
  }

  readonly statusOptions: Array<{ value: AmortizationStatus | ''; label: string }> = [
    { value: '', label: 'Todos los estados' },
    { value: 'PENDING', label: 'Pendiente' },
    { value: 'UPCOMING', label: 'Próxima a vencer' },
    { value: 'DUE_TODAY', label: 'Vence hoy' },
    { value: 'PAID', label: 'Pagada' },
    { value: 'PARTIAL', label: 'Parcialmente pagada' },
    { value: 'OVERDUE', label: 'Vencida' },
    { value: 'RESTRUCTURED', label: 'Reestructurada' },
    { value: 'REVERSED', label: 'Revertida' },
    { value: 'CANCELED', label: 'Cancelada' }
  ];

  get viewOptions() {
    return this.data?.availableViews ?? [
      {
        code: 'ORIGINAL' as const,
        label: 'Cronograma contractual original',
        description: 'Condiciones pactadas al desembolsar.'
      },
      {
        code: 'CURRENT' as const,
        label: 'Cronograma vigente',
        description: 'Cronograma después de ajustes autorizados.'
      },
      {
        code: 'EXECUTION' as const,
        label: 'Ejecución real',
        description: 'Pagos, reversos y saldos por cuota.'
      }
    ];
  }

  get activeView() {
    return this.viewOptions.find((option) => option.code === this.view);
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['loanId'] && this.loanId) this.load();
  }

  selectView(view: AmortizationView): void {
    if (this.view === view) return;
    this.view = view;
    this.expanded.clear();
    this.load();
  }

  clearFilters(): void {
    this.status = '';
    this.from = '';
    this.to = '';
    this.load();
  }

  load(): void {
    if (!this.loanId) return;
    this.loading = true;
    this.error = '';
    this.loansApi.loanAmortization(this.loanId, this.filters()).pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (data) => {
        this.data = data;
        this.currency = data.loan.currency;
      },
      error: (error) => {
        this.data = null;
        this.error = apiErrorMessage(
          error,
          'Inténtalo nuevamente. Si continúa, indica el código de referencia a soporte.'
        );
      }
    });
  }

  toggle(itemId: string): void {
    if (this.expanded.has(itemId)) this.expanded.delete(itemId);
    else this.expanded.add(itemId);
  }

  total(field: string): string {
    return this.money(this.data?.totals[field] ?? 0);
  }

  statusLabel(value: AmortizationStatus): string {
    return ({
      PENDING: 'Pendiente',
      UPCOMING: 'Próxima a vencer',
      DUE_TODAY: 'Vence hoy',
      PAID: 'Pagada',
      PARTIAL: 'Parcialmente pagada',
      OVERDUE: 'Vencida',
      RESTRUCTURED: 'Reestructurada',
      REVERSED: 'Revertida',
      CANCELED: 'Cancelada'
    } as Record<AmortizationStatus, string>)[value];
  }


  principalMovementLabel(
    movement: AmortizationResponse['loanMovements'][number]
  ): string {
    if (movement.classification === 'PAYOFF') return 'Liquidación';
    return movement.principalStrategy === 'REDUCE_TERM'
      ? 'Reducción de plazo'
      : 'Reducción de cuota';
  }

  dateOnly(value: string): string {
    return new Intl.DateTimeFormat('es-DO', {
      day: 'numeric',
      month: 'short',
      year: 'numeric'
    }).format(new Date(`${value.slice(0, 10)}T12:00:00`));
  }

  dateTime(value: string): string {
    return new Intl.DateTimeFormat('es-DO', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: this.session.session()?.organization.timezone
        ?? 'America/Santo_Domingo'
    }).format(new Date(value));
  }

  money(value: number): string {
    return formatMoney(value, this.currency);
  }

  exportPdf(download: boolean): void {
    this.exporting = true;
    this.loansApi.loanAmortizationPdf(this.loanId, this.filters(), download).pipe(
      finalize(() => {
        this.exporting = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (blob) => {
        if (download) {
          this.browserFiles.download(
            blob,
            `amortizacion-${this.data?.loan.loanNumber ?? this.loanId}.pdf`
          );
          return;
        }
        this.browserFiles.open(blob);
      },
      error: () => {
        this.error = 'No pudimos generar el PDF. Inténtalo nuevamente.';
      }
    });
  }

  printPdf(): void {
    this.exporting = true;
    this.loansApi.loanAmortizationPdf(this.loanId, this.filters()).pipe(
      finalize(() => {
        this.exporting = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (blob) => this.browserFiles.print(blob),
      error: () => {
        this.error = 'No pudimos preparar la impresión. Inténtalo nuevamente.';
      }
    });
  }

  private filters() {
    return {
      view: this.view,
      status: this.status,
      from: this.from || undefined,
      to: this.to || undefined
    };
  }
}

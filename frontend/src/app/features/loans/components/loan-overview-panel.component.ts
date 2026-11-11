import { AppDatePipe } from '../../../shared/format/format.pipes';
import { Component, Input } from '@angular/core';
import { formatMoney } from '../../../shared/utils/currency';
import type { LoanDetail } from '../models/loans.models';
import { loanOverview, riskLabel, type LoanOverview } from '../domain/loan-overview.logic';
import { frequencyLabel } from '../../../shared/utils/ui-language';

/**
 * Lo que hay que saber del préstamo antes de bajar a los detalles.
 *
 * Saldo, próxima cuota, mora y avance en una sola franja. Antes había que
 * abrir la tabla de amortización y contarlo a ojo para saber si un préstamo
 * estaba al día.
 *
 * Las cifras salen de las cuotas que la ficha ya cargó: no se calcula
 * dinero nuevo, se agrupa lo que el backend ya determinó.
 */
@Component({
  selector: 'app-loan-overview-panel',
  standalone: true,
  imports: [AppDatePipe],
  template: `
    @if (loan && !loan.disbursementDate) {
      <!--
        Antes de desembolsar no hay saldo, cuotas ni mora: mostrar «RD$ 0.00» y «Al día» hacía creer que el préstamo
        estaba pagado. Se presentan las condiciones pactadas, tal como las guarda el préstamo.
      -->
      <section class="overview pending" aria-label="Resumen del préstamo">
        <article class="cell primary">
          <span class="label">MONTO A DESEMBOLSAR</span>
          <strong>{{ money(loan.principal) }}</strong>
          <small>Capital del préstamo</small>
        </article>
        <article class="cell">
          <span class="label">TOTAL A COBRAR</span>
          <strong>{{ money(loan.totalPayable) }}</strong>
          <small>Incluye {{ money(loan.totalInterest) }} de interés</small>
        </article>
        <article class="cell">
          <span class="label">CUOTAS PACTADAS</span>
          <strong>{{ loan.installmentCount }}</strong>
          <small>{{ frequency(loan.frequency) }}</small>
        </article>
        <article class="cell">
          <span class="label">PRIMERA CUOTA PLANIFICADA</span>
          @if (loan.plannedFirstPaymentDate) {
            <strong>{{ loan.plannedFirstPaymentDate | appDate:'medium':true }}</strong>
          } @else {
            <strong>—</strong>
          }
          <small>El cronograma se genera al desembolsar</small>
        </article>
      </section>
    } @else if (overview; as data) {
      <section class="overview" [class.at-risk]="data.atRisk"
        aria-label="Resumen del préstamo">
        <article class="cell primary">
          <span class="label" title="Lo que falta pagar de las cuotas (capital, interés y cargos). No incluye la mora.">SALDO PENDIENTE</span>
          <strong>{{ money(data.outstanding) }}</strong>
          <small>Sin mora · capital por amortizar {{ money(data.principalRemaining) }}</small>
        </article>

        <article class="cell">
          <span class="label">PRÓXIMA CUOTA</span>
          @if (data.nextDueDate) {
            <strong>{{ money(data.nextAmount) }}</strong>
            <small>{{ data.nextDueDate | appDate:'medium':true }}</small>
          } @else if (!data.totalInstallments) {
            <!-- Sin desembolsar no hay cuotas: «Liquidado» haría creer que el préstamo se pagó. -->
            <strong>Sin cuotas aún</strong>
            <small>El cronograma se genera al desembolsar</small>
          } @else {
            <strong class="settled">Liquidado</strong>
            <small>No quedan cuotas pendientes</small>
          }
        </article>

        <!--
          Vencido y mora son dos cifras distintas y se nombran distinto.
          Antes esta celda decía «MORA» y enseñaba el saldo vencido, así que
          la misma pantalla daba RD$ 1,531.32 aquí y RD$ 4.53 en la tabla de
          amortización. El saldo es de la cuota; la mora es la penalidad
          sobre ella, y se cobra aparte.
        -->
        <article class="cell" [class.danger]="data.atRisk">
          <span class="label">VENCIDO</span>
          @if (data.atRisk) {
            <strong>{{ money(data.overdueAmount) }}</strong>
            <small>{{ risk }}</small>
          } @else if (!data.totalInstallments) {
            <strong>—</strong>
            <small>Sin cuotas todavía</small>
          } @else {
            <strong class="settled">Al día</strong>
            <small>Sin cuotas vencidas</small>
          }
        </article>

        <article class="cell" [class.danger]="data.lateFeeOutstanding > 0">
          <span class="label">MORA PENDIENTE</span>
          @if (data.lateFeeOutstanding > 0) {
            <strong>{{ money(data.lateFeeOutstanding) }}</strong>
            <small>Total para ponerse al día {{ money(data.overdueSettlement) }}</small>
          } @else {
            <strong class="settled">{{ money(0) }}</strong>
            <small>Sin mora pendiente</small>
          }
        </article>

        <article class="cell">
          <span class="label">AVANCE</span>
          @if (data.totalInstallments) {
            <strong>{{ data.paidInstallments }} / {{ data.totalInstallments }}</strong>
            <div class="progress" role="img"
              [attr.aria-label]="data.progressPercent + '% de cuotas pagadas'">
              <span [style.width.%]="data.progressPercent"></span>
            </div>
            <small>Cobrado {{ money(loan?.amountPaid ?? 0) }}</small>
          } @else {
            <strong>—</strong>
            <small>Sin cronograma</small>
          }
        </article>
      </section>
    }
  `,
  styles: [`
    .overview {
      /* Flex y no rejilla: la última fila se estira y no deja huecos de fondo cuando no se llena. */
      display: flex; flex-wrap: wrap; gap: 1px; margin-bottom: 14px;
      background: var(--bg-neutral-border); border: 1px solid var(--border-neutral-border); border-radius: 12px;
      overflow: hidden;
    }
    .overview.at-risk { border-color: var(--border-danger-border); background: var(--bg-danger-border); }
    .cell { flex: 1 1 190px; min-width: 0; background: var(--bg-neutral-surface); padding: 16px 18px; display: grid; gap: 3px; align-content: start; }
    .cell.primary { background: var(--bg-accent-subtle); }
    .label { font-size: 11px; font-weight: 850; letter-spacing: .1em; color: var(--text-neutral-muted); }
    .cell strong { font-size: 20px; font-weight: 800; color: var(--text-accent-deep); line-height: 1.2; }
    .cell small { font-size: 11px; color: var(--text-neutral-muted); }
    .cell.danger strong { color: var(--text-danger-muted); }
    .cell.danger small { color: var(--text-danger-muted); font-weight: 600; }
    .settled { color: var(--text-accent-strong) !important; }
    .progress {
      margin-top: 5px; height: 5px; border-radius: 99px; background: var(--bg-neutral-subtle);
      overflow: hidden;
    }
    .progress span { display: block; height: 100%; background: var(--bg-accent-strong); }
    /* En un teléfono, dos cifras por fila y la principal a todo el ancho: antes eran cinco bloques apilados. */
    @media (max-width: 520px) {
      .cell { flex-basis: calc(50% - 1px); padding: 12px 14px; }
      .cell.primary { flex-basis: 100%; }
      .cell strong { font-size: 17px; overflow-wrap: anywhere; }
    }
  `]
})
export class LoanOverviewPanelComponent {
  @Input({ required: true }) loan: LoanDetail | null = null;

  get overview(): LoanOverview | null {
    return this.loan ? loanOverview(this.loan) : null;
  }

  get risk(): string {
    const data = this.overview;
    return data ? riskLabel(data) : '';
  }

  money(value: number): string {
    return formatMoney(value, this.overview?.currency ?? this.loan?.currency ?? 'DOP', 2);
  }

  frequency(value: string): string {
    return frequencyLabel(value);
  }
}

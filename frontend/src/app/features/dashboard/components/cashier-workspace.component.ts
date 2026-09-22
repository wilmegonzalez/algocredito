import { Component, Input } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  LucideArrowDownLeft as ArrowDownLeft, LucideArrowUpRight as ArrowUpRight,
  LucideChevronRight as ChevronRight, LucideClipboardCheck as ClipboardCheck,
  LucideHistory as History, LucideWallet as Wallet
} from '@lucide/angular';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { IconComponent } from '../../../shared/ui/icon.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { formatMoney } from '../../../shared/utils/currency';
import type {
  HomeAction, HomeCashier, HomeCashierActivity, HomeCashierCashFlows, HomeData, HomePending
} from '../models/dashboard.models';
import {
  activityLabel, activityLink, activitySign, cashierStateView, hasCashToShow, splitActions,
  type CashierStateView
} from '../domain/cashier-workspace.logic';

/**
 * Puesto de trabajo del cajero.
 *
 * Cinco bloques y nada más: dónde estoy y cómo está mi jornada; cuánto
 * hay en mi gaveta; qué hago ahora (una acción principal según el estado);
 * qué me espera (solo hechos con acción); y qué acabo de hacer. Todo llega
 * ya decidido del servidor por permisos y estado real; aquí no se calcula
 * ningún importe ni se inventa ningún paso.
 */
@Component({
  selector: 'app-cashier-workspace',
  standalone: true,
  imports: [RouterLink, AppDatePipe, IconComponent, StatusBadgeComponent, EmptyStateComponent],
  templateUrl: './cashier-workspace.component.html',
  styleUrl: './cashier-workspace.component.scss'
})
export class CashierWorkspaceComponent {
  @Input({ required: true }) home!: HomeData;
  @Input() userName = '';

  readonly icons = { ArrowDownLeft, ArrowUpRight, ChevronRight, ClipboardCheck, History, Wallet };

  get cashier(): HomeCashier { return this.home.cashier!; }
  get state(): CashierStateView { return cashierStateView(this.cashier); }
  get showCash(): boolean { return hasCashToShow(this.cashier.state); }
  get primary(): HomeAction | null { return splitActions(this.home.actions).primary; }
  get secondary(): HomeAction[] { return splitActions(this.home.actions).secondary; }
  get pending(): HomePending[] { return this.home.pending; }
  get activity(): HomeCashierActivity[] { return this.cashier.recentActivity; }
  get currency(): string {
    return this.cashier.session?.currency ?? this.cashier.assignment?.currency ?? 'DOP';
  }
  get attention(): number {
    return this.pending.filter((item) => item.severity === 'CRITICAL').length;
  }

  /** «María Pérez · CJ-000027». */
  get identity(): string {
    const code = this.home.identity.cashierCode;
    return `${this.userName}${code ? ` · ${code}` : ''}`;
  }

  /** «Sucursal Principal · Caja 02», o solo la sucursal si no hay caja. */
  get place(): string {
    const assignment = this.cashier.assignment;
    if (assignment) return `${assignment.branchName} · ${assignment.registerName}`;
    const session = this.cashier.session;
    if (session) return `${session.branchName} · ${session.registerName}`;
    return this.home.identity.branchName ?? '';
  }

  money(value: string | null | undefined, currency = this.currency): string {
    return formatMoney(Number(value ?? 0), currency);
  }
  label(item: HomeCashierActivity): string { return activityLabel(item); }
  link(item: HomeCashierActivity) { return activityLink(item); }
  sign(item: HomeCashierActivity): string { return activitySign(item); }
  severityTone(severity: HomePending['severity']) {
    return severity === 'CRITICAL' ? 'NEGATIVE' : severity === 'WARNING' ? 'WARNING' : 'INFO';
  }
  severityLabel(severity: HomePending['severity']): string {
    return severity === 'CRITICAL' ? 'Urgente' : severity === 'WARNING' ? 'Pendiente' : 'Aviso';
  }

  /** «ENT-000031 · RD$ 5,000.00»: el código humano y el importe del hecho. */
  pendingDetail(item: HomePending): string {
    const parts: string[] = [];
    if (item.reference) parts.push(item.reference);
    if (item.amount) parts.push(this.money(item.amount, item.currency ?? this.currency));
    return parts.join(' · ');
  }

  /** «12 cobros en efectivo · 1 cobro por otro medio (RD$ 3,000.00)». */
  paymentsSummary(flows: HomeCashierCashFlows): string {
    const cash = flows.cashPaymentCount === 1 ? '1 cobro en efectivo' : `${flows.cashPaymentCount} cobros en efectivo`;
    if (!flows.otherPaymentCount) return cash;
    const other = flows.otherPaymentCount === 1 ? '1 cobro por otro medio' : `${flows.otherPaymentCount} cobros por otros medios`;
    return `${cash} · ${other} (${this.money(flows.otherPayments)})`;
  }
}

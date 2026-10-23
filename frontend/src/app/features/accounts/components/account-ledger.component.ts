import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, EventEmitter, inject, Input, OnChanges, Output } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs';
import { LucideInfo as Info, LucideLock as Lock } from '@lucide/angular';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import {
  AMOUNT_TEXT_PATTERN, HOLD_KIND_LABELS, HOLD_STATUS_LABELS, formatMoneyText, newIdempotencyKey
} from '../accounts.labels';
import type { AccountHold, CustomerAccountDetail, MovementDirection, MovementPage } from '../accounts.models';

/**
 * Subledger de la cuenta (162): saldos derivados por el backend, historial
 * paginado y retenciones. La pantalla no calcula saldos; depósitos, retiros,
 * transferencias y pagos con la cuenta viven en sus propios componentes.
 */
@Component({
  selector: 'app-account-ledger',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent, StatusBadgeComponent],
  templateUrl: './account-ledger.component.html',
  styleUrl: './account-ledger.component.scss'
})
export class AccountLedgerComponent implements OnChanges {
  private readonly api = inject(AccountsApi);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  @Input({ required: true }) account!: CustomerAccountDetail;
  @Output() readonly changed = new EventEmitter<void>();
  readonly icons = { Info, Lock };
  readonly money = formatMoneyText;
  readonly holdStatusLabels = HOLD_STATUS_LABELS;
  readonly holdKindLabels = HOLD_KIND_LABELS;
  movements: MovementPage | null = null;
  holds: AccountHold[] = [];
  filters: { from: string; to: string; direction: MovementDirection | ''; page: number } = { from: '', to: '', direction: '', page: 1 };
  readonly pageSize = 20;
  error = ''; busy = false;
  holdForm: { amount: string; reason: string; expiresAt: string; key: string; error: string } | null = null;

  get lastPage() { return this.movements ? Math.max(1, Math.ceil(this.movements.total / this.movements.pageSize)) : 1; }
  get negativeAvailable() { return this.account.availableBalance.startsWith('-'); }
  get holdAmountValid() { return !!this.holdForm && AMOUNT_TEXT_PATTERN.test(this.holdForm.amount.trim()) && !/^0+(\.0+)?$/.test(this.holdForm.amount.trim()); }

  ngOnChanges() { this.loadMovements(); this.loadHolds(); }

  loadMovements() {
    this.api.movements(this.account.id, { from: this.filters.from, to: this.filters.to, direction: this.filters.direction,
      page: this.filters.page, pageSize: this.pageSize })
      .pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => this.movements = page,
        error: e => this.error = apiErrorMessage(e, 'No pudimos consultar los movimientos.') });
  }
  loadHolds() {
    this.api.holds(this.account.id).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: data => this.holds = data.items, error: () => this.holds = [] });
  }
  applyFilters() { this.filters.page = 1; this.loadMovements(); }
  page(delta: number) { this.filters.page = Math.min(this.lastPage, Math.max(1, this.filters.page + delta)); this.loadMovements(); }

  startHold() { this.holdForm = { amount: '', reason: '', expiresAt: '', key: newIdempotencyKey(), error: '' }; }
  submitHold() {
    const form = this.holdForm;
    if (!form || this.busy || !this.holdAmountValid || form.reason.trim().length < REASON_MIN_LENGTH) return;
    this.busy = true; form.error = '';
    const expiresAt = form.expiresAt ? new Date(form.expiresAt).toISOString() : null;
    this.api.placeHold(this.account.id, form.amount.trim(), form.reason.trim(), expiresAt, form.key)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: () => { this.holdForm = null; this.toast.success('Retención registrada.'); this.loadHolds(); this.changed.emit(); },
        // La misma clave se conserva: un reintento no duplica la retención.
        error: e => form.error = apiErrorMessage(e, 'No pudimos registrar la retención.')
      });
  }
  async release(hold: AccountHold) {
    if (this.busy) return;
    const reason = await this.confirmation.askReason({ title: 'Liberar retención',
      message: `Se liberarán ${this.money(hold.amount)} ${hold.currency}. El saldo contable no cambia; el disponible aumenta.`,
      confirmLabel: 'Liberar', tone: 'primary', reason: { label: 'Motivo', minLength: REASON_MIN_LENGTH, maxLength: 1000 } });
    if (reason === null) return;
    this.busy = true;
    this.api.releaseHold(this.account.id, hold.id, hold.version, reason)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: () => { this.toast.success('Retención liberada.'); this.loadHolds(); this.changed.emit(); },
        error: e => this.toast.error(apiErrorMessage(e, 'No pudimos liberar la retención.')) });
  }
}

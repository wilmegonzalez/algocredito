import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, EventEmitter, inject, Input, OnChanges, Output } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs';
import { LucideDoorClosed as DoorClosed, LucideInfo as Info } from '@lucide/angular';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import { BusinessInstructionComponent, type BusinessInstructionState } from './business-instruction.component';
import { centsText, formatMoneyText, moneyCents, newIdempotencyKey } from '../accounts.labels';
import type {
  AccountClosing, ClosingContext, ClosingMethod, CustomerAccountDetail, WithdrawalInventoryLine, WithdrawalSession
} from '../accounts.models';

interface ClosingForm {
  method: ClosingMethod; destinationAccountId: string; sessionId: string; delivered: Record<string, number | null>;
  reason: string; key: string; error: string;
}
interface CompletionForm { closing: AccountClosing; sessionId: string; delivered: Record<string, number | null>; key: string; error: string }

const STAGE_TEXT: Record<string, string> = {
  AWAITING_APPROVAL: 'Pendiente de que otra persona apruebe la entrega del saldo.',
  READY_TO_DELIVER: 'Entrega aprobada: el cajero entrega el efectivo y la cuenta se cierra.',
  READY_TO_CLOSE: 'El saldo ya se entregó: falta cerrar la cuenta.',
  DELIVERY_ENDED: 'La solicitud de entrega se rechazó, se canceló o venció. Cancela este cierre o pide uno nuevo.'
};

/**
 * Cierre de la cuenta con saldo en un paso (187). La pantalla solo prepara el comando:
 * el servidor liquida los intereses pendientes, entrega todo el saldo con un retiro en
 * caja o una transferencia a otra cuenta del titular y cierra la cuenta en la misma
 * transacción, con las reglas, límites y aprobaciones de siempre. La clave idempotente
 * se conserva al reintentar.
 */
@Component({
  selector: 'app-account-closing',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BusinessInstructionComponent, CommonModule, FormsModule, IconComponent],
  templateUrl: './account-closing.component.html',
  styleUrl: './account-closing.component.scss'
})
export class AccountClosingComponent implements OnChanges {
  private readonly api = inject(AccountsApi);
  private readonly toast = inject(ToastService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  @Input({ required: true }) account!: CustomerAccountDetail;
  @Output() readonly changed = new EventEmitter<void>();
  readonly icons = { DoorClosed, Info };
  readonly money = formatMoneyText;
  readonly stageText = STAGE_TEXT;
  open: AccountClosing | null = null;
  context: ClosingContext | null = null;
  sessions: WithdrawalSession[] = [];
  form: ClosingForm | null = null;
  completion: CompletionForm | null = null;
  busy = false; error = '';
  /** K5-B: firmantes con el acto expreso de cierre; una empresa devuelve fondos siempre con aprobación de otra persona. */
  business: BusinessInstructionState = { company: false, instruction: null };
  get companyHolder() { return this.account?.holderPartyType === 'COMPANY'; }

  ngOnChanges() { this.loadOpen(); }

  get visible() { return !!this.account.capabilities?.canCloseWithBalance || !!this.open; }

  loadOpen() {
    this.api.closings(this.account.id).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => this.open = page.items.find(item => item.status === 'PENDING') ?? null, error: () => this.open = null });
  }

  start() {
    this.error = ''; this.completion = null;
    this.api.closingContext(this.account.id).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: context => {
          this.context = context;
          const method: ClosingMethod = context.cash.allowed ? 'CASH' : 'TRANSFER';
          this.form = { method, destinationAccountId: context.transfer.destinations[0]?.id ?? '', sessionId: '', delivered: {},
            reason: '', key: newIdempotencyKey(), error: '' };
          if (context.cash.allowed && context.cash.canDeliver) this.loadSessions(id => { if (this.form) this.form.sessionId = id; });
        },
        error: e => this.error = apiErrorMessage(e, 'No pudimos preparar el cierre.')
      });
  }
  cancel() { this.form = null; this.completion = null; }

  private loadSessions(then: (firstId: string) => void) {
    this.api.withdrawalContext(this.account.id).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: context => { this.sessions = context.sessions; then(context.sessions[0]?.id ?? ''); }, error: () => this.sessions = [] });
  }
  inventory(sessionId: string): WithdrawalInventoryLine[] { return this.sessions.find(item => item.id === sessionId)?.inventory ?? []; }
  label(line: WithdrawalInventoryLine) { return `${this.money(line.faceValue)} ${line.kind === 'COIN' ? '(moneda)' : ''}`.trim(); }
  private total(sessionId: string, lines: Record<string, number | null>): bigint {
    let total = 0n;
    for (const line of this.inventory(sessionId)) {
      const quantity = lines[line.denominationId];
      if (quantity && Number.isInteger(quantity) && quantity > 0) total += BigInt(quantity) * (moneyCents(line.faceValue) ?? 0n);
    }
    return total;
  }
  private shortage(sessionId: string, lines: Record<string, number | null>) {
    return this.inventory(sessionId).some(line => (lines[line.denominationId] ?? 0) > line.available);
  }
  private linesOf(source: Record<string, number | null>) {
    return Object.entries(source).filter(([, quantity]) => !!quantity && quantity > 0)
      .map(([denominationId, quantity]) => ({ denominationId, quantity: quantity as number }));
  }

  get amountCents() { return moneyCents(this.context?.expectedAmount ?? null) ?? 0n; }
  get zero() { return this.amountCents === 0n; }
  get needsApproval() {
    if (!this.context || !this.form || this.zero) return false;
    if (this.companyHolder) return true;
    return this.form.method === 'CASH' ? this.context.cash.requiresApproval : this.context.transfer.requiresApproval;
  }
  get transferAvailable() {
    const t = this.context?.transfer;
    return !!t && t.allowed && t.enabled && t.destinations.length > 0;
  }
  get deliveredText() { return this.form ? centsText(this.total(this.form.sessionId, this.form.delivered)) : '0.00'; }
  get balanced() { return !!this.form && this.total(this.form.sessionId, this.form.delivered) === this.amountCents; }
  get formShortage() { return !!this.form && this.shortage(this.form.sessionId, this.form.delivered); }
  /** Motivo por el que aún no se puede confirmar; vacío cuando está listo. */
  get pending(): string {
    const c = this.context, f = this.form;
    if (!c || !f) return '';
    if (c.blockers.length) return c.blockers[0]!;
    if (f.reason.trim().length < REASON_MIN_LENGTH) return 'Indica el motivo del cierre.';
    if (this.companyHolder && !this.business.instruction) return 'Indica los firmantes con facultad de cierre y su evidencia.';
    if (this.zero || this.needsApproval) return '';
    if (f.method === 'TRANSFER') return f.destinationAccountId ? '' : 'Elige la cuenta de destino.';
    if (!c.cash.canDeliver) return 'Entregar efectivo requiere el permiso de entrega en caja.';
    if (!f.sessionId) return 'Abre tu jornada de caja para entregar el efectivo.';
    if (this.formShortage) return 'La caja no tiene suficientes unidades de una denominación.';
    return this.balanced ? '' : `Las denominaciones deben sumar ${this.money(c.expectedAmount)}.`;
  }
  get submitLabel() {
    if (this.zero) return 'Cerrar cuenta';
    if (this.needsApproval) return 'Solicitar aprobación';
    return this.form?.method === 'TRANSFER' ? 'Transferir y cerrar' : 'Entregar y cerrar';
  }

  async submit() {
    const form = this.form, context = this.context;
    if (!form || !context?.holderClientId || this.busy || this.pending) return;
    const ok = await this.confirmation.ask({ title: 'Cerrar la cuenta',
      message: this.needsApproval
        ? `Se reservará todo el saldo (${this.money(context.expectedAmount)} ${context.currency}) y otra persona deberá aprobar la entrega. La cuenta se cierra al completarla.`
        : `Se entregarán ${this.money(context.expectedAmount)} ${context.currency} al titular y la cuenta quedará cerrada. Es definitivo.`,
      confirmLabel: this.submitLabel, tone: 'danger' });
    if (!ok) return;
    const cash = form.method === 'CASH' && !this.needsApproval && !this.zero;
    this.busy = true; form.error = '';
    this.api.createClosing(this.account.id, {
      version: context.version, method: form.method, holderClientId: context.holderClientId, expectedAmount: context.expectedAmount,
      destinationAccountId: form.method === 'TRANSFER' ? form.destinationAccountId : null,
      cashSessionId: cash ? form.sessionId : null, deliveredLines: cash ? this.linesOf(form.delivered) : [],
      reason: form.reason.trim(), idempotencyKey: form.key,
      ...(this.companyHolder ? { businessInstruction: this.business.instruction } : {})
    }).pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: closing => {
          this.form = null;
          this.toast.success(closing.status === 'COMPLETED' ? 'Cuenta cerrada: el saldo se entregó al titular.'
            : 'Cierre solicitado: el saldo quedó reservado hasta que otra persona apruebe la entrega.');
          this.loadOpen(); this.changed.emit();
        },
        // La misma clave se conserva: un reintento recupera el mismo cierre sin duplicar la entrega.
        error: e => form.error = apiErrorMessage(e, 'No pudimos cerrar la cuenta. Puedes reintentar sin duplicar la entrega.')
      });
  }

  startCompletion(closing: AccountClosing) {
    this.form = null; this.error = '';
    this.completion = { closing, sessionId: '', delivered: {}, key: newIdempotencyKey(), error: '' };
    if (closing.stage === 'READY_TO_DELIVER') this.loadSessions(id => { if (this.completion) this.completion.sessionId = id; });
  }
  get completionNeedsCash() { return this.completion?.closing.stage === 'READY_TO_DELIVER'; }
  get completionDeliveredText() { return this.completion ? centsText(this.total(this.completion.sessionId, this.completion.delivered)) : '0.00'; }
  get completionReady() {
    const c = this.completion;
    if (!c || this.busy) return false;
    if (!this.completionNeedsCash) return true;
    return !!c.sessionId && !this.shortage(c.sessionId, c.delivered)
      && this.total(c.sessionId, c.delivered) === moneyCents(c.closing.amount);
  }
  complete() {
    const c = this.completion;
    if (!c || !this.completionReady) return;
    const cash = this.completionNeedsCash;
    this.busy = true; c.error = '';
    this.api.completeClosing(c.closing.id, { version: c.closing.version, cashSessionId: cash ? c.sessionId : null,
      deliveredLines: cash ? this.linesOf(c.delivered) : [], idempotencyKey: c.key })
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: () => { this.completion = null; this.toast.success('Cuenta cerrada.'); this.loadOpen(); this.changed.emit(); },
        error: e => c.error = apiErrorMessage(e, 'No pudimos completar el cierre.')
      });
  }

  async cancelClosing(closing: AccountClosing) {
    const reason = await this.confirmation.askReason({ title: 'Cancelar el cierre',
      message: 'La cuenta sigue abierta con su saldo. Podrás pedir otro cierre cuando quieras.', confirmLabel: 'Cancelar cierre',
      tone: 'danger', reason: { label: 'Motivo', minLength: REASON_MIN_LENGTH, maxLength: 1000 } });
    if (reason === null) return;
    this.busy = true;
    this.api.cancelClosing(closing.id, closing.version, reason)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: () => { this.toast.success('Cierre cancelado.'); this.loadOpen(); this.changed.emit(); },
        error: e => this.error = apiErrorMessage(e, 'No pudimos cancelar el cierre.') });
  }
}

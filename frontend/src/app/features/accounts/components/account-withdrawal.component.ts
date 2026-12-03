import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, EventEmitter, inject, Input, OnChanges, Output } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { finalize, type Observable } from 'rxjs';
import {
  LucideBanknote as Banknote, LucideCheck as Check, LucideInfo as Info, LucidePrinter as Printer, LucideReceipt as Receipt,
  LucideX as X
} from '@lucide/angular';
import { ToastService } from '../../../core/toast.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import {
  COMMERCIAL_UNAVAILABLE_SHORT,
  AMOUNT_TEXT_PATTERN, WITHDRAWAL_STATUS_LABELS, centsText, formatMoneyText, moneyCents, newIdempotencyKey, withdrawalStatusTone
} from '../accounts.labels';
import type {
  AccountWithdrawal, CustomerAccountDetail, WithdrawalContext, WithdrawalInventoryLine, WithdrawalSession, WithdrawalVoucher
} from '../accounts.models';
import { ClientNamePipe } from '../../../shared/format/client-name';
import { BusinessInstructionComponent, type BusinessInstructionState } from './business-instruction.component';

interface WithdrawalForm {
  sessionId: string; amount: string; description: string; delivered: Record<string, number | null>;
  key: string; step: 'EDIT' | 'CONFIRM'; error: string;
}
interface ExecutionForm {
  withdrawal: AccountWithdrawal; sessionId: string; delivered: Record<string, number | null>; key: string; error: string;
}
interface DecisionForm { withdrawal: AccountWithdrawal; action: 'REJECT' | 'CANCEL'; reason: string; error: string }

/**
 * Retiro en efectivo de la cuenta (164). La pantalla solo prepara el comando:
 * el saldo disponible, la aprobación requerida, los billetes de la gaveta y
 * los topes los decide el servidor y la base, que registran Caja, EG,
 * Contabilidad, subledger y comprobante en una transacción. Los totales se
 * muestran en centavos exactos (BigInt) como ayuda. La clave idempotente se
 * conserva al reintentar: un doble clic o un timeout nunca duplican el retiro.
 */
@Component({
  selector: 'app-account-withdrawal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BusinessInstructionComponent, ClientNamePipe, CommonModule, FormsModule, IconComponent, StatusBadgeComponent],
  templateUrl: './account-withdrawal.component.html',
  styleUrl: './account-withdrawal.component.scss'
})
export class AccountWithdrawalComponent implements OnChanges {
  private readonly api = inject(AccountsApi);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  @Input({ required: true }) account!: CustomerAccountDetail;
  @Output() readonly changed = new EventEmitter<void>();
  readonly icons = { Banknote, Check, Info, Printer, Receipt, X };
  readonly money = formatMoneyText;
  readonly statusLabels = WITHDRAWAL_STATUS_LABELS;
  readonly tone = withdrawalStatusTone;
  context: WithdrawalContext | null = null;
  form: WithdrawalForm | null = null;
  execution: ExecutionForm | null = null;
  decision: DecisionForm | null = null;
  withdrawals: AccountWithdrawal[] = [];
  voucher: WithdrawalVoucher | null = null;
  busy = false; error = '';
  /** K5-B: instrucción de firmantes cuando la titular es una empresa. */
  business: BusinessInstructionState = { company: false, instruction: null };
  get companyHolder() { return this.account?.holderPartyType === 'COMPANY'; }

  ngOnChanges() { this.loadWithdrawals(); }

  loadWithdrawals() {
    this.api.withdrawals(this.account.id).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => this.withdrawals = page.items, error: () => this.withdrawals = [] });
  }
  get open() { return this.withdrawals.filter(item => ['PENDING_APPROVAL', 'APPROVED'].includes(item.effectiveStatus)); }
  get history() { return this.withdrawals.filter(item => !['PENDING_APPROVAL', 'APPROVED'].includes(item.effectiveStatus)); }

  private loadContext(then: (context: WithdrawalContext) => void) {
    this.error = '';
    this.api.withdrawalContext(this.account.id).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: context => { this.context = context; then(context); },
        error: e => this.error = apiErrorMessage(e, 'No pudimos preparar el retiro.')
      });
  }
  start() {
    this.execution = null; this.decision = null;
    this.loadContext(context => this.form = { sessionId: context.sessions[0]?.id ?? '', amount: '', description: '', delivered: {},
      key: newIdempotencyKey(), step: 'EDIT', error: '' });
  }
  cancel() { this.form = null; }

  get blocker(): string {
    const c = this.context;
    if (!c) return '';
    if (!c.commercialAvailable) return COMMERCIAL_UNAVAILABLE_SHORT;
    if (!c.authorized) return 'La empresa no tiene una autorización legal vigente para esta clase de producto.';
    if (!c.holder) return 'La cuenta no tiene un titular vigente.';
    if (!c.accountingConfigured) return 'Contabilidad aún no tiene configurada la cuenta de pasivo de depósitos de clientes.';
    return '';
  }

  get amountCents() { return this.form && AMOUNT_TEXT_PATTERN.test(this.form.amount.trim()) ? moneyCents(this.form.amount) : null; }
  get availableCents() { return moneyCents(this.context?.balance.availableBalance ?? null); }
  /** Ayuda visual: el servidor decide con el umbral del producto vigente. */
  get needsApproval() {
    const threshold = moneyCents(this.context?.policy.approvalThreshold ?? null), amount = this.amountCents;
    return threshold !== null && amount !== null && amount >= threshold;
  }
  get overAvailable() {
    const amount = this.amountCents, available = this.availableCents;
    return amount !== null && available !== null && amount > available;
  }
  get overLimit() {
    const amount = this.amountCents, max = moneyCents(this.context?.policy.maxPerOperation ?? null);
    const remaining = moneyCents(this.context?.policy.remainingToday ?? null);
    return amount !== null && ((max !== null && amount > max) || (remaining !== null && amount > remaining));
  }
  session(id: string): WithdrawalSession | undefined { return this.context?.sessions.find(item => item.id === id); }
  inventory(id: string): WithdrawalInventoryLine[] { return this.session(id)?.inventory ?? []; }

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
  get deliveredText() { return this.form ? centsText(this.total(this.form.sessionId, this.form.delivered)) : '0.00'; }
  get differenceCents(): bigint | null {
    const amount = this.amountCents;
    return this.form && amount !== null ? this.total(this.form.sessionId, this.form.delivered) - amount : null;
  }
  get balanced() { return this.differenceCents === 0n; }
  get differenceText() { const value = this.differenceCents; return value === null ? '—' : centsText(value); }
  get formShortage() { return !!this.form && this.shortage(this.form.sessionId, this.form.delivered); }
  get ready() {
    const amount = this.amountCents;
    if (!this.form || this.blocker || amount === null || amount <= 0n || this.overAvailable || this.overLimit) return false;
    if (this.companyHolder && !this.business.instruction) return false;
    if (this.needsApproval) return true;
    return !!this.form.sessionId && this.balanced && !this.formShortage;
  }
  lines(source: Record<string, number | null>) {
    return Object.entries(source).filter(([, quantity]) => !!quantity && quantity > 0)
      .map(([denominationId, quantity]) => ({ denominationId, quantity: quantity as number }));
  }
  label(line: WithdrawalInventoryLine) { return `${this.money(line.faceValue)} ${line.kind === 'COIN' ? '(moneda)' : ''}`.trim(); }
  confirm() { if (this.ready && this.form) this.form.step = 'CONFIRM'; }
  back() { if (this.form) this.form.step = 'EDIT'; }

  submit() {
    const form = this.form, context = this.context;
    if (!form || !context?.holder || this.busy || !this.ready) return;
    const approval = this.needsApproval;
    this.busy = true; form.error = '';
    this.api.createWithdrawal(this.account.id, {
      holderClientId: context.holder.clientId, amount: form.amount.trim(),
      cashSessionId: approval ? null : form.sessionId, deliveredLines: approval ? [] : this.lines(form.delivered),
      description: form.description.trim() || null, idempotencyKey: form.key,
      ...(this.companyHolder ? { businessInstruction: this.business.instruction } : {})
    }).pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: withdrawal => {
          this.form = null;
          if (withdrawal.status === 'EXECUTED') {
            this.toast.success(`Retiro entregado: ${withdrawal.voucherNumber ?? withdrawal.cashOperationCode}.`);
            this.openVoucher(withdrawal.id);
          } else {
            this.toast.success('Solicitud de retiro registrada: los fondos quedan reservados hasta su aprobación.');
          }
          this.loadWithdrawals(); this.changed.emit();
        },
        // La misma clave se conserva: un reintento tras un error de red recupera el mismo retiro.
        error: e => { form.step = 'EDIT'; form.error = apiErrorMessage(e, 'No pudimos registrar el retiro. Puedes reintentar sin duplicarlo.'); }
      });
  }

  approve(item: AccountWithdrawal) {
    this.run(this.api.approveWithdrawal(item.id, item.version), 'Retiro aprobado: el cajero puede entregar el efectivo.');
  }
  askDecision(item: AccountWithdrawal, action: 'REJECT' | 'CANCEL') {
    this.form = null; this.execution = null;
    this.decision = { withdrawal: item, action, reason: '', error: '' };
  }
  confirmDecision() {
    const decision = this.decision;
    if (!decision || decision.reason.trim().length < 3) return;
    const request = decision.action === 'REJECT'
      ? this.api.rejectWithdrawal(decision.withdrawal.id, decision.withdrawal.version, decision.reason.trim())
      : this.api.cancelWithdrawal(decision.withdrawal.id, decision.withdrawal.version, decision.reason.trim());
    this.run(request, decision.action === 'REJECT' ? 'Retiro rechazado: la reserva se liberó.' : 'Retiro cancelado: la reserva se liberó.',
      error => decision.error = error);
  }
  private run(request: Observable<AccountWithdrawal>, message: string, onError?: (error: string) => void) {
    if (this.busy) return;
    this.busy = true; this.error = '';
    request.pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy)).subscribe({
      next: () => { this.decision = null; this.toast.success(message); this.loadWithdrawals(); this.changed.emit(); },
      error: e => {
        const text = apiErrorMessage(e, 'No pudimos registrar la decisión.');
        if (onError) onError(text); else this.error = text;
      }
    });
  }

  startExecution(item: AccountWithdrawal) {
    this.form = null; this.decision = null;
    this.loadContext(context => this.execution = { withdrawal: item, sessionId: context.sessions[0]?.id ?? '', delivered: {},
      key: newIdempotencyKey(), error: '' });
  }
  get executionDeliveredText() { return this.execution ? centsText(this.total(this.execution.sessionId, this.execution.delivered)) : '0.00'; }
  get executionReady() {
    const execution = this.execution;
    if (!execution || !execution.sessionId || this.busy) return false;
    const amount = moneyCents(execution.withdrawal.amount);
    return amount !== null && this.total(execution.sessionId, execution.delivered) === amount
      && !this.shortage(execution.sessionId, execution.delivered);
  }
  deliver() {
    const execution = this.execution;
    if (!execution || !this.executionReady) return;
    this.busy = true; execution.error = '';
    this.api.executeWithdrawal(execution.withdrawal.id, {
      version: execution.withdrawal.version, cashSessionId: execution.sessionId,
      deliveredLines: this.lines(execution.delivered), idempotencyKey: execution.key
    }).pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: withdrawal => {
          this.execution = null;
          this.toast.success(`Retiro entregado: ${withdrawal.voucherNumber ?? withdrawal.cashOperationCode}.`);
          this.loadWithdrawals(); this.changed.emit(); this.openVoucher(withdrawal.id);
        },
        error: e => execution.error = apiErrorMessage(e, 'No pudimos entregar el retiro. Puedes reintentar sin duplicarlo.')
      });
  }

  openVoucher(withdrawalId: string) {
    this.api.withdrawalVoucher(withdrawalId).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: voucher => this.voucher = voucher,
        error: e => this.error = apiErrorMessage(e, 'No pudimos abrir el comprobante.') });
  }
  get approvalInfo() {
    const approval = this.voucher?.snapshot.approval;
    return approval && approval.required ? approval : null;
  }
  print() { window.print(); }
}

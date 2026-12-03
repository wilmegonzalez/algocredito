import { accountNewActivityAllowed, accountExitAllowed } from '../account-license.presentation';
import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, EventEmitter, inject, Input, OnChanges, Output } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { finalize, type Observable } from 'rxjs';
import {
  LucideArrowLeftRight as ArrowLeftRight, LucideCheck as Check, LucideInfo as Info, LucidePrinter as Printer,
  LucideReceipt as Receipt, LucideSearch as Search, LucideUndo2 as Undo
} from '@lucide/angular';
import { ToastService } from '../../../core/toast.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import {
  COMMERCIAL_UNAVAILABLE_SHORT,
  AMOUNT_TEXT_PATTERN, TRANSFER_DESTINATION_REASON_LABELS, TRANSFER_STATUS_LABELS, formatMoneyText, moneyCents,
  newIdempotencyKey, transferStatusTone
} from '../accounts.labels';
import { BusinessInstructionComponent, type BusinessInstructionState } from './business-instruction.component';
import type { AccountTransfer, CustomerAccountDetail, TransferContext, TransferDestination, TransferVoucher } from '../accounts.models';

interface TransferForm {
  destinationNumber: string; destination: TransferDestination | null; lookupError: string; amount: string; concept: string;
  key: string; step: 'EDIT' | 'CONFIRM'; error: string;
}
interface DecisionForm { transfer: AccountTransfer; action: 'reject' | 'cancel'; reason: string; error: string }
interface ReversalForm { transfer: AccountTransfer; reason: string; evidence: string; key: string; error: string }

/**
 * Transferencia interna desde esta cuenta (169). La pantalla solo prepara el
 * comando: el destino, los fondos disponibles, la aprobación requerida y los
 * topes los decide el servidor y la base, que registran el hecho contable de
 * pasivo a pasivo, el débito del origen, el crédito del destino y el
 * comprobante en una transacción, sin Caja. La clave idempotente se conserva
 * al reintentar: un doble clic o un timeout nunca duplican la transferencia.
 */
@Component({
  selector: 'app-account-transfer',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BusinessInstructionComponent, CommonModule, FormsModule, IconComponent, StatusBadgeComponent],
  templateUrl: './account-transfer.component.html',
  styleUrl: './account-transfer.component.scss'
})
export class AccountTransferComponent implements OnChanges {
  private readonly api = inject(AccountsApi);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  get newActivityAllowed() { return accountNewActivityAllowed(this.account); }
  get exitAllowed() { return accountExitAllowed(this.account); }
  @Input({ required: true }) account!: CustomerAccountDetail;
  @Output() readonly changed = new EventEmitter<void>();
  readonly icons = { ArrowLeftRight, Check, Info, Printer, Receipt, Search, Undo };
  readonly money = formatMoneyText;
  readonly statusLabels = TRANSFER_STATUS_LABELS;
  readonly reasonLabels = TRANSFER_DESTINATION_REASON_LABELS;
  readonly tone = transferStatusTone;
  context: TransferContext | null = null;
  /** K5-B: instrucción de firmantes cuando la titular es una empresa. */
  business: BusinessInstructionState = { company: false, instruction: null };
  get companyHolder() { return this.account?.holderPartyType === 'COMPANY'; }
  form: TransferForm | null = null;
  decision: DecisionForm | null = null;
  reversal: ReversalForm | null = null;
  transfers: AccountTransfer[] = [];
  voucher: TransferVoucher | null = null;
  busy = false; error = '';

  ngOnChanges() { this.load(); }

  load() {
    this.api.transfers(this.account.id).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => this.transfers = page.items, error: () => this.transfers = [] });
  }
  get open() { return this.transfers.filter(item => item.effectiveStatus === 'PENDING'); }
  get history() { return this.transfers.filter(item => item.effectiveStatus !== 'PENDING'); }

  start() {
    this.decision = null; this.reversal = null; this.error = '';
    this.api.transferContext(this.account.id).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: context => {
          this.context = context;
          this.form = { destinationNumber: '', destination: null, lookupError: '', amount: '', concept: '', key: newIdempotencyKey(),
            step: 'EDIT', error: '' };
        },
        error: e => this.error = apiErrorMessage(e, 'No pudimos preparar la transferencia.')
      });
  }
  cancel() { this.form = null; }

  get blocker(): string {
    const c = this.context;
    if (!c) return '';
    if (!c.commercialAvailable) return COMMERCIAL_UNAVAILABLE_SHORT;
    if (!c.authorized) return 'La empresa no tiene una autorización legal vigente para esta clase de producto.';
    if (!c.policy.transfersEnabled) return 'El producto de esta cuenta no admite transferencias internas.';
    if (!c.holder) return 'La cuenta no tiene un titular vigente.';
    if (!c.accountingConfigured) return 'Contabilidad aún no tiene configurada la cuenta de pasivo de depósitos de clientes.';
    return '';
  }

  lookup() {
    const form = this.form;
    if (!form || !form.destinationNumber.trim()) return;
    form.lookupError = ''; form.destination = null;
    this.api.transferDestination(this.account.id, form.destinationNumber.trim())
      .pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: destination => form.destination = destination,
        error: e => form.lookupError = apiErrorMessage(e, 'No encontramos esa cuenta.') });
  }

  get amountCents() { return this.form && AMOUNT_TEXT_PATTERN.test(this.form.amount.trim()) ? moneyCents(this.form.amount) : null; }
  /** Ayuda visual: el servidor decide con el umbral del producto vigente. */
  get needsApproval() {
    const threshold = moneyCents(this.context?.policy.approvalThreshold ?? null), amount = this.amountCents;
    return threshold !== null && amount !== null && amount >= threshold;
  }
  get overAvailable() {
    const amount = this.amountCents, available = moneyCents(this.context?.balance.availableBalance ?? null);
    return amount !== null && available !== null && amount > available;
  }
  get overLimit() {
    const amount = this.amountCents, max = moneyCents(this.context?.policy.maxPerOperation ?? null);
    const remaining = moneyCents(this.context?.policy.remainingToday ?? null);
    return amount !== null && ((max !== null && amount > max) || (remaining !== null && amount > remaining));
  }
  get ready() {
    const form = this.form, amount = this.amountCents;
    return !!form && !this.blocker && !!form.destination?.eligible && amount !== null && amount > 0n && !this.overAvailable
      && !this.overLimit && form.concept.trim().length >= 3 && (this.needsApproval || !!this.context?.canExecute)
      && (!this.companyHolder || !!this.business.instruction);
  }
  confirm() { if (this.ready && this.form) this.form.step = 'CONFIRM'; }
  back() { if (this.form) this.form.step = 'EDIT'; }

  submit() {
    const form = this.form, context = this.context;
    if (!form || !context?.holder || !form.destination || this.busy || !this.ready) return;
    this.busy = true; form.error = '';
    this.api.createTransfer(this.account.id, {
      holderClientId: context.holder.clientId, destinationAccountId: form.destination.accountId, amount: form.amount.trim(),
      concept: form.concept.trim(), idempotencyKey: form.key,
      ...(this.companyHolder ? { businessInstruction: this.business.instruction } : {})
    }).pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: transfer => {
          this.form = null;
          if (transfer.status === 'EXECUTED') {
            this.toast.success(`Transferencia ejecutada: ${transfer.voucherNumber}.`);
            this.openVoucher(transfer);
          } else {
            this.toast.success('Solicitud de transferencia registrada: los fondos quedan reservados hasta su aprobación.');
          }
          this.load(); this.changed.emit();
        },
        // La misma clave se conserva: un reintento tras un error de red recupera la misma transferencia.
        error: e => { form.step = 'EDIT'; form.error = apiErrorMessage(e, 'No pudimos registrar la transferencia. Puedes reintentar sin duplicarla.'); }
      });
  }

  approve(item: AccountTransfer) {
    this.run(this.api.decideTransfer(item.id, 'approve', item.version, null), 'Transferencia aprobada y ejecutada.');
  }
  askDecision(item: AccountTransfer, action: 'reject' | 'cancel') {
    this.form = null; this.reversal = null;
    this.decision = { transfer: item, action, reason: '', error: '' };
  }
  confirmDecision() {
    const decision = this.decision;
    if (!decision || decision.reason.trim().length < 3) return;
    this.run(this.api.decideTransfer(decision.transfer.id, decision.action, decision.transfer.version, decision.reason.trim()),
      decision.action === 'reject' ? 'Transferencia rechazada: la reserva se liberó.' : 'Transferencia cancelada: la reserva se liberó.',
      error => decision.error = error);
  }
  askReversal(item: AccountTransfer) {
    this.form = null; this.decision = null;
    this.reversal = { transfer: item, reason: '', evidence: '', key: newIdempotencyKey(), error: '' };
  }
  get reversalReady() {
    return !!this.reversal && this.reversal.reason.trim().length >= 3 && this.reversal.evidence.trim().length >= 10 && !this.busy;
  }
  submitReversal() {
    const reversal = this.reversal;
    if (!reversal || !this.reversalReady) return;
    this.busy = true; reversal.error = '';
    this.api.requestTransferReversal(reversal.transfer.id, reversal.reason.trim(), reversal.evidence.trim(), reversal.key)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: result => {
          this.reversal = null;
          this.toast.success(result.status === 'REVIEW_REQUIRED'
            ? 'Reverso registrado como incidencia: el destino ya no tiene los fondos y no se movió dinero.'
            : 'Reverso solicitado: los fondos del destino quedan reservados hasta que otra persona decida.');
          this.load(); this.changed.emit();
        },
        error: e => reversal.error = apiErrorMessage(e, 'No pudimos solicitar el reverso. Puedes reintentar sin duplicarlo.')
      });
  }
  private run(request: Observable<AccountTransfer>, message: string, onError?: (error: string) => void) {
    if (this.busy) return;
    this.busy = true; this.error = '';
    request.pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy)).subscribe({
      next: () => { this.decision = null; this.toast.success(message); this.load(); this.changed.emit(); },
      error: e => {
        const text = apiErrorMessage(e, 'No pudimos registrar la decisión.');
        if (onError) onError(text); else this.error = text;
      }
    });
  }

  direction(item: AccountTransfer) { return item.direction ?? (item.originAccountId === this.account.id ? 'OUTGOING' : 'INCOMING'); }
  counterparty(item: AccountTransfer) {
    return this.direction(item) === 'OUTGOING' ? item.destinationAccountNumber : item.originAccountNumber;
  }
  openVoucher(item: AccountTransfer) {
    this.api.transferVoucher(item.id).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: voucher => this.voucher = voucher, error: e => this.error = apiErrorMessage(e, 'No pudimos abrir el comprobante.') });
  }
  openReversalVoucher(item: AccountTransfer) {
    if (!item.reversalId) return;
    this.api.transferReversalVoucher(item.reversalId).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: voucher => this.voucher = voucher, error: e => this.error = apiErrorMessage(e, 'No pudimos abrir el comprobante.') });
  }
  get approvalInfo() {
    const approval = this.voucher?.snapshot.approval;
    return approval && approval.required ? approval : null;
  }
  print() { window.print(); }
}

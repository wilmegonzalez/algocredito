import { accountNewActivityAllowed, accountExitAllowed } from '../account-license.presentation';
import {BankEvidenceComponent} from '../../documents/components/bank-evidence.component';
import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, EventEmitter, inject, Input, OnChanges, Output
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs';
import { LucideLandmark as Landmark, LucidePrinter as Printer, LucideReceipt as Receipt, LucideUndo2 as Undo } from '@lucide/angular';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { OperationalContextService } from '../../../core/operational-context.service';
import { ToastService } from '../../../core/toast.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import {
  BANK_DEPOSIT_CHANNEL_LABELS, BANK_DEPOSIT_STATUS_LABELS, BANK_REVERSAL_STATUS_LABELS, bankDepositTone, formatCalendarDate,
  formatMoneyText, newIdempotencyKey
} from '../accounts.labels';
import type {
  AccountBankDepositsView, BankDeposit, BankDepositChannel, BankDepositContext, BankDepositVoucherDocument, CustomerAccountDetail
} from '../accounts.models';

const AMOUNT = /^\d{1,16}(\.\d{1,2})?$/;

/**
 * Depósitos por transferencia bancaria y cheque de la cuenta (189).
 *
 * Registrar una transferencia o un cheque no acredita nada: queda «en tránsito», fuera del saldo y del disponible,
 * hasta que otra persona confirma en el banco que el dinero llegó. Rechazo, devolución del cheque y vencimiento cierran
 * el registro sin efecto. Después de acreditar, un reverso lo pide una persona y lo aprueba otra. El servidor decide
 * permisos, segregación y fondos; la pantalla solo muestra lo que cada quien puede hacer.
 */
@Component({
  selector: 'app-account-bank-deposits',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule,BankEvidenceComponent, IconComponent, StatusBadgeComponent],
  templateUrl: './account-bank-deposits.component.html',
  styleUrl: './account-bank-deposits.component.scss'
})
export class AccountBankDepositsComponent implements OnChanges {
  private readonly api = inject(AccountsApi);
  private readonly session = inject(SessionService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly operational = inject(OperationalContextService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  get newActivityAllowed() { return accountNewActivityAllowed(this.account); }
  get exitAllowed() { return accountExitAllowed(this.account); }
  @Input({ required: true }) account!: CustomerAccountDetail;
  @Output() readonly changed = new EventEmitter<void>();
  readonly icons = { Landmark, Printer, Receipt, Undo };
  readonly money = formatMoneyText;
  readonly date = formatCalendarDate;
  readonly channelLabels = BANK_DEPOSIT_CHANNEL_LABELS;
  readonly statusLabels = BANK_DEPOSIT_STATUS_LABELS;
  readonly reversalLabels = BANK_REVERSAL_STATUS_LABELS;
  readonly tone = bankDepositTone;
  view: AccountBankDepositsView | null = null;
  context: BankDepositContext | null = null;
  vouchers: BankDepositVoucherDocument[] = [];
  loading = false; busy = false; error = ''; formError = '';
  unavailable = false; formOpen = false; page = 1;
  form = this.emptyForm('TRANSFER');
  private formKey = newIdempotencyKey();

  get canRegister() { return accountNewActivityAllowed(this.account) && this.session.hasPermission('accounts.deposits.create') && this.account?.status === 'ACTIVE'; }
  get lastPage() { return this.view ? Math.max(1, Math.ceil(this.view.total / this.view.pageSize)) : 1; }
  get today() { return this.operational.operationalDate(); }

  ngOnChanges() { this.load(1); }

  private emptyForm(channel: BankDepositChannel) {
    return { channel, bankAccountId: '', amount: '', bankReference: '', valueDate: this.operational?.operationalDate() ?? '',
      payerName: '', payerDocument: '', payerBank: '', checkAccount: '', checkNumber: '', note: '', representedOf: '' };
  }

  load(page = this.page) {
    this.page = page;
    this.loading = true; this.error = '';
    this.api.accountBankDeposits(this.account.id, page)
      .pipe(finalize(() => { this.loading = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: view => { this.view = view; this.unavailable = false; },
        error: e => {
          if ([403, 404, 503].includes(e?.status)) { this.unavailable = true; this.view = null; }
          else this.error = apiErrorMessage(e, 'No pudimos consultar los depósitos bancarios de la cuenta.');
        }
      });
  }

  openForm(channel: BankDepositChannel) {
    this.form = this.emptyForm(channel);
    this.formKey = newIdempotencyKey();
    this.formError = ''; this.formOpen = true;
    this.api.bankDepositContext(this.account.id).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: context => {
          this.context = context;
          if (context.bankAccounts.length === 1) this.form.bankAccountId = context.bankAccounts[0]!.id;
        },
        error: e => this.formError = apiErrorMessage(e, 'No pudimos preparar el registro.')
      });
  }
  closeForm() { this.formOpen = false; this.formError = ''; }
  /** Al cambiar el contenido, la clave cambia: un reintento del mismo envío reutiliza la anterior. */
  touched() { this.formKey = newIdempotencyKey(); }

  formInvalid(): string | null {
    const f = this.form;
    if (!f.bankAccountId) return 'Elige el banco donde se recibió el dinero.';
    if (!AMOUNT.test(f.amount.trim()) || Number(f.amount) <= 0) return 'Indica un importe válido, con hasta dos decimales.';
    if (!f.valueDate || f.valueDate > this.today) return 'La fecha del banco no puede ser posterior a hoy.';
    if (f.payerName.trim().length < 2) return f.channel === 'TRANSFER' ? 'Indica quién envió la transferencia.' : 'Indica el librador del cheque.';
    if (f.channel === 'TRANSFER' && !f.bankReference.replace(/[^A-Za-z0-9]/g, '')) return 'Indica la referencia bancaria.';
    if (f.channel === 'CHECK' && (!f.payerBank.trim() || !f.checkAccount.trim() || !f.checkNumber.trim())) {
      return 'Indica el banco, la cuenta y el número del cheque.';
    }
    return null;
  }

  submit() {
    if (this.busy) return;
    const invalid = this.formInvalid();
    if (invalid) { this.formError = invalid; return; }
    const f = this.form, text = (value: string) => value.trim() || null;
    this.busy = true; this.formError = '';
    this.api.registerBankDeposit(this.account.id, {
      channel: f.channel, bankAccountId: f.bankAccountId, amount: f.amount.trim(), bankReference: text(f.bankReference),
      valueDate: f.valueDate, payerName: f.payerName.trim(), payerDocument: text(f.payerDocument),
      payerBank: text(f.payerBank),
      checkAccount: f.channel === 'CHECK' ? text(f.checkAccount) : null, checkNumber: f.channel === 'CHECK' ? text(f.checkNumber) : null,
      note: text(f.note), representedOf: f.channel === 'CHECK' && f.representedOf ? f.representedOf : null, idempotencyKey: this.formKey
    }).pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: () => {
          this.toast.success('Depósito registrado en tránsito: otra persona debe confirmarlo en el banco para acreditarlo.');
          this.formOpen = false; this.load(1);
        },
        error: e => this.formError = apiErrorMessage(e, 'No pudimos registrar el depósito.')
      });
  }

  private summary(item: BankDeposit) {
    return [{ label: this.channelLabels[item.channel] ?? item.channel, value: item.channel === 'TRANSFER'
      ? `${item.bankName} · ${item.bankReference}` : `${item.payerBank} · cheque ${item.checkNumber}` },
    { label: 'Importe', value: `${this.money(item.amount)} ${item.currency}`, emphasis: true }];
  }

  async confirm(item: BankDeposit) {
    if (this.busy) return;
    const evidence = await this.confirmation.askReason({
      title: 'Confirmar depósito en el banco', confirmLabel: 'Confirmar y acreditar', tone: 'primary',
      message: 'Acredita el importe a la cuenta con su asiento (banco contra depósitos de clientes) y emite el comprobante. Hazlo solo si viste el dinero en el banco.',
      summary: this.summary(item),
      reason: { label: 'Dónde lo verificaste (extracto, línea o aviso del banco)', minLength: 5, maxLength: 1000 }
    });
    if (evidence === null) return;
    this.busy = true;
    this.api.confirmBankDeposit(item.id, item.version, evidence)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: result => { this.toast.success(`Depósito acreditado: ${result.voucherNumber}.`); this.load(); this.changed.emit(); },
        error: e => { this.toast.error(apiErrorMessage(e, 'No pudimos confirmar el depósito.')); this.load(); }
      });
  }

  async close(item: BankDeposit, action: 'reject' | 'return') {
    if (this.busy) return;
    const reason = await this.confirmation.askReason({
      title: action === 'return' ? 'Registrar cheque devuelto' : 'Rechazar depósito', tone: 'primary',
      confirmLabel: action === 'return' ? 'Registrar devolución' : 'Rechazar',
      message: 'No se acredita nada. El registro queda en el historial con el motivo.', summary: this.summary(item),
      reason: { label: 'Motivo', minLength: REASON_MIN_LENGTH, maxLength: 1000 }
    });
    if (reason === null) return;
    this.busy = true;
    this.api.closeBankDeposit(item.id, action, item.version, reason)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: () => { this.toast.success(action === 'return' ? 'Cheque registrado como devuelto.' : 'Depósito rechazado.'); this.load(); },
        error: e => { this.toast.error(apiErrorMessage(e, 'No pudimos registrar el cambio.')); this.load(); } });
  }

  async requestReversal(item: BankDeposit) {
    if (this.busy) return;
    const reason = await this.confirmation.askReason({
      title: 'Solicitar reverso del depósito', confirmLabel: 'Solicitar reverso', tone: 'primary',
      message: 'Se reservan los fondos y otra persona aprueba el reverso. Si la cuenta no tiene disponible suficiente, queda en revisión sin mover dinero.',
      summary: this.summary(item), reason: { label: 'Motivo y aviso del banco', minLength: 5, maxLength: 1000 }
    });
    if (reason === null) return;
    this.busy = true;
    this.api.requestBankDepositReversal(item.id, reason, reason, newIdempotencyKey())
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: result => {
          if (result.status === 'REVIEW_REQUIRED') this.toast.error(`Reverso en revisión: ${result.reviewReason ?? 'sin fondos suficientes'}`);
          else this.toast.success('Reverso solicitado: debe aprobarlo otra persona.');
          this.load(); this.changed.emit();
        },
        error: e => this.toast.error(apiErrorMessage(e, 'No pudimos solicitar el reverso.'))
      });
  }

  async decideReversal(item: BankDeposit, action: 'approve' | 'reject' | 'cancel') {
    if (this.busy || !item.reversalId || item.reversalVersion === null) return;
    let reason: string | null = null;
    if (action === 'approve') {
      if (!await this.confirmation.ask({ title: 'Aprobar reverso del depósito', confirmLabel: 'Aprobar y revertir', tone: 'primary',
        message: 'Se debita el importe de la cuenta (con los fondos reservados), se revierte el asiento y se emite un comprobante.',
        summary: this.summary(item) })) return;
    } else {
      reason = await this.confirmation.askReason({ title: action === 'reject' ? 'Rechazar reverso' : 'Cancelar reverso', tone: 'primary',
        confirmLabel: action === 'reject' ? 'Rechazar' : 'Cancelar reverso', message: 'El depósito acreditado se conserva y la reserva se libera.',
        summary: this.summary(item), reason: { label: 'Motivo', minLength: REASON_MIN_LENGTH, maxLength: 1000 } });
      if (reason === null) return;
    }
    this.busy = true;
    this.api.decideBankDepositReversal(item.reversalId, action, item.reversalVersion, reason)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: result => {
          this.toast.success(result.status === 'EXECUTED' ? `Depósito revertido: ${result.voucherNumber}.` : 'Reverso actualizado.');
          this.load(); this.changed.emit();
        },
        error: e => { this.toast.error(apiErrorMessage(e, 'No pudimos registrar la decisión.')); this.load(); }
      });
  }

  openVoucher(item: BankDeposit) {
    this.api.bankDepositVoucher(item.id).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => this.vouchers = page.items, error: e => this.error = apiErrorMessage(e, 'No pudimos abrir el comprobante.') });
  }
  print() { window.print(); }
  go(delta: number) { this.load(Math.min(this.lastPage, Math.max(1, this.page + delta))); }
}

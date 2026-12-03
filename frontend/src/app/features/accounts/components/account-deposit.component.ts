import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, EventEmitter, inject, Input, OnChanges, Output } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs';
import { LucideBanknote as Banknote, LucideInfo as Info, LucidePrinter as Printer, LucideReceipt as Receipt } from '@lucide/angular';
import { ToastService } from '../../../core/toast.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import { AMOUNT_TEXT_PATTERN, COMMERCIAL_UNAVAILABLE_SHORT, centsText, formatMoneyText, moneyCents, newIdempotencyKey } from '../accounts.labels';
import type { AccountDeposit, AccountVoucher, CustomerAccountDetail, DepositContext, DepositDenomination } from '../accounts.models';
import { ClientNamePipe } from '../../../shared/format/client-name';

interface DepositForm {
  sessionId: string; amount: string; description: string;
  received: Record<string, number | null>; change: Record<string, number | null>;
  key: string; step: 'EDIT' | 'CONFIRM'; error: string;
  /** Sin respuesta del servidor: el contenido queda fijo y solo se reintenta con la misma clave. */
  uncertain?: boolean;
}

/**
 * Sin respuesta no se sabe si el depósito se registró. El servidor responde
 * primero el replay de la clave idempotente (mismo contenido, mismo depósito), así
 * que reintentar con la misma clave y los mismos datos es la comprobación segura:
 * si ya se registró devuelve el mismo comprobante y, si no, lo registra una vez.
 */
export const DEPOSIT_UNCERTAIN_MESSAGE = 'No recibimos respuesta del servidor. El depósito está protegido contra duplicados: '
  + 'pulsa «Comprobar y reintentar» con los mismos datos. Si ya se registró, verás el mismo comprobante; si no, se registrará una sola vez.';

/**
 * Depósito en efectivo a la cuenta (163). La pantalla solo prepara el comando:
 * Caja, Contabilidad, el subledger y la base validan y registran todo en una
 * transacción. Los totales se muestran en centavos exactos (BigInt) como
 * ayuda; el servidor vuelve a calcularlos. La clave idempotente se conserva al
 * reintentar, así un doble clic o un timeout nunca duplican el depósito.
 */
@Component({
  selector: 'app-account-deposit',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ClientNamePipe, CommonModule, FormsModule, IconComponent],
  templateUrl: './account-deposit.component.html',
  styleUrl: './account-deposit.component.scss'
})
export class AccountDepositComponent implements OnChanges {
  private readonly api = inject(AccountsApi);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  @Input({ required: true }) account!: CustomerAccountDetail;
  @Output() readonly deposited = new EventEmitter<void>();
  readonly icons = { Banknote, Info, Printer, Receipt };
  readonly money = formatMoneyText;
  context: DepositContext | null = null;
  form: DepositForm | null = null;
  /** Depósito con resultado desconocido: se conserva aunque se cierre el formulario hasta comprobarlo. */
  private uncertainForm: DepositForm | null = null;
  deposits: AccountDeposit[] = [];
  voucher: AccountVoucher | null = null;
  busy = false; error = '';

  ngOnChanges() { this.loadDeposits(); }

  loadDeposits() {
    this.api.deposits(this.account.id).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => this.deposits = page.items, error: () => this.deposits = [] });
  }

  start() {
    this.error = '';
    this.api.depositContext(this.account.id).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: context => {
          this.context = context;
          // Con un resultado pendiente de comprobar no se abre otro depósito con otra clave.
          this.form = this.uncertainForm ?? { sessionId: context.sessions[0]?.id ?? '', amount: '', description: '',
            received: {}, change: {}, key: newIdempotencyKey(), step: 'EDIT', error: '' };
        },
        error: e => this.error = apiErrorMessage(e, 'No pudimos preparar el depósito.')
      });
  }
  cancel() {
    // Al cerrar con un resultado desconocido se refresca la lista: si el depósito se registró, aparece allí.
    if (this.form?.uncertain) { this.uncertainForm = this.form; this.loadDeposits(); }
    this.form = null;
  }

  get blocker(): string {
    const c = this.context;
    if (!c) return '';
    if (!c.commercialAvailable) return COMMERCIAL_UNAVAILABLE_SHORT;
    if (!c.depositor) return 'La cuenta no tiene un titular vigente.';
    if (!c.accountingConfigured) return 'Contabilidad aún no tiene configurada la cuenta de pasivo de depósitos de clientes.';
    if (!c.sessions.length) return 'Abre tu jornada de caja en esta moneda para recibir el efectivo.';
    return '';
  }

  private total(lines: Record<string, number | null>): bigint {
    let total = 0n;
    for (const denomination of this.context?.denominations ?? []) {
      const quantity = lines[denomination.id];
      if (quantity && Number.isInteger(quantity) && quantity > 0) total += BigInt(quantity) * (moneyCents(denomination.faceValue) ?? 0n);
    }
    return total;
  }
  get amountCents() { return this.form && AMOUNT_TEXT_PATTERN.test(this.form.amount.trim()) ? moneyCents(this.form.amount) : null; }
  get receivedText() { return this.form ? centsText(this.total(this.form.received)) : '0.00'; }
  get changeText() { return this.form ? centsText(this.total(this.form.change)) : '0.00'; }
  /** Recibido − cambio − importe: cero cuando el desglose cuadra. */
  get differenceCents(): bigint | null {
    const amount = this.amountCents;
    return this.form && amount !== null ? this.total(this.form.received) - this.total(this.form.change) - amount : null;
  }
  get balanced() { return this.differenceCents === 0n; }
  get differenceText() { const value = this.differenceCents; return value === null ? '—' : centsText(value); }
  get ready() {
    const amount = this.amountCents;
    return !!this.form && !this.blocker && !!this.form.sessionId && amount !== null && amount > 0n && this.differenceCents === 0n;
  }
  lines(source: Record<string, number | null>) {
    return Object.entries(source).filter(([, quantity]) => !!quantity && quantity > 0)
      .map(([denominationId, quantity]) => ({ denominationId, quantity: quantity as number }));
  }
  label(denomination: DepositDenomination) { return `${this.money(denomination.faceValue)} ${denomination.kind === 'COIN' ? '(moneda)' : ''}`.trim(); }
  confirm() { if (this.ready && this.form) this.form.step = 'CONFIRM'; }
  back() { if (this.form && !this.form.uncertain) this.form.step = 'EDIT'; }

  submit() {
    const form = this.form, context = this.context;
    if (!form || !context?.depositor || this.busy || !this.ready) return;
    this.busy = true; form.error = '';
    this.api.createDeposit(this.account.id, {
      depositorClientId: context.depositor.clientId, amount: form.amount.trim(), cashSessionId: form.sessionId,
      receivedLines: this.lines(form.received), changeLines: this.lines(form.change),
      description: form.description.trim() || null, idempotencyKey: form.key
    }).pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: deposit => {
          this.form = null; this.uncertainForm = null;
          this.toast.success(`Depósito registrado: ${deposit.voucherNumber ?? deposit.cashOperationCode}.`);
          this.loadDeposits(); this.deposited.emit(); this.openVoucher(deposit.id);
        },
        // La misma clave se conserva siempre. Sin respuesta, el contenido queda fijo para que el reintento sea el
        // replay del mismo depósito; una respuesta del servidor (el depósito no se registró) permite corregir los datos.
        error: e => {
          if (e?.error?.code === 'OPERATION_UNCERTAIN') {
            form.uncertain = true; form.step = 'CONFIRM'; form.error = DEPOSIT_UNCERTAIN_MESSAGE;
            return;
          }
          form.uncertain = false; this.uncertainForm = null;
          form.step = 'EDIT'; form.error = apiErrorMessage(e, 'No pudimos registrar el depósito. Puedes reintentar sin duplicarlo.');
        }
      });
  }

  openVoucher(depositId: string) {
    this.api.voucher(depositId).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: voucher => this.voucher = voucher,
        error: e => this.error = apiErrorMessage(e, 'No pudimos abrir el comprobante.') });
  }
  print() { window.print(); }
}

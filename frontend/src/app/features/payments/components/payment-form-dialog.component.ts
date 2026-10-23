import type { Denomination } from '../../../shared/data-access/denominations-api.service';
import { CashDenominationGridComponent } from '../../cash/components/cash-denomination-grid.component';
import { denominationLinesTotal, type CashDenominationEntry } from '../../cash/domain/cash-page.types';
import { ValidationFocusDirective } from '../../../shared/ui/validation-focus.directive';
import { FormErrorSummaryComponent } from '../../../shared/ui/form-error-summary.component';
import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { AfterViewInit, OnChanges, SimpleChanges, Component, ElementRef, EventEmitter, Input, Output, ViewChild, inject } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import {
  LucideHandCoins as HandCoins,
  LucideReceiptText as ReceiptText,
  LucideX as X
} from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import { MoneyInputComponent } from '../../../shared/ui/money-input.component';
import {
  amountForSelection,
  expectedSettledInstallments,
  selectableInstallmentCount,
  type InstallmentSelection
} from '../domain/payment-installment-selection';
import { currencySymbol } from '../../../shared/format/number-format';
import { formatMoney } from '../../../shared/utils/currency';
import type { EligibleCashSessions } from '../../cash/models/cash.models';
import type { Installment, Loan, LoanDetail } from '../../loans/models/loans.models';
import {
  installmentPaymentStatusLabel,
  loanBalanceForPayment,
  loanCurrencyForPayment,
  nextPendingLoanInstallment,
  paymentMethodLabel,
  pendingLoanInstallments
} from '../domain/payments-page.logic';
import type {
  PaymentCollectorOption,
  PaymentForm,
  PaymentFormType,
  PrincipalPaymentStrategy
} from '../domain/payments-page.types';
import type { PaymentFormMode } from '../domain/payment-form-mode';
import type { PaymentDueContext, PaymentPreview } from '../models/payments.models';
import { PaymentPreviewPanelComponent } from './payment-preview-panel.component';
import type { LoanPaymentAccountOption, LoanPaymentContext } from '../../accounts/accounts.models';
import { LOAN_PAYMENT_ACCOUNT_REASON_LABELS, LOAN_PAYMENT_AUTHORIZATION_LABELS, formatMoneyText } from '../../accounts/accounts.labels';
import {
  accountFundingOffered, accountFundingRequirement, accountPaymentNeedsApproval, selectedFundingAccount,
  type AccountFundingForm, type PaymentFundingSource
} from '../domain/account-funding';

@Component({
  selector: 'app-payment-form-dialog',
  standalone: true,
  imports: [ValidationFocusDirective, FormErrorSummaryComponent, ApiErrorComponent, AppDatePipe, 
    CommonModule,
    FormsModule,
    IconComponent,
    MoneyInputComponent,
    AccessibleDialogDirective,
    PaymentPreviewPanelComponent,
    CashDenominationGridComponent
  ],
  templateUrl: './payment-form-dialog.component.html',
  styleUrl: './payment-form-dialog.component.scss'
})
export class PaymentFormDialogComponent implements AfterViewInit, OnChanges {
  private readonly host: ElementRef<HTMLElement> = inject(ElementRef);
  @ViewChild('loanSearchInput') private loanSearchInput?: ElementRef<HTMLInputElement>;

  @Input({ required: true }) model!: PaymentForm;
  @Input({ required: true }) loans: readonly Loan[] = [];
  @Input() loanSearch = '';
  /** Hay más préstamos que los que caben en el desplegable. */
  @Input() loanOptionsTruncated = false;
  @Input({ required: true }) collectors: readonly PaymentCollectorOption[] = [];
  @Input({ required: true }) selectedLoanDetail: LoanDetail | null = null;
  @Input({ required: true }) dueContext: PaymentDueContext | null = null;
  /** Cuánto cobrar en un pago de cuotas; lo decide y guarda la página. */
  @Input() installmentSelection: InstallmentSelection = { kind: 'CUSTOM' };
  @Input({ required: true }) eligibleCash: EligibleCashSessions | null = null;
  @Input({ required: true }) loadingLoanDetail = false;
  @Input({ required: true }) loadingCashContext = false;
  @Input({ required: true }) uploadingEvidence = false;
  @Input({ required: true }) saving = false;
  @Input({ required: true }) error = '';
  /** Cierre 2H: qué cambió en el préstamo desde la revisión (409 de intención). */
  @Input() intentChange = '';
  @Input({ required: true }) allowPrincipalPrepayments = true;
  @Input({ required: true }) principalBlockMessage = '';
  @Input({ required: true }) defaultCurrency = 'DOP';
  /**
   * Modo del formulario. `FULL` es el de siempre y sigue siendo el único
   * válido cuando hay separación de funciones; `QUICK` es para quien
   * atiende solo.
   */
  @Input({ required: true }) mode: PaymentFormMode = 'FULL';
  @Input({ required: true }) quickModeAvailable = false;
  @Input({ required: true }) quickModeUnavailableReason = '';
  /** Resumen calculado por el backend. Nunca se recalcula aquí. */
  @Input({ required: true }) preview: PaymentPreview | null = null;
  @Input({ required: true }) previewLoading = false;
  /** En modo rápido, los campos avanzados se revelan bajo demanda. */
  showAdvanced = false;
  /**
   * Fuente de los fondos (170). «Cuenta del cliente» solo aparece si el servidor
   * devolvió cuentas del prestatario y quien cobra puede pedir el débito; sin
   * ese contexto el formulario es el de siempre.
   */
  @Input() fundingSource: PaymentFundingSource = 'METHOD';
  @Input() accountContext: LoanPaymentContext | null = null;
  @Input() loadingAccountContext = false;
  @Input() accountFunding: AccountFundingForm | null = null;
  @Output() readonly fundingSourceChanged = new EventEmitter<PaymentFundingSource>();
  @Output() readonly fundingAccountChanged = new EventEmitter<string>();
  readonly accountReasonLabels = LOAN_PAYMENT_ACCOUNT_REASON_LABELS;
  readonly authorizationLabels = LOAN_PAYMENT_AUTHORIZATION_LABELS;
  readonly accountMoney = formatMoneyText;

  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<NgForm>();
  @Output() readonly loanChanged = new EventEmitter<string>();
  @Output() readonly loanSearchChanged = new EventEmitter<string>();
  @Output() readonly paymentTypeChanged = new EventEmitter<PaymentFormType>();
  @Output() readonly principalStrategyChanged = new EventEmitter<PrincipalPaymentStrategy>();
  @Output() readonly pendingAmountRequested = new EventEmitter<void>();
  @Output() readonly paymentMethodChanged = new EventEmitter<void>();
  @Output() readonly cashSessionChanged = new EventEmitter<void>();
  @Output() readonly collectorModeChanged = new EventEmitter<void>();
  @Output() readonly evidenceSelected = new EventEmitter<Event>();
  @Output() readonly modeChanged = new EventEmitter<PaymentFormMode>();
  @Output() readonly amountChanged = new EventEmitter<void>();
  @Output() readonly installmentSelectionChanged = new EventEmitter<InstallmentSelection>();

  @Input() denominations: readonly Denomination[] = [];
  receivedCash: CashDenominationEntry[] = [];
  changeCash: CashDenominationEntry[] = [];

  ngOnChanges(changes: SimpleChanges): void {
    if (!changes['denominations'] && !changes['model']) return;
    const entries = (lines: PaymentForm['receivedDenominationLines']) => this.denominations.map(d => ({
      denominationId: d.id, faceValue: d.faceValue, kind: d.kind,
      quantity: lines?.find(line => line.denominationId === d.id)?.quantity ?? 0
    }));
    this.receivedCash = entries(this.model?.receivedDenominationLines);
    this.changeCash = entries(this.model?.changeDenominationLines);
  }

  get physicalCashRequired(): boolean {
    return !this.payingFromAccount && this.model.method === 'CASH' && !!this.model.cashSessionId;
  }

  get physicalCashMatches(): boolean {
    const lines = [...this.receivedCash, ...this.changeCash];
    return this.receivedCash.some(line => line.quantity > 0)
      && lines.every(line => Number.isInteger(line.quantity) && line.quantity >= 0)
      && Math.round((denominationLinesTotal(this.receivedCash)
        - denominationLinesTotal(this.changeCash)) * 100) === Math.round(Number(this.model.amount) * 100);
  }

  physicalCashChanged(): void {
    const selected = (entries: CashDenominationEntry[]) => entries
      .filter(line => line.quantity > 0).map(({ denominationId, quantity }) => ({ denominationId, quantity }));
    this.model.receivedDenominationLines = selected(this.receivedCash);
    this.model.changeDenominationLines = selected(this.changeCash);
  }

  readonly icons = { HandCoins, ReceiptText, X };

  get pendingInstallments(): Installment[] {
    return pendingLoanInstallments(this.selectedLoanDetail);
  }

  get nextInstallment(): Installment | undefined {
    return nextPendingLoanInstallment(this.selectedLoanDetail);
  }

  /**
   * Si hay algo que explicar además del importe.
   *
   * Con una cuota corriente y sin mora, el desglose repetiría el mismo número
   * tres veces. Solo aparece cuando hay mora, cargos o varias cuotas.
   */
  get hasDueBreakdown(): boolean {
    const d = this.dueContext;
    if (!d?.amount) return false;
    return d.breakdown.lateFeeAmount > 0
      || d.breakdown.chargesAmount > 0
      || d.installments.length > 1;
  }

  /** Cuotas exigibles que se pueden completar desde aquí. */
  get selectableCount(): number {
    return selectableInstallmentCount(this.dueContext);
  }

  /** Importe del servidor para completar las `count` cuotas más antiguas. */
  amountFor(count: number): number {
    return amountForSelection(this.dueContext, { kind: 'INSTALLMENTS', count }) ?? 0;
  }

  installmentNumberAt(count: number): number | undefined {
    return this.dueContext?.installments[count - 1]?.installmentNumber;
  }

  isCountSelected(count: number): boolean {
    return this.installmentSelection.kind === 'INSTALLMENTS'
      && this.installmentSelection.count === count;
  }

  /** Opciones de «Varias cuotas»: entre dos y una menos que todas. */
  get multipleCounts(): number[] {
    return Array.from({ length: Math.max(0, this.selectableCount - 2) }, (_, index) => index + 2);
  }

  get multipleSelected(): boolean {
    return this.installmentSelection.kind === 'INSTALLMENTS'
      && this.installmentSelection.count > 1
      && this.installmentSelection.count < this.selectableCount;
  }

  get multipleCount(): number {
    return this.multipleSelected && this.installmentSelection.kind === 'INSTALLMENTS'
      ? this.installmentSelection.count
      : 2;
  }

  get expectedInstallments(): number | null {
    return expectedSettledInstallments(this.installmentSelection);
  }

  chooseCount(count: number): void {
    this.installmentSelectionChanged.emit({ kind: 'INSTALLMENTS', count });
  }

  chooseCustom(): void {
    this.installmentSelectionChanged.emit({ kind: 'CUSTOM' });
  }

  get dueInstallmentsLabel(): string {
    const count = this.dueContext?.installments.length ?? 0;
    if (count > 1) return `${count} cuotas exigibles`;
    const installment = this.dueContext?.installments[0];
    return installment ? `Cuota #${installment.installmentNumber}` : 'Sin cuota exigible';
  }

  get dueDateLabel(): string {
    const installment = this.dueContext?.installments[0];
    if (!installment) return 'No hay cuotas pendientes.';
    return this.dueContext?.kind === 'OVERDUE'
      ? `Vencida desde ${installment.dueDate.slice(0, 10)}`
      : `Vence ${installment.dueDate.slice(0, 10)}`;
  }

  get selectedLoanBalance(): number {
    return loanBalanceForPayment(
      this.selectedLoanDetail,
      [...this.loans],
      this.model.loanId
    );
  }

  ngAfterViewInit(): void {
    // El primer gesto es buscar: el cursor ya está en el buscador.
    setTimeout(() => this.loanSearchInput?.nativeElement.focus());
  }

  /** Elegir un préstamo de los resultados. */
  pickLoan(loanId: string): void {
    this.model.loanId = loanId;
    this.loanChanged.emit(loanId);
    this.focusAmount();
  }

  /**
   * Enter en el buscador: si hay un solo resultado, o un término escrito y
   * un primer resultado, se elige. Con la lista vacía no hace nada; con
   * varios resultados y sin término tampoco, para no cobrar al equivocado.
   */
  pickFirstLoan(event: Event): void {
    event.preventDefault();
    const first = this.loans[0];
    if (!first) return;
    if (this.loans.length === 1 || this.loanSearch.trim().length >= 3) this.pickLoan(first.id);
  }

  /** Tras elegir el préstamo, el cursor pasa al monto en cuanto se pinta. */
  private focusAmount(): void {
    setTimeout(() => {
      this.host.nativeElement.querySelector<HTMLInputElement>('app-money-input input')?.focus();
    }, 50);
  }

  /** Volver a buscar: se limpia la elección, no el término escrito. */
  clearLoan(): void {
    this.model.loanId = '';
    this.loanChanged.emit('');
  }

  /** El préstamo elegido, tal como llegó en la lista. */
  get selectedLoan(): Loan | undefined {
    return this.loans.find((loan) => loan.id === this.model.loanId);
  }

  /** El símbolo que va dentro del campo de importe: «RD$», «US$». */
  get amountSymbol(): string {
    return currencySymbol(this.selectedCurrency);
  }

  /**
   * El tope del cobro: el saldo del préstamo, o el capital pendiente cuando es
   * un abono a capital.
   *
   * Antes lo comprobaba el atributo `max` del campo numérico del navegador.
   * Ahora el importe se escribe con separador de miles y el navegador ya no
   * puede validarlo solo, así que la regla se dice aquí, con su mensaje, y
   * bloquea el botón. El servidor la vuelve a comprobar igual: esto evita el
   * viaje, no lo sustituye.
   */
  get amountLimit(): number {
    return this.model.paymentType === 'PRINCIPAL'
      ? this.principalRemaining
      : this.selectedLoanBalance;
  }

  get amountExceedsLimit(): boolean {
    const importe = Number(this.model.amount ?? 0);
    return this.amountLimit > 0 && importe > this.amountLimit;
  }

  get amountIsValid(): boolean {
    const importe = Number(this.model.amount ?? 0);
    return importe > 0 && !this.amountExceedsLimit;
  }

  get principalRemaining(): number {
    return this.selectedLoanDetail?.principalRemaining ?? 0;
  }

  get selectedCurrency(): string {
    return loanCurrencyForPayment(
      this.selectedLoanDetail,
      [...this.loans],
      this.model.loanId,
      this.defaultCurrency
    );
  }

  money(value: number, currency = this.selectedCurrency): string {
    return formatMoney(value, currency);
  }

  installmentStatusLabel(item: Installment): string {
    return installmentPaymentStatusLabel(
      item,
      this.selectedLoanDetail?.operationalDate
    );
  }

  get methodLabel(): string {
    return paymentMethodLabel(this.payingFromAccount ? 'CUSTOMER_ACCOUNT' : this.model.method);
  }

  get accountFundingOffered(): boolean { return accountFundingOffered(this.accountContext); }
  get payingFromAccount(): boolean { return this.fundingSource === 'ACCOUNT'; }
  get fundingAccount(): LoanPaymentAccountOption | null {
    return this.accountFunding ? selectedFundingAccount(this.accountContext, this.accountFunding) : null;
  }
  /** Desde el umbral del producto, el débito queda como solicitud que aprueba otra persona. */
  get accountNeedsApproval(): boolean {
    return accountPaymentNeedsApproval(this.fundingAccount, this.model.amount === null ? null : Number(this.model.amount));
  }
  /** Lo que falta para enviar el cobro con cuenta; la página lo vuelve a comprobar al confirmar. */
  get accountRequirement(): string {
    if (!this.payingFromAccount) return '';
    if (!this.accountFunding) return 'Selecciona la cuenta del cliente que pagará el préstamo.';
    return accountFundingRequirement(this.model, this.accountFunding, this.accountContext);
  }

  /** En modo rápido solo se piden préstamo y monto. Pagar con cuenta exige siempre la autorización completa. */
  get compact(): boolean {
    return this.mode === 'QUICK' && !this.showAdvanced && !this.payingFromAccount;
  }

  selectMode(mode: PaymentFormMode): void {
    if (mode === this.mode) return;
    this.showAdvanced = false;
    this.modeChanged.emit(mode);
  }

  backdrop(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) {
      this.closed.emit();
    }
  }
}

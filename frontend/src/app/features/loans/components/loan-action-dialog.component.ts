import { AmountInputDirective } from '../../../shared/ui/amount-input.directive';
import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { DenominationsApiService } from '../../../shared/data-access/denominations-api.service';
import { formatMoney } from '../../../shared/utils/currency';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { loanActionTitle, type LoanActionMode } from '../domain/loan-detail.presenter';
import type { LoanDetail } from '../models/loans.models';

export interface LoanActionSubmission {
  mode: LoanActionMode;
  reason: string;
  signedByName?: string;
  signatureMethod?: string;
  /** Cómo se entrega el dinero. En efectivo sale de una caja abierta. */
  disbursementMethod?: 'CASH' | 'TRANSFER' | 'CHECK';
  denominationLines?: Array<{ denominationId: string; quantity: number }>;
  edit?: {
    principal: number;
    annualInterestRate: number;
    installmentCount: number;
    frequency: string;
    firstPaymentDate: string;
    purpose: string;
    guarantees: string[];
  };
}

@Component({
  selector: 'app-loan-action-dialog',
  standalone: true,
  imports: [AmountInputDirective, ApiErrorComponent, FormsModule, AccessibleDialogDirective],
  templateUrl: './loan-action-dialog.component.html',
  styleUrl: './loan-action-dialog.component.scss'
})
export class LoanActionDialogComponent {
  private readonly denominationsApi = inject(DenominationsApiService);

  @Input({ required: true }) mode!: LoanActionMode;
  @Input({ required: true }) loan!: LoanDetail;
  @Input() acting = false;
  @Input() actionError = '';

  @Output() readonly closeRequested = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<LoanActionSubmission>();

  reason = '';
  signedByName = '';
  signatureMethod = 'PHYSICAL';
  disbursementMethod: 'CASH' | 'TRANSFER' | 'CHECK' = 'TRANSFER';
  /** Billetes con los que se paga, cuando el desembolso es en efectivo. */
  denominationEntries: Array<{
    denominationId: string; faceValue: number; kind: 'BILL' | 'COIN'; quantity: number;
  }> = [];
  validationError = '';
  editModel = {
    principal: 0,
    annualInterestRate: 0,
    installmentCount: 1,
    frequency: 'MONTHLY',
    firstPaymentDate: '',
    purpose: '',
    guaranteesText: ''
  };

  ngOnInit(): void {
    this.signedByName = this.loan.clientName;
    if (this.mode === 'DISBURSE') this.loadDenominations();
    this.editModel = {
      principal: this.loan.principal,
      annualInterestRate: this.loan.annualInterestRate,
      installmentCount: this.loan.installmentCount,
      frequency: this.loan.frequency,
      firstPaymentDate: this.loan.plannedFirstPaymentDate,
      purpose: this.loan.purpose ?? '',
      guaranteesText: this.loan.guarantees.map((item) =>
        typeof item === 'string' ? item : JSON.stringify(item)
      ).join('\n')
    };
  }

  get title(): string { return loanActionTitle(this.mode); }

  money(value: number): string {
    return formatMoney(value, this.loan.currency);
  }

  /** Suma del desglose, para que quien paga vea si llega al capital. */
  get denominationTotal(): number {
    return Number(this.denominationEntries.reduce(
      (suma, entry) => suma + entry.faceValue * (entry.quantity || 0), 0
    ).toFixed(2));
  }

  /*
   * Las denominaciones son el catálogo de la moneda del préstamo, no una
   * lista escrita en el formulario: el peso dominicano tiene billete de 2000 y
   * moneda de 25, y eso lo sabe la base, no esta pantalla.
   */
  private loadDenominations(): void {
    this.denominationsApi.forCurrency(this.loan.currency).subscribe({
      next: (denominations) => {
        this.denominationEntries = denominations.map((denomination) => ({
          denominationId: denomination.id,
          faceValue: denomination.faceValue,
          kind: denomination.kind,
          quantity: 0
        }));
      },
      error: () => {
        // Sin catálogo no se puede pagar en efectivo, pero sí por
        // transferencia: la pantalla no se rompe, solo se queda sin esa opción.
        this.denominationEntries = [];
      }
    });
  }

  submit(form: NgForm): void {
    if (form.invalid) {
      form.control.markAllAsTouched();
      this.validationError = 'Completa los campos obligatorios.';
      return;
    }
    this.validationError = '';
    const submission: LoanActionSubmission = {
      mode: this.mode,
      reason: this.reason
    };
    if (this.mode === 'SIGN') {
      submission.signedByName = this.signedByName;
      submission.signatureMethod = this.signatureMethod;
    }
    if (this.mode === 'DISBURSE') {
      submission.disbursementMethod = this.disbursementMethod;
      if (this.disbursementMethod === 'CASH') {
        const lines = this.denominationEntries
          .filter((entry) => entry.quantity > 0)
          .map((entry) => ({
            denominationId: entry.denominationId, quantity: entry.quantity
          }));
        const total = this.denominationEntries.reduce(
          (suma, entry) => suma + entry.faceValue * (entry.quantity || 0), 0
        );
        // Se avisa aquí para no gastar un viaje al servidor, pero quien decide
        // es él: vuelve a sumar el desglose contra el capital del préstamo.
        if (!lines.length || Math.abs(total - this.loan.principal) > 0.005) {
          this.validationError = 'Los billetes tienen que sumar exactamente el '
            + 'capital del préstamo.';
          return;
        }
        submission.denominationLines = lines;
      }
    }
    if (this.mode === 'EDIT') {
      submission.edit = {
        principal: this.editModel.principal,
        annualInterestRate: this.editModel.annualInterestRate,
        installmentCount: this.editModel.installmentCount,
        frequency: this.editModel.frequency,
        firstPaymentDate: this.editModel.firstPaymentDate,
        purpose: this.editModel.purpose,
        guarantees: this.editModel.guaranteesText
          .split('\n')
          .map((item) => item.trim())
          .filter(Boolean)
      };
    }
    this.submitted.emit(submission);
  }
}

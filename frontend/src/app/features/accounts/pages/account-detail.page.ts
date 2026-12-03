import { EconomicGroupLinkComponent } from '../../../shared/components/economic-group-link.component';
import { ClientEmailPreferenceComponent } from '../../communications/components/client-email-preference.component';
import { AccountOperationsComponent } from '../components/account-operations.component';
import { AccountStatementsComponent } from '../components/account-statements.component';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, inject, OnInit } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { finalize } from 'rxjs';
import { LucideArrowLeft as ArrowLeft, LucideInfo as Info, LucideWallet as Wallet } from '@lucide/angular';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { AccountLedgerComponent } from '../components/account-ledger.component';
import { AccountDepositComponent } from '../components/account-deposit.component';
import { AccountWithdrawalComponent } from '../components/account-withdrawal.component';
import { AccountTransferComponent } from '../components/account-transfer.component';
import { AccountLoanPaymentsComponent } from '../components/account-loan-payments.component';
import { AutoDebitMandatesComponent } from '../components/autodebit-mandates.component';
import { AccountInterestComponent } from '../components/account-interest.component';
import { AccountFeesComponent } from '../components/account-fees.component';
import { AccountBankDepositsComponent } from '../components/account-bank-deposits.component';
import { AccountClosingComponent } from '../components/account-closing.component';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import {
  ACCOUNT_EVENT_LABELS, ACCOUNT_RESTRICTION_LABELS, ACCOUNT_STATUS_LABELS, accountStatusTone, formatCalendarDate, holderName
} from '../accounts.labels';
import type { AccountRestriction, CustomerAccountDetail } from '../accounts.models';
import { ClientNamePipe } from '../../../shared/format/client-name';

type Action = 'approve' | 'reject' | 'suspend' | 'reactivate' | 'close';
const ACTION_COPY: Record<Action, { title: string; message: string; confirm: string; tone: 'primary' | 'danger'; done: string }> = {
  approve: { title: 'Aprobar apertura', message: 'La cuenta se activará con su número definitivo.', confirm: 'Aprobar y activar', tone: 'primary', done: 'Cuenta activada.' },
  reject: { title: 'Rechazar apertura', message: 'La solicitud quedará rechazada. No consume número.', confirm: 'Rechazar', tone: 'danger', done: 'Solicitud rechazada.' },
  suspend: { title: 'Suspender cuenta', message: 'La cuenta quedará suspendida hasta que se reactive.', confirm: 'Suspender', tone: 'danger', done: 'Cuenta suspendida.' },
  reactivate: { title: 'Reactivar cuenta', message: 'La cuenta volverá a estar activa.', confirm: 'Reactivar', tone: 'primary', done: 'Cuenta reactivada.' },
  close: { title: 'Cerrar cuenta', message: 'El cierre es definitivo. Solo procede con saldo contable 0.00, sin retenciones activas y sin intereses pendientes (liquídalos antes); el servidor lo comprueba.', confirm: 'Cerrar cuenta', tone: 'danger', done: 'Cuenta cerrada.' }
};

/** Ficha de una cuenta: saldos del subledger, movimientos, retenciones, titular, estados e historial. */
@Component({
  standalone: true,
  imports: [EconomicGroupLinkComponent, ClientNamePipe, AccountOperationsComponent, CommonModule, FormsModule, RouterLink, IconComponent, StatusBadgeComponent, AccountLedgerComponent, AccountDepositComponent,
    AccountWithdrawalComponent, AccountTransferComponent, AccountLoanPaymentsComponent, AutoDebitMandatesComponent, AccountInterestComponent, AccountFeesComponent, AccountBankDepositsComponent,
    AccountStatementsComponent, ClientEmailPreferenceComponent, AccountClosingComponent],
  templateUrl: './account-detail.page.html',
  styleUrl: './account-detail.page.scss'
})
export class AccountDetailPage implements OnInit {
  private readonly api = inject(AccountsApi);
  private readonly route = inject(ActivatedRoute);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  readonly icons = { ArrowLeft, Info, Wallet };
  readonly statusLabels = ACCOUNT_STATUS_LABELS;
  readonly calendar = formatCalendarDate;
  readonly restrictionLabels = ACCOUNT_RESTRICTION_LABELS;
  readonly restrictions = Object.keys(ACCOUNT_RESTRICTION_LABELS) as AccountRestriction[];
  readonly eventLabels = ACCOUNT_EVENT_LABELS;
  readonly tone = accountStatusTone;
  readonly holder = holderName;
  account: CustomerAccountDetail | null = null;
  loading = false; busy = false; error = '';
  restriction: AccountRestriction = 'NONE';

  ngOnInit() { this.load(); }

  restrictionLabel(code: string) { return this.restrictionLabels[code as AccountRestriction] ?? code; }

  load() {
    const id = this.route.snapshot.paramMap.get('id');
    if (!id) return;
    this.loading = true; this.error = '';
    this.api.account(id).pipe(finalize(() => { this.loading = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: account => this.show(account), error: e => this.error = apiErrorMessage(e, 'No pudimos consultar la cuenta.') });
  }

  private show(account: CustomerAccountDetail) { this.account = account; this.restriction = account.restriction; }

  async run(action: Action) {
    const account = this.account;
    if (!account || this.busy) return;
    const copy = ACTION_COPY[action];
    const reason = await this.confirmation.askReason({ title: copy.title, message: copy.message, confirmLabel: copy.confirm,
      tone: copy.tone, reason: { label: 'Motivo', minLength: REASON_MIN_LENGTH, maxLength: 1000 } });
    if (reason === null) return;
    this.busy = true;
    this.api.decide(account.id, action, account.version, reason)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: result => { this.show(result); this.toast.success(copy.done); },
        error: e => { this.toast.error(apiErrorMessage(e, 'No pudimos registrar la acción.')); this.load(); } });
  }

  async applyRestriction() {
    const account = this.account;
    if (!account || this.busy || this.restriction === account.restriction) return;
    const reason = await this.confirmation.askReason({ title: 'Cambiar restricción',
      message: `La cuenta pasará a «${this.restrictionLabels[this.restriction]}». El servidor aplica la restricción a todo movimiento y reserva futuros.`,
      confirmLabel: 'Aplicar', tone: 'primary', reason: { label: 'Motivo', minLength: REASON_MIN_LENGTH, maxLength: 1000 } });
    if (reason === null) { this.restriction = account.restriction; this.cdr.markForCheck(); return; }
    this.busy = true;
    this.api.restrict(account.id, account.version, this.restriction, reason)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: result => { this.show(result); this.toast.success('Restricción actualizada.'); },
        error: e => { this.toast.error(apiErrorMessage(e, 'No pudimos cambiar la restricción.')); this.load(); } });
  }
}

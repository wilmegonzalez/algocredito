import { accountNewActivityAllowed, accountExitAllowed } from '../account-license.presentation';
import { CommonModule } from '@angular/common';
import { Component, DestroyRef, EventEmitter, Input, Output, OnInit, OnChanges, SimpleChanges, inject, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize, forkJoin } from 'rxjs';
import { SessionService } from '../../../core/session.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import type { AccountOperation, AccountOperationKind, CustomerAccountDetail, DepositContext } from '../accounts.models';
import { COMMERCIAL_UNAVAILABLE_SHORT, formatMoneyText, newIdempotencyKey, centsText, moneyCents } from '../accounts.labels';
interface Draft {
    kind: AccountOperationKind;
    originalId: string;
    amount: string;
    reason: string;
    evidence: string;
    key: string;
    reviewOnly: boolean;
}
@Component({ selector: 'app-account-operations', standalone: true, imports: [CommonModule, FormsModule],
    templateUrl: './account-operations.component.html', styleUrl: './account-operations.component.scss', changeDetection: ChangeDetectionStrategy.OnPush })
export class AccountOperationsComponent implements OnInit, OnChanges {
    private readonly api = inject(AccountsApi);
    private readonly destroy = inject(DestroyRef);
    private readonly cdr = inject(ChangeDetectorRef);
    readonly session = inject(SessionService);
    readonly commercialUnavailable = COMMERCIAL_UNAVAILABLE_SHORT;
    readonly money = formatMoneyText;
    @Input()
    account?: CustomerAccountDetail;
    @Output()
    readonly changed = new EventEmitter<void>();
    page=1;total=0;
    items: AccountOperation[] = [];
    draft: Draft | null = null;
    selected: AccountOperation | null = null;
    context: DepositContext | null = null;
    originals: Array<{
        id: string;
        kind: AccountOperationKind;
        amount: string;
        label: string;
    }> = [];
    execution: AccountOperation | null = null;
    executionKey = '';
    sessionId = '';
    quantities: Record<string, number | null> = {};
    decisionReason = '';
    executionEvidence = '';
    confirmed = false;
    busy = false;
    error = '';
    readonly kinds: Record<AccountOperationKind, string> = { DEPOSIT_APPROVAL: 'Depósito con aprobación', DEPOSIT_REVERSAL: 'Devolver un depósito', WITHDRAWAL_REVERSAL: 'Recibir devolución de un retiro' };
    readonly statuses: Record<string, string> = { PENDING: 'Por decidir', APPROVED: 'Aprobada · pendiente de caja', REJECTED: 'Rechazada', CANCELLED: 'Cancelada', EXPIRED: 'Vencida', EXECUTED: 'Completada', REVIEW_REQUIRED: 'Regularización pendiente' };
    ngOnInit() { this.load(); }
    ngOnChanges(changes: SimpleChanges) { if (changes['account'] && !changes['account'].firstChange)
        this.load(); }
    load() { this.api.operations(this.account?.id,this.page).pipe(takeUntilDestroyed(this.destroy), finalize(() => this.cdr.markForCheck())).subscribe({ next: p => {this.items=p.items;this.total=p.total??p.items.length;}, error: e => this.error = apiErrorMessage(e, 'No pudimos consultar las solicitudes.') }); }
    activityAllowed(kind: AccountOperationKind) { return kind === 'DEPOSIT_APPROVAL' ? accountNewActivityAllowed(this.account) : accountExitAllowed(this.account); }
    contextAllowed(kind: AccountOperationKind) { return this.activityAllowed(kind) && (kind === 'DEPOSIT_APPROVAL' ? this.context?.commercialAvailable : this.context?.exitAvailable ?? this.context?.commercialAvailable); }
    canRequest(kind: AccountOperationKind) { return this.activityAllowed(kind) && this.session.hasPermission(kind === 'DEPOSIT_APPROVAL' ? 'accounts.deposits.create' : 'accounts.reversals.request'); }
    canApprove(o: AccountOperation) { return this.activityAllowed(o.kind) && this.canDecide(o); }
    canDecide(o: AccountOperation) { return accountExitAllowed(this.account) && o.status === 'PENDING' && o.requested_by !== this.session.session()?.user.id && this.session.hasPermission(o.kind === 'DEPOSIT_APPROVAL' ? 'accounts.deposits.approve' : 'accounts.reversals.approve'); }
    canExecute(o: AccountOperation) { return this.activityAllowed(o.kind) && o.status === 'APPROVED' && o.decided_by !== this.session.session()?.user.id && this.session.hasPermission(o.kind === 'DEPOSIT_APPROVAL' ? 'accounts.deposits.execute' : 'accounts.reversals.execute'); }
    canCancel(o: AccountOperation) { return !o.expired && ['PENDING', 'APPROVED', 'REVIEW_REQUIRED'].includes(o.status) && o.requested_by === this.session.session()?.user.id && accountExitAllowed(this.account) && this.session.hasPermission(o.kind === 'DEPOSIT_APPROVAL' ? 'accounts.deposits.create' : 'accounts.reversals.request'); }
    start() {
        if (!this.account)
            return;
        this.error = '';
        this.busy = true;
        forkJoin({ context: this.api.operationContext(this.account.id), deposits: this.api.deposits(this.account.id), withdrawals: this.api.withdrawals(this.account.id) })
            .pipe(takeUntilDestroyed(this.destroy), finalize(() => { this.busy = false; this.cdr.markForCheck(); })).subscribe({ next: r => {
                this.context = r.context;
                this.originals = [...r.deposits.items.map(d => ({ id: d.id, kind: 'DEPOSIT_REVERSAL' as const, amount: d.amount, label: `${d.voucherNumber} · ${this.money(d.amount)} ${d.currency}` })),
                    ...r.withdrawals.items.filter(w => w.status === 'EXECUTED').map(w => ({ id: w.id, kind: 'WITHDRAWAL_REVERSAL' as const, amount: w.amount, label: `${w.voucherNumber} · ${this.money(w.amount)} ${w.currency}` }))];
                this.draft = { kind: this.canRequest('DEPOSIT_APPROVAL') ? 'DEPOSIT_APPROVAL' : 'DEPOSIT_REVERSAL', originalId: '', amount: '', reason: '', evidence: '', key: newIdempotencyKey(), reviewOnly: false };
            }, error: e => this.error = apiErrorMessage(e, 'No pudimos preparar la solicitud.') });
    }
    chooseOriginal() { if (this.draft)
        this.draft.amount = this.originals.find(o => o.id === this.draft?.originalId)?.amount ?? ''; }
    changeKind() { if (this.draft) {
        this.draft.originalId = '';
        this.draft.amount = '';
    } }
    request() {
        const d = this.draft, c = this.context;
        if (!d || !this.account || !c?.depositor || !this.contextAllowed(d.kind))
            return;
        const amount = moneyCents(d.amount);
        if (!amount || amount <= 0n || d.reason.trim().length < 3 || d.evidence.trim().length < 10) {
            this.error = 'Revisa el importe, el motivo y la evidencia.';
            return;
        }
        this.busy = true;
        this.error = '';
        this.api.requestOperation(this.account.id, { kind: d.kind, originalId: d.originalId || undefined, amount: centsText(amount), holderClientId: c.depositor.clientId,
            reviewOnly: d.reviewOnly, reason: d.reason.trim(), evidence: d.evidence.trim(), idempotencyKey: d.key }).pipe(takeUntilDestroyed(this.destroy), finalize(() => { this.busy = false; this.cdr.markForCheck(); })).subscribe({ next: () => { this.draft = null; this.load(); this.changed.emit(); }, error: e => this.error = apiErrorMessage(e, 'No pudimos registrar la solicitud.') });
    }
    review(o: AccountOperation) { this.error = ''; this.decisionReason = ''; this.api.operation(o.id).pipe(takeUntilDestroyed(this.destroy), finalize(() => this.cdr.markForCheck())).subscribe({ next: r => this.selected = r, error: e => this.error = apiErrorMessage(e, 'No pudimos abrir el detalle.') }); }
    decide(o: AccountOperation, action: 'approve' | 'reject' | 'cancel') {
        if (this.decisionReason.trim().length < 3) {
            this.error = 'Indica el motivo de tu decisión.';
            return;
        }
        this.busy = true;
        this.error = '';
        this.api.decideOperation(o.id, action, { version: o.version, reason: this.decisionReason.trim() })
            .pipe(takeUntilDestroyed(this.destroy), finalize(() => { this.busy = false; this.cdr.markForCheck(); })).subscribe({ next: r => { this.selected = r; this.load(); this.changed.emit(); }, error: e => this.error = apiErrorMessage(e, 'No pudimos registrar la decisión.') });
    }
    prepareExecution(o: AccountOperation) {
        this.error = '';
        this.busy = true;
        this.api.operationContext(o.account_id)
            .pipe(takeUntilDestroyed(this.destroy), finalize(() => { this.busy = false; this.cdr.markForCheck(); })).subscribe({ next: c => {
                this.context = c;
                this.execution = o;
                this.sessionId = c.sessions[0]?.id ?? '';
                this.quantities = {};
                this.executionEvidence = '';
                this.confirmed = false;
                this.executionKey = newIdempotencyKey();
            }, error: e => this.error = apiErrorMessage(e, 'No pudimos preparar la operación de caja.') });
    }
    get executionTotal() { return (this.context?.denominations ?? []).reduce((sum, d) => sum + (moneyCents(d.faceValue) ?? 0n) * BigInt(Number.isInteger(this.quantities[d.id]) && Number(this.quantities[d.id]) > 0 ? this.quantities[d.id]! : 0), 0n); }
    get executionTotalText() { return centsText(this.executionTotal); }
    get executionReady() { const o = this.execution; return Boolean(o && this.contextAllowed(o.kind) && this.context?.accountingConfigured && this.sessionId && this.confirmed && Object.values(this.quantities).every(q => q === null || (Number.isInteger(q) && q >= 0 && q <= 100000)) && this.executionEvidence.trim().length >= 10 && this.executionTotal === moneyCents(o.amount)); }
    execute() {
        const o = this.execution;
        if (!o || !this.executionReady)
            return;
        this.error = '';
        this.busy = true;
        this.api.executeOperation(o.id, { version: o.version, idempotencyKey: this.executionKey, cashSessionId: this.sessionId,
            lines: Object.entries(this.quantities).filter(([, q]) => q && q > 0).map(([denominationId, quantity]) => ({ denominationId, quantity })), cashConfirmed: true, evidence: this.executionEvidence.trim() })
            .pipe(takeUntilDestroyed(this.destroy), finalize(() => { this.busy = false; this.cdr.markForCheck(); })).subscribe({ next: r => { this.execution = null; this.selected = r; this.load(); this.changed.emit(); }, error: e => this.error = apiErrorMessage(e, 'La operación no se completó. Revisa las condiciones antes de reintentar.') });
    }
    print() { if (!this.selected?.voucher)
        return; this.api.operation(this.selected.id, true).pipe(takeUntilDestroyed(this.destroy)).subscribe({ next: r => { this.selected = r; this.cdr.detectChanges(); requestAnimationFrame(() => window.print()); }, error: e => { this.error = apiErrorMessage(e, 'No pudimos consultar el comprobante.'); this.cdr.markForCheck(); } }); }
}

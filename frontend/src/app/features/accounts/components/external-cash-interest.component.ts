import { Component, DestroyRef, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ApiClient } from '../../../core/http/api-client';
import { SessionService } from '../../../core/session.service';
import { DenominationsApiService, type Denomination } from '../../../shared/data-access/denominations-api.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';

interface LedgerOption { id: string; code: string; name: string; isActive: boolean; allowsPosting: boolean }
interface Rule {
  id: string; currency: string; effective_from: string; effective_until: string | null;
  enabled: boolean; tax_mode: string; rate_bps: number; exempt_through: string;
  decision: string | null; proposed_by: string; evidence: string;
}
interface Approval {
  id: string; currency: string; amount: string; starts_on: string; ends_on: string;
  prepared_by: string; decided_by: string; rule_id: string | null; estimated_tax: string | null;
  reserved: boolean; released: boolean; active: boolean; expires_at: string | null;
}
interface Payment {
  id: string; kind: 'PAYMENT' | 'RETURN'; original_id: string | null;
  gross: string; withheld: string; net: string; currency: string; sequence_code: string;
  requested_by: string | null; approved_by: string | null; operational_date: string;
}
interface CashSession { id: string; name: string; currency: string; operational_date: string }
interface Workspace {
  available: boolean; actorId: string; rows: Array<Rule | Payment>;
  approvals?: Approval[]; sessions?: CashSession[];
}
type TenderAction = { action: 'pay'; row: Approval } | { action: 'return'; row: Payment };

@Component({
  selector: 'app-external-cash-interest',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './external-cash-interest.component.html'
})
export class ExternalCashInterestComponent extends ApiClient {
  readonly mode = input<'CASH'|'BANK_TRANSFER'>('CASH');
  readonly kind = input.required<'product' | 'request'>();
  readonly subject = input.required<string>();
  readonly session = inject(SessionService);
  private readonly destroy = inject(DestroyRef);
  private readonly files = inject(BrowserFileService);
  private readonly denominationApi = inject(DenominationsApiService);
  readonly state = signal<Workspace | null>(null);
  readonly chart = signal<LedgerOption[]>([]);
  readonly tender = signal<TenderAction | null>(null);
  readonly denominations = signal<Denomination[]>([]);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly completed = signal(false);
  readonly quantities: Record<string, number> = {};
  readonly draft = { currency: '', effectiveFrom: '', effectiveUntil: '', enabled: false,
    payableAccountId: '', cashAccountId: '', taxAccountId: '', taxMode: '', rateBps: 0, exemptThrough: '0', evidence: '' };
  reserveUntil = '';
  cashSessionId = '';
  evidence = '';
  reason = '';
  withholdingUnremitted = false;
  private tenderKey = '';
  private generation = 0;

  constructor() {
    super();
    effect(onCleanup => {
      const path = this.path;
      const session = this.session.session();
      const generation = ++this.generation;
      this.state.set(null);
      this.tender.set(null);
      this.completed.set(false);
      this.error.set('');
      this.busy.set(false);
      this.chart.set([]);
      if (!path || !session || !this.canRead) return;
      const workspace = this.load(path,generation);
      const chart = this.kind() === 'product' && this.canPropose
        ? this.http.get<LedgerOption[]>(`${this.base}/accounting/accounts`).subscribe({
            next: rows => { if (this.generation === generation) this.chart.set(rows.filter(row => row.isActive && row.allowsPosting)); },
            error: error => { if (this.generation === generation) this.error.set(apiErrorMessage(error,'No se pudo cargar el plan de cuentas.')); }
          }) : undefined;
      onCleanup(() => { workspace.unsubscribe(); chart?.unsubscribe(); });
    });
  }

  private get path() {
    if (!this.subject()) return '';
    const id = encodeURIComponent(this.subject());
    return this.kind() === 'product' ? `${this.base}/accounts/products/${id}/interest-${this.mode()==='BANK_TRANSFER'?'bank':'cash'}-rules`
      : `${this.base}/accounts/${id}/interest/external-cash`;
  }
  get canRead() {
    return (this.kind() === 'product'
      ? ['accounting.mappings.manage','accounts.interest.approve']
      : ['accounts.interest.approve','accounts.interest.manage','accounts.interest.reverse','cash.movements.create'])
      .some(p => this.session.hasPermission(p));
  }
  get canPropose() { return this.session.hasPermission('accounting.mappings.manage') && this.session.hasPermission('fiscal.manage'); }
  get canDecide() { return this.session.hasPermission('accounts.interest.approve'); }
  get canReviewRule() { return this.canDecide && this.session.hasPermission('fiscal.manage'); }
  get canReviewReturn() { return this.canDecide && this.session.hasPermission('cash.movements.reverse'); }
  get canOperateCash() { return this.session.hasPermission('cash.movements.create') && this.session.hasPermission('cash.sessions.operate'); }
  get canRequestReturn() { return this.session.hasPermission('accounts.interest.reverse'); }
  get rules() { return (this.state()?.rows ?? []) as Rule[]; }
  get payments() { return (this.state()?.rows ?? []) as Payment[]; }

  private load(path = this.path, generation = this.generation) {
    return this.http.get<Workspace>(path).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: result => { if (generation === this.generation) this.state.set(result); },
      error: error => { if (generation === this.generation) this.error.set(apiErrorMessage(error,'No se pudo consultar la liquidación.')); }
    });
  }
  private send(path: string, data: object) {
    if (this.busy()) return;
    this.busy.set(true);
    this.completed.set(false);
    this.error.set('');
    const generation = this.generation;
    this.http.post(path,data).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: () => {
        if (generation !== this.generation) return;
        this.busy.set(false);
        this.completed.set(true);
        this.withholdingUnremitted = false;
        this.tender.set(null);
        this.load();
      },
      error: error => {
        if (generation !== this.generation) return;
        this.busy.set(false);
        this.error.set(apiErrorMessage(error,'No se pudo confirmar la operación.'));
      }
    });
  }
  proposeRule() {
    const d = this.draft;
    this.send(this.path, {
      ...d, id:crypto.randomUUID(), effectiveUntil:d.effectiveUntil || null,
      taxAccountId:d.taxMode === 'EXEMPT' ? null : d.taxAccountId,
      rateBps:d.taxMode === 'EXEMPT' ? 0 : d.rateBps,
      exemptThrough:d.taxMode === 'EXEMPT' ? '0' : d.exemptThrough
    });
  }
  decideRule(id: string, decision: string) { this.send(`${this.path}/${id}/decision`,{ decision }); }
  reserve(row: Approval) {
    if (!this.reserveUntil) return;
    this.send(`${this.path}/${row.id}/reserve`,{ expiresAt:new Date(this.reserveUntil).toISOString() });
  }
  cancel(row: Approval) { this.send(`${this.path}/${row.id}/cancel`,{ reason:this.reason }); }
  requestReturn(row: Payment) { this.send(`${this.path}/${row.id}/request-return`,{ reason:this.reason, evidence:this.evidence }); }
  approveReturn(row: Payment) {
    this.send(`${this.path}/${row.id}/approve-return`,{ withholdingUnremitted: this.withholdingUnremitted });
  }
  returned(row: Payment) { return this.payments.some(payment => payment.original_id === row.id); }

  prepareTender(action: TenderAction) {
    this.tender.set(action);
    this.tenderKey = crypto.randomUUID();
    this.evidence = '';
    this.cashSessionId = this.state()?.sessions?.length === 1 ? this.state()!.sessions![0]!.id : '';
    for (const id of Object.keys(this.quantities)) delete this.quantities[id];
    this.denominations.set([]);
    this.denominationApi.forCurrency(action.row.currency).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: rows => { if (this.tender() === action) this.denominations.set(rows); },
      error: error => { if (this.tender() === action) this.error.set(apiErrorMessage(error,'No se pudo obtener el catálogo de efectivo.')); }
    });
  }
  executeTender() {
    const draft = this.tender();
    if (!draft || !this.cashSessionId) return;
    const lines = this.denominations().filter(row => this.quantities[row.id]! > 0)
      .map(row => ({ denominationId:row.id, quantity:this.quantities[row.id]! }));
    if (!lines.length) {
      this.error.set('Indica las denominaciones que se entregan o reciben.');
      return;
    }
    this.send(`${this.path}/${draft.row.id}/${draft.action}`,{ id:this.tenderKey, cashSessionId:this.cashSessionId,
      evidence:this.evidence,lines,...(draft.action === 'pay' ? {ruleId:draft.row.rule_id} : {}) });
  }
  receipt(row: Payment) {
    const generation = this.generation;
    this.http.get(`${this.path}/${row.id}/receipt`,{ responseType:'blob' })
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: data => { if (generation === this.generation) this.files.download(data,`intereses-${row.sequence_code}.pdf`); },
        error: error => { if (generation === this.generation) this.error.set(apiErrorMessage(error,'No se pudo descargar el comprobante.')); }
      });
  }
}

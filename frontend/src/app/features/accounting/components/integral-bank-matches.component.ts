import { Component, Input, OnChanges, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { SessionService } from '../../../core/session.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountingApiService, type BankMatchEvent, type BankMatchWorkspace } from '../data-access/accounting-api.service';

@Component({
  selector: 'app-integral-bank-matches',
  standalone: true,
  imports: [FormsModule],
  template: `
    <section aria-label="Cruces del extracto">
      <h4>Cruces del extracto</h4>
      @if (workspace; as ws) {
        <p>Moneda {{ ws.currency }}</p>
        @if (mayPropose || mayDecide) {
          <label>Motivo de la operación
            <input name="bankMatchReason" [(ngModel)]="reason" maxlength="500">
          </label>
        }
        <h5>Partidas bancarias</h5>
        <ul>
          @for (row of ws.movements; track row.transactionId) {
            <li>
              <label>
                @if (mayPropose && !bankStates.has(row.transactionId)) {
                  <input type="checkbox" [checked]="bankIds.has(row.transactionId)"
                    (change)="toggle(bankIds,row.transactionId,$event)">
                }
                {{ row.date }} · {{ row.reference }} · {{ row.transactionId }} · Débito {{ row.debit }} · Crédito {{ row.credit }}
              </label>
              <span> · {{ bankStates.get(row.transactionId) ?? 'Pendiente de conciliar' }}</span>
              @if (mayPropose && suggestions.has(row.transactionId)) {
                <button class="button secondary" type="button" [disabled]="busy || !reason.trim()"
                  (click)="recommend(row.transactionId)">Proponer coincidencia automática</button>
              }
            </li>
          }
        </ul>
        <h5>Partidas del mayor</h5>
        <label>Filtrar por número de asiento
          <input name="bankLedgerFilter" [(ngModel)]="ledgerFilter" (ngModelChange)="ledgerPage=0">
        </label>
        @if (ws.ledgerTruncated) { <p>Se muestran las primeras 5.000 líneas del período.</p> }
        <ul>
          @for (row of ledgerPageRows; track row.id) {
            <li><label>
              @if (mayPropose && !row.legacyMatched && !ledgerStates.has(row.id)) {
                <input type="checkbox" [checked]="ledgerIds.has(row.id)" (change)="toggle(ledgerIds,row.id,$event)">
              }
              {{ row.date }} · Asiento {{ row.reference }} · {{ row.amount }} · {{ row.source }}
            </label>
              <span> · {{ row.legacyMatched ? 'Vinculada a corte bancario' : ledgerStates.get(row.id) ?? 'Pendiente de conciliar' }}</span>
            </li>
          }
        </ul>
        <button class="button secondary" type="button" [disabled]="ledgerPage===0" (click)="ledgerPage=ledgerPage-1">Anteriores</button>
        <button class="button secondary" type="button" [disabled]="(ledgerPage+1)*50>=filteredLedger.length"
          (click)="ledgerPage=ledgerPage+1">Siguientes</button>
        @if (mayPropose) {
          <p>Seleccionadas {{ bankIds.size }} del extracto y {{ ledgerIds.size }} del mayor.</p>
          <button class="button secondary" type="button" [disabled]="busy || !reason.trim() || !validSelection"
            (click)="submit('matches',{ action:'MANUAL', bankIds:[...bankIds], ledgerIds:[...ledgerIds] })">Proponer cruce manual</button>
        }
        @if (proposals.length) {
          <h5>Propuestas y decisiones</h5>
          <ul>
            @for (event of proposals; track event.id) {
              <li>
                {{ event.action === 'AUTO' ? 'Automática' : 'Manual' }} · {{ event.bankIds.join(', ') }} ·
                {{ event.ledgerIds.length }} del mayor · {{ state(event.id) }} · {{ event.reason }}
                @if (mayDecide && event.actor !== ws.userId) {
                  @if (state(event.id) === 'Pendiente de aprobación') {
                    <button class="button secondary" type="button" [disabled]="busy || !reason.trim()"
                      (click)="decide(event.id,'APPROVE')">Aprobar cruce</button>
                    <button class="button secondary" type="button" [disabled]="busy || !reason.trim()"
                      (click)="decide(event.id,'REJECT')">Rechazar cruce</button>
                  }
                  @if (state(event.id) === 'Conciliada') {
                    <button class="button secondary" type="button" [disabled]="busy || !reason.trim()"
                      (click)="decide(event.id,'REVERSE')">Revertir cruce</button>
                  }
                }
                @for (decision of decisions.get(event.id) ?? []; track decision.id) {
                  <p>{{ decision.createdAt }} · {{ decisionLabel(decision.action) }} · {{ decision.reason }}</p>
                }
              </li>
            }
          </ul>
        }
      }
      @if (error) { <p role="alert">{{ error }}</p> }
      @if (message) { <p role="status">{{ message }}</p> }
    </section>
  `
})
export class IntegralBankMatchesComponent implements OnChanges {
  @Input({ required: true }) statementId!: string;
  private readonly api = inject(AccountingApiService);
  private readonly session = inject(SessionService);
  private retry: { key: string; id: string } | null = null;
  workspace: BankMatchWorkspace | null = null;
  bankStates = new Map<string, string>();
  ledgerStates = new Map<string, string>();
  decisions = new Map<string, BankMatchEvent[]>();
  suggestions = new Map<string, string>();
  proposals: BankMatchEvent[] = [];
  bankIds = new Set<string>();
  ledgerIds = new Set<string>();
  ledgerFilter = '';
  ledgerPage = 0;
  reason = '';
  busy = false;
  error = '';
  message = '';

  get mayPropose() { return this.session.hasPermission('accounting.journal.post'); }
  get mayDecide() { return this.session.hasPermission('accounting.period.manage'); }
  get validSelection() {
    const bank = this.bankIds.size, ledger = this.ledgerIds.size;
    return bank >= 1 && ledger >= 1 && bank <= 50 && ledger <= 50 && (bank === 1 || ledger === 1);
  }

  get filteredLedger() {
    return this.workspace?.ledger.filter(line => line.reference.includes(this.ledgerFilter.trim())) ?? [];
  }

  get ledgerPageRows() {
    return this.filteredLedger.slice(this.ledgerPage * 50, (this.ledgerPage + 1) * 50);
  }

  ngOnChanges() {
    this.workspace = null;
    this.reason = '';
    this.error = '';
    this.message = '';
    this.retry = null;
    this.load();
  }

  private load() {
    const statementId = this.statementId;
    this.api.bankStatementMatches(statementId).subscribe({
      next: workspace => {
        if (statementId !== this.statementId) return;
        this.workspace = workspace;
        this.proposals = workspace.history.filter(event => !event.proposalId);
        this.decisions.clear();
        this.bankStates.clear();
        this.ledgerStates.clear();
        for (const event of workspace.history) {
          if (!event.proposalId) continue;
          this.decisions.set(event.proposalId, [...(this.decisions.get(event.proposalId) ?? []), event]);
        }
        for (const event of this.proposals) {
          const status = this.state(event.id);
          if (status !== 'Conciliada' && status !== 'Pendiente de aprobación') continue;
          for (const id of event.bankIds) this.bankStates.set(id, status);
          for (const id of event.ledgerIds) this.ledgerStates.set(id, status);
        }
        this.suggestions = new Map(workspace.suggestions.map(match => [match.transactionId, match.ledgerId]));
        this.bankIds.clear();
        this.ledgerIds.clear();
      },
      error: error => {
        if (statementId === this.statementId) this.error = apiErrorMessage(error, 'No se pudieron cargar los cruces.');
      }
    });
  }

  state(proposalId: string) {
    const events = this.decisions.get(proposalId) ?? [];
    if (events.some(event => event.action === 'REVERSE')) return 'Revertida';
    if (events.some(event => event.action === 'REJECT')) return 'Rechazada';
    if (events.some(event => event.action === 'APPROVE')) return 'Conciliada';
    return 'Pendiente de aprobación';
  }

  decisionLabel(action: BankMatchEvent['action']) {
    switch (action) {
      case 'APPROVE': return 'Aprobación';
      case 'REJECT': return 'Rechazo';
      case 'REVERSE': return 'Reverso';
      default: return 'Propuesta';
    }
  }

  toggle(ids: Set<string>, id: string, event: Event) {
    if ((event.target as HTMLInputElement).checked) ids.add(id);
    else ids.delete(id);
  }

  recommend(bankId: string) {
    const ledgerId = this.suggestions.get(bankId);
    if (ledgerId) this.submit('matches', { action: 'AUTO', bankIds: [bankId], ledgerIds: [ledgerId] });
  }

  decide(proposalId: string, action: 'APPROVE' | 'REJECT' | 'REVERSE') {
    this.submit('decisions', { proposalId, action });
  }

  submit(endpoint: 'matches' | 'decisions', command: Record<string, unknown>) {
    if (this.busy || !this.reason.trim()) return;
    const request = { ...command, reason: this.reason.trim() };
    const statementId = this.statementId;
    const key = JSON.stringify([statementId, endpoint, request]);
    const id = this.retry?.key === key ? this.retry.id : crypto.randomUUID();
    this.retry = { key, id };
    this.busy = true;
    this.error = '';
    this.message = '';
    this.api.bankStatementMatchCommand(statementId, endpoint, { ...request, id }).subscribe({
      next: () => {
        this.busy = false;
        if (statementId !== this.statementId) return;
        this.retry = null;
        this.reason = '';
        this.message = 'Operación registrada.';
        this.load();
      },
      error: error => {
        this.busy = false;
        if (statementId === this.statementId) this.error = apiErrorMessage(error, 'No se pudo registrar la operación.');
      }
    });
  }
}

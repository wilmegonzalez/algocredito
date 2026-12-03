import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, inject, OnInit } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import { AccountStatementsComponent } from './account-statements.component';
import { ACCOUNT_STATUS_LABELS, ACCOUNT_RESTRICTION_LABELS, RELATIONSHIP_LABELS, accountStatusTone, formatMoneyText } from '../accounts.labels';
import type { ApprovedClientOption, DeclarationInput, MyAccount, MyDeclaration, Relationship } from '../accounts.models';
import { clientDisplayName, ClientNamePipe } from '../../../shared/format/client-name';

interface RelationDraft { relationship: Relationship; clientId: string | null; clientLabel: string; description: string; search: string; options: ApprovedClientOption[] }

/**
 * Mi perfil → Integridad (161): declaración de conflictos de interés y cuentas
 * propias de solo lectura. La titularidad la decide un vínculo confirmado por
 * otra persona; nada de lo que se envía desde aquí la establece.
 */
@Component({
  selector: 'app-my-integrity',
  standalone: true,
  imports: [ClientNamePipe, CommonModule, FormsModule, StatusBadgeComponent, AccountStatementsComponent],
  templateUrl: './my-integrity.component.html',
  styleUrl: './my-integrity.component.scss'
})
export class MyIntegrityComponent implements OnInit {
  private readonly api = inject(AccountsApi);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  readonly relationships = Object.keys(RELATIONSHIP_LABELS) as Relationship[];
  readonly relationshipLabels = RELATIONSHIP_LABELS;
  readonly statusLabels = ACCOUNT_STATUS_LABELS;
  readonly restrictionLabels = ACCOUNT_RESTRICTION_LABELS;
  readonly tone = accountStatusTone;
  readonly money = formatMoneyText;
  declaration: MyDeclaration | null = null;
  accounts: MyAccount[] = [];
  /** Cuenta propia con su estado de cuenta desplegado (168). */
  statementFor: string | null = null;
  error = ''; busy = false; editing = false;
  draft: { statement: DeclarationInput['statement']; validUntil: string; notes: string; relations: RelationDraft[] } = this.emptyDraft();

  get canSearchClients() { return this.session.hasPermission('clients.view'); }
  get stateLabel() {
    const d = this.declaration;
    if (!d?.current) return { label: 'Sin declaración', tone: d?.required ? 'WARNING' as const : 'NEUTRAL' as const };
    if (d.current.reviewDecision === 'RETURNED') return { label: 'Devuelta para corregir', tone: 'WARNING' as const };
    return d.isCurrent ? { label: 'Vigente', tone: 'POSITIVE' as const } : { label: 'Vencida', tone: 'WARNING' as const };
  }

  ngOnInit() { this.load(); }

  load() {
    this.error = '';
    this.api.myDeclaration().pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: data => this.declaration = data, error: e => this.error = apiErrorMessage(e, 'No pudimos consultar tu declaración.') });
    this.api.myAccounts().pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: data => this.accounts = data.items, error: () => this.accounts = [] });
  }

  private emptyDraft() {
    return { statement: 'NO_RELEVANT_RELATIONSHIPS' as DeclarationInput['statement'], validUntil: '', notes: '', relations: [] as RelationDraft[] };
  }
  startEdit() { this.draft = this.emptyDraft(); this.editing = true; }
  addRelation() {
    this.draft.statement = 'HAS_RELATIONSHIPS';
    this.draft.relations.push({ relationship: 'SPOUSE_PARTNER', clientId: null, clientLabel: '', description: '', search: '', options: [] });
  }
  removeRelation(index: number) {
    this.draft.relations.splice(index, 1);
    if (!this.draft.relations.length) this.draft.statement = 'NO_RELEVANT_RELATIONSHIPS';
  }
  searchClient(relation: RelationDraft) {
    const term = relation.search.trim();
    if (term.length < 2) return;
    this.api.approvedClients(term).pipe(takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => { relation.options = page.items; this.cdr.markForCheck(); } });
  }
  pick(relation: RelationDraft, option: ApprovedClientOption) {
    relation.clientId = option.id; relation.clientLabel = clientDisplayName(option); relation.options = [];
  }
  get draftValid() {
    if (this.draft.statement === 'NO_RELEVANT_RELATIONSHIPS') return this.draft.relations.length === 0;
    return this.draft.relations.length > 0
      && this.draft.relations.every(item => item.clientId || item.description.trim().length >= 3);
  }

  submit() {
    if (this.busy || !this.draftValid) return;
    const input: DeclarationInput = {
      statement: this.draft.statement,
      relations: this.draft.relations.map(item => ({ relationship: item.relationship, clientId: item.clientId,
        description: item.description.trim() || null })),
      ...(this.draft.validUntil ? { validUntil: this.draft.validUntil } : {}),
      notes: this.draft.notes.trim() || null
    };
    this.busy = true;
    this.api.submitDeclaration(input).pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: data => { this.declaration = data; this.editing = false; this.toast.success('Declaración registrada.'); },
        error: e => this.error = apiErrorMessage(e, 'No pudimos registrar la declaración.')
      });
  }
}

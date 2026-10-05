import { CommonModule } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  LucideChevronDown as ChevronDown,
  LucideChevronRight as ChevronRight,
  LucideArrowLeft as ArrowLeft
} from '@lucide/angular';
import { OperationalContextService } from '../../../core/operational-context.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { MoneyPipe } from '../../../shared/format/format.pipes';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountingApiService } from '../data-access/accounting-api.service';
import { AccountingOverviewFacade } from '../application/accounting-overview.facade';
import {
  accountingOperationTypeLabel,
  accountingPostableOptions,
  accountingSourceTypeLabel
} from '../domain/accounting-page.logic';
import {
  journalEntryTypeLabel,
  sourceModuleLabel,
  trialBalanceTree
} from '../domain/accounting-ledger.logic';
import type {
  AccountingEntryDetail,
  AccountingTrialBalance,
  GeneralLedger,
  JournalBook
} from '../models/accounting.models';

type BookView = 'BALANCE' | 'MAYOR' | 'DIARIO';

/**
 * Libros contables (139): Balance de Comprobación, Libro Mayor y Libro Diario,
 * con bajada balance → cuenta → asiento → líneas. Todo sale de las líneas
 * asentadas del diario; ninguna cifra se calcula aquí.
 */
@Component({
  selector: 'app-accounting-books',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent, StatusBadgeComponent, MoneyPipe],
  templateUrl: './accounting-books.component.html',
  styleUrls: ['../pages/accounting.page.scss', './accounting-books.component.scss']
})
export class AccountingBooksComponent implements OnInit {
  private readonly api = inject(AccountingApiService);
  private readonly operationalContext = inject(OperationalContextService);
  readonly overview = inject(AccountingOverviewFacade);

  readonly icons = { ChevronDown, ChevronRight, ArrowLeft };

  readonly view = signal<BookView>('BALANCE');
  readonly from = signal('');
  readonly to = signal('');
  readonly currency = signal<string | null>(null);
  readonly loading = signal(false);
  readonly error = signal('');

  readonly trial = signal<AccountingTrialBalance | null>(null);
  private readonly collapsed = signal<ReadonlySet<string>>(new Set());
  readonly treeRows = computed(() => trialBalanceTree(this.trial()?.hierarchy ?? [], this.collapsed(), this.currency()));
  readonly currencies = computed(() => [...new Set((this.trial()?.totals ?? []).map((row) => row.currency))]);

  readonly ledgerAccountId = signal('');
  readonly ledger = signal<GeneralLedger | null>(null);

  readonly book = signal<JournalBook | null>(null);
  readonly bookPage = signal(1);

  /** El último eslabón de la bajada: un asiento con sus líneas. */
  readonly entry = signal<AccountingEntryDetail | null>(null);
  private readonly returnTo = signal<BookView>('BALANCE');

  get postableAccounts() {
    return accountingPostableOptions(this.overview.accounts);
  }

  ngOnInit(): void {
    const today = this.operationalContext.operationalDate();
    this.from.set(`${today.slice(0, 7)}-01`);
    this.to.set(today);
    this.loadBalance();
  }

  setView(view: BookView): void {
    this.entry.set(null);
    this.view.set(view);
    if (view === 'BALANCE') this.loadBalance();
    if (view === 'DIARIO') this.loadBook(1);
    if (view === 'MAYOR' && this.ledgerAccountId()) this.loadLedger();
  }

  refresh(): void {
    this.setView(this.view());
  }

  operationLabel = accountingOperationTypeLabel;
  sourceLabel = accountingSourceTypeLabel;
  entryTypeLabel = journalEntryTypeLabel;
  moduleLabel = sourceModuleLabel;

  private request<T>(source: import('rxjs').Observable<T>, next: (value: T) => void): void {
    this.loading.set(true);
    this.error.set('');
    source.subscribe({
      next: (value) => { next(value); this.loading.set(false); },
      error: (error: unknown) => {
        this.error.set(apiErrorMessage(error, 'No fue posible consultar el libro.'));
        this.loading.set(false);
      }
    });
  }

  // --- Balance de comprobación ------------------------------------------------

  loadBalance(): void {
    if (!this.from() || !this.to()) return;
    this.request(this.api.trialBalance({ from: this.from(), to: this.to() }), (trial) => {
      this.trial.set(trial);
      if (!this.currency() || !trial.totals.some((row) => row.currency === this.currency())) {
        this.currency.set(trial.totals[0]?.currency ?? null);
      }
    });
  }

  toggle(accountId: string): void {
    const next = new Set(this.collapsed());
    if (next.has(accountId)) next.delete(accountId); else next.add(accountId);
    this.collapsed.set(next);
  }

  // --- Libro mayor ---------------------------------------------------------------

  openLedger(accountId: string, currency?: string): void {
    this.entry.set(null);
    if (currency) this.currency.set(currency);
    this.ledgerAccountId.set(accountId);
    this.view.set('MAYOR');
    this.loadLedger();
  }

  loadLedger(): void {
    if (!this.ledgerAccountId() || !this.from() || !this.to()) return;
    this.request(this.api.generalLedger({ accountId: this.ledgerAccountId(), from: this.from(), to: this.to(),
      currency: this.currency() ?? undefined }),
      (ledger) => this.ledger.set(ledger));
  }

  // --- Libro diario ---------------------------------------------------------------

  loadBook(page: number): void {
    if (!this.from() || !this.to()) return;
    this.bookPage.set(page);
    this.request(this.api.journalBook({ from: this.from(), to: this.to(), page, limit: 50,
      currency: this.currency() ?? undefined }), (book) => this.book.set(book));
  }

  // --- Asiento --------------------------------------------------------------------

  openEntry(entryId: string): void {
    if (!this.entry()) this.returnTo.set(this.view());
    this.request(this.api.entry(entryId), (entry) => this.entry.set(entry));
  }

  closeEntry(): void {
    this.entry.set(null);
    this.view.set(this.returnTo());
  }

  accountLabel(accountId: string): string {
    const account = this.overview.accounts.find((row) => row.id === accountId);
    return account ? `${account.code} · ${account.name}` : '';
  }
}

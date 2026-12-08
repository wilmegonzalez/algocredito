import { Component, DestroyRef, Injector, computed, effect, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { SessionService } from '../../../core/session.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { SearchApiService } from '../data-access/search-api.service';
import type { ClientLookupItem, ClientLookupPurpose, ClientLookupType } from '../models/search.models';

const TYPES: ReadonlyArray<{ id: ClientLookupType; label: string; permission: string }> = [
  { id: 'CODE', label: 'Código de cliente', permission: 'clients.lookup' },
  { id: 'CEDULA', label: 'Cédula exacta', permission: 'clients.lookup.identifiers' },
  { id: 'RNC', label: 'RNC exacto', permission: 'clients.lookup.identifiers' },
  { id: 'LOAN', label: 'Número exacto de préstamo', permission: 'clients.lookup.identifiers' },
  { id: 'ACCOUNT', label: 'Número exacto de cuenta', permission: 'clients.lookup.identifiers' },
  { id: 'NAME', label: 'Inicio del nombre', permission: 'clients.lookup.name' }
];

const OPERATION_PERMISSIONS = {
  FIND: [],
  OPEN_SAVINGS: ['clients.view', 'accounts.open'],
  CREATE_LOAN: ['clients.view', 'loans.create'],
  CASH_PAYMENT: ['cash.view', 'loans.view', 'payments.view', 'payments.create'],
  COLLECTION_ACTION: ['collections.view', 'collections.create']
} as const;

@Component({
  selector: 'app-client-lookup',
  standalone: true,
  imports: [FormsModule],
  template: `
    @if (types().length) {
      <details>
        <summary>Localizar cliente</summary>
        <div>
          <label>Buscar por
            <select [ngModel]="selectedType()" (ngModelChange)="changeType($event)"
              [ngModelOptions]="{standalone: true}" [disabled]="loading()">
              @for (option of types(); track option.id) { <option [value]="option.id">{{ option.label }}</option> }
            </select>
          </label>
          <label>{{ selectedType() === 'NAME' ? 'Al menos cuatro letras' : 'Identificador completo' }}
            <input type="search" autocomplete="off" [ngModel]="term()" (ngModelChange)="changeTerm($event)"
              [ngModelOptions]="{standalone: true}" maxlength="80" [disabled]="loading()"
              (keydown.enter)="$event.preventDefault(); $event.stopPropagation(); search(1)">
          </label>
          <button type="button" class="button secondary small" (click)="search(1)"
            [disabled]="loading() || !term().trim()">Buscar</button>
        </div>
        @if (error()) { <p role="alert">{{ error() }}</p> }
        @if (loading()) { <p role="status">Buscando…</p> }
        @if (searched() && !loading() && !items().length) { <p role="status">Sin coincidencias disponibles.</p> }
        @for (item of items(); track item.loanId ?? item.id ?? $index) {
          <div>
            @if (purpose() === 'FIND') { <span>{{ item.name }} · {{ item.code }}</span> }
            @else {
              <button type="button" class="button secondary small" (click)="choose(item)">
                {{ item.name }} · {{ item.loanNumber ?? item.code }}
              </button>
            }
          </div>
        }
        @if (hasMore()) {
          <button type="button" class="button secondary small" (click)="search(page() + 1)"
            [disabled]="loading()">Siguiente página</button>
        }
      </details>
    }
  `
})
export class ClientLookupComponent {
  readonly purpose = input<ClientLookupPurpose>('FIND');
  readonly selected = output<ClientLookupItem>();
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchSelectionService);
  private readonly injector = inject(Injector);
  private readonly scope = computed(() => {
    const session = this.session.session?.();
    return JSON.stringify([session?.organization?.id, session?.currentSessionId,
      [...(session?.permissions ?? [])].sort(), this.branches.selected(), this.purpose()]);
  });
  private readonly destroy = inject(DestroyRef);
  readonly types = computed(() => OPERATION_PERMISSIONS[this.purpose()]
    .every(permission => this.session.hasPermission(permission))
    ? TYPES.filter(option => this.session.hasPermission(option.permission)) : []);
  private readonly type = signal<ClientLookupType>('CODE');
  readonly selectedType = computed(() => this.types().find(option => option.id === this.type())?.id ?? this.types()[0]?.id);
  readonly term = signal('');
  private readonly result = signal<{ type: ClientLookupType; term: string; items: ClientLookupItem[] } | null>(null);
  readonly items = computed(() => {
    const result = this.result();
    return result && result.type === this.selectedType() && result.term === this.term().trim() ? result.items : [];
  });
  readonly searched = signal(false);
  readonly hasMore = signal(false);
  readonly loading = signal(false);
  readonly error = signal('');
  readonly page = signal(1);

  constructor() {
    effect(() => {
      this.scope();
      this.changeTerm('');
    });
  }

  changeType(type: ClientLookupType) { this.type.set(type); this.changeTerm(''); }

  changeTerm(term: string) {
    this.term.set(term);
    this.result.set(null);
    this.page.set(1);
    this.searched.set(false);
    this.hasMore.set(false);
    this.error.set('');
  }

  choose(item: ClientLookupItem) {
    if (this.purpose() === 'FIND' || !this.items().includes(item) || !item.id) return;
    this.changeTerm('');
    this.selected.emit(item);
  }

  search(page: number) {
    const type = this.selectedType();
    const term = this.term().trim();
    const scope = this.scope();
    if (!type || !term || this.loading()) return;
    this.loading.set(true);
    this.error.set('');
    this.searched.set(false);
    this.result.set(null);
    this.hasMore.set(false);
    this.injector.get(SearchApiService).clientLookup(type, term, this.purpose(), page)
      .pipe(takeUntilDestroyed(this.destroy), finalize(() => this.loading.set(false)))
      .subscribe({
        next: result => {
          if (this.scope() !== scope || this.selectedType() !== type || this.term().trim() !== term) return;
          this.result.set({ type, term, items: result.items });
          this.hasMore.set(result.hasMore);
          this.page.set(page);
          this.searched.set(true);
        },
        error: error => {
          if (this.scope() === scope) this.error.set(apiErrorMessage(error, 'No pudimos localizar al cliente.'));
        }
      });
  }
}

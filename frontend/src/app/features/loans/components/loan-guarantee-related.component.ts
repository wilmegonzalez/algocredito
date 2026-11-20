import { ChangeDetectorRef, Component, DestroyRef, EventEmitter, inject, Input, Output } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { type Observable, type Subscription } from 'rxjs';
import { AppDatePipe, LabelPipe } from '../../../shared/format/format.pipes';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { LoansApiService } from '../data-access/loans-api.service';
import type { GuaranteeKind, GuaranteeObligation, GuaranteeOption, GuaranteePage } from '../models/loans.models';

@Component({
  selector: 'app-loan-guarantee-related',
  standalone: true,
  imports: [FormsModule, RouterLink, LabelPipe, AppDatePipe],
  template: `
    <details (toggle)="toggle(panel.open)" #panel>
      <summary #summary>{{ targetId ? 'Préstamos respaldados' : kind === 'GUARANTOR' ? 'Buscar garante registrado' : 'Buscar bien registrado' }}</summary>
      @if (!targetId) {
        <form class="search" (ngSubmit)="load(1)">
          <label>{{ kind === 'GUARANTOR' ? 'Nombre del garante' : 'Tipo de bien o propietario' }}
            <input type="search" name="guaranteeSearch" [ngModel]="search" (ngModelChange)="updateSearch($event)" maxlength="100">
          </label>
          <button class="button secondary small" type="submit" [disabled]="loading">Buscar</button>
        </form>
      }
      @if (loading) {
        <p role="status">Consultando…</p>
      } @else if (error) {
        <p role="alert">{{ error }}</p>
        <button type="button" class="button secondary small" (click)="load(page)">Reintentar</button>
      } @else if (loaded) {
        @if (targetId) {
          <ul>
            @for (row of obligations; track row.id) {
              <li>
                <a [routerLink]="['/prestamos', row.id]">{{ row.loanNumber }}</a>
                <small>{{ row.status | label:'status' }} · {{ row.isActive ? 'Vínculo activo' : 'Vínculo archivado' }}</small>
                <small>Vinculado {{ row.linkedAt | appDate:'short' }}
                  @if (row.archivedAt) { · Archivado {{ row.archivedAt | appDate:'short' }} }
                </small>
              </li>
            } @empty { <li>Sin préstamos visibles.</li> }
          </ul>
        } @else {
          <ul>
            @for (row of options; track row.id) {
              <li>
                <strong>{{ row.label }}</strong>
                <small>{{ row.validationStatus | label:'status' }}@if (row.detail) { · {{ row.detail }} }</small>
                <button type="button" class="button secondary small" [disabled]="disabled"
                  [attr.aria-label]="'Seleccionar ' + row.label"
                  (click)="picked.emit(row); panel.open = false; summary.focus()">Seleccionar</button>
              </li>
            } @empty { <li>Sin registros disponibles.</li> }
          </ul>
        }
        @if (page > 1 || hasMore) {
          <div class="actions">
            <button type="button" class="button secondary small" [disabled]="page === 1" (click)="load(page - 1)">Anterior</button>
            <span>Página {{ page }}</span>
            <button type="button" class="button secondary small" [disabled]="!hasMore" (click)="load(page + 1)">Siguiente</button>
          </div>
        }
      }
    </details>
  `,
  styles: [`
    details { padding: 9px 0; }
    summary { cursor: pointer; color: var(--text-accent-strong); font-weight: 650; }
    .search, .actions { display: flex; align-items: end; flex-wrap: wrap; gap: 8px; margin-block: 8px; }
    .search label { display: grid; flex: 1 1 12rem; gap: 4px; min-inline-size: 0; }
    ul { list-style: none; margin: 8px 0; padding: 0; }
    li { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 7px 0; border-bottom: 1px solid var(--border); }
    li small { color: var(--text-neutral-muted); }
    li .button { margin-inline-start: auto; }
  `]
})
export class LoanGuaranteeRelatedComponent {
  @Input({ required: true }) loanId!: string;
  @Input({ required: true }) kind!: GuaranteeKind;
  @Input() targetId = '';
  @Input() disabled = false;
  @Output() readonly picked = new EventEmitter<GuaranteeOption>();
  private readonly api = inject(LoansApiService);
  private readonly destroy = inject(DestroyRef);
  private readonly cdr = inject(ChangeDetectorRef);
  private request?: Subscription;

  search = '';
  page = 1;
  hasMore = false;
  loaded = false;
  loading = false;
  error = '';
  options: GuaranteeOption[] = [];
  obligations: GuaranteeObligation[] = [];

  toggle(open: boolean): void {
    if (open) this.load(1);
    else this.request?.unsubscribe();
  }

  updateSearch(search: string): void {
    this.request?.unsubscribe();
    this.search = search;
    this.loaded = false;
    this.loading = false;
  }

  load(page: number): void {
    if (this.targetId) this.fetch(this.api.guaranteeObligations(this.loanId, this.kind, this.targetId, page),
      items => this.obligations = items);
    else this.fetch(this.api.guaranteeOptions(this.loanId, this.kind, this.search.trim(), page),
      items => this.options = items);
  }

  private fetch<T>(source: Observable<GuaranteePage<T>>, show: (items: T[]) => void): void {
    this.request?.unsubscribe();
    this.loading = true;
    this.error = '';
    this.request = source.pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: result => {
        show(result.items);
        this.page = result.page;
        this.hasMore = result.hasMore;
        this.loading = false;
        this.loaded = true;
        this.cdr.markForCheck();
      },
      error: cause => {
        this.loading = false;
        this.error = apiErrorMessage(cause, 'No pudimos cargar los registros.');
        this.cdr.markForCheck();
      }
    });
  }
}

import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ApiClient } from '../../../core/http/api-client';
import { SessionService } from '../../../core/session.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { ExternalCashInterestComponent } from '../../accounts/components/external-cash-interest.component';

interface Queue {
  available: boolean;
  rows: Array<{ id: string; accountNumber: string; currency: string }>;
}

@Component({
  standalone: true,
  selector: 'app-cash-interest-queue',
  imports: [ExternalCashInterestComponent],
  template: `
    @if (allowed) {
      <button class="button secondary" type="button" (click)="toggle()" [attr.aria-expanded]="opened()">Intereses de ahorro</button>
      @if (opened()) {
        <section class="surface" aria-label="Cola de intereses en Caja">
          @if (queue(); as data) {
            @if (data.available) {
              <button class="button secondary small" type="button" (click)="load()">Actualizar cola</button>
              @if (data.rows.length) {
                <label>Cuenta con operación pendiente
                  <select [value]="selected()" (change)="select($event)">
                    <option value="">Selecciona una cuenta</option>
                    @for (row of data.rows; track row.id) { <option [value]="row.id">{{ row.accountNumber }} · {{ row.currency }}</option> }
                  </select>
                </label>
                @if (selected()) { <app-external-cash-interest kind="request" [subject]="selected()" /> }
              } @else { <p>No hay pagos o restituciones autorizados para tus jornadas abiertas.</p> }
            } @else { <p>La liquidación de intereses en efectivo no está disponible en este esquema.</p> }
          } @else if (!error()) { <p role="status">Consultando operaciones…</p> }
          @if (error()) { <p role="alert">{{ error() }}</p> }
        </section>
      }
    }
  `
})
export class CashInterestQueueComponent extends ApiClient {
  private readonly session = inject(SessionService);
  private readonly destroy = inject(DestroyRef);
  readonly opened = signal(false);
  readonly queue = signal<Queue | null>(null);
  readonly selected = signal('');
  readonly error = signal('');
  private requestVersion = 0;

  get allowed() {
    return ['accounts.view','cash.movements.create','cash.sessions.operate'].every(permission => this.session.hasPermission(permission));
  }
  toggle() {
    this.opened.update(value => !value);
    if (this.opened()) this.load();
    else {
      this.requestVersion++;
      this.selected.set('');
      this.queue.set(null);
    }
  }
  load() {
    const version = ++this.requestVersion;
    this.error.set('');
    this.http.get<Queue>(`${this.base}/accounts/interest-cash-queue`).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: data => {
        if (version !== this.requestVersion) return;
        this.queue.set(data);
        if (!data.rows.some(row => row.id === this.selected())) this.selected.set('');
      },
      error: error => {
        if (version === this.requestVersion) this.error.set(apiErrorMessage(error,'No fue posible consultar la cola.'));
      }
    });
  }
  select(event: Event) { this.selected.set((event.target as HTMLSelectElement).value); }
}

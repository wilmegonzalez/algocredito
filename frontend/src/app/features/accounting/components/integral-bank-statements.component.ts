import { Component, Input, OnChanges, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { IntegralBankMatchesComponent } from './integral-bank-matches.component';
import { SessionService } from '../../../core/session.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountingApiService, type BankStatementSummary } from '../data-access/accounting-api.service';

@Component({
  selector: 'app-integral-bank-statements',
  standalone: true,
  imports: [FormsModule, RouterLink, IntegralBankMatchesComponent],
  template: `
    @if (available) {
      <section class="surface-body" aria-label="Extractos bancarios">
        <h3>Extractos importados</h3>
        @if (session.hasPermission('reports.view')) {
          <a routerLink="/reportes/bank-reconciliation">Ver reporte de conciliación bancaria</a>
        }
        @if (statements.length) {
          <table>
            <thead><tr><th>Desde</th><th>Hasta</th><th>Moneda</th><th>Saldo inicial</th><th>Saldo final</th><th>Partidas</th><th></th></tr></thead>
            <tbody>
              @for (statement of statements; track statement.id) {
                <tr><td>{{statement.from}}</td><td>{{statement.to}}</td><td>{{statement.currency}}</td>
                  <td>{{statement.opening}}</td><td>{{statement.closing}}</td><td>{{statement.count}}</td>
                  <td><button type="button" class="button secondary" (click)="openStatement = statement.id">Conciliar extracto</button></td></tr>
              }
            </tbody>
          </table>
        } @else { <p>Esta cuenta aún no tiene extractos con saldos validados.</p> }
        @if (openStatement) {
          <app-integral-bank-matches [statementId]="openStatement" />
        }
        @if (session.hasPermission('accounting.journal.create')) {
          <details>
            <summary>Importar extracto</summary>
            <form class="form-grid" (ngSubmit)="save()">
              <label>Desde<input name="from" type="date" [(ngModel)]="draft.from" required></label>
              <label>Hasta<input name="to" type="date" [(ngModel)]="draft.to" required></label>
              <label>Saldo inicial<input name="opening" [(ngModel)]="draft.opening" placeholder="0.00" required></label>
              <label>Saldo final<input name="closing" [(ngModel)]="draft.closing" placeholder="0.00" required></label>
              <label>Separador
                <select name="delimiter" [(ngModel)]="draft.delimiter">
                  <option [ngValue]="','">Coma</option>
                  <option [ngValue]="';'">Punto y coma</option>
                  <option [ngValue]="tab">Tabulación</option>
                </select>
              </label>
              @for (column of columnInputs; track column.key) {
                <label>{{column.label}}
                  <input [name]="column.key" [(ngModel)]="columns[column.key]" [required]="column.key !== 'balance'">
                </label>
              }
              <label>Archivo CSV/TSV
                <input type="file" accept=".csv,.tsv,text/csv,text/tab-separated-values" (change)="selectFile($event)">
              </label>
              <button class="button secondary" type="submit" [disabled]="busy || !file">Validar e importar</button>
            </form>
          </details>
        }
      </section>
    }
    @if (message) { <p class="surface-body" role="status">{{message}}</p> }
    @if (error) { <p class="surface-body" role="alert">{{error}}</p> }
  `
})
export class IntegralBankStatementsComponent implements OnChanges {
  @Input({ required: true }) bankAccountId!: string;
  private readonly api = inject(AccountingApiService);
  readonly session = inject(SessionService);
  readonly tab = '\t';
  readonly columnInputs = [
    { key: 'transactionId', label: 'Columna de identificador' },
    { key: 'date', label: 'Columna de fecha' },
    { key: 'currency', label: 'Columna de moneda' },
    { key: 'reference', label: 'Columna de referencia' },
    { key: 'debit', label: 'Columna de débito' },
    { key: 'credit', label: 'Columna de crédito' },
    { key: 'balance', label: 'Columna de saldo por partida (opcional)' }
  ] as const;
  columns = { transactionId: '', date: '', currency: '', reference: '', debit: '', credit: '', balance: '' };
  draft = { from: '', to: '', opening: '', closing: '', delimiter: ',' };
  statements: BankStatementSummary[] = [];
  openStatement: string | null = null;
  available = false;
  busy = false;
  file: File | null = null;
  message = '';
  error = '';

  ngOnChanges(): void {
    this.file = null;
    this.message = '';
    this.error = '';
    this.available = false;
    this.statements = [];
    this.openStatement = null;
    this.load();
  }

  private load(): void {
    const id = this.bankAccountId;
    if (!id) return;
    this.api.integralBankStatements(id).subscribe({
      next: result => {
        if (id !== this.bankAccountId) return;
        this.available = result.available;
        this.statements = result.statements;
      },
      error: error => {
        if (id === this.bankAccountId) this.error = apiErrorMessage(error, 'No se pudieron consultar los extractos.');
      }
    });
  }

  selectFile(event: Event): void {
    this.file = (event.target as HTMLInputElement).files?.item(0) ?? null;
  }

  async save(): Promise<void> {
    if (!this.file || this.busy) return;
    const bankAccountId = this.bankAccountId;
    const { balance, ...required } = this.columns;
    const body = { bankAccountId, ...this.draft, columns: balance ? { ...required, balance } : required };
    this.error = '';
    this.message = '';
    this.busy = true;
    try {
      const csv = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await this.file.arrayBuffer());
      if (new TextEncoder().encode(JSON.stringify({ ...body, csv })).length > 102400) {
        this.error = 'El archivo y su configuración exceden el límite de la solicitud (100 KiB).';
        this.busy = false;
        return;
      }
      if (bankAccountId !== this.bankAccountId) {
        this.busy = false;
        return;
      }
      this.api.importIntegralBankStatement({ ...body, csv }).subscribe({
        next: result => {
          this.busy = false;
          if (bankAccountId !== this.bankAccountId) return;
          this.message = result.replayed ? 'Este extracto ya estaba registrado.' : 'Extracto importado.';
          this.load();
        },
        error: error => {
          this.busy = false;
          if (bankAccountId === this.bankAccountId) this.error = apiErrorMessage(error, 'No se pudo importar el extracto.');
        }
      });
    } catch {
      this.busy = false;
      if (bankAccountId === this.bankAccountId) this.error = 'El archivo debe estar codificado en UTF-8.';
    }
  }
}

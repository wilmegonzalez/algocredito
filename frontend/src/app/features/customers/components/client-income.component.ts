import { ChangeDetectorRef, Component, DestroyRef, Input, OnChanges, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule, type NgForm } from '@angular/forms';
import { AppDatePipe, MoneyPipe } from '../../../shared/format/format.pipes';
import { MoneyInputComponent } from '../../../shared/ui/money-input.component';
import { SessionService } from '../../../core/session.service';
import { clientDetailApiErrorMessage } from '../domain/client-detail.normalizers';
import { ClientIncomeApi, incomeFrequencies, type ClientIncome, type IncomeFrequency } from '../../../core/http/client-income-api.service';

@Component({
  selector: 'app-client-income',
  imports: [FormsModule, AppDatePipe, MoneyPipe, MoneyInputComponent],
  templateUrl: './client-income.component.html',
  styles: [`
    section { display: grid; gap: .75rem; margin: 1rem; padding: 1rem; border: 1px solid var(--border, currentColor); border-radius: .75rem; }
    section h2, section p { margin: 0; }
    header, .fields, .actions { display: flex; gap: .75rem; flex-wrap: wrap; align-items: center; justify-content: space-between; }
    form, label { display: grid; gap: .5rem; }
    .fields > label { flex: 1 1 10rem; min-width: 0; }
    .actions { justify-content: flex-start; }
    summary { cursor: pointer; }
  `]
})
export class ClientIncomeComponent implements OnChanges {
  @Input({ required: true }) clientId!: string;
  private readonly api = inject(ClientIncomeApi);
  private readonly session = inject(SessionService);
  private readonly destroy = inject(DestroyRef);
  private readonly cdr = inject(ChangeDetectorRef);
  private request = 0;
  private loaded = false;
  protected readonly frequencies = incomeFrequencies;
  protected readonly frequencyOptions = Object.keys(incomeFrequencies) as IncomeFrequency[];
  protected current: ClientIncome | null = null;
  protected history: ClientIncome[] = [];
  protected today = '';
  protected available = false;
  protected loading = false;
  protected saving = false;
  protected editing = false;
  protected error = '';
  protected notice = '';
  protected noSalary = false;
  protected amount: number | null = null;
  protected currency = '';
  protected frequency: IncomeFrequency = 'MONTHLY';
  protected effectiveOn = '';
  protected reason = '';

  protected get canEdit(): boolean { return this.session.hasPermission('clients.income.edit'); }

  ngOnChanges(): void {
    this.editing = false;
    this.saving = false;
    this.notice = '';
    this.load();
  }

  protected load(): void {
    const request = ++this.request;
    this.loading = true;
    this.loaded = false;
    this.error = '';
    this.api.income(this.clientId, 'profile').pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: result => {
        if (request !== this.request) return;
        this.loading = false;
        this.loaded = true;
        this.available = result.available;
        this.current = result.current;
        this.history = result.items;
        this.today = result.today ?? '';
        this.cdr.markForCheck();
      },
      error: error => {
        if (request !== this.request) return;
        this.loading = false;
        this.error = clientDetailApiErrorMessage(error, 'No se pudieron consultar los ingresos.');
        this.cdr.markForCheck();
      }
    });
  }

  protected get showNotAvailable(): boolean { return this.loaded && !this.available; }

  protected edit(): void {
    this.editing = true;
    this.noSalary = !!this.current && this.current.amount === null;
    this.amount = this.current?.amount == null ? null : Number(this.current.amount);
    this.currency = this.current?.currency ?? '';
    this.frequency = this.current?.frequency ?? 'MONTHLY';
    this.effectiveOn = this.today;
    this.reason = '';
    this.error = '';
    this.notice = '';
  }

  protected save(form: NgForm): void {
    if (form.invalid || this.saving || !this.available || !this.canEdit || !this.editing || this.reason.trim().length < 3) return;
    const request = this.request;
    this.error = '';
    this.saving = true;
    this.api.save(this.clientId, {
      expectedVersion: this.current?.version ?? 0, effectiveOn: this.effectiveOn, reason: this.reason.trim(),
      salary: this.noSalary ? null : { amount: String(this.amount), currency: this.currency.trim().toUpperCase(), frequency: this.frequency }
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: () => {
        if (request !== this.request) return;
        this.saving = false;
        this.editing = false;
        this.notice = 'Ingreso actualizado.';
        this.load();
      },
      error: error => {
        if (request !== this.request) return;
        this.saving = false;
        this.error = clientDetailApiErrorMessage(error, 'No se pudo guardar el ingreso.');
        if (error?.status === 409) this.editing = false;
        this.cdr.markForCheck();
      }
    });
  }
}

import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs';
import { SessionService } from '../../../core/session.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountingApiService } from '../../accounting/data-access/accounting-api.service';
import type { AccountingAccount } from '../../accounting/models/accounting.models';
import { ReportsApiService } from '../data-access/reports-api.service';
import type { ProfitabilityMethodology } from '../models/reports.models';

@Component({
  selector: 'app-profitability-methodology',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './profitability-methodology.component.html',
  styles: [`
    :host { display:block; margin-block:1rem }
    section { padding:1rem }
    .fields { display:grid; gap:.75rem; grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr)) }
    .classifications { max-height:22rem; overflow:auto; padding:.25rem; margin-block:.75rem }
    .decisions { display:flex; gap:.5rem; flex-wrap:wrap; margin-block:.75rem }
    details { padding-block:.5rem }
    summary { cursor:pointer }
  `]
})
export class ProfitabilityMethodologyComponent {
  private readonly api = inject(ReportsApiService);
  private readonly accounting = inject(AccountingApiService);
  private readonly destroy = inject(DestroyRef);
  private readonly session = inject(SessionService);
  readonly opened = signal(false);
  readonly busy = signal(false);
  readonly available = signal(false);
  readonly error = signal('');
  readonly success = signal('');
  readonly versions = signal<ProfitabilityMethodology[]>([]);
  readonly accounts = signal<AccountingAccount[]>([]);
  nextBefore: number | null = null;
  effectiveOn = '';
  basis = '';
  classifications: Record<string, string> = {};
  search = '';
  readonly reasons: Record<string, string> = {};
  readonly labels: Record<string, string> = {
    INTEREST_INCOME: 'Ingresos por intereses', OTHER_GROSS_INCOME: 'Otros ingresos brutos',
    INTEREST_EXPENSE: 'Gastos por intereses', OPERATING_EXPENSE: 'Gastos operativos',
    EXCLUDED: 'Fuera de estos indicadores',
    PROPOSED: 'Pendiente de revisión', APPROVED: 'Aprobada', REJECTED: 'Rechazada'
  };

  get canPropose() { return this.session.hasPermission('accounting.settings.manage'); }
  get postableAccounts() {
    return this.accounts().filter(account => account.isActive && (account.allowsPosting ?? account.isPostable)
      && ['INCOME', 'EXPENSE'].includes(account.accountType));
  }
  get visibleAccounts() {
    const term = this.search.trim().toLowerCase();
    return this.postableAccounts.filter(account => `${account.code} ${account.name}`.toLowerCase().includes(term));
  }

  categories(account: AccountingAccount) {
    return account.accountType === 'INCOME'
      ? ['INTEREST_INCOME', 'OTHER_GROSS_INCOME', 'EXCLUDED']
      : ['INTEREST_EXPENSE', 'OPERATING_EXPENSE', 'EXCLUDED'];
  }

  accountName(id: string) {
    const account = this.accounts().find(item => item.id === id);
    return account ? `${account.code} · ${account.name}` : id;
  }

  entries(classifications: Record<string, string>) { return Object.entries(classifications); }

  toggle() {
    this.opened.update(value => !value);
    if (this.opened() && !this.busy()) this.load();
  }

  load(before?: number) {
    this.busy.set(true);
    this.error.set('');
    this.api.profitabilityMethodologies(before).pipe(takeUntilDestroyed(this.destroy),
      finalize(() => this.busy.set(false))).subscribe({
      next: result => {
        this.available.set(result.available);
        this.nextBefore = result.nextBefore ?? null;
        this.versions.set(before ? [...this.versions(), ...result.items] : result.items);
        if (result.available && !this.accounts().length) {
          this.accounting.accounts().pipe(takeUntilDestroyed(this.destroy)).subscribe({
            next: chart => this.accounts.set(chart),
            error: error => this.error.set(apiErrorMessage(error, 'No se pudo cargar el plan de cuentas.'))
          });
        }
      },
      error: error => this.error.set(apiErrorMessage(error, 'No se pudo consultar la metodología.'))
    });
  }

  canDecide(version: ProfitabilityMethodology) {
    return version.status === 'PROPOSED' && this.session.hasPermission('accounting.period.manage')
      && version.preparedBy !== this.session.session()?.user?.id;
  }

  submit() {
    const classifications = Object.fromEntries(this.postableAccounts.map(account => [account.id, this.classifications[account.id]]));
    if (!this.effectiveOn || this.basis.trim().length < 10 || !this.postableAccounts.length
      || Object.values(classifications).some(value => !value)) {
      this.error.set('Indica la vigencia, el fundamento y la clasificación de cada cuenta.');
      return;
    }
    this.mutate(this.api.proposeProfitabilityMethodology({ effectiveOn: this.effectiveOn, basis: this.basis.trim(), classifications }),
      'Propuesta registrada para revisión independiente.');
  }

  decide(version: ProfitabilityMethodology, status: 'APPROVED' | 'REJECTED') {
    const reason = this.reasons[version.id]?.trim();
    if (!reason || reason.length < 10) {
      this.error.set('Escribe el fundamento de la decisión con al menos 10 caracteres.');
      return;
    }
    this.mutate(this.api.decideProfitabilityMethodology(version.id, { status, reason }), 'Decisión registrada.');
  }

  private mutate(operation: ReturnType<ReportsApiService['proposeProfitabilityMethodology']>, message: string) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.success.set('');
    operation.pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: () => { this.success.set(message); this.load(); },
      error: error => {
        this.busy.set(false);
        this.error.set(apiErrorMessage(error, 'No se pudo guardar la metodología.'));
      }
    });
  }
}

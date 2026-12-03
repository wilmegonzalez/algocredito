import { ReportGovernanceComponent } from '../../../shared/components/report-governance.component';
import { CommonModule } from '@angular/common';
import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { Subscription } from 'rxjs';
import { OperationalContextService } from '../../../core/operational-context.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { accountingAccountRoleLabel, accountingAccountTypeLabel, accountingOperationTypeLabel } from '../domain/accounting-page.logic';
import { LoansApiService } from '../../loans/data-access/loans-api.service';
import { AccountingOverviewFacade } from '../application/accounting-overview.facade';
import { FinancialReportingApiService, type FinancialFilters } from '../data-access/financial-reporting-api.service';
import {
  DRILLABLE, FINANCIAL_STATEMENTS, drillLineId, isNegative, sourceRoute, validationTone
} from '../domain/financial-reporting.logic';
import type {
  FinancialAccountLines, FinancialLineAccounts, FinancialReportingConfiguration, FinancialStatement, FinancialStatementCode
} from '../models/financial-reporting.models';

/**
 * Estados financieros (143). Todo sale del diario asentado; el drill-down baja
 * de la línea del estado a sus cuentas, de la cuenta a sus líneas de diario y
 * de cada línea a la operación que la originó.
 */
@Component({
  selector: 'app-financial-statements',
  standalone: true,
  imports: [ReportGovernanceComponent, CommonModule, FormsModule, RouterLink],
  templateUrl: './financial-statements.component.html',
  styleUrls: ['../pages/accounting.page.scss', './accounting-books.component.scss', './financial-statements.component.scss']
})
export class FinancialStatementsComponent implements OnInit {
  private readonly route = inject(ActivatedRoute, { optional: true });
  private readonly life = inject(DestroyRef);
  private reportRequest?: Subscription;
  private appliedFilters?: FinancialFilters;
  private readonly api = inject(FinancialReportingApiService);
  private readonly loans = inject(LoansApiService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly files = inject(BrowserFileService);
  private readonly dates = inject(OperationalContextService);
  readonly overview = inject(AccountingOverviewFacade);

  readonly statements = FINANCIAL_STATEMENTS;
  readonly isNegative = isNegative;
  readonly sourceRoute = sourceRoute;
  readonly cashFlowSectionLabel = (section: string) => ({
    OPERATING: 'Actividades de operación', INVESTING: 'Actividades de inversión', FINANCING: 'Actividades de financiación'
  } as Record<string, string>)[section] ?? section.replaceAll('_', ' ').toLocaleLowerCase('es-DO');
  readonly cashFlowRuleLabel = (rule: { accountCode: string | null; roleCode: string | null; accountType: string | null; operationType: string | null }) => {
    const target = rule.accountCode ?? (rule.roleCode ? accountingAccountRoleLabel(rule.roleCode)
      : rule.accountType ? accountingAccountTypeLabel(rule.accountType) : 'Todas las cuentas');
    return [target, rule.operationType ? accountingOperationTypeLabel(rule.operationType) : null].filter(Boolean).join(' · ');
  };

  readonly statement = signal<FinancialStatementCode>('BALANCE_SHEET');
  readonly report = signal<FinancialStatement | null>(null);
  readonly lineAccounts = signal<FinancialLineAccounts | null>(null);
  readonly accountLines = signal<FinancialAccountLines | null>(null);
  readonly configuration = signal<FinancialReportingConfiguration | null>(null);
  readonly products = signal<Array<{ id: string; name: string }>>([]);
  readonly loading = signal(false);
  readonly error = signal('');
  readonly showConfiguration = signal(false);

  filters = {
    from: '', to: '', comparison: 'PREVIOUS_PERIOD', ytd: true, branchId: '', productId: '', scale: 'CENTS', accountId: ''
  };
  ruleForm = { reportLineId: '', accountId: '', operationType: '' };

  readonly kind = computed(() => FINANCIAL_STATEMENTS.find((item) => item.code === this.statement())!.kind);
  readonly drillable = computed(() => DRILLABLE.has(this.statement()));
  readonly tone = computed(() => validationTone(this.report()?.validations ?? []));
  readonly columns = computed(() => this.report()?.columns ?? [{ key: 'current', label: 'Importe' }]);
  readonly cashFlowLines = computed(() => (this.configuration()?.lines ?? []).filter((line) => line.statement === 'CASH_FLOW'));

  get canExport(): boolean {
    return this.overview.isOwner || this.session.hasRolePermission('accounting.export');
  }
  get canManage(): boolean {
    return this.overview.canWriteAccounting && (this.overview.isOwner || this.session.hasRolePermission('accounting.mappings.manage'));
  }
  get postable() {
    return this.overview.accounts.filter((account) => account.isActive);
  }

  ngOnInit(): void {
    const today = this.dates.operationalDate();
    this.filters.to = today;
    this.filters.from = `${today.slice(0, 7)}-01`;
    this.loans.loanProducts().subscribe({ next: (rows) => this.products.set(rows.map((row) => ({ id: row.id, name: row.name }))),
      error: () => this.products.set([]) });
    if (!this.route) {
      this.load();
      return;
    }
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.life)).subscribe(params => {
      const requested = FINANCIAL_STATEMENTS.find(item => item.code === params.get('estado'));
      if (requested) this.statement.set(requested.code);
      this.load();
    });
  }

  private query(): FinancialFilters {
    const filters = this.filters;
    return {
      from: this.kind() === 'POINT' && this.statement() !== 'BALANCE_SHEET' ? undefined : filters.from,
      to: filters.to, comparison: filters.comparison, ytd: this.statement() === 'INCOME_STATEMENT' && filters.ytd,
      branchId: filters.branchId, productId: filters.productId, scale: filters.scale,
      accountId: this.statement() === 'GENERAL_LEDGER' ? filters.accountId : undefined
    };
  }

  select(code: FinancialStatementCode): void {
    this.statement.set(code);
    this.load();
  }

  load(): void {
    this.reportRequest?.unsubscribe();
    this.appliedFilters = undefined;
    this.report.set(null);
    this.error.set('');
    this.lineAccounts.set(null);
    this.accountLines.set(null);
    const ready = this.statement() !== 'GENERAL_LEDGER' || Boolean(this.filters.accountId);
    this.loading.set(ready);
    if (!ready) return;
    const filters = this.query();
    this.reportRequest = this.api.statement(this.statement(), filters).pipe(takeUntilDestroyed(this.life)).subscribe({
      next: (report) => { this.appliedFilters = filters; this.report.set(report); this.loading.set(false); },
      error: (error: unknown) => { this.loading.set(false); this.error.set(apiErrorMessage(error, 'No fue posible generar el estado.')); }
    });
  }

  openLine(row: { kind: string; lineId: string | null; section: string }): void {
    const lineId = drillLineId(row);
    if (!lineId || !this.drillable()) return;
    this.accountLines.set(null);
    this.api.lineAccounts(this.statement(), lineId, this.appliedFilters ?? this.query()).subscribe({
      next: (value) => this.lineAccounts.set(value),
      error: (error: unknown) => this.error.set(apiErrorMessage(error, 'No fue posible abrir la línea.'))
    });
  }

  openAccount(accountId: string): void {
    this.api.accountLines(accountId, this.appliedFilters ?? this.query()).subscribe({
      next: (value) => this.accountLines.set(value),
      error: (error: unknown) => this.error.set(apiErrorMessage(error, 'No fue posible abrir la cuenta.'))
    });
  }

  download(format: 'pdf' | 'xlsx' | 'csv'): void {
    const filters = this.appliedFilters;
    if (!this.canExport || !filters) return;
    const statement = this.statement();
    this.api.export(statement, filters, format).pipe(takeUntilDestroyed(this.life)).subscribe({
      next: (blob) => this.files.download(blob, `${statement.toLowerCase()}-${filters['to']}.${format}`),
      error: (error: unknown) => this.error.set(apiErrorMessage(error, 'No fue posible exportar.'))
    });
  }

  toggleConfiguration(): void {
    this.showConfiguration.set(!this.showConfiguration());
    if (this.showConfiguration()) {
      this.api.configuration().subscribe({ next: (value) => this.configuration.set(value),
        error: (error: unknown) => this.error.set(apiErrorMessage(error, 'No fue posible cargar los mapeos.')) });
    }
  }

  saveRule(): void {
    if (!this.canManage || !this.ruleForm.reportLineId) return;
    this.api.createCashFlowRule({ reportLineId: this.ruleForm.reportLineId, accountId: this.ruleForm.accountId || undefined,
      operationType: this.ruleForm.operationType || undefined }).subscribe({
      next: () => { this.toast.success('Regla de flujo guardada.'); this.showConfiguration.set(false); this.toggleConfiguration(); this.load(); },
      error: (error: unknown) => this.error.set(apiErrorMessage(error, 'No fue posible guardar la regla.'))
    });
  }

  lineLabel(id: string): string {
    return this.configuration()?.lines.find((line) => line.id === id)?.label ?? id;
  }
}

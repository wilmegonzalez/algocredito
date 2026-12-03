import { CommonModule } from '@angular/common';
import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ConfirmationService } from '../../../core/confirmation.service';
import { OperationalContextService } from '../../../core/operational-context.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { MoneyPipe } from '../../../shared/format/format.pipes';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { ModuleWriteAccessDirective } from '../../../shared/ui/module-write-access.directive';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { NativeAccountingReportComponent } from './native-accounting-report.component';
import { AccountingOverviewFacade } from '../application/accounting-overview.facade';
import { AccountingApiService } from '../data-access/accounting-api.service';
import { FiscalApiService } from '../data-access/fiscal-api.service';
import {
  EXPENSE_TYPES, FISCAL_CHARGE_CATEGORIES, FISCAL_CHARGE_CATEGORY_LABELS, FISCAL_REPORT_LABELS, INCOME_TYPES,
  FISCAL_DOCUMENT_TYPE_LABELS, FISCAL_STATUS_LABELS, INCOME_TYPE_LABELS, IR2_PROFILE_LABELS, ISSUER_MODE_LABELS,
  TAX_ACCOUNT_PURPOSE_LABELS, TAX_APPLIES_TO_LABELS, TAX_TREATMENT_LABELS, VOID_REASONS,
  ecfStatusLabel, fiscalPeriodOf, fiscalPeriodRange, fiscalValueLabel, legalBasisLabel, taxCodeLabel, validationSummary
} from '../domain/fiscal.logic';
import type { AccountingOperationalExpense } from '../models/accounting.models';
import type {
  FiscalDocument, FiscalExport, FiscalOverview, FiscalReportCode, FiscalReportPreview, Ir2Configuration, Ir2Reconciliation,
  Ir2Report, ItbisReconciliation, PurchasesReconciliation, SalesReconciliation
} from '../models/fiscal.models';

type Section = 'PERFIL' | 'REGISTRO' | 'COMPROBANTES' | 'FORMATOS' | 'IR2' | 'CONCILIACION';

/**
 * Capa fiscal dominicana (142). Perfil tributario, códigos y tratamientos,
 * secuencias NCF/e-CF, comprobantes ligados a su hecho y a su asiento,
 * formatos 606/607/608/609 validados y con huella, IR-2 desde el mayor más
 * ajustes fiscales, y las conciliaciones fiscal ↔ contable. Nada aquí se
 * presenta a la DGII ni escribe en el mayor.
 */
@Component({
  selector: 'app-fiscal-layer',
  standalone: true,
  imports: [CommonModule, FormsModule, MoneyPipe, ModuleWriteAccessDirective, NativeAccountingReportComponent],
  templateUrl: './fiscal-layer.component.html',
  styleUrls: ['../pages/accounting.page.scss', './accounting-books.component.scss', './fiscal-layer.component.scss']
})
export class FiscalLayerComponent implements OnInit {
  private readonly route = inject(ActivatedRoute, { optional: true });
  private readonly life = inject(DestroyRef);
  private readonly api = inject(FiscalApiService);
  private readonly accounting = inject(AccountingApiService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly dates = inject(OperationalContextService);
  private readonly files = inject(BrowserFileService);
  readonly overviewFacade = inject(AccountingOverviewFacade);

  readonly labels = {
    charge: FISCAL_CHARGE_CATEGORY_LABELS, treatment: TAX_TREATMENT_LABELS, issuer: ISSUER_MODE_LABELS,
    ir2: IR2_PROFILE_LABELS, purpose: TAX_ACCOUNT_PURPOSE_LABELS, report: FISCAL_REPORT_LABELS
  };
  readonly incomeTypes = INCOME_TYPES;
  readonly expenseTypes = EXPENSE_TYPES;
  readonly voidReasons = VOID_REASONS;
  readonly chargeCategories = FISCAL_CHARGE_CATEGORIES;
  readonly purposes = Object.keys(TAX_ACCOUNT_PURPOSE_LABELS);
  readonly reports: FiscalReportCode[] = ['606', '607', '608', '609'];
  readonly ecfStatusLabel = ecfStatusLabel;
  readonly validationSummary = validationSummary;
  readonly fiscalValueLabel = (value: string | null | undefined) => FISCAL_STATUS_LABELS[value ?? ''] ?? fiscalValueLabel(value);
  readonly taxCodeLabel = (code: string | null | undefined) => {
    const description = this.overview()?.taxCodes.find((item) => item.code === code)?.description;
    return description || taxCodeLabel(code);
  };
  readonly taxAppliesToLabel = (value: string) => TAX_APPLIES_TO_LABELS[value] ?? fiscalValueLabel(value);
  readonly incomeTypeLabel = (value: string) => INCOME_TYPE_LABELS[value] ?? 'Otro tipo de ingreso';
  readonly documentTypeLabel = (value: string) => FISCAL_DOCUMENT_TYPE_LABELS[value] ?? fiscalValueLabel(value);
  readonly legalBasisLabel = legalBasisLabel;
  readonly voidReasonLabel = (code: string | null | undefined) => {
    const reason = VOID_REASONS.find(([value]) => value === code)?.[1];
    return reason ? `Anulado: ${reason}` : 'Anulado';
  };
  readonly labelOfCategory = (category: string) => FISCAL_CHARGE_CATEGORY_LABELS[category as keyof typeof FISCAL_CHARGE_CATEGORY_LABELS] ?? category;

  readonly section = signal<Section>('PERFIL');
  readonly error = signal('');
  readonly busy = signal(false);
  readonly overview = signal<FiscalOverview | null>(null);
  readonly documents = signal<FiscalDocument[]>([]);
  readonly expenses = signal<AccountingOperationalExpense[]>([]);
  readonly preview = signal<FiscalReportPreview | null>(null);
  readonly ir2Config = signal<Ir2Configuration | null>(null);
  readonly ir2 = signal<Ir2Report | null>(null);
  readonly sales = signal<SalesReconciliation | null>(null);
  readonly purchases = signal<PurchasesReconciliation | null>(null);
  readonly itbis = signal<ItbisReconciliation | null>(null);
  readonly ir2Reconciliation = signal<Ir2Reconciliation | null>(null);

  period = '';
  year = new Date().getFullYear();
  report: FiscalReportCode = '607';
  pendingType = 'B02';

  profileForm = {
    effectiveFrom: '', economicActivityCode: '', economicActivity: '', sector: 'FINANCIAL_NON_BANK', taxRegime: 'ORDINARY',
    ir2StatementProfile: '', fiscalIssuerMode: 'NCF', itbisRegistered: true, consumerIdThreshold: '250000.00',
    fiscalYearEndMonth: 12, changeReason: ''
  };
  ruleForm = { chargeCategory: 'LATE_FEE', taxCode: '', itemKind: 'SERVICES', incomeType: '02', changeReason: '' };
  sequenceForm = { documentType: 'B02', rangeFrom: 1, rangeTo: 1000, validUntil: '', authorizationReference: '' };
  taxAccountForm = { purpose: 'ITBIS_OUTPUT', accountId: '' };
  receivedForm = {
    branchId: '', documentType: 'B01', ncf: '', issueDate: '', idType: 'RNC', taxId: '', name: '', expenseType: '02',
    paymentMethod: 'BANK', paymentDate: '', taxCode: 'ITBIS_18', baseAmount: '', itbisAmount: '0', itbisWithheld: '0',
    isrWithheld: '0', isrWithholdingType: '', operationalExpenseId: ''
  };
  voidForm: { documentId: string; voidReasonCode: string; reason: string } | null = null;
  lineForm = { annex: 'A1', lineCode: '', description: '', section: 'ASSET', sortOrder: 0 };
  adjustmentForm = { kind: 'NON_DEDUCTIBLE_EXPENSE', direction: 'POSITIVE', amount: '', description: '' };
  mapping: Record<string, string> = {};

  readonly profile = computed(() => this.overview()?.profile ?? null);
  readonly saleCodes = computed(() => (this.overview()?.taxCodes ?? [])
    .filter((code) => code.status === 'ACTIVE' && code.taxKind === 'ITBIS' && code.treatment !== 'WITHHOLDING' && code.appliesTo !== 'PURCHASE'));
  readonly purchaseCodes = computed(() => (this.overview()?.taxCodes ?? [])
    .filter((code) => code.status === 'ACTIVE' && code.taxKind === 'ITBIS' && code.treatment !== 'WITHHOLDING' && code.appliesTo !== 'SALE'));
  readonly activeCodes = computed(() => (this.overview()?.taxCodes ?? []).filter((code) => code.status === 'ACTIVE'));
  readonly activeRules = computed(() => (this.overview()?.chargeRules ?? []).filter((rule) => rule.status === 'ACTIVE'));
  readonly statementProfile = computed(() => this.profile()?.ir2StatementProfile ?? null);
  readonly annexes = computed(() => this.statementProfile() === 'A2_B2' ? ['A2', 'B2'] : ['A1', 'B1']);

  private may(permission: string): boolean {
    return this.overviewFacade.isOwner || this.session.hasRolePermission(permission);
  }
  get canManage(): boolean { return this.overviewFacade.canWriteAccounting && this.may('fiscal.manage'); }
  get canIssue(): boolean { return this.overviewFacade.canWriteAccounting && this.may('fiscal.documents.issue'); }
  get canVoid(): boolean { return this.overviewFacade.canWriteAccounting && this.may('fiscal.documents.void'); }
  get canDownload(): boolean { return this.may('fiscal.reports.export'); }
  get canExport(): boolean { return this.overviewFacade.canWriteAccounting && this.may('fiscal.reports.export'); }

  get postable() {
    return this.overviewFacade.accounts.filter((account) => account.isActive && account.allowsPosting);
  }

  ngOnInit(): void {
    const today = this.dates.operationalDate();
    this.period = fiscalPeriodOf(today);
    this.year = Number(today.slice(0, 4)) || this.year;
    this.profileForm.effectiveFrom = today;
    this.receivedForm.issueDate = today;
    this.receivedForm.paymentDate = today;
    this.receivedForm.branchId = this.overviewFacade.branches[0]?.id ?? '';
    this.loadOverview();
    if (this.route?.snapshot.queryParamMap.get('fiscal') === 'registro') this.setSection('REGISTRO');
    if (this.route?.snapshot.queryParamMap.get('fiscal') === 'formatos') this.setSection('FORMATOS');
  }

  setSection(section: Section): void {
    this.section.set(section);
    this.error.set('');
    if (section === 'COMPROBANTES') this.loadDocuments();
    if (section === 'FORMATOS') this.loadReport();
    if (section === 'IR2') this.loadIr2();
    if (section === 'CONCILIACION') this.loadReconciliations();
  }

  private fail(fallback: string) {
    return (error: unknown) => { this.busy.set(false); this.error.set(apiErrorMessage(error, fallback)); };
  }

  private done(message: string, reload: () => void) {
    return () => { this.busy.set(false); this.toast.success(message); reload(); };
  }

  loadOverview(): void {
    this.api.overview().subscribe({
      next: (overview) => {
        this.overview.set(overview);
        const profile = overview.profile;
        if (profile) {
          Object.assign(this.profileForm, {
            economicActivityCode: profile.economicActivityCode ?? '', economicActivity: profile.economicActivity,
            sector: profile.sector, taxRegime: profile.taxRegime, ir2StatementProfile: profile.ir2StatementProfile ?? '',
            fiscalIssuerMode: profile.fiscalIssuerMode, itbisRegistered: profile.itbisRegistered,
            consumerIdThreshold: profile.consumerIdThreshold, fiscalYearEndMonth: profile.fiscalYearEndMonth
          });
        }
        this.ruleForm.chargeCategory = overview.unclassifiedCategories[0] ?? 'LATE_FEE';
      },
      error: this.fail('No fue posible cargar la configuración fiscal.')
    });
  }

  publishProfile(): void {
    if (!this.canManage || this.busy()) return;
    this.busy.set(true);
    const form = this.profileForm;
    this.api.publishProfile({
      ...form, economicActivityCode: form.economicActivityCode || null,
      ir2StatementProfile: form.ir2StatementProfile || null, fiscalYearEndMonth: Number(form.fiscalYearEndMonth)
    }).subscribe({ next: this.done('Perfil tributario publicado como nueva versión.', () => this.loadOverview()),
      error: this.fail('No fue posible publicar el perfil tributario.') });
  }

  publishRule(): void {
    if (!this.canManage || this.busy()) return;
    this.busy.set(true);
    this.api.publishChargeRule(this.ruleForm).subscribe({
      next: this.done('Tratamiento fiscal publicado.', () => this.loadOverview()),
      error: this.fail('No fue posible publicar el tratamiento.')
    });
  }

  createSequence(): void {
    if (!this.canManage || this.busy()) return;
    this.busy.set(true);
    this.api.createSequence({ ...this.sequenceForm, validUntil: this.sequenceForm.validUntil || null }).subscribe({
      next: this.done('Secuencia registrada.', () => this.loadOverview()),
      error: this.fail('No fue posible registrar la secuencia.')
    });
  }

  mapTaxAccount(): void {
    if (!this.canManage || this.busy() || !this.taxAccountForm.accountId) return;
    this.busy.set(true);
    this.api.mapTaxAccount(this.taxAccountForm).subscribe({
      next: this.done('Cuenta de impuesto mapeada.', () => this.loadOverview()),
      error: this.fail('No fue posible mapear la cuenta.')
    });
  }

  // --- Comprobantes -------------------------------------------------------------
  loadDocuments(): void {
    const range = fiscalPeriodRange(this.period);
    this.api.documents({ from: range?.from, to: range?.to }).subscribe({
      next: (rows) => this.documents.set(rows), error: this.fail('No fue posible cargar los comprobantes.')
    });
    this.accounting.operationalExpenses().subscribe({ next: (rows) => this.expenses.set(rows), error: () => this.expenses.set([]) });
  }

  issuePending(): void {
    const range = fiscalPeriodRange(this.period);
    if (!this.canIssue || this.busy() || !range) return;
    this.busy.set(true);
    this.api.issuePending({ ...range, documentType: this.pendingType }).subscribe({
      next: (result) => {
        this.busy.set(false);
        this.toast.success(`${result.issued.length} de ${result.candidates} cobros documentados.`);
        if (result.failures.length) this.error.set(result.failures.map((item) => item.message).slice(0, 3).join(' · '));
        this.loadDocuments();
      },
      error: this.fail('No fue posible emitir los comprobantes pendientes.')
    });
  }

  recordReceived(): void {
    if (!this.canIssue || this.busy()) return;
    const form = this.receivedForm;
    this.busy.set(true);
    this.api.recordReceived({
      branchId: form.branchId, documentType: form.documentType, ncf: form.ncf.trim().toUpperCase(), issueDate: form.issueDate,
      counterparty: { idType: form.idType, taxId: form.taxId || null, name: form.name || null },
      expenseType: form.expenseType, paymentMethod: form.paymentMethod, paymentDate: form.paymentDate || null,
      itbisWithheld: form.itbisWithheld || '0', isrWithheld: form.isrWithheld || '0',
      isrWithholdingType: form.isrWithholdingType || null, operationalExpenseId: form.operationalExpenseId || null,
      lines: [{ description: 'Compra', itemKind: 'SERVICES', taxCode: form.taxCode, baseAmount: form.baseAmount, itbisAmount: form.itbisAmount || '0' }],
      idempotencyKey: crypto.randomUUID()
    }).subscribe({
      next: this.done('Comprobante del proveedor registrado.', () => { form.ncf = ''; form.baseAmount = ''; this.loadDocuments(); }),
      error: this.fail('No fue posible registrar el comprobante.')
    });
  }

  startVoid(document: FiscalDocument): void {
    this.voidForm = { documentId: document.id, voidReasonCode: '04', reason: '' };
  }

  confirmVoid(): void {
    const form = this.voidForm;
    if (!form || !this.canVoid || this.busy()) return;
    this.busy.set(true);
    this.api.voidDocument(form.documentId, { voidDate: this.dates.operationalDate(), voidReasonCode: form.voidReasonCode,
      reason: form.reason }).subscribe({
      next: this.done('Comprobante anulado: irá al 608.', () => { this.voidForm = null; this.loadDocuments(); }),
      error: this.fail('No fue posible anular el comprobante.')
    });
  }

  // --- Formatos -----------------------------------------------------------------
  loadReport(): void {
    if (!/^\d{6}$/.test(this.period)) return;
    this.api.report(this.report, this.period).subscribe({
      next: (preview) => this.preview.set(preview), error: this.fail('No fue posible generar el formato.')
    });
  }

  downloadSummary(format: 'pdf' | 'xlsx' | 'csv'): void {
    const preview = this.preview();
    if (!this.canDownload || !preview || preview.period !== this.period || preview.report !== this.report) return;
    this.api.internalSummary(preview.report, preview.period, format).pipe(takeUntilDestroyed(this.life)).subscribe({
      next: blob => this.files.download(blob, `resumen-fiscal-interno-${preview.report}-${preview.period}.${format}`),
      error: this.fail('No fue posible descargar el resumen interno.')
    });
  }

  exportReport(): void {
    // canExport ya exige escritura en el módulo; un formato con errores no se exporta.
    if (!this.canExport || this.busy() || this.preview()?.validation.errorCount) return;
    this.busy.set(true);
    this.api.createExport(this.report, this.period).subscribe({
      next: this.done('Formato exportado con su huella SHA-256.', () => this.loadReport()),
      error: this.fail('No fue posible exportar el formato.')
    });
  }

  download(item: FiscalExport): void {
    this.api.exportContent(item.id).subscribe({
      next: (blob) => this.files.download(blob, `DGII_F_${item.report}_${item.period}_v${item.version}.txt`),
      error: this.fail('No fue posible descargar el archivo.')
    });
  }

  async markFiled(item: FiscalExport): Promise<void> {
    if (!this.canExport) return;
    const reference = await this.confirmation.askReason({
      title: `Presentado ${item.report} ${item.period}`,
      message: 'Registra el acuse de la Oficina Virtual. Desde entonces el período no admite comprobantes nuevos: una corrección es una rectificativa.',
      confirmLabel: 'Registrar presentación',
      reason: { label: 'Número de acuse', minLength: 3, maxLength: 120 }
    });
    if (!reference) return;
    this.api.fileExport(item.id, reference).subscribe({
      next: () => { this.toast.success('Presentación registrada.'); this.loadReport(); this.loadIr2(); },
      error: this.fail('No fue posible registrar la presentación.')
    });
  }

  // --- IR-2 ---------------------------------------------------------------------
  loadIr2(): void {
    this.api.ir2Configuration(this.year).subscribe({ next: (config) => this.ir2Config.set(config),
      error: this.fail('No fue posible cargar el IR-2.') });
    this.api.ir2Report(this.year).subscribe({ next: (report) => this.ir2.set(report),
      error: (error: unknown) => { this.ir2.set(null); this.error.set(apiErrorMessage(error, 'No fue posible calcular el IR-2.')); } });
  }

  createLine(): void {
    const profile = this.statementProfile();
    if (!this.canManage || this.busy() || !profile) return;
    this.busy.set(true);
    this.api.createIr2Line({ ...this.lineForm, fiscalYear: this.year, statementProfile: profile }).subscribe({
      next: this.done('Línea del IR-2 creada.', () => { this.lineForm.lineCode = ''; this.lineForm.description = ''; this.loadIr2(); }),
      error: this.fail('No fue posible crear la línea.')
    });
  }

  mapAccount(accountId: string): void {
    const profile = this.statementProfile();
    const lineId = this.mapping[accountId];
    if (!this.canManage || !profile || !lineId) return;
    this.api.mapIr2Account({ fiscalYear: this.year, statementProfile: profile, accountId, ir2LineId: lineId }).subscribe({
      next: () => { this.toast.success('Cuenta mapeada.'); this.loadIr2(); },
      error: this.fail('No fue posible mapear la cuenta.')
    });
  }

  createAdjustment(): void {
    if (!this.canManage || this.busy()) return;
    this.busy.set(true);
    this.api.createAdjustment({ ...this.adjustmentForm, fiscalYear: this.year, idempotencyKey: crypto.randomUUID() }).subscribe({
      next: this.done('Ajuste fiscal registrado (fuera del mayor).', () => { this.adjustmentForm.amount = ''; this.loadIr2(); }),
      error: this.fail('No fue posible registrar el ajuste.')
    });
  }

  exportIr2(): void {
    if (!this.canExport || this.busy() || this.ir2()?.validation.errorCount) return;
    this.busy.set(true);
    this.api.createExport('IR2', String(this.year)).subscribe({
      next: this.done('IR-2 exportado con su huella.', () => this.loadIr2()),
      error: this.fail('No fue posible exportar el IR-2.')
    });
  }

  linesFor(section: string) {
    return (this.ir2Config()?.lines ?? []).filter((line) => line.section === section
      || (section === 'EXPENSE' && line.section === 'COST'));
  }

  sectionOfAccount(accountId: string): string {
    return this.overviewFacade.accounts.find((account) => account.id === accountId)?.accountType ?? '';
  }

  // --- Conciliaciones -----------------------------------------------------------
  loadReconciliations(): void {
    if (!/^\d{6}$/.test(this.period)) return;
    this.api.salesReconciliation(this.period).subscribe({ next: (value) => this.sales.set(value), error: this.fail('No fue posible conciliar el 607.') });
    this.api.purchasesReconciliation(this.period).subscribe({ next: (value) => this.purchases.set(value), error: this.fail('No fue posible conciliar el 606.') });
    this.api.itbisReconciliation(this.period).subscribe({ next: (value) => this.itbis.set(value), error: this.fail('No fue posible conciliar el ITBIS.') });
    this.api.ir2Reconciliation(this.year).subscribe({ next: (value) => this.ir2Reconciliation.set(value),
      error: () => this.ir2Reconciliation.set(null) });
  }
}

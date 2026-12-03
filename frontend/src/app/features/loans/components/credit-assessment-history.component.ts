import { ChangeDetectorRef, Component, DestroyRef, Input, OnChanges, SimpleChanges, inject, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { SessionService } from '../../../core/session.service';
import { AppDatePipe, MoneyPipe, QuantityPipe } from '../../../shared/format/format.pipes';
import { AccessibleTablesDirective } from '../../../shared/ui/accessible-tables.directive';
import { frequencyLabel } from '../../../shared/utils/ui-language';
import { LoansApiService } from '../data-access/loans-api.service';
import { loanApiErrorMessage } from '../domain/loans-page.logic';
import type { CapturedScenario, CreditAssessmentHeader, CreditAssessmentInput, CreditAssessmentVersion, ScenarioReference } from '../models/credit-assessment.models';
import type { LoanClientOption, LoanDetail, LoanDocument, LoanSimulation, LoanSimulationRequest } from '../models/loans.models';
import { LoanCreditAssessmentComponent } from './loan-credit-assessment.component';

type ScenarioOption = { summary: CapturedScenario | LoanSimulation; reference: ScenarioReference };
const STATUS_LABEL: Record<CreditAssessmentHeader['status'], string> = {
  INCOMPLETE: 'Datos incompletos',
  NO_SCENARIO: 'Sin escenario seleccionado',
  NOT_COMPARABLE: 'Comparación no disponible',
  REFERENCE_ONLY: 'Estimación de referencia',
  COMPARABLE_AT_RECORDING: 'Comparación al registrar'
};

@Component({
  selector: 'app-credit-assessment-history',
  imports: [FormsModule, RouterLink, DatePipe, AppDatePipe, MoneyPipe, QuantityPipe, AccessibleTablesDirective, LoanCreditAssessmentComponent],
  templateUrl: './credit-assessment-history.component.html',
  styleUrl: './credit-assessment-history.component.scss'
})
export class CreditAssessmentHistoryComponent implements OnChanges {
  @Input({ required: true }) loan!: LoanDetail;
  private readonly api = inject(LoansApiService);
  private readonly session = inject(SessionService);
  private readonly destroy = inject(DestroyRef);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly worksheet = viewChild(LoanCreditAssessmentComponent);

  readonly statuses = STATUS_LABEL;
  readonly frequencyLabel = frequencyLabel;
  readonly kinds = { income: 'Ingreso', expenses: 'Gasto', obligations: 'Obligación' };
  client!: LoanClientOption;
  items: CreditAssessmentHeader[] = [];
  latest = 0;
  page = 1;
  hasMore = false;
  reading = false;
  loadingDetail = false;
  loadingComparison = false;
  error = '';
  confirmation = '';
  current: CreditAssessmentVersion | null = null;
  comparison: CreditAssessmentVersion | null = null;
  compareVersion = 0;
  savedFrom: CreditAssessmentVersion | null = null;
  editing = false;
  saving = false;
  reason = '';
  documents: LoanDocument[] = [];
  documentIds: string[] = [];
  documentError = '';
  candidates: ScenarioOption[] = [];
  chosen = -1;
  simulation: LoanSimulation | null = null;
  simulationTerms!: Omit<LoanSimulationRequest, 'productId'>;
  simulating = false;
  simulationError = '';
  private listRequest = 0;
  private detailRequest = 0;
  private comparisonRequest = 0;
  private simulationRequest = 0;
  private lastWrite?: { fingerprint: string; idempotencyKey: string };

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['loan']?.previousValue?.id === this.loan.id) return;
    this.client = { id: this.loan.clientId, firstName: this.loan.clientName, lastName: '', phone: this.loan.phone, partyType: this.loan.clientPartyType };
    this.current = null;
    this.comparison = null;
    this.compareVersion = 0;
    this.latest = 0;
    this.confirmation = '';
    this.cancel();
    this.load(1);
  }

  get canEdit(): boolean { return this.session.hasPermission('loans.edit'); }
  get canViewDocuments(): boolean { return this.session.hasPermission('loans.contracts.view'); }
  get canSimulate(): boolean {
    return !!this.loan.productId && this.session.hasPermission('loan-products.view');
  }

  load(page: number, preferred?: number): void {
    const request = ++this.listRequest;
    this.reading = true;
    this.error = '';
    this.api.creditAssessments(this.loan.id, page).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: result => {
        if (request !== this.listRequest) return;
        this.reading = false;
        this.items = result.items;
        this.hasMore = result.hasMore;
        this.page = page;
        if (page === 1) this.latest = result.items[0]?.version ?? 0;
        if (preferred || (!this.current && this.latest)) this.readVersion(preferred ?? this.latest);
        this.cdr.markForCheck();
      },
      error: error => {
        if (request !== this.listRequest) return;
        this.error = loanApiErrorMessage(error, 'No pudimos consultar las evaluaciones.');
        this.reading = false;
        this.cdr.markForCheck();
      }
    });
  }

  readVersion(version: number): void {
    const request = ++this.detailRequest;
    this.error = '';
    this.loadingDetail = true;
    this.current = null;
    this.clearComparison();
    this.api.creditAssessment(this.loan.id, version).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: result => {
        if (request !== this.detailRequest) return;
        this.current = result;
        this.loadingDetail = false;
        this.cdr.markForCheck();
      },
      error: error => {
        if (request !== this.detailRequest) return;
        this.error = loanApiErrorMessage(error, 'No pudimos abrir la versión.');
        this.loadingDetail = false;
        this.cdr.markForCheck();
      }
    });
  }

  clearComparison(): void {
    this.comparisonRequest++;
    this.compareVersion = 0;
    this.comparison = null;
    this.loadingComparison = false;
  }

  compare(version: number): void {
    this.clearComparison();
    this.compareVersion = version;
    if (!version) return;
    const request = this.comparisonRequest;
    this.loadingComparison = true;
    this.api.creditAssessment(this.loan.id, version).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: result => {
        if (request !== this.comparisonRequest) return;
        this.comparison = result;
        this.loadingComparison = false;
        this.cdr.markForCheck();
      },
      error: error => {
        if (request !== this.comparisonRequest) return;
        this.error = loanApiErrorMessage(error, 'No pudimos abrir la versión de comparación.');
        this.loadingComparison = false;
        this.cdr.markForCheck();
      }
    });
  }

  compareCurrencies(base: CreditAssessmentVersion, past: CreditAssessmentVersion): string[] {
    return [...new Set([...base.snapshot.indicators.budgets, ...past.snapshot.indicators.budgets].map(row => row.currency))];
  }

  available(version: CreditAssessmentVersion, currency: string): number | null {
    return version.snapshot.indicators.budgets.find(row => row.currency === currency)?.available ?? null;
  }

  start(): void {
    if (!this.canEdit || this.reading || this.loadingDetail || (this.latest && this.current?.version !== this.latest)) return;
    this.savedFrom = this.current;
    this.reason = '';
    this.error = '';
    this.confirmation = '';
    this.simulationTerms = {
      principal: this.loan.principal, annualInterestRate: this.loan.annualInterestRate,
      installmentCount: this.loan.installmentCount, frequency: this.loan.frequency
    };
    this.candidates = (this.savedFrom?.snapshot.scenarios ?? [])
      .map((summary, previousIndex) => ({ summary, reference: { previousIndex } }));
    this.chosen = this.savedFrom?.snapshot.selectedScenario ?? -1;
    this.documentIds = (this.savedFrom?.snapshot.documents ?? []).map(doc => doc.id);
    this.documents = [];
    this.documentError = '';
    this.editing = true;
    const loanId = this.loan.id;
    if (this.canViewDocuments) {
      this.api.loanDocuments(loanId).pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: result => {
          if (loanId !== this.loan.id || !this.editing) return;
          this.documents = result.filter(doc => doc.source === 'ADDITIONAL' || doc.source === 'ADDENDUM');
          this.cdr.markForCheck();
        },
        error: error => {
          if (loanId !== this.loan.id || !this.editing) return;
          this.documentError = loanApiErrorMessage(error, 'No pudimos cargar los anexos.');
          this.cdr.markForCheck();
        }
      });
    }
  }

  cancel(): void {
    this.editing = false;
    this.saving = false;
    this.savedFrom = null;
    this.simulation = null;
    this.simulationError = '';
    this.simulating = false;
    this.simulationRequest++;
    this.lastWrite = undefined;
  }

  toggleDocument(id: string, checked: boolean): void {
    this.documentIds = checked ? [...this.documentIds, id] : this.documentIds.filter(item => item !== id);
  }

  invalidateSimulation(): void {
    this.simulationRequest++;
    this.simulating = false;
    this.simulation = null;
    this.simulationError = '';
  }

  simulate(): void {
    const productId = this.loan.productId;
    if (!productId || !this.canSimulate || this.simulating) return;
    const request = ++this.simulationRequest;
    this.simulating = true;
    this.simulation = null;
    this.simulationError = '';
    this.api.simulateLoan({ productId, ...this.simulationTerms }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: result => {
        if (request !== this.simulationRequest) return;
        this.simulation = result;
        this.simulating = false;
        this.cdr.markForCheck();
      },
      error: error => {
        if (request !== this.simulationRequest) return;
        this.simulationError = loanApiErrorMessage(error, 'No pudimos simular estas condiciones.');
        this.simulating = false;
        this.cdr.markForCheck();
      }
    });
  }

  addScenario(): void {
    const simulation = this.simulation;
    if (!simulation?.assessmentCapture || this.candidates.length >= 3) return;
    const duplicate = this.candidates.some(({ summary }) => summary.product.id === simulation.product.id
      && summary.principal === simulation.principal && summary.annualInterestRate === simulation.annualInterestRate
      && summary.installmentCount === simulation.installmentCount && summary.frequency === simulation.frequency
      && summary.operationalDate === simulation.operationalDate && summary.firstPaymentDate === simulation.firstPaymentDate
      && summary.summary.totalPayable === simulation.summary.totalPayable);
    if (duplicate) { this.simulationError = 'Este escenario ya está en la lista.'; return; }
    this.candidates = [...this.candidates, { summary: simulation, reference: { capture: simulation.assessmentCapture } }];
    this.chosen = this.candidates.length - 1;
  }

  removeScenario(index: number): void {
    this.candidates = this.candidates.filter((_, position) => index !== position);
    if (this.chosen === index) this.chosen = -1;
    else if (this.chosen > index) this.chosen--;
  }

  save(): void {
    const worksheet = this.worksheet();
    if (!this.canEdit || !this.editing || !worksheet || !worksheet.canSaveDraft || this.saving || this.reason.trim().length < 3) return;
    const payload = {
      ...worksheet.draft(), reason: this.reason.trim(), expectedVersion: this.savedFrom?.version ?? 0,
      documentIds: this.documentIds, scenarios: this.candidates.map(item => item.reference),
      selectedScenario: this.chosen < 0 ? null : this.chosen
    };
    const fingerprint = JSON.stringify(payload);
    if (this.lastWrite?.fingerprint !== fingerprint) {
      this.lastWrite = { fingerprint, idempotencyKey: crypto.randomUUID() };
    }
    const input: CreditAssessmentInput = { ...payload, idempotencyKey: this.lastWrite.idempotencyKey };
    this.saving = true;
    this.error = '';
    const loanId = this.loan.id;
    this.api.recordCreditAssessment(loanId, input).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: result => {
        if (loanId !== this.loan.id) return;
        this.cancel();
        this.current = result;
        this.confirmation = `Versión ${result.version} guardada en el expediente.`;
        this.load(1);
        this.cdr.markForCheck();
      },
      error: error => {
        if (loanId !== this.loan.id) return;
        this.saving = false;
        this.error = loanApiErrorMessage(error, 'No pudimos guardar la evaluación.');
        this.cdr.markForCheck();
      }
    });
  }
}

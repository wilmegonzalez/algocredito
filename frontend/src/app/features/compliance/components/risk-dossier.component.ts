import { ComplianceReportDownloadComponent } from './compliance-report-download.component';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ConfirmationService } from '../../../core/confirmation.service';
import { SessionService } from '../../../core/session.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { ComplianceApiService } from '../data-access/compliance-api.service';
import { RISK_PROCEDURES, RISK_RATINGS, riskFactorsOf, type RiskAssessment, type RiskDocument, type RiskDossier, type RiskOption } from '../domain/risk.models';

@Component({
  selector: 'app-risk-dossier',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ComplianceReportDownloadComponent, FormsModule, EmptyStateComponent],
  templateUrl: './risk-dossier.component.html',
  styleUrl: './risk-dossier.component.scss'
})
export class RiskDossierComponent {
  readonly clientId = input.required<string>();
  private readonly api = inject(ComplianceApiService);
  private readonly session = inject(SessionService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly destroy = inject(DestroyRef);
  private readonly refresh = signal(0);
  readonly dossier = signal<RiskDossier | null>(null);
  readonly loading = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly status = signal('');
  readonly editing = signal(false);
  get factors() { return riskFactorsOf(this.dossier()?.matrix?.matrix); }
  optionsOf(key: string): RiskOption[] { return (this.dossier()?.matrix?.matrix.factors as Record<string, RiskOption[]> | undefined)?.[key] ?? []; }
  /** Factores guardados en la evaluación histórica, con el nombre de la matriz vigente si coincide. */
  historyFactors(item: RiskAssessment) {
    const names = new Map(this.factors.map(f => [f.key, f.label]));
    return Object.keys(item.result.factors).sort().map(key => ({ key, label: names.get(key) ?? key, option: item.result.factors[key]! }));
  }
  documentLabel(document: RiskDocument): string {
    if (document.title) return document.title;
    return `${document.type === 'CEDULA' ? 'Cédula' : 'Pasaporte'} · ${document.side === 'FRONT' ? 'Anverso' : 'Reverso'} · v${document.version}`;
  }
  readonly ratings = RISK_RATINGS;
  readonly procedures = RISK_PROCEDURES;
  selections: Record<string, string> = {};
  evidence = new Set<string>();
  reason = '';
  private requestId = '';

  constructor() {
    effect(cleanup => {
      const id = this.clientId();
      this.refresh();
      this.dossier.set(null);
      this.error.set('');
      this.editing.set(false);
      this.loading.set(true);
      const load = this.api.riskDossier(id).subscribe({
        next: data => { this.dossier.set(data); this.loading.set(false); },
        error: error => { this.error.set(apiErrorMessage(error, 'No se pudo consultar el expediente.')); this.loading.set(false); }
      });
      cleanup(() => load.unsubscribe());
    });
  }

  reload() { this.refresh.update(value => value + 1); }

  start() {
    this.selections = {};
    this.reason = '';
    this.evidence = new Set();
    this.requestId = crypto.randomUUID();
    this.error.set('');
    this.status.set('');
    this.editing.set(true);
  }

  toggleEvidence(id: string, checked: boolean) {
    if (checked) this.evidence.add(id);
    else this.evidence.delete(id);
  }

  save() {
    const data = this.dossier();
    if (this.busy() || !data?.profile || !data?.matrix) return;
    if (this.reason.trim().length < 3 || this.factors.some(factor => !this.selections[factor.key])) {
      this.error.set('Selecciona todos los factores y explica el motivo de la evaluación.');
      return;
    }
    const id = this.clientId();
    this.busy.set(true);
    this.error.set('');
    this.api.prepareRisk(id, {
      profileId: data.profile.id, policyVersionId: data.matrix.id, selections: this.selections,
      reason: this.reason.trim(), documentIds: [...this.evidence].sort(), idempotencyKey: this.requestId
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: () => { this.busy.set(false); if (this.clientId() === id) { this.status.set('Evaluación guardada para revisión.'); this.reload(); } },
      error: error => this.reportError(id, error, 'No se pudo guardar la evaluación.')
    });
  }

  canReview(item: RiskAssessment) {
    return this.dossier()?.canReview && !item.decision && item.preparedBy !== this.session.session()?.user?.id;
  }

  async decide(item: RiskAssessment, decision: 'APPROVED' | 'RETURNED') {
    if (this.busy()) return;
    const id = this.clientId();
    this.busy.set(true);
    const approve = decision === 'APPROVED';
    const reason = await this.confirmation.askReason({
      title: approve ? 'Aprobar evaluación de riesgos' : 'Devolver evaluación de riesgos',
      message: 'La decisión quedará en el historial del expediente.',
      confirmLabel: approve ? 'Aprobar evaluación' : 'Devolver evaluación',
      tone: approve ? 'primary' : 'danger',
      reason: { label: 'Justificación', minLength: 3, maxLength: 2000 }
    });
    if (reason === null || id !== this.clientId()) { this.busy.set(false); return; }
    this.error.set('');
    this.api.reviewRisk(id, item.id, decision, reason).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: () => { this.busy.set(false); if (this.clientId() === id) { this.status.set('Decisión registrada.'); this.reload(); } },
      error: error => this.reportError(id, error, 'No se pudo registrar la decisión.')
    });
  }

  loadEarlier() {
    const data = this.dossier();
    const last = data?.history.at(-1);
    if (!data || !last || !data.hasMore || this.busy()) return;
    const id = this.clientId();
    this.busy.set(true);
    this.api.riskDossier(id, last.version).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: earlier => { this.busy.set(false); if (this.clientId() === id) this.dossier.set({ ...data, history: [...data.history, ...earlier.history], hasMore: earlier.hasMore }); },
      error: error => this.reportError(id, error, 'No se pudo cargar el historial.')
    });
  }

  private reportError(id: string, error: unknown, fallback: string) {
    this.busy.set(false);
    if (this.clientId() === id) this.error.set(apiErrorMessage(error, fallback));
  }
}

import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, Input, inject, type OnChanges } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule, NgForm } from '@angular/forms';
import { finalize } from 'rxjs';
import { ToastService } from '../../../core/toast.service';
import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { StatusBadgeComponent, type StatusTone } from '../../../shared/ui/status-badge.component';
import { CustomersApiService } from '../data-access/customers-api.service';
import { DETERMINATION_STATUS_LABELS, ISSUE_LABELS, METHOD_LABELS } from '../domain/company-structure.labels';
import type { BeneficialOwnerDetermination, BeneficialOwnerEntry, BeneficialOwnersView } from '../models/customers.models';

const STATUS_TONES: Record<BeneficialOwnerDetermination['status'], StatusTone> = {
  PENDING_REVIEW: 'INFO', APPROVED: 'POSITIVE', REJECTED: 'NEUTRAL', SUPERSEDED: 'NEUTRAL'
};

/**
 * K2 — beneficiarios finales de un cliente empresa. El backend calcula con la regla del Reglamento
 * 408-17 (20 % directo o indirecto; si no, control; si no, mayor rango gerencial). La pantalla muestra
 * el cálculo vigente, sus cadenas y bloqueos; una persona prepara la determinación y otra la aprueba.
 */
@Component({
  selector: 'app-client-beneficial-owners',
  standalone: true,
  imports: [CommonModule, FormsModule, ApiErrorComponent, StatusBadgeComponent],
  templateUrl: './client-beneficial-owners.component.html',
  styleUrl: './client-company-structure.component.scss'
})
export class ClientBeneficialOwnersComponent implements OnChanges {
  @Input({ required: true }) clientId = '';
  @Input() readOnly = false;

  private readonly api = inject(CustomersApiService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);

  readonly methodLabels = METHOD_LABELS;
  readonly issueLabels = ISSUE_LABELS;
  readonly statusLabels = DETERMINATION_STATUS_LABELS;
  readonly statusTones = STATUS_TONES;

  view: BeneficialOwnersView | null = null;
  loading = false;
  error = '';

  preparing = false;
  justification = '';
  private draftKey = crypto.randomUUID();
  saving = false;
  saveError: unknown = null;

  rejectNotes = '';
  reviewing = false;
  reviewError: unknown = null;

  ngOnChanges(): void {
    if (this.clientId) this.load();
  }

  /** La recargan quienes cambian la estructura (pestaña Estructura). */
  load(): void {
    this.loading = true;
    this.error = '';
    this.api.beneficialOwners(this.clientId, this.noShareCapital).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => { this.loading = false; this.cdr.markForCheck(); })
    ).subscribe({
      next: (view) => { this.view = view; },
      error: () => { this.error = 'No pudimos calcular los beneficiarios finales.'; }
    });
  }

  get blockingIssues() { return this.view?.preview.issues.filter((i) => i.blocking) ?? []; }
  get warnings() { return this.view?.preview.issues.filter((i) => !i.blocking) ?? []; }
  get canPrepare(): boolean { return !!this.view?.canPrepare && !this.readOnly; }
  get canReview(): boolean { return !!this.view?.canReview && !this.readOnly; }

  /** Personas con participación por debajo del umbral, para que la revisión vea el cuadro completo. */
  get belowThreshold(): BeneficialOwnerEntry[] {
    const owners = new Set(this.view?.preview.owners.filter((o) => o.basis === 'OWNERSHIP').map((o) => o.party.id));
    return this.view?.preview.ownership.filter((o) => !owners.has(o.party.id)) ?? [];
  }

  pathText(entry: BeneficialOwnerEntry, index: number): string {
    const steps = entry.paths[index]?.steps ?? [];
    return steps.map((s) => `${s.name} (${s.percent} %)`).join(' → ');
  }

  /** K3: una empresa sin capital por acciones (fundación, asociación) no deja participación sin identificar. */
  noShareCapital = false;
  toggleNoShareCapital(value: boolean): void { this.noShareCapital = value; this.load(); }

  startPreparation(): void {
    this.justification = '';
    this.draftKey = crypto.randomUUID();
    this.saveError = null;
    this.preparing = true;
  }

  submit(form: NgForm): void {
    if (form.invalid || this.saving || !this.view) {
      form.control.markAllAsTouched();
      return;
    }
    this.saving = true;
    this.saveError = null;
    this.api.prepareBeneficialOwners(this.clientId, {
      justification: this.justification.trim(), expectedVersion: this.view.latestVersion,
      expectedFingerprint: this.view.preview.fingerprint, idempotencyKey: this.draftKey, noShareCapitalDeclared: this.noShareCapital
    }).pipe(finalize(() => { this.saving = false; this.cdr.markForCheck(); })).subscribe({
      next: () => {
        this.preparing = false;
        this.toast.success('Determinación enviada a revisión. Otra persona debe aprobarla.');
        this.load();
      },
      error: (error) => { this.saveError = error; }
    });
  }

  review(action: 'APPROVE' | 'REJECT'): void {
    const pending = this.view?.pending;
    if (!pending || this.reviewing) return;
    if (action === 'REJECT' && this.rejectNotes.trim().length < 3) {
      this.reviewError = { error: { message: 'Explica por qué se rechaza la determinación.' } };
      return;
    }
    this.reviewing = true;
    this.reviewError = null;
    this.api.reviewBeneficialOwners(this.clientId, pending.id, { action, notes: this.rejectNotes.trim() || undefined })
      .pipe(finalize(() => { this.reviewing = false; this.cdr.markForCheck(); })).subscribe({
        next: () => {
          this.rejectNotes = '';
          this.toast.success(action === 'APPROVE' ? 'Determinación aprobada.' : 'Determinación rechazada.');
          this.load();
        },
        error: (error) => { this.reviewError = error; }
      });
  }
}

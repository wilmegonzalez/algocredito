import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, Input, inject, type OnChanges } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule, NgForm } from '@angular/forms';
import { finalize, forkJoin } from 'rxjs';
import { ToastService } from '../../../core/toast.service';
import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { CustomersApiService } from '../data-access/customers-api.service';
import { ACT_LABELS, POWER_EFFECT_LABELS, RELATIONSHIP_TYPE_LABELS } from '../domain/company-structure.labels';
import type {
  CompanyDocument, CompanyRelationship, RepresentationAct, RepresentationCheck, RepresentationPower
} from '../models/customers.models';

interface PowerDraft {
  relationshipId: string;
  acts: Record<RepresentationAct, boolean>;
  limits: string;
  signatureMode: 'INDIVIDUAL' | 'JOINT';
  requiredSignatures: number;
  validFrom: string;
  validUntil: string;
  documentId: string;
}

const ACTS = Object.keys(ACT_LABELS) as RepresentationAct[];
const emptyDraft = (): PowerDraft => ({
  relationshipId: '', acts: Object.fromEntries(ACTS.map((act) => [act, false])) as Record<RepresentationAct, boolean>,
  limits: '', signatureMode: 'INDIVIDUAL', requiredSignatures: 1, validFrom: '', validUntil: '', documentId: ''
});

/**
 * K2 — poderes de representación de un cliente empresa. Cada poder respalda a un representante con
 * un documento del expediente, lo prepara una persona y lo aprueba otra. Su estado efectivo (vigente,
 * vencido, sin relación…) lo decide el backend en la fecha de la empresa; aquí solo se explica.
 */
@Component({
  selector: 'app-client-representation-powers',
  standalone: true,
  imports: [CommonModule, FormsModule, ApiErrorComponent, StatusBadgeComponent],
  templateUrl: './client-representation-powers.component.html',
  styleUrl: './client-company-structure.component.scss'
})
export class ClientRepresentationPowersComponent implements OnChanges {
  @Input({ required: true }) clientId = '';
  @Input() readOnly = false;

  private readonly api = inject(CustomersApiService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);

  readonly acts = ACTS;
  readonly actLabels = ACT_LABELS;
  readonly effectLabels = POWER_EFFECT_LABELS;
  readonly typeLabels = RELATIONSHIP_TYPE_LABELS;

  powers: RepresentationPower[] = [];
  representatives: CompanyRelationship[] = [];
  documents: CompanyDocument[] = [];
  canManageStructure = false;
  loading = false;
  error = '';

  preparing = false;
  draft = emptyDraft();
  private draftKey = crypto.randomUUID();
  saving = false;
  saveError: unknown = null;

  decision: { powerId: string; kind: 'REJECT' | 'REVOKE' } | null = null;
  decisionNotes = '';
  decisionError: unknown = null;
  busyId: string | null = null;

  checkAct: RepresentationAct = 'LOAN_REQUEST';
  check: RepresentationCheck | null = null;
  checking = false;

  ngOnChanges(): void {
    if (this.clientId) this.load();
  }

  get canManage(): boolean { return this.canManageStructure && !this.readOnly; }
  get expiringSoon(): RepresentationPower[] { return this.powers.filter((p) => p.expiresSoon); }
  get selectedActs(): RepresentationAct[] { return this.acts.filter((act) => this.draft.acts[act]); }

  load(): void {
    this.loading = true;
    this.error = '';
    forkJoin({
      powers: this.api.representationPowers(this.clientId),
      structure: this.api.companyStructure(this.clientId),
      documents: this.api.companyDocuments(this.clientId)
    }).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => { this.loading = false; this.cdr.markForCheck(); })
    ).subscribe({
      next: ({ powers, structure, documents }) => {
        this.powers = powers.items;
        this.canManageStructure = powers.canManage;
        this.representatives = structure.relationships.filter((r) => r.status === 'ACTIVE' && r.holderEntityId === null
          && (r.type === 'LEGAL_REPRESENTATIVE' || r.type === 'ATTORNEY_IN_FACT'));
        this.documents = documents.items;
        this.runCheck();
      },
      error: () => { this.error = 'No pudimos cargar los poderes de representación.'; }
    });
  }

  runCheck(): void {
    this.checking = true;
    this.api.representationCheck(this.clientId, this.checkAct).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => { this.checking = false; this.cdr.markForCheck(); })
    ).subscribe({ next: (check) => { this.check = check; }, error: () => { this.check = null; } });
  }

  startPreparation(): void {
    this.draft = emptyDraft();
    this.draft.relationshipId = this.representatives[0]?.id ?? '';
    this.draft.documentId = this.documents.find((d) => d.category === 'POWER_OF_ATTORNEY')?.id ?? '';
    this.draftKey = crypto.randomUUID();
    this.saveError = null;
    this.preparing = true;
  }

  signatureModeChanged(): void {
    this.draft.requiredSignatures = this.draft.signatureMode === 'INDIVIDUAL' ? 1 : Math.max(2, this.draft.requiredSignatures);
  }

  submit(form: NgForm): void {
    if (form.invalid || !this.selectedActs.length || this.saving) {
      form.control.markAllAsTouched();
      return;
    }
    this.saving = true;
    this.saveError = null;
    const d = this.draft;
    this.api.prepareRepresentationPower(this.clientId, {
      relationshipId: d.relationshipId, acts: this.selectedActs, limits: d.limits || undefined,
      signatureMode: d.signatureMode, requiredSignatures: Number(d.requiredSignatures), validFrom: d.validFrom,
      validUntil: d.validUntil || undefined, documentId: d.documentId, idempotencyKey: this.draftKey
    }).pipe(finalize(() => { this.saving = false; this.cdr.markForCheck(); })).subscribe({
      next: () => {
        this.preparing = false;
        this.toast.success('Poder enviado a revisión. Otra persona debe aprobarlo.');
        this.load();
      },
      error: (error) => { this.saveError = error; }
    });
  }

  approve(power: RepresentationPower): void {
    this.busyId = power.id;
    this.api.reviewRepresentationPower(this.clientId, power.id, { action: 'APPROVE' })
      .pipe(finalize(() => { this.busyId = null; this.cdr.markForCheck(); })).subscribe({
        next: () => { this.toast.success('Poder aprobado.'); this.load(); },
        error: (error) => { this.decision = { powerId: power.id, kind: 'REJECT' }; this.decisionError = error; }
      });
  }

  startDecision(power: RepresentationPower, kind: 'REJECT' | 'REVOKE'): void {
    this.decision = { powerId: power.id, kind };
    this.decisionNotes = '';
    this.decisionError = null;
  }

  confirmDecision(): void {
    if (!this.decision) return;
    const notes = this.decisionNotes.trim();
    if (notes.length < 3) {
      this.decisionError = { error: { message: 'Explica el motivo.' } };
      return;
    }
    const { powerId, kind } = this.decision;
    const request = kind === 'REJECT'
      ? this.api.reviewRepresentationPower(this.clientId, powerId, { action: 'REJECT', notes })
      : this.api.revokeRepresentationPower(this.clientId, powerId, notes);
    this.busyId = powerId;
    request.pipe(finalize(() => { this.busyId = null; this.cdr.markForCheck(); })).subscribe({
      next: () => {
        this.decision = null;
        this.toast.success(kind === 'REJECT' ? 'Poder rechazado.' : 'Poder revocado.');
        this.load();
      },
      error: (error) => { this.decisionError = error; }
    });
  }

  actsText(power: RepresentationPower): string {
    return power.acts.map((act) => this.actLabels[act]).join(', ');
  }

  signatureText(power: Pick<RepresentationPower, 'signatureMode' | 'requiredSignatures'>): string {
    return power.signatureMode === 'INDIVIDUAL' ? 'Firma individual' : `Firma conjunta de ${power.requiredSignatures}`;
  }
}

import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, EventEmitter, Input, Output, inject, type OnChanges } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule, NgForm } from '@angular/forms';
import { finalize } from 'rxjs';
import { ToastService } from '../../../core/toast.service';
import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { CustomersApiService } from '../data-access/customers-api.service';
import {
  OWNERSHIP_TYPES, PARTY_KIND_LABELS, RELATIONSHIP_TYPE_HINTS, RELATIONSHIP_TYPE_LABELS
} from '../domain/company-structure.labels';
import type {
  CompanyDocument, CompanyPartyLookup, CompanyRelationship, CompanyRelationshipInput, CompanyRelationshipType,
  CompanyStructureView, RelatedEntityInput, RelatedPersonInput
} from '../models/customers.models';

/** Un nodo del árbol de propiedad: la empresa o una entidad de su cadena, con sus socios. */
export interface OwnershipNode {
  relationship: CompanyRelationship;
  children: OwnershipNode[];
}

/** Construye el árbol de propiedad vigente a partir de las relaciones; no calcula porcentajes. */
export function ownershipTree(relationships: CompanyRelationship[]): OwnershipNode[] {
  const active = relationships.filter((r) => r.status === 'ACTIVE' && OWNERSHIP_TYPES.includes(r.type));
  const build = (holder: string | null, seen: Set<string>): OwnershipNode[] => active
    .filter((r) => r.holderEntityId === holder)
    .map((relationship) => {
      const entityId = relationship.counterpart.kind === 'RELATED_ENTITY' ? relationship.counterpart.id : null;
      const children = entityId && !seen.has(entityId) ? build(entityId, new Set([...seen, entityId])) : [];
      return { relationship, children };
    });
  return build(null, new Set());
}

type CounterpartMode = 'CLIENT' | 'PERSON' | 'ENTITY';

interface RelationshipDraft {
  type: CompanyRelationshipType;
  holderEntityId: string;
  mode: CounterpartMode;
  documentType: RelatedPersonInput['documentType'];
  country: string;
  number: string;
  ownershipPercent: string;
  controlBasis: string;
  positionTitle: string;
  managementRank: number | null;
  validFrom: string;
  validUntil: string;
  evidenceDocumentId: string;
  notes: string;
  person: RelatedPersonInput;
  entity: RelatedEntityInput;
}

const emptyDraft = (): RelationshipDraft => ({
  type: 'SHAREHOLDER', holderEntityId: '', mode: 'PERSON', documentType: 'CEDULA', country: 'DO', number: '',
  ownershipPercent: '', controlBasis: '', positionTitle: '', managementRank: null, validFrom: '', validUntil: '',
  evidenceDocumentId: '', notes: '',
  person: { fullName: '', documentType: 'CEDULA', documentNumber: '', documentCountry: 'DO', nationality: 'DO', taxId: '', taxResidenceCountry: '', address: '' },
  entity: { legalName: '', taxId: '', taxCountry: 'DO', address: '' }
});

/**
 * K2 — estructura societaria de un cliente empresa: árbol de propiedad, representación, gerencia y
 * control. Antes de registrar a alguien se busca por documento: si ya es cliente o ya está
 * registrado, se reutiliza. Una relación no se edita: se termina y se declara otra.
 */
@Component({
  selector: 'app-client-company-structure',
  standalone: true,
  imports: [CommonModule, FormsModule, ApiErrorComponent],
  templateUrl: './client-company-structure.component.html',
  styleUrl: './client-company-structure.component.scss'
})
export class ClientCompanyStructureComponent implements OnChanges {
  @Input({ required: true }) clientId = '';
  @Input() readOnly = false;
  /** Avisa a quien contiene el componente: la estructura cambió (beneficiarios, poderes). */
  @Output() readonly changed = new EventEmitter<void>();

  private readonly api = inject(CustomersApiService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);

  readonly typeLabels = RELATIONSHIP_TYPE_LABELS;
  readonly typeHints = RELATIONSHIP_TYPE_HINTS;
  readonly kindLabels = PARTY_KIND_LABELS;
  readonly types = Object.keys(RELATIONSHIP_TYPE_LABELS) as CompanyRelationshipType[];

  view: CompanyStructureView | null = null;
  documents: CompanyDocument[] = [];
  tree: OwnershipNode[] = [];
  roles: CompanyRelationship[] = [];
  ended: CompanyRelationship[] = [];
  loading = false;
  error = '';

  adding = false;
  draft = emptyDraft();
  private draftKey = crypto.randomUUID();
  lookup: CompanyPartyLookup | null = null;
  lookingUp = false;
  /** Lo elegido tras la búsqueda: un cliente, un registro existente o uno nuevo. */
  choice: 'CLIENT' | 'CLIENT_ELSEWHERE' | 'RELATED' | 'NEW' | null = null;
  saving = false;
  saveError: unknown = null;

  endingId: string | null = null;
  endReason = '';
  endError: unknown = null;

  ngOnChanges(): void {
    if (this.clientId) this.load();
  }

  get canManage(): boolean { return !!this.view?.canManage && !this.readOnly; }
  get isOwnership(): boolean { return OWNERSHIP_TYPES.includes(this.draft.type); }
  get naturalOnly(): boolean { return !this.isOwnership; }
  get entities(): CompanyRelationship[] {
    return (this.view?.relationships ?? []).filter((r) => r.status === 'ACTIVE' && r.counterpart.kind === 'RELATED_ENTITY');
  }
  get declaredPercent(): string {
    const direct = this.tree.reduce((sum, node) => sum + Number(node.relationship.ownershipPercent ?? 0), 0);
    return direct.toLocaleString('es-DO', { maximumFractionDigits: 6 });
  }

  load(): void {
    this.loading = true;
    this.error = '';
    this.api.companyStructure(this.clientId).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => { this.loading = false; this.cdr.markForCheck(); })
    ).subscribe({
      next: (view) => {
        this.view = view;
        this.tree = ownershipTree(view.relationships);
        this.roles = view.relationships.filter((r) => r.status === 'ACTIVE' && !OWNERSHIP_TYPES.includes(r.type));
        this.ended = view.relationships.filter((r) => r.status === 'ENDED');
      },
      error: () => { this.error = 'No pudimos cargar la estructura societaria.'; }
    });
    this.api.companyDocuments(this.clientId).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: ({ items }) => { this.documents = items; this.cdr.markForCheck(); },
      error: () => undefined
    });
  }

  startAdding(holderEntityId = ''): void {
    this.draft = { ...emptyDraft(), holderEntityId };
    this.draftKey = crypto.randomUUID();
    this.lookup = null;
    this.choice = null;
    this.saveError = null;
    this.adding = true;
  }

  typeChanged(): void {
    if (this.naturalOnly && this.draft.mode === 'ENTITY') this.draft.mode = 'PERSON';
    if (!this.isOwnership) this.draft.holderEntityId = '';
    if (this.draft.mode === 'ENTITY') this.draft.country = 'DO';
  }

  modeChanged(): void {
    this.lookup = null;
    this.choice = null;
    this.draft.number = '';
  }

  /** Busca primero entre clientes y registros existentes, para no duplicar identidades. */
  search(): void {
    const number = this.draft.number.trim();
    if (number.length < 4 || this.lookingUp) return;
    this.lookingUp = true;
    this.saveError = null;
    const entity = this.draft.mode === 'ENTITY';
    this.api.companyPartyLookup(this.clientId, {
      kind: entity ? 'ENTITY' : 'PERSON',
      ...(entity ? {} : { documentType: this.draft.documentType }),
      country: this.draft.country.trim().toUpperCase(),
      number
    }).pipe(finalize(() => { this.lookingUp = false; this.cdr.markForCheck(); })).subscribe({
      next: (lookup) => {
        this.lookup = lookup;
        this.choice = lookup.client ? 'CLIENT' : lookup.clientElsewhere ? 'CLIENT_ELSEWHERE' : lookup.related ? 'RELATED' : 'NEW';
        if (this.choice === 'NEW') {
          this.draft.person = { ...this.draft.person, documentType: this.draft.documentType, documentNumber: number,
            documentCountry: this.draft.country.trim().toUpperCase() };
          this.draft.entity = { ...this.draft.entity, taxId: number, taxCountry: this.draft.country.trim().toUpperCase() };
        }
      },
      error: (error) => { this.saveError = error; }
    });
  }

  /** El cliente encontrado no sirve para representar o gerenciar si es una empresa. */
  get clientMatchUsable(): boolean {
    const client = this.lookup?.client;
    return !!client && (this.isOwnership || client.partyType === 'PERSON');
  }

  private counterpart(): CompanyRelationshipInput['counterpart'] | null {
    if (this.choice === 'CLIENT' && this.lookup?.client) return { kind: 'CLIENT', clientId: this.lookup.client.id };
    const entity = this.draft.mode === 'ENTITY';
    // K3: cliente de otra sucursal: se relaciona por su documento, sin conocer su expediente.
    if (this.choice === 'CLIENT_ELSEWHERE') {
      const documentType = entity ? 'RNC' : this.draft.documentType === 'PASSPORT' ? 'PASSPORT' : 'CEDULA';
      return { kind: 'CLIENT_BY_DOCUMENT', documentType, country: this.draft.country.trim().toUpperCase(), number: this.draft.number.trim() };
    }
    if (this.choice === 'RELATED' && this.lookup?.related) {
      return entity ? { kind: 'ENTITY', entityId: this.lookup.related.id } : { kind: 'PERSON', personId: this.lookup.related.id };
    }
    if (this.choice === 'NEW') {
      const clean = <T extends object>(value: T) => Object.fromEntries(
        Object.entries(value).filter(([, v]) => v !== '' && v !== null)) as T;
      return entity ? { kind: 'ENTITY', entity: clean(this.draft.entity) } : { kind: 'PERSON', person: clean(this.draft.person) };
    }
    return null;
  }

  submit(form: NgForm): void {
    const counterpart = this.counterpart();
    if (form.invalid || !counterpart || this.saving) {
      form.control.markAllAsTouched();
      return;
    }
    const d = this.draft;
    const body: CompanyRelationshipInput = {
      type: d.type,
      holderEntityId: this.isOwnership && d.holderEntityId ? d.holderEntityId : null,
      counterpart,
      ownershipPercent: this.isOwnership ? d.ownershipPercent.trim().replace(',', '.') : null,
      controlBasis: d.type === 'CONTROLLER_OTHER_MEANS' ? d.controlBasis : undefined,
      positionTitle: d.positionTitle || undefined,
      managementRank: d.type === 'SENIOR_MANAGER' || d.type === 'DIRECTOR' ? d.managementRank : null,
      validFrom: d.validFrom || undefined,
      validUntil: d.validUntil || undefined,
      evidenceDocumentId: d.evidenceDocumentId || null,
      notes: d.notes || undefined,
      idempotencyKey: this.draftKey
    };
    this.saving = true;
    this.saveError = null;
    this.api.addCompanyRelationship(this.clientId, body).pipe(finalize(() => { this.saving = false; this.cdr.markForCheck(); })).subscribe({
      next: () => {
        this.adding = false;
        this.toast.success('Relación registrada.');
        this.load();
        this.changed.emit();
      },
      error: (error) => { this.saveError = error; }
    });
  }

  startEnding(relationship: CompanyRelationship): void {
    this.endingId = relationship.id;
    this.endReason = '';
    this.endError = null;
  }

  confirmEnd(): void {
    if (!this.endingId || this.endReason.trim().length < 3) {
      this.endError = { error: { message: 'Explica por qué termina la relación.' } };
      return;
    }
    this.api.endCompanyRelationship(this.clientId, this.endingId, this.endReason.trim()).subscribe({
      next: (result) => {
        this.endingId = null;
        const extra = [result.endedRelationships > 1 ? `${result.endedRelationships - 1} relaciones de su cadena` : '',
          result.revokedPowers ? `${result.revokedPowers} poder(es) revocado(s)` : ''].filter(Boolean).join(' y ');
        this.toast.success(extra ? `Relación terminada; también: ${extra}.` : 'Relación terminada.');
        this.load();
        this.changed.emit();
      },
      error: (error) => { this.endError = error; this.cdr.markForCheck(); }
    });
  }

  typeLabel(type: CompanyRelationshipType): string { return this.typeLabels[type] ?? type; }

  describe(relationship: CompanyRelationship): string {
    const parts = [this.kindLabels[relationship.counterpart.kind]];
    const doc = relationship.counterpart.document;
    if (doc.number) parts.push(`${doc.type === 'TAX_ID' ? 'Id. tributaria' : doc.type ?? 'Documento'} ${doc.number}${doc.country ? ` (${doc.country})` : ''}`);
    return parts.join(' · ');
  }

  validity(relationship: CompanyRelationship): string {
    if (!relationship.validFrom && !relationship.validUntil) return 'Sin vigencia declarada';
    return `${relationship.validFrom ?? '…'} – ${relationship.validUntil ?? 'sin fecha de fin'}`;
  }
}

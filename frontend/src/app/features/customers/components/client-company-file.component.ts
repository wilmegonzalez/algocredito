import { COMPANY_DOCUMENT_CATEGORY_LABELS } from '../../../shared/format/company-document-labels';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, Input, inject, type OnChanges } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule, NgForm } from '@angular/forms';
import { finalize } from 'rxjs';
import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { ToastService } from '../../../core/toast.service';
import { CustomersApiService } from '../data-access/customers-api.service';
import type {
  CompanyDocument, CompanyDocumentCategory, CompanyProfileInput, CompanyProfileVersion, CompanyProfileView
} from '../models/customers.models';

const STATUS_LABELS: Record<CompanyProfileVersion['status'], string> = {
  PENDING_REVIEW: 'Pendiente de revisión',
  APPROVED: 'Vigente',
  REJECTED: 'Rechazada',
  SUPERSEDED: 'Sustituida'
};

export function emptyCompanyProfile(): CompanyProfileInput {
  return {
    legalForm: '', incorporationDate: '', incorporationCountry: 'DO', commercialRegistryNumber: '',
    commercialRegistryValidUntil: '', economicActivity: '', fiscalAddress: '', mainOfficeAddress: '',
    relationshipPurpose: '', beneficialOwnersReportedOn: ''
  };
}

/**
 * K1 — expediente societario de un cliente empresa (Cliente 360°).
 *
 * El perfil se prepara como una versión nueva y lo aprueba otra persona: la
 * pantalla lo explica, pero quien decide es el backend. Los documentos
 * reutilizan el almacenamiento privado (antivirus y huella) y no se borran.
 */
@Component({
  selector: 'app-client-company-file',
  standalone: true,
  imports: [CommonModule, FormsModule, ApiErrorComponent],
  templateUrl: './client-company-file.component.html',
  styleUrl: './client-company-file.component.scss'
})
export class ClientCompanyFileComponent implements OnChanges {
  @Input({ required: true }) clientId = '';
  @Input() readOnly = false;

  private readonly api = inject(CustomersApiService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);

  readonly categoryLabels = COMPANY_DOCUMENT_CATEGORY_LABELS;
  readonly categories = Object.keys(COMPANY_DOCUMENT_CATEGORY_LABELS) as CompanyDocumentCategory[];

  profile: CompanyProfileView | null = null;
  documents: CompanyDocument[] = [];
  canUpload = false;
  loading = false;
  error = '';

  preparing = false;
  draft: CompanyProfileInput = emptyCompanyProfile();
  private draftKey = crypto.randomUUID();
  saving = false;
  saveError = '';

  rejectNotes = '';
  reviewing = false;
  reviewError = '';

  file: File | null = null;
  documentTitle = '';
  documentCategory: CompanyDocumentCategory = 'INCORPORATION';
  private uploadKey = crypto.randomUUID();
  uploading = false;
  uploadError = '';

  ngOnChanges(): void {
    if (this.clientId) this.load();
  }

  statusLabel(status: CompanyProfileVersion['status']): string {
    return STATUS_LABELS[status] ?? status;
  }

  load(): void {
    this.loading = true;
    this.error = '';
    this.api.companyProfile(this.clientId).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (profile) => { this.profile = profile; this.cdr.markForCheck(); },
      error: () => { this.error = 'No pudimos cargar el perfil societario.'; this.cdr.markForCheck(); }
    });
    this.api.companyDocuments(this.clientId).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => { this.loading = false; this.cdr.markForCheck(); })
    ).subscribe({
      next: ({ items, canUpload }) => { this.documents = items; this.canUpload = canUpload && !this.readOnly; },
      error: () => { this.error = 'No pudimos cargar los documentos societarios.'; }
    });
  }

  startPreparation(): void {
    const base = this.profile?.current;
    // Una versión nueva parte de la vigente: lo que no se cambia no se pierde.
    this.draft = base ? {
      legalForm: base.legalForm, incorporationDate: base.incorporationDate ?? '',
      incorporationCountry: base.incorporationCountry, commercialRegistryNumber: base.commercialRegistryNumber ?? '',
      commercialRegistryValidUntil: base.commercialRegistryValidUntil ?? '', economicActivity: base.economicActivity,
      fiscalAddress: base.fiscalAddress, mainOfficeAddress: base.mainOfficeAddress ?? '',
      relationshipPurpose: base.relationshipPurpose, beneficialOwnersReportedOn: base.beneficialOwnersReportedOn ?? ''
    } : emptyCompanyProfile();
    this.draftKey = crypto.randomUUID();
    this.saveError = '';
    this.preparing = true;
  }

  submitProfile(form: NgForm): void {
    if (form.invalid || this.saving || !this.profile) {
      form.control.markAllAsTouched();
      return;
    }
    this.saving = true;
    this.saveError = '';
    this.api.prepareCompanyProfile(this.clientId, {
      ...this.draft, expectedVersion: this.profile.latestVersion, idempotencyKey: this.draftKey
    }).pipe(finalize(() => { this.saving = false; this.cdr.markForCheck(); })).subscribe({
      next: () => {
        this.preparing = false;
        this.toast.success('Versión enviada a revisión. Otra persona debe aprobarla.');
        this.load();
      },
      error: (error) => { this.saveError = error?.error?.message ?? 'No pudimos guardar la versión.'; }
    });
  }

  review(action: 'APPROVE' | 'REJECT'): void {
    const pending = this.profile?.pending;
    if (!pending || this.reviewing) return;
    if (action === 'REJECT' && this.rejectNotes.trim().length < 3) {
      this.reviewError = 'Explica por qué se rechaza la versión.';
      return;
    }
    this.reviewing = true;
    this.reviewError = '';
    this.api.reviewCompanyProfile(this.clientId, pending.id, {
      action, ...(action === 'REJECT' ? { notes: this.rejectNotes.trim() } : {})
    }).pipe(finalize(() => { this.reviewing = false; this.cdr.markForCheck(); })).subscribe({
      next: () => {
        this.rejectNotes = '';
        this.toast.success(action === 'APPROVE' ? 'Perfil societario aprobado.' : 'Versión rechazada.');
        this.load();
      },
      error: (error) => { this.reviewError = error?.error?.message ?? 'No pudimos registrar la decisión.'; }
    });
  }

  selectFile(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.file = input.files?.[0] ?? null;
    this.uploadKey = crypto.randomUUID();
    this.uploadError = '';
  }

  upload(): void {
    if (!this.file || this.uploading || this.documentTitle.trim().length < 3) {
      this.uploadError = 'Elige un archivo PDF, PNG o JPEG y escribe un título.';
      return;
    }
    this.uploading = true;
    this.uploadError = '';
    this.api.uploadCompanyDocument(this.clientId, this.file, {
      title: this.documentTitle.trim(), category: this.documentCategory, idempotencyKey: this.uploadKey
    }).pipe(finalize(() => { this.uploading = false; this.cdr.markForCheck(); })).subscribe({
      next: () => {
        this.file = null;
        this.documentTitle = '';
        this.uploadKey = crypto.randomUUID();
        this.toast.success('Documento agregado al expediente.');
        this.load();
      },
      error: (error) => { this.uploadError = error?.error?.message ?? 'No pudimos guardar el documento.'; }
    });
  }

  open(document: CompanyDocument, download = false): void {
    this.api.companyDocumentContent(this.clientId, document.id, download).subscribe({
      next: (blob) => {
        const url = URL.createObjectURL(blob);
        if (download) {
          const link = globalThis.document.createElement('a');
          link.href = url;
          link.download = document.fileName;
          link.click();
        } else {
          globalThis.open(url, '_blank', 'noopener');
        }
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      },
      error: (error) => { this.toast.error(error?.error?.message ?? 'No pudimos abrir el documento.'); }
    });
  }
}

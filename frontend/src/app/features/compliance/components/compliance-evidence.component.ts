import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, Input, OnChanges, inject, output } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { LucideFileText as FileText, LucidePaperclip as Paperclip, LucideDownload as Download } from '@lucide/angular';
import { FORMAT_PIPES } from '../../../shared/format/format.pipes';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { ComplianceApiService, type EvidenceTarget } from '../data-access/compliance-api.service';
import type { EvidenceItem } from '../domain/compliance.models';

/**
 * Evidencias de un registro de cumplimiento. Reutiliza el almacenamiento
 * privado existente: PDF sin contenido activo, PNG o JPEG, con su huella.
 * Las evidencias se conservan; no hay acción para borrarlas.
 */
@Component({
  selector: 'app-compliance-evidence',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, IconComponent, ...FORMAT_PIPES],
  template: `
    <section class="evidence" [class.evidence-compact]="compact" [attr.aria-label]="'Evidencias de ' + label">
      @if (!compact) {
        <header class="evidence-head">
          <h4><lucide-icon [img]="icons.Paperclip" [size]="15" /> Evidencias</h4>
          <span class="muted">{{ items.length }} {{ items.length === 1 ? 'archivo' : 'archivos' }}</span>
        </header>
      }
      @if (error) { <p class="form-error" role="alert">{{ error }}</p> }
      @if (items.length) {
        <ul class="evidence-list">
          @for (item of items; track item.id) {
            <li>
              <lucide-icon [img]="icons.FileText" [size]="15" />
              <span class="evidence-title">
                <strong>{{ item.title }}</strong>
                <small>{{ item.fileName }} · {{ item.uploadedByName }} · {{ item.createdAt | appDate:'dateTime' }}</small>
                <small class="mono" [title]="item.sha256">SHA-256 {{ item.sha256.slice(0, 12) }}…</small>
              </span>
              <button class="button ghost small" type="button" (click)="open(item, false)">Ver</button>
              <button class="button ghost small" type="button" (click)="open(item, true)" [attr.aria-label]="'Descargar ' + item.title">
                <lucide-icon [img]="icons.Download" [size]="14" />
              </button>
            </li>
          }
        </ul>
      } @else if (!loading) {
        <p class="muted">Sin evidencias adjuntas.</p>
      }
      @if (canUpload && !readOnly) {
        <form class="evidence-upload" (ngSubmit)="upload(fileInput)">
          <label>Descripción
            <input name="title" [(ngModel)]="title" required minlength="3" maxlength="180" placeholder="Acta de designación, resolución…">
          </label>
          <label class="evidence-file">
            <span>Archivo (PDF, PNG o JPEG)</span>
            <span class="evidence-file-control">
              <input #fileInput class="visually-hidden" [disabled]="busy" aria-label="Seleccionar archivo PDF, PNG o JPEG"
                name="file" type="file" accept="application/pdf,image/png,image/jpeg" (change)="pick($event)">
              <span class="button secondary small" aria-hidden="true">Seleccionar archivo</span>
              <small aria-live="polite">{{ file?.name || 'Sin archivo seleccionado' }}</small>
            </span>
          </label>
          <button class="button secondary small" type="submit" [disabled]="busy || !file || title.trim().length < 3">
            {{ busy ? 'Adjuntando…' : 'Adjuntar evidencia' }}
          </button>
        </form>
      }
    </section>
  `,
  styles: [`
    .evidence { display: grid; gap: .5rem; border-top: 1px solid var(--border); padding-top: .75rem; }
    .evidence-head { display: flex; align-items: center; justify-content: space-between; gap: .5rem; }
    .evidence-head h4 { display: flex; align-items: center; gap: .35rem; margin: 0; font-size: .9rem; }
    .evidence-list { list-style: none; margin: 0; padding: 0; display: grid; gap: .35rem; }
    .evidence-list li { display: flex; align-items: center; gap: .5rem; min-width: 0; }
    .evidence-title { display: grid; flex: 1; min-width: 0; }
    .evidence-title small { color: var(--text-muted); overflow-wrap: anywhere; }
    .mono { font-family: var(--font-mono, ui-monospace, monospace); }
    .evidence-compact { border-top: 0; padding-top: .35rem; }
    .evidence-upload { display: flex; flex-wrap: wrap; gap: .75rem; align-items: end; }
    .evidence-upload > label { display: grid; flex: 1 1 14rem; gap: .3rem; min-width: 0; }
    .evidence-upload > label > input { width: 100%; }
    .evidence-file-control { display: flex; flex-wrap: wrap; align-items: center; gap: .35rem .5rem; }
    .evidence-file-control small { min-width: 0; overflow-wrap: anywhere; color: var(--text-neutral-muted); }
    .evidence-file-control:focus-within .button { outline: 2px solid var(--text-accent-strong); outline-offset: 2px; }
    .evidence-upload > button { flex: 0 0 auto; }
  `]
})
export class ComplianceEvidenceComponent implements OnChanges {
  private readonly api = inject(ComplianceApiService);
  private readonly files = inject(BrowserFileService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);

  @Input({ required: true }) target!: EvidenceTarget;
  @Input({ required: true }) targetId!: string;
  @Input() label = 'el registro';
  @Input() readOnly = false;
  @Input() compact = false;

  readonly activityRecorded = output<void>();

  readonly icons = { FileText, Paperclip, Download };
  items: EvidenceItem[] = [];
  canUpload = false;
  loading = false;
  busy = false;
  error = '';
  title = '';
  file: File | null = null;
  private key = crypto.randomUUID();

  ngOnChanges(): void { this.load(); }

  load(): void {
    this.loading = true;
    this.api.evidence(this.target, this.targetId).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (result) => { this.items = result.items; this.canUpload = result.canUpload; this.loading = false; this.cdr.markForCheck(); },
      error: (error) => { this.error = apiErrorMessage(error, 'No se pudieron consultar las evidencias.'); this.loading = false; this.cdr.markForCheck(); }
    });
  }

  pick(event: Event): void {
    this.file = (event.target as HTMLInputElement).files?.[0] ?? null;
  }

  upload(input: HTMLInputElement): void {
    if (!this.file || this.busy) return;
    this.busy = true;
    this.error = '';
    this.api.uploadEvidence(this.target, this.targetId, this.file, this.title.trim(), this.key).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        input.value = '';
        this.busy = false; this.title = ''; this.file = null; this.key = crypto.randomUUID();
        this.load();
        this.activityRecorded.emit();
      },
      error: (error) => { this.busy = false; this.error = apiErrorMessage(error, 'No se pudo adjuntar la evidencia.'); this.cdr.markForCheck(); }
    });
  }

  open(item: EvidenceItem, download: boolean): void {
    this.api.evidenceContent(this.target, this.targetId, item.id, download).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (blob) => {
        this.activityRecorded.emit();
        if (download) this.files.download(blob, item.fileName);
        else this.files.open(blob);
      },
      error: (error) => { this.error = apiErrorMessage(error, 'No se pudo abrir la evidencia.'); this.cdr.markForCheck(); }
    });
  }
}

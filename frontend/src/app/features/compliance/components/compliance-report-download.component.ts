import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize } from 'rxjs';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { ApiClient } from '../../../core/http/api-client';
import { SessionService } from '../../../core/session.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { blobErrorBody } from '../../../shared/utils/blob-error';

@Component({
  selector: 'app-compliance-report-download',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (session.hasRolePermission(permission())) {
      <div class="report-actions" role="group" [attr.aria-label]="label()">
        @for (format of formats; track format.value) {
          <button type="button" class="button secondary small" [disabled]="busy() || disabled()"
            (click)="download(format.value)">{{ format.label }}</button>
        }
      </div>
      @if (error(); as message) { <p role="alert" class="notice error">{{ message }}</p> }
    }
  `,
  styles: [`.report-actions { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; }`]
})
export class ComplianceReportDownloadComponent extends ApiClient {
  readonly endpoint = input.required<string>();
  readonly payload = input<Record<string, unknown>>({});
  readonly permission = input('reports.export');
  readonly label = input('Descargar reporte interno de Cumplimiento');
  readonly disabled = input(false);

  readonly session = inject(SessionService);
  private readonly branch = inject(BranchSelectionService);
  private readonly destroy = inject(DestroyRef);
  private readonly files = inject(BrowserFileService);

  readonly formats = [{ value: 'pdf', label: 'PDF' }, { value: 'xlsx', label: 'Excel' }, { value: 'csv', label: 'CSV' }] as const;
  readonly busy = signal(false);
  readonly error = signal('');

  private scope() {
    const current = this.session.session();
    return JSON.stringify([current?.membershipId, current?.currentSessionId, this.branch.selected(), this.endpoint(), this.payload()]);
  }

  download(format: 'pdf' | 'xlsx' | 'csv') {
    if (this.busy() || this.disabled() || !this.session.hasRolePermission(this.permission())) return;
    const scope = this.scope();
    this.busy.set(true);
    this.error.set('');
    this.http.post(`${this.base}${this.endpoint()}`, this.payload(), { params: { format }, responseType: 'blob' })
      .pipe(takeUntilDestroyed(this.destroy), finalize(() => this.busy.set(false)))
      .subscribe({
        next: blob => {
          if (!this.destroy.destroyed && scope === this.scope()) this.files.download(blob, `cumplimiento-interno.${format}`);
        },
        error: async (error: unknown) => {
          const body = await blobErrorBody(error);
          if (!this.destroy.destroyed && scope === this.scope()) {
            this.error.set(body?.message ?? 'No se pudo descargar el expediente autorizado.');
          }
        }
      });
  }
}

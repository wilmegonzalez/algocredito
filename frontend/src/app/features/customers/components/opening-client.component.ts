import { ChangeDetectorRef, Component, DestroyRef, EventEmitter, Output, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NgForm } from '@angular/forms';
import { finalize } from 'rxjs';
import { UnsavedChangesService } from '../../../shared/services/unsaved-changes.service';
import { SessionService } from '../../../core/session.service';
import { CustomersApiService } from '../data-access/customers-api.service';
import { ClientFormDialogComponent } from '../components/client-form-dialog.component';
import { createEmptyClientForm, createClientPayload, normalizeClientDocumentFields, clientSaveErrorMessage } from '../domain/clients-page.logic';
import type { Client } from '../models/customers.models';

/** Adapts the existing customer form; customer review and permissions remain unchanged. */
@Component({
  selector: 'app-opening-client', standalone: true, imports: [ClientFormDialogComponent],
  template: `<app-client-form-dialog [model]="model" [editingClient]="null" [saving]="saving" [error]="error"
    [requireClientDocument]="policies?.requireClientDocument ?? false"
    [requireClientEmail]="policies?.requireClientEmail ?? false"
    [requireClientAddress]="policies?.requireClientAddress ?? false"
    (closed)="close()" (submitted)="save($event)" (documentTypeChanged)="documentTypeChanged()" />`
})
export class OpeningClientComponent {
  private readonly api = inject(CustomersApiService);
  private readonly unsaved = inject(UnsavedChangesService);
  private readonly session = inject(SessionService);
  private readonly destroy = inject(DestroyRef);
  private readonly cdr = inject(ChangeDetectorRef);
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly created = new EventEmitter<Client>();
  model = createEmptyClientForm();
  saving = false;
  error = '';
  get policies() { return this.session.session()?.organization.policies; }
  documentTypeChanged() { Object.assign(this.model, normalizeClientDocumentFields(this.model)); }
  async close() {
    if (this.saving || !(await this.unsaved.confirmDiscard('los datos del nuevo cliente'))) return;
    this.closed.emit();
  }
  save(form: NgForm) {
    if (this.saving || !this.session.hasPermission('clients.create')) return;
    if (form.invalid) { form.control.markAllAsTouched(); this.error = 'Revisa los campos obligatorios.'; return; }
    this.saving = true; this.error = '';
    this.api.createClient(createClientPayload(this.model)).pipe(
      finalize(() => { this.saving = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy)
    ).subscribe({ next: client => { form.control.markAsPristine(); this.unsaved.refresh(); this.created.emit(client); }, error: e => { this.error = clientSaveErrorMessage(e); } });
  }
}

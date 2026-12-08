import { ChangeDetectorRef, Component, DestroyRef, EventEmitter, Input, OnInit, Output, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { NgForm } from '@angular/forms';
import { finalize } from 'rxjs';
import { ConfirmationService } from '../../../core/confirmation.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { UnsavedChangesService } from '../../../shared/services/unsaved-changes.service';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { CustomersApiService } from '../data-access/customers-api.service';
import { clientFormFullName, clientSaveErrorMessage, clientSaveSuccessMessage, createClientForm,
  createEmptyClientForm, normalizeClientDocumentFields, updateClientPayload } from '../domain/clients-page.logic';
import type { Client } from '../models/customers.models';
import { ClientFormDialogComponent } from './client-form-dialog.component';

/** One editing workflow for the directory and profile; the existing form renders all fields. */
@Component({
  selector: 'app-client-edit-dialog', standalone: true,
  imports: [ClientFormDialogComponent, AccessibleDialogDirective],
  templateUrl: './client-edit-dialog.component.html',
  styleUrl: './client-form-dialog.component.scss'
})
export class ClientEditDialogComponent implements OnInit {
  @Input({ required: true }) client!: Client;
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly saved = new EventEmitter<Client>();
  private readonly api = inject(CustomersApiService);
  private readonly session = inject(SessionService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly unsaved = inject(UnsavedChangesService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  current: Client | null = null;
  model = createEmptyClientForm();
  loading = true;
  saving = false;
  private finished = false;
  error = '';
  documentWarning = '';
  checkingDocument = false;
  get canEdit(): boolean { return this.session.hasPermission('clients.edit') && !this.client.isArchived && !this.client.isAnonymized; }
  get canEditPersonalData(): boolean { return this.session.hasPermission('clients.sensitive.view'); }
  get policies() { return this.session.session()?.organization.policies; }
  ngOnInit(): void { this.load(); }
  load(): void {
    if (!this.canEdit) { this.loading = false; this.error = 'No tienes permiso para editar este cliente.'; return; }
    this.loading = true;
    this.error = '';
    this.api.client(this.client.id).pipe(takeUntilDestroyed(this.destroyRef), finalize(() => {
      this.loading = false; this.cdr.markForCheck();
    })).subscribe({ next: client => {
      this.client = client;
      if (!this.canEdit) { this.error = 'Este cliente no puede editarse.'; return; }
      this.current = client;
      this.model = createClientForm(client);
    }, error: error => { this.error = clientSaveErrorMessage(error); } });
  }
  async close(): Promise<void> {
    if (this.saving) return;
    if (!this.current || await this.unsaved.confirmDiscard('los cambios del cliente')) this.closed.emit();
  }
  documentTypeChanged(): void {
    Object.assign(this.model, normalizeClientDocumentFields(this.model));
    this.documentWarning = '';
  }
  checkDocument(): void {
    const documentNumber = String(this.model.documentNumber ?? '').trim();
    this.documentWarning = '';
    if (documentNumber.length < 3) return;
    this.checkingDocument = true;
    this.api.clientDocumentAvailability({ documentType: this.model.documentType, documentNumber,
      issuingCountry: this.model.documentType === 'PASSPORT' ? this.model.issuingCountry || undefined : undefined,
      excludeClientId: this.client.id
    }).pipe(takeUntilDestroyed(this.destroyRef), finalize(() => {
      this.checkingDocument = false; this.cdr.markForCheck();
    })).subscribe({ next: result => {
      if (result.available) return;
      this.documentWarning = !result.existing ? 'Esta identificación ya está registrada.' : result.existing.isArchived
        ? `Esta identificación pertenece a ${result.existing.name}, un cliente archivado.`
        : `Esta identificación ya está registrada a nombre de ${result.existing.name}.`;
    }, error: () => { this.documentWarning = ''; } });
  }
  async save(form: NgForm): Promise<void> {
    if (this.saving || this.finished || !this.current || !this.canEdit) return;
    if (form.invalid) {
      form.control.markAllAsTouched();
      this.error = 'Revisa los campos marcados. Los datos obligatorios deben estar completos y con el formato correcto.';
      return;
    }
    const confirmed = await this.confirmation.ask({ title: 'Confirmar cambios del cliente',
      message: `Se actualizará la información de ${clientFormFullName(this.model)}.`,
      detail: `Estado: ${this.model.status === 'ACTIVE' ? 'Activo' : 'Inactivo'} · Teléfono: ${this.model.phone}`,
      confirmLabel: 'Guardar cambios' });
    if (!confirmed || this.saving || this.finished || !this.canEdit) return;
    this.saving = true;
    this.error = '';
    this.cdr.markForCheck();
    const payload = this.canEditPersonalData ? updateClientPayload(this.model) : {
      ...(this.model.partyType === 'COMPANY'
        ? { partyType: 'COMPANY', legalName: this.model.legalName, tradeName: this.model.tradeName }
        : { firstName: this.model.firstName, lastName: this.model.lastName }),
      ...(this.current.approvalStatus === 'APPROVED' ? { status: this.model.status } : {})
    };
    this.api.updateClient(this.client.id, payload).pipe(takeUntilDestroyed(this.destroyRef), finalize(() => {
      this.saving = false; this.cdr.markForCheck();
    })).subscribe({ next: saved => {
      this.finished = true;
      this.toast.success(clientSaveSuccessMessage(true, saved.approvalStatus));
      this.saved.emit(saved);
    }, error: error => { this.error = clientSaveErrorMessage(error); } });
  }
}

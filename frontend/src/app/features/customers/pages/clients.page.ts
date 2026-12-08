import { clientScopeIsAssigned } from '../../../shared/utils/client-access';
import { SensitiveBrowserStateService } from '../../../core/sensitive-browser-state.service';
import { ListStateService, pickListState } from '../../../shared/services/list-state.service';
import { UnsavedChangesService } from '../../../shared/services/unsaved-changes.service';
import { ChangeDetectorRef, Component, DestroyRef, inject, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import type { NgForm } from '@angular/forms';
import { Subject, debounceTime, finalize } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ConfirmationService } from '../../../core/confirmation.service';
import type { Client, ClientAssignee, ClientLifecycleEligibility } from '../models/customers.models';
import { SessionService } from '../../../core/session.service';
import { DraftStorageService } from '../../../shared/services/draft-storage.service';
import { draftAgeLabel } from '../../../shared/services/draft-storage.logic';
import { ToastService } from '../../../core/toast.service';
import { UndoService } from '../../../shared/services/undo.service';
import { ClientEditDialogComponent } from '../components/client-edit-dialog.component';
import { ClientFormDialogComponent } from '../components/client-form-dialog.component';
import { ClientLifecycleDialogComponent } from '../components/client-lifecycle-dialog.component';
import { ClientReviewDialogComponent } from '../components/client-review-dialog.component';
import {
  ClientsOverviewComponent,
  type ClientAssignmentRequest,
  type ClientReviewRequest
} from '../components/clients-overview.component';
import { CustomersApiService } from '../data-access/customers-api.service';
import {
  CLIENT_APPROVAL_FILTERS,
  CLIENT_PAGE_SIZE_STORAGE_KEY,
  readClientPageSize,
  type ClientApprovalFilter
} from '../domain/clients-list.logic';
import {
  canReopenClient,
  canReviewClient,
  clientApiErrorMessage,
  clientDestructiveErrorMessage,
  clientDestructiveRequirement,
  clientDestructiveSuccessMessage,
  clientFormFullName,
  clientLifecycleReasonRequirement,
  clientReviewSuccessMessage,
  clientsAfterSave,
  clientsWithChanges,
  clientSaveErrorMessage,
  clientSaveSuccessMessage,
  createClientDestructivePayload,
  createClientPayload,
  createEmptyClientForm,
  normalizeClientDocumentFields,
  normalizeClientLifecycleReason,
} from '../domain/clients-page.logic';
import type {
  ClientDestructiveAction,
  ClientForm,
  ClientLoanPolicies,
  ClientReviewAction,
  ClientReviewDecision
} from '../domain/clients-page.types';
import { clientDisplayName } from '../../../shared/format/client-name';

/*
 * El almacenamiento del navegador puede fallar —modo privado, permisos del
 * sitio— y perder una preferencia de presentación no es motivo para tumbar la
 * pantalla.
 */
function leerPreferencia(clave: string): string | null {
  try {
    return localStorage.getItem(clave);
  } catch {
    return null;
  }
}

function guardarPreferencia(clave: string, valor: string): void {
  try {
    localStorage.setItem(clave, valor);
  } catch {
    // Preferencia de presentación: perderla no cambia ningún dato.
  }
}

@Component({
  standalone: true,
  imports: [
    ClientsOverviewComponent,
    ClientEditDialogComponent,
    ClientFormDialogComponent,
    ClientReviewDialogComponent,
    ClientLifecycleDialogComponent
  ],
  templateUrl: './clients.page.html',
  styleUrl: './clients.page.scss'
})
export class ClientsPage implements OnInit {
  private readonly customersApi = inject(CustomersApiService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly session = inject(SessionService);
  private readonly drafts = inject(DraftStorageService);
  private readonly unsaved = inject(UnsavedChangesService);
  private readonly toast = inject(ToastService);
  private readonly undo = inject(UndoService);
  private readonly undoLease = inject(SensitiveBrowserStateService).capture();
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly route = inject(ActivatedRoute);
  private readonly listState = inject(ListStateService);
  clients: Client[] = [];
  visible: Client[] = [];
  page = 1;
  pageSize = readClientPageSize(leerPreferencia(CLIENT_PAGE_SIZE_STORAGE_KEY));
  /** Estado de aprobación por el que se filtra. Viaja al servidor. */
  approval: ClientApprovalFilter = '';
  partyType: '' | 'PERSON' | 'COMPANY' = '';
  totalPages = 1;
  total = 0;
  private readonly searchInput = new Subject<string>();
  assignees: ClientAssignee[] = [];
  search = '';
  loading = true;
  showForm = false;
  /**
   * Borrador del alta de clientes. Vive solo en este navegador hasta que se
   * confirma; el `draftId` es estable desde que se abre el formulario, así
   * que confirmar dos veces no crea dos clientes.
   */
  private readonly draftKind = 'client';
  draftId = '';
  recoveredDraftAge = '';
  /**
   * Aviso de identificación ya registrada. Se comprueba al salir del campo,
   * no al enviar: descubrirlo después de capturar quince campos es una
   * pérdida de tiempo evitable.
   */
  documentWarning = '';
  checkingDocument = false;
  saving = false;
  editingClient: Client | null = null;
  error = '';
  loadError = '';
  reviewingClient: Client | null = null;
  reviewAction: ClientReviewAction | null = null;
  reviewNotes = '';
  reviewError = '';
  reviewing = false;
  assigningClientId = '';
  includeArchived = false;
  lifecycleClient: Client | null = null;
  lifecycle: ClientLifecycleEligibility | null = null;
  lifecycleLoading = false;
  lifecycleWorking = false;
  lifecycleReason = '';
  lifecyclePassword = '';
  lifecycleConfirmation = '';
  lifecycleError = '';
  model: ClientForm = createEmptyClientForm();

  ngOnInit(): void {
    // Volver de una ficha conserva búsqueda, filtros y página.
    const saved = pickListState(
      { search: '', approval: '', partyType: '', includeArchived: false, page: 1 },
      this.listState.restore('clients')
    );
    this.search = saved.search;
    this.approval = CLIENT_APPROVAL_FILTERS.some(item => item.value === saved.approval)
      ? saved.approval as ClientApprovalFilter : '';
    this.partyType = saved.partyType === 'PERSON' || saved.partyType === 'COMPANY' ? saved.partyType : '';
    this.includeArchived = saved.includeArchived && this.canManageLifecycle;
    this.page = Math.max(1, Math.trunc(saved.page));
    this.searchInput.pipe(
      debounceTime(350),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe(() => {
      // Una búsqueda nueva empieza por la primera página: quedarse en la
      // séptima al cambiar el término deja la pantalla en blanco.
      this.page = 1;
      this.load();
    });
    this.load();
    if (this.canAssign) this.loadAssignees();
    // «Nuevo cliente» desde Inicio abre el formulario directamente.
    if (this.route.snapshot.queryParamMap.get('accion') === 'nuevo' && this.canCreate) this.openForm();
  }

  /*
   * El filtro por estado de aprobación se resuelve en PostgreSQL. Hacerlo aquí
   * solo acotaría la página que ya se bajó, y «quiénes están por aprobar» es
   * una pregunta sobre la cartera entera.
   */
  updateApproval(approval: ClientApprovalFilter): void {
    if (approval === this.approval) return;
    this.approval = approval;
    this.page = 1;
    this.load();
  }

  updatePartyType(partyType: '' | 'PERSON' | 'COMPANY'): void {
    if (partyType === this.partyType) return;
    this.partyType = partyType;
    this.page = 1;
    this.load();
  }

  updatePageSize(size: number): void {
    if (size === this.pageSize) return;
    this.pageSize = size;
    guardarPreferencia(CLIENT_PAGE_SIZE_STORAGE_KEY, String(size));
    // Se vuelve a la primera: la página tres de 25 en 25 no es la de 50 en 50.
    this.page = 1;
    this.load();
  }
  get canCreate(): boolean { return this.session.hasPermission('clients.create'); }
  get canEdit(): boolean { return this.session.hasPermission('clients.edit'); }
  get canApprove(): boolean { return this.session.hasPermission('clients.approve'); }
  get hasReopenPermission(): boolean { return this.session.hasPermission('clients.reopen'); }
  get canArchive(): boolean { return this.session.hasPermission('clients.archive'); }
  get canAnonymize(): boolean { return this.session.hasPermission('clients.anonymize'); }
  get canPurge(): boolean { return this.session.hasPermission('clients.purge'); }
  get canManageLifecycle(): boolean {
    return this.canArchive || this.canAnonymize || this.canPurge;
  }
  get canAssign(): boolean { return this.session.hasPermission('clients.assign'); }
  get canCreateLoan(): boolean { return this.session.hasPermission('loans.create'); }
  get requireClientDocument(): boolean {
    return this.session.session()?.organization.policies.requireClientDocument ?? false;
  }
  get requireClientEmail(): boolean {
    return this.session.session()?.organization.policies.requireClientEmail ?? false;
  }
  get requireClientAddress(): boolean {
    return this.session.session()?.organization.policies.requireClientAddress ?? false;
  }
  get loanPolicies(): ClientLoanPolicies | undefined {
    return this.session.session()?.organization.policies;
  }
  get currentRole(): string | undefined {
    return this.session.session()?.role;
  }
  get assignedPortfolioOnly(): boolean {
    const session = this.session.session();
    return clientScopeIsAssigned(session?.permissions);
  }
  get currentUserId(): string | undefined {
    return this.session.session()?.user.id;
  }
  get organizationCurrency(): string {
    return this.session.session()?.organization.currency ?? 'DOP';
  }
  /**
   * Trae **una página**, con la búsqueda ya aplicada en el servidor.
   *
   * Antes pedía las primeras 200 filas y filtraba en el navegador. Con 20 000
   * clientes eso no era una lista incompleta: los 19 800 más antiguos no
   * existían para quien buscaba, y escribir un apellido solo miraba entre las
   * 200 que habían llegado. Ahora busca PostgreSQL sobre la tabla entera.
   */
  load(): void {
    this.loading = true;
    this.loadError = '';
    this.listState.remember('clients', {
      search: this.search, approval: this.approval, partyType: this.partyType,
      includeArchived: this.includeArchived, page: this.page
    });
    this.customersApi.clients(
      this.search,
      this.includeArchived,
      this.approval,
      this.page,
      this.pageSize,
      this.partyType
    ).pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (response) => {
        this.clients = response.items;
        this.total = response.pagination.total;
        this.totalPages = response.pagination.totalPages;
        // Si la última página se quedó vacía —porque alguien archivó los
        // registros que la ocupaban— se retrocede en lugar de enseñar nada.
        if (this.page > this.totalPages) {
          this.page = this.totalPages;
          this.load();
          return;
        }
        this.filter();
      },
      error: (error) => {
        this.loadError = clientApiErrorMessage(
          error,
          'No pudimos cargar los clientes.'
        );
      }
    });
  }
  loadAssignees(): void {
    this.customersApi.clientAssignees().subscribe({
      next: (assignees) => {
        this.assignees = assignees;
        this.cdr.detectChanges();
      },
      error: () => {
        this.toast.error('No pudimos cargar los cobradores disponibles.');
      }
    });
  }
  /**
   * La página que llegó es la que se enseña.
   *
   * Ya no se vuelve a filtrar aquí: el servidor aplicó la misma búsqueda que
   * usó para contar, y filtrar otra vez en el navegador enseñaría menos filas
   * de las que el contador anuncia.
   */
  filter(): void {
    this.visible = [...this.clients];
  }
  /**
   * Cada letra no dispara una consulta.
   *
   * Se espera a que la persona deje de escribir; si no, teclear «Rodríguez»
   * lanza nueve búsquedas sobre 20 000 clientes y solo importa la última.
   */
  updateSearch(search: string): void {
    this.search = search;
    this.searchInput.next(search);
  }
  updateArchived(includeArchived: boolean): void {
    this.includeArchived = includeArchived && this.canManageLifecycle;
    this.page = 1;
    this.load();
  }
  goToPage(page: number): void {
    if (page < 1 || page > this.totalPages || page === this.page) return;
    this.page = page;
    this.load();
  }
  requestReview(request: ClientReviewRequest): void {
    this.openReview(request.client, request.action);
  }
  async requestAssignment(request: ClientAssignmentRequest): Promise<void> {
    const confirmado = await this.confirmation.ask({
      title: 'Confirmar asignación de cartera',
      message: 'El cliente pasará al oficial de negocios seleccionado.',
      detail: 'La responsabilidad de la cartera cambia de persona; el autor '
        + 'histórico no se toca.',
      confirmLabel: 'Asignar'
    });
    if (!confirmado) return;
    void this.assignClient(request.client, request.assigneeId, request.select);
  }
  openForm(): void {
    if (!this.canCreate) return;
    this.editingClient = null;
    this.model = createEmptyClientForm();
    this.error = '';
    this.recoveredDraftAge = '';
    // Solo el alta guarda borrador: editar parte de datos ya guardados y
    // recuperar una versión vieja encima sería peor que no tener nada.
    const draft = this.drafts.restore<typeof this.model>(this.draftKind);
    if (draft) {
      this.model = { ...this.model, ...draft.value };
      this.draftId = draft.draftId;
      this.recoveredDraftAge = draftAgeLabel(draft.savedAt);
    } else {
      this.draftId = this.drafts.createId();
    }
    this.showForm = true;
  }

  /** Se llama en cada cambio del formulario de alta. */
  saveDraft(): void {
    if (this.editingClient || !this.showForm) return;
    this.drafts.save(this.draftKind, this.draftId, { ...this.model }, {
      // Tipo de documento y estado ya vienen elegidos al abrir. Contarlos
      // haría que un formulario intacto pareciera trabajo por guardar.
      ignoreFields: ['documentType', 'status']
    });
  }

  /** Descarta lo recuperado y empieza de cero. */
  discardDraft(): void {
    this.drafts.discard(this.draftKind, this.draftId);
    this.model = createEmptyClientForm();
    this.draftId = this.drafts.createId();
    this.recoveredDraftAge = '';
  }
  openEdit(client: Client): void {
    if (!this.canEdit || client.isArchived || client.isAnonymized) return;
    this.editingClient = client;
    this.showForm = false;
  }
  clientEdited(saved: Client): void {
    this.clients = clientsAfterSave(this.clients, saved, true);
    this.editingClient = null;
    this.filter();
    this.load();
  }
  async closeForm(): Promise<void> {
    if (this.saving) return;
    // El alta conserva su borrador local; al editar, lo no guardado se pierde.
    if (!(await this.unsaved.confirmDiscard(this.editingClient ? 'los cambios del cliente' : 'lo que no esté en el borrador'))) return;
    this.showForm = false;
    this.editingClient = null;
    this.error = '';
    this.cdr.markForCheck();
  }
  documentTypeChanged(): void {
    Object.assign(this.model, normalizeClientDocumentFields(this.model));
    this.documentWarning = '';
  }

  /**
   * Comprueba la identificación al salir del campo.
   *
   * Es un aviso, no un bloqueo: la restricción única de PostgreSQL sigue
   * siendo la que decide, porque entre esta consulta y el alta puede darse
   * de alta el mismo documento desde otra pantalla.
   */
  checkDocument(): void {
    const documentNumber = String(this.model.documentNumber ?? '').trim();
    this.documentWarning = '';
    if (documentNumber.length < 3) return;
    this.checkingDocument = true;
    this.customersApi.clientDocumentAvailability({
      documentType: this.model.documentType,
      documentNumber,
      issuingCountry: this.model.documentType === 'PASSPORT' ? this.model.issuingCountry || undefined : undefined,
      excludeClientId: this.editingClient?.id
    }).pipe(
      finalize(() => {
        this.checkingDocument = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (result) => {
        if (result.available) return;
        if (!result.existing) {
          this.documentWarning = 'Esta identificación ya está registrada.';
          return;
        }
        const existing = result.existing;
        this.documentWarning = existing.isArchived
          ? `Esta identificación pertenece a ${existing.name}, un cliente archivado.`
          : `Esta identificación ya está registrada a nombre de ${existing.name}.`;
      },
      // Si la comprobación falla, se sigue capturando: el backend valida
      // igualmente al crear.
      error: () => { this.documentWarning = ''; }
    });
  }
  async save(form: NgForm): Promise<void> {
    if (form.invalid || this.saving) {
      form.control.markAllAsTouched();
      this.error = 'Revisa los campos marcados. Los datos obligatorios deben estar completos y con el formato correcto.';
      this.cdr.detectChanges();
      return;
    }
    if (this.editingClient || !this.canCreate) return;
    const confirmed = await this.confirmation.ask({
      title: 'Confirmar nuevo cliente',
      message: `Se agregará a ${clientFormFullName(this.model)} al directorio de clientes.`,
      detail: `Documento: ${this.model.documentNumber || 'No especificado'} · Teléfono: ${this.model.phone}`,
      confirmLabel: 'Crear cliente'
    });
    if (!confirmed) return;
    this.saving = true;
    const request = this.customersApi.createClient(createClientPayload(this.model));
    request.pipe(
      finalize(() => {
        this.saving = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (saved) => {
        this.clients = clientsAfterSave(this.clients, saved, false);
        this.filter();
        // El borrador se retira en cuanto el cliente existe de verdad. Un
        // borrador que sobreviva a su propio envío es lo que produce
        // duplicados cuando alguien lo recupera después.
        this.drafts.discard(this.draftKind, this.draftId);
        this.recoveredDraftAge = '';
        this.showForm = false;
        this.editingClient = null;
        this.toast.success(clientSaveSuccessMessage(
          false,
          saved.approvalStatus
        ));
      },
      error: (error) => {
        this.error = clientSaveErrorMessage(error);
      }
    });
  }
  canReview(client: Client): boolean {
    const current = this.session.session();
    return canReviewClient(
      client,
      this.canApprove,
      current?.role,
      current?.user.id
    );
  }
  canReopen(client: Client): boolean {
    return canReopenClient(client, this.hasReopenPermission);
  }

  openLifecycle(client: Client): void {
    if (!this.canManageLifecycle || this.lifecycleWorking) return;
    this.lifecycleClient = client;
    this.lifecycle = null;
    this.lifecycleError = '';
    this.lifecycleReason = '';
    this.lifecyclePassword = '';
    this.lifecycleConfirmation = '';
    this.lifecycleLoading = true;
    this.customersApi.clientLifecycle(client.id).pipe(finalize(() => {
      this.lifecycleLoading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (lifecycle) => { this.lifecycle = lifecycle; },
      error: (error) => {
        this.lifecycleError = clientApiErrorMessage(
          error,
          'No pudimos comprobar la elegibilidad del cliente.'
        );
      }
    });
  }

  closeLifecycle(): void {
    if (this.lifecycleWorking) return;
    this.lifecycleClient = null;
    this.lifecycle = null;
    this.lifecycleReason = '';
    this.lifecyclePassword = '';
    this.lifecycleConfirmation = '';
    this.lifecycleError = '';
  }


  async archiveSelected(): Promise<void> {
    const client = this.lifecycleClient;
    if (!client || !this.canArchive || !this.lifecycle?.canArchive) return;
    const reason = normalizeClientLifecycleReason(
      window.prompt('Motivo obligatorio del archivado:')
    );
    const requirement = clientLifecycleReasonRequirement(reason);
    if (requirement) {
      this.lifecycleError = requirement;
      return;
    }
    const confirmed = await this.confirmation.ask({
      title: '¿Archivar este cliente?',
      message: 'Se retirará de las vistas operativas, sin borrar su historial.',
      detail: reason,
      confirmLabel: 'Archivar cliente'
    });
    if (!confirmed) return;
    this.lifecycleWorking = true;
    this.customersApi.archiveClient(client.id, reason).pipe(finalize(() => {
      this.lifecycleWorking = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.lifecycleWorking = false;
        this.closeLifecycle();
        this.load();
        // Deshacer aqui no revierte nada por arte de magia: envia la
        // restauracion real, con su motivo, sus permisos y su auditoria.
        // Quedan los dos asientos en el historial, que es lo correcto.
        this.undo.present({
          operation: 'CLIENT_ARCHIVED',
          subject: clientDisplayName(client),
          reverse: () => this.customersApi.restoreClient(
            client.id,
            `Deshacer archivado: ${reason}`
          ),
          onUndone: () => { this.load(); }
        }, this.undoLease);
      },
      error: (error) => {
        this.lifecycleError = clientApiErrorMessage(
          error,
          'No pudimos archivar el cliente.'
        );
      }
    });
  }

  async restoreSelected(): Promise<void> {
    const client = this.lifecycleClient;
    if (!client || !this.canArchive || !this.lifecycle?.canRestore) return;
    const reason = normalizeClientLifecycleReason(
      window.prompt('Motivo obligatorio de la restauración:')
    );
    const requirement = clientLifecycleReasonRequirement(reason);
    if (requirement) {
      this.lifecycleError = requirement;
      return;
    }
    const confirmed = await this.confirmation.ask({
      title: '¿Restaurar este cliente?',
      message: 'Volverá a las vistas operativas con estado rechazado e inactivo.',
      detail: reason,
      confirmLabel: 'Restaurar cliente'
    });
    if (!confirmed) return;
    this.lifecycleWorking = true;
    this.customersApi.restoreClient(client.id, reason).pipe(finalize(() => {
      this.lifecycleWorking = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.lifecycleWorking = false;
        this.closeLifecycle();
        this.load();
        this.undo.present({
          operation: 'CLIENT_RESTORED',
          subject: clientDisplayName(client),
          reverse: () => this.customersApi.archiveClient(
            client.id,
            `Deshacer restauracion: ${reason}`
          ),
          onUndone: () => { this.load(); }
        }, this.undoLease);
      },
      error: (error) => {
        this.lifecycleError = clientApiErrorMessage(
          error,
          'No pudimos restaurar el cliente.'
        );
      }
    });
  }

  async runDestructive(action: ClientDestructiveAction): Promise<void> {
    const client = this.lifecycleClient;
    if (!client || this.lifecycleWorking) return;
    const input = {
      reason: this.lifecycleReason,
      currentPassword: this.lifecyclePassword,
      confirmation: this.lifecycleConfirmation
    };
    const requirement = clientDestructiveRequirement(action, input);
    if (requirement) {
      this.lifecycleError = requirement;
      return;
    }
    const confirmed = await this.confirmation.ask({
      title: action === 'ANONYMIZE'
        ? '¿Anonimizar permanentemente?'
        : '¿Eliminar definitivamente?',
      message: action === 'ANONYMIZE'
        ? 'Los datos personales serán sustituidos y no podrán recuperarse.'
        : 'El registro será eliminado físicamente y no podrá recuperarse.',
      detail: 'Solo quedará una tumba técnica no sensible con actor, fecha, tenant, motivo y operación.',
      confirmLabel: action === 'ANONYMIZE'
        ? 'Anonimizar definitivamente'
        : 'Eliminar definitivamente',
      tone: 'danger'
    });
    if (!confirmed) return;
    this.lifecycleWorking = true;
    this.lifecycleError = '';
    const body = createClientDestructivePayload(action, input);
    const request = action === 'ANONYMIZE'
      ? this.customersApi.anonymizeClient(client.id, body)
      : this.customersApi.purgeClient(client.id, body);
    request.pipe(finalize(() => {
      this.lifecycleWorking = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.lifecycleWorking = false;
        this.toast.success(clientDestructiveSuccessMessage(action));
        this.closeLifecycle();
        this.load();
      },
      error: (error) => {
        this.lifecycleError = clientDestructiveErrorMessage(error);
      }
    });
  }
  async approve(client: Client): Promise<void> {
    if (!this.canReview(client) || this.reviewing) return;
    const confirmed = await this.confirmation.ask({
      title: '¿Aprobar este cliente?',
      message: `${clientDisplayName(client)} quedará habilitado para recibir préstamos.`,
      detail: 'La aprobación, el usuario y la fecha quedarán registrados en auditoría.',
      confirmLabel: 'Aprobar cliente'
    });
    if (!confirmed) return;
    this.runReview(client, 'APPROVE');
  }
  openReview(client: Client, action: ClientReviewAction): void {
    if (action === 'REOPEN' ? !this.canReopen(client) : !this.canReview(client)) return;
    this.reviewingClient = client;
    this.reviewAction = action;
    this.reviewNotes = '';
    this.reviewError = '';
  }
  closeReview(): void {
    if (this.reviewing) return;
    this.reviewingClient = null;
    this.reviewAction = null;
    this.reviewNotes = '';
    this.reviewError = '';
  }
  async submitReview(form: NgForm): Promise<void> {
    if (
      form.invalid
      || !this.reviewingClient
      || !this.reviewAction
      || this.reviewing
    ) {
      form.control.markAllAsTouched();
      return;
    }
    // Rechazar cierra el expediente, devolver lo manda a corregir y reabrir
    // lo pone otra vez en revisión. Los tres quedan auditados con su nota.
    const accion = this.reviewAction;
    const titulos: Record<string, { title: string; message: string; label: string }> = {
      REJECT: {
        title: 'Confirmar rechazo del cliente',
        message: `${this.reviewingClient.firstName} quedará rechazado.`,
        label: 'Rechazar cliente'
      },
      RETURN: {
        title: 'Confirmar devolución del expediente',
        message: 'El expediente vuelve a quien lo creó para corregirlo.',
        label: 'Devolver'
      },
      REOPEN: {
        title: 'Confirmar reapertura del expediente',
        message: 'El expediente vuelve a estar en revisión.',
        label: 'Reabrir'
      }
    };
    const aviso = titulos[accion];
    const confirmado = await this.confirmation.ask({
      title: aviso.title,
      message: aviso.message,
      detail: 'Queda registrado con tu nombre, la fecha y la nota indicada.',
      confirmLabel: aviso.label,
      tone: accion === 'REJECT' ? 'danger' : 'primary'
    });
    if (!confirmado) return;
    if (this.reviewAction === 'REOPEN') {
      this.runReopen(this.reviewingClient, this.reviewNotes);
    } else {
      this.runReview(
        this.reviewingClient,
        this.reviewAction,
        this.reviewNotes
      );
    }
  }
  private runReopen(client: Client, reason: string): void {
    this.reviewing = true;
    this.reviewError = '';
    this.customersApi.reopenClient(client.id, reason).pipe(
      finalize(() => {
        this.reviewing = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (changes) => {
        this.clients = clientsWithChanges(this.clients, client.id, changes);
        this.filter();
        this.reviewingClient = null;
        this.reviewAction = null;
        this.reviewNotes = '';
        this.reviewError = '';
        this.toast.success('Solicitud reabierta y enviada nuevamente a aprobación.');
      },
      error: (error) => {
        this.reviewError = clientApiErrorMessage(
          error,
          'No pudimos reabrir la solicitud.'
        );
      }
    });
  }
  private runReview(
    client: Client,
    action: ClientReviewDecision,
    notes?: string
  ): void {
    this.reviewing = true;
    this.reviewError = '';
    this.customersApi.reviewClient(client.id, action, notes).pipe(
      finalize(() => {
        this.reviewing = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (changes) => {
        this.clients = clientsWithChanges(this.clients, client.id, changes);
        this.filter();
        this.reviewingClient = null;
        this.reviewAction = null;
        this.reviewNotes = '';
        this.reviewError = '';
        this.toast.success(clientReviewSuccessMessage(action));
      },
      error: (error) => {
        this.reviewError = clientApiErrorMessage(
          error,
          'No pudimos registrar la decisión.'
        );
        if (action === 'APPROVE') this.toast.error(this.reviewError);
      }
    });
  }
  async assignClient(
    client: Client,
    value: string,
    select: HTMLSelectElement
  ): Promise<void> {
    if (!this.canAssign || this.assigningClientId) {
      select.value = client.assignedToId ?? '';
      return;
    }
    const assignee = this.assignees.find((item) => item.id === value);
    const confirmed = await this.confirmation.ask({
      title: value ? '¿Asignar este cliente?' : '¿Quitar la asignación?',
      message: value
        ? `${assignee?.name ?? 'El cobrador'} podrá consultar el cliente, sus préstamos y registrar pagos.`
        : 'El cliente dejará de aparecer en la cartera de su cobrador actual.',
      detail: 'La asignación también se aplicará a los préstamos activos y quedará auditada.',
      confirmLabel: value ? 'Asignar cartera' : 'Quitar asignación'
    });
    if (!confirmed) {
      select.value = client.assignedToId ?? '';
      return;
    }
    this.assigningClientId = client.id;
    this.customersApi.assignClient(client.id, value || null).pipe(
      finalize(() => {
        this.assigningClientId = '';
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (changes) => {
        this.clients = clientsWithChanges(this.clients, client.id, changes);
        this.filter();
        this.toast.success('Asignación de cartera actualizada.');
      },
      error: (error) => {
        select.value = client.assignedToId ?? '';
        this.toast.error(clientApiErrorMessage(
          error,
          'No pudimos actualizar la asignación.'
        ));
      }
    });
  }
}

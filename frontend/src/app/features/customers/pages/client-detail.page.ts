import { ClientEmailPreferenceComponent } from '../../communications/components/client-email-preference.component';
import { accountOpeningNavigation } from '../../../shared/utils/account-opening-navigation';
import { ClientEditDialogComponent } from '../components/client-edit-dialog.component';
import { CommonModule } from '@angular/common';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { forkJoin, finalize, of } from 'rxjs';
import {
  LucideArrowLeft as ArrowLeft,
  LucideDownload as Download,
  LucideEye as Eye,
  LucideFileCheck2 as FileCheck,
  LucideLandmark as Landmark,
  LucideUpload as Upload
} from '@lucide/angular';
import { ConfirmationService } from '../../../core/confirmation.service';
import { formatMoney } from '../../../shared/utils/currency';
import { IconComponent } from '../../../shared/ui/icon.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { EntityTimelineComponent } from '../../timeline/components/entity-timeline.component';
import { GeolocationCaptureComponent } from '../../geolocation/components/geolocation-capture.component';
import { GeolocationViewerComponent } from '../../geolocation/components/geolocation-viewer.component';
import type { Branch } from '../../organization/models/organization.models';
import type { Client, ClientApprovalEvent, ClientIdentityDocument, ClientLoansResponse } from '../models/customers.models';
import type {
  GeolocationCaptureDraft,
  GeolocationRecord,
  GeolocationRecordsResponse,
  GeolocationType
} from '../../geolocation/models/geolocation.models';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { CustomersApiService } from '../data-access/customers-api.service';
import { GeolocationApiService } from '../../geolocation/data-access/geolocation-api.service';
import { OrganizationApiService } from '../../organization/data-access/organization-api.service';
import {
  createClientLocationState,
  createDisabledClientGeolocationResponse,
  createEmptyClientLoansResponse
} from '../domain/client-detail.factories';
import {
  clientApprovalActionLabel,
  clientApprovalStatusLabel,
  clientDetailDate,
  clientDetailDateTime,
  clientDocumentFileSize,
  clientDocumentLabel,
  clientLoanStatusLabel,
  clientLocationAddress,
  clientLocationStatusLabel,
  clientLocationTypeLabel
} from '../domain/client-detail.labels';
import {
  activeClientBranches,
  clientDocumentUploadMetadata,
  clientGeolocationRecordsQuery,
  clientLocationCapturePayload,
  clientLocationCorrectionPayload,
  clientLocationSelection
} from '../domain/client-detail.mappers';
import {
  clientDetailApiErrorMessage,
  normalizeClientDetailReason
} from '../domain/client-detail.normalizers';
import {
  clientBranchTransferRequirement,
  clientLocationCorrectionRequirement,
  currentClientLocation,
  selectedClientBranch
} from '../domain/client-detail.predicates';
import type {
  ClientDetailTab,
  ClientDocumentSide
} from '../domain/client-detail.types';

import { QuickActionsComponent, type QuickAction } from '../../../shared/ui/quick-actions.component';
import { allowedActions, clientQuickActions } from '../../../shared/utils/quick-actions';
import { FavoriteToggleComponent } from '../../../shared/ui/favorite-toggle.component';
import { RecentItemsService } from '../../../shared/services/recent-items.service';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { ClientAccountsPanelComponent } from '../../accounts/components/client-accounts-panel.component';

@Component({
  standalone: true,
  imports: [
    ClientEmailPreferenceComponent,
    CommonModule,
    ClientEditDialogComponent,
    FormsModule,
    RouterLink,
    IconComponent,
    GeolocationCaptureComponent,
    GeolocationViewerComponent, QuickActionsComponent,
    EntityTimelineComponent,
    FavoriteToggleComponent,
    EmptyStateComponent,
    ClientAccountsPanelComponent,
    StatusBadgeComponent],
  templateUrl: './client-detail.page.html',
  styleUrl: './client-detail.page.scss'
})
export class ClientDetailPage implements OnInit {
  readonly reasonMin = REASON_MIN_LENGTH;
  private readonly customersApi = inject(CustomersApiService);
  private readonly geolocationApi = inject(GeolocationApiService);
  private readonly organizationApi = inject(OrganizationApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly session = inject(SessionService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly browserFiles = inject(BrowserFileService);
  private readonly recents = inject(RecentItemsService);
  private readonly initialLocationState = createClientLocationState();
  readonly icons = { ArrowLeft, Download, Eye, FileCheck, Landmark, Upload };
  client: Client | null = null;
  loans: ClientLoansResponse = createEmptyClientLoansResponse();
  documents: ClientIdentityDocument[] = [];
  approvalHistory: ClientApprovalEvent[] = [];
  locations: GeolocationRecord[] = [];
  branches: Branch[] = [];
  geolocationMap: GeolocationRecordsResponse['map'];
  tab: ClientDetailTab = 'general';
  editing = false;
  loanStatus = '';
  includeHistory = true;
  selectedFile: File | null = null;
  expiresOn = '';
  uploading = false;
  loading = true;
  error = '';
  savingLocation = false;
  locationType: GeolocationType = this.initialLocationState.locationType;
  locationName = this.initialLocationState.locationName;
  locationCorrectionReason = this.initialLocationState.locationCorrectionReason;
  transferBranchId = '';
  transferReason = '';
  transferringBranch = false;

  readonly complianceReturn=typeof globalThis.history?.state?.complianceReturn==='string' && /^[0-9a-f-]{36}$/i.test(globalThis.history.state.complianceReturn)?globalThis.history.state.complianceReturn:null;
  readonly openingReturn=accountOpeningNavigation(globalThis.history?.state?.accountOpening);
  get canReturnToOpening(){return this.openingReturn?.clientId===this.clientId;}
  ngOnInit(): void {
    const section=this.route.snapshot.queryParamMap?.get('seccion');
    if(section==='documents' && this.canViewDocuments)this.tab='documents';
    if(section==='accounts' && this.canViewAccounts)this.tab='accounts';
    if(this.canReturnToOpening && section==='approval')this.tab='approval';
    // Al llegar a una sección concreta (p. ej. documentos desde cumplimiento) se muestra
    // esa sección; sin esto queda debajo de la historia y parece que no hay nada.
    this.revealSection=this.tab!=='general';
    this.load();
  }
  private revealSection=false;
  private revealRequestedSection(): void {
    if(!this.revealSection || !this.client)return;
    this.revealSection=false;
    globalThis.requestAnimationFrame?.(()=>{
      const tab=globalThis.document?.getElementById(`client-tab-${this.tab}`);
      tab?.scrollIntoView({block:'start'});
      tab?.focus({preventScroll:true});
    });
  }
  get clientId(): string { return this.route.snapshot.paramMap.get('id') ?? ''; }

  /**
   * Deja constancia de la visita para la lista de recientes.
   *
   * Se hace con el expediente ya cargado, no al entrar en la ruta: si el
   * identificador no existe o no se tiene acceso, la lista no debe quedar
   * con un enlace que lleva a un error.
   */
  private rememberVisit(client: Client): void {
    this.recents.visit({
      kind: 'CLIENT',
      id: client.id,
      label: `${client.firstName} ${client.lastName}`.trim(),
      caption: clientDocumentLabel(client),
      route: `/clientes/${client.id}`
    });
  }

  get favoriteLabel(): string {
    if (!this.client) return '';
    return `${this.client.firstName} ${this.client.lastName}`.trim();
  }

  /**
   * Acciones rápidas de la ficha. Solo llevan a la pantalla autoritativa: la
   * lógica financiera no se duplica aquí.
   */
  get quickActions(): QuickAction[] {
    if (!this.client) return [];
    return allowedActions(
      clientQuickActions({
        clientId: this.client.id,
        status: this.client.status,
        approvalStatus: this.client.approvalStatus
      }),
      (permission) => this.session.hasPermission(permission)
    );
  }

  get canEditClient(): boolean {
    return this.session.hasPermission('clients.edit') && !!this.client && !this.client.isArchived && !this.client.isAnonymized;
  }
  openEdit(): void { if (this.canEditClient) this.editing = true; }
  clientEdited(saved: Client): void {
    this.client = saved;
    this.editing = false;
    this.load();
  }
  registered(value?: string): string { return value?.trim() || 'No registrado'; }
  get canCreateLoan(): boolean { return this.session.hasPermission('loans.create'); }
  get canViewLoans(): boolean { return this.session.hasPermission('loans.view'); }
  get canViewDocuments(): boolean { return this.session.hasPermission('clients.documents.view'); }
  get canViewAccounts(): boolean {
    return this.session.hasPermission('accounts.view') || this.session.hasPermission('clients.compliance.view');
  }
  get canUploadDocuments(): boolean { return this.session.hasPermission('clients.documents.upload'); }
  get canViewGeolocation(): boolean { return this.session.hasPermission('geolocation.view'); }
  get canCaptureGeolocation(): boolean { return this.session.hasPermission('geolocation.capture'); }
  get canTransferBranch(): boolean {
    return this.session.hasPermission('branches.clients.transfer');
  }
  get currentLocation(): GeolocationRecord | undefined {
    return currentClientLocation(
      this.locations,
      this.locationType,
      this.locationName
    );
  }
  get documentLabel(): string {
    return clientDocumentLabel(this.client);
  }

  load(): void {
    if (!this.clientId) {
      this.loading = false;
      this.error = 'Identificador de cliente inválido.';
      return;
    }
    this.loading = true;
    this.error = '';
    if (!this.canViewLoans && this.tab === 'loans') this.tab = 'approval';
    forkJoin({
      client: this.customersApi.client(this.clientId),
      loans: this.canViewLoans
        ? this.customersApi.clientLoans(this.clientId)
        : of(createEmptyClientLoansResponse()),
      documents: this.canViewDocuments
        ? this.customersApi.clientDocuments(this.clientId, true)
        : of<ClientIdentityDocument[]>([]),
      approvalHistory: this.customersApi.clientApprovalHistory(this.clientId),
      locations: this.canViewGeolocation
        ? this.geolocationApi.geolocationRecords(
          clientGeolocationRecordsQuery(this.clientId)
        )
        : of<GeolocationRecordsResponse>(
          createDisabledClientGeolocationResponse()
        ),
      branches: this.canTransferBranch
        ? this.organizationApi.branches(false, 1, 100)
        : of({ items: [], pagination: { page: 1, limit: 100, total: 0, totalPages: 1 } })
    }).pipe(finalize(() => {
      this.loading = false;
      this.cdr.detectChanges();
      this.revealRequestedSection();
    })).subscribe({
      next: (response) => {
        this.client = response.client;
        this.rememberVisit(response.client);
        this.loans = response.loans;
        this.documents = response.documents;
        this.approvalHistory = response.approvalHistory;
        this.locations = response.locations.items;
        this.geolocationMap = response.locations.map;
        this.branches = activeClientBranches(response.branches.items);
      },
      error: (error) => {
        this.error = clientDetailApiErrorMessage(
          error,
          'No pudimos cargar el expediente del cliente.'
        );
      }
    });
  }

  loadLoans(page: number): void {
    if (!this.canViewLoans) return;
    this.customersApi.clientLoans(this.clientId, this.loanStatus, page).subscribe({
      next: (loans) => { this.loans = loans; this.cdr.detectChanges(); },
      error: (error) => this.toast.error(clientDetailApiErrorMessage(
        error,
        'No pudimos cargar los préstamos.'
      ))
    });
  }

  async transferBranch(): Promise<void> {
    if (!this.client || !this.canTransferBranch || this.transferringBranch) return;
    const requirement = clientBranchTransferRequirement(
      this.transferBranchId,
      this.transferReason
    );
    if (requirement) {
      this.toast.error(requirement);
      return;
    }
    const reason = normalizeClientDetailReason(this.transferReason);
    const target = selectedClientBranch(this.branches, this.transferBranchId);
    if (!target) return;
    const confirmed = await this.confirmation.ask({
      title: 'Transferir cliente',
      message: `La atención del cliente pasará a ${target.name}.`,
      detail: 'La sucursal de origen y el historial no se modificarán.',
      confirmLabel: 'Transferir'
    });
    if (!confirmed) return;
    this.transferringBranch = true;
    this.organizationApi.transferClientBranch(this.client.id, target.id, reason).pipe(
      finalize(() => {
        this.transferringBranch = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: () => {
        this.transferBranchId = '';
        this.transferReason = '';
        this.toast.success('Cliente transferido correctamente.');
        this.load();
      },
      error: (error) => this.toast.error(
        clientDetailApiErrorMessage(
          error,
          'No pudimos transferir el cliente.'
        )
      )
    });
  }

  loadDocuments(): void {
    if (!this.canViewDocuments) return;
    this.customersApi.clientDocuments(this.clientId, this.includeHistory).subscribe({
      next: (documents) => { this.documents = documents; this.cdr.detectChanges(); },
      error: (error) => this.toast.error(clientDetailApiErrorMessage(
        error,
        'No pudimos cargar los documentos.'
      ))
    });
  }

  saveLocation(draft: GeolocationCaptureDraft): void {
    if (!this.client || !this.canCaptureGeolocation || this.savingLocation) return;
    const current = this.currentLocation;
    const requirement = clientLocationCorrectionRequirement(
      current,
      this.locationCorrectionReason
    );
    if (requirement) {
      this.toast.error(requirement);
      return;
    }
    this.savingLocation = true;
    const body = clientLocationCapturePayload(draft, this.clientId);
    const request = current
      ? this.geolocationApi.correctGeolocation(
        current.id,
        clientLocationCorrectionPayload(
          draft,
          this.clientId,
          this.locationCorrectionReason
        )
      )
      : this.geolocationApi.captureGeolocation(body);
    request.pipe(finalize(() => {
      this.savingLocation = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (result) => {
        this.toast.success(result.warning || 'Ubicación guardada con historial.');
        this.locationCorrectionReason = '';
        this.geolocationApi.geolocationRecords(
          clientGeolocationRecordsQuery(this.clientId)
        ).subscribe({
          next: (locations) => {
            this.locations = locations.items;
            this.geolocationMap = locations.map;
            this.cdr.detectChanges();
          }
        });
      },
      error: (error) => {
        this.toast.error(clientDetailApiErrorMessage(
          error,
          'No pudimos guardar la ubicación.'
        ));
      }
    });
  }

  onLocationTypeChange(): void {
    const state = createClientLocationState(this.locationType);
    this.locationName = state.locationName;
    this.locationCorrectionReason = state.locationCorrectionReason;
  }

  selectLocation(location: GeolocationRecord): void {
    const selection = clientLocationSelection(location);
    this.locationType = selection.locationType;
    this.locationName = selection.locationName;
    this.locationCorrectionReason = selection.locationCorrectionReason;
  }

  selectFile(event: Event): void {
    this.selectedFile = (event.target as HTMLInputElement).files?.[0] ?? null;
  }

  async upload(side: ClientDocumentSide): Promise<void> {
    if (!this.client || !this.selectedFile) return;
    const confirmed = await this.confirmation.ask({
      title: 'Guardar documento',
      message: `Se guardará una nueva versión del ${side === 'FRONT' ? 'anverso' : 'reverso'}.`,
      detail: 'La versión anterior permanecerá en el historial y la acción quedará auditada.',
      confirmLabel: 'Guardar versión'
    });
    if (!confirmed) return;
    this.uploading = true;
    this.customersApi.uploadClientDocument(
      this.clientId,
      side,
      this.selectedFile,
      clientDocumentUploadMetadata(this.client, this.expiresOn)
    ).pipe(finalize(() => {
      this.uploading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.toast.success('Documento guardado y auditado.');
        this.selectedFile = null;
        this.loadDocuments();
      },
      error: (error) => this.toast.error(clientDetailApiErrorMessage(
        error,
        'No pudimos guardar el documento.'
      ))
    });
  }

  openDocument(document: ClientIdentityDocument): void {
    this.customersApi.clientDocumentContent(document.id).subscribe({
      next: (blob) => {
        this.browserFiles.open(blob);
      },
      error: (error) => this.toast.error(clientDetailApiErrorMessage(
        error,
        'No pudimos abrir el documento.'
      ))
    });
  }

  downloadDocument(document: ClientIdentityDocument): void {
    this.customersApi.clientDocumentContent(document.id, true).subscribe({
      next: (blob) => {
        this.browserFiles.download(blob, document.originalName);
      },
      error: (error) => this.toast.error(clientDetailApiErrorMessage(
        error,
        'No pudimos descargar el documento.'
      ))
    });
  }

  loanStatusLabel(status: string): string {
    return clientLoanStatusLabel(status);
  }
  money(value: number, currency: string): string { return formatMoney(value, currency); }
  date(value?: string | null): string {
    return clientDetailDate(value);
  }
  fileSize(bytes: number): string {
    return clientDocumentFileSize(bytes);
  }
  dateTime(value: string): string {
    return clientDetailDateTime(value);
  }
  approvalActionLabel(action: string): string {
    return clientApprovalActionLabel(action);
  }
  approvalStatusLabel(status: Client['approvalStatus']): string {
    return clientApprovalStatusLabel(status);
  }
  locationTypeLabel(value: string): string {
    return clientLocationTypeLabel(value);
  }
  locationStatusLabel(value: string): string {
    return clientLocationStatusLabel(value);
  }
  locationAddress(location: GeolocationRecord): string {
    return clientLocationAddress(location);
  }
}

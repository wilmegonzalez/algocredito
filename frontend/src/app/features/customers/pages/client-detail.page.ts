import { CollateralValuationLinkComponent } from '../../../shared/components/collateral-valuation-link.component';
import { EconomicGroupLinkComponent } from '../../../shared/components/economic-group-link.component';
import { OpeningNavigationService } from '../../../shared/services/opening-navigation.service';
import { ClientEmailPreferenceComponent } from '../../communications/components/client-email-preference.component';
import { ClientIncomeComponent } from '../components/client-income.component';
import { ClientEditDialogComponent } from '../components/client-edit-dialog.component';
import { CommonModule } from '@angular/common';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { ChangeDetectorRef, Component, DestroyRef, inject, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { finalize, type Observable, type Subscription } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { formatMoneyText } from '../../accounts/accounts.labels';
import { AccessibleTablesDirective } from '../../../shared/ui/accessible-tables.directive';
import { AccountsApi } from '../../accounts/accounts-api.service';
import type { AccountsTotal } from '../../accounts/accounts.models';
import { MoneyPipe } from '../../../shared/format/format.pipes';
import {
  LucideArrowLeft as ArrowLeft,
  LucideDownload as Download,
  LucideEye as Eye,
  LucideHandCoins as HandCoins,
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
import type { Client, ClientApprovalEvent, ClientGuaranteesPage, ClientIdentityDocument, ClientLoansResponse } from '../models/customers.models';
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
import { BusinessSavingsComponent } from '../../accounts/components/business-savings.component';
import { ClientAccountsPanelComponent } from '../../accounts/components/client-accounts-panel.component';
import { clientDisplayName, ClientNamePipe } from '../../../shared/format/client-name';
import { ClientCompanyFileComponent } from '../components/client-company-file.component';
import { ClientCompanyStructureComponent } from '../components/client-company-structure.component';
import { ClientRepresentationPowersComponent } from '../components/client-representation-powers.component';
import { ClientBeneficialOwnersComponent } from '../components/client-beneficial-owners.component';
import { ClientKybSummaryComponent } from '../components/client-kyb-summary.component';
import { ClientBusinessFinancingComponent } from '../components/client-business-financing.component';
import { ClientPowerLimitsComponent } from '../components/client-power-limits.component';

@Component({
  standalone: true,
  imports: [CollateralValuationLinkComponent, EconomicGroupLinkComponent, BusinessSavingsComponent, ClientNamePipe, ClientCompanyFileComponent, ClientCompanyStructureComponent, ClientRepresentationPowersComponent, ClientKybSummaryComponent, ClientBusinessFinancingComponent, ClientPowerLimitsComponent, ClientBeneficialOwnersComponent,
    ClientEmailPreferenceComponent,
    CommonModule,
    MoneyPipe, AccessibleTablesDirective,
    ClientIncomeComponent,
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
  readonly openingNavigation=inject(OpeningNavigationService);

  private readonly destroyRef = inject(DestroyRef);
  private readonly accountsApi = inject(AccountsApi);
  private clientRequest?: Subscription;
  private branchesRequest?: Subscription;
  private sectionRequest?: Subscription;
  private readonly loadedSections = new Set<ClientDetailTab>();
  sectionLoading = false;
  sectionError = '';
  savings: AccountsTotal[] = [];
  guarantees: ClientGuaranteesPage = { items: [], page: 1, hasMore: false };

  readonly formatSavingsAmount = formatMoneyText;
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
  private readonly recentLease = this.recents.capture();
  private readonly initialLocationState = createClientLocationState();
  readonly icons = { ArrowLeft, Download, Eye, FileCheck, HandCoins, Landmark, Upload };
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

  readonly complianceReturn=this.openingNavigation.read()?.complianceReturn ?? null;
  readonly openingReturn=this.openingNavigation.read()?.opening ?? null;
  get canReturnToOpening(){return this.openingReturn?.clientId===this.clientId;}
  ngOnInit(): void {
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      const section = this.route.snapshot.queryParamMap?.get('seccion');
      this.tab = section === 'documents' && this.canViewDocuments ? 'documents'
        : section === 'accounts' && this.canViewAccounts ? 'accounts'
        : section === 'approval' && this.canReturnToOpening ? 'approval'
        // K3: el expediente KYB enlaza directamente a las secciones societarias de la empresa.
        : section === 'structure' || section === 'representation' || section === 'beneficial' || section === 'financing' ? section : 'general';
      this.selectedFile = null;
      this.editing = false;
      this.loanStatus = '';
      this.revealSection = this.tab !== 'general';
      this.load();
    });
  }

  selectTab(tab: ClientDetailTab): void {
    if (this.tab === tab) return;
    this.sectionRequest?.unsubscribe();
    this.sectionError = '';
    this.tab = tab;
    this.loadSection();
  }

  onTabKeydown(event: KeyboardEvent): void {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const current = event.target as HTMLElement;
    const tabs = Array.from((event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const index = tabs.indexOf(current as HTMLButtonElement);
    if (index < 0) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : (index + tabs.length + (event.key === 'ArrowRight' ? 1 : -1)) % tabs.length;
    tabs[next].focus();
    tabs[next].click();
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
      label: clientDisplayName(client),
      caption: clientDocumentLabel(client),
      route: `/clientes/${client.id}`
    }, this.recentLease);
  }

  get favoriteLabel(): string {
    if (!this.client) return '';
    return clientDisplayName(this.client);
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
        approvalStatus: this.client.approvalStatus,
        partyType: this.client.partyType
      }),
      (permission) => this.session.hasPermission(permission)
    );
  }

  get canViewIncome(): boolean {
    return this.session.hasPermission('clients.income.view');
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
  registered(value?: string | null): string { return value?.trim() || 'No registrado'; }
  /** K1: cliente empresa. Sin el campo (respuestas antiguas) es persona. */
  get isCompany(): boolean { return this.client?.partyType === 'COMPANY'; }
  /** K2: secciones societarias de una empresa, en el orden en que se trabajan. */
  readonly companySections: ReadonlyArray<{ tab: ClientDetailTab; title: string; hint: string }> = [
    { tab: 'structure', title: 'Estructura', hint: 'Socios, cadena de propiedad, gerencia y control' },
    { tab: 'representation', title: 'Representación', hint: 'Poderes, vigencia y quién puede actuar' },
    { tab: 'beneficial', title: 'Beneficiarios finales', hint: 'Cálculo, revisión y aprobación' },
    { tab: 'financing', title: 'Financiamiento', hint: 'Requisitos y análisis financiero de la empresa' }
  ];
  get canCreateLoan(): boolean { return this.session.hasPermission('loans.create'); }
  get canViewPayments(): boolean { return this.session.hasPermission('payments.view'); }
  get canViewSavings(): boolean { return this.session.hasPermission('accounts.view'); }
  get canViewGuarantees(): boolean {
    return this.canViewLoans && this.session.hasPermission('guarantees.view');
  }
  get canViewLoans(): boolean { return this.session.hasPermission('loans.view'); }
  get canViewDocuments(): boolean { return this.session.hasPermission('clients.documents.view'); }

  get canViewBusinessSavings() { return this.session.hasPermission('accounts.view') && this.session.hasPermission('clients.compliance.view'); }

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
    this.clientRequest?.unsubscribe();
    this.sectionRequest?.unsubscribe();
    this.branchesRequest?.unsubscribe();
    this.loadedSections.clear();
    this.savings = [];
    this.branches = [];
    this.locations = [];
    this.documents = [];
    this.approvalHistory = [];
    this.loans = createEmptyClientLoansResponse();
    this.guarantees = { items: [], page: 1, hasMore: false };
    this.sectionError = '';
    this.client = null;
    if (!this.clientId) {
      this.loading = false;
      this.error = 'Identificador de cliente inválido.';
      return;
    }
    this.loading = true;
    this.error = '';
    this.clientRequest = this.customersApi.client(this.clientId).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => { this.loading = false; this.cdr.markForCheck(); })
    ).subscribe({
      next: (client) => {
        this.client = client;
        this.rememberVisit(client);
        this.loadSection();
        this.revealRequestedSection();
        if (this.canTransferBranch) {
          this.branchesRequest = this.organizationApi.branches(false, 1, 100)
            .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
              next: ({ items }) => { this.branches = activeClientBranches(items); this.cdr.markForCheck(); },
              error: () => this.toast.error('No pudimos cargar las sucursales para el traslado.')
            });
        }
      },
      error: (error) => { this.error = clientDetailApiErrorMessage(error, 'No pudimos cargar el expediente del cliente.'); }
    });
  }

  loadSection(): void {
    if (!this.client || this.loadedSections.has(this.tab)) return;
    switch (this.tab) {
      case 'general':
        if (this.canViewSavings) this.readSection(this.accountsApi.accountsSummary({ clientId: this.client.id }),
          ({ totals }) => { this.savings = totals; });
        break;
      case 'loans': this.loadLoans(1); break;
      case 'documents': this.loadDocuments(); break;
      case 'guarantees': this.loadGuarantees(1); break;
      case 'approval':
        this.readSection(this.customersApi.clientApprovalHistory(this.client.id), (history) => { this.approvalHistory = history; });
        break;
      case 'locations':
        if (this.canViewGeolocation) this.readSection(this.geolocationApi.geolocationRecords(clientGeolocationRecordsQuery(this.client.id)),
          ({ items, map }) => { this.locations = items; this.geolocationMap = map; });
        break;
    }
  }

  private readSection<T>(request: Observable<T>, apply: (response: T) => void): void {
    this.sectionRequest?.unsubscribe();
    const tab = this.tab;
    this.loadedSections.delete(tab);
    this.sectionLoading = true;
    this.sectionError = '';
    this.sectionRequest = request.pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => { this.sectionLoading = false; this.cdr.markForCheck(); })
    ).subscribe({
      next: (response) => { apply(response); this.loadedSections.add(tab); },
      error: (error) => { this.sectionError = clientDetailApiErrorMessage(error, 'No pudimos cargar esta sección.'); }
    });
  }

  loadLoans(page: number): void {
    if (this.canViewLoans && this.tab === 'loans' && this.client) {
      this.readSection(this.customersApi.clientLoans(this.client.id, this.loanStatus, page), (loans) => { this.loans = loans; });
    }
  }

  loadGuarantees(page: number): void {
    if (this.canViewGuarantees && this.tab === 'guarantees' && this.client) {
      this.readSection(this.customersApi.clientGuarantees(this.client.id, page), (guarantees) => { this.guarantees = guarantees; });
    }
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
    if (this.canViewDocuments && this.tab === 'documents' && this.client) {
      this.readSection(this.customersApi.clientDocuments(this.client.id, this.includeHistory), (documents) => { this.documents = documents; });
    }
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
        this.loadedSections.delete('documents');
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

import { ClientLookupComponent } from '../../search/components/client-lookup.component';
import { CashInterestQueueComponent } from '../components/cash-interest-queue.component';
import type { CashDifference } from '../models/cash.models';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { AccessibleTablesDirective } from '../../../shared/ui/accessible-tables.directive';
import {
  ChangeDetectorRef,
  Component,
  DestroyRef,
  inject,
  OnInit
} from '@angular/core';
import type { NgForm } from '@angular/forms';
import {
  REASON_MIN_LENGTH
} from '../../../shared/utils/reason';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { OperationalContextService } from '../../../core/operational-context.service';
import { ActivatedRoute, Router } from '@angular/router';
import type { LucideIconInput } from '@lucide/angular';
import {
  LucideCalendarClock as CalendarClock,
  LucideCreditCard as CreditCard,
  LucideScale as Scale,
  LucideSettings2 as Settings2,
  LucideVault as Vault
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { CashOverviewFacade } from '../application/cash-overview.facade';
import { CashSessionWorkflowFacade } from '../application/cash-session-workflow.facade';
import { CashVaultFacade } from '../application/cash-vault.facade';
import { CASH_GROUPS, cashGroupForSection, type CashWorkspaceSection } from '../domain/cash-navigation';
import { CashActionDialogComponent } from '../components/cash-action-dialog.component';
import {
  CashCashierTransferDialogComponent
} from '../components/cash-cashier-transfer-dialog.component';
import { CashCashierDialogComponent } from '../components/cash-cashier-dialog.component';
import { CashCashierCodeDialogComponent } from '../components/cash-cashier-code-dialog.component';
import { CashCashiersComponent } from '../components/cash-cashiers.component';
import { CashCustodyActionDialogComponent } from '../components/cash-custody-action-dialog.component';
import { CashCustodyOpenDialogComponent } from '../components/cash-custody-open-dialog.component';
import { CashDeliveryConfirmDialogComponent } from '../components/cash-delivery-confirm-dialog.component';
import { CashDeliveryDialogComponent } from '../components/cash-delivery-dialog.component';
import { CashMovementDialogComponent } from '../components/cash-movement-dialog.component';
import { CashOfficerDialogComponent } from '../components/cash-officer-dialog.component';
import { CashOfficersComponent } from '../components/cash-officers.component';
import { CashLimitsComponent } from '../components/cash-limits.component';
import { CashTransfersComponent } from '../components/cash-transfers.component';
import { CashAuditsComponent } from '../components/cash-audits.component';
import { CashDifferencesComponent } from '../components/cash-differences.component';
import { CashDifferenceDialogComponent } from '../components/cash-difference-dialog.component';
import { CashAuditDialogComponent } from '../components/cash-audit-dialog.component';
import { CashAuditCountDialogComponent } from '../components/cash-audit-count-dialog.component';
import { CashAuditResolutionDialogComponent } from '../components/cash-audit-resolution-dialog.component';
import { CashTransferDialogComponent } from '../components/cash-transfer-dialog.component';
import { CashTransferCountDialogComponent } from '../components/cash-transfer-count-dialog.component';
import { CashLimitPolicyDialogComponent } from '../components/cash-limit-policy-dialog.component';
import { CashLimitExceptionDialogComponent } from '../components/cash-limit-exception-dialog.component';
import { CashOpeningDialogComponent } from '../components/cash-opening-dialog.component';
import { CashOverviewComponent } from '../components/cash-overview.component';
import { CashPolicyDialogComponent } from '../components/cash-policy-dialog.component';
import { CashRegisterDialogComponent } from '../components/cash-register-dialog.component';
import {
  CashSessionDetailDialogComponent,
  type CashClosureEvidenceSelection
} from '../components/cash-session-detail-dialog.component';
import { CashSettingsDialogComponent } from '../components/cash-settings-dialog.component';
import { CashVaultDayDialogComponent } from '../components/cash-vault-day-dialog.component';
import { CashVaultFundDialogComponent } from '../components/cash-vault-fund-dialog.component';
import { CashVaultPanelComponent } from '../components/cash-vault-panel.component';
import type {
  CashCashierAssignment,
  CashFundDeliveryDetail,
  CashOfficerAssignment,
  CashVault
} from '../models/cash.models';

@Component({
  standalone: true,
  imports: [ClientLookupComponent,
    PageHeaderComponent,
    CashInterestQueueComponent,
    AccessibleTablesDirective,
    IconComponent,
    CashOverviewComponent,
    CashCashiersComponent,
    CashOfficersComponent,
    CashLimitsComponent,
    CashTransfersComponent,
    CashAuditsComponent,
    CashDifferencesComponent,
    CashDifferenceDialogComponent,
    CashVaultPanelComponent,
    CashSessionDetailDialogComponent,
    CashActionDialogComponent,
    CashMovementDialogComponent,
    CashOpeningDialogComponent,
    CashCashierDialogComponent,
    CashCashierTransferDialogComponent,
    CashCashierCodeDialogComponent,
    CashOfficerDialogComponent,
    CashLimitPolicyDialogComponent,
    CashLimitExceptionDialogComponent,
    CashTransferDialogComponent,
    CashTransferCountDialogComponent,
    CashAuditDialogComponent,
    CashAuditCountDialogComponent,
    CashAuditResolutionDialogComponent,
    CashRegisterDialogComponent,
    CashSettingsDialogComponent,
    CashPolicyDialogComponent,
    CashVaultDayDialogComponent,
    CashVaultFundDialogComponent,
    CashCustodyOpenDialogComponent,
    CashCustodyActionDialogComponent,
    CashDeliveryDialogComponent,
    CashDeliveryConfirmDialogComponent
  ],
  providers: [CashOverviewFacade, CashSessionWorkflowFacade, CashVaultFacade],
  templateUrl: './cash.page.html',
  styleUrl: './cash.page.scss'
})
export class CashPage implements OnInit {
  readonly overview = inject(CashOverviewFacade);
  readonly workflow = inject(CashSessionWorkflowFacade);
  readonly vault = inject(CashVaultFacade);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly route = inject(ActivatedRoute);
  readonly operational = inject(OperationalContextService);
  private readonly router = inject(Router);
  private viewRefreshQueued = false;
  private readonly loadedSections = new Set<CashWorkspaceSection>();
  activeSection: CashWorkspaceSection = 'operation';

  get activeGroup() { return cashGroupForSection(this.activeSection) ?? CASH_GROUPS[0]; }

  get groupSections(): readonly CashWorkspaceNavigationItem[] {
    const group = this.activeGroup;
    return this.sections.filter((section) => group.sections.some((id) => id === section.id));
  }

  onTabKeydown(event: KeyboardEvent, index: number): void {
    const sections = this.groupSections;
    let next: number;
    switch (event.key) {
      case 'Home': next = 0; break;
      case 'End': next = sections.length - 1; break;
      case 'ArrowRight': next = (index + 1) % sections.length; break;
      case 'ArrowLeft': next = (index + sections.length - 1) % sections.length; break;
      default: return;
    }
    event.preventDefault();
    const tabs = (event.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    tabs?.[next]?.focus();
    this.selectSection(sections[next].id);
  }

  get sections(): readonly CashWorkspaceNavigationItem[] {
    const sections: CashWorkspaceNavigationItem[] = [
      { id: 'operation', label: 'Operación', description: 'Caja actual y acciones del día', icon: CreditCard, visible: true },
      { id: 'sessions', label: 'Jornadas', description: 'Aperturas, cierres e historial', icon: CalendarClock, visible: true },
      {
        id: 'reconciliation', label: 'Conciliación', description: 'Arqueos y diferencias', icon: Scale,
        visible: this.overview.canRequestAudits || this.overview.canResolveAudits
          || this.overview.canReviewDifferences || this.overview.canApproveDifferences
          || this.overview.canCloseDifferences
      },
      {
        id: 'cash', label: 'Efectivo', description: 'Bóveda, custodia y transferencias', icon: Vault,
        visible: this.vault.canManageVault || this.vault.canOpenCustody || this.vault.canReviewCustody || this.overview.canOperateSessions
          || this.overview.canRequestTransfers || this.overview.canApproveTransfers
          || this.vault.pendingToConfirm.length > 0 || this.vault.pendingSent.length > 0
      },
      {
        id: 'administration', label: 'Administración', description: 'Cajas, personal y límites', icon: Settings2,
        visible: this.overview.canManage || this.overview.canManageCashiers
          || this.overview.canManageOfficers || this.overview.canManageLimits
          || this.overview.canApproveLimitExceptions
      }
    ];
    return sections.filter((section) => section.visible);
  }

  get activeSectionDescription(): string {
    return this.sections.find((section) => section.id === this.activeSection)?.description ?? '';
  }

  get activeLoading(): boolean {
    switch (this.activeSection) {
      case 'operation': return this.overview.loading || this.overview.loadingSessions
        || this.overview.loadingCashiers || this.workflow.loadingOperationSnapshot;
      case 'sessions': return this.overview.loadingSessionHistory;
      case 'reconciliation': return this.overview.loadingAudits || this.overview.loadingDifferences;
      case 'cash': return this.vault.loading || this.overview.loadingTransfers;
      case 'administration': return this.overview.loadingReferenceData
        || this.overview.loadingCashiers || this.overview.loadingOfficers
        || this.overview.loadingLimitPolicies || this.overview.loadingLimitExceptions;
    }
  }

  ngOnInit(): void {
    this.overview.viewChanges.pipe(
      takeUntilDestroyed(this.destroyRef)
    ).subscribe(() => this.scheduleViewRefresh());
    this.vault.viewChanges.pipe(
      takeUntilDestroyed(this.destroyRef)
    ).subscribe(() => this.scheduleViewRefresh());
    this.route.queryParamMap.pipe(
      takeUntilDestroyed(this.destroyRef)
    ).subscribe((params) => {
      const requested = params.get('vista') as CashWorkspaceSection | null;
      const permitted = this.sections.some((section) => section.id === requested);
      const requestedGroup = CASH_GROUPS.find((group) => group.id === params.get('grupo'));
      const defaultSection = requestedGroup?.defaultSection ?? 'operation';
      const nextSection = permitted && requested ? requested
        : this.sections.some((section) => section.id === defaultSection) ? defaultSection : 'operation';
      this.activateSection(nextSection);
      this.openDeepLink(params.get('sesion'), params.get('diferencia'), params.get('entrega'));
      // «Traspasos» del menú: misma sección de efectivo, desplazada a los traslados.
      if (params.get('foco') === 'traslados') {
        setTimeout(() => document.querySelector('app-cash-transfers')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
      }
    });
  }

  /**
   * Enlace directo desde Mis tareas: abre el expediente sin buscarlo en la
   * lista. Solo identificadores con forma de UUID y una sola vez por
   * navegación; el detalle sigue validando alcance en el servidor.
   */
  private openDeepLink(sessionId: string | null, differenceId: string | null, deliveryId: string | null = null): void {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const key = `${sessionId ?? ''}|${differenceId ?? ''}|${deliveryId ?? ''}`;
    if (key === '||' || key === this.lastDeepLink) return;
    this.lastDeepLink = key;
    if (sessionId && uuid.test(sessionId)) this.workflow.openDetail(sessionId);
    if (differenceId && uuid.test(differenceId)) {
      this.overview.openDifferenceDetail({ id: differenceId } as CashDifference);
    }
    // «Recibir» desde el Inicio: abre el recuento de esa entrega directamente.
    if (deliveryId && uuid.test(deliveryId)) {
      this.vault.beginConfirmDelivery({ id: deliveryId } as CashFundDeliveryDetail);
    }
  }
  private lastDeepLink = '';

  selectSection(section: CashWorkspaceSection): void {
    if (!this.sections.some((item) => item.id === section)) return;
    const group = cashGroupForSection(section);
    if (!group) return;
    this.activateSection(section);
    void this.router.navigate(['/caja'], {
      // Al cambiar de sección a mano, los enlaces profundos ya cumplieron.
      queryParams: { grupo: group.id, vista: section === 'operation' ? null : section,
        foco: null, sesion: null, diferencia: null, entrega: null },
      queryParamsHandling: 'merge'
    });
  }

  selectPaymentLoan(loanId: string | undefined): void {
    if (loanId) void this.router.navigate(['/pagos'], { queryParams: { loanId, accion: 'nuevo' } });
  }

  refreshActiveSection(): void {
    switch (this.activeSection) {
      case 'operation':
        this.overview.refresh();
        this.vault.loadPendingDeliveries();
        if (this.currentActiveSession) {
          this.workflow.loadOperationSnapshot(this.currentActiveSession.id, true);
        }
        break;
      case 'sessions':
        this.overview.loadReferenceData();
        this.overview.loadSessionHistory();
        break;
      case 'reconciliation':
        this.overview.loadReferenceData();
        this.overview.loadReconciliation();
        break;
      case 'cash':
        this.overview.loadReferenceData();
        this.vault.load();
        this.overview.loadCashManagement();
        break;
      case 'administration': this.overview.loadAdministration(); break;
    }
  }

  openPayments(): void {
    void this.router.navigate(['/pagos']);
  }

  openMovement(): void {
    const session = this.currentActiveSession;
    if (session) this.workflow.openMovementForSession(session.id);
  }

  openTransferWorkspace(): void {
    this.selectSection('cash');
  }

  openAuditWorkspace(): void {
    this.selectSection('reconciliation');
  }

  openClosure(): void {
    const session = this.currentActiveSession;
    if (session) this.workflow.openDetail(session.id);
  }

  beginOpeningDelivery(cashier: CashCashierAssignment): void {
    this.overview.showOpening = false;
    this.vault.openDeliveryDialog(cashier, 'OPENING');
  }

  private get currentActiveSession() {
    return this.overview.sessions.find((session) =>
      session.responsibleUserId === this.overview.currentUserId
      && ['PENDING_FUNDING', 'OPEN', 'REOPENED'].includes(session.status)
    ) ?? null;
  }

  private activateSection(section: CashWorkspaceSection): void {
    this.activeSection = section;
    if (this.loadedSections.has(section)) return;
    this.loadedSections.add(section);
    switch (section) {
      case 'operation':
        this.overview.load();
        this.vault.loadPendingDeliveries();
        // El historial de Jornadas tiene su propia consulta paginada: se pide
        // al entrar a esa sección, no se hereda de la operación.
        break;
      case 'sessions':
        this.overview.loadReferenceData();
        this.overview.loadSessionHistory();
        break;
      case 'reconciliation':
        this.overview.loadReferenceData();
        this.overview.loadReconciliation();
        break;
      case 'cash':
        this.overview.loadReferenceData();
        this.vault.load();
        this.overview.loadCashManagement();
        break;
      case 'administration': this.overview.loadAdministration(); break;
    }
  }

  private scheduleViewRefresh(): void {
    if (this.viewRefreshQueued) return;
    this.viewRefreshQueued = true;
    queueMicrotask(() => {
      this.viewRefreshQueued = false;
      if (!this.destroyRef.destroyed) {
        if (this.activeSection === 'operation' && this.currentActiveSession) {
          this.workflow.loadOperationSnapshot(this.currentActiveSession.id);
        }
        this.cdr.detectChanges();
      }
    });
  }

  uploadClosureEvidence(selection: CashClosureEvidenceSelection): void {
    this.workflow.uploadClosureEvidence(selection.event, selection.line);
  }

  saveRegister(form: NgForm): void {
    if (form.invalid || this.overview.saving) {
      form.control.markAllAsTouched();
      this.overview.modalError =
        'Completa sucursal, código, nombre, tipo y moneda.';
      return;
    }
    this.overview.saveRegister();
  }

  saveOpening(form: NgForm): void {
    if (form.invalid || this.overview.saving) {
      form.control.markAllAsTouched();
      this.overview.modalError =
        'Selecciona una caja e indica un fondo inicial válido.';
      return;
    }
    this.overview.saveOpening();
  }

  saveCashierAssign(form: NgForm): void {
    if (form.invalid || this.overview.saving) {
      form.control.markAllAsTouched();
      this.overview.modalError =
        'Selecciona la caja, el cajero y explica el motivo.';
      return;
    }
    this.overview.saveCashierAssign();
  }

  fundCashier(event: { assignment: CashCashierAssignment; deliveryType: 'OPENING' | 'ADDITIONAL' }): void {
    this.vault.openDeliveryDialog(event.assignment, event.deliveryType);
  }

  changeCashierStatus(event: {
    assignment: CashCashierAssignment;
    action: 'DISABLE';
    reason: string;
  }): void {
    this.overview.changeCashierStatus(event.assignment, event.action, event.reason);
  }

  saveSettings(form: NgForm): void {
    if (form.invalid || this.overview.saving) {
      form.control.markAllAsTouched();
      this.overview.modalError =
        'Revisa la configuración e indica el motivo del cambio.';
      return;
    }
    this.overview.saveSettings();
  }

  saveMovement(form: NgForm): void {
    if (!this.workflow.detail || form.invalid || this.workflow.saving) {
      form.control.markAllAsTouched();
      this.workflow.modalError =
        'Completa tipo, dirección, categoría, monto y motivo.';
      return;
    }
    this.workflow.saveMovement();
  }

  submitDetail(form: NgForm): void {
    if (
      !this.workflow.detail
      || form.invalid
      || this.workflow.saving
      || this.workflow.declarationUploading
    ) {
      form.control.markAllAsTouched();
      this.workflow.modalError = 'Completa la declaración antes de enviarla.';
      return;
    }
    this.workflow.submitDetail();
  }

  executeAction(form: NgForm): void {
    if (
      !this.workflow.detail
      || !this.workflow.actionKind
      || form.invalid
      || this.workflow.saving
    ) {
      form.control.markAllAsTouched();
      this.workflow.modalError = `Explica el motivo con al menos ${REASON_MIN_LENGTH} caracteres.`;
      return;
    }
    this.workflow.executeAction();
  }

  savePolicy(form: NgForm): void {
    if (form.invalid || this.vault.saving) {
      form.control.markAllAsTouched();
      this.vault.modalError = 'Indica un porcentaje válido (0-100) y el motivo del cambio.';
      return;
    }
    this.vault.savePolicy();
  }

  saveVaultFund(form: NgForm): void {
    if (form.invalid || this.vault.saving) {
      form.control.markAllAsTouched();
      this.vault.modalError = 'Indica un monto válido y el motivo del movimiento.';
      return;
    }
    this.vault.saveVaultFund();
  }

  saveOpenCustody(form: NgForm): void {
    if (form.invalid || this.vault.saving) return;
    this.vault.saveOpenCustody();
  }

  saveDelivery(form: NgForm): void {
    if (form.invalid || this.vault.saving) {
      form.control.markAllAsTouched();
      this.vault.modalError = 'Completa el motivo y el detalle de denominaciones.';
      return;
    }
    this.vault.syncDeliveryAmount();
    this.vault.saveDelivery();
  }

  confirmDelivery(form: NgForm): void {
    if (form.invalid || this.vault.saving) {
      form.control.markAllAsTouched();
      return;
    }
    this.vault.syncConfirmAmount();
    this.vault.submitConfirmation(() => {
      this.workflow.reloadDetail();
      if (this.activeSection === 'operation') this.overview.refresh();
      if (this.activeSection === 'sessions') this.overview.loadSessionHistory();
    });
  }

  executeCustodyAction(form: NgForm): void {
    if (form.invalid || this.vault.saving) {
      form.control.markAllAsTouched();
      this.vault.modalError = 'Completa la información requerida.';
      return;
    }
    this.vault.executeCustodyAction();
  }

  openVaultDay(event: { vault: CashVault; mode: 'OPEN' | 'CLOSE' }): void {
    this.vault.openVaultDayDialog(event.vault, event.mode);
  }

  saveVaultDay(form: NgForm): void {
    if (form.invalid || this.vault.saving) {
      form.control.markAllAsTouched();
      return;
    }
    this.vault.saveVaultDay();
  }

  openVaultFund(event: { vault: CashVault; mode: 'FUND' | 'WITHDRAW' }): void {
    this.vault.openVaultFundDialog(event.vault, event.mode);
  }

  confirmReceivedDelivery(delivery: CashFundDeliveryDetail): void {
    this.vault.beginConfirmDelivery(delivery);
  }

  /** «Abrir caja» / «Confirmar entrega» desde la apertura o la lista previa al cierre. */
  confirmDeliveryById(deliveryId: string): void {
    this.vault.beginConfirmDelivery({ id: deliveryId } as CashFundDeliveryDetail);
  }

  get canReviewHandoffCustody(): boolean {
    const h = this.workflow.detail?.handoff;
    return !!h?.custodyId && (this.vault.canReviewCustody
      || (this.vault.canOpenCustody && h.custodyOfficerUserId === this.vault.currentUserId));
  }

  openHandoffCustody(id: string): void {
    if (!this.canReviewHandoffCustody || this.workflow.detail?.handoff?.custodyId !== id) return;
    this.workflow.closeDetail();
    this.selectSection('cash');
    this.vault.loadCustodyDetail(id);
  }

  get canRequestHistoricalRecovery(): boolean {
    const detail = this.workflow.detail;
    const handoff = detail?.handoff;
    return detail?.session.status === 'APPROVED' && !!handoff && handoff.amountDue > 0
      && ['CLOSED', 'CANCELLED'].includes(handoff.custodyStatus ?? '')
      && !handoff.pendingDelivery && !handoff.pendingTransfer
      && this.overview.canRequestTransfers && this.overview.canAuthorizeExtraordinaryTransfers;
  }

  openHistoricalRecovery(): void {
    const detail = this.workflow.detail;
    if (!detail?.handoff || !this.canRequestHistoricalRecovery) return;
    const session = detail.session;
    this.workflow.closeDetail();
    this.openTransferWorkspace();
    this.overview.openTransferRequest();
    Object.assign(this.overview.transferRequestDraft, {
      recoverySessionId: session.id, transferType: 'CASHIER_TO_OFFICER',
      sourceBranchId: session.branchId, destinationBranchId: session.branchId,
      senderUserId: session.responsibleUserId, cashRegisterId: session.cashRegisterId,
      amount: detail.handoff.amountDue, isExtraordinary: true
    });
  }

  cancelReturnById(id: string): void {
    void this.vault.cancelDelivery({ id }, () => this.workflow.reloadDetail());
  }

  /** «Revisar diferencia» desde la lista previa al cierre. */
  openDifferenceById(differenceId: string): void {
    this.overview.openDifferenceDetail({ id: differenceId } as CashDifference);
  }

  saveCashierCode(form: NgForm): void {
    if (form.invalid || this.overview.saving) {
      form.control.markAllAsTouched();
      this.overview.modalError = 'Indica un código válido y el motivo del cambio.';
      return;
    }
    this.overview.saveCashierCode();
  }

  saveOfficerAssign(form: NgForm): void {
    if (form.invalid || this.overview.saving) {
      form.control.markAllAsTouched();
      this.overview.modalError =
        'Selecciona la sucursal, la moneda, el oficial y explica el motivo.';
      return;
    }
    this.overview.saveOfficerAssign();
  }

  changeOfficerStatus(event: {
    assignment: CashOfficerAssignment;
    action: 'ENABLE' | 'DISABLE';
    reason: string;
  }): void {
    this.overview.changeOfficerStatus(event.assignment, event.action, event.reason);
  }
}

interface CashWorkspaceNavigationItem {
  id: CashWorkspaceSection;
  label: string;
  description: string;
  icon: LucideIconInput;
  visible: boolean;
}

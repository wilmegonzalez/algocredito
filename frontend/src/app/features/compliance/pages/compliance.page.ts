import { EconomicGroupLinkComponent } from '../../../shared/components/economic-group-link.component';
import { ComplianceTabsComponent } from '../components/compliance-tabs.component';
import { COMPANY_DOCUMENT_CATEGORY_LABELS } from '../../../shared/format/company-document-labels';
import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, OnInit, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Observable, Subscription } from 'rxjs';
import {
  LucideInfo as Info, LucideLock as Lock, LucideShieldCheck as ShieldCheck, LucideTriangleAlert as Alert,
  LucideUserCheck as UserCheck, LucideScrollText as ScrollText, LucideArchive as Archive
} from '@lucide/angular';
import { ConfirmationService } from '../../../core/confirmation.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { FORMAT_PIPES } from '../../../shared/format/format.pipes';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { IconComponent } from '../../../shared/ui/icon.component';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { RISK_PROCEDURES, RISK_RATINGS, parseMatrixContent, parseKybMatrixContent, riskFactorsOf, type AnyRiskMatrix, type RiskOption } from '../domain/risk.models';
import { RiskMatrixEditorComponent } from '../components/risk-matrix-editor.component';
import { RiskFollowUpComponent } from '../components/risk-follow-up.component';
import { ComplianceEvidenceComponent } from '../components/compliance-evidence.component';
import { ComplianceApiService } from '../data-access/compliance-api.service';
import {
  COMPLIANCE_SECTIONS, DESIGNATION_ROLE_LABELS, KIND_LABELS, OBLIGATED_LABELS, POLICY_CATEGORY_LABELS,
  applicability, availabilityLabel, datesValid, eventLabel, recordState, sectionFrom, todayIso, type ComplianceSection
} from '../domain/compliance.logic';
import type {
  ComplianceCatalog, ComplianceEvent, ComplianceOverview, ComplianceProfile, CompliancePolicy, Designation,
  DesignationRole, GovernanceSummary, ObligatedStatus, RetentionRule, RetentionStatus
} from '../domain/compliance.models';

interface ProfileForm {
  jurisdiction: string; institutionType: string; supervisorCode: string; supervisorName: string;
  obligatedStatus: ObligatedStatus | ''; legalBasis: string; effectiveFrom: string; effectiveUntil: string;
}
interface DesignationForm { userId: string; designationRole: DesignationRole; basis: string; validFrom: string; validUntil: string }
interface PolicyForm { code: string; category: string; title: string; summary: string; content: string; effectiveFrom: string; reviewDueOn: string }

/**
 * Cumplimiento (C1). Perfil regulatorio, oficial de cumplimiento, políticas y
 * conservación. El KYC de clientes sigue en su bandeja; aquí solo se resume.
 * El backend decide permisos y separación de funciones: la pantalla solo
 * muestra lo que el servidor permite y explica por qué una acción no aparece.
 */
@Component({
  selector: 'app-compliance-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EconomicGroupLinkComponent,CommonModule, FormsModule, RouterLink, IconComponent, PageHeaderComponent, ComplianceTabsComponent, StatusBadgeComponent, EmptyStateComponent,
    PaginationBarComponent, ComplianceEvidenceComponent, RiskMatrixEditorComponent, RiskFollowUpComponent, ...FORMAT_PIPES],
  templateUrl: './compliance.page.html',
  styleUrls: ['./compliance-workspace.scss', './compliance.page.scss']
})
export class CompliancePage implements OnInit {
  private readonly api = inject(ComplianceApiService);
  private readonly session = inject(SessionService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  private sectionRequest?: Subscription;

  readonly icons = { Info, Lock, ShieldCheck, Alert, UserCheck, ScrollText, Archive };
  readonly sections = COMPLIANCE_SECTIONS;
  readonly obligatedLabels = OBLIGATED_LABELS;
  readonly roleLabels = DESIGNATION_ROLE_LABELS;
  readonly categoryLabels = POLICY_CATEGORY_LABELS;
  readonly categories = Object.keys(POLICY_CATEGORY_LABELS);
  readonly kindLabels = KIND_LABELS;
  readonly recordState = recordState;
  readonly applicability = applicability;
  readonly availabilityLabel = availabilityLabel;
  readonly eventLabel = eventLabel;

  section: ComplianceSection = 'resumen';
  overview: ComplianceOverview | null = null;
  catalog: ComplianceCatalog | null = null;
  profiles: ComplianceProfile[] = [];
  designations: Designation[] = [];
  members: Array<{ userId: string; name: string; canConfirm: boolean; canPropose?: boolean }> = [];
  governance: GovernanceSummary | null = null;
  policies: CompliancePolicy[] = [];
  canPreparePolicies = false;
  retention: { status: RetentionStatus; rules: RetentionRule[] } | null = null;
  events: ComplianceEvent[] = [];
  eventsTotal = 0;
  eventsPage = 1;
  confidential: { hasAccess: boolean; message: string } | null = null;
  get eventsPages(): number { return Math.max(1, Math.ceil(this.eventsTotal / 25)); }

  loading = false;
  error = '';
  formError = '';
  busy = false;

  profileFormOpen = false;
  profileForm: ProfileForm = this.emptyProfileForm();
  private profileKey = crypto.randomUUID();
  designationFormOpen = false;
  designationForm: DesignationForm = this.emptyDesignationForm();
  private designationKey = crypto.randomUUID();
  policyFormOpen = false;
  policyDraftFor: CompliancePolicy | null = null;
  policyForm: PolicyForm = this.emptyPolicyForm();
  private policyKey = crypto.randomUUID();
  expandedPolicy: string | null = null;
  readonly matrixCode = 'C2-RISK-MATRIX';

  readonly kybMatrixCode = 'K3-KYB-RISK-MATRIX';
  readonly savingsPolicyCode = 'K5-BUSINESS-SAVINGS';
  readonly savingsDocumentLabels: Record<string,string> = COMPANY_DOCUMENT_CATEGORY_LABELS;
  get savingsPolicy() { return this.policies.find(policy => policy.code === this.savingsPolicyCode); }
  get editingSavings() { return this.policyForm.code.trim().toUpperCase() === this.savingsPolicyCode; }
  savingsSettings = { preparationEnabled:false, allowPartialScreeningCoverage:false, requiredDocumentCategories:[] as string[] };

  openSavingsPolicy() {
    this.openPolicyForm(this.savingsPolicy ?? null);
    this.policyForm.code = this.savingsPolicyCode;
    this.policyForm.category = 'GOVERNANCE';
  }

  toggleSavingsDocument(category: string, checked: boolean) {
    const docs = this.savingsSettings.requiredDocumentCategories;
    this.savingsSettings.requiredDocumentCategories = checked ? [...docs, category] : docs.filter(item => item !== category);
  }

  get riskPolicy() { return this.policies.find(policy => policy.code === this.matrixCode); }
  get kybRiskPolicy() { return this.policies.find(policy => policy.code === this.kybMatrixCode); }
  get companyMatrix() { return this.policyForm.code.trim().toUpperCase() === this.kybMatrixCode; }
  readonly riskFactorsOf = riskFactorsOf;
  matrixOptions(matrix: AnyRiskMatrix, key: string) {
    return (matrix.factors as Record<string, RiskOption[]>)[key] ?? [];
  }
  updatePolicyCode(code: string) {
    if ((code.trim().toUpperCase() === this.kybMatrixCode) !== this.companyMatrix) this.policyForm.content = '';
    this.policyForm.code = code;
  }
  readonly kybMatrixContent = parseKybMatrixContent;
  editingMatrix = false;
  readonly matrixContent = parseMatrixContent;
  readonly riskProcedures = RISK_PROCEDURES;
  readonly riskRatings = RISK_RATINGS;

  openRiskMatrix(company = false) {
    this.openPolicyForm((company ? this.kybRiskPolicy : this.riskPolicy) ?? null);
    this.policyForm.code = company ? this.kybMatrixCode : this.matrixCode;
    this.policyForm.category = 'RISK';
    this.editingMatrix = true;
  }

  can(permission: string): boolean { return this.session.hasPermission(permission); }
  get userId(): string | undefined { return this.session.session()?.user?.id; }

  ngOnInit(): void {
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      this.section = sectionFrom(params.get('seccion'));
      this.load();
    });
  }

  select(section: ComplianceSection): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { seccion: section }, queryParamsHandling: 'merge' });
  }

  load(): void {
    this.sectionRequest?.unsubscribe();
    this.loading = true;
    this.error = '';
    const done = () => { this.loading = false; this.cdr.markForCheck(); };
    const fail = (error: unknown) => { this.error = apiErrorMessage(error, 'No se pudo cargar Cumplimiento.'); done(); };
    switch (this.section) {
      case 'resumen':
        this.sectionRequest = this.api.overview().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({ next: (overview) => { this.overview = overview; done(); }, error: fail });
        break;
      case 'perfil':
        this.sectionRequest = this.api.profiles().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({ next: (result) => { this.profiles = result.items; done(); }, error: fail });
        if (!this.catalog) this.loadCatalog(this.profileForm.jurisdiction || 'DO');
        break;
      case 'gobierno':
        this.sectionRequest = this.api.designations().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({ next: (result) => {
          this.designations = result.items; this.members = result.members; this.governance = result.summary; done();
        }, error: fail });
        break;
      case 'politicas':
        this.sectionRequest = this.api.policies().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({ next: (result) => { this.policies = result.items; this.canPreparePolicies = result.canPrepare; done(); }, error: fail });
        break;
      case 'conservacion':
        this.sectionRequest = this.api.retention().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({ next: (result) => { this.retention = result; done(); }, error: fail });
        this.loadEvents(this.eventsPage);
        break;
      case 'confidencial':
        this.sectionRequest = this.api.confidentialWorkspace().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
          next: () => { this.confidential = { hasAccess: true, message: '' }; done(); },
          error: (error) => {
            this.confidential = { hasAccess: false, message: apiErrorMessage(error, 'El área confidencial no está disponible para tu usuario.') };
            done();
          }
        });
        break;
    }
  }

  loadCatalog(jurisdiction: string): void {
    if (!/^[A-Za-z]{2}$/.test(jurisdiction)) { this.catalog = null; return; }
    this.api.catalog(jurisdiction.toUpperCase()).subscribe({
      next: (catalog) => { this.catalog = catalog; this.cdr.markForCheck(); },
      error: () => { this.catalog = null; this.cdr.markForCheck(); }
    });
  }

  loadEvents(page: number): void {
    this.eventsPage = page;
    this.api.events(page).subscribe({
      next: (result) => { this.events = result.items; this.eventsTotal = result.total; this.cdr.markForCheck(); },
      error: (error) => { this.error = apiErrorMessage(error, 'No se pudo cargar la bitácora.'); this.cdr.markForCheck(); }
    });
  }

  // --- Perfil regulatorio ---------------------------------------------------
  get latestProfileVersion(): number { return this.profiles[0]?.version ?? 0; }
  get catalogued(): boolean { return !!this.catalog && this.catalog.institutionTypes.length > 0; }
  get selectedType() { return this.catalog?.institutionTypes.find((type) => type.code === this.profileForm.institutionType) ?? null; }
  get pendingProfile(): ComplianceProfile | null { return this.profiles.find((profile) => profile.status === 'PROPOSED') ?? null; }

  openProfileForm(): void {
    const current = this.profiles.find((profile) => profile.status === 'APPROVED');
    this.profileForm = current ? {
      jurisdiction: current.jurisdiction, institutionType: current.institutionType, supervisorCode: current.supervisorCode ?? '',
      supervisorName: current.supervisorCode ? '' : current.supervisorName ?? '', obligatedStatus: current.obligatedStatus,
      legalBasis: current.legalBasis, effectiveFrom: todayIso(), effectiveUntil: current.effectiveUntil ?? ''
    } : this.emptyProfileForm();
    this.profileKey = crypto.randomUUID();
    this.formError = '';
    this.profileFormOpen = true;
    this.loadCatalog(this.profileForm.jurisdiction);
  }

  onInstitutionType(): void {
    const type = this.selectedType;
    if (type?.supervisorCode) this.profileForm.supervisorCode = type.supervisorCode;
  }

  profileFormProblem(): string {
    const form = this.profileForm;
    if (!/^[A-Za-z]{2}$/.test(form.jurisdiction)) return 'Indica el país con su código de dos letras.';
    if (!form.institutionType) return 'Elige el tipo de institución.';
    if (!form.obligatedStatus) return 'Indica la condición regulatoria. Si no está confirmada, elige «Por determinar».';
    if (form.legalBasis.trim().length < 10) return 'Explica el fundamento (al menos 10 caracteres).';
    if (!datesValid(form.effectiveFrom, form.effectiveUntil)) return 'Revisa las fechas de vigencia.';
    return '';
  }

  submitProfile(): void {
    const problem = this.profileFormProblem();
    if (problem) { this.formError = problem; return; }
    const form = this.profileForm;
    this.run(this.api.proposeProfile({
      jurisdiction: form.jurisdiction.toUpperCase(), institutionType: form.institutionType.toUpperCase(),
      supervisorCode: this.catalogued ? (form.supervisorCode || null) : null,
      supervisorName: this.catalogued ? null : (form.supervisorName.trim() || null),
      obligatedStatus: form.obligatedStatus, legalBasis: form.legalBasis.trim(), effectiveFrom: form.effectiveFrom,
      effectiveUntil: form.effectiveUntil || null, expectedVersion: this.latestProfileVersion, idempotencyKey: this.profileKey
    }), 'Perfil propuesto. Otra persona con permiso de aprobación debe decidirlo.', () => { this.profileFormOpen = false; });
  }

  async decideProfile(profile: ComplianceProfile, action: 'approve' | 'reject' | 'withdraw'): Promise<void> {
    const texts = {
      approve: { title: 'Aprobar el perfil regulatorio', confirm: 'Aprobar', tone: 'primary' as const },
      reject: { title: 'Rechazar la propuesta', confirm: 'Rechazar', tone: 'danger' as const },
      withdraw: { title: 'Retirar tu propuesta', confirm: 'Retirar', tone: 'danger' as const }
    }[action];
    const reason = await this.confirmation.askReason({
      title: texts.title, confirmLabel: texts.confirm, tone: texts.tone,
      message: `${profile.institutionTypeLabel ?? profile.institutionType} · ${this.obligatedLabels[profile.obligatedStatus]}`,
      reason: { label: 'Motivo', minLength: 3, maxLength: 2000 }
    });
    if (reason === null) return;
    this.run(this.api.decideProfile(profile.id, action, reason, profile.version), 'Decisión registrada.');
  }

  // --- Oficial de cumplimiento ----------------------------------------------
  openDesignationForm(): void {
    this.designationForm = this.emptyDesignationForm();
    this.designationKey = crypto.randomUUID();
    this.formError = '';
    this.designationFormOpen = true;
  }

  get designationPreparationMessage(): string {
    const count = this.designationConfirmers(this.userId, this.designationForm.userId);
    if (!count) return 'Aún falta una persona con permiso para confirmar esta propuesta. Puedes guardarla como pendiente.';
    const accounts = count === 1 ? 'cuenta elegible' : 'cuentas elegibles';
    return `Hay ${count} ${accounts} para confirmar esta propuesta.`;
  }

  designationConfirmers(proposerId: string | undefined, designeeId: string): number {
    return this.members.filter((member) =>
      member.userId !== designeeId && (member.canConfirm || (member.canPropose && member.userId === proposerId))
    ).length;
  }

  submitDesignation(): void {
    const form = this.designationForm;
    if (!form.userId) { this.formError = 'Elige a la persona designada.'; return; }
    if (form.basis.trim().length < 10) { this.formError = 'Indica el acta o resolución que respalda la designación.'; return; }
    if (!datesValid(form.validFrom, form.validUntil)) { this.formError = 'Revisa las fechas de vigencia.'; return; }
    this.run(this.api.proposeDesignation({
      userId: form.userId, designationRole: form.designationRole, basis: form.basis.trim(),
      validFrom: form.validFrom, validUntil: form.validUntil || null, idempotencyKey: this.designationKey
    }), 'Propuesta registrada. Consulta quién puede confirmarla en la ficha.', () => { this.designationFormOpen = false; });
  }

  async transition(designation: Designation, action: 'confirm' | 'reject' | 'withdraw' | 'revoke'): Promise<void> {
    const self = designation.userId === this.userId;
    const texts = {
      confirm: { title: 'Confirmar la designación', confirm: 'Confirmar', tone: 'primary' as const,
        detail: designation.proposedBy === this.userId
          ? 'Estás confirmando una propuesta que registraste. Ambas acciones quedarán registradas a tu nombre.'
          : 'La designación surtirá efecto según su vigencia. Cada área confidencial comprueba sus propios permisos.' },
      reject: { title: self ? 'Declinar la designación' : 'Rechazar la designación', confirm: self ? 'Declinar' : 'Rechazar', tone: 'danger' as const, detail: '' },
      withdraw: { title: 'Retirar tu propuesta', confirm: 'Retirar', tone: 'danger' as const, detail: '' },
      revoke: { title: self ? 'Renunciar al cargo' : 'Revocar la designación', confirm: self ? 'Renunciar' : 'Revocar', tone: 'danger' as const,
        detail: 'El acceso al área confidencial termina de inmediato. La historia se conserva.' }
    }[action];
    const reason = await this.confirmation.askReason({
      title: texts.title, confirmLabel: texts.confirm, tone: texts.tone, detail: texts.detail || undefined,
      message: `${designation.userName} · ${this.roleLabels[designation.designationRole]}`,
      reason: { label: action === 'confirm' ? 'Constancia de la revisión' : 'Motivo', minLength: 3, maxLength: 2000 }
    });
    if (reason === null) return;
    this.run(this.api.transitionDesignation(designation.id, action, reason, designation.version), 'Designación actualizada.');
  }

  /** Por qué no aparece «Confirmar» para una designación pendiente. */
  confirmBlockedReason(designation: Designation): string {
    if (designation.canConfirm) return '';
    if (designation.userId === this.userId) return 'Eres la persona designada: la confirma otra persona.';
    return 'Para confirmar una propuesta ajena necesitas el permiso de confirmación.';
  }

  // --- Políticas -----------------------------------------------------------
  openPolicyForm(policy: CompliancePolicy | null): void {
    this.policyDraftFor = policy;
    this.editingMatrix = policy?.code === this.matrixCode || policy?.code === this.kybMatrixCode;
    const base = policy?.current ?? policy?.versions[0] ?? null;
    this.policyForm = base ? {
      code: policy!.code, category: policy!.category, title: base.title, summary: base.summary, content: base.content,
      effectiveFrom: todayIso(), reviewDueOn: base.reviewDueOn ?? ''
    } : this.emptyPolicyForm();
    this.savingsSettings = { preparationEnabled:false, allowPartialScreeningCoverage:false, requiredDocumentCategories:[] };
    if (this.editingSavings && base) {
      try {
        const saved = JSON.parse(base.content) as Partial<typeof this.savingsSettings>;
        this.savingsSettings = { ...this.savingsSettings, ...saved };
      } catch { /* Leave preparation disabled when the archived format cannot be read. */ }
    }
    this.policyKey = crypto.randomUUID();
    this.formError = '';
    this.policyFormOpen = true;
  }

  submitPolicy(): void {
    const form = this.policyForm;
    if (!this.policyDraftFor && !/^[A-Za-z0-9][A-Za-z0-9-]{1,39}$/.test(form.code)) { this.formError = 'El código admite letras, números y guiones (2 a 40).'; return; }
    if (form.title.trim().length < 3 || form.summary.trim().length < 3) { this.formError = 'Completa el título y el resumen.'; return; }
    if (this.companyMatrix && !parseKybMatrixContent(form.content)) {
      this.formError = 'Completa la matriz KYB con al menos un factor y claves válidas y únicas.'; return;
    }
    if (this.editingSavings) {
      const { preparationEnabled, allowPartialScreeningCoverage, requiredDocumentCategories } = this.savingsSettings;
      form.content = JSON.stringify({ schema:'business-savings-v1', preparationEnabled, allowPartialScreeningCoverage, requiredDocumentCategories });
    }
    if (form.content.trim().length < 10) { this.formError = 'Escribe el contenido de la política.'; return; }
    if (!datesValid(form.effectiveFrom, form.reviewDueOn)) { this.formError = 'La fecha de revisión no puede ser anterior a la vigencia.'; return; }
    const content = { title: form.title.trim(), summary: form.summary.trim(), content: form.content.trim(),
      effectiveFrom: form.effectiveFrom, reviewDueOn: form.reviewDueOn || null, idempotencyKey: this.policyKey };
    const request = this.policyDraftFor
      ? this.api.draftPolicyVersion(this.policyDraftFor.id, { ...content, expectedVersion: this.policyDraftFor.latestVersion })
      : this.api.createPolicy({ ...content, code: form.code.toUpperCase(), category: form.category });
    this.run(request, 'Borrador guardado. Otra persona con permiso de aprobación debe aprobarlo.', () => { this.policyFormOpen = false; });
  }

  async transitionPolicy(version: { id: string; version: number; title: string }, action: 'approve' | 'reject' | 'withdraw' | 'revoke'): Promise<void> {
    const texts = {
      approve: { title: 'Aprobar la política', confirm: 'Aprobar', tone: 'primary' as const },
      reject: { title: 'Rechazar el borrador', confirm: 'Rechazar', tone: 'danger' as const },
      withdraw: { title: 'Retirar tu borrador', confirm: 'Retirar', tone: 'danger' as const },
      revoke: { title: 'Revocar la política vigente', confirm: 'Revocar', tone: 'danger' as const }
    }[action];
    const reason = await this.confirmation.askReason({
      title: texts.title, confirmLabel: texts.confirm, tone: texts.tone, message: `${version.title} · versión ${version.version}`,
      reason: { label: 'Motivo', minLength: 3, maxLength: 2000 }
    });
    if (reason === null) return;
    this.run(this.api.transitionPolicyVersion(version.id, action, reason, version.version), 'Política actualizada.');
  }

  // --- Común ---------------------------------------------------------------
  private run(request: Observable<unknown>, success: string, after?: () => void): void {
    if (this.busy) return;
    this.busy = true;
    this.formError = '';
    request.subscribe({
      next: () => { this.busy = false; after?.(); this.toast.success(success); this.load(); },
      error: (error) => {
        this.busy = false;
        this.formError = apiErrorMessage(error, 'No se pudo completar la acción.');
        this.toast.error(this.formError);
        this.cdr.markForCheck();
      }
    });
  }

  detailText(event: ComplianceEvent): string {
    const reason = event.detail['reason'];
    return typeof reason === 'string' ? reason : '';
  }

  private emptyProfileForm(): ProfileForm {
    return { jurisdiction: 'DO', institutionType: '', supervisorCode: '', supervisorName: '', obligatedStatus: '',
      legalBasis: '', effectiveFrom: todayIso(), effectiveUntil: '' };
  }
  private emptyDesignationForm(): DesignationForm {
    return { userId: '', designationRole: 'PRINCIPAL', basis: '', validFrom: todayIso(), validUntil: '' };
  }
  private emptyPolicyForm(): PolicyForm {
    return { code: '', category: 'PROGRAM', title: '', summary: '', content: '', effectiveFrom: todayIso(), reviewDueOn: '' };
  }
}

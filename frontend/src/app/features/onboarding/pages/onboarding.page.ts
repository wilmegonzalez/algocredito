import { Component, ChangeDetectorRef, DestroyRef, ElementRef, HostListener, OnInit, ViewChild, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, forkJoin, of, finalize } from 'rxjs';
import { moduloDeRuta } from '../../../core/plan-modules';
import { SessionService } from '../../../core/session.service';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { OnboardingApiService } from '../data-access/onboarding-api.service';
import { ONBOARDING_STEPS, type OnboardingStep, type OnboardingCommand, type OnboardingStatus } from '../models/onboarding.models';
import { AccountsApi } from '../../accounts/accounts-api.service';
import { OrganizationApiService } from '../../organization/data-access/organization-api.service';
import type { CompanySettings } from '../../organization/models/organization.models';
import { ReadinessApiService } from '../../readiness/data-access/readiness-api.service';
import type { SetupReadiness, ReadinessItem } from '../../readiness/models/readiness.models';
@Component({ standalone: true, imports: [RouterLink, PageHeaderComponent], templateUrl: './onboarding.page.html', styleUrl: './onboarding.page.scss' })
export class OnboardingPage implements OnInit {
  private readonly accounts = inject(AccountsApi);
  accountsAvailable: boolean | null = null;
  private readonly organization = inject(OrganizationApiService);
  private readonly readinessApi = inject(ReadinessApiService);
  organizationData: CompanySettings | null = null;
  readiness: SetupReadiness | null = null;
  readonly returnParams = { returnTo: '/configuracion-inicial' };
  private reading = false;
  private readonly actionPermissions: Record<string, string> = {
    '/configuracion/empresa': 'organization.view', '/configuracion/sucursales': 'branches.view',
    '/usuarios': 'team.view', '/roles': 'roles.view', '/productos-prestamo': 'loan-products.view',
    '/caja': 'cash.view', '/perfil': '', '/clientes': 'clients.view', '/suscripcion': 'subscription.view'
  };
  canOpen(path: string) {
    if(path==='/configuracion/cuentas') return this.has('accounts.view') && (this.has('organization.manage') || this.has('audit.view'));
    const module = moduloDeRuta(path);
    if (module && this.session.moduleExcludedByPlan(module)) return false;
    if (path === '/caja' && !this.readiness?.cashModuleEnabled) return false;
    const permission = this.actionPermissions[path];
    return permission !== undefined && (!permission || this.has(permission));
  }
  get requiredItems() { return this.readiness?.items.filter(item => item.key !== 'loans.approvalPolicy' && item.severity === 'REQUIRED' && item.status !== 'NOT_APPLICABLE') ?? []; }
  get operationalItems() { return this.readiness?.items.filter(item => item.status !== 'NOT_APPLICABLE' && item.key !== 'documents.receiptNumbering' && !['company.identity', 'company.contact', 'branch.main', 'security.owner', 'security.users', 'security.roles', 'company.taxId'].includes(item.key)) ?? []; }
  itemParams(item: ReadinessItem) {
    const sections: Record<string, string> = { 'loans.approvalPolicy': 'credit', 'company.businessHours': 'security', 'email.configured': 'communications', 'cash.registers': 'administration', 'cash.operationalProfiles': 'administration', 'cash.vault': 'cash', 'cash.denominations': 'administration', 'payments.methods': 'administration' };
    return { ...this.returnParams, ...(sections[item.key] ? { vista: sections[item.key] } : {}), ...(item.key==='company.operator'?{seccion:'habilitacion'}:{}) };
  }
  canOpenItem(item: ReadinessItem) {
    return Boolean(item.action) && (item.key !== 'security.ownerMfa' || this.session.session()?.isTenantOwner === true) && this.canOpen(item.action!);
  }
  itemLabel(item: ReadinessItem) { return item.key === 'security.ownerMfa' ? 'Verificación de acceso del propietario' : item.label; }
  itemDetail(item: ReadinessItem) {
    if (item.key === 'documents.receiptNumbering') return 'La numeración se asigna automáticamente al registrar los recibos.';
    if (item.key === 'email.configured') return this.readiness?.emailEnabled ? 'Configura el correo saliente y comprueba el envío.' : 'El correo saliente está deshabilitado y no bloquea la operación.';
    if (item.key === 'loans.approvalPolicy') return 'Existen condiciones iniciales. Revisa que correspondan a tu actividad; este estado no acredita una revisión humana.';
    if (item.key === 'documents.requirements') return 'Revisa en cada producto qué documentos se solicitan antes de desembolsar. La existencia de un producto no acredita esta revisión.';
    return item.detail;
  }
  itemStatus(item: ReadinessItem) {
    if (item.key === 'loans.approvalPolicy' || item.key === 'documents.requirements') return 'Revisión manual pendiente';
    if (item.status === 'PENDING' && item.action && !this.canOpenItem(item)) return 'Bloqueado · requiere acceso o configuración';
    return item.status === 'OK' ? 'Completado' : item.status === 'NOT_APPLICABLE' ? 'No aplica' : item.severity === 'RECOMMENDED' ? 'Opcional · pendiente' : 'Pendiente'; }
  stepStatus(step: OnboardingStep): string {
    if(step==='COMPANY'&&this.data?.facts.operatorSetupReady===false)return 'Pendiente · institución operadora';
    if (step === 'COMPANY') return this.data?.requirements.company ? 'Datos básicos completos' : this.has('organization.manage') ? 'En progreso · faltan datos' : 'Bloqueado · requiere permisos';
    if (step === 'BRANCHES') return this.data?.requirements.branches ? 'Completado' : 'Pendiente';
    if (step === 'TEAM' || step === 'SETTINGS') return this.skipped(step) ? 'Opcional · para después' : this.reviewed(step) ? 'Opcional · revisado' : 'Opcional';
    return this.reviewed(step) ? 'Revisado' : 'Pendiente';
  }
  get isPerson() { return this.organizationData?.entityType === 'PERSON'; }
  private readonly api = inject(OnboardingApiService);
  private readonly session = inject(SessionService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  @ViewChild('stepTitle')
  private title?: ElementRef<HTMLElement>;
  readonly steps = ONBOARDING_STEPS;
  readonly labels: Record<OnboardingStep, string> = { WELCOME: 'Bienvenida', COMPANY: 'Tu empresa', BRANCHES: 'Sucursales', TEAM: 'Tu equipo', SETTINGS: 'Preferencias iniciales', SUMMARY: 'Todo a tu alcance' };
  data: OnboardingStatus | null = null;
  loading = true;
  busy = false;
  error = '';
  get step(): OnboardingStep { return this.data?.progress?.step ?? 'WELCOME'; }
  get index() { return this.steps.indexOf(this.step); }
  get completed() { return Boolean(this.data?.progress?.completedAt); }
  get percent() { return this.requiredItems.length ? Math.round(this.requiredItems.filter(item => item.status === 'OK').length / this.requiredItems.length * 100) : 0; }
  get canContinue() { return this.step === 'COMPANY' ? this.data?.requirements.company : this.step === 'BRANCHES' ? this.data?.requirements.branches : true; }
  get optional() { return this.step === 'TEAM' || this.step === 'SETTINGS'; }
  /**
   * Pasos que el servidor exige antes de finalizar (misma regla que COMPLETE):
   * los obligatorios revisados y los opcionales revisados u omitidos. Se puede
   * llegar al resumen saltando pasos desde la lista; sin esto, «Finalizar»
   * estaba activo y el servidor lo rechazaba.
   */
  get pendingSteps(): OnboardingStep[] {
    return (['WELCOME', 'COMPANY', 'BRANCHES', 'TEAM', 'SETTINGS'] as const).filter(step => !this.reviewed(step));
  }
  get canComplete() {
    const ready = this.data?.requirements;
    return Boolean(ready?.company && ready.branches && ready.team) && this.pendingSteps.length === 0;
  }
  get branchLimit() { return this.session.session()?.subscription?.entitlements?.limits.branches; }
  has(permission: string) { return this.session.hasPermission(permission); }
  reviewed(step: OnboardingStep) { return this.data?.progress?.reviewed.includes(step) || this.data?.progress?.skipped.some(item => item === step); }
  skipped(step: OnboardingStep) { return this.data?.progress?.skipped.some(item => item === step); }
  ngOnInit() { this.load(); }
  @HostListener('window:focus')
  refreshOnReturn() { if (!this.busy) this.load(); }
  /** Primera carga: se muestra el aviso de consulta. Al volver a la pestaña se actualiza sin vaciar la guía mientras llega la respuesta. */
  refreshing = false;
  load() {
    if (this.busy || this.reading) return;
    this.reading = true;
    if (this.data) this.refreshing = true;
    else this.loading = true;
    this.error = '';
    this.cdr.markForCheck();
    forkJoin({ guide: this.api.status(),
      accounts: this.has('accounts.view') ? this.accounts.availability().pipe(catchError(() => of(null))) : of(null),
      organization: this.has('organization.view') ? this.organization.organizationSettings().pipe(catchError(() => of(null))) : of(null),
      readiness: this.has('organization.view') ? this.readinessApi.setupStatus().pipe(catchError(() => of(null))) : of(null)
    }).pipe(finalize(() => { this.reading = false; this.loading = false; this.refreshing = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: result => { this.data = result.guide; this.accountsAvailable = result.accounts?.commercial.available ?? null; this.organizationData = result.organization; this.readiness = result.readiness; }, error: err => {
        // Una lectura fallida descarta lo anterior: no se avanza con datos viejos.
        this.data = null; this.readiness = null; this.organizationData = null; this.accountsAvailable = null;
        this.error = apiErrorMessage(err, 'No pudimos consultar tu configuración.'); } });
  }
  act(action: OnboardingCommand['action'], step?: OnboardingStep) {
    if(this.busy || this.loading)
      return;
    this.busy = true;
    this.error = '';
    this.api.update({ action, step, revision: this.data?.progress?.revision ?? 0 })
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: data => { this.data = data; this.cdr.detectChanges(); this.title?.nativeElement.focus(); }, error: err => {
          // Otra ventana avanzó la guía: se trae lo guardado para que el siguiente clic no vuelva a chocar.
          if ((err as { error?: { code?: string } })?.error?.code === 'ONBOARDING_CONFLICT') {
            this.busy = false;
            this.load();
            this.error = 'La guía se actualizó en otra ventana. Te mostramos lo último guardado.';
            return;
          }
          this.error = apiErrorMessage(err, 'No pudimos guardar el avance. Vuelve a consultar antes de continuar.');
        }
      });
  }
}

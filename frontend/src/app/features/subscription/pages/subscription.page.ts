import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { money } from '../../../shared/format/number-format';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { afterNextRender, ChangeDetectorRef, Component, ElementRef, inject, Injector, OnInit, OnDestroy, ViewChild } from '@angular/core';
import { finalize, firstValueFrom, forkJoin, of, switchMap, type Subscription } from 'rxjs';
import {
  LucideCheck as Check, LucideCreditCard as CreditCard, LucideCircleGauge as CircleGauge,
  LucideShieldCheck as ShieldCheck, LucideSparkles as Sparkles,
  LucideLock as Lock, LucideRefreshCw as RefreshCw
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { SessionService } from '../../../core/session.service';
import { NOMBRE_MODULO } from '../../../core/plan-modules';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { SubscriptionApiService } from '../data-access/subscription-api.service';
import type {
  AlgoBackBillingOverview, BillingCycle, BillingOverview, SubscriptionDetails, SubscriptionPlan,
  BillingUiState, DevSimulationInput, PaymentMethodAvailability
} from '../models/subscription.models';
import { apiErrorMessage, presentationForMessage } from '../../../shared/utils/ui-error';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { AlgoBackPaymentHistoryComponent } from '../components/algoback-payment-history.component';
import { AlgoBackPaymentMethodsComponent } from '../components/algoback-payment-methods.component';
import { paymentStatusLabel, subscriptionStatusLabel } from '../domain/subscription-presentation';

@Component({
  standalone: true,
  imports: [PageHeaderComponent, CommonModule, FormsModule, IconComponent, StatusBadgeComponent, AlgoBackPaymentMethodsComponent, AlgoBackPaymentHistoryComponent],
  templateUrl: './subscription.page.html',
  styleUrl: './subscription.page.scss'
})
export class SubscriptionPage implements OnInit, OnDestroy {
  tab: 'plan' | 'methods' | 'history' = 'plan';
  historyVisited = false;
  readonly subscriptionTabs = [
    {id:'plan' as const,label:'Plan y consumo',description:'Plan actual y límites'},
    {id:'methods' as const,label:'Métodos de pago',description:'Tarjetas de la suscripción'},
    {id:'history' as const,label:'Historial de pagos',description:'Pagos y comprobantes'}
  ];
  selectTab(tab: 'plan' | 'methods' | 'history'): void {
    this.tab=tab;if(tab==='history')this.historyVisited=true;this.cdr.markForCheck();
  }
  tabKeydown(event: KeyboardEvent, index: number): void {
    const keys=['ArrowRight','ArrowLeft','Home','End'];if(!keys.includes(event.key))return;
    event.preventDefault();
    const next=event.key==='Home'?0:event.key==='End'?2:(index+(event.key==='ArrowRight'?1:2))%3;
    this.selectTab(this.subscriptionTabs[next].id);
    (event.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus();
  }
  @ViewChild('plansHeading')
  private plansHeading?: ElementRef<HTMLElement>;

  @ViewChild(AlgoBackPaymentMethodsComponent)
  private paymentMethodsComponent?: AlgoBackPaymentMethodsComponent;

  private readonly subscriptionApi = inject(SubscriptionApiService);
  private readonly session = inject(SessionService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly injector = inject(Injector);
  readonly icons = { Check, CreditCard, CircleGauge, ShieldCheck, Sparkles, Lock, RefreshCw };
  private recoveryPollTimer:number|null=null;
  private recoveryPollStartedAt:number|null=null;
  private destroyed=false;
  private overviewRequest?: Subscription;
  private subscriptionRequest?: Subscription;
  loading = true;
  subscription: SubscriptionDetails | null = null;
  plans: SubscriptionPlan[] = [];
  error = '';
  /**
   * Mensual o anual. Cambia la oferta; contratar requiere resumen del backend
   * y consentimiento explícito, con el ciclo congelado durante la confirmación.
   */
  billingCycle: BillingCycle = 'MONTHLY';
  planChangeApply:'inmediato'|'proximo_ciclo'='proximo_ciclo';
  billing: BillingOverview | null = null;
  billingBusy = false;
  private resumeConfirmationOpen = false;
  paymentMethodAvailability: PaymentMethodAvailability = 'UNKNOWN';
  private chargeOperationId: string | null = null;
  get minimumPaidPlanRecommendation():{name:string;priceMonthly:number;currency?:string}|null {
    const recommended=this.subscription?.minimumPaidPlan;
    if(this.algoBackBilling)return this.plans.find(plan=>plan.code===recommended?.code)??null;
    return recommended??null;
  }
  get canManageSubscription(): boolean { return this.session.hasPermission('subscription.manage'); }
  uiState: BillingUiState = 'LOADING';
  simulation: DevSimulationInput = { plan: 'ESSENTIAL', cycle: 'MONTHLY', status: 'ACTIVE', usage: { users: 0, clients: 0, loans: 0, branches: 0, loanProducts: 0 } };
  readonly usageFields = [ { key: 'users', label: 'Usuarios' }, { key: 'clients', label: 'Clientes' }, { key: 'loans', label: 'Préstamos activos' }, { key: 'branches', label: 'Sucursales' }, { key: 'loanProducts', label: 'Productos' } ] as const;

  applySimulation(reset = false): void {
    if (this.billingBusy || this.uiState !== 'LOCAL_DEV_SIMULATION' || !this.canManageSubscription) return;
    this.billingBusy = true;
    this.subscriptionApi.simulate(reset ? { reset: true } : this.simulation).pipe(finalize(() => { this.billingBusy = false; this.cdr.detectChanges(); })).subscribe({
      next: () => this.load(), error: error => { this.toast.error(apiErrorMessage(error, 'No se pudo aplicar la simulación.')); }
    });
  }

  get algoBackBilling(): AlgoBackBillingOverview | null {
    return this.billing?.authority === 'ALGOBACK' ? this.billing : null;
  }

  get internalAccess(): boolean {
    return this.algoBackBilling?.billingMode === 'INTERNAL';
  }

  get canCancelRenewal(): boolean {
    const billing = this.algoBackBilling;
    return Boolean(!this.internalAccess && !billing?.stateConfirmationPending && !billing?.initialChargeOperationId && billing?.subscriptionLinked
      && billing.provisioningStatus === 'READY'
      && billing.state === 'activa'
      && billing.freshness === 'FRESH');
  }

  get showResumeSubscription(): boolean {
    const billing = this.algoBackBilling;
    return Boolean(this.canManageSubscription && !this.internalAccess && billing?.subscriptionLinked
      && (billing.state === 'cancelada_pendiente' || billing.state === 'suspendida'));
  }

  get resumeBlockedMessage(): string {
    const billing = this.algoBackBilling;
    if (!this.showResumeSubscription || !billing) return '';
    if (billing.stateConfirmationPending || billing.pendingOperation || billing.initialChargeOperationId) {
      return 'Hay una solicitud o un cobro por confirmar. Usa «Actualizar estado» antes de reactivar.';
    }
    if (billing.cardDeletionWindowExpiresAt || billing.contractBlockedReason === 'CARD_MANAGEMENT_IN_PROGRESS') {
      return this.cardDeletionWindowMessage(billing.cardDeletionWindowExpiresAt);
    }
    if (billing.initialPayment === 'PENDING' || billing.initialPayment === 'DECLINED') {
      return 'AlgoBack aún no confirma el cobro inicial. Actualiza el estado antes de reactivar.';
    }
    if (billing.freshness !== 'FRESH' || !['READY', 'PAYMENT_SETUP_PENDING'].includes(billing.provisioningStatus)) {
      return 'Actualiza el estado para confirmar si la suscripción puede reactivarse.';
    }
    return '';
  }

  private cardDeletionWindowMessage(expiresAt?: string | null): string {
    const expiry = expiresAt ? new Date(expiresAt) : null;
    const until = expiry && Number.isFinite(expiry.getTime())
      ? ' hasta el ' + expiry.toLocaleString('es-DO', { dateStyle: 'medium', timeStyle: 'short' })
      : '';
    return `La gestión de tarjetas aún está vigente: la autorización de eliminación sigue activa${until}. Al vencer, usa «Actualizar estado» para continuar.`;
  }

  get canResumeSubscription(): boolean {
    return this.showResumeSubscription && !this.resumeBlockedMessage;
  }

  get canSelectPaidPlan(): boolean {
    const billing = this.algoBackBilling;
    if (!this.canManageSubscription || this.internalAccess || !billing || this.paymentMethodAvailability !== 'AVAILABLE') return false;
    if (billing.updatedContractEnabled && (!billing.subscriptionLinked || ['cancelada', 'expirada'].includes(billing.state ?? ''))) {
      return billing.canContract === true;
    }
    if (!billing.subscriptionLinked) {
      return billing.provisioningStatus === 'TENANT_CREATED' && billing.freshness === 'ABSENT';
    }
    return Boolean(billing.updatedContractEnabled && billing.freshness === 'FRESH'
      && !billing.stateConfirmationPending && !billing.pendingOperation && !billing.pendingChange
      && billing.state === 'activa' && billing.provisioningStatus === 'READY'
      && billing.initialPayment === 'APPROVED'
      && (this.planChangeApply === 'inmediato' || billing.nextBillingOn));
  }

  get planSelectionMessage(): string {
    const billing = this.algoBackBilling;
    if (this.canSelectPaidPlan) return '';
    if (!this.canManageSubscription) return 'No tienes permisos para administrar la suscripción.';
    if (!billing) return 'La información de facturación no está disponible.';
    if (this.showResumeSubscription) {
      return 'Reactiva la suscripción en Gestión de la suscripción. El cambio de plan estará disponible cuando se confirme la renovación.';
    }
    const contracting = !billing.subscriptionLinked || ['cancelada', 'expirada'].includes(billing.state ?? '');
    if (contracting && (billing.cardDeletionWindowExpiresAt || billing.contractBlockedReason === 'CARD_MANAGEMENT_IN_PROGRESS')) {
      return this.cardDeletionWindowMessage(billing.cardDeletionWindowExpiresAt);
    }
    if (billing.stateConfirmationPending || billing.pendingOperation || billing.contractBlockedReason === 'RECONCILIATION_REQUIRED' && contracting) {
      return 'Hay una solicitud o un cobro por confirmar. Usa «Actualizar estado» antes de continuar.';
    }
    if (billing.pendingChange) return 'Ya tienes un cambio de plan pendiente. Consulta cuándo se aplicará en el resumen.';
    if (!contracting && !billing.updatedContractEnabled) {
      return 'Para cambiar de plan necesitamos confirmar previamente los importes y las condiciones de facturación.';
    }
    if (!contracting && billing.freshness !== 'FRESH') return 'Actualiza el estado de la suscripción antes de cambiar de plan.';
    if (!contracting && billing.initialPayment === 'PENDING') return 'Estamos confirmando el pago. Puedes actualizar su estado.';
    if (!contracting && billing.initialPayment === 'DECLINED') return 'El cobro inicial fue rechazado. La suscripción no habilita acceso de pago.';
    if (this.paymentMethodAvailability === 'NONE') return contracting
      ? 'Para contratar un plan, primero debes registrar una tarjeta.'
      : 'Para cambiar de plan necesitas una tarjeta activa y vigente. Revisa Métodos de pago.';
    if (this.paymentMethodAvailability === 'UNKNOWN') return 'Comprobando tus métodos de pago...';
    if (this.paymentMethodAvailability === 'ERROR') return 'No pudimos comprobar tus métodos de pago.';
    if (this.paymentMethodAvailability === 'INELIGIBLE') return 'Tu tarjeta no está disponible para esta operación. Agrega otra tarjeta de pago.';
    if (this.paymentMethodAvailability === 'UNVERIFIED') return 'Tu tarjeta no está verificada. Registra una tarjeta mediante la verificación bancaria.';
    if (this.paymentMethodAvailability === 'UNCONFIRMED') return 'Todavía no pudimos confirmar una tarjeta verificada y disponible.';
    if (!contracting && this.planChangeApply === 'proximo_ciclo' && !billing.nextBillingOn) {
      return 'El próximo ciclo requiere una fecha de renovación confirmada. Actualiza el estado.';
    }
    if (!contracting) return 'Para cambiar de plan necesitamos un plan activo con pago y condiciones de facturación confirmados.';
    return 'La información de facturación todavía no permite elegir un plan.';
  }

  get showPaymentMethodPlanAction(): boolean {
    return this.canManageSubscription && !this.internalAccess && !this.canSelectPaidPlan
      && this.algoBackBilling?.paymentMethodActions?.canAdd !== false
      && !this.showResumeSubscription && !this.algoBackBilling?.stateConfirmationPending
      && !this.algoBackBilling?.cardDeletionWindowExpiresAt
      && !['AVAILABLE','UNKNOWN','RESTRICTED'].includes(this.paymentMethodAvailability);
  }

  get paymentMethodPlanActionLabel(): string {
    return ['ERROR','UNCONFIRMED'].includes(this.paymentMethodAvailability) ? 'Reintentar' : 'Agregar tarjeta';
  }

  /** Lleva al usuario a los planes sin cambiar la ruta actual de Angular. */
  scrollToPlans(): void {
    this.selectTab('plan');
    // Closing the dialog restores its trigger's focus during destruction.
    // Navigate after rendering so that restoration cannot override the target.
    afterNextRender(()=>{
      const heading = this.plansHeading?.nativeElement;
      heading?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
      heading?.focus({preventScroll:true});
    },{injector:this.injector});
  }

  get subscriptionStatusDisplay(): string {
    return this.subscription
      ? subscriptionStatusLabel(this.subscription.status, this.algoBackBilling?.state)
      : '';
  }

  paymentMethodAvailabilityChanged(value: PaymentMethodAvailability): void {
    this.paymentMethodAvailability = value;
    this.cdr.detectChanges();
  }

  async openPaymentMethods(add = false): Promise<void> {
    // A modal inside a closed native details element is hidden by its ancestor.
    this.selectTab('methods');
    this.cdr.detectChanges();
    await this.paymentMethodsComponent?.open();
    if (add && this.paymentMethodsComponent?.state === 'list' && !this.paymentMethodsComponent.error) {
      await this.paymentMethodsComponent.showAddForm();
    }
  }

  /**
   * Cerrar el modal descarta la comprobación en vuelo; si la página quedó sin
   * resultado se repite la lectura canónica. Una cuenta vinculada con el contrato
   * anterior no recibe sesiones de tarjetas automáticas.
   */
  paymentMethodsClosed(availabilityPending: boolean): void {
    const billing = this.algoBackBilling;
    if (!availabilityPending || this.paymentMethodAvailability !== 'UNKNOWN' || !billing) return;
    if (billing.updatedContractEnabled || !billing.subscriptionLinked) this.retryPaymentMethodCheck();
  }

  retryPaymentMethodCheck(): void {
    if (this.canManageSubscription) void this.paymentMethodsComponent?.precheckActivePaymentMethod();
  }

  paymentMethodPlanAction(): void {
    if (['ERROR','UNCONFIRMED'].includes(this.paymentMethodAvailability)) this.retryPaymentMethodCheck();
    else void this.openPaymentMethods(true);
  }

  /** Actualiza solo la proyección de facturación y mantiene abierto el modal de tarjetas. */
  refreshBillingOverview(): void {
    if (this.destroyed || this.loading) return;
    this.overviewRequest?.unsubscribe();
    this.overviewRequest = this.subscriptionApi.billing().subscribe({
      next: billing => {
        this.billing = billing;
        this.cdr.detectChanges();
      },
      error: () => { /* La vista conserva el último estado y las acciones exigen datos frescos. */ }
    });
  }

  ngOnInit(): void {
    this.load();
  }
  ngOnDestroy():void {
    this.destroyed=true;
    this.overviewRequest?.unsubscribe();
    this.subscriptionRequest?.unsubscribe();
    if(this.recoveryPollTimer!==null)window.clearTimeout(this.recoveryPollTimer);
  }
  private scheduleSignupConfirmation():void {
    const billing=this.algoBackBilling;
    if(!billing?.updatedContractEnabled||!['SIGNUP','PAYMENT'].includes(billing.pendingOperation?.type??'')) {
      if(this.recoveryPollTimer!==null)window.clearTimeout(this.recoveryPollTimer);
      this.recoveryPollTimer=null;this.recoveryPollStartedAt=null;return;
    }
    if(billing.reconciliation?.status==='BLOCKED')return;
    this.recoveryPollStartedAt??=Date.now();
    if(this.destroyed||this.recoveryPollTimer!==null||Date.now()-this.recoveryPollStartedAt>=180_000)return;
    this.recoveryPollTimer=window.setTimeout(async()=>{
      this.recoveryPollTimer=null;
      if(this.destroyed||!['SIGNUP','PAYMENT'].includes(this.algoBackBilling?.pendingOperation?.type??''))return;
      try {await firstValueFrom(this.subscriptionApi.reconcileAlgoBackBilling());}
      catch { /* An unreadable result remains pending; never submit or charge again. */ }
      if(!this.destroyed)this.load();
    },30_000);
  }

  /** `refreshCatalog`: el Reintentar pide el catálogo a AlgoBack de nuevo. */
  load(refreshCatalog = false): void {
    if (this.destroyed) return;
    this.overviewRequest?.unsubscribe();
    this.subscriptionRequest?.unsubscribe();
    this.loading = true;
    this.error = '';
    this.uiState = 'LOADING';
    this.paymentMethodAvailability = 'UNKNOWN';
    this.subscriptionRequest = this.subscriptionApi.billing(true).pipe(switchMap(billing => {
      this.billing = billing;
      this.uiState = billing.authority === 'ALGOBACK' ? 'AVAILABLE' : billing.state;
      if (billing.authority === 'LOCAL' && billing.simulation) {
        const { plan, cycle, status, usage } = billing.simulation;
        this.simulation = { plan, cycle, status, usage: { ...usage } };
      }
      return billing.authority === 'LOCAL' && billing.state === 'ON_PREMISES_DISABLED'
        ? of({ subscription: null, plans: [] as SubscriptionPlan[], billing })
        : forkJoin({
          subscription: this.subscriptionApi.subscription(),
          plans: refreshCatalog && billing.authority === 'ALGOBACK'
            ? this.subscriptionApi.refreshPlans() : this.subscriptionApi.plans(),
          billing: of(billing)
        });
    }),
      finalize(() => {
        this.loading = false;
        if (!this.destroyed) this.cdr.detectChanges();
      })
    ).subscribe({
      next: ({ subscription, plans, billing }) => {
        this.subscription = subscription;
        this.plans = plans;
        this.billing = billing;
        this.scheduleSignupConfirmation();
        if(billing.authority==='ALGOBACK'&&billing.updatedContractEnabled) {
          this.paymentMethodAvailability=billing.paymentMethodCheck?.chargeable===true?'AVAILABLE'
            :billing.paymentMethodCheck?.chargeable===false?'NONE':'ERROR';
        }
        const current = this.session.session();
        if (current && subscription) this.session.save({ ...current, subscription });
      },
      error: (error) => {
        this.uiState = (this.billing?.authority === 'ALGOBACK' || error?.error?.code?.startsWith('ALGOBACK_'))
          && (error.status === 0 || error.status === 429 || error.status >= 500) ? 'REMOTE_ERROR' : 'CONFIGURATION_ERROR';
        this.error = apiErrorMessage(error, 'No pudimos cargar la suscripción.');
      }
    });
  }
  /**
   * Los cupos que aplican ahora mismo: los de la prueba durante la prueba, los
   * del plan fuera de ella.
   *
   * Antes esto solo devolvía algo durante la prueba, porque fuera de ella el
   * backend mandaba ceros y la pantalla no podía distinguir «no cabe ninguno»
   * de «sin tope». Ahora `null` significa sin límite y se pinta como tal.
   */
  get quotas(): {
    label: string; used: number; limit: number | null;
  }[] {
    const suscripcion = this.subscription;
    const effective = suscripcion?.entitlements;
    const limites = effective ? { ...effective.limits, loans: effective.limits.activeLoans }
      : suscripcion?.planRestrictions?.limits;
    if (!suscripcion || !limites) return [];
    const enPrueba = (effective?.scope ?? suscripcion.planRestrictions?.scope) === 'TRIAL';
    // Las sucursales salen siempre: desde la 099 también los planes de pago
    // tienen techo, y antes solo se veían durante la prueba.
    return [
      {
        label: 'USUARIOS',
        used: suscripcion.userCount,
        limit: limites.users
      },
      {
        label: enPrueba ? 'PRÉSTAMOS ACTIVOS EN LA PRUEBA' : 'PRÉSTAMOS ACTIVOS',
        used: suscripcion.activeLoanCount,
        limit: limites.loans
      },
      {
        label: 'CLIENTES',
        used: suscripcion.clientCount,
        limit: limites.clients
      },
      {
        label: 'SUCURSALES',
        used: suscripcion.branchCount,
        limit: limites.branches
      },
      {
        label: 'PRODUCTOS DE PRÉSTAMO',
        used: suscripcion.loanProductCount,
        limit: limites.loanProducts === undefined ? 0 : limites.loanProducts
      }
    ];
  }

  /*
   * Los módulos bloqueados, con el nombre del menú y el plan que los activa.
   *
   * El backend manda claves (`accounting`), no etiquetas: es él quien decide
   * qué está bloqueado, y esta pantalla solo lo nombra. El plan que hace falta
   * también viene del backend, porque el catálogo vive en la base de datos.
   * Una clave sin traducción se omite en vez de enseñarse cruda.
   */
  get blockedModules(): {
    key: string; label: string; requiredPlan: { code: string; name: string } | null;
  }[] {
    const ascensos = this.subscription?.moduleUpgrades ?? {};
    return (this.subscription?.entitlements
      ? Object.entries(this.subscription.entitlements.features).filter(([, enabled]) => !enabled).map(([key]) => key)
      : this.subscription?.planRestrictions?.blockedModules ?? [])
      .filter((clave) => Boolean(NOMBRE_MODULO[clave]))
      .map((clave) => ({
        key: clave,
        label: NOMBRE_MODULO[clave]!,
        requiredPlan: ascensos[clave] ?? null
      }));
  }

  /**
   * Qué ofrece un plan, en una línea: usuarios, cartera y clientes.
   *
   * Se dice «préstamos activos», no «préstamos»: el cupo es de cartera viva y
   * liquidar uno libera sitio. Llamarlo «préstamos» a secas hacía pensar que
   * era un total histórico.
   */
  planSummary(plan: SubscriptionPlan): string {
    const usuarios = plan.maxUsers
      ? `${plan.maxUsers} usuario${plan.maxUsers === 1 ? '' : 's'}`
      : 'Usuarios ilimitados';
    const prestamos = plan.maxActiveLoans
      ? `${plan.maxActiveLoans} préstamos activos`
      : 'Préstamos ilimitados';
    const clientes = plan.maxClients
      ? `${plan.maxClients} clientes`
      : 'Clientes ilimitados';
    const sucursales = plan.maxBranches
      ? `${plan.maxBranches} sucursal${plan.maxBranches === 1 ? '' : 'es'}`
      : 'Sucursales ilimitadas';
    return `${usuarios} · ${prestamos} · ${clientes} · ${sucursales}`;
  }

  /**
   * Lo que se paga cada mes con el ciclo elegido.
   *
   * El anual se guarda como total del año y aquí se divide, en vez de guardar
   * los dos números: guardar ambos deja que se contradigan, y la pantalla
   * mostraría un ahorro que no cuadra con el precio de al lado.
   */
  monthlyEquivalent(plan: SubscriptionPlan): number {
    if (this.billingCycle === 'MONTHLY' || !plan.priceYearly) {
      return plan.priceMonthly;
    }
    return plan.priceYearly / 12;
  }

  /** Lo que se ahorra al año pagando por adelantado, o cero si no aplica. */
  yearlySavings(plan: SubscriptionPlan): number {
    if (!plan.priceYearly) return 0;
    return Math.max(0, plan.priceMonthly * 12 - plan.priceYearly);
  }

  get anyPlanHasYearly(): boolean {
    return this.plans.some((plan) => Boolean(plan.priceYearly));
  }

  isCurrentPlanSelection(plan:SubscriptionPlan):boolean {
    return !this.historicalSubscription&&plan.code===this.subscription?.planCode
      && (!this.algoBackBilling?.updatedContractEnabled||this.billingCycle===(this.algoBackBilling.cycle==='anual'?'YEARLY':'MONTHLY'));
  }

  async changePlan(plan: SubscriptionPlan): Promise<void> {
    if (!this.canSelectPaidPlan || this.billingBusy || this.isCurrentPlanSelection(plan)) return;
    const cycle = this.billingCycle;
    const apply=this.planChangeApply;
    this.billingBusy = true; this.cdr.detectChanges();
    try {
      const result = await firstValueFrom(this.algoBackBilling?.updatedContractEnabled?this.subscriptionApi.previewPlan(plan.id,cycle,apply):this.subscriptionApi.previewPlan(plan.id, cycle));
      const preview = result.authority === 'ALGOBACK' ? result.selectionPreview : null;
      if (!preview || !preview.canSubmit || (preview.mode !== 'CREATE' && !this.algoBackBilling?.updatedContractEnabled)
          || preview.planId !== plan.id || preview.cycle !== cycle
          || preview.firstChargeOn !== null || preview.methodId === null) {
        switch (preview?.blockedReason) {
          case 'ALGOBACK_RENEWAL_UNCONFIRMED':
            this.toast.info('El próximo ciclo requiere una fecha de renovación confirmada. Actualiza el estado.');
            break;
          case 'ALGOBACK_COMMAND_IN_PROGRESS':
          case 'ALGOBACK_RECONCILIATION_REQUIRED':
            this.toast.info('Hay una solicitud por confirmar. Usa «Actualizar estado» antes de continuar.');
            break;
          case 'ALGOBACK_CARD_MANAGEMENT_IN_PROGRESS':
            this.toast.info(this.cardDeletionWindowMessage());
            break;
          case 'ALGOBACK_FIRST_CHARGE_DATE_EXPIRED':
            this.toast.info('La fecha de primer cobro requiere revisión antes de contratar.');
            break;
          default:
            this.toast.info('No pudimos confirmar las condiciones de facturación. Actualiza el estado e inténtalo nuevamente.');
        }
        return;
      }
      const confirmed = await this.confirmation.ask({
        title: preview.mode==='CHANGE'?'Confirmar cambio de plan':'Confirmar contratación',
        message: preview.mode==='CHANGE'?`Cambiarás de ${this.subscription?.planName??''} a ${preview.planName}, modalidad ${cycle==='YEARLY'?'anual':'mensual'}.`:`Contratarás ${preview.planName} con modalidad ${cycle === 'YEARLY' ? 'anual' : 'mensual'}.`,
        summary: [
          {label: 'Plan', value: preview.planName},
          {label: 'Modalidad', value: cycle === 'YEARLY' ? 'Anual' : 'Mensual'},
          {label: 'Precio base del período', value: money(preview.baseAmount, preview.currency), emphasis: true},
          {label: 'Impuestos', value: 'ITBIS 18% aplicado por facturación'},
          {label: 'Total de facturación', value: 'Cobro en DOP al tipo de cambio del proveedor; importe final no cotizado'},
          {label: 'Método de pago', value: preview.paymentMethod ?? 'No confirmado'},
          {label: preview.mode==='CHANGE'?'Aplicación':'Primer cobro',value:preview.mode==='CHANGE'?(apply==='inmediato'?'Inmediata; puede existir prorrateo':'Próximo ciclo'):'Al confirmar la contratación'},
          {label: 'Renovación', value: preview.renewalOn ? this.formatDate(preview.renewalOn) : 'No determinada todavía'}
        ],
        detail: preview.mode==='CHANGE'?(apply==='inmediato'?'El cambio puede generar un prorrateo determinado por facturación; su importe no está cotizado. Los derechos cambiarán tras confirmar la aplicación.':'El cambio se aplicará en la renovación. El precio será el vigente al aplicarse, y los límites actuales se conservan hasta entonces.'):'Al confirmar autorizas la creación y el cobro inicial del plan. El servicio se habilitará después de confirmar el pago aprobado. La renovación seguirá las fechas de facturación; verificar una tarjeta no paga el plan.',
        confirmLabel: preview.mode==='CHANGE'?'Confirmar cambio':'Confirmar contratación'
      });
      if (!confirmed || !this.canSelectPaidPlan) return;
      const availability = await this.paymentMethodsComponent?.precheckActivePaymentMethod() ?? 'UNKNOWN';
      if (availability !== 'AVAILABLE' || !this.canSelectPaidPlan) {
        this.toast.info(this.planSelectionMessage); return;
      }
      const expectedSelection = {baseAmount: preview.baseAmount,
        firstChargeOn: preview.firstChargeOn, methodId: preview.methodId};
      const billing = await firstValueFrom(preview.mode==='CHANGE'?this.subscriptionApi.changePlan(plan.id,cycle,expectedSelection,apply):this.subscriptionApi.changePlan(plan.id, cycle, expectedSelection));
      const payment = billing.authority === 'ALGOBACK' ? billing.initialPayment : undefined;
      if(preview.mode==='CHANGE')this.toast.info(apply==='proximo_ciclo'?'Consulta el estado del cambio programado. Tus límites actuales se conservan.':'Consulta el resultado del cambio y su confirmación de facturación.');
      else if (payment === 'APPROVED' && billing.authority === 'ALGOBACK' && billing.state === 'activa') this.toast.success('Pago confirmado. Tu suscripción está habilitada.');
      else if (payment === 'DECLINED') this.toast.error(billing.authority === 'ALGOBACK' && billing.cancellationPending
        ? 'El cobro fue rechazado. Estamos confirmando la cancelación; no repitas la contratación.'
        : 'El cobro fue rechazado. La cancelación fue confirmada; no se habilitó el servicio.');
      else this.toast.info('Estamos confirmando el pago de tu suscripción. No repitas la contratación.');
      this.load();
    } catch (error) {
      const message=apiErrorMessage(error, 'No pudimos consultar las condiciones de contratación.');
      this.paymentMethodAvailabilityChanged(presentationForMessage(message)?.code === 'ALGOBACK_PAYMENT_METHOD_REQUIRED'
        ? 'INELIGIBLE' : 'ERROR');
      this.toast.error(message);
      if(this.algoBackBilling?.updatedContractEnabled)this.load();
    } finally {
      this.billingBusy = false; this.cdr.detectChanges();
    }
  }

  async chargeNow(): Promise<void> {
    const billing=this.algoBackBilling;
    if (this.internalAccess || !billing || this.billingBusy || !billing.canChargeNow) return;
    const confirmed=await this.confirmation.ask({
      title:billing.initialChargeOperationId?'Resolver cobro pendiente':'Pagar suscripción ahora',
      message:billing.initialChargeOperationId
        ?'Se consultará el resultado del mismo cobro utilizando su solicitud original. No se creará otra suscripción ni otro cobro con una clave diferente.'
        :`Se cobrará el plan ${billing.plan ?? ''} en pesos dominicanos, al precio en USD más ITBIS 18% y la tasa del día.`,
      confirmLabel:'Confirmar cobro'
    });
    if (!confirmed) return;
    const tenantId=this.session.session()?.organization.id;
    if (!tenantId) return;
    const key=`algoback:first-charge:${tenantId}`;
    const operationId=billing.initialChargeOperationId ?? this.chargeOperationId ?? sessionStorage.getItem(key) ?? crypto.randomUUID();
    this.chargeOperationId=operationId;
    sessionStorage.setItem(key,operationId);
    this.billingBusy=true;
    this.subscriptionApi.chargeFirstSubscription(operationId).pipe(finalize(()=>{
      this.billingBusy=false;this.cdr.detectChanges();
    })).subscribe({
      next:result=>{
        sessionStorage.removeItem(key);this.chargeOperationId=null;
        if(result.confirmationPending)this.toast.info('El cobro fue aprobado. Estamos confirmando el registro del pago; no repitas la contratación.');
        else if (result.outcome==='APPROVED') this.toast.success('Cobro aprobado.');
        else this.toast.error('AlgoBack no aprobó el cobro. Revisa la tarjeta.');
        this.load();
      },
      error:error=>{
        if (error.status===402 || error?.error?.code==='ALGOBACK_SUBSCRIPTION_ALREADY_PAID') {
          sessionStorage.removeItem(key);this.chargeOperationId=null;
        }
        this.toast.error(apiErrorMessage(error,'No se pudo confirmar el cobro. Reintenta con la misma solicitud.'));
        this.load();
      }
    });
  }

  async cancelPlan(): Promise<void> {
    if (!this.canCancelRenewal || this.billingBusy) return;
    const confirmed = await this.confirmation.ask({
      title: 'Cancelar suscripción',
      message: 'Se solicitará a AlgoBack cancelar la suscripción.',
      detail: 'El acceso puede finalizar al confirmarse la cancelación. Si se programa para después, conservarás acceso hasta la fecha confirmada.',
      confirmLabel: 'Solicitar cancelación',
      tone: 'danger'
    });
    if (!confirmed) return;
    this.runBillingCommand(
      this.subscriptionApi.cancelPlan(),
      'Cancelación solicitada.',
      'No pudimos solicitar la cancelación.'
    );
  }

  refreshBillingState():void {
    if(!this.canManageSubscription || this.internalAccess || this.billingBusy || !this.algoBackBilling?.subscriptionLinked) return;
    this.runBillingCommand(this.subscriptionApi.reconcileAlgoBackBilling(),
      'Estado de facturación actualizado.','No pudimos actualizar el estado de facturación.');
  }

  async resumePlan(): Promise<void> {
    if (!this.canResumeSubscription || this.billingBusy || this.resumeConfirmationOpen) return;
    this.resumeConfirmationOpen = true;
    try {
      const confirmed = await this.confirmation.ask({
        title: 'Reactivar suscripción',
        message: this.algoBackBilling?.state === 'cancelada_pendiente'
          ? 'Solicitarás retirar la cancelación programada y restablecer la renovación del plan actual.'
          : 'Solicitarás a AlgoBack reactivar el plan actual.',
        confirmLabel: 'Reactivar'
      });
      if (!confirmed || this.destroyed || !this.canResumeSubscription || this.billingBusy) return;
      this.runBillingCommand(
        this.subscriptionApi.resumePlan(),
        'AlgoBack confirmó la reactivación de tu suscripción.',
        'No pudimos reactivar la suscripción.'
      );
    } finally {
      this.resumeConfirmationOpen = false;
    }
  }

  private runBillingCommand(
    request: ReturnType<SubscriptionApiService['changePlan']>,
    success: string,
    failure: string
  ): void {
    this.billingBusy = true;
    request.pipe(finalize(() => {
      this.billingBusy = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: result => {
        if(result.authority==='ALGOBACK' && result.reconciliation?.status==='BLOCKED') this.toast.info('Necesitamos confirmar la solicitud anterior antes de permitir nuevos cambios. No necesitas repetirla.');
        else if((result.authority==='ALGOBACK' && (result.stateConfirmationPending || result.reconciliation?.status==='PENDING')) || ('confirmationPending' in result && result.confirmationPending===true)) this.toast.info('Estamos confirmando tu solicitud. No necesitas repetirla.');
        else this.toast.success(result.state==='cancelada'?'Tu suscripción fue cancelada.':success);
        this.load();
      },
      error: (error) => {this.toast.info(error.status===502||error?.error?.code==='ALGOBACK_RECONCILIATION_REQUIRED'
        ?'Estamos confirmando tu solicitud. No necesitas repetirla.':apiErrorMessage(error,failure));this.load();}
    });
  }

  get historicalSubscription():boolean {
    return ['cancelada','expirada'].includes(this.algoBackBilling?.state??'')
      || ['CANCELLED','EXPIRED'].includes(this.subscription?.status??'');
  }

  get subscriptionHeading():string {
    return this.historicalSubscription?'PLAN ANTERIOR'
      :this.subscription?.status==='TRIALING'?'TU PERÍODO DE PRUEBA':'TU PLAN ACTUAL';
  }

  get reconciliationMessage():string {
    const reconciliation=this.algoBackBilling?.reconciliation;
    if(reconciliation?.status==='BLOCKED') {
      if(reconciliation.missingEvidence==='REQUEST_INTENT')
        return 'No pudimos verificar cuál fue la solicitud original. Es necesario revisar su registro antes de continuar. No necesitas repetirla.';
      if(reconciliation.missingEvidence==='FINAL_CANCELLATION_CONFIRMATION')
        return 'No encontramos una confirmación de cancelación posterior a tu solicitud. El estado «Expirada» no acredita esa cancelación. Solicita la revisión de su confirmación; no necesitas repetirla.';
      if(reconciliation.missingEvidence==='STATE_CONFIRMATION')
        return 'No encontramos una confirmación del cambio solicitado. Es necesario revisar su resultado antes de continuar. No necesitas repetirla.';
      return 'No pudimos confirmar el resultado de la solicitud anterior con la información disponible. Se necesita revisar su confirmación. No necesitas repetirla.';
    }
    if(this.algoBackBilling?.reconciliation?.recoveryRequired)return 'Una operación anterior requiere revisión antes de realizar nuevos cambios.';
    return 'Estamos comprobando una operación anterior. No necesitas repetirla.';
  }

  get billingFacts(): { label: string; value: string; hint?: string }[] {
    const suscripcion = this.subscription;
    if (!suscripcion || this.internalAccess) return [];
    const billing = this.algoBackBilling;
    const facts: { label: string; value: string; hint?: string }[] = [];
    if (suscripcion.status === 'TRIALING') {
      facts.push({
        label: 'La prueba vence',
        value: this.formatDate(suscripcion.trialEndsAt),
        hint: 'Fecha administrada por la aplicación durante la prueba.'
      });
    }
    if (billing?.subscriptionLinked) {
      facts.push({label:'Renovación',value:billing.stateConfirmationPending ? 'Pendiente de confirmación'
        : billing.state === 'cancelada_pendiente' ? 'Cancelada al finalizar el período'
        : ['cancelada','expirada'].includes(billing.state ?? '') ? 'Sin renovación'
        : billing.state === 'activa' ? 'Automática' : 'Pendiente de confirmación'});
    }
    if (billing?.nextBillingOn) {
      facts.push({
        label: this.historicalSubscription?'Fecha histórica de facturación'
          :billing.state === 'cancelada_pendiente' && billing.billingDateStatus==='OVERDUE'?'Fecha de corte informada'
          :billing.state === 'cancelada_pendiente' ? 'Acceso hasta'
          : billing.billingDateStatus === 'OVERDUE' ? 'Fecha de cobro vencida' : 'Próximo cobro',
        value: this.formatDate(billing.nextBillingOn),
      });
    }
    if (billing?.initialPayment) {
      facts.push({label:'Pago inicial',value:billing.initialPayment==='APPROVED'?'Confirmado'
        :billing.initialPayment==='DECLINED'?'Rechazado':'Sin pago confirmado'});
    } else if (billing?.subscriptionLinked && !billing.chargeStatus?.lastPaymentStatus) {
      facts.push({label: 'Pago inicial', value: 'No confirmado'});
    }
    if(billing?.cycleAmount!=null)facts.push({label:'Precio del ciclo contratado',value:money(billing.cycleAmount,billing.currency??'USD'),hint:'Sin impuestos.'});
    else if (billing?.amount != null) {
      facts.push({label: billing.updatedContractEnabled?'Precio mensual contratado':'Importe informado por facturación', value: money(billing.amount, billing.currency ?? 'USD'),
        hint: 'No acredita un cargo ni su liquidación. Tampoco confirma el total anual.'});
    }
    if (billing?.cycle) {
      facts.push({
        label: 'Ciclo',
        value: billing.cycle === 'anual' ? 'Anual' : 'Mensual'
      });
    }
    if (billing?.chargeStatus?.lastPaymentStatus) {
      facts.push({ label: billing.chargeStatus.lastPaymentStatus === 'completado' ? 'Último pago confirmado' : 'Último intento de cobro', value: paymentStatusLabel(billing.chargeStatus.lastPaymentStatus) });
    }
    return facts;
  }

  usage(value: number, max: number | null): number { return max ? Math.min(100, value / max * 100) : Math.min(30, value * 2); }
  get subscriptionCopy(): string {
    const subscription = this.subscription;
    if (!subscription) return '';
    const billing = this.algoBackBilling;
    if(this.internalAccess && !subscription.canWrite)return 'Acceso interno inactivo';
    if(billing?.state==='cancelada') return 'Tu suscripción fue cancelada.';
    if(billing?.state==='expirada') return 'Tu suscripción anterior finalizó.';
    if (billing?.state === 'cancelada_pendiente') {
      if(!subscription.canWrite || billing.billingDateStatus==='OVERDUE') return 'La solicitud de cancelación está confirmada. El acceso de pago no está vigente; falta confirmar su finalización.';
      return `La cancelación está programada. El acceso se conserva hasta el ${this.formatDate(billing.nextBillingOn ?? null)}.`;
    }
    if (subscription.status === 'TRIALING' && subscription.canWrite) {
      return `Vigente hasta el ${this.formatDate(subscription.trialEndsAt)} · ${subscription.daysRemaining} día${subscription.daysRemaining === 1 ? '' : 's'} restante${subscription.daysRemaining === 1 ? '' : 's'}`;
    }
    if (!subscription.canWrite) {
      if (this.internalAccess) return 'Acceso interno inactivo';
      return subscription.readOnlyReason === 'TRIAL_EXPIRED'
        ? `La prueba finalizó el ${this.formatDate(subscription.trialEndsAt)}`
        : 'La suscripción necesita reactivación';
    }
    return 'Suscripción activa';
  }
  formatDate(value: string | null): string {
    if (!value) return 'fecha no disponible';
    /*
     * Una fecha sin hora se lee como fecha, no como instante.
     *
     * `new Date('2026-10-03')` la interpreta como medianoche UTC, y al
     * imprimirla en la zona del navegador —cuatro horas por detrás— sale el 2
     * de octubre. La fecha de corte de una suscripción no puede correrse un
     * día por el huso de quien mira: se arma con las partes tal cual vienen.
     */
    const soloFecha = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    const fecha = soloFecha
      ? new Date(
          Number(soloFecha[1]), Number(soloFecha[2]) - 1, Number(soloFecha[3])
        )
      : new Date(value);
    return fecha.toLocaleDateString('es-DO', { day: 'numeric', month: 'long', year: 'numeric' });
  }
  /**
   * El precio va en la moneda del PLAN, que es dólares desde la migración 097.
   *
   * No es la moneda de la cartera de la empresa: un prestamista dominicano
   * cobra en pesos y paga la suscripción en dólares, y confundirlas mostraba
   * «RD$ 12.00» donde había doce dólares.
   */
  money(value: number, currency?: string): string {
    return money(value ?? 0, currency ?? this.subscription?.currency ?? 'USD');
  }
}

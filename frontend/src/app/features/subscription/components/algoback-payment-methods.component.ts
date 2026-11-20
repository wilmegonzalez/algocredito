import { HttpErrorResponse } from '@angular/common/http';
import { CommonModule } from '@angular/common';
import {
  ChangeDetectorRef, Component, EventEmitter, inject, Input, OnDestroy, OnInit, Output
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { firstValueFrom } from 'rxjs';
import {
  LucideCreditCard as CreditCard, LucideLockKeyhole as Lock, LucidePlus as Plus, LucideShieldCheck as ShieldCheck,
  LucideStar as Star, LucideTrash2 as Trash, LucideX as X
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { ConfirmationService } from '../../../core/confirmation.service';
import { SubscriptionApiService } from '../data-access/subscription-api.service';
import {
  AlgoBackPaymentApiError, AlgoBackPaymentApiService, type AddCardResult,
  type ThreeDsFlow, type ThreeDsStatus, type ThreeDsStep
} from '../data-access/algoback-payment-api.service';
import type {
  AlgoBackBillingOverview, AlgoBackPaymentMethod,
  PaymentMethodAvailability, PaymentSessionPurpose
} from '../models/subscription.models';
import { StatusBadgeComponent, type StatusTone } from '../../../shared/ui/status-badge.component';
import { RowActionsMenuComponent, type RowAction } from '../../../shared/ui/row-actions-menu.component';
import { paymentMethodAvailability } from '../domain/payment-method-availability';
import { cardDigits, cardEntryRules, cardExpirationError, editCardInput, formatCardExpiration, formatCardNumber } from '../domain/card-entry';

type FormattedCardField = 'cardNumber' | 'expiration' | 'cvc';
type CardField = FormattedCardField | 'cardholderName';

type MaskedPaymentMethod = Pick<AlgoBackPaymentMethod,
  'id' | 'brand' | 'last4' | 'isDefault' | 'isActive'>;

type ModalState = 'list' | 'add' | 'method' | 'challenge' | 'processing'
  | 'verified-syncing' | 'pending-confirmation' | 'approved' | 'rejected' | 'expired' | 'error' | 'auth-required';

const READ_RETRY_DELAY_MS = 2500;
const MAX_CONFIRMATION_READS = 3;

@Component({
  selector: 'app-algoback-payment-methods',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent, AccessibleDialogDirective, StatusBadgeComponent, RowActionsMenuComponent],
  templateUrl: './algoback-payment-methods.component.html',
  styleUrl: './algoback-payment-methods.component.scss'
})
export class AlgoBackPaymentMethodsComponent implements OnInit, OnDestroy {
  private readonly api = inject(SubscriptionApiService);
  private readonly remote = inject(AlgoBackPaymentApiService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly cdr = inject(ChangeDetectorRef);

  @Input({ required: true }) billing!: AlgoBackBillingOverview;
  @Input() canContinueToPlans = false;
  @Input() autoCheckPaymentMethods = false;
  @Input() canManagePaymentMethods = true;
  @Output() readonly billingChanged = new EventEmitter<void>();
  @Output() readonly plansRequested = new EventEmitter<void>();
  @Output() readonly paymentMethodAvailabilityChange =
    new EventEmitter<PaymentMethodAvailability>();
  /** Avisa al cerrar si una comprobación de disponibilidad quedó descartada sin resultado. */
  @Output() readonly closed = new EventEmitter<{ availabilityPending: boolean }>();

  readonly icons = { CreditCard, Lock, Plus, ShieldCheck, Star, Trash, X };
  methods: AlgoBackPaymentMethod[] = [];
  private displayedMethods: MaskedPaymentMethod[] = [];
  private hasListedMethods = false;
  private availabilitySequence = 0;
  private lastAvailability: PaymentMethodAvailability | null = null;
  private readonly availabilityTracking =
    this.paymentMethodAvailabilityChange.subscribe(value => { this.lastAvailability = value; });
  private availabilityCheck: Promise<PaymentMethodAvailability> | null = null;
  checkingPaymentMethods = false;
  paymentCheckFailed = false;
  modalOpen = false;
  state: ModalState = 'list';
  busy = false;
  error = '';
  success = '';
  successCardLabel = '';
  threeDsProcessing = false;
  processingChallengeVisible = false;
  private recoveryAllowed = false;
  deleteBlockedByUse = false;
  blockedDeletionId: number | null = null;
  sid = '';
  threeDsStep: ThreeDsStep | null = null;
  frameUrl: SafeResourceUrl | null = null;
  challengeFrameLoaded = false;
  private rawFrameUrl = '';
  private challengeFrameUrl = '';
  private continuedMethod = false;
  private pollTimer: number | null = null;
  private expiryTimer: number | null = null;
  private destroyed = false;
  private generation = 0;
  private newMethodId: number | null = null;
  private verificationConfirmed = false;
  private defaultAttempted = false;
  private defaultConfirmed = false;
  private syncInFlight = false;
  private syncTimer: number | null = null;
  private syncWaitDone: ((valid: boolean) => void) | null = null;

  cardNumber = '';
  expiration = '';
  cvc = '';
  cardholderName = '';
  readonly cardFieldsTouched = new Set<CardField>();

  ngOnInit(): void {
    if (this.autoCheckPaymentMethods && this.canManagePaymentMethods) void this.precheckActivePaymentMethod();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.availabilityTracking.unsubscribe();
    this.cleanupSensitiveState();
  }

  private managementRestricted=false;
  get canListCards():boolean {
    return !this.managementRestricted && (this.billing.paymentMethodActions?.canList
      ?? (!this.billing.stateConfirmationPending && !['cancelada','cancelada_pendiente','expirada'].includes(this.billing.state??'')));
  }
  get canInspectSelectedCard():boolean {
    return Boolean(this.billing.selectedPaymentMethod && this.billing.paymentMethodCheck?.methodId);
  }
  get canAddCard():boolean {return !this.managementRestricted && (this.billing.paymentMethodActions?.canAdd??this.canListCards);}
  get canDeleteCard():boolean {
    const renewalCancelled = !this.billing.subscriptionLinked || ['cancelada_pendiente', 'cancelada', 'expirada'].includes(this.billing.state ?? '');
    return !this.managementRestricted && !this.billing.stateConfirmationPending && renewalCancelled
      && (this.billing.paymentMethodActions?.canDelete ?? !this.billing.subscriptionLinked);
  }
  get canSetDefault():boolean {return !this.managementRestricted && (this.billing.paymentMethodActions?.canMakeDefault??this.canListCards);}
  get cardRestrictionMessage():string {
    if(this.billing.reconciliation?.status==='BLOCKED') return 'La gestión de tarjetas requiere revisar la confirmación de tu solicitud anterior. La tarjeta informada para cobro no autoriza cambios.';
    if(this.billing.stateConfirmationPending) return 'La gestión de tarjetas está protegida mientras se confirma tu solicitud. No necesitas repetirla.';
    if(['cancelada','expirada'].includes(this.billing.state??'')) return 'La consulta completa y los cambios de tarjetas no están disponibles para esta suscripción finalizada. La información histórica no confirma tarjetas disponibles.';
    return 'No pudimos confirmar la autorización para gestionar tus tarjetas. Puedes actualizar el estado de facturación.';
  }

  get deletionRestrictionMessage(): string {
    return this.billing.subscriptionLinked && !['cancelada_pendiente','cancelada','expirada'].includes(this.billing.state ?? '')
      ? 'La eliminación estará disponible cuando canceles la renovación. La fecha de acceso pagado no cambia.'
      : 'No pudimos confirmar la ausencia de obligaciones o cobros pendientes. Actualiza el estado de facturación antes de desvincular una tarjeta.';
  }

  async open(): Promise<void> {
    if (this.busy || !this.canManagePaymentMethods || (!this.canListCards && !this.canInspectSelectedCard)) return;
    this.availabilitySequence++;
    this.modalOpen = true;
    this.successCardLabel = '';
    this.verificationConfirmed = false;
    this.defaultAttempted = false;
    this.defaultConfirmed = false;
    this.state = 'list';
    this.error = '';
    this.success = '';
    this.deleteBlockedByUse = false;
    this.blockedDeletionId = null;
    if (!this.canListCards) {
      // #21 is an authorized read already returned by billing. It is not a
      // full card inventory, registration session or permission to mutate.
      this.safeDetectChanges();
      return;
    }
    this.paymentMethodAvailabilityChange.emit('UNKNOWN');
    await this.startSession('elegir_tarjeta');
    if (!this.error && this.state === 'list') this.billingChanged.emit();
  }

  get canRecoverVerification(): boolean {
    return this.canManagePaymentMethods && this.canListCards && this.recoveryAllowed
      && !this.verificationConfirmed && ['expired', 'error'].includes(this.state);
  }

  async recoverVerification(): Promise<void> {
    if (this.busy || !this.modalOpen || !this.canRecoverVerification) return;
    // A fresh read authorization never replays card registration or mutations.
    this.clearCardFields();
    this.state = 'list';
    await this.startSession('elegir_tarjeta');
  }

  close(): void {
    const availabilityPending = this.lastAvailability === 'UNKNOWN';
    this.modalOpen = false;
    this.cleanupSensitiveState();
    this.closed.emit({ availabilityPending });
  }

  get compactBankProcessing(): boolean {
    return this.state === 'challenge' && this.threeDsProcessing && !this.processingChallengeVisible;
  }

  get verificationIsConfirmed(): boolean { return this.verificationConfirmed; }

  get registeredCardLabel(): string {
    const method = this.displayedMethods.find(item => item.id === this.newMethodId);
    return method ? `${this.brandLabel(method.brand)} •••• ${method.last4}` : '';
  }

  continueToPlans(): void {
    if (this.state !== 'approved' || !this.canContinueToPlans || this.billing.subscriptionLinked) return;
    this.close();
    this.plansRequested.emit();
  }

  async showAddForm(): Promise<void> {
    if (this.busy || this.verificationConfirmed || !this.canManagePaymentMethods || !this.canAddCard) return;
    // Open the form immediately; submit remains blocked until the fresh
    // direct-to-AlgoBack session is ready. The method list was already
    // loaded when the modal opened, so fetching it again here only delayed the
    // form and never started card entry.
    this.state = 'add';
    this.busy = true;
    this.error = '';
    this.success = '';
    this.deleteBlockedByUse = false;
    this.safeDetectChanges();
    await this.startSession('agregar_tarjeta', false);
    this.safeDetectChanges();
  }

  /** Consulta una sesión nueva justo antes de contratar; la lectura solo gobierna la UX. */
  precheckActivePaymentMethod(): Promise<PaymentMethodAvailability> {
    if(this.billing.updatedContractEnabled)return this.checkUpdatedPaymentMethod();
    if(!this.canListCards){this.paymentMethodAvailabilityChange.emit('RESTRICTED');return Promise.resolve('RESTRICTED');}
    if (this.availabilityCheck) return this.availabilityCheck;
    if (this.busy || this.modalOpen || this.destroyed || !this.canManagePaymentMethods) return Promise.resolve('UNKNOWN');
    this.availabilityCheck=this.checkActivePaymentMethod().finally(()=>{this.availabilityCheck=null;});
    return this.availabilityCheck;
  }

  private async checkUpdatedPaymentMethod():Promise<PaymentMethodAvailability> {
    const sequence = ++this.availabilitySequence;
    try {
      const billing=await firstValueFrom(this.api.billing(true));
      if (this.destroyed || sequence !== this.availabilitySequence) return 'UNKNOWN';
      const check=billing.authority==='ALGOBACK'?billing.paymentMethodCheck:null;
      const result:PaymentMethodAvailability=check?.chargeable===true?'AVAILABLE':check?.chargeable===false?'NONE':'ERROR';
      this.paymentMethodAvailabilityChange.emit(result);return result;
    } catch {
      if (this.destroyed || sequence !== this.availabilitySequence) return 'UNKNOWN';
      this.paymentMethodAvailabilityChange.emit('ERROR');return 'ERROR';
    }
  }

  private async checkActivePaymentMethod(): Promise<PaymentMethodAvailability> {
    const generation = this.generation;
    this.availabilitySequence++;
    this.busy = true;
    this.checkingPaymentMethods = true;
    this.paymentCheckFailed = false;
    this.error = '';
    this.paymentMethodAvailabilityChange.emit('UNKNOWN');
    try {
      this.remote.clear();
      const session = await firstValueFrom(this.api.paymentSession('elegir_tarjeta'));
      if (this.destroyed || generation !== this.generation) return 'UNKNOWN';
      this.remote.setSession(session);
      const methods = await this.remote.listPaymentMethods();
      if (this.destroyed || generation !== this.generation) return 'UNKNOWN';
      this.methods = methods;
      this.rememberMethodsForDisplay(methods);
      return await this.emitPaymentMethodAvailability();
    } catch(error) {
      if (this.destroyed || generation !== this.generation) return 'UNKNOWN';
      const code=(error as {error?:{code?:string}})?.error?.code;
      if(code==='ALGOBACK_PAYMENT_SETUP_NOT_ALLOWED'){this.managementRestricted=true;this.paymentMethodAvailabilityChange.emit('RESTRICTED');return 'RESTRICTED';}
      if (!this.destroyed) {
        this.paymentCheckFailed = true;
        this.paymentMethodAvailabilityChange.emit('ERROR');
      }
      return 'ERROR';
    } finally {
      if (generation === this.generation) {
        this.remote.clear(); this.methods = []; this.busy = false;
        this.checkingPaymentMethods = false; this.safeDetectChanges();
      }
    }
  }

  /**
   * Acciones de cada tarjeta en un menú contextual. Las mismas guardas que
   * `makeDefault`/`deletePaymentMethod`; el menú solo las presenta. Eliminar
   * se omite si el backend no lo autoriza y se desactiva con su motivo
   * cuando AlgoBack informó que la tarjeta sigue en uso.
   */
  methodActions(method: AlgoBackPaymentMethod): RowAction[] {
    const actions: RowAction[] = [];
    if (!method.isDefault) {
      const reason = method.isActive === false ? 'La tarjeta está inactiva.'
        : method.isVerified !== true ? 'La tarjeta aún no está verificada.'
        : !this.canSetDefault ? 'No disponible en el estado actual.' : undefined;
      actions.push({ id: 'default', label: 'Marcar predeterminada', icon: this.icons.Star,
        disabled: this.busy || !!reason, disabledReason: reason });
    }
    if (this.canDeleteCard) {
      const inUse = this.blockedDeletionId === method.id;
      actions.push({ id: 'delete', label: 'Eliminar', icon: this.icons.Trash, danger: true,
        disabled: this.busy || inUse, disabledReason: inUse ? 'Esta tarjeta sigue en uso.' : undefined });
    }
    return actions;
  }

  onMethodAction(method: AlgoBackPaymentMethod, action: string): void {
    if (action === 'default') void this.makeDefault(method);
    else if (action === 'delete') void this.deletePaymentMethod(method);
  }

  methodStatusTone(method: AlgoBackPaymentMethod): StatusTone {
    if (method.isActive === false) return 'NEUTRAL';
    if (method.isVerified === false) return 'WARNING';
    return method.isDefault ? 'POSITIVE' : 'INFO';
  }

  get subscriptionCardSummary(): string {
    if (!this.billing.subscriptionLinked) {
      return 'No aplica: todavía no hay una suscripción contratada.';
    }
    return this.billing.recurringCard
      ?`${this.billing.recurringCard}${['cancelada','expirada'].includes(this.billing.state??'')?' · Referencia histórica; disponibilidad no confirmada':''}`
      :'Sin tarjeta recurrente confirmada';
  }

  get registeredPaymentMethodsSummary(): string {
    if (this.checkingPaymentMethods && !this.hasListedMethods) return 'Comprobando tus métodos de pago...';
    if(!this.canListCards && !this.hasListedMethods) return 'Lista no consultada: gestión no permitida en este estado.';
    if (this.paymentCheckFailed && !this.hasListedMethods) return 'No pudimos comprobar tus métodos de pago.';
    if (!this.hasListedMethods) return 'Métodos de pago todavía no consultados.';
    if (this.displayedMethods.length === 0) return 'Sin métodos activos registrados.';
    return this.displayedMethods.map(method =>
      `${this.brandLabel(method.brand)} •••• ${method.last4}${this.maskedMethodStatusLabel(method)}`
    ).join(' · ');
  }

  brandLabel(brand: string): string {
    const value = brand.trim();
    return value ? value.charAt(0).toLocaleUpperCase('es-DO') + value.slice(1) : value;
  }

  methodStatusLabel(method: AlgoBackPaymentMethod): string {
    if (method.isActive === false) return 'Inactiva';
    if (method.isVerified === false) return 'Sin verificar';
    return method.isDefault ? 'Predeterminada' : 'Activa';
  }

  private maskedMethodStatusLabel(method: MaskedPaymentMethod): string {
    if (method.isActive === false) return ' · Inactiva';
    return method.isDefault ? ' · Predeterminada' : ' · Activa';
  }

  async submitCard(): Promise<void> {
    if (this.busy || this.verificationConfirmed || !this.modalOpen || !this.validCardForm) return;
    this.busy = true;
    this.error = '';
    const generation = this.generation;
    const card = {
      cardNumber: cardDigits(this.cardNumber), expiration: this.expiration,
      cvc: this.cvc, nombreTarjetahabiente: this.cardholderName.trim(),
      marcarPredeterminado: true,
      browserInfo: {
        language: navigator.language,
        colorDepth: screen.colorDepth,
        screenWidth: screen.width,
        screenHeight: screen.height,
        timeZone: new Date().getTimezoneOffset()
      }
    };
    try {
      this.newMethodId = null;
      const result = await this.remote.addPaymentMethod(card);
      if (!this.isCurrentFlow(generation)) return;
      this.clearCardFields();
      await this.handleAddResult(result);
    } catch (error) {
      if (!this.isCurrentFlow(generation)) return;
      this.clearCardFields();
      // A lost/malformed POST response may already have registered a method.
      // Close this session; a new attempt must first consult the provider list.
      if (this.isCurrentFlow(generation)) this.fail(error, true);
    } finally {
      if (this.isCurrentFlow(generation)) this.busy = false;
      this.safeDetectChanges();
    }
  }

  async makeDefault(method: AlgoBackPaymentMethod): Promise<void> {
    if(!this.canSetDefault) return;
    if (this.busy || method.isDefault || method.isActive === false || method.isVerified !== true
      || !this.canManagePaymentMethods || !this.methods.some(item=>item.id===method.id)) return;
    this.busy = true;
    this.error = '';
    const generation = this.generation;
    try {
      await this.remote.makeDefault(method.id);
      if (!this.isCurrentFlow(generation)) return;
      await this.loadMethods();
      if (!this.isCurrentFlow(generation)) return;
      if (this.billing.subscriptionLinked) await firstValueFrom(this.api.reconcileAlgoBackBilling());
      if (this.isCurrentFlow(generation)) this.billingChanged.emit();
    } catch (error) { if (this.isCurrentFlow(generation)) this.fail(error, true); }
    finally { if (this.isCurrentFlow(generation)) this.busy = false; this.safeDetectChanges(); }
  }

  async deletePaymentMethod(method: AlgoBackPaymentMethod): Promise<void> {
    if (this.busy || !this.modalOpen || this.destroyed || !this.canManagePaymentMethods
      || !this.canDeleteCard || this.blockedDeletionId===method.id || !this.methods.some(item=>item.id===method.id)) return;
    const openedGeneration = this.generation;
    const confirmed = await this.confirmation.ask({
      title: 'Eliminar método de pago',
      message: `Se desvinculará la tarjeta ${this.brandLabel(method.brand)} terminada en ${method.last4}.`,
      detail: 'Los pagos y comprobantes históricos se conservan. Esta acción no genera cargos ni reembolsos.',
      confirmLabel: 'Eliminar tarjeta', cancelLabel: 'Conservar tarjeta', tone: 'danger'
    });
    if (!confirmed || !this.isCurrentFlow(openedGeneration) || this.busy || !this.canDeleteCard) return;

    this.cleanupTransportOnly();
    const generation = this.generation;
    this.busy = true;
    this.error = '';
    this.success = '';
    this.deleteBlockedByUse = false;
    this.safeDetectChanges();
    try {
      const session = await firstValueFrom(this.api.paymentSession('eliminar_tarjeta'));
      if (!this.isCurrentFlow(generation)) return;
      this.remote.setSession(session);
      this.armExpiry(session.expiresAt);
      const result = await this.remote.deletePaymentMethod(method.id);
      if (!this.isCurrentFlow(generation)) return;
      // Discard the mutation capability and return to a read session. Never
      // repeat DELETE if its response is lost or a subsequent read fails.
      this.remote.clear();
      const readSession = await firstValueFrom(this.api.paymentSession('elegir_tarjeta'));
      if (!this.isCurrentFlow(generation)) return;
      this.remote.setSession(readSession);
      this.armExpiry(readSession.expiresAt);
      await this.loadMethods();
      if (!this.isCurrentFlow(generation)) return;
      this.success = result.message;
      if (this.billing.subscriptionLinked) await firstValueFrom(this.api.reconcileAlgoBackBilling());
      if (this.isCurrentFlow(generation)) this.billingChanged.emit();
    } catch (error) {
      if (!this.isCurrentFlow(generation)) return;
      if(error instanceof AlgoBackPaymentApiError && ['TARJETA_EN_USO','COBRO_EN_CURSO'].includes(error.code)) {
        this.blockedDeletionId=method.id;
      }
      this.fail(error, !(error instanceof AlgoBackPaymentApiError
        && ['TARJETA_EN_USO','COBRO_EN_CURSO','RECURRENTE_DE_OTRAS_EMPRESAS'].includes(error.code)));
    } finally {
      if (this.isCurrentFlow(generation)) this.busy = false;
      this.safeDetectChanges();
    }
  }

  async onThreeDsFrameLoad(event?: Event): Promise<void> {
    // Only compare the element owned by this application, never its foreign document.
    if (event) {
      const frame = event.target;
      if (!(frame instanceof HTMLIFrameElement) || !frame.isConnected
          || !frame.classList.contains(`three-ds-${this.threeDsStep}`)) return;
    }
    // Document load changes presentation only; it is never bank approval.
    if (this.threeDsStep === 'challenge' && this.frameUrl) {
      this.challengeFrameLoaded = true;
      this.safeDetectChanges();
    }
    if (this.threeDsStep !== 'method' || !this.rawFrameUrl || this.continuedMethod || this.busy) return;
    this.continuedMethod = true;
    this.busy = true;
    const generation = this.generation;
    try {
      const status = await this.remote.continueThreeDs(this.sid);
      if (!this.isCurrentFlow(generation)) return;
      if (status.state === 'pendiente' && !status.verificationConfirmed && this.challengeFrameUrl) {
        this.showFrame('challenge', this.challengeFrameUrl);
        this.schedulePoll();
      } else {
        if (status.state === 'pendiente') this.clearFrame();
        await this.applyThreeDs(status);
      }
    } catch (error) { if (this.isCurrentFlow(generation)) this.fail(error, true); }
    finally { if (this.isCurrentFlow(generation)) this.busy = false; this.safeDetectChanges(); }
  }

  updateCardField(field: FormattedCardField, event: Event): void {
    const input = event.target as HTMLInputElement;
    const format = field === 'cardNumber' ? formatCardNumber
      : field === 'expiration' ? formatCardExpiration
      : (value: string) => cardDigits(value).slice(0, Math.max(...cardEntryRules(this.cardNumber).cvcLengths));
    const edit = editCardInput(this[field], input.value, input.selectionStart ?? input.value.length,
      (event as InputEvent).inputType, format);
    this[field] = edit.value;
    if (input.value !== edit.value) {
      input.value = edit.value;
      input.setSelectionRange(edit.position, edit.position);
    }
  }

  private cardFieldError(field: CardField): string {
    const { numberLengths, cvcLengths } = cardEntryRules(this.cardNumber);
    switch (field) {
      case 'cardNumber':
        return numberLengths.includes(cardDigits(this.cardNumber).length) ? ''
          : 'Comprueba el número completo de la tarjeta.';
      case 'expiration':
        return cardExpirationError(this.expiration);
      case 'cvc':
        return /^\d+$/.test(this.cvc) && cvcLengths.includes(this.cvc.length) ? ''
          : `Escribe ${cvcLengths.join(' o ')} dígitos para el CVC.`;
      case 'cardholderName':
        return this.cardholderName.trim().length >= 2 ? '' : 'Escribe el nombre que figura en la tarjeta.';
    }
  }

  visibleCardError(field: CardField): string {
    return this.cardFieldsTouched.has(field) ? this.cardFieldError(field) : '';
  }

  get validCardForm(): boolean {
    return !this.cardFieldError('cardNumber') && !this.cardFieldError('expiration')
      && !this.cardFieldError('cvc') && !this.cardFieldError('cardholderName');
  }

  private async startSession(
    purpose: PaymentSessionPurpose,
    refreshMethods = true
  ): Promise<void> {
    this.busy = true;
    this.error = '';
    this.success = '';
    this.deleteBlockedByUse = false;
    this.safeDetectChanges();
    this.cleanupTransportOnly();
    this.recoveryAllowed = false;
    const generation = this.generation;
    try {
      const session = await firstValueFrom(this.api.paymentSession(purpose));
      // El endpoint interno no se puede cancelar con el AbortController del
      // cliente directo. Si la ventana cerró mientras respondía, el token se
      // descarta sin llegar a instalarse en memoria.
      if (!this.modalOpen || this.destroyed || generation !== this.generation) return;
      this.remote.setSession(session);
      this.armExpiry(session.expiresAt);
      if (refreshMethods) await this.loadMethods();
    } catch (error) { if (this.isCurrentFlow(generation)) this.fail(error, true); }
    finally { if (this.isCurrentFlow(generation)) this.busy = false; this.safeDetectChanges(); }
  }

  private async loadMethods(): Promise<void> {
    const generation = this.generation;
    const methods = await this.remote.listPaymentMethods();
    if (!this.isCurrentFlow(generation)) return;
    this.methods = methods;
    this.rememberMethodsForDisplay(this.methods);
    void this.emitPaymentMethodAvailability();
  }

  private async emitPaymentMethodAvailability(): Promise<PaymentMethodAvailability> {
    if(this.billing.updatedContractEnabled)return this.checkUpdatedPaymentMethod();
    const methods=[...this.methods];
    const sequence=++this.availabilitySequence;
    this.checkingPaymentMethods=true;
    this.paymentCheckFailed=false;
    this.paymentMethodAvailabilityChange.emit('UNKNOWN');
    let availability:PaymentMethodAvailability='ERROR';
    try {
      if (methods.length===0) availability='NONE';
      else {
        const billing=await firstValueFrom(this.api.billing(true));
        availability=paymentMethodAvailability(methods,
          billing.authority==='ALGOBACK'?billing.paymentMethodCheck:undefined);
      }
    } catch { /* Approval of a card is not undone by an eligibility read failure. */ }
    if (this.destroyed || sequence!==this.availabilitySequence) return 'UNKNOWN';
    this.checkingPaymentMethods=false;
    this.paymentCheckFailed=availability==='ERROR';
    this.paymentMethodAvailabilityChange.emit(availability);
    this.safeDetectChanges();
    return availability;
  }

  private rememberMethodsForDisplay(methods: readonly AlgoBackPaymentMethod[]): void {
    this.displayedMethods = methods.map(method => ({
      id: method.id, brand: method.brand, last4: method.last4,
      isDefault: method.isDefault, isActive: method.isActive
    }));
    this.hasListedMethods = true;
  }

  private async handleAddResult(result: AddCardResult): Promise<void> {
    if (!result.requiresThreeDs) {
      this.newMethodId = result.paymentMethod.id;
      await this.approved();
      return;
    }
    await this.applyThreeDs(result);
  }

  private async applyThreeDs(result: ThreeDsFlow | ThreeDsStatus): Promise<void> {
    if ('requiresThreeDs' in result) {
      this.sid = result.sid;
      this.challengeFrameUrl = result.challengeFrameUrl ?? '';
      if (result.step === 'challenge') this.showFrame('challenge', result.challengeFrameUrl);
      else this.showFrame('method', result.methodFrameUrl);
      this.schedulePoll();
      return;
    }
    if (this.verificationConfirmed) return;
    this.threeDsProcessing = result.state === 'procesando';
    if (result.state === 'desafio_pendiente') {
      const url = result.challengeFrameUrl ?? this.challengeFrameUrl;
      if (!url) throw new AlgoBackPaymentApiError('RESPONSE_INVALID');
      this.challengeFrameUrl = url;
      // Polling must not reload a bank challenge that the user is completing.
      if (this.threeDsStep !== 'challenge' || this.rawFrameUrl !== url) this.showFrame('challenge', url);
      this.schedulePoll();
      return;
    }
    if (result.verificationConfirmed && result.state === 'pendiente') {
      this.verificationConfirmed = true;
      this.pendingConfirmation();
      return;
    }
    if (result.paymentMethod) this.newMethodId = result.paymentMethod.id;
    else if (result.paymentMethodId) this.newMethodId = result.paymentMethodId;
    if (result.state === 'aprobada') { await this.approved(); return; }
    if (result.state === 'rechazada') { this.rejected(); return; }
    if (result.state === 'expirada') { this.fail(new AlgoBackPaymentApiError('SESSION_EXPIRED'), true); return; }
    if (result.state === 'cancelada') { this.fail(new AlgoBackPaymentApiError('VERIFICATION_CANCELLED'), true); return; }
    if (['pendiente', 'procesando'].includes(result.state) && !this.frameUrl) {
      this.state = 'processing'; this.clearFrame();
    }
    this.schedulePoll();
  }

  private showFrame(step: ThreeDsStep, url: string): void {
    this.challengeFrameLoaded = false;
    this.threeDsStep = step;
    this.state = step;
    this.rawFrameUrl = url;
    this.frameUrl = this.sanitizer.bypassSecurityTrustResourceUrl(url);
    if (step === 'method') this.continuedMethod = false;
  }

  private schedulePoll(): void {
    if (!this.modalOpen || !this.sid || this.destroyed) return;
    if (this.pollTimer !== null) window.clearTimeout(this.pollTimer);
    const generation = this.generation;
    this.pollTimer = window.setTimeout(async () => {
      this.pollTimer = null;
      if (generation !== this.generation || !this.modalOpen || this.destroyed) return;
      if (this.busy) { this.schedulePoll(); return; }
      this.busy = true;
      try {
        const result = await this.remote.threeDsStatus(this.sid);
        if (this.isCurrentFlow(generation)) await this.applyThreeDs(result);
      }
      catch (error) {
        if (this.isCurrentFlow(generation)) {
          if (error instanceof AlgoBackPaymentApiError && ['NETWORK_ERROR','REQUEST_TIMEOUT','PROVIDER_UNAVAILABLE'].includes(error.code)) {
            // A failed read says nothing about the bank result. Keep its iframe
            // and poll again within the original authorization lifetime.
            this.schedulePoll();
          } else if (error instanceof AlgoBackPaymentApiError && error.code === 'SESSION_EXPIRED') this.pendingConfirmation();
          else this.fail(error, true);
        }
      }
      finally { if (this.isCurrentFlow(generation)) this.busy = false; }
      this.safeDetectChanges();
    }, READ_RETRY_DELAY_MS);
  }

  private async approved(): Promise<void> {
    if (this.syncInFlight || !this.modalOpen || this.destroyed) return;
    const generation = this.generation;
    this.verificationConfirmed = true;
    this.syncInFlight = true;
    this.state = 'verified-syncing';
    this.error = '';
    this.stopPolling();
    this.clearFrame();
    this.safeDetectChanges();
    try {
      const added = this.newMethodId;
      if (!added) { this.pendingConfirmation(); return; }
      let waitBeforeRead = false;
      for (let attempt = 0; attempt < MAX_CONFIRMATION_READS; attempt++) {
        if (waitBeforeRead && !await this.waitForConfirmationRead(generation)) return;
        if (!this.isCurrentFlow(generation)) return;
        try {
          const methods = await this.remote.listPaymentMethods();
          if (!this.isCurrentFlow(generation)) return;
          this.methods = methods;
          this.rememberMethodsForDisplay(methods);
          this.emitPaymentMethodAvailability();
          const registered = methods.find(method => method.id === added && method.isActive !== false);
          if (!registered) { waitBeforeRead = true; continue; }
          if (registered.isDefault) this.defaultConfirmed = true;
          if (!this.defaultConfirmed) {
            if (this.defaultAttempted) { this.pendingConfirmation(); return; }
            // Preserve the existing selection operation, at most once. A lost
            // POST response is reconciled by reading, never by replaying it.
            this.defaultAttempted = true;
            try { await this.remote.makeDefault(added); }
            catch { if (this.isCurrentFlow(generation)) this.pendingConfirmation(); return; }
            if (!this.isCurrentFlow(generation)) return;
            this.defaultConfirmed = true;
            const refreshed = await this.remote.listPaymentMethods();
            if (!this.isCurrentFlow(generation)) return;
            this.methods = refreshed;
            this.rememberMethodsForDisplay(refreshed);
            this.emitPaymentMethodAvailability();
            if (!refreshed.some(method => method.id === added && method.isActive !== false)) {
              waitBeforeRead = true; continue;
            }
          }
          this.clearExpiryTimer();
          this.remote.clear();
          this.state = 'approved';
          this.error = '';
          if (this.billing.subscriptionLinked) {
            try { await firstValueFrom(this.api.reconcileAlgoBackBilling()); }
            catch { /* Registration succeeded; billing projection remains separately confirmed by #4. */ }
          }
          if (!this.isCurrentFlow(generation)) return;
          if (this.sid) {
            // Close only after terminal approval AND an authorized list containing
            // that exact method. Do not replay registration to recover its result.
            const label = this.registeredCardLabel;
            this.close();
            this.success = 'Tarjeta registrada correctamente.';
            this.successCardLabel = label;
          }
          this.billingChanged.emit();
          return;
        } catch (error) {
          if (!this.isCurrentFlow(generation)) return;
          if (!(error instanceof AlgoBackPaymentApiError)
              || !['NETWORK_ERROR','REQUEST_TIMEOUT','PROVIDER_UNAVAILABLE'].includes(error.code)) {
            this.pendingConfirmation(); return;
          }
          waitBeforeRead = true;
        }
      }
      if (this.isCurrentFlow(generation)) this.pendingConfirmation();
    } finally {
      if (this.isCurrentFlow(generation)) this.syncInFlight = false;
      this.safeDetectChanges();
    }
  }

  async refreshConfirmedMethods(): Promise<void> {
    if (this.busy || (!this.verificationConfirmed && !this.sid) || this.state !== 'pending-confirmation') return;
    this.busy = true;
    const pendingSid = this.sid;
    this.cleanupTransportOnly();
    this.sid = pendingSid;
    const generation = this.generation;
    try {
      // Only renew the read/selection session. Never resubmit the card or 3DS.
      const session = await firstValueFrom(this.api.paymentSession('elegir_tarjeta'));
      if (!this.isCurrentFlow(generation)) return;
      this.remote.setSession(session);
      this.armExpiry(session.expiresAt);
      if ((!this.verificationConfirmed || !this.newMethodId) && pendingSid) {
        const status = await this.remote.threeDsStatus(pendingSid);
        if (!this.isCurrentFlow(generation)) return;
        if (status.state === 'rechazada') { this.rejected(); return; }
        if (status.state === 'expirada' || status.state === 'cancelada') {
          this.fail(new AlgoBackPaymentApiError(status.state === 'expirada' ? 'SESSION_EXPIRED' : 'VERIFICATION_CANCELLED'), true); return;
        }
        if (status.state !== 'aprobada') { this.pendingConfirmation(); return; }
        this.newMethodId = status.paymentMethod?.id ?? status.paymentMethodId ?? null;
      }
      await this.approved();
    } catch (error) {
      if (this.isCurrentFlow(generation)) {
        if (error instanceof HttpErrorResponse && [401,403].includes(error.status)) this.fail(error, true);
        else this.pendingConfirmation();
      }
    }
    finally { if (this.isCurrentFlow(generation)) this.busy = false; this.safeDetectChanges(); }
  }

  private pendingConfirmation(): void {
    this.stopPolling();
    this.stopConfirmationWait();
    this.clearExpiryTimer();
    this.clearFrame();
    this.remote.clear();
    this.state = 'pending-confirmation';
    this.error = '';
  }

  private waitForConfirmationRead(generation: number): Promise<boolean> {
    return new Promise(resolve => {
      this.syncWaitDone = resolve;
      this.syncTimer = window.setTimeout(() => {
        this.syncTimer = null;
        this.syncWaitDone = null;
        resolve(this.isCurrentFlow(generation));
      }, READ_RETRY_DELAY_MS);
    });
  }

  private stopConfirmationWait(): void {
    if (this.syncTimer !== null) window.clearTimeout(this.syncTimer);
    this.syncTimer = null;
    const done = this.syncWaitDone;
    this.syncWaitDone = null;
    done?.(false);
  }

  private rejected(): void {
    this.stopPolling();
    this.clearExpiryTimer();
    this.clearFrame();
    this.remote.clear();
    this.state = 'rejected';
    this.error = 'La verificación de la tarjeta fue rechazada.';
  }

  private armExpiry(expiresAt: string): void {
    if (this.expiryTimer !== null) window.clearTimeout(this.expiryTimer);
    this.expiryTimer = window.setTimeout(() => {
      this.generation++;
      this.busy = false;
      this.syncInFlight = false;
      this.recoveryAllowed = true;
      if (this.verificationConfirmed || this.sid) { this.pendingConfirmation(); this.safeDetectChanges(); return; }
      this.stopPolling(); this.clearFrame(); this.clearCardFields(); this.remote.clear();
      this.state = 'expired'; this.error = '';
      this.clearExpiryTimer();
      this.safeDetectChanges();
    }, Math.max(0, Date.parse(expiresAt) - Date.now()));
  }

  private fail(error: unknown, terminalThreeDs = false): void {
    if (error instanceof AlgoBackPaymentApiError && error.code === 'SESSION_SUPERSEDED') return;
    if (error instanceof HttpErrorResponse && [401,403].includes(error.status)) {
      this.cleanupTransportOnly(); this.clearCardFields(); this.busy = false;
      this.recoveryAllowed = false;
      this.state = error.status === 401 ? 'auth-required' : 'error';
      this.error = error.status === 401
        ? 'Tu sesión de AlgoCrédito terminó. Inicia sesión nuevamente para gestionar tus tarjetas.'
        : 'No tienes autorización para gestionar los métodos de pago.';
      return;
    }
    if (this.verificationConfirmed) {
      if (this.state !== 'approved') this.pendingConfirmation();
      return;
    }
    const backendCode=(error as {error?:{code?:string}})?.error?.code;
    const code = error instanceof AlgoBackPaymentApiError ? error.code
      :['ALGOBACK_PAYMENT_SETUP_NOT_ALLOWED','ALGOBACK_CARD_DELETE_REVIEW_REQUIRED'].includes(backendCode??'')?backendCode!:'UNEXPECTED';
    if(code==='ALGOBACK_PAYMENT_SETUP_NOT_ALLOWED'){this.managementRestricted=true;this.paymentMethodAvailabilityChange.emit('RESTRICTED');}
    this.availabilitySequence++;
    this.checkingPaymentMethods=false;
    this.paymentCheckFailed=true;
    this.error = code==='TARJETA_EN_USO' ? 'Esta tarjeta está vinculada a tu suscripción y no puede eliminarse mientras siga en uso.'
      : code==='COBRO_EN_CURSO' ? 'Esta tarjeta tiene un cobro en proceso. Espera a que termine antes de eliminarla.'
      : code==='RECURRENTE_DE_OTRAS_EMPRESAS' ? 'Esta tarjeta sigue vinculada a otra suscripción y no puede eliminarse.'
      : code === 'SESSION_REJECTED' ? paymentErrorMessage(code)
      : error instanceof AlgoBackPaymentApiError && error.providerMessage
      ? error.providerMessage : paymentErrorMessage(code);
    this.success = '';
    this.deleteBlockedByUse = code === 'TARJETA_EN_USO';
    this.paymentMethodAvailabilityChange.emit(code==='ALGOBACK_PAYMENT_SETUP_NOT_ALLOWED'?'RESTRICTED':'ERROR');
    if (terminalThreeDs || ['SESSION_EXPIRED','SESSION_REJECTED'].includes(code)) {
      this.cleanupTransportOnly(); this.clearCardFields(); this.busy = false;
      this.recoveryAllowed = code !== 'PROPOSITO_INCORRECTO' && code !== 'ALGOBACK_PAYMENT_SETUP_NOT_ALLOWED';
      this.state = code === 'SESSION_EXPIRED' ? 'expired' : 'error';
      if (this.state === 'expired') this.error = '';
    }
  }

  private cleanupSensitiveState(): void {
    this.busy = false;
    this.syncInFlight = false;
    this.recoveryAllowed = false;
    this.availabilitySequence++;
    this.newMethodId = null;
    this.verificationConfirmed = false;
    this.defaultAttempted = false;
    this.defaultConfirmed = false;
    this.generation++;
    this.stopConfirmationWait();
    this.stopPolling();
    this.clearExpiryTimer();
    this.clearFrame();
    this.clearCardFields();
    this.methods = [];
    this.sid = '';
    this.challengeFrameUrl = '';
    this.remote.clear();
  }

  private cleanupTransportOnly(): void {
    this.generation++;
    this.syncInFlight = false;
    this.stopConfirmationWait();
    this.stopPolling();
    this.clearExpiryTimer();
    this.clearFrame();
    this.sid = '';
    this.remote.clear();
  }

  private stopPolling(): void {
    if (this.pollTimer !== null) window.clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  private clearExpiryTimer(): void {
    if (this.expiryTimer !== null) window.clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
  }

  private clearFrame(): void {
    this.processingChallengeVisible = false;
    this.threeDsProcessing = false;
    this.challengeFrameLoaded = false;
    this.frameUrl = null; this.rawFrameUrl = ''; this.threeDsStep = null;
    this.challengeFrameUrl = '';
  }

  private clearCardFields(): void {
    this.cardNumber = ''; this.expiration = ''; this.cvc = ''; this.cardholderName = '';
    this.cardFieldsTouched.clear();
  }

  private safeDetectChanges(): void {
    if (!this.destroyed) this.cdr.detectChanges();
  }

  private isCurrentFlow(generation: number): boolean {
    return this.modalOpen && !this.destroyed && generation === this.generation;
  }
}

function paymentErrorMessage(code: string): string {
  const messages: Record<string, string> = {
    ALGOBACK_PAYMENT_SETUP_NOT_ALLOWED: 'No es posible agregar una tarjeta mientras se completa la actualización de tu suscripción.',
    ALGOBACK_CARD_DELETE_REVIEW_REQUIRED: 'No pudimos confirmar que esta tarjeta esté libre de obligaciones. Su eliminación permanece protegida.',
    SESSION_EXPIRED: 'La verificación ha expirado.',
    VERIFICATION_CANCELLED: 'La verificación fue cancelada. Puedes verificar nuevamente.',
    SESSION_REJECTED: 'AlgoBack rechazó la autorización temporal. Puedes verificar nuevamente.',
    CARD_INVALID: 'Revisa los datos de la tarjeta.',
    METHOD_NOT_FOUND: 'Ese método de pago ya no existe o no pertenece a esta empresa.',
    RATE_LIMITED: 'Se hicieron demasiados intentos. Espera un momento y vuelve a probar.',
    PROVIDER_UNAVAILABLE: 'El servicio de tarjetas no está disponible temporalmente.',
    REQUEST_TIMEOUT: 'La verificación tardó demasiado. Revisa el estado antes de reintentar.',
    NETWORK_ERROR: 'No fue posible conectar con el servicio de tarjetas.',
    IFRAME_ORIGIN_REJECTED: 'No fue posible iniciar la verificación bancaria. Inténtalo nuevamente.',
    MODAL_ROUTE_INVALID: 'El servicio de tarjetas no está disponible. Inténtalo nuevamente más tarde.',
    RESPONSE_INVALID: 'No fue posible completar la verificación. Inténtalo nuevamente.',
    METHOD_INVALID: 'No pudimos confirmar el registro de la tarjeta. Consulta los métodos antes de reintentar.'
  };
  return messages[code] ?? 'No fue posible completar la gestión del método de pago.';
}

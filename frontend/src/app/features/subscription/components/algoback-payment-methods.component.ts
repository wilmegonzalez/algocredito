import { CommonModule } from '@angular/common';
import {
  ChangeDetectorRef, Component, EventEmitter, inject, Input, OnDestroy, OnInit, Output
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { firstValueFrom } from 'rxjs';
import {
  LucideCreditCard as CreditCard, LucidePlus as Plus, LucideShieldCheck as ShieldCheck,
  LucideX as X
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { currencySymbol, money } from '../../../shared/format/number-format';
import { SubscriptionApiService } from '../data-access/subscription-api.service';
import {
  AlgoBackPaymentApiError, AlgoBackPaymentApiService, type AddCardResult,
  type ThreeDsFlow, type ThreeDsStatus, type ThreeDsStep
} from '../data-access/algoback-payment-api.service';
import type {
  AlgoBackBillingOverview, AlgoBackPaymentHistory, AlgoBackPaymentMethod,
  PaymentMethodAvailability, PaymentSessionPurpose
} from '../models/subscription.models';
import {
  billingOverviewStateLabel, paymentCycleLabel, paymentMethodSummary, paymentPlanLabel,
  paymentStatusLabel
} from '../domain/subscription-presentation';

type ModalState = 'list' | 'add' | 'method' | 'challenge' | 'processing'
  | 'approved' | 'rejected' | 'expired' | 'error';

@Component({
  selector: 'app-algoback-payment-methods',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent],
  templateUrl: './algoback-payment-methods.component.html',
  styleUrl: './algoback-payment-methods.component.scss'
})
export class AlgoBackPaymentMethodsComponent implements OnInit, OnDestroy {
  private readonly api = inject(SubscriptionApiService);
  private readonly remote = inject(AlgoBackPaymentApiService);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly cdr = inject(ChangeDetectorRef);

  @Input({ required: true }) billing!: AlgoBackBillingOverview;
  @Output() readonly billingChanged = new EventEmitter<void>();
  @Output() readonly paymentMethodAvailabilityChange =
    new EventEmitter<PaymentMethodAvailability>();

  readonly icons = { CreditCard, Plus, ShieldCheck, X };
  methods: AlgoBackPaymentMethod[] = [];
  history: AlgoBackPaymentHistory | null = null;
  modalOpen = false;
  state: ModalState = 'list';
  busy = false;
  error = '';
  sid = '';
  threeDsStep: ThreeDsStep | null = null;
  frameUrl: SafeResourceUrl | null = null;
  private rawFrameUrl = '';
  private continuedMethod = false;
  private pollTimer: number | null = null;
  private expiryTimer: number | null = null;
  private destroyed = false;
  private generation = 0;
  private newMethodId: number | null = null;
  private previousMethodIds = new Set<number>();

  cardNumber = '';
  expiration = '';
  cvc = '';
  cardholderName = '';

  ngOnInit(): void { this.loadHistory(); }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.cleanupSensitiveState();
  }

  async open(): Promise<void> {
    if (this.busy) return;
    this.modalOpen = true;
    this.state = 'list';
    this.error = '';
    this.paymentMethodAvailabilityChange.emit('UNKNOWN');
    await this.startSession(
      this.billing.subscriptionLinked && this.billing.recurringCard
        ? 'elegir_tarjeta' : 'agregar_tarjeta'
    );
    if (!this.error && this.state === 'list') this.billingChanged.emit();
  }

  close(): void {
    this.modalOpen = false;
    this.cleanupSensitiveState();
  }

  async showAddForm(): Promise<void> {
    if (this.busy) return;
    // Open the form immediately; submit remains blocked until the fresh
    // direct-to-AlgoBack session is ready. The method list was already
    // loaded when the modal opened, so fetching it again here only delayed the
    // form and never started card entry.
    this.state = 'add';
    this.busy = true;
    this.error = '';
    this.safeDetectChanges();
    await this.startSession('agregar_tarjeta', false);
    if (this.error) this.state = 'list';
    this.safeDetectChanges();
  }

  /** Confirma justo antes de contratar que AlgoBack aún lista una tarjeta predeterminada. */
  async confirmDefaultPaymentMethod(): Promise<PaymentMethodAvailability> {
    if (this.busy || this.modalOpen || this.destroyed) return 'UNKNOWN';
    this.busy = true;
    this.error = '';
    this.paymentMethodAvailabilityChange.emit('UNKNOWN');
    try {
      this.remote.clear();
      const session = await firstValueFrom(this.api.paymentSession('agregar_tarjeta'));
      if (this.destroyed) return 'UNKNOWN';
      this.remote.setSession(session);
      const methods = await this.remote.listPaymentMethods();
      if (this.destroyed) return 'UNKNOWN';
      this.methods = methods;
      return this.emitPaymentMethodAvailability();
    } catch {
      this.paymentMethodAvailabilityChange.emit('UNKNOWN');
      return 'UNKNOWN';
    } finally {
      this.remote.clear();
      this.busy = false;
      this.safeDetectChanges();
    }
  }

  billingStateLabel(): string { return billingOverviewStateLabel(this.billing); }
  planLabel(): string { return paymentPlanLabel(this.billing.plan); }
  cycleLabel(): string { return paymentCycleLabel(this.billing.cycle); }
  paymentStatusLabel(status: string | null | undefined): string {
    return paymentStatusLabel(status);
  }
  paymentMethodLabel(method: string | null | undefined): string {
    return paymentMethodSummary(method);
  }

  get subscriptionCardSummary(): string {
    if (!this.billing.subscriptionLinked) {
      return 'No aplica: todavía no hay una suscripción contratada.';
    }
    return this.billing.recurringCard ?? 'Sin tarjeta recurrente confirmada';
  }

  async submitCard(): Promise<void> {
    if (this.busy || !this.validCardForm) return;
    this.busy = true;
    this.error = '';
    const card = {
      cardNumber: this.cardNumber.replace(/\s+/g, ''), expiration: this.expiration,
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
      this.previousMethodIds = new Set(this.methods.map(method => method.id));
      this.newMethodId = null;
      const result = await this.remote.addPaymentMethod(card);
      this.clearCardFields();
      await this.handleAddResult(result);
    } catch (error) {
      this.clearCardFields();
      this.fail(error);
    } finally {
      this.busy = false;
      this.safeDetectChanges();
    }
  }

  async makeDefault(method: AlgoBackPaymentMethod): Promise<void> {
    if (this.busy || method.isDefault) return;
    this.busy = true;
    this.error = '';
    try {
      await this.remote.makeDefault(method.id);
      await this.loadMethods();
      if (this.billing.subscriptionLinked) {
        await firstValueFrom(this.api.reconcileAlgoBackBilling());
      }
      this.billingChanged.emit();
    } catch (error) { this.fail(error); }
    finally { this.busy = false; this.safeDetectChanges(); }
  }

  async onThreeDsFrameLoad(): Promise<void> {
    if (this.threeDsStep !== 'method' || !this.rawFrameUrl || this.continuedMethod || this.busy) return;
    this.continuedMethod = true;
    this.busy = true;
    try {
      const status = await this.remote.continueThreeDs(this.sid);
      await this.applyThreeDs(status);
    } catch (error) { this.fail(error, true); }
    finally { this.busy = false; this.safeDetectChanges(); }
  }

  get validCardForm(): boolean {
    return /^\d{12,19}$/.test(this.cardNumber.replace(/\s+/g, ''))
      && /^(0[1-9]|1[0-2])\/\d{2}$/.test(this.expiration)
      && /^\d{3,4}$/.test(this.cvc)
      && this.cardholderName.trim().length >= 2;
  }

  formatMoney(value: number, currency: string | null | undefined): string {
    return money(value, currency ?? 'USD');
  }

  formatExchangeRate(
    value: number,
    chargedCurrency: string,
    sourceCurrency: string
  ): string {
    return `${money(value, chargedCurrency)} / ${currencySymbol(sourceCurrency)}1`;
  }

  private async startSession(
    purpose: PaymentSessionPurpose,
    refreshMethods = true
  ): Promise<void> {
    this.busy = true;
    this.error = '';
    this.safeDetectChanges();
    this.cleanupTransportOnly();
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
    } catch (error) { this.fail(error); }
    finally { this.busy = false; this.safeDetectChanges(); }
  }

  private async loadMethods(): Promise<void> {
    this.methods = await this.remote.listPaymentMethods();
    this.emitPaymentMethodAvailability();
  }

  private emitPaymentMethodAvailability(): PaymentMethodAvailability {
    const availability = this.methods.some(method => method.isDefault) ? 'CONFIRMED'
      : this.methods.length > 0 ? 'NO_DEFAULT' : 'NONE';
    this.paymentMethodAvailabilityChange.emit(availability);
    return availability;
  }

  private loadHistory(): void {
    // AlgoBack payments belong to a remote subscription. A tenant in trial can
    // already manage a card, but the history endpoint correctly rejects until
    // the paid subscription exists.
    if (!this.billing.subscriptionLinked) return;
    this.api.algoBackPayments().subscribe({
      next: history => { this.history = history; this.safeDetectChanges(); },
      error: () => { /* estado de cuenta secundario: la pantalla principal sigue disponible */ }
    });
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
      this.showFrame(result.step, result.frameUrl);
      this.schedulePoll();
      return;
    }
    if (result.paymentMethod) this.newMethodId = result.paymentMethod.id;
    if (result.state === 'aprobada') { await this.approved(); return; }
    if (result.state === 'rechazada') { this.rejected(); return; }
    if (result.step && result.frameUrl) this.showFrame(result.step, result.frameUrl);
    else if (result.state === 'procesando') {
      this.state = 'processing'; this.clearFrame();
    }
    this.schedulePoll();
  }

  private showFrame(step: ThreeDsStep, url: string): void {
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
      try { await this.applyThreeDs(await this.remote.threeDsStatus(this.sid)); }
      catch (error) { this.fail(error, true); }
      finally { this.busy = false; }
      this.safeDetectChanges();
    }, 2500);
  }

  private async approved(): Promise<void> {
    this.stopPolling();
    this.clearExpiryTimer();
    this.clearFrame();
    try {
      const methods = await this.remote.listPaymentMethods();
      const added = this.newMethodId ?? methods.find(method => !this.previousMethodIds.has(method.id))?.id;
      if (!added) throw new AlgoBackPaymentApiError('METHOD_INVALID');
      await this.remote.makeDefault(added);
      await this.loadMethods();
    } catch (error) { this.fail(error, true); return; }
    this.remote.clear();
    this.state = 'approved';
    if (this.billing.subscriptionLinked) {
      try { await firstValueFrom(this.api.reconcileAlgoBackBilling()); }
      catch { /* no se declara READY; el backend seguirá pendiente hasta confirmar #4 */ }
    }
    this.billingChanged.emit();
    this.loadHistory();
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
      this.stopPolling(); this.clearFrame(); this.clearCardFields(); this.remote.clear();
      this.state = 'expired'; this.error = 'La sesión expiró. Solicita una nueva para continuar.';
      this.safeDetectChanges();
    }, Math.max(0, Date.parse(expiresAt) - Date.now()));
  }

  private fail(error: unknown, terminalThreeDs = false): void {
    const code = error instanceof AlgoBackPaymentApiError ? error.code : 'UNEXPECTED';
    this.error = paymentErrorMessage(code);
    this.paymentMethodAvailabilityChange.emit('UNKNOWN');
    if (terminalThreeDs || code === 'SESSION_EXPIRED') {
      this.stopPolling(); this.clearExpiryTimer(); this.clearFrame(); this.remote.clear();
      this.state = code === 'SESSION_EXPIRED' ? 'expired' : 'error';
    }
  }

  private cleanupSensitiveState(): void {
    this.newMethodId = null;
    this.previousMethodIds.clear();
    this.generation++;
    this.stopPolling();
    this.clearExpiryTimer();
    this.clearFrame();
    this.clearCardFields();
    this.methods = [];
    this.sid = '';
    this.remote.clear();
  }

  private cleanupTransportOnly(): void {
    this.generation++;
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
    this.frameUrl = null; this.rawFrameUrl = ''; this.threeDsStep = null;
  }

  private clearCardFields(): void {
    this.cardNumber = ''; this.expiration = ''; this.cvc = ''; this.cardholderName = '';
  }

  private safeDetectChanges(): void {
    if (!this.destroyed) this.cdr.detectChanges();
  }
}

function paymentErrorMessage(code: string): string {
  const messages: Record<string, string> = {
    SESSION_EXPIRED: 'La sesión expiró. Solicita una nueva para continuar.',
    CARD_INVALID: 'Revisa los datos de la tarjeta.',
    METHOD_NOT_FOUND: 'Ese método de pago ya no existe o no pertenece a esta empresa.',
    RATE_LIMITED: 'Se hicieron demasiados intentos. Espera un momento y vuelve a probar.',
    PROVIDER_UNAVAILABLE: 'El servicio de tarjetas no está disponible temporalmente.',
    REQUEST_TIMEOUT: 'La verificación tardó demasiado. Revisa el estado antes de reintentar.',
    NETWORK_ERROR: 'No fue posible conectar con el servicio de tarjetas.',
    IFRAME_ORIGIN_REJECTED: 'La página 3DS recibida no pertenece al origen autorizado.',
    MODAL_ROUTE_INVALID: 'La dirección de pagos devolvió la página web en vez del servicio de tarjetas. Verifica con AlgoBack el origen y la ruta del API de pagos.',
    RESPONSE_INVALID: 'El servicio de tarjetas devolvió una respuesta no válida.'
  };
  return messages[code] ?? 'No fue posible completar la gestión del método de pago.';
}

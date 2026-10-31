import { ChangeDetectionStrategy, Component, DestroyRef, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { Meta } from '@angular/platform-browser';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import {
  LucideCheckCircle2 as CheckCircle2,
  LucideClock as Clock,
  LucideEye as Eye,
  LucideEyeOff as EyeOff,
  LucideKeyRound as KeyRound,
  LucideLandmark as Landmark,
  LucideMail as Mail,
  LucideShieldCheck as ShieldCheck,
  LucideTriangleAlert as TriangleAlert
} from '@lucide/angular';
import { BrandService } from '../../../core/brand.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import {
  DEFAULT_PASSWORD_POLICY,
  passwordMeetsPolicy,
  passwordPattern,
  passwordPolicyLabel,
  type PasswordPolicy
} from '../../../shared/security/password-policy';
import { AuthApiService } from '../data-access/auth-api.service';

/** Pantallas del flujo. La disponibilidad y la validez del enlace las decide el backend. */
export type RecoveryView =
  | 'checking' | 'unavailable' | 'request' | 'sent'
  | 'verifying' | 'verify-error' | 'expired' | 'used' | 'invalid' | 'reset' | 'done';

const TOKEN_VIEWS: Record<string, RecoveryView> = {
  RECOVERY_TOKEN_EXPIRED: 'expired',
  RECOVERY_TOKEN_USED: 'used',
  RECOVERY_TOKEN_INVALID: 'invalid'
};

/**
 * Recuperación de contraseña por correo. Sin token pide el correo y responde
 * igual exista o no la cuenta. Con el token del enlace (en el fragmento, que no
 * viaja al servidor ni a los registros de acceso) se comprueba el enlace y el
 * titular elige su contraseña con la política más estricta de sus empresas.
 */
@Component({
  standalone: true,
  imports: [FormsModule, RouterLink, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './password-recovery.page.html',
  styleUrls: ['./change-password.page.scss', './password-recovery.page.scss']
})
export class PasswordRecoveryPage implements OnInit, OnDestroy {
  private readonly api = inject(AuthApiService);
  private readonly meta = inject(Meta);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly appName = inject(BrandService).appName;
  protected readonly icons = { CheckCircle2, Clock, Eye, EyeOff, KeyRound, Landmark, Mail, ShieldCheck, TriangleAlert };
  protected token = '';
  protected readonly view = signal<RecoveryView>('checking');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly policy = signal<PasswordPolicy>(DEFAULT_PASSWORD_POLICY);
  protected readonly expiresAt = signal<string | null>(null);
  protected email = '';
  protected password = '';
  protected confirm = '';
  protected showPassword = false;
  private available = false;

  ngOnInit(): void {
    // Defensa adicional: el documento no envía Referer a ningún destino.
    this.meta.updateTag({ name: 'referrer', content: 'no-referrer' });
    // Abrir el enlace o pegarlo en esta misma pestaña (solo cambia el fragmento).
    this.route.fragment.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(fragment => this.readFragment(fragment));
    this.api.deploymentConfig().subscribe({
      next: config => {
        if (config.passwordRecoveryEnabled !== true) { this.view.set('unavailable'); return; }
        this.available = true;
        if (this.token) void this.verify(); else this.view.set('request');
      },
      error: () => this.view.set('unavailable')
    });
  }

  ngOnDestroy(): void {
    this.meta.removeTag('name="referrer"');
    this.password = ''; this.confirm = '';
  }

  protected get policyLabel(): string { return passwordPolicyLabel(this.policy()); }
  protected get policyPattern(): string { return passwordPattern(this.policy()); }
  protected get passwordReady(): boolean { return passwordMeetsPolicy(this.password, this.policy()); }
  protected get passwordsMatch(): boolean { return this.passwordReady && this.password === this.confirm; }
  protected get expiresLabel(): string {
    const value = this.expiresAt();
    if (!value) return '';
    return new Intl.DateTimeFormat('es-DO', { hour: 'numeric', minute: '2-digit' }).format(new Date(value));
  }

  /**
   * El token llega en el fragmento, que no viaja al servidor. Se retira de la
   * barra de direcciones y del historial mediante el router (que, si no, lo
   * volvería a escribir al procesar el cambio de fragmento).
   */
  private readFragment(fragment: string | null): void {
    if (!fragment) return;
    const params = new URLSearchParams(fragment);
    void this.router.navigate([], { relativeTo: this.route, replaceUrl: true });
    if (!params.has('token') || this.busy()) return;
    const token = params.get('token') ?? '';
    this.token = /^[A-Za-z0-9_-]{43}$/.test(token) ? token : 'malformed';
    this.password = ''; this.confirm = ''; this.error.set(null);
    if (this.available) void this.verify();
  }

  protected async verify(): Promise<void> {
    if (this.token === 'malformed') { this.view.set('invalid'); return; }
    this.view.set('verifying');
    try {
      const result = await firstValueFrom(this.api.verifyPasswordRecovery(this.token));
      this.policy.set(result.passwordPolicy ?? DEFAULT_PASSWORD_POLICY);
      this.expiresAt.set(result.expiresAt);
      this.view.set('reset');
    } catch (error) {
      this.view.set(this.tokenView(error) ?? 'verify-error');
    }
  }

  /** Abandona el enlace actual y vuelve a pedir uno nuevo. */
  protected requestNewLink(): void {
    this.token = ''; this.password = ''; this.confirm = ''; this.error.set(null);
    this.view.set('request');
  }

  async request(event: Event): Promise<void> {
    event.preventDefault();
    if (this.view() !== 'request' || this.busy() || !this.email.trim()) return;
    if (await this.run(() => firstValueFrom(this.api.requestPasswordRecovery(this.email.trim())),
      'No pudimos enviar la solicitud. Revisa tu conexión e inténtalo de nuevo.')) this.view.set('sent');
  }

  async complete(event: Event): Promise<void> {
    event.preventDefault();
    if (this.view() !== 'reset' || this.busy() || !this.passwordsMatch) return;
    if (await this.run(() => firstValueFrom(this.api.completePasswordRecovery(this.token, this.password)),
      'No pudimos cambiar la contraseña. Inténtalo de nuevo.')) {
      this.token = '';
      this.view.set('done');
    }
  }

  private tokenView(error: unknown): RecoveryView | null {
    if (!(error instanceof HttpErrorResponse) || error.status !== 400) return null;
    return TOKEN_VIEWS[(error.error as { code?: string } | null)?.code ?? ''] ?? null;
  }

  private async run(work: () => Promise<unknown>, fallback: string): Promise<boolean> {
    this.busy.set(true); this.error.set(null);
    try {
      await work();
      this.password = ''; this.confirm = '';
      return true;
    } catch (error) {
      const tokenView = this.tokenView(error);
      if (tokenView) { this.password = ''; this.confirm = ''; this.view.set(tokenView); }
      else this.error.set(apiErrorMessage(error, fallback));
      return false;
    } finally {
      this.busy.set(false);
    }
  }
}

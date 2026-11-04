import { ChangeDetectorRef, Component, DestroyRef, Input, OnChanges, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize } from 'rxjs';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { CommunicationsApiService } from '../communications-api.service';
import { NO_EMAIL_NOTICE, type ClientCommunicationPreference } from '../communications.models';

/**
 * Lo que el operador necesita saber del correo del cliente, en el expediente o
 * en su cuenta. El correo se registra en la ficha, con sus validaciones y su
 * auditoría; aquí solo se avisa y, si se puede, se guarda la preferencia.
 * Quien no puede ver al cliente no ve nada: es un aviso, no debe estorbar.
 */
@Component({
  selector: 'app-client-email-preference',
  standalone: true,
  template: `
    @if (preference; as current) {
      @if (!current.hasEmail) {
        <p class="client-email-note" role="status" data-testid="client-no-email">{{ current.hasInvalidEmail ? invalidNotice : noEmailNotice }}</p>
      }
      @if (showToggle && current.hasEmail) {
        <label class="client-email-toggle" data-testid="client-email-optout">
          <input type="checkbox" [checked]="current.emailOptOut" [disabled]="!canEdit || saving" (change)="toggle($any($event.target).checked)">
          <span><strong>No desea recibir correos</strong><small>Sus avisos y comprobantes no se le enviarán por correo.</small></span>
        </label>
      }
      @if (error) { <p class="client-email-error" role="alert">{{ error }}</p> }
    }
  `,
  styles: [`
    :host { display: block; }
    .client-email-note { margin: 0; padding: 8px 12px; border-radius: var(--radius-sm, 8px); background: var(--bg-neutral-surface); color: var(--text-neutral-muted); font-size: 13px; }
    .client-email-toggle { display: flex; align-items: flex-start; gap: 10px; padding: 8px 0; font-size: 13px; }
    .client-email-toggle span { display: grid; gap: 2px; }
    .client-email-toggle small { color: var(--text-neutral-muted); }
    .client-email-error { margin: 6px 0 0; color: var(--text-danger-muted); font-size: 13px; }
  `]
})
export class ClientEmailPreferenceComponent implements OnChanges {
  private readonly api = inject(CommunicationsApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);

  @Input({ required: true }) clientId!: string;
  @Input() showToggle = false;
  @Input() canEdit = false;

  readonly noEmailNotice = NO_EMAIL_NOTICE;
  readonly invalidNotice = 'El correo registrado del cliente no es válido; no se enviará notificación.';
  preference: ClientCommunicationPreference | null = null;
  saving = false;
  error = '';

  ngOnChanges(): void {
    this.preference = null;
    this.api.clientPreference(this.clientId).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: (value) => { this.preference = value; this.cdr.markForCheck(); },
      error: () => { this.preference = null; this.cdr.markForCheck(); }
    });
  }

  toggle(optOut: boolean): void {
    if (this.saving || !this.preference) return;
    this.saving = true;
    this.error = '';
    this.api.saveClientPreference(this.clientId, optOut).pipe(
      finalize(() => { this.saving = false; this.cdr.markForCheck(); }),
      takeUntilDestroyed(this.destroy)
    ).subscribe({
      next: (saved) => { if (this.preference) this.preference = { ...this.preference, emailOptOut: saved.emailOptOut }; },
      error: (cause: unknown) => { this.error = apiErrorMessage(cause, 'No pudimos guardar la preferencia.'); }
    });
  }
}

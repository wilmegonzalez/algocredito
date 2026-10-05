import { ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { Router } from '@angular/router';
import { PasskeysApiService, type PasskeyList, type PasskeySummary } from '../../auth/data-access/passkeys-api.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';

@Component({
  selector: 'app-profile-passkeys-card', standalone: true, imports: [CommonModule, FormsModule],
  templateUrl: './profile-passkeys-card.component.html',
  styles: [':host { display:block; margin-top:1rem } .passkeys-card {padding:1.5rem} .passkeys-actions {display:flex;gap:.75rem;flex-wrap:wrap;margin-block:1rem} li {padding:1rem 0;border-bottom:1px solid var(--border-color)} small {display:block} form {display:grid;gap:.75rem;max-width:32rem}']
})
export class ProfilePasskeysCardComponent implements OnInit {
  private readonly api = inject(PasskeysApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);
  private readonly confirmation = inject(ConfirmationService);
  readonly supported = this.api.supported();
  list: PasskeyList | null = null;
  busy = false; error = ''; notice = ''; password = ''; code = ''; name = '';
  ngOnInit(): void { void this.run(async () => this.load()); }
  private async load() { this.list = await firstValueFrom(this.api.list()); }
  private async run(action: () => Promise<void>) {
    if (this.busy) return;
    this.busy = true; this.error = ''; this.notice = '';
    try { await action(); }
    catch (error) { this.error = apiErrorMessage(error, 'No pudimos completar la operación. Puedes intentar nuevamente.'); }
    finally { this.busy = false; this.cdr.markForCheck(); }
  }
  verifyPassword(): void {
    const password = this.password, code = this.code;
    this.password = ''; this.code = '';
    void this.run(async () => {
      await firstValueFrom(this.api.reauthenticate(password, code));
      this.notice = 'Identidad confirmada. Puedes administrar tus passkeys durante cinco minutos.';
    });
  }
  verifyPasskey(): void {
    void this.run(async () => {
      await this.api.reauthenticateWithPasskey();
      this.notice = 'Identidad confirmada. Puedes administrar tus passkeys durante cinco minutos.';
    });
  }
  add(): void {
    if (!this.name.trim()) { this.error = 'Escribe un nombre para reconocer la passkey.'; return; }
    void this.run(async () => { await this.api.register(this.name.trim()); this.name = ''; await this.load(); this.notice = 'Passkey registrada.'; });
  }
  rename(passkey: PasskeySummary): void {
    void this.run(async () => { await firstValueFrom(this.api.rename(passkey.id, passkey.name.trim())); await this.load(); this.notice = 'Nombre actualizado.'; });
  }
  async revoke(passkey: PasskeySummary): Promise<void> {
    if (this.busy) return;
    const approved = await this.confirmation.ask({ title: 'Eliminar passkey',
      message: 'Esta passkey dejará de funcionar y se cerrarán tus sesiones. Deberás iniciar sesión nuevamente.',
      confirmLabel: 'Eliminar passkey' });
    if (!approved) return;
    await this.run(async () => {
      await firstValueFrom(this.api.revoke(passkey.id));
      this.session.clear();
      await this.router.navigateByUrl('/acceso');
    });
  }
}

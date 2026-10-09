import { ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import {
  LucideKeyRound as KeyRound,
  LucidePencil as Pencil,
  LucidePlus as Plus,
  LucideTrash2 as Trash2
} from '@lucide/angular';
import { PasskeysApiService, type PasskeyList, type PasskeySummary } from '../../auth/data-access/passkeys-api.service';
import {
  isPasskeyCancellation, passkeyApiCode, passkeyErrorMessage, requiresRecentAuthentication
} from '../../auth/data-access/passkey-errors';
import {
  IdentityConfirmationComponent,
  type IdentityConfirmationMethod,
  type IdentityConfirmationMode
} from '../../auth/components/identity-confirmation.component';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { RowActionsMenuComponent, type RowAction } from '../../../shared/ui/row-actions-menu.component';

/**
 * El backend acepta una confirmación durante 300 segundos. Aquí se descuenta
 * un margen para no lanzar la acción en el último segundo; si aun así expiró,
 * el backend responde PASSKEY_RECENT_AUTH_REQUIRED y se vuelve a pedir.
 */
const RECENT_CONFIRMATION_MS = 270_000;

type AddStep = 'identity' | 'name' | 'creating';
type RenameStep = 'name' | 'identity' | 'saving';

type Flow =
  /** `resume`: la confirmación se pidió porque expiró al crear; al confirmar se reintenta. */
  | { kind: 'add'; step: AddStep; mode: IdentityConfirmationMode; intro: string; error: string; resume: boolean }
  | { kind: 'rename'; passkey: PasskeySummary; step: RenameStep; error: string }
  | { kind: 'remove'; passkey: PasskeySummary };

/**
 * Passkeys de «Mi perfil».
 *
 * La pantalla solo responde qué passkeys hay y cómo agregar o administrar una.
 * La confirmación de identidad que exige el backend aparece únicamente cuando
 * el usuario lanza una acción que la necesita, dentro de un diálogo.
 */
@Component({
  selector: 'app-profile-passkeys-card',
  standalone: true,
  imports: [CommonModule, FormsModule, IconComponent, AccessibleDialogDirective, RowActionsMenuComponent,
    IdentityConfirmationComponent],
  templateUrl: './profile-passkeys-card.component.html',
  styleUrl: './profile-passkeys-card.component.scss'
})
export class ProfilePasskeysCardComponent implements OnInit {
  private readonly api = inject(PasskeysApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);

  readonly icons = { KeyRound, Plus };
  readonly supported = this.api.supported();

  list: PasskeyList | null = null;
  loading = false;
  loadError = '';
  /** Una acción en curso fuera de los diálogos (por ejemplo, eliminar). */
  busy = false;
  flow: Flow | null = null;
  newName = '';
  renameValue = '';

  private confirmedAt = 0;
  private confirmedMethod: IdentityConfirmationMethod | null = null;

  ngOnInit(): void { void this.load(); }

  get username(): string { return this.session.session()?.user?.username ?? ''; }

  get count(): number { return this.list?.passkeys.length ?? 0; }
  get maximum(): number { return this.list?.maximum ?? 4; }
  get atMaximum(): boolean { return this.count >= this.maximum; }
  get canAdd(): boolean { return this.supported && !this.atMaximum && !this.busy; }

  async load(): Promise<void> {
    this.loading = true; this.loadError = '';
    try { this.list = await firstValueFrom(this.api.list()); }
    catch (error) {
      this.loadError = passkeyErrorMessage(error, 'No pudimos cargar tus passkeys.');
    } finally { this.loading = false; this.cdr.markForCheck(); }
  }

  get rowActions(): RowAction[] {
    return [
      { id: 'rename', label: 'Renombrar', icon: Pencil, disabled: this.busy },
      { id: 'remove', label: 'Eliminar', icon: Trash2, danger: true, disabled: this.busy }
    ];
  }

  onAction(passkey: PasskeySummary, action: string): void {
    if (action === 'rename') this.startRename(passkey);
    if (action === 'remove') void this.startRemove(passkey);
  }

  /** Texto honesto sobre el tipo: solo lo que el autenticador declaró. */
  kindLabel(passkey: PasskeySummary): string {
    if (!passkey.backupEligible) return 'Vinculada al dispositivo';
    return passkey.backupState ? 'Sincronizable · respaldo disponible' : 'Sincronizable · respaldo no confirmado';
  }

  // --- Confirmación reciente ------------------------------------------------

  /** Lo que el backend aceptaría ahora mismo, según lo confirmado en esta pantalla. */
  private recentlyConfirmed(requiredMethod?: IdentityConfirmationMethod): boolean {
    if (Date.now() - this.confirmedAt >= RECENT_CONFIRMATION_MS) return false;
    return !requiredMethod || this.confirmedMethod === requiredMethod;
  }

  private markConfirmed(method: IdentityConfirmationMethod): void {
    this.confirmedAt = Date.now();
    this.confirmedMethod = method;
  }

  private forgetConfirmation(): void { this.confirmedAt = 0; this.confirmedMethod = null; }

  /** Con passkeys propias se confirma con una; la primera exige contraseña + TOTP. */
  private identityModeForAdd(): IdentityConfirmationMode {
    return this.count === 0 ? 'PASSWORD_TOTP' : 'PASSKEY_PREFERRED';
  }

  // --- Agregar ----------------------------------------------------------------

  startAdd(): void {
    if (!this.canAdd || this.flow) return;
    const first = this.count === 0;
    this.newName = this.suggestedName();
    const mode = this.identityModeForAdd();
    const confirmed = this.recentlyConfirmed(first ? 'PASSWORD_TOTP' : undefined);
    this.flow = {
      kind: 'add', mode, error: '', resume: false,
      step: confirmed ? 'name' : 'identity',
      intro: first
        ? 'Por seguridad, confirma tu contraseña y código TOTP antes de agregar tu primera passkey.'
        : 'Usa una de tus passkeys para continuar.'
    };
  }

  addIdentityConfirmed(method: IdentityConfirmationMethod): void {
    this.markConfirmed(method);
    if (this.flow?.kind !== 'add') return;
    // Si la confirmación se pidió porque expiró a mitad del flujo, se retoma la creación.
    const resume = this.flow.resume;
    this.flow = { ...this.flow, step: 'name', error: '', resume: false };
    if (resume) void this.createPasskey();
  }

  async createPasskey(): Promise<void> {
    const flow = this.flow;
    if (flow?.kind !== 'add' || flow.step === 'creating') return;
    const name = this.newName.trim();
    if (!name) { this.flow = { ...flow, step: 'name', error: 'Escribe un nombre para reconocer la passkey.' }; return; }
    this.flow = { ...flow, step: 'creating', error: '' };
    try {
      await this.api.register(name);
      this.flow = null;
      this.toast.success('Passkey agregada correctamente.');
      await this.load();
    } catch (error) {
      this.handleAddError(error);
    } finally { this.cdr.markForCheck(); }
  }

  private handleAddError(error: unknown): void {
    if (this.flow?.kind !== 'add') return;
    if (requiresRecentAuthentication(error)) {
      this.forgetConfirmation();
      this.flow = { ...this.flow, step: 'identity', mode: this.identityModeForAdd(), error: '', resume: true,
        intro: this.count === 0
          ? 'Por seguridad, confirma tu contraseña y código TOTP antes de agregar tu primera passkey.'
          : 'Tu confirmación anterior expiró. Confírmala de nuevo para crear la passkey.' };
      return;
    }
    if (passkeyApiCode(error) === 'PASSKEY_LIMIT_REACHED') {
      this.flow = null;
      this.toast.error('Has alcanzado el máximo de 4 passkeys.');
      void this.load();
      return;
    }
    this.flow = { ...this.flow, step: 'name', error: isPasskeyCancellation(error)
      ? 'No se completó la verificación con passkey.'
      : passkeyErrorMessage(error, 'No pudimos agregar la passkey. Intenta nuevamente.') };
  }

  /** Una sugerencia editable: el usuario reconoce mejor «iPhone» que «Passkey 2». */
  private suggestedName(): string {
    const agent = navigator.userAgent;
    const device = /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad'
      : /Android/.test(agent) ? 'Android' : /Mac OS X|Macintosh/.test(agent) ? 'Mac'
        : /Windows/.test(agent) ? 'Windows' : /Linux/.test(agent) ? 'Linux' : '';
    const taken = new Set(this.list?.passkeys.map((passkey) => passkey.name.toLowerCase()) ?? []);
    if (device && !taken.has(device.toLowerCase())) return device;
    return `Passkey ${this.count + 1}`;
  }

  // --- Renombrar --------------------------------------------------------------

  startRename(passkey: PasskeySummary): void {
    if (this.busy || this.flow) return;
    this.renameValue = passkey.name;
    this.flow = { kind: 'rename', passkey, step: 'name', error: '' };
  }

  async saveRename(): Promise<void> {
    const flow = this.flow;
    if (flow?.kind !== 'rename' || flow.step === 'saving') return;
    const name = this.renameValue.trim();
    if (!name) { this.flow = { ...flow, error: 'Escribe un nombre para la passkey.' }; return; }
    if (name === flow.passkey.name) { this.flow = null; return; }
    if (!this.recentlyConfirmed()) { this.flow = { ...flow, step: 'identity', error: '' }; return; }
    this.flow = { ...flow, step: 'saving', error: '' };
    try {
      await firstValueFrom(this.api.rename(flow.passkey.id, name));
      this.flow = null;
      this.toast.success('Nombre actualizado.');
      await this.load();
    } catch (error) {
      if (requiresRecentAuthentication(error)) {
        this.forgetConfirmation();
        this.flow = { ...flow, step: 'identity', error: '' };
      } else {
        this.flow = { ...flow, step: 'name', error: passkeyErrorMessage(error, 'No pudimos cambiar el nombre. Intenta nuevamente.') };
        if (passkeyApiCode(error) === 'PASSKEY_NOT_FOUND') void this.load();
      }
    } finally { this.cdr.markForCheck(); }
  }

  renameIdentityConfirmed(method: IdentityConfirmationMethod): void {
    this.markConfirmed(method);
    if (this.flow?.kind !== 'rename') return;
    this.flow = { ...this.flow, step: 'name' };
    void this.saveRename();
  }

  // --- Eliminar ---------------------------------------------------------------

  async startRemove(passkey: PasskeySummary): Promise<void> {
    if (this.busy || this.flow) return;
    const approved = await this.confirmation.ask({
      title: 'Eliminar passkey',
      message: 'Ya no podrás usar esta passkey para iniciar sesión.',
      detail: 'Por seguridad se cerrarán tus sesiones abiertas y deberás iniciar sesión de nuevo.',
      summary: [{ label: 'Nombre', value: passkey.name }],
      confirmLabel: 'Eliminar passkey',
      tone: 'danger'
    });
    if (!approved) return;
    if (!this.recentlyConfirmed()) { this.flow = { kind: 'remove', passkey }; this.cdr.markForCheck(); return; }
    await this.revoke(passkey);
  }

  removeIdentityConfirmed(method: IdentityConfirmationMethod): void {
    this.markConfirmed(method);
    if (this.flow?.kind !== 'remove') return;
    const passkey = this.flow.passkey;
    this.flow = null;
    void this.revoke(passkey);
  }

  private async revoke(passkey: PasskeySummary): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await firstValueFrom(this.api.revoke(passkey.id));
      // El backend invalidó todas las sesiones: hay que volver a entrar.
      this.toast.success('Passkey eliminada. Inicia sesión de nuevo.');
      this.session.clear();
      await this.router.navigateByUrl('/acceso');
    } catch (error) {
      if (requiresRecentAuthentication(error)) {
        this.forgetConfirmation();
        this.flow = { kind: 'remove', passkey };
      } else {
        this.toast.error(passkeyErrorMessage(error, 'No pudimos eliminar la passkey. Intenta nuevamente.'));
        if (passkeyApiCode(error) === 'PASSKEY_NOT_FOUND') void this.load();
      }
    } finally { this.busy = false; this.cdr.markForCheck(); }
  }

  // --- Diálogos ---------------------------------------------------------------

  get flowBusy(): boolean {
    return this.flow?.kind === 'add' ? this.flow.step === 'creating'
      : this.flow?.kind === 'rename' ? this.flow.step === 'saving' : false;
  }

  closeFlow(): void {
    if (this.flowBusy) return;
    this.flow = null;
  }

  flowError(): string {
    const flow = this.flow;
    return !flow || flow.kind === 'remove' ? '' : flow.error;
  }
}

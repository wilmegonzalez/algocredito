import { ChangeDetectorRef } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { Router } from '@angular/router';
import { ProfilePasskeysCardComponent } from './profile-passkeys-card.component';
import { PasskeysApiService, type PasskeyList, type PasskeySummary } from '../../auth/data-access/passkeys-api.service';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';

describe('ProfilePasskeysCardComponent', () => {
  const passkey: PasskeySummary = {
    id: 'key', name: 'Teléfono', createdAt: '2026-10-05T00:00:00Z', lastUsedAt: null,
    backupEligible: true, backupState: false
  };
  const listOf = (count: number): PasskeyList => ({
    maximum: 4,
    passkeys: Array.from({ length: count }, (_, index) => ({ ...passkey, id: `key-${index}`, name: index ? `Llave ${index}` : 'Teléfono' }))
  });
  let api: jasmine.SpyObj<PasskeysApiService>;
  let confirmation: { ask: jasmine.Spy };
  let toast: jasmine.SpyObj<ToastService>;
  let session: { clear: jasmine.Spy; session: jasmine.Spy };
  let router: { navigateByUrl: jasmine.Spy };

  beforeEach(() => {
    api = jasmine.createSpyObj('PasskeysApiService',
      ['supported', 'list', 'reauthenticate', 'reauthenticateWithPasskey', 'register', 'rename', 'revoke']);
    api.supported.and.returnValue(true);
    api.list.and.returnValue(of(listOf(1)));
    api.register.and.resolveTo();
    api.rename.and.returnValue(of({}));
    api.revoke.and.returnValue(of({}));
    api.reauthenticate.and.returnValue(of({}));
    api.reauthenticateWithPasskey.and.resolveTo();
    confirmation = { ask: jasmine.createSpy().and.resolveTo(false) };
    toast = jasmine.createSpyObj('ToastService', ['success', 'error', 'info']);
    session = { clear: jasmine.createSpy(), session: jasmine.createSpy().and.returnValue({user:{username:'fixture-user'}}) };
    router = { navigateByUrl: jasmine.createSpy().and.resolveTo(true) };
    TestBed.configureTestingModule({
      imports: [ProfilePasskeysCardComponent],
      providers: [
        { provide: PasskeysApiService, useValue: api },
        { provide: SessionService, useValue: session },
        { provide: Router, useValue: router },
        { provide: ConfirmationService, useValue: confirmation },
        { provide: ToastService, useValue: toast }
      ]
    });
  });

  async function mount() {
    const fixture = TestBed.createComponent(ProfilePasskeysCardComponent);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    return fixture;
  }
  /** Componentes OnPush: el estado cambiado desde la prueba se marca antes de pintar. */
  function render(fixture: ComponentFixture<ProfilePasskeysCardComponent>) {
    fixture.componentRef.injector.get(ChangeDetectorRef).markForCheck(); fixture.detectChanges();
  }
  const text = (fixture: { nativeElement: HTMLElement }) => fixture.nativeElement.textContent ?? '';
  const addButton = (fixture: { nativeElement: HTMLElement }) =>
    Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find((button) => button.textContent?.includes('Agregar'))!;
  /** La pantalla principal nunca muestra formularios de seguridad. */
  function expectNoSecurityForms(fixture: { nativeElement: HTMLElement }) {
    expect(fixture.nativeElement.querySelector('input')).toBeNull();
    expect(text(fixture)).not.toContain('Contraseña');
    expect(text(fixture)).not.toContain('Código TOTP');
    expect(text(fixture)).not.toContain('Confirmar con passkey');
    expect(text(fixture)).not.toContain('Guardar nombre');
  }

  it('0 passkeys: friendly empty state with a single primary action', async () => {
    api.list.and.returnValue(of(listOf(0)));
    const fixture = await mount();
    expect(text(fixture)).toContain('No tienes passkeys registradas.');
    expect(addButton(fixture).textContent).toContain('Agregar tu primera passkey');
    expect(addButton(fixture).disabled).toBeFalse();
    expectNoSecurityForms(fixture);
  });

  it('1 passkey: summary, card and an actions menu, without forms or a red delete button', async () => {
    const fixture = await mount();
    expect(text(fixture)).toContain('1 de 4 passkeys');
    expect(text(fixture)).toContain('Teléfono');
    expect(text(fixture)).toContain('respaldo no confirmado');
    expect(text(fixture)).toContain('Todavía sin uso');
    expect(text(fixture)).not.toContain('iCloud');
    expect(fixture.nativeElement.querySelector('button.button.danger')).toBeNull();
    expect(fixture.nativeElement.querySelector('[aria-label="Acciones para Teléfono"]')).not.toBeNull();
    expect(text(fixture)).not.toMatch(/MFA|WebAuthn|FIDO|\bUV\b/);
    expectNoSecurityForms(fixture);
  });

  it('4 passkeys: adding is disabled before starting the flow and the limit is explained', async () => {
    api.list.and.returnValue(of(listOf(4)));
    const fixture = await mount();
    expect(text(fixture)).toContain('4 de 4 passkeys');
    expect(addButton(fixture).disabled).toBeTrue();
    expect(text(fixture)).toContain('Has alcanzado el máximo de 4 passkeys.');
    fixture.componentInstance.startAdd();
    expect(fixture.componentInstance.flow).toBeNull();
  });

  it('first passkey: password + TOTP, then name, then creation and a success toast', async () => {
    api.list.and.returnValue(of(listOf(0)));
    const fixture = await mount(), page = fixture.componentInstance;
    page.startAdd(); render(fixture);
    expect(page.flow).toEqual(jasmine.objectContaining({ kind: 'add', step: 'identity', mode: 'PASSWORD_TOTP' }));
    expect(text(fixture)).toContain('antes de agregar tu primera passkey');
    expect(fixture.nativeElement.querySelector('input[type=password]')).not.toBeNull();
    page.addIdentityConfirmed('PASSWORD_TOTP'); render(fixture);
    expect(page.flow).toEqual(jasmine.objectContaining({ step: 'name' }));
    expect(page.newName.trim()).not.toBe('');
    api.list.and.returnValue(of(listOf(1)));
    page.newName = 'Mi Mac';
    await page.createPasskey(); render(fixture);
    expect(api.register).toHaveBeenCalledOnceWith('Mi Mac');
    expect(page.flow).toBeNull();
    expect(toast.success).toHaveBeenCalledWith('Passkey agregada correctamente.');
    expect(text(fixture)).toContain('1 de 4 passkeys');
  });

  it('additional passkey: step-up prefers an existing passkey', async () => {
    const fixture = await mount(), page = fixture.componentInstance;
    page.startAdd();
    expect(page.flow).toEqual(jasmine.objectContaining({ kind: 'add', step: 'identity', mode: 'PASSKEY_PREFERRED' }));
    page.addIdentityConfirmed('PASSKEY');
    page.newName = 'Llave USB';
    await page.createPasskey();
    expect(api.register).toHaveBeenCalledOnceWith('Llave USB');
  });

  it('a recent confirmation is not requested again', async () => {
    const page = (await mount()).componentInstance;
    page.startAdd(); page.addIdentityConfirmed('PASSKEY'); page.closeFlow();
    page.startAdd();
    expect(page.flow).toEqual(jasmine.objectContaining({ step: 'name' }));
  });

  it('a passkey confirmation never replaces password + TOTP for the first passkey', async () => {
    api.list.and.returnValue(of(listOf(0)));
    const page = (await mount()).componentInstance;
    page.startAdd(); page.closeFlow();
    (page as unknown as { markConfirmed(method: string): void }).markConfirmed('PASSKEY');
    page.startAdd();
    expect(page.flow).toEqual(jasmine.objectContaining({ step: 'identity', mode: 'PASSWORD_TOTP' }));
  });

  it('shows a waiting state during creation and ignores a second submit', async () => {
    let resolve!: () => void;
    api.register.and.returnValue(new Promise<void>((done) => { resolve = done; }));
    const fixture = await mount(), page = fixture.componentInstance;
    page.startAdd(); page.addIdentityConfirmed('PASSKEY'); page.newName = 'Teléfono 2';
    const pending = page.createPasskey(); page.createPasskey(); render(fixture);
    expect(text(fixture)).toContain('Esperando tu passkey…');
    page.closeFlow();
    expect(page.flow).not.toBeNull();
    resolve(); await pending;
    expect(api.register).toHaveBeenCalledTimes(1);
  });

  it('cancelling the system prompt returns to the name step with a plain message', async () => {
    api.register.and.rejectWith({ name: 'NotAllowedError', message: 'The operation timed out' });
    const page = (await mount()).componentInstance;
    page.startAdd(); page.addIdentityConfirmed('PASSKEY'); page.newName = 'Teléfono 2';
    await page.createPasskey();
    expect(page.flow).toEqual(jasmine.objectContaining({ step: 'name', error: 'No se completó la verificación con passkey.' }));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('an expired confirmation asks again and then resumes creation', async () => {
    api.register.and.returnValues(
      Promise.reject({ error: { code: 'PASSKEY_RECENT_AUTH_REQUIRED', message: 'x' } }),
      Promise.resolve()
    );
    const page = (await mount()).componentInstance;
    page.startAdd(); page.addIdentityConfirmed('PASSKEY'); page.newName = 'Teléfono 2';
    await page.createPasskey();
    expect(page.flow).toEqual(jasmine.objectContaining({ step: 'identity', resume: true }));
    page.addIdentityConfirmed('PASSKEY');
    await new Promise((done) => setTimeout(done));
    expect(api.register).toHaveBeenCalledTimes(2);
    expect(toast.success).toHaveBeenCalledWith('Passkey agregada correctamente.');
  });

  it('limit reached by the backend closes the flow with an error toast', async () => {
    api.register.and.rejectWith({ error: { code: 'PASSKEY_LIMIT_REACHED', message: 'x' } });
    const page = (await mount()).componentInstance;
    page.startAdd(); page.addIdentityConfirmed('PASSKEY');
    await page.createPasskey();
    expect(page.flow).toBeNull();
    expect(toast.error).toHaveBeenCalledWith('Has alcanzado el máximo de 4 passkeys.');
  });

  it('rename asks for identity when needed and confirms with a toast', async () => {
    const fixture = await mount(), page = fixture.componentInstance;
    page.onAction(listOf(1).passkeys[0], 'rename'); render(fixture);
    expect(page.renameValue).toBe('Teléfono');
    page.renameValue = 'iPhone de trabajo';
    await page.saveRename();
    expect(page.flow).toEqual(jasmine.objectContaining({ kind: 'rename', step: 'identity' }));
    expect(api.rename).not.toHaveBeenCalled();
    page.renameIdentityConfirmed('PASSKEY');
    await new Promise((done) => setTimeout(done));
    expect(api.rename).toHaveBeenCalledOnceWith('key-0', 'iPhone de trabajo');
    expect(toast.success).toHaveBeenCalledWith('Nombre actualizado.');
    expect(page.flow).toBeNull();
  });

  it('cancelling the delete dialog keeps the passkey', async () => {
    const page = (await mount()).componentInstance;
    await page.startRemove(passkey);
    expect(confirmation.ask).toHaveBeenCalledWith(jasmine.objectContaining({ title: 'Eliminar passkey', tone: 'danger' }));
    expect(api.revoke).not.toHaveBeenCalled();
    expect(page.flow).toBeNull();
  });

  it('delete: confirmation, then identity, then revoke and sign-in again', async () => {
    confirmation.ask.and.resolveTo(true);
    const page = (await mount()).componentInstance;
    await page.startRemove(passkey);
    expect(page.flow).toEqual(jasmine.objectContaining({ kind: 'remove' }));
    expect(api.revoke).not.toHaveBeenCalled();
    page.removeIdentityConfirmed('PASSKEY');
    await new Promise((done) => setTimeout(done));
    expect(api.revoke).toHaveBeenCalledOnceWith('key');
    expect(session.clear).toHaveBeenCalled();
    expect(router.navigateByUrl).toHaveBeenCalledWith('/acceso');
  });

  it('a rejected delete shows an error toast and keeps the session', async () => {
    confirmation.ask.and.resolveTo(true);
    api.revoke.and.returnValue(throwError(() => ({ error: { code: 'PASSKEY_LAST_METHOD', message: 'Conserva una passkey o activa contraseña y TOTP antes de eliminar el último método.' } })));
    const page = (await mount()).componentInstance;
    await page.startRemove(passkey);
    page.removeIdentityConfirmed('PASSKEY');
    await new Promise((done) => setTimeout(done));
    expect(toast.error).toHaveBeenCalledWith('Conserva una passkey o activa contraseña y TOTP antes de eliminar el último método.');
    expect(session.clear).not.toHaveBeenCalled();
    expect(page.busy).toBeFalse();
  });

  it('unsupported browser can still manage existing passkeys but not create new ones', async () => {
    api.supported.and.returnValue(false);
    const fixture = await mount();
    expect(addButton(fixture).disabled).toBeTrue();
    expect(text(fixture)).toContain('Este navegador no permite crear passkeys');
    expect(fixture.componentInstance.rowActions.map((action) => action.label)).toEqual(['Renombrar', 'Eliminar']);
  });

  it('network failures do not leave the card loading and allow retry', async () => {
    api.list.and.returnValue(throwError(() => new Error('offline')));
    const fixture = await mount();
    expect(fixture.componentInstance.loading).toBeFalse();
    expect(text(fixture)).toContain('Reintentar');
  });
});

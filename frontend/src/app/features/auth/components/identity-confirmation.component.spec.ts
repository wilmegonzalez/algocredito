import { ChangeDetectorRef } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { IdentityConfirmationComponent } from './identity-confirmation.component';
import { PasskeysApiService } from '../data-access/passkeys-api.service';

describe('IdentityConfirmationComponent', () => {
  let api: jasmine.SpyObj<PasskeysApiService>;

  beforeEach(() => {
    api = jasmine.createSpyObj('PasskeysApiService', ['reauthenticate', 'reauthenticateWithPasskey']);
    api.reauthenticate.and.returnValue(of({}));
    api.reauthenticateWithPasskey.and.resolveTo();
    TestBed.configureTestingModule({
      imports: [IdentityConfirmationComponent],
      providers: [{ provide: PasskeysApiService, useValue: api }]
    });
  });

  function mount(mode: 'PASSWORD_TOTP' | 'PASSKEY_PREFERRED', supported = true) {
    const fixture = TestBed.createComponent(IdentityConfirmationComponent);
    fixture.componentInstance.mode = mode;
    fixture.componentInstance.passkeysSupported = supported;
    fixture.detectChanges();
    return fixture;
  }
  /** Componentes OnPush: el estado cambiado desde la prueba se marca antes de pintar. */
  function render(fixture: ComponentFixture<IdentityConfirmationComponent>) {
    fixture.componentRef.injector.get(ChangeDetectorRef).markForCheck(); fixture.detectChanges();
  }
  const text = (fixture: { nativeElement: HTMLElement }) => fixture.nativeElement.textContent ?? '';
  const passwordInput = (fixture: { nativeElement: HTMLElement }) => fixture.nativeElement.querySelector('input[type=password]');

  it('offers the passkey first and keeps password + TOTP collapsed', () => {
    const fixture = mount('PASSKEY_PREFERRED');
    expect(text(fixture)).toContain('Confirmar con passkey');
    expect(passwordInput(fixture)).toBeNull();
    const toggle = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find((button) => button.textContent?.includes('Usar contraseña'))!;
    toggle.click(); fixture.detectChanges();
    expect(passwordInput(fixture)).not.toBeNull();
    expect(text(fixture)).not.toContain('Confirmar con passkey');
  });

  it('first passkey mode only accepts password + TOTP', () => {
    const fixture = mount('PASSWORD_TOTP');
    expect(passwordInput(fixture)).not.toBeNull();
    expect(text(fixture)).not.toContain('Confirmar con passkey');
  });

  it('falls back to password + TOTP when the browser cannot use passkeys', async () => {
    const fixture = mount('PASSKEY_PREFERRED', false);
    fixture.detectChanges();
    expect(passwordInput(fixture)).not.toBeNull();
  });

  it('confirms with a passkey, shows the waiting state and emits the method', async () => {
    let resolve!: () => void;
    api.reauthenticateWithPasskey.and.returnValue(new Promise<void>((done) => { resolve = done; }));
    const fixture = mount('PASSKEY_PREFERRED'), page = fixture.componentInstance;
    const emitted: string[] = []; page.confirmed.subscribe((method) => emitted.push(method));
    const pending = page.confirmWithPasskey(); page.confirmWithPasskey(); render(fixture);
    expect(text(fixture)).toContain('Esperando tu passkey…');
    resolve(); await pending;
    expect(api.reauthenticateWithPasskey).toHaveBeenCalledTimes(1);
    expect(emitted).toEqual(['PASSKEY']);
    expect(page.busy).toBeFalse();
  });

  it('a cancelled system prompt returns cleanly with a plain message', async () => {
    api.reauthenticateWithPasskey.and.rejectWith({ name: 'NotAllowedError', message: 'technical' });
    const fixture = mount('PASSKEY_PREFERRED'), page = fixture.componentInstance;
    const emitted: string[] = []; page.confirmed.subscribe((method) => emitted.push(method));
    await page.confirmWithPasskey(); render(fixture);
    expect(emitted).toEqual([]);
    expect(page.error).toBe('No se completó la verificación con passkey.');
    expect(text(fixture)).not.toContain('technical');
  });

  it('password + TOTP clears secrets and emits the method', async () => {
    const fixture = mount('PASSWORD_TOTP'), page = fixture.componentInstance;
    const emitted: string[] = []; page.confirmed.subscribe((method) => emitted.push(method));
    page.password = 'throwaway'; page.code = '123456';
    await page.confirmWithPassword();
    expect(api.reauthenticate).toHaveBeenCalledWith('throwaway', '123456');
    expect(page.password).toBe(''); expect(page.code).toBe('');
    expect(emitted).toEqual(['PASSWORD_TOTP']);
  });

  it('wrong password or code stays in the dialog with a clear message', async () => {
    api.reauthenticate.and.returnValue(throwError(() => ({ error: { code: 'REAUTHENTICATION_FAILED', message: 'x' } })));
    const fixture = mount('PASSWORD_TOTP'), page = fixture.componentInstance;
    page.password = 'bad'; page.code = '000000';
    await page.confirmWithPassword(); render(fixture);
    expect(page.error).toBe('La contraseña o el código no son correctos.');
    expect(page.busy).toBeFalse();
  });

  it('provides a visible immutable username context separate from the numeric OTP', () => {
    const fixture = mount('PASSWORD_TOTP');
    const root = fixture.nativeElement as HTMLElement;
    const username = root.querySelector<HTMLInputElement>('input[autocomplete=username]');
    const password = root.querySelector<HTMLInputElement>('input[autocomplete=current-password]');
    const otp = root.querySelector<HTMLInputElement>('input[autocomplete=one-time-code]');
    expect(username).not.toBeNull();
    expect(username?.readOnly).toBeTrue();
    expect(password?.id).toBeTruthy();
    expect(otp?.name).toBe('totpCode');
    expect(otp?.type).toBe('text');
    expect(otp?.inputMode).toBe('numeric');
    expect(otp?.id).toBeTruthy();
  });

  it('does not submit an incomplete TOTP code', async () => {
    const page = mount('PASSWORD_TOTP').componentInstance;
    page.password = 'secret'; page.code = '12';
    await page.confirmWithPassword();
    expect(api.reauthenticate).not.toHaveBeenCalled();
  });
});

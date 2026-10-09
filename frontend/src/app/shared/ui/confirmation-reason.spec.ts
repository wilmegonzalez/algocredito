import { TestBed } from '@angular/core/testing';
import { ConfirmationOutletComponent } from './confirmation-outlet.component';
import { ConfirmationService } from '../../core/confirmation.service';

/*
 * El motivo de un cambio se pide al confirmarlo, junto al resumen de lo que va
 * a pasar. En un recuadro al final del formulario se rellenaba antes de saber
 * qué se estaba confirmando —o se quedaba vacío y el botón fallaba sin decir
 * dónde estaba el problema.
 */

function montar() {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ imports: [ConfirmationOutletComponent] });
  const fixture = TestBed.createComponent(ConfirmationOutletComponent);
  fixture.detectChanges();
  return fixture;
}

function escribirMotivo(fixture: ReturnType<typeof montar>, texto: string): void {
  const campo = (fixture.nativeElement as HTMLElement)
    .querySelector<HTMLTextAreaElement>('.confirm-reason textarea')!;
  campo.value = texto;
  campo.dispatchEvent(new Event('input'));
  fixture.detectChanges();
}

function boton(fixture: ReturnType<typeof montar>, texto: string): HTMLButtonElement {
  return [...(fixture.nativeElement as HTMLElement)
    .querySelectorAll<HTMLButtonElement>('.confirm-actions button')]
    .find((item) => item.textContent?.includes(texto))!;
}

describe('confirmación con motivo', () => {
  it('no deja confirmar mientras el motivo no alcance el mínimo', async () => {
    const fixture = montar();
    const confirmation = TestBed.inject(ConfirmationService);
    const respuesta = confirmation.askReason({
      title: '¿Guardar políticas?',
      message: 'Se aplicarán a las próximas operaciones.',
      reason: { label: 'Motivo del cambio *', minLength: 3 }
    });
    fixture.detectChanges();

    expect(boton(fixture, 'Confirmar').disabled).toBeTrue();
    escribirMotivo(fixture, 'ab');
    expect(boton(fixture, 'Confirmar').disabled).toBeTrue();

    escribirMotivo(fixture, 'Ajuste de tasas de septiembre');
    expect(boton(fixture, 'Confirmar').disabled).toBeFalse();
    boton(fixture, 'Confirmar').click();
    expect(await respuesta).toBe('Ajuste de tasas de septiembre');
  });

  it('cancelar devuelve nada, no un motivo vacío', async () => {
    const fixture = montar();
    const confirmation = TestBed.inject(ConfirmationService);
    const respuesta = confirmation.askReason({
      title: '¿Guardar políticas?',
      message: 'Se aplicarán a las próximas operaciones.',
      reason: { label: 'Motivo del cambio *' }
    });
    fixture.detectChanges();
    escribirMotivo(fixture, 'Escrito y luego cancelado');
    boton(fixture, 'Cancelar').click();

    // `null` distingue «canceló» de «confirmó sin escribir», que no puede pasar.
    expect(await respuesta).toBeNull();
  });

  it('una confirmación sin motivo se comporta como siempre', async () => {
    const fixture = montar();
    const confirmation = TestBed.inject(ConfirmationService);
    const respuesta = confirmation.ask({
      title: '¿Continuar?', message: 'Sin justificación requerida.'
    });
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement)
      .querySelector('.confirm-reason')).toBeNull();
    expect(boton(fixture, 'Confirmar').disabled).toBeFalse();
    boton(fixture, 'Confirmar').click();
    expect(await respuesta).toBeTrue();
  });

  /*
   * El texto de una confirmación no puede sobrevivir a la siguiente: sería
   * justificar un cambio con el motivo de otro.
   */
  it('el motivo no se arrastra de una confirmación a la siguiente', async () => {
    const fixture = montar();
    const confirmation = TestBed.inject(ConfirmationService);
    const primera = confirmation.askReason({
      title: 'Primera', message: 'Una.', reason: { label: 'Motivo *' }
    });
    fixture.detectChanges();
    escribirMotivo(fixture, 'Motivo de la primera');
    boton(fixture, 'Confirmar').click();
    await primera;

    void confirmation.askReason({
      title: 'Segunda', message: 'Otra.', reason: { label: 'Motivo *' }
    });
    fixture.detectChanges();
    const campo = (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLTextAreaElement>('.confirm-reason textarea')!;
    expect(campo.value).toBe('');
    expect(boton(fixture, 'Confirmar').disabled).toBeTrue();
    confirmation.cancel();
  });
});

function escribir(fixture: ReturnType<typeof montar>, selector: string, texto: string): void {
  const campo = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(selector)!;
  campo.value = texto;
  campo.dispatchEvent(new Event('input'));
  fixture.detectChanges();
}

/*
 * Una operación sensible (revertir un desembolso) pide motivo y
 * reautenticación en la misma confirmación: las credenciales de MFA para
 * acciones sensibles, que viajan una vez con la operación.
 */
describe('confirmación con reautenticación', () => {
  const opciones = (mfaEnabled: boolean) => ({
    title: 'Confirmar reversión del desembolso',
    message: 'Se revertirá el desembolso de este préstamo.',
    reason: { label: 'Motivo de la reversión', minLength: 10 },
    reauthentication: { username: 'ana', mfaEnabled }
  });

  it('exige motivo, contraseña y TOTP con MFA activo, y los devuelve juntos', async () => {
    const fixture = montar();
    const confirmation = TestBed.inject(ConfirmationService);
    const respuesta = confirmation.askReauthenticated(opciones(true));
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;

    expect(element.querySelector<HTMLInputElement>('input[autocomplete="username"]')!.value).toBe('ana');
    expect(element.querySelector('input[autocomplete="current-password"]')).not.toBeNull();
    expect(element.querySelector('input[autocomplete="one-time-code"]')).not.toBeNull();

    escribirMotivo(fixture, 'Cliente desistió del crédito');
    expect(boton(fixture, 'Confirmar').disabled).toBeTrue();
    escribir(fixture, 'input[autocomplete="current-password"]', 'clave-actual');
    expect(boton(fixture, 'Confirmar').disabled).toBeTrue();
    escribir(fixture, 'input[autocomplete="one-time-code"]', '12345');
    expect(boton(fixture, 'Confirmar').disabled).toBeTrue();
    escribir(fixture, 'input[autocomplete="one-time-code"]', '123456');
    expect(boton(fixture, 'Confirmar').disabled).toBeFalse();

    boton(fixture, 'Confirmar').click();
    expect(await respuesta).toEqual({
      reason: 'Cliente desistió del crédito', password: 'clave-actual', totpCode: '123456'
    });
  });

  it('sin MFA activo basta la contraseña', async () => {
    const fixture = montar();
    const confirmation = TestBed.inject(ConfirmationService);
    const respuesta = confirmation.askReauthenticated(opciones(false));
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).querySelector('input[autocomplete="one-time-code"]')).toBeNull();
    escribirMotivo(fixture, 'Cliente desistió del crédito');
    escribir(fixture, 'input[autocomplete="current-password"]', 'clave-actual');
    boton(fixture, 'Confirmar').click();
    expect(await respuesta).toEqual({
      reason: 'Cliente desistió del crédito', password: 'clave-actual', totpCode: ''
    });
  });

  it('cancelar no devuelve credenciales y la siguiente confirmación empieza vacía', async () => {
    const fixture = montar();
    const confirmation = TestBed.inject(ConfirmationService);
    const primera = confirmation.askReauthenticated(opciones(false));
    fixture.detectChanges();
    escribir(fixture, 'input[autocomplete="current-password"]', 'clave-actual');
    confirmation.cancel();
    expect(await primera).toBeNull();

    void confirmation.askReauthenticated(opciones(false));
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement)
      .querySelector<HTMLInputElement>('input[autocomplete="current-password"]')!.value).toBe('');
  });
});

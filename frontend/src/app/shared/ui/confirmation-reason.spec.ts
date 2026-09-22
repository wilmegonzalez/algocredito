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

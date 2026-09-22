import { Directive, ElementRef, HostListener, Input, inject } from '@angular/core';
import { NgControl } from '@angular/forms';
import {
  applyMask,
  digitsOf,
  maskCaretPosition,
  type MaskKind
} from '../utils/input-mask';

/**
 * Pone los guiones mientras se teclea.
 *
 * Escribe en el propio campo y avisa a `ngModel`, de modo que lo que se ve es
 * exactamente lo que se guarda: no hay un valor oculto distinto del de
 * pantalla, que es la forma habitual de que un teléfono acabe guardado de tres
 * maneras distintas según por dónde se editó.
 *
 * Acepta pegar un número con paréntesis o espacios —se queda con los dígitos—
 * y respeta el borrado: retroceder sobre un guion borra el dígito anterior en
 * vez de dejar el cursor atascado.
 */
@Directive({
  selector: 'input[appInputMask]',
  standalone: true
})
export class InputMaskDirective {
  private readonly element = inject<ElementRef<HTMLInputElement>>(ElementRef);
  private readonly control = inject(NgControl, { optional: true, self: true });

  @Input({ required: true }) appInputMask!: MaskKind;

  @HostListener('input')
  onInput(): void {
    this.reformat();
  }

  /*
   * Al salir del campo se vuelve a formatear: un valor que llegó del servidor
   * sin guiones —o pegado de un correo— se ordena solo, sin pedir que alguien
   * lo reescriba.
   */
  @HostListener('blur')
  onBlur(): void {
    this.reformat();
  }

  private reformat(): void {
    const input = this.element.nativeElement;
    const cursor = input.selectionStart ?? input.value.length;
    const digitosAntes = digitsOf(input.value.slice(0, cursor)).length;
    const formateado = applyMask(input.value, this.appInputMask);
    if (formateado === input.value) return;

    input.value = formateado;
    this.control?.control?.setValue(formateado, { emitEvent: false });
    const posicion = maskCaretPosition(formateado, digitosAntes);
    input.setSelectionRange(posicion, posicion);
  }
}

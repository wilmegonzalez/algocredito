import { Directive, ElementRef, HostListener, Input, forwardRef, inject } from '@angular/core';
import {
  type AbstractControl, type ControlValueAccessor, NG_VALIDATORS, NG_VALUE_ACCESSOR,
  type ValidationErrors, type Validator
} from '@angular/forms';
import {
  amountCaretPosition, formatAmountInput, formatAmountValue, parseAmount, significantCount
} from '../utils/amount-input';

/**
 * Campo de importe que se lee como se leen los importes en la aplicación.
 *
 * Un `<input type="number">` enseña `1000000` y deja contar ceros a quien lo
 * mira; aquí se ve `1,000,000` desde que se teclea el cuarto dígito. El
 * campo es de texto para poder pintar las comas, pero el modelo sigue siendo
 * un número: lo que se guarda no cambia, solo lo que se ve.
 *
 * Como el campo deja de ser numérico, Angular deja de validar `min` y `max`
 * por su cuenta —sus validadores solo se enganchan a `type="number"`—, así
 * que se validan aquí con los mismos atributos y los mismos errores
 * (`min`, `max`) para que las pantallas no tengan que cambiar sus mensajes.
 */
@Directive({
  selector: 'input[appAmountInput]',
  standalone: true,
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => AmountInputDirective), multi: true },
    { provide: NG_VALIDATORS, useExisting: forwardRef(() => AmountInputDirective), multi: true }
  ],
  host: {
    inputmode: 'decimal',
    autocomplete: 'off'
  }
})
export class AmountInputDirective implements ControlValueAccessor, Validator {
  private readonly element = inject<ElementRef<HTMLInputElement>>(ElementRef);
  private onChange: (value: number | null) => void = () => {};
  private onTouched: () => void = () => {};
  private onValidatorChange: () => void = () => {};
  private minimo: number | null = null;
  private maximo: number | null = null;

  @Input() set min(value: number | string | null | undefined) {
    this.minimo = toNumber(value);
    this.onValidatorChange();
  }
  @Input() set max(value: number | string | null | undefined) {
    this.maximo = toNumber(value);
    this.onValidatorChange();
  }

  @HostListener('input')
  onInput(): void {
    const input = this.element.nativeElement;
    const cursor = input.selectionStart ?? input.value.length;
    const significativosAntes = significantCount(input.value.slice(0, cursor));
    const formateado = formatAmountInput(input.value);
    if (formateado !== input.value) {
      input.value = formateado;
      const posicion = amountCaretPosition(formateado, significativosAntes);
      input.setSelectionRange(posicion, posicion);
    }
    this.onChange(parseAmount(formateado));
  }

  /*
   * Al salir se cierra lo que quedó a medias: «1,000.» pasa a «1,000» y
   * «.5» a «0.5». El valor no cambia; solo deja de verse un punto colgando.
   */
  @HostListener('blur')
  onBlur(): void {
    const input = this.element.nativeElement;
    input.value = formatAmountValue(parseAmount(input.value));
    this.onTouched();
  }

  writeValue(value: number | string | null | undefined): void {
    const numero = typeof value === 'string' ? parseAmount(value) : toNumber(value);
    this.element.nativeElement.value = formatAmountValue(numero);
  }

  registerOnChange(fn: (value: number | null) => void): void { this.onChange = fn; }
  registerOnTouched(fn: () => void): void { this.onTouched = fn; }
  registerOnValidatorChange(fn: () => void): void { this.onValidatorChange = fn; }
  setDisabledState(isDisabled: boolean): void { this.element.nativeElement.disabled = isDisabled; }

  validate(control: AbstractControl): ValidationErrors | null {
    const valor = toNumber(control.value);
    if (valor === null) return null;
    if (this.minimo !== null && valor < this.minimo) {
      return { min: { min: this.minimo, actual: valor } };
    }
    if (this.maximo !== null && valor > this.maximo) {
      return { max: { max: this.maximo, actual: valor } };
    }
    return null;
  }
}

function toNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const numero = Number(value);
  return Number.isFinite(numero) ? numero : null;
}

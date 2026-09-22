import { Component, ElementRef, Input, forwardRef, inject } from '@angular/core';
import { NG_VALUE_ACCESSOR, type ControlValueAccessor } from '@angular/forms';
import {
  caretAfterFormat,
  digitsBefore,
  displayMoneyValue,
  formatMoneyInput,
  parseMoneyInput
} from './money-input.logic';

/**
 * Campo de importe.
 *
 * Enseña el número como se lee —`9,455.96`— y entrega un `number` limpio al
 * formulario. El campo numérico del navegador no agrupa: escribía `9455.96` y
 * había que contar las cifras para saber si eran nueve mil o noventa y cuatro
 * mil, justo donde equivocarse cuesta dinero. También quita las flechas de
 * incremento, que en un cobro solo sirven para subir el importe sin querer.
 *
 * El valor que sale es siempre un número o `null`; el texto con comas no sale
 * de aquí.
 */
@Component({
  selector: 'app-money-input',
  standalone: true,
  providers: [{
    provide: NG_VALUE_ACCESSOR,
    useExisting: forwardRef(() => MoneyInputComponent),
    multi: true
  }],
  template: `
    <span class="money-field">
      @if (symbol) { <span class="money-symbol">{{ symbol }}</span> }
      <input
        type="text"
        inputmode="decimal"
        autocomplete="off"
        [attr.name]="name"
        [attr.id]="inputId"
        [attr.aria-label]="ariaLabel"
        [attr.placeholder]="placeholder"
        [disabled]="disabled"
        [value]="display"
        (input)="onInput($event)"
        (blur)="onBlur()"
      >
    </span>
  `,
  styles: [`
    .money-field { position: relative; display: block; }
    .money-symbol {
      position: absolute; left: 13px; top: 50%; transform: translateY(-50%);
      color: var(--text-neutral-muted); font-size: 12px; font-weight: 750;
      pointer-events: none;
    }
    input { width: 100%; font-variant-numeric: tabular-nums; }
    .money-field:has(.money-symbol) input { padding-left: 46px; }
  `]
})
export class MoneyInputComponent implements ControlValueAccessor {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  @Input() name = '';
  @Input() inputId = '';
  @Input() ariaLabel = '';
  @Input() placeholder = '';
  /** Símbolo de la moneda, dentro del campo: «RD$», «US$». */
  @Input() symbol = '';

  display = '';
  disabled = false;

  private onChange: (value: number | null) => void = () => {};
  private onTouched: () => void = () => {};

  writeValue(value: number | null): void {
    this.display = displayMoneyValue(value);
  }

  registerOnChange(fn: (value: number | null) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(disabled: boolean): void {
    this.disabled = disabled;
  }

  onInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const caret = input.selectionStart ?? input.value.length;
    const digitos = digitsBefore(input.value, caret);
    const formateado = formatMoneyInput(input.value);
    this.display = formateado;
    input.value = formateado;
    /*
     * El cursor se recoloca contando dígitos: al meter una coma delante, la
     * posición se corre y el cursor saltaría al sitio equivocado, de modo que
     * la siguiente cifra acabaría en medio del número.
     */
    const posicion = caretAfterFormat(formateado, digitos);
    input.setSelectionRange(posicion, posicion);
    this.onChange(parseMoneyInput(formateado));
  }

  onBlur(): void {
    // Al salir se completan los centavos: una columna donde unos importes
    // llevan decimales y otros no obliga a mirar dos veces para compararlos.
    const valor = parseMoneyInput(this.display);
    this.display = displayMoneyValue(valor);
    const input = this.host.nativeElement.querySelector('input');
    if (input) input.value = this.display;
    this.onTouched();
  }
}

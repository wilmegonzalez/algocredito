import { Directive, ElementRef, HostListener, inject } from '@angular/core';
import { collectFormErrors, focusFirstInvalid, type FormErrorSummaryItem } from '../utils/form-validation';

/**
 * Al enviar un formulario con errores, enfoca el primer campo inválido y
 * recoge los errores visibles para el resumen superior.
 *
 *   <form #v="validationFocus" appValidationFocus (ngSubmit)="save(f)">
 *     <app-form-error-summary [items]="v.errors" [root]="v.root" />
 *
 * Se espera a que Angular marque los campos como tocados (lo hace el
 * manejador de envío del padre) antes de mirar el DOM, por eso el retardo
 * de una vuelta de bucle. Nada aquí valida: solo comunica lo ya validado.
 */
@Directive({
  selector: 'form[appValidationFocus]',
  standalone: true,
  exportAs: 'validationFocus'
})
export class ValidationFocusDirective {
  private readonly element = inject(ElementRef<HTMLFormElement>);
  errors: FormErrorSummaryItem[] = [];

  get root(): HTMLFormElement {
    return this.element.nativeElement;
  }

  @HostListener('submit')
  onSubmit(): void {
    setTimeout(() => {
      this.errors = collectFormErrors(this.root);
      if (this.errors.length) focusFirstInvalid(this.root);
    });
  }

  /** Cuando el padre corrige o cierra, se limpia el resumen. */
  @HostListener('input')
  onInput(): void {
    if (this.errors.length) this.errors = collectFormErrors(this.root);
  }
}

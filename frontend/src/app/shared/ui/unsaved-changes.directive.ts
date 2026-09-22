import { DestroyRef, Directive, HostListener, inject } from '@angular/core';
import { NgForm } from '@angular/forms';
import { UnsavedChangesService } from '../services/unsaved-changes.service';

/**
 * Registra un formulario en el control de cambios sin guardar.
 *
 *   <form #f="ngForm" appUnsavedChanges (ngSubmit)="save(f)">
 *
 * «Sucio» es lo que dice Angular (`NgForm.dirty`): la persona tocó algo. Al
 * destruirse el formulario —diálogo cerrado, pantalla cambiada tras
 * guardar— se da de baja solo.
 */
@Directive({
  selector: 'form[appUnsavedChanges]',
  standalone: true
})
export class UnsavedChangesDirective {
  private readonly form = inject(NgForm);
  private readonly registry = inject(UnsavedChangesService);
  private readonly token = Symbol('form');

  constructor() {
    this.registry.register(this.token, () => this.form.dirty === true, () => this.form.form.markAsPristine());
    inject(DestroyRef).onDestroy(() => this.registry.unregister(this.token));
  }

  @HostListener('input')
  @HostListener('change')
  onChange(): void {
    // NgForm marca `dirty` en el mismo evento; se recalcula justo después.
    setTimeout(() => this.registry.refresh());
  }

  /** Tras guardar con éxito, el formulario ya no tiene nada que perder. */
  markSaved(): void {
    this.form.form.markAsPristine();
    this.registry.refresh();
  }
}

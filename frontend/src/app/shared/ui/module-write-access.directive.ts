import {
  Directive, DoCheck, ElementRef, HostListener, Input, OnChanges, Renderer2, effect, inject
} from '@angular/core';
import { SessionService } from '../../core/session.service';
import type { ModuleCode } from '../../core/plan-modules';

/**
 * Aplica la política de escritura de módulos a controles interactivos.
 * El estado inicial es bloqueado y se reevalúa al cambiar la sesión.
 */
@Directive({
  selector: '[appModuleWriteAccess]',
  standalone: true
})
export class ModuleWriteAccessDirective implements OnChanges, DoCheck {
  private readonly session = inject(SessionService);
  private readonly element = inject(ElementRef<HTMLElement>);
  private readonly renderer = inject(Renderer2);

  @Input({ required: true }) appModuleWriteAccess!: ModuleCode;

  constructor() {
    effect(() => {
      this.session.session();
      this.apply();
    });
  }

  ngOnChanges(): void { this.apply(); }
  ngDoCheck(): void { this.apply(); }

  @HostListener('click', ['$event'])
  preventBlockedClick(event: Event): void {
    if (this.allowed()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  private allowed(): boolean {
    return Boolean(this.appModuleWriteAccess)
      && this.session.canWriteModule(this.appModuleWriteAccess);
  }

  private apply(): void {
    if (!this.appModuleWriteAccess) return;
    const allowed = this.allowed();
    const target = this.element.nativeElement;
    this.renderer.setProperty(target, 'disabled', !allowed);
    this.renderer.setAttribute(target, 'aria-disabled', String(!allowed));
    this.renderer[allowed ? 'removeClass' : 'addClass'](
      target, 'entitlement-write-blocked'
    );
    const message = this.session.moduleWriteMessage(this.appModuleWriteAccess);
    if (message) this.renderer.setAttribute(target, 'title', message);
    else this.renderer.removeAttribute(target, 'title');
  }
}

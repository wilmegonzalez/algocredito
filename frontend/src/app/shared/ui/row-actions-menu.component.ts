import {
  Component,
  Injector,
  afterNextRender,
  ElementRef,
  EventEmitter,
  HostListener,
  Input,
  OnDestroy,
  Output,
  ViewChild,
  inject
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { LucideEllipsisVertical as EllipsisVertical } from '@lucide/angular';
import type { LucideIconInput } from '@lucide/angular';
import { IconComponent } from './icon.component';
import { RowActionsMenuCoordinatorService } from './row-actions-menu-coordinator.service';

export interface RowAction {
  id: string;
  label: string;
  icon?: LucideIconInput;
  disabled?: boolean;
  /** Por qué no se puede. Se enseña en lugar de esconder la opción. */
  disabledReason?: string;
  /** Separa visualmente lo que retira acceso o desactiva. */
  danger?: boolean;
}

/**
 * Menú de acciones de una fila.
 *
 * Cuatro botones de icono por fila obligan a adivinar qué hace cada uno y
 * ensanchan la tabla hasta que las columnas útiles quedan fuera de la
 * pantalla. Un solo botón abre la lista con los nombres escritos.
 *
 * Lo que no se puede hacer se muestra desactivado con su motivo, no
 * escondido: descubrir que una acción existe pero no está permitida es
 * información; que desaparezca sin explicación, no.
 */
@Component({
  selector: 'app-row-actions-menu',
  standalone: true,
  imports: [IconComponent],
  template: `
    <div #anchor class="row-menu" [class.inline]="!portal">
      <button
        type="button"
        class="row-menu-trigger"
        [attr.aria-label]="label"
        [attr.aria-expanded]="open"
        aria-haspopup="menu"
        (click)="toggle($event)"
      >
        <lucide-icon [img]="icons.EllipsisVertical" [size]="17" />
      </button>
      <div #menu class="row-menu-list" role="menu" [attr.aria-label]="label"
        [hidden]="!open" (keydown)="onMenuKeydown($event)"
        [style.top.px]="portal ? position.top : null" [style.left.px]="portal ? position.left : null"
        [style.maxHeight.px]="portal ? position.maxHeight : null">
        @for (action of actions; track action.id) {
          <button
            type="button"
            role="menuitem" tabindex="-1"
            [class.danger]="action.danger"
            [disabled]="action.disabled"
            [attr.title]="action.disabled ? action.disabledReason : null"
            (click)="choose(action)"
          >
            @if (action.icon) {
              <lucide-icon [img]="action.icon" [size]="15" />
            }
            <span>{{ action.label }}</span>
          </button>
        }
      </div>
    </div>
  `,
  styles: [`
    .row-menu { position: relative; display: inline-flex; }
    .row-menu-trigger {
      display: grid; place-items: center;
      width: var(--ui-hit-target, 36px); height: var(--ui-hit-target, 36px);
      border: 1px solid var(--border, var(--border-neutral-border)); border-radius: 9px;
      background: var(--bg-neutral-surface); color: var(--text-neutral-strong); cursor: pointer;
    }
    .row-menu-trigger:hover { background: var(--bg-accent-subtle); color: var(--text-accent-strong); }
    .row-menu-trigger:focus-visible { outline: 2px solid var(--border-accent-strong); outline-offset: 1px; }
    /*
      Posición fija, no absoluta: la tabla se desplaza en horizontal y
      recorta lo que sobresale, así que un menú anclado a la fila salía
      cortado a media lista. Fijo al viewport escapa de ese recorte.
    */
    .row-menu-list {
      position: fixed; z-index: 240;
      width: min(280px, calc(100vw - 16px)); min-width: 0; padding: 5px;
      background: var(--bg-neutral-surface); border: 1px solid var(--border, var(--border-neutral-border));
      border-radius: var(--ui-radius-inset, 14px); box-shadow: 0 12px 30px rgba(12, 26, 19, .16);
      display: grid; gap: 1px;
      /* Última defensa: por mal que salga el cálculo, la lista nunca se sale
         de la pantalla; en el peor caso se desplaza dentro de sí misma. */
      overflow-y: auto;
    }
    .row-menu-list[hidden] { display: none; }
    /* Dentro de un diálogo modal la lista no sale al body: queda bajo el
       mismo aria-modal y la trampa de foco, anclada al botón. */
    .row-menu.inline .row-menu-list { position: absolute; top: calc(100% + 4px); right: 0; left: auto; width: max-content; min-width: 200px; max-width: min(280px, calc(100vw - 32px)); }
    .row-menu-list button {
      display: flex; align-items: center; gap: .55rem;
      width: 100%; min-height: var(--ui-hit-target, 36px); padding: 8px 12px;
      border: 0; border-radius: 8px; background: transparent;
      font-size: 12px; color: var(--text-accent-strong); text-align: left; cursor: pointer;
    }
    .row-menu-list button span { min-width: 0; overflow-wrap: anywhere; }
    .row-menu-list button:hover:not([disabled]) { background: var(--bg-accent-subtle); }
    .row-menu-list button:focus-visible { outline: 2px solid var(--border-accent-strong); outline-offset: -2px; }
    .row-menu-list button[disabled] { opacity: .45; cursor: not-allowed; }
    .row-menu-list button.danger { color: var(--text-danger-muted); }
    .row-menu-list button.danger:hover:not([disabled]) { background: var(--bg-danger-subtle); }
  `]
})
export class RowActionsMenuComponent implements OnDestroy {
  private static nextMenuId = 0;
  private readonly host = inject(ElementRef<HTMLElement>);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly coordinator = inject(RowActionsMenuCoordinatorService);
  private readonly menuId = `row-actions-${++RowActionsMenuComponent.nextMenuId}`;

  @ViewChild('anchor', { read: ElementRef })
  private anchor?: ElementRef<HTMLElement>;
  private trigger: HTMLElement | null = null;
  @ViewChild('menu', { read: ElementRef })
  private menu?: ElementRef<HTMLElement>;

  @Input({ required: true }) actions: readonly RowAction[] = [];
  @Input() label = 'Acciones';
  /**
   * `false` mantiene la lista junto al botón. Necesario dentro de un diálogo
   * con aria-modal: fuera de él la lista sería inerte para lectores de
   * pantalla y escaparía de la trampa de foco del diálogo.
   */
  @Input() portal = true;
  @Output() readonly selected = new EventEmitter<string>();

  readonly icons = { EllipsisVertical };
  open = false;
  position = { top: 0, left: 0, maxHeight: 0 };

  toggle(event: MouseEvent): void {
    event.stopPropagation();
    if (this.open) {
      this.close();
      return;
    }
    this.coordinator.open(this.menuId, () => this.close());
    this.open = true;
    this.trigger = event.currentTarget as HTMLElement;
    if (!this.portal) {
      afterNextRender(() => { if (this.open) this.menu?.nativeElement.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus(); }, { injector: this.injector });
      return;
    }
    this.placeNear(this.trigger);
    /*
     * Un `position: fixed` sigue perteneciendo al stacking context de la
     * celda sticky que lo contiene. Las celdas de filas posteriores podían
     * pintarse por encima del menú. Mover el mismo nodo enlazado por Angular
     * al body lo convierte en un portal real, fuera de overflow y stacking
     * contexts de tabla, sin duplicar el menú ni sus eventos.
     */
    if (this.menu?.nativeElement) {
      this.document.body.appendChild(this.menu.nativeElement);
      afterNextRender(() => { if (this.open) this.menu?.nativeElement.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus(); }, { injector: this.injector });
    }
  }

  /**
   * Coloca la lista donde quepa: debajo del botón, o encima si no cabe.
   *
   * La altura se estima para decidir el lado, pero lo que garantiza que no
   * se corte es `maxHeight`: se limita al hueco real disponible, y si aun
   * así no entra, la lista se desplaza dentro de sí misma. Una estimación
   * equivocada dejaba media lista fuera de la pantalla en la última fila de
   * la tabla, que es justo donde más falta hace.
   *
   * El ancho es el declarado en los estilos; se resta para alinear la lista
   * por su borde derecho con el del botón.
   */
  private placeNear(trigger: HTMLElement): void {
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(280, window.innerWidth - 16);
    const margin = 8;
    const estimated = Math.max(1, this.actions.length) * 34 + 10;
    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;
    const below = estimated <= spaceBelow || spaceBelow >= spaceAbove;
    this.position = {
      top: below
        ? rect.bottom + 5
        : Math.max(margin, rect.top - Math.min(estimated, spaceAbove) - 5),
      left: Math.max(
        margin,
        Math.min(rect.right - width, window.innerWidth - width - margin)
      ),
      maxHeight: Math.max(0, below ? spaceBelow - 5 : spaceAbove - 5)
    };
  }

  /** Al desplazar o redimensionar, la posición fija dejaría de encajar. */
  @HostListener('window:scroll')
  @HostListener('window:resize')
  closeOnViewportChange(): void {
    if (!this.portal) return;
    this.close();
  }

  choose(action: RowAction): void {
    if (action.disabled) return;
    this.close(true);
    this.selected.emit(action.id);
  }

  /** Un clic fuera cierra el menú, como en cualquier menú del sistema. */
  @HostListener('document:click', ['$event'])
  closeOnOutsideClick(event: MouseEvent): void {
    if (!this.open) return;
    if (!this.host.nativeElement.contains(event.target as Node)) {
      this.close();
    }
  }

  @HostListener('document:keydown.escape')
  closeOnEscape(): void {
    this.close(true);
  }

  ngOnDestroy(): void {
    this.close();
    this.menu?.nativeElement.remove();
  }

  onMenuKeydown(event: KeyboardEvent): void {
    const items = Array.from(this.menu?.nativeElement.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
    if (event.key === 'Tab') { this.close(true); return; }
    // Dentro de un diálogo, Escape cierra solo el menú, no el diálogo.
    if (event.key === 'Escape' && this.open) { event.stopPropagation(); this.close(true); return; }
    if (!items.length || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const current = items.indexOf(this.document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next].focus();
  }

  private close(restoreFocus = false): void {
    if (!this.open) return;
    this.open = false;
    if (this.menu?.nativeElement && this.anchor?.nativeElement) {
      this.anchor.nativeElement.appendChild(this.menu.nativeElement);
    }
    this.coordinator.close(this.menuId);
    if (restoreFocus && this.trigger?.isConnected) this.trigger.focus();
  }
}

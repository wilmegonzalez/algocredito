import {
  Component, ElementRef, EventEmitter, HostListener, Output, computed, inject,
  signal
} from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  LucideBookmark as Bookmark,
  LucideClock as Clock,
  LucideStar as Star
} from '@lucide/angular';
import { IconComponent } from './icon.component';
import { RecentItemsService } from '../services/recent-items.service';
import type { VisitedItem } from '../services/recent-items.logic';

/**
 * Favoritos y últimos expedientes, en la barra superior.
 *
 * Antes vivían al final de la barra lateral, debajo de veintisiete enlaces.
 * Ahí no se veían sin desplazarse hasta abajo —justo lo contrario de un
 * acceso rápido— y alargaban una columna que ya era larga.
 *
 * Arriba están siempre a la vista, junto a la búsqueda, que es lo otro que
 * se usa para llegar rápido a un expediente. El menú solo aparece cuando hay
 * algo que enseñar: un botón que abre una lista vacía es ruido.
 */
@Component({
  selector: 'app-quick-access-menu',
  standalone: true,
  imports: [RouterLink, IconComponent],
  template: `
    @if (hasItems()) {
      <div class="quick-menu">
        <button
          type="button"
          class="quick-trigger"
          [attr.aria-expanded]="open()"
          aria-haspopup="menu"
          aria-label="Accesos rápidos"
          title="Favoritos y recientes"
          (click)="toggle($event)"
        >
          <lucide-icon [img]="icons.Bookmark" [size]="18" />
          @if (favorites().length) {
            <span class="quick-count">{{ favorites().length }}</span>
          }
        </button>
        @if (open()) {
          <div class="quick-panel" role="menu" aria-label="Accesos rápidos">
            @if (favorites().length) {
              <p class="quick-title">Favoritos</p>
              @for (item of favorites(); track item.kind + item.id) {
                <a role="menuitem" [routerLink]="item.route" (click)="choose()">
                  <lucide-icon [img]="icons.Star" [size]="15" />
                  <span>
                    <strong>{{ item.label }}</strong>
                    @if (item.caption) { <small>{{ item.caption }}</small> }
                  </span>
                </a>
              }
            }
            @if (recent().length) {
              <p class="quick-title">Recientes</p>
              @for (item of recent(); track item.kind + item.id) {
                <a role="menuitem" [routerLink]="item.route" (click)="choose()">
                  <lucide-icon [img]="icons.Clock" [size]="15" />
                  <span>
                    <strong>{{ item.label }}</strong>
                    @if (item.caption) { <small>{{ item.caption }}</small> }
                  </span>
                </a>
              }
            }
          </div>
        }
      </div>
    }
  `,
  styles: [`
    .quick-menu { position: relative; display: inline-flex; }
    .quick-trigger {
      position: relative;
      display: grid; place-items: center;
      width: 38px; height: 38px;
      border: 1px solid var(--border, var(--border-neutral-border)); border-radius: 10px;
      background: var(--bg-neutral-surface); color: var(--text-neutral-strong); cursor: pointer;
    }
    .quick-trigger:hover { background: var(--bg-accent-subtle); color: var(--text-accent-strong); }
    .quick-trigger:focus-visible { outline: 2px solid var(--border-accent-strong); outline-offset: 1px; }
    /* Cuántos favoritos hay, sin abrir el menú. */
    .quick-count {
      position: absolute; top: -5px; right: -5px;
      min-width: 16px; height: 16px; padding: 0 4px;
      display: grid; place-items: center;
      border-radius: 999px; background: var(--bg-accent-strong); color: var(--text-neutral-surface);
      font-size: 11px; font-weight: 700;
    }
    .quick-panel {
      position: absolute; top: calc(100% + 6px); right: 0; z-index: 60;
      width: 290px; max-height: 60vh; overflow-y: auto; padding: 6px;
      background: var(--bg-neutral-surface); border: 1px solid var(--border, var(--border-neutral-border));
      border-radius: 12px; box-shadow: 0 14px 34px rgba(12, 26, 19, .16);
      display: grid; gap: 1px;
    }
    .quick-title {
      margin: 6px 8px 2px; font-size: 11px; letter-spacing: .06em;
      text-transform: uppercase; color: var(--text-neutral-muted);
    }
    .quick-panel a {
      display: flex; align-items: center; gap: .55rem;
      padding: 7px 8px; border-radius: 8px; color: var(--text-accent-strong);
      text-decoration: none;
    }
    .quick-panel a:hover { background: var(--bg-accent-subtle); }
    .quick-panel a span { display: grid; min-width: 0; }
    .quick-panel strong {
      font-size: 12px; font-weight: 600;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .quick-panel small { font-size: 11px; color: var(--text-neutral-muted); }
  `]
})
export class QuickAccessMenuComponent {
  private readonly recents = inject(RecentItemsService);
  private readonly host = inject(ElementRef<HTMLElement>);

  @Output() readonly navigated = new EventEmitter<void>();

  readonly icons = { Bookmark, Clock, Star };
  readonly open = signal(false);

  readonly favorites = computed<VisitedItem[]>(() => this.recents.favorites());
  /*
   * Los recientes se recortan a cinco y se excluyen los que ya son
   * favoritos: verlos dos veces en el mismo menú no aporta nada.
   */
  readonly recent = computed<VisitedItem[]>(() => {
    const pinned = new Set(
      this.recents.favorites().map((item) => `${item.kind}:${item.id}`)
    );
    return this.recents.recent()
      .filter((item) => !pinned.has(`${item.kind}:${item.id}`))
      .slice(0, 5);
  });

  readonly hasItems = computed(
    () => this.favorites().length > 0 || this.recent().length > 0
  );

  toggle(event: MouseEvent): void {
    event.stopPropagation();
    this.open.update((value) => !value);
  }

  choose(): void {
    this.open.set(false);
    this.navigated.emit();
  }

  /** Un clic fuera cierra el menú, como cualquier menú del sistema. */
  @HostListener('document:click', ['$event'])
  closeOnOutsideClick(event: MouseEvent): void {
    if (!this.open()) return;
    if (!this.host.nativeElement.contains(event.target as Node)) {
      this.open.set(false);
    }
  }

  @HostListener('document:keydown.escape')
  closeOnEscape(): void { this.open.set(false); }
}

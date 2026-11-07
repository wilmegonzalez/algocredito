import { Component, Input, inject } from '@angular/core';
import { LucideStar as Star } from '@lucide/angular';
import { IconComponent } from './icon.component';
import { RecentItemsService } from '../services/recent-items.service';
import type { VisitableKind } from '../services/recent-items.logic';

/**
 * Estrella para fijar un expediente entre los favoritos.
 *
 * No toca el servidor: los favoritos son una preferencia de quien usa la
 * aplicación, conservada en memoria durante la sesión y separada por empresa y usuario.
 */
@Component({
  selector: 'app-favorite-toggle',
  standalone: true,
  imports: [IconComponent],
  template: `
    <button
      type="button"
      class="favorite-toggle"
      [class.is-favorite]="active"
      [attr.aria-pressed]="active"
      [attr.title]="active ? 'Quitar de favoritos' : 'Marcar como favorito'"
      [attr.aria-label]="active ? 'Quitar de favoritos' : 'Marcar como favorito'"
      (click)="toggle()"
    >
      <lucide-icon [img]="icons.Star" [size]="16" />
    </button>
  `,
  styles: [`
    .favorite-toggle {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 2rem;
      height: 2rem;
      border: 1px solid var(--border, var(--border-info-border));
      border-radius: 999px;
      background: transparent;
      color: var(--text-muted, var(--text-neutral-muted));
      cursor: pointer;
    }
    .favorite-toggle:hover { color: var(--warning, var(--text-warning-strong)); }
    .favorite-toggle.is-favorite {
      color: var(--warning, var(--text-warning-strong));
      border-color: currentColor;
    }
    .favorite-toggle.is-favorite svg { fill: currentColor; }
  `]
})
export class FavoriteToggleComponent {
  private readonly recents = inject(RecentItemsService);
  readonly icons = { Star };

  @Input({ required: true }) kind!: VisitableKind;
  @Input({ required: true }) itemId!: string;
  @Input({ required: true }) label!: string;
  @Input({ required: true }) route!: string;
  @Input() caption?: string;

  get active(): boolean {
    return this.recents.isFavorite(this.kind, this.itemId);
  }

  toggle(): void {
    this.recents.toggleFavorite({
      kind: this.kind,
      id: this.itemId,
      label: this.label,
      caption: this.caption,
      route: this.route
    });
  }
}

import { Component, EventEmitter, Input, Output } from '@angular/core';
import { LucideLayoutGrid, LucideRows3, LucideTable2 } from '@lucide/angular';
import { IconComponent } from './icon.component';

export type CollectionView = 'TABLE' | 'CARDS' | 'LIST';

export function readCollectionView(key: string): CollectionView {
  try {
    const value = localStorage.getItem(key);
    return value === 'CARDS' || value === 'LIST' ? value : 'TABLE';
  } catch { return 'TABLE'; }
}

export function saveCollectionView(key: string, value: CollectionView): void {
  try { localStorage.setItem(key, value); } catch { /* La vista sigue funcionando sin almacenamiento. */ }
}

/** Selector compartido: la página decide el contenido, el sistema visual su aspecto. */
@Component({
  selector: 'app-collection-view',
  standalone: true,
  imports: [IconComponent],
  template: `
    <div class="segmented-control view-switch" role="group" [attr.aria-label]="label">
      @for (option of options; track option.value) {
        <button type="button" [class.active]="value === option.value"
          [attr.aria-pressed]="value === option.value" (click)="valueChange.emit(option.value)">
          <lucide-icon [img]="option.icon" [size]="15" /> {{ option.label }}
        </button>
      }
    </div>
  `,
  styles: [`
    :host { display: block; margin-left: auto; }
    button { display: inline-flex; align-items: center; gap: 6px; }
    @media (max-width: 760px) { :host { margin-left: 0; } }
  `]
})
export class CollectionViewComponent {
  @Input() value: CollectionView = 'TABLE';
  @Input() label = 'Forma de ver los registros';
  @Output() readonly valueChange = new EventEmitter<CollectionView>();
  readonly options = [
    { value: 'TABLE', label: 'Tabla', icon: LucideTable2 },
    { value: 'CARDS', label: 'Tarjetas', icon: LucideLayoutGrid },
    { value: 'LIST', label: 'Lista', icon: LucideRows3 }
  ] as const;
}

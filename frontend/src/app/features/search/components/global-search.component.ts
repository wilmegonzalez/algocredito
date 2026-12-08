import { ClientLookupComponent } from './client-lookup.component';
import { QuantityPipe } from '../../../shared/format/format.pipes';
import { LabelPipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import {
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  HostListener,
  ViewChild,
  inject
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { LucideSearch as Search } from '@lucide/angular';
import {
  Subject,
  catchError,
  debounceTime,
  distinctUntilChanged,
  of,
  switchMap,
  tap
} from 'rxjs';
import { IconComponent } from '../../../shared/ui/icon.component';
import { SearchApiService } from '../data-access/search-api.service';
import type {
  GlobalSearchItem,
  GlobalSearchResponse
} from '../models/search.models';

/**
 * Búsqueda global, disponible en toda pantalla (Ctrl/Cmd + K).
 *
 * Escribir dispara una sola consulta tras 280 ms de pausa; una consulta
 * nueva cancela la anterior (`switchMap`), así que nunca llega una
 * respuesta vieja encima de una nueva. El servidor decide qué grupos y
 * qué acciones se ven: aquí no se filtra nada por permiso.
 *
 * Teclado: ↑ ↓ recorre resultados, ← → cambia de acción dentro del
 * resultado, Enter abre (el resultado, o la acción elegida), Esc cierra.
 */
@Component({
  selector: 'app-global-search',
  standalone: true,
  imports: [ClientLookupComponent,  QuantityPipe, LabelPipe,CommonModule, IconComponent],
  templateUrl: './global-search.component.html',
  styleUrl: './global-search.component.scss'
})
export class GlobalSearchComponent {
  /**
   * En el teléfono el texto largo se cortaba a «Buscar cliente, c…». Se lee
   * en cada pintado, así acompaña al giro de pantalla sin escuchar resize.
   */
  get placeholder(): string {
    return typeof window !== 'undefined' && window.innerWidth <= 520
      ? 'Buscar…'
      : 'Buscar cliente, cédula, teléfono, préstamo, recibo…';
  }
  private readonly searchApi = inject(SearchApiService);
  private readonly router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly changes = new Subject<string>();

  readonly searchIcon = Search;
  readonly shortcutLabel = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '')
    ? '⌘ K'
    : 'Ctrl K';
  query = '';
  open = false;
  loading = false;
  error = '';
  activeIndex = 0;
  /** -1 = el resultado en sí; 0..n = una de sus acciones. */
  actionIndex = -1;
  response: GlobalSearchResponse | null = null;

  @ViewChild('container') private container?: ElementRef<HTMLElement>;
  @ViewChild('input') private input?: ElementRef<HTMLInputElement>;

  constructor() {
    this.changes.pipe(
      debounceTime(280),
      distinctUntilChanged(),
      tap((query) => {
        this.error = '';
        this.loading = query.length >= 2;
        if (query.length < 2) this.response = null;
      }),
      switchMap((query) => query.length < 2
        ? of(null)
        : this.searchApi.globalSearch(query).pipe(
          catchError(() => {
            this.error = 'No pudimos completar la búsqueda.';
            return of(null);
          })
        )),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe((response) => {
      this.loading = false;
      this.response = response;
      this.activeIndex = 0;
      this.actionIndex = -1;
      this.cdr.detectChanges();
    });
  }

  get flatResults(): GlobalSearchItem[] {
    return this.response?.groups.flatMap((group) => group.items) ?? [];
  }

  @HostListener('document:click', ['$event'])
  closeOnOutsideClick(event: MouseEvent): void {
    const target = event.target;
    if (
      this.open
      && target instanceof Node
      && !this.container?.nativeElement.contains(target)
    ) {
      this.close();
    }
  }

  @HostListener('document:keydown.escape')
  closeOnEscape(): void {
    this.close();
  }

  @HostListener('document:keydown', ['$event'])
  focusShortcut(event: KeyboardEvent): void {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      this.open = true;
      this.input?.nativeElement.focus();
      this.input?.nativeElement.select();
    }
  }

  show(): void {
    this.open = true;
  }

  close(): void {
    this.open = false;
    this.activeIndex = 0;
    this.actionIndex = -1;
  }

  onInput(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.query = value;
    this.open = true;
    this.changes.next(value.trim());
  }

  onKeydown(event: KeyboardEvent): void {
    const results = this.flatResults;
    const current = results[this.activeIndex];
    if (event.key === 'ArrowDown' && results.length) {
      event.preventDefault();
      this.activeIndex = (this.activeIndex + 1) % results.length;
      this.actionIndex = -1;
    } else if (event.key === 'ArrowUp' && results.length) {
      event.preventDefault();
      this.activeIndex = (this.activeIndex - 1 + results.length) % results.length;
      this.actionIndex = -1;
    } else if (event.key === 'ArrowRight' && current?.actions.length) {
      event.preventDefault();
      this.actionIndex = Math.min(this.actionIndex + 1, current.actions.length - 1);
    } else if (event.key === 'ArrowLeft' && current) {
      event.preventDefault();
      this.actionIndex = Math.max(this.actionIndex - 1, -1);
    } else if (event.key === 'Enter' && current) {
      event.preventDefault();
      const action = this.actionIndex >= 0 ? current.actions[this.actionIndex] : null;
      if (action) this.go(action.url);
      else this.select(current);
    }
  }

  resultIndex(item: GlobalSearchItem): number {
    return this.flatResults.findIndex(
      (result) => result.id === item.id && result.type === item.type
    );
  }

  isActive(item: GlobalSearchItem): boolean {
    const current = this.flatResults[this.activeIndex];
    return current?.id === item.id && current?.type === item.type;
  }

  optionId(item: GlobalSearchItem): string {
    return `global-search-option-${item.type}-${item.id}`;
  }

  select(item: GlobalSearchItem): void {
    if (!item.limited) this.go(item.url);
  }

  /** Solo rutas internas: el servidor manda caminos relativos, nunca externos. */
  go(url: string): void {
    this.close();
    if (!url.startsWith('/')) return;
    void this.router.navigateByUrl(url);
  }
}
